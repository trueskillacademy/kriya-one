//go:build linux

package main

// The guard on Linux (HS1): bubblewrap + seccomp where unprivileged bubblewrap works, else Landlock + seccomp.
//
// bubblewrap: a new mount namespace with only what the plan allows (system folders, the harness, the job folder,
// the owner's folders) bound in; a private /tmp; $HOME an empty read-only tmpfs; blocked folders under an allowed
// one covered by an empty inaccessible tmpfs; --unshare-net for network "off" and "model only" (then a unix socket
// to the guard's proxy, bridged inside); seccomp from --seccomp.
//
// Landlock (no root, no user namespaces: Ubuntu 24.04's AppArmor userns restriction blocks bubblewrap unless an
// AppArmor profile allows it): `kriya-host guard-inner PLAN -- argv` sets no_new_privs, the seccomp filter and a
// Landlock ruleset on itself and execs the program. Landlock only allows (it cannot hide), so the owner's folders
// that hold a blocked one are allowed piece by piece around it, and $HOME itself is not listable. Network "off" and
// "model only": TCP connect only to the guard's proxy port (ABI 4+), UDP and new unix sockets refused by seccomp
// (the docker socket, the tmux server, agents' sockets can't be reached); abstract unix sockets and signals scoped
// to the sandbox (ABI 6+).

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"unsafe"
)

// oPath: O_PATH (Linux 2.6.39+), 010000000 on amd64 and arm64 alike; Go's syscall package defines it on arm64 only.
const oPath = 0x200000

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

	llNetBind    = 1 << 0 // ABI 4
	llNetConnect = 1 << 1

	llScopeAbstractUnix = 1 << 0 // ABI 6
	llScopeSignal       = 1 << 1
)

var landlockABIOverride = -1 // tests

func landlockABI() int {
	if landlockABIOverride >= 0 {
		return landlockABIOverride
	}
	v, _, e := syscall.Syscall(sysLandlockCreateRuleset, 0, 0, 1 /* LANDLOCK_CREATE_RULESET_VERSION */)
	if e != 0 {
		return 0
	}
	return int(v)
}

// fsAll: the filesystem rights this ABI knows (all handled, so all denied unless a rule allows them).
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
func rwRights(abi int) uint64 {
	return fsAll(abi) &^ (llMakeChar | llMakeBlock)
}

var bwrapProbe = func() (string, string) {
	p, err := exec.LookPath("bwrap")
	if err != nil {
		return "missing", ""
	}
	out, err := exec.Command(p, "--ro-bind", "/", "/", "--unshare-net", "--unshare-pid", "--proc", "/proc", "--dev", "/dev", "true").CombinedOutput()
	if err != nil {
		return "blocked", strings.TrimSpace(string(out))
	}
	return "usable", ""
}

const bwrapAppArmorHint = "bubblewrap is installed but this system blocks unprivileged user namespaces (AppArmor). To use it, as root: " +
	"printf 'abi <abi/4.0>,\\ninclude <tunables/global>\\nprofile bwrap /usr/bin/bwrap flags=(unconfined) {\\n  userns,\\n  include if exists <local/bwrap>\\n}\\n' > /etc/apparmor.d/bwrap && apparmor_parser -r /etc/apparmor.d/bwrap"

func probeGuard() GuardInfo {
	g := GuardInfo{ABI: landlockABI()}
	state, why := bwrapProbe()
	g.Bwrap = state
	if state == "usable" {
		g.Available, g.Backend, g.Network = true, "bwrap", true
		return g
	}
	switch state {
	case "missing":
		g.Hint = "Install bubblewrap for the strongest guard (hidden folders, own network): sudo apt install bubblewrap (Debian/Ubuntu) or sudo dnf install bubblewrap (Fedora)."
		g.Reason = "bubblewrap is not installed"
	case "blocked":
		g.Hint = bwrapAppArmorHint
		g.Reason = "bubblewrap can't start here (" + firstNonEmpty(lastLine(why), "user namespaces blocked") + ")"
	}
	if g.ABI >= 1 {
		g.Available, g.Backend, g.Network = true, "landlock", g.ABI >= 4
		g.Reason += "; using Landlock (ABI " + strconv.Itoa(g.ABI) + ")"
		if g.ABI < 4 {
			g.Reason += ": this kernel can't limit the network (Linux 6.7+ can), so only network \"full\" works"
		}
		return g
	}
	g.Reason += "; Landlock is not available in this kernel either"
	return g
}

