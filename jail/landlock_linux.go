//go:build linux

package main

// Landlock + seccomp for the jailed command, adapted from the HS1 guard (host/sandbox_linux.go): the same syscalls,
// rights and filter, with the jail's plan (Plan) instead of a host worker's.

import (
	"encoding/binary"
	"errors"
	"fmt"
	"runtime"
	"syscall"
	"unsafe"
)

const oPath = 0x200000 // O_PATH (same value on amd64 and arm64)

const (
	sysLandlockCreateRuleset = 444
	sysLandlockAddRule       = 445
	sysLandlockRestrictSelf  = 446

	llExecute    = 1 << 0
	llWriteFile  = 1 << 1
	llReadFile   = 1 << 2
	llReadDir    = 1 << 3
	llRemoveDir  = 1 << 4
	llRemoveFile = 1 << 5
	llMakeChar   = 1 << 6
	llMakeDir    = 1 << 7
	llMakeReg    = 1 << 8
	llMakeSock   = 1 << 9
	llMakeFifo   = 1 << 10
	llMakeBlock  = 1 << 11
	llMakeSym    = 1 << 12
	llRefer      = 1 << 13 // ABI 2
	llTruncate   = 1 << 14 // ABI 3
	llIoctlDev   = 1 << 15 // ABI 5

	llNetConnect = 1 << 1 // ABI 4

	llScopeAbstractUnix = 1 << 0 // ABI 6
	llScopeSignal       = 1 << 1
)

var abiOverride = -1 // tests

func landlockABI() int {
	if abiOverride >= 0 {
		return abiOverride
	}
	v, _, e := syscall.Syscall(sysLandlockCreateRuleset, 0, 0, 1 /* LANDLOCK_CREATE_RULESET_VERSION */)
	if e != 0 {
		return 0
	}
	return int(v)
}

func fsAll(abi int) uint64 {
	a := uint64(llExecute | llWriteFile | llReadFile | llReadDir | llRemoveDir | llRemoveFile | llMakeChar | llMakeDir | llMakeReg | llMakeSock | llMakeFifo | llMakeBlock | llMakeSym)
	if abi >= 2 {
		a |= llRefer
	}
	if abi >= 3 {
		a |= llTruncate
	}
	if abi >= 5 {
		a |= llIoctlDev
	}
	return a
}

const fileRights = llExecute | llWriteFile | llReadFile | llTruncate | llIoctlDev

func roRights(abi int) uint64 { return (llExecute | llReadFile | llReadDir) & fsAll(abi) }
func rwRights(abi int) uint64 { return fsAll(abi) &^ (llMakeChar | llMakeBlock) }

type llRule struct {
	Path   string
	Rights uint64
}

// rules: the plan as Landlock rules. Every root is carved around the hidden paths, read-write ones too.
func rules(pl *Plan, abi int) []llRule {
	ro, rw := roRights(abi), rwRights(abi)
	var out []llRule
	add := func(p string, r uint64) {
		for _, q := range carve(p, pl.Hide) {
			out = append(out, llRule{q, r})
		}
	}
	for _, p := range pl.RO {
		add(p, ro)
	}
	// SB1: a read-write root is carved around the hidden paths, the write-protected ones and the kernel's own file
	// systems (they keep their rules below), each unless the root itself is inside it: a folder the server grants
	// inside a protected one (the master's drafts in master/) stays granted.
	for _, p := range pl.RW {
		excl := append([]string{}, pl.Hide...)
		for _, q := range append(append([]string{}, pl.Protect...), kernelFS...) {
			if !within(p, q) {
				excl = append(excl, q)
			}
		}
		for _, q := range carve(p, excl) {
			out = append(out, llRule{q, rw})
		}
	}
	for _, p := range pl.Scratch {
		out = append(out, llRule{p, rw})
	}
	// 0.4.17: a granted Claude Code home, also inside the hidden state folder (a session's claude-local): readable minus
	// its hidden entries, writable minus those and its write-protected ones, nothing outside it through a link.
	for _, g := range pl.Homes {
		var inner, excl []string
		for _, h := range pl.Hide {
			if within(h, g) {
				inner = append(inner, h)
			}
		}
		excl = append(excl, inner...)
		for _, q := range pl.Protect {
			if within(q, g) {
				excl = append(excl, q)
			}
		}
		for _, q := range carveWithin(g, inner, g) {
			out = append(out, llRule{q, ro})
		}
		for _, q := range carveWithin(g, excl, g) {
			out = append(out, llRule{q, rw})
		}
	}
	add("/dev", ro|(llWriteFile&fsAll(abi))|(llIoctlDev&fsAll(abi)))
	add("/proc", ro|(llWriteFile&fsAll(abi)))
	return out
}

// kernelFS: never read-write as a whole (their own rules: /dev's devices, /proc's files of this process).
var kernelFS = []string{"/proc", "/sys", "/dev"}

func netLimited(pl *Plan, abi int) bool { return pl.Net != "full" && abi >= 4 }

type llRulesetAttr struct {
	fs     uint64
	net    uint64
	scoped uint64
}

type llNetPort struct {
	allowed uint64
	port    uint64
}

// applyLandlock restricts this thread (and what it execs). ports: the only TCP ports it may connect to when the
// network is limited (the jail's proxy).
func applyLandlock(pl *Plan, abi int, ports ...int) error {
	attr := llRulesetAttr{fs: fsAll(abi)}
	size := unsafe.Sizeof(uint64(0))
	limited := netLimited(pl, abi)
	if abi >= 4 {
		size = 2 * unsafe.Sizeof(uint64(0))
		if limited {
			attr.net = llNetConnect
		}
	}
	if abi >= 6 {
		size = unsafe.Sizeof(attr)
		attr.scoped = llScopeSignal
		if limited {
			attr.scoped |= llScopeAbstractUnix
		}
	}
	fd, _, e := syscall.Syscall(sysLandlockCreateRuleset, uintptr(unsafe.Pointer(&attr)), size, 0)
	if e != 0 {
		return fmt.Errorf("landlock_create_ruleset: %v", e)
	}
	defer syscall.Close(int(fd))
	for _, r := range rules(pl, abi) {
		f, err := syscall.Open(r.Path, oPath|syscall.O_CLOEXEC, 0)
		if err != nil {
			continue
		}
		var st syscall.Stat_t
		rights := r.Rights & fsAll(abi)
		if syscall.Fstat(f, &st) == nil && st.Mode&syscall.S_IFMT != syscall.S_IFDIR {
			rights &= fileRights
		}
		var buf [12]byte // struct landlock_path_beneath_attr is packed: 8 + 4 bytes
		binary.LittleEndian.PutUint64(buf[:8], rights)
		binary.LittleEndian.PutUint32(buf[8:], uint32(f))
		_, _, e := syscall.Syscall6(sysLandlockAddRule, fd, 1, uintptr(unsafe.Pointer(&buf[0])), 0, 0, 0)
		syscall.Close(f)
		if e != 0 {
			return fmt.Errorf("landlock_add_rule %s: %v", r.Path, e)
		}
	}
	if limited {
		for _, p := range ports {
			if p <= 0 {
				continue
			}
			np := llNetPort{allowed: llNetConnect, port: uint64(p)}
			if _, _, e := syscall.Syscall6(sysLandlockAddRule, fd, 2, uintptr(unsafe.Pointer(&np)), 0, 0, 0); e != 0 {
				return fmt.Errorf("landlock_add_rule port %d: %v", p, e)
			}
		}
	}
	if _, _, e := syscall.Syscall(syscall.SYS_PRCTL, 38 /* PR_SET_NO_NEW_PRIVS */, 1, 0); e != 0 {
		return fmt.Errorf("no_new_privs: %v", e)
	}
	if _, _, e := syscall.Syscall(sysLandlockRestrictSelf, fd, 0, 0); e != 0 {
		return fmt.Errorf("landlock_restrict_self: %v", e)
	}
	return nil
}

// ---------------------------------------------------------------- seccomp (host/sandbox_linux.go, same filter)

type sockFilter struct {
	Code uint16
	Jt   uint8
	Jf   uint8
	K    uint32
}

const (
	bpfLD  = 0x00
	bpfW   = 0x00
	bpfABS = 0x20
	bpfJMP = 0x05
	bpfJEQ = 0x10
	bpfK   = 0x00
	bpfRET = 0x06
	bpfALU = 0x04
	bpfAND = 0x50

	retAllow = 0x7fff0000
	retEPERM = 0x00050000 | 1

	auditArchX8664   = 0xC000003E
	auditArchAarch64 = 0xC00000B7
)

type scNums struct {
	arch          uint32
	ioctl, socket uint32
	denied        []uint32
}