// guardCommand: the sandboxed child for a plan.
func guardCommand(pl *guardPlan, argv, env []string) (*exec.Cmd, error) {
	switch pl.Backend {
	case "bwrap":
		bw, err := exec.LookPath("bwrap")
		if err != nil {
			return nil, err
		}
		filter, err := seccompFilter(pl, true)
		if err != nil {
			return nil, err
		}
		f, err := seccompFile(filter)
		if err != nil {
			return nil, err
		}
		args := bwrapArgs(pl, argv, 3)
		if wd, err := os.Getwd(); err == nil {
			args = append([]string{"--chdir", wd}, args...)
		}
		cmd := exec.Command(bw, args...)
		cmd.Env = env
		cmd.ExtraFiles = []*os.File{f}
		return cmd, nil
	case "landlock":
		if pl.Network != "full" && pl.ABI < 4 {
			return nil, errors.New("this kernel's Landlock can't limit the network: set the machine's network to \"full\" or update the kernel (6.7+)")
		}
		cmd := exec.Command(pl.Exe, append([]string{"guard-inner", planPathOf(pl), "--"}, argv...)...)
		cmd.Env = env
		return cmd, nil
	}
	return nil, fmt.Errorf("no guard backend %q on Linux", pl.Backend)
}

// planPathOf: where the plan file is (the inner process reads it again): where it was read from, which is not always
// this environment's stateRoot() (jobs don't inherit KRIYA_HOST_HOME).
func planPathOf(pl *guardPlan) string {
	if pl.path != "" {
		return pl.path
	}
	return filepath.Join(stateRoot(), pl.Job+".guard.json")
}

// ---------------------------------------------------------------- Landlock

type llRule struct {
	Path   string
	Rights uint64
}

// landlockRules: the plan as Landlock rules (paths and rights); blocked folders carved out of whatever holds them.
func landlockRules(pl *guardPlan) []llRule {
	abi := pl.ABI
	ro, rw := roRights(abi), rwRights(abi)
	var rules []llRule
	add := func(p string, r uint64) {
		// An allowed folder that holds a blocked one: allowed around it.
		for _, q := range carve(p, pl.Blocked) {
			rules = append(rules, llRule{q, r})
		}
	}
	if pl.AllowAll {
		add("/", rw)
	}
	for _, p := range pl.RO {
		add(p, ro)
	}
	for _, p := range pl.RW {
		add(p, rw)
	}
	add("/dev", ro|(llWriteFile&fsAll(abi))|(llIoctlDev&fsAll(abi)))
	add("/proc", ro|(llWriteFile&fsAll(abi)))
	add("/sys", ro)
	// What the job itself needs: never carved (its state folder sits under the blocked ~/.kriya-host).
	for _, p := range pl.Runtime {
		rules = append(rules, llRule{p, rw})
	}
	for _, p := range pl.RuntimeRO {
		rules = append(rules, llRule{p, ro})
	}
	rules = append(rules, llRule{pl.Tmp, rw})
	return rules
}

type llRulesetAttr struct {
	fs     uint64
	net    uint64
	scoped uint64
}

type llPathBeneath struct {
	allowed  uint64
	parentFd int32
}

type llNetPort struct {
	allowed uint64
	port    uint64
}