var scTable = map[string]scNums{
	"arm64": {arch: auditArchAarch64, ioctl: 29, socket: 198, denied: []uint32{
		117 /*ptrace*/, 270, 271 /*process_vm_*/, 219 /*keyctl*/, 217 /*add_key*/, 218 /*request_key*/, 40 /*mount*/, 39 /*umount2*/, 41, /*pivot_root*/
		280 /*bpf*/, 241 /*perf_event_open*/, 104 /*kexec_load*/, 294 /*kexec_file_load*/, 105 /*init_module*/, 273 /*finit_module*/, 106, /*delete_module*/
		282 /*userfaultfd*/, 265 /*open_by_handle_at*/, 425, 426, 427 /*io_uring*/, 442 /*mount_setattr*/, 428, 429, 430, 431, 432, /*open_tree…fspick*/
	}},
	"amd64": {arch: auditArchX8664, ioctl: 16, socket: 41, denied: []uint32{
		101 /*ptrace*/, 310, 311 /*process_vm_*/, 250 /*keyctl*/, 248 /*add_key*/, 249 /*request_key*/, 165 /*mount*/, 166 /*umount2*/, 155, /*pivot_root*/
		321 /*bpf*/, 298 /*perf_event_open*/, 246 /*kexec_load*/, 320 /*kexec_file_load*/, 175 /*init_module*/, 313 /*finit_module*/, 176, /*delete_module*/
		323 /*userfaultfd*/, 304 /*open_by_handle_at*/, 425, 426, 427 /*io_uring*/, 442 /*mount_setattr*/, 428, 429, 430, 431, 432,
	}},
}

// seccompFilter: always the syscalls above, TIOCSTI/TIOCLINUX and new AF_UNIX sockets; with a limited network also
// every inet socket but plain TCP (UDP, MPTCP, SCTP, raw would get past the proxy).
func seccompFilter(limited bool) ([]sockFilter, error) {
	t, ok := scTable[runtime.GOARCH]
	if !ok {
		return nil, fmt.Errorf("no seccomp table for %s", runtime.GOARCH)
	}
	stmt := func(code uint16, k uint32) sockFilter { return sockFilter{Code: code, K: k} }
	jeq := func(k uint32, jt, jf uint8) sockFilter {
		return sockFilter{Code: bpfJMP | bpfJEQ | bpfK, Jt: jt, Jf: jf, K: k}
	}
	var p []sockFilter
	p = append(p, stmt(bpfLD|bpfW|bpfABS, 4), jeq(t.arch, 1, 0), stmt(bpfRET|bpfK, retEPERM))
	p = append(p, stmt(bpfLD|bpfW|bpfABS, 0))
	if runtime.GOARCH == "amd64" {
		p = append(p, sockFilter{Code: bpfJMP | 0x30 /*JGE*/ | bpfK, Jt: 0, Jf: 1, K: 0x40000000}, stmt(bpfRET|bpfK, retEPERM))
	}
	for _, n := range t.denied {
		p = append(p, jeq(n, 0, 1), stmt(bpfRET|bpfK, retEPERM))
	}
	p = append(p, jeq(t.ioctl, 0, 5), stmt(bpfLD|bpfW|bpfABS, 24), jeq(0x5412, 2, 0), jeq(0x541C, 1, 0), stmt(bpfRET|bpfK, retAllow), stmt(bpfRET|bpfK, retEPERM))
	p = append(p, stmt(bpfLD|bpfW|bpfABS, 0))
	// socket(AF_UNIX, …) always: a path socket can't be hidden by Landlock, and the ones in reach (tmux's server, the
	// code-server IPC socket, an engine's) would run a command outside the jail. socketpair (pipes) stays.
	blk := []sockFilter{jeq(t.socket, 0, 0), stmt(bpfLD|bpfW|bpfABS, 16), jeq(1 /*AF_UNIX*/, 0, 1), stmt(bpfRET|bpfK, retEPERM)}
	if limited {
		blk = append(blk, jeq(2, 1, 0), jeq(10, 0, 8),
			stmt(bpfLD|bpfW|bpfABS, 24), sockFilter{Code: bpfALU | bpfAND | bpfK, K: 0xf}, jeq(1 /*SOCK_STREAM*/, 1, 0), stmt(bpfRET|bpfK, retEPERM),
			stmt(bpfLD|bpfW|bpfABS, 32), jeq(0, 2, 0), jeq(6 /*IPPROTO_TCP*/, 1, 0), stmt(bpfRET|bpfK, retEPERM))
	}
	blk = append(blk, stmt(bpfRET|bpfK, retAllow))
	blk[0].Jf = uint8(len(blk) - 1)
	p = append(p, blk...)
	p = append(p, stmt(bpfRET|bpfK, retAllow))
	if len(p) > 4096 {
		return nil, errors.New("seccomp filter too long")
	}
	return p, nil
}

type sockFprog struct {
	Len    uint16
	_      [6]byte
	Filter *sockFilter
}

func applySeccomp(p []sockFilter) error {
	prog := sockFprog{Len: uint16(len(p)), Filter: &p[0]}
	nr := map[string]uintptr{"arm64": 277, "amd64": 317}[runtime.GOARCH]
	if _, _, e := syscall.Syscall(nr, 1, 0, uintptr(unsafe.Pointer(&prog))); e != 0 {
		return fmt.Errorf("seccomp: %v", e)
	}
	return nil
}