// applyLandlock restricts this thread (and what it execs) to the rules; netPorts are the only TCP ports it may
// connect to when the network is limited (the proxy's, the harness's local server's). Binding is not limited: a
// listener reaches nothing by itself, and harnesses run local servers (OpenCode 2).
func applyLandlock(pl *guardPlan, netPorts ...int) error {
	abi := pl.ABI
	attr := llRulesetAttr{fs: fsAll(abi)}
	size := unsafe.Sizeof(uint64(0)) // ABI 1-3: fs only
	if abi >= 4 {
		size = 2 * unsafe.Sizeof(uint64(0))
		if pl.Network != "full" {
			attr.net = llNetConnect
		}
	}
	if abi >= 6 {
		size = unsafe.Sizeof(attr)
		attr.scoped = llScopeSignal
		if pl.Network != "full" {
			attr.scoped |= llScopeAbstractUnix
		}
	}
	fd, _, e := syscall.Syscall(sysLandlockCreateRuleset, uintptr(unsafe.Pointer(&attr)), size, 0)
	if e != 0 {
		return fmt.Errorf("landlock_create_ruleset: %v", e)
	}
	defer syscall.Close(int(fd))
	for _, r := range landlockRules(pl) {
		f, err := syscall.Open(r.Path, oPath|syscall.O_CLOEXEC, 0)
		if err != nil {
			continue // gone: nothing to allow
		}
		var st syscall.Stat_t
		rights := r.Rights & fsAll(abi)
		if syscall.Fstat(f, &st) == nil && st.Mode&syscall.S_IFMT != syscall.S_IFDIR {
			rights &= fileRights
		}
		pb := llPathBeneath{allowed: rights, parentFd: int32(f)}
		// struct landlock_path_beneath_attr is packed: 8 + 4 bytes.
		var buf [12]byte
		binary.LittleEndian.PutUint64(buf[:8], pb.allowed)
		binary.LittleEndian.PutUint32(buf[8:], uint32(pb.parentFd))
		_, _, e := syscall.Syscall6(sysLandlockAddRule, uintptr(fd), 1, uintptr(unsafe.Pointer(&buf[0])), 0, 0, 0)
		syscall.Close(f)
		if e != 0 {
			return fmt.Errorf("landlock_add_rule %s: %v", r.Path, e)
		}
	}
	if abi >= 4 && pl.Network != "full" {
		for _, p := range netPorts {
			if p <= 0 {
				continue
			}
			np := llNetPort{allowed: llNetConnect, port: uint64(p)}
			if _, _, e := syscall.Syscall6(sysLandlockAddRule, uintptr(fd), 2, uintptr(unsafe.Pointer(&np)), 0, 0, 0); e != 0 {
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

// cmdGuardInner: kriya-host guard-inner PLAN -- PROGRAM ARGS… (Landlock): sandbox this process, then exec PROGRAM.
func cmdGuardInner(args []string) {
	if len(args) < 3 || args[1] != "--" {
		fail("guard-inner <plan> -- <program> [args…]")
	}
	b, err := os.ReadFile(args[0])
	if err != nil {
		fail("guard-inner: %v", err)
	}
	var pl guardPlan
	if err := json.Unmarshal(b, &pl); err != nil {
		fail("guard-inner: %v", err)
	}
	prog, err := exec.LookPath(args[2])
	if err != nil {
		fail("%s: %v", args[2], err)
	}
	port := 0
	if pl.Network == "model" {
		for _, kv := range os.Environ() {
			if v, ok := strings.CutPrefix(kv, "HTTP_PROXY=http://127.0.0.1:"); ok {
				port, _ = strconv.Atoi(v)
			}
		}
		if port == 0 {
			fail("guard-inner: no proxy for network \"model\"")
		}
	}
	local, _ := strconv.Atoi(os.Getenv("KRIYA_GUARD_LOCAL_PORT"))
	// HS1b: the guard's Docker bridge (Docker approved), one more port.
	dport, _ := strconv.Atoi(os.Getenv("KRIYA_GUARD_DOCKER_PORT"))
	// Everything from here on this one thread: Landlock and seccomp apply to the thread that execs (and to what it
	// starts: the local server and the job, below, are started from it too).
	runtime.LockOSThread()
	if err := applyLandlock(&pl, port, local, dport); err != nil {
		fail("guard-inner: %v", err)
	}
	filter, err := seccompFilter(&pl, false)
	if err != nil {
		fail("guard-inner: %v", err)
	}
	if err := applySeccomp(filter); err != nil {
		fail("guard-inner: %v", err)
	}
	if len(pl.LocalServer) > 0 && local > 0 {
		os.Exit(runWithLocalServer(withPort(pl.LocalServer, local), local, args[2:]))
	}
	if err := syscall.Exec(prog, args[2:], os.Environ()); err != nil {
		fail("%s: %v", args[2], err)
	}
}

// ---------------------------------------------------------------- seccomp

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

// The syscalls a guarded job never needs: debugging others, keyrings, mounts, eBPF, kernel modules, io_uring
// (whose requests skip these checks).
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

// seccompFilter: the guard's filter. Always: the syscalls above and the terminal-injection ioctls (TIOCSTI,
// TIOCLINUX) fail with EPERM. With Landlock and a limited network (inBwrap false): new unix sockets (no path ones
// can be hidden from Landlock) and any inet socket but plain TCP (UDP, MPTCP, SCTP, raw) too.
func seccompFilter(pl *guardPlan, inBwrap bool) ([]sockFilter, error) {
	t, ok := scTable[runtime.GOARCH]
	if !ok {
		return nil, fmt.Errorf("no seccomp table for %s", runtime.GOARCH)
	}
	stmt := func(code uint16, k uint32) sockFilter { return sockFilter{Code: code, K: k} }
	jeq := func(k uint32, jt, jf uint8) sockFilter {
		return sockFilter{Code: bpfJMP | bpfJEQ | bpfK, Jt: jt, Jf: jf, K: k}
	}
	var p []sockFilter
	// Wrong architecture (a 32-bit or x32 call): refused.
	p = append(p, stmt(bpfLD|bpfW|bpfABS, 4), jeq(t.arch, 1, 0), stmt(bpfRET|bpfK, retEPERM))
	p = append(p, stmt(bpfLD|bpfW|bpfABS, 0))
	if runtime.GOARCH == "amd64" {
		// x32 syscalls (bit 30 set).
		p = append(p, sockFilter{Code: bpfJMP | 0x30 /*JGE*/ | bpfK, Jt: 0, Jf: 1, K: 0x40000000}, stmt(bpfRET|bpfK, retEPERM))
	}
	for _, n := range t.denied {
		p = append(p, jeq(n, 0, 1), stmt(bpfRET|bpfK, retEPERM))
	}
	// ioctl(fd, TIOCSTI|TIOCLINUX, …)
	p = append(p, jeq(t.ioctl, 0, 5), stmt(bpfLD|bpfW|bpfABS, 24), jeq(0x5412, 2, 0), jeq(0x541C, 1, 0), stmt(bpfRET|bpfK, retAllow), stmt(bpfRET|bpfK, retEPERM))
	p = append(p, stmt(bpfLD|bpfW|bpfABS, 0))
	limited := !inBwrap && pl.Network != "full"
	if !inBwrap {
		// socket(AF_UNIX, …): refused (socketpair stays); socket(AF_INET/6, SOCK_DGRAM): refused when limited.
		blockUnix := []sockFilter{jeq(t.socket, 0, 0), stmt(bpfLD|bpfW|bpfABS, 16), jeq(1 /*AF_UNIX*/, 0, 1), stmt(bpfRET|bpfK, retEPERM)}
		if limited {
			// socket(AF_INET/6, …) when limited: plain TCP only (SOCK_STREAM, protocol 0 or IPPROTO_TCP). Landlock's
			// network rules cover TCP alone, so UDP, MPTCP (262: a stream socket Landlock doesn't see, red team
			// 0.4.11), SCTP and raw sockets would get past the proxy's allow-list.
			blockUnix = append(blockUnix, jeq(2, 1, 0), jeq(10, 0, 8),
				stmt(bpfLD|bpfW|bpfABS, 24), sockFilter{Code: bpfALU | bpfAND | bpfK, K: 0xf}, jeq(1 /*SOCK_STREAM*/, 1, 0), stmt(bpfRET|bpfK, retEPERM),
				stmt(bpfLD|bpfW|bpfABS, 32), jeq(0, 2, 0), jeq(6 /*IPPROTO_TCP*/, 1, 0), stmt(bpfRET|bpfK, retEPERM))
		}
		blockUnix = append(blockUnix, stmt(bpfRET|bpfK, retAllow))
		// The first jump skips the whole block for any other syscall.
		blockUnix[0].Jf = uint8(len(blockUnix) - 1)
		p = append(p, blockUnix...)
	}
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
	// seccomp(SECCOMP_SET_MODE_FILTER, 0, prog) — no_new_privs is set already.
	nr := map[string]uintptr{"arm64": 277, "amd64": 317}[runtime.GOARCH]
	if _, _, e := syscall.Syscall(nr, 1, 0, uintptr(unsafe.Pointer(&prog))); e != 0 {
		return fmt.Errorf("seccomp: %v", e)
	}
	return nil
}

// seccompFile: the filter as bytes in an unlinked temp file, for bwrap --seccomp.
func seccompFile(p []sockFilter) (*os.File, error) {
	f, err := os.CreateTemp("", "kriya-guard-seccomp-")
	if err != nil {
		return nil, err
	}
	_ = os.Remove(f.Name())
	buf := make([]byte, 8*len(p))
	for i, s := range p {
		binary.LittleEndian.PutUint16(buf[8*i:], s.Code)
		buf[8*i+2], buf[8*i+3] = s.Jt, s.Jf
		binary.LittleEndian.PutUint32(buf[8*i+4:], s.K)
	}
	if _, err := f.Write(buf); err != nil {
		f.Close()
		return nil, err
	}
	_, _ = f.Seek(0, 0)
	return f, nil
}

// sortedRules: for tests and the log.
func sortedRules(rs []llRule) []string {
	out := make([]string, 0, len(rs))
	for _, r := range rs {
		out = append(out, r.Path)
	}
	sort.Strings(out)
	return out
}

// loopbackPeerUID: the user owning the other end of a loopback TCP connection (from /proc/net/tcp, tcp6).
func loopbackPeerUID(c net.Conn) (int, bool) {
	ra, ok1 := c.RemoteAddr().(*net.TCPAddr)
	la, ok2 := c.LocalAddr().(*net.TCPAddr)
	if !ok1 || !ok2 || !ra.IP.IsLoopback() {
		return 0, false
	}
	want := fmt.Sprintf(":%04X", ra.Port)
	other := fmt.Sprintf(":%04X", la.Port)
	for _, f := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n")[1:] {
			x := strings.Fields(line)
			// sl local rem st tx:rx tr:when retrnsmt uid …: the client's side has our port as its remote.
			if len(x) > 7 && strings.HasSuffix(x[1], want) && strings.HasSuffix(x[2], other) {
				uid, err := strconv.Atoi(x[7])
				return uid, err == nil
			}
		}
	}
	return 0, false
}
