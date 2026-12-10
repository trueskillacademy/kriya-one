//go:build linux

package main

// JAIL3 (a): stopping what a session's own commands started, and reaping what they leave behind.
//
// Every jailed command enters its own Landlock domain, and with signal scoping (ABI 6+) a process can only signal
// processes in its own domain or one nested in it: a server one command started (`nohup python3 -m http.server &`)
// can't be stopped by the next command ("kill: … Operation not permitted"), and it lived until the container
// restarted. Domains can't be shared or widened, so the fix is a broker outside them:
//
//   - the jail's parent (unjailed, one per command, already the network proxy) also listens on a loopback control
//     port with a random key, given to the command as KRIYA_JAIL_CTL=127.0.0.1:PORT/KEY. `kriya-jail stop PID|:PORT`
//     inside the command asks it; it signals the target (and what it started) only when the target is a jailed process
//     (KRIYA_JAILED=1 and no_new_privs) of the parent's own session (UPA_SESSION, which the server set in the engine's
//     environment: the command can't change the parent's). The engine, Kriya's processes, the browser, an app
//     backend and another worker's commands never match; a nested jail start's parent sits inside the command's own
//     domain, so it can't signal anything the command couldn't.
//   - `kriya-jail reap` (the server runs it as the session user, unjailed): every jailed process of a session when
//     the worker finishes or is stopped, or the master starts a new conversation; and orphans: jailed processes of a
//     session the server no longer runs, older than a limit.
//
// pidfd_open + pidfd_send_signal: the process checked is the process signalled (no pid reuse race).

import (
	"bufio"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	sysPidfdSendSignal = 424 // same number on amd64 and arm64
	sysPidfdOpen       = 434
)

// procInfo: what the broker and the reaper need about one process (from /proc, this uid's are readable).
type procInfo struct {
	Pid, PPid int
	Start     uint64 // clock ticks after boot
	Session   string // UPA_SESSION in its environment
	Jailed    bool   // KRIYA_JAILED=1 in its environment and under no_new_privs (JAIL2: the marker alone proves nothing)
	NNP       bool
	State     byte
	Cmd       string
}

func readProc(pid int) (procInfo, bool) {
	p := procInfo{Pid: pid}
	dir := "/proc/" + strconv.Itoa(pid)
	b, err := os.ReadFile(dir + "/stat")
	if err != nil {
		return p, false
	}
	s := string(b)
	i := strings.LastIndexByte(s, ')')
	if i < 0 {
		return p, false
	}
	f := strings.Fields(s[i+1:])
	if len(f) < 20 {
		return p, false
	}
	p.State = f[0][0]
	p.PPid, _ = strconv.Atoi(f[1])
	p.Start, _ = strconv.ParseUint(f[19], 10, 64)
	if st, err := os.ReadFile(dir + "/status"); err == nil {
		for _, l := range strings.Split(string(st), "\n") {
			if strings.HasPrefix(l, "NoNewPrivs:") {
				p.NNP = strings.TrimSpace(strings.TrimPrefix(l, "NoNewPrivs:")) == "1"
			}
		}
	}
	marker := false
	if env, err := os.ReadFile(dir + "/environ"); err == nil {
		for _, kv := range strings.Split(string(env), "\x00") {
			switch {
			case kv == "KRIYA_JAILED=1":
				marker = true
			case strings.HasPrefix(kv, "UPA_SESSION="):
				p.Session = kv[len("UPA_SESSION="):]
			}
		}
	}
	p.Jailed = marker && p.NNP
	if c, err := os.ReadFile(dir + "/cmdline"); err == nil {
		p.Cmd = strings.TrimSpace(strings.ReplaceAll(string(c), "\x00", " "))
		if len(p.Cmd) > 160 {
			p.Cmd = p.Cmd[:160] + "…"
		}
	}
	return p, true
}

func listProcs() map[int]procInfo {
	out := map[int]procInfo{}
	ents, _ := os.ReadDir("/proc")
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		if p, ok := readProc(pid); ok {
			out[pid] = p
		}
	}
	return out
}

// withDescendants: roots and every process below them that is under no_new_privs (a child of a jailed process is
// always in its domain or a nested one: started by the same command, whatever its environment says now).
func withDescendants(all map[int]procInfo, roots []int) []int {
	kids := map[int][]int{}
	for _, p := range all {
		kids[p.PPid] = append(kids[p.PPid], p.Pid)
	}
	seen := map[int]bool{}
	var out []int
	var walk func(int)
	walk = func(pid int) {
		if seen[pid] {
			return
		}
		seen[pid] = true
		out = append(out, pid)
		for _, k := range kids[pid] {
			if all[k].NNP {
				walk(k)
			}
		}
	}
	for _, r := range roots {
		walk(r)
	}
	return out
}

// listenerPids: the processes holding a socket listening on TCP port (any local address).
func listenerPids(port int) []int {
	want := fmt.Sprintf(":%04X", port)
	inodes := map[string]bool{}
	for _, f := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n")[1:] {
			x := strings.Fields(line)
			if len(x) > 9 && x[3] == "0A" && strings.HasSuffix(x[1], want) && x[9] != "0" {
				inodes["socket:["+x[9]+"]"] = true
			}
		}
	}
	if len(inodes) == 0 {
		return nil
	}
	var out []int
	procs, _ := os.ReadDir("/proc")
	for _, d := range procs {
		pid, err := strconv.Atoi(d.Name())
		if err != nil {
			continue
		}
		fds, err := os.ReadDir("/proc/" + d.Name() + "/fd")
		if err != nil {
			continue
		}
		for _, fd := range fds {
			if l, _ := os.Readlink("/proc/" + d.Name() + "/fd/" + fd.Name()); inodes[l] {
				out = append(out, pid)
				break
			}
		}
	}
	return out
}

// JAIL4: loopbackVerdict: may a command of `session` reach a loopback listener held by these processes? Only a jailed
// listener (as before), and only one of the same session or of none (an app backend's `kriya-jail run`): not another
// worker's test server. Holders are read from /proc after the socket is found (listenerPids), as the stop broker does.
func loopbackVerdict(holders []procInfo, session string) (bool, string) {
	if len(holders) == 0 {
		return false, "no listener of this user's"
	}
	for _, h := range holders {
		if !h.Jailed {
			return false, "not a jailed listener"
		}
		if h.Session != "" && h.Session != session {
			return false, "another session's listener"
		}
	}
	return true, ""
}

// sessionListener: the loopback port's listener, may this session's command reach it?
func sessionListener(port int, session string) bool {
	var hs []procInfo
	for _, pid := range listenerPids(port) {
		if p, ok := readProc(pid); ok {
			hs = append(hs, p)
		}
	}
	ok, _ := loopbackVerdict(hs, session)
	return ok
}

var errNotOurs = errors.New("not a process this session's commands started")

// signalIf: signal pid only if it (checked after pinning it with a pidfd) passes ok.
func signalIf(pid int, sig syscall.Signal, ok func(procInfo) bool) error {
	fd, _, e := syscall.Syscall(sysPidfdOpen, uintptr(pid), 0, 0)
	if e != 0 {
		if e == syscall.ENOSYS { // Linux < 5.3: check, then kill
			if p, found := readProc(pid); !found || !ok(p) {
				return errNotOurs
			}
			return syscall.Kill(pid, sig)
		}
		return e
	}
	defer syscall.Close(int(fd))
	p, found := readProc(pid)
	if !found {
		return syscall.ESRCH
	}
	if !ok(p) {
		return errNotOurs
	}
	if _, _, e := syscall.Syscall6(sysPidfdSendSignal, fd, 0, 0, 0, 0, 0); e != 0 {
		return e // gone since: /proc was someone else's
	}
	if _, _, e := syscall.Syscall6(sysPidfdSendSignal, fd, uintptr(sig), 0, 0, 0, 0); e != 0 {
		return e
	}
	return nil
}

func gone(pid int) bool {
	p, ok := readProc(pid)
	return !ok || p.State == 'Z' || p.State == 'X'
}

func waitAllGone(pids []int, d time.Duration) []int {
	end := time.Now().Add(d)
	for {
		var left []int
		for _, p := range pids {
			if !gone(p) {
				left = append(left, p)
			}
		}
		if len(left) == 0 || time.Now().After(end) {
			return left
		}
		time.Sleep(50 * time.Millisecond)
	}
}

var sigNames = map[string]syscall.Signal{"HUP": syscall.SIGHUP, "INT": syscall.SIGINT, "QUIT": syscall.SIGQUIT, "KILL": syscall.SIGKILL, "TERM": syscall.SIGTERM,
	"USR1": syscall.SIGUSR1, "USR2": syscall.SIGUSR2, "STOP": syscall.SIGSTOP, "CONT": syscall.SIGCONT}

func parseSignal(s string) (syscall.Signal, bool) {
	s = strings.TrimPrefix(strings.ToUpper(s), "SIG")
	if n, err := strconv.Atoi(s); err == nil && n > 0 && n < 65 {
		return syscall.Signal(n), true
	}
	sig, ok := sigNames[s]
	return sig, ok
}

func ends(sig syscall.Signal) bool {
	return sig == syscall.SIGTERM || sig == syscall.SIGKILL || sig == syscall.SIGINT || sig == syscall.SIGQUIT || sig == syscall.SIGHUP
}

// ---------------------------------------------------------------- the broker (in the jail's parent)

type ctlServer struct {
	ln      net.Listener
	key     string
	session string
	audit   func(map[string]any)
	// proxyURL: the jail's network proxy for this command ("" when the network isn't limited), GH1.
	proxyURL string
}

type stopReq struct {
	Key     string   `json:"key"`
	Op      string   `json:"op"`
	Targets []string `json:"targets"`
	Signal  int      `json:"signal"`
	NoTree  bool     `json:"noTree,omitempty"`
}

type stopRes struct {
	Target string `json:"target"`
	Pid    int    `json:"pid,omitempty"`
	OK     bool   `json:"ok"`
	Exited bool   `json:"exited,omitempty"`
	Also   []int  `json:"also,omitempty"`
	Cmd    string `json:"cmd,omitempty"`
	Error  string `json:"error,omitempty"`
}

func startCtl(session string, audit func(map[string]any)) (*ctlServer, error) {
	k := make([]byte, 16)
	if _, err := rand.Read(k); err != nil {
		return nil, err
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	c := &ctlServer{ln: ln, key: hex.EncodeToString(k), session: session, audit: audit}
	go c.serve()
	return c, nil
}

func (c *ctlServer) Port() int   { return c.ln.Addr().(*net.TCPAddr).Port }
func (c *ctlServer) Env() string { return "KRIYA_JAIL_CTL=" + c.ln.Addr().String() + "/" + c.key }

func (c *ctlServer) serve() {
	for {
		conn, err := c.ln.Accept()
		if err != nil {
			return
		}
		go c.handle(conn)
	}
}

func (c *ctlServer) handle(conn net.Conn) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	line, err := bufio.NewReader(conn).ReadBytes('\n')
	if err != nil && len(line) == 0 {
		return
	}
	var req stopReq
	if json.Unmarshal(line, &req) != nil || subtle.ConstantTimeCompare([]byte(req.Key), []byte(c.key)) != 1 {
		_, _ = conn.Write([]byte(`{"error":"refused: not this command's jail key"}` + "\n"))
		return
	}
	if req.Op == "credential" {
		// GH1 (gitcred_linux.go): the GitHub sign-in for git's https transport or the gh wrapper, after checking who asks.
		b, _ := json.Marshal(c.credential(conn, line))
		_, _ = conn.Write(append(b, '\n'))
		return
	}
	if req.Op != "stop" {
		_, _ = conn.Write([]byte(`{"error":"unknown op"}` + "\n"))
		return
	}
	b, _ := json.Marshal(map[string]any{"results": c.stop(req)})
	_, _ = conn.Write(append(b, '\n'))
}

// ours: a jailed process of this broker's session.
func (c *ctlServer) ours(p procInfo) bool {
	return c.session != "" && p.Jailed && p.Session == c.session
}

func (c *ctlServer) stop(req stopReq) []stopRes {
	sig := syscall.Signal(req.Signal)
	if sig <= 0 || sig > 64 {
		sig = syscall.SIGTERM
	}
	all := listProcs()
	var res []stopRes
	var wait []int
	for _, t := range req.Targets {
		var pids []int
		if strings.HasPrefix(t, ":") {
			port, err := strconv.Atoi(t[1:])
			if err != nil || port <= 0 || port > 65535 {
				res = append(res, stopRes{Target: t, Error: "not a port"})
				continue
			}
			for _, pid := range listenerPids(port) {
				if c.ours(all[pid]) {
					pids = append(pids, pid)
				}
			}
			if len(pids) == 0 {
				res = append(res, stopRes{Target: t, Error: "no process of this session listens on port " + t[1:]})
				continue
			}
		} else {
			pid, err := strconv.Atoi(t)
			if err != nil || pid <= 1 {
				res = append(res, stopRes{Target: t, Error: "not a pid"})
				continue
			}
			pids = []int{pid}
		}
		for _, pid := range pids {
			r := stopRes{Target: t, Pid: pid, Cmd: all[pid].Cmd}
			if err := signalIf(pid, sig, c.ours); err != nil {
				r.Error = err.Error()
				if err == errNotOurs {
					r.Cmd = ""
					r.Error = "refused: " + err.Error() + " (another worker's, Kriya's, the browser's or the engine's): a session can stop only what its own commands started"
				}
			} else {
				r.OK = true
				wait = append(wait, pid)
				if !req.NoTree {
					for _, d := range withDescendants(all, []int{pid})[1:] {
						if signalIf(d, sig, func(p procInfo) bool { return p.NNP }) == nil {
							r.Also = append(r.Also, d)
							wait = append(wait, d)
						}
					}
				}
			}
			if c.audit != nil {
				c.audit(map[string]any{"event": "stop", "session": c.session, "target": pid, "signal": int(sig), "ok": r.OK, "error": r.Error})
			}
			res = append(res, r)
		}
	}
	if ends(sig) && len(wait) > 0 {
		left := map[int]bool{}
		for _, p := range waitAllGone(wait, 3*time.Second) {
			left[p] = true
		}
		for i := range res {
			res[i].Exited = res[i].OK && !left[res[i].Pid]
		}
	}
	return res
}

// ---------------------------------------------------------------- kriya-jail stop (inside the command)

const stopUsage = "usage: kriya-jail stop [-SIGNAL | -s SIGNAL] [--no-tree] PID|:PORT…  (TERM by default; -9 to force)"

func cmdStop(args []string) {
	sig := syscall.SIGTERM
	noTree := false
	var targets []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--no-tree":
			noTree = true
		case a == "-s" || a == "--signal":
			if i+1 >= len(args) {
				fail("%s", stopUsage)
			}
			i++
			s, ok := parseSignal(args[i])
			if !ok {
				fail("unknown signal %q", args[i])
			}
			sig = s
		case a == "-h" || a == "--help":
			fmt.Println(stopUsage)
			return
		case a == "--port" && i+1 < len(args):
			i++
			targets = append(targets, ":"+args[i])
		case strings.HasPrefix(a, "-") && len(a) > 1:
			s, ok := parseSignal(a[1:])
			if !ok {
				fail("unknown option or signal %q; %s", a, stopUsage)
			}
			sig = s
		case strings.HasPrefix(a, "port:"):
			targets = append(targets, ":"+a[5:])
		default:
			targets = append(targets, a)
		}
	}
	if len(targets) == 0 {
		fail("%s", stopUsage)
	}
	ctl := os.Getenv("KRIYA_JAIL_CTL")
	if ctl == "" {
		os.Exit(stopLocal(targets, sig, noTree))
	}
	addr, key, _ := strings.Cut(ctl, "/")
	conn, err := net.DialTimeout("tcp", addr, 5*time.Second)
	if err != nil {
		fail("stop: this command's jail parent isn't reachable (%v): run kriya-jail stop as a command of its own, not from a background process", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(20 * time.Second))
	b, _ := json.Marshal(stopReq{Key: key, Op: "stop", Targets: targets, Signal: int(sig), NoTree: noTree})
	if _, err := conn.Write(append(b, '\n')); err != nil {
		fail("stop: %v", err)
	}
	line, _ := bufio.NewReader(conn).ReadBytes('\n')
	var out struct {
		Results []stopRes `json:"results"`
		Error   string    `json:"error"`
	}
	if json.Unmarshal(line, &out) != nil {
		fail("stop: no answer from the jail's parent")
	}
	if out.Error != "" {
		fail("stop: %s", out.Error)
	}
	os.Exit(printStop(out.Results, sig))
}

func printStop(rs []stopRes, sig syscall.Signal) int {
	code := 0
	for _, r := range rs {
		switch {
		case !r.OK:
			code = 1
			who := r.Target
			if r.Pid > 0 && !strings.HasPrefix(r.Target, ":") {
				who = strconv.Itoa(r.Pid)
			}
			fmt.Fprintf(os.Stderr, "kriya-jail stop: %s: %s\n", who, r.Error)
		case !ends(sig):
			fmt.Printf("signalled %d (%s)\n", r.Pid, r.Cmd)
		case r.Exited:
			fmt.Printf("stopped %d (%s)%s\n", r.Pid, r.Cmd, also(r.Also))
		default:
			code = 1
			fmt.Printf("signalled %d (%s)%s: still running after 3 s; force it with kriya-jail stop -9 %d\n", r.Pid, r.Cmd, also(r.Also), r.Pid)
		}
	}
	return code
}

func also(p []int) string {
	if len(p) == 0 {
		return ""
	}
	s := make([]string, len(p))
	for i, x := range p {
		s[i] = strconv.Itoa(x)
	}
	return " and what it started: " + strings.Join(s, " ")
}

// stopLocal: no broker (an unjailed shell, or no session): a plain kill, by pid or port, with its tree.
func stopLocal(targets []string, sig syscall.Signal, noTree bool) int {
	all := listProcs()
	var rs []stopRes
	for _, t := range targets {
		var pids []int
		if strings.HasPrefix(t, ":") {
			port, _ := strconv.Atoi(t[1:])
			pids = listenerPids(port)
			if len(pids) == 0 {
				rs = append(rs, stopRes{Target: t, Error: "nothing of this user listens on port " + t[1:]})
			}
		} else if pid, err := strconv.Atoi(t); err == nil && pid > 1 {
			pids = []int{pid}
		} else {
			rs = append(rs, stopRes{Target: t, Error: "not a pid"})
		}
		for _, pid := range pids {
			r := stopRes{Target: t, Pid: pid, Cmd: all[pid].Cmd}
			if err := syscall.Kill(pid, sig); err != nil {
				r.Error = err.Error()
				if err == syscall.EPERM && os.Getenv("KRIYA_JAILED") == "1" {
					r.Error += " (this command has no jail parent to ask: it can stop only what it started itself)"
				}
			} else {
				r.OK = true
				if !noTree {
					for _, d := range withDescendants(all, []int{pid})[1:] {
						if syscall.Kill(d, sig) == nil {
							r.Also = append(r.Also, d)
						}
					}
				}
				if ends(sig) {
					r.Exited = len(waitAllGone([]int{pid}, 3*time.Second)) == 0
				}
			}
			rs = append(rs, r)
		}
	}
	return printStop(rs, sig)
}

// ---------------------------------------------------------------- kriya-jail reap (the server, as the session user)

type reaped struct {
	Pid     int    `json:"pid"`
	Session string `json:"session"`
	Cmd     string `json:"cmd"`
	Signal  string `json:"signal"`
}

// cmdReap: kriya-jail reap --session NAME[,NAME…] | --orphans --live NAME,… --older-than DURATION  [--grace DURATION]
// Prints one JSON line: {"reaped":[…],"left":[…]}.
func cmdReap(args []string) {
	sessions := map[string]bool{}
	live := map[string]bool{}
	orphans := false
	older, grace := 6*time.Hour, 3*time.Second
	for i := 0; i < len(args); i++ {
		next := func() string {
			if i+1 >= len(args) {
				fail("reap: %s needs a value", args[i])
			}
			i++
			return args[i]
		}
		switch args[i] {
		case "--session":
			for _, s := range strings.Split(next(), ",") {
				if s = strings.TrimSpace(s); s != "" {
					sessions[s] = true
				}
			}
		case "--orphans":
			orphans = true
		case "--live":
			for _, s := range strings.Split(next(), ",") {
				if s = strings.TrimSpace(s); s != "" {
					live[s] = true
				}
			}
		case "--older-than", "--grace":
			k := args[i]
			d, err := time.ParseDuration(next())
			if err != nil || d < 0 {
				fail("reap: %s: %v", k, err)
			}
			if k == "--grace" {
				grace = d
			} else {
				older = d
			}
		default:
			fail("reap: unknown argument %q (--session NAME | --orphans --live NAMES --older-than DURATION)", args[i])
		}
	}
	if len(sessions) == 0 && !orphans {
		fail("reap: --session NAME or --orphans")
	}
	all := listProcs()
	up := uptimeTicks()
	// Never this process or what runs it.
	mine := map[int]bool{}
	for p := os.Getpid(); p > 1 && !mine[p]; p = all[p].PPid {
		mine[p] = true
	}
	var roots []int
	for pid, p := range all {
		if !p.Jailed || p.Session == "" || mine[pid] {
			continue
		}
		if sessions[p.Session] || (orphans && !live[p.Session] && up > p.Start && time.Duration(up-p.Start)*time.Second/100 >= older) {
			roots = append(roots, pid)
		}
	}
	sort.Ints(roots)
	var targets []int
	for _, pid := range withDescendants(all, roots) {
		if !mine[pid] {
			targets = append(targets, pid)
		}
	}
	out := struct {
		Reaped []reaped `json:"reaped"`
		Left   []int    `json:"left"`
	}{Reaped: []reaped{}, Left: []int{}}
	jailedOnly := func(p procInfo) bool { return p.NNP }
	var sent []int
	for _, pid := range targets {
		if signalIf(pid, syscall.SIGTERM, jailedOnly) == nil {
			sent = append(sent, pid)
			out.Reaped = append(out.Reaped, reaped{Pid: pid, Session: all[pid].Session, Cmd: all[pid].Cmd, Signal: "TERM"})
		}
	}
	left := waitAllGone(sent, grace)
	for _, pid := range left {
		_ = signalIf(pid, syscall.SIGKILL, jailedOnly)
		for i := range out.Reaped {
			if out.Reaped[i].Pid == pid {
				out.Reaped[i].Signal = "KILL"
			}
		}
	}
	out.Left = append(out.Left, waitAllGone(left, 2*time.Second)...)
	b, _ := json.Marshal(out)
	fmt.Println(string(b))
}

// uptimeTicks: seconds since boot in clock ticks (USER_HZ, 100 on Linux for every architecture Kriya runs on).
func uptimeTicks() uint64 {
	b, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return 0
	}
	f := strings.Fields(string(b))
	if len(f) == 0 {
		return 0
	}
	s, _ := strconv.ParseFloat(f[0], 64)
	return uint64(s * 100)
}

// ---------------------------------------------------------------- the hint where kill is refused

// shellHints: bash functions (exported through the environment, so every bash in the command has them, login or
// not) that wrap kill, pkill and killall: they run the real one and, when it was refused for a process that exists,
// say how to stop it. Nothing else changes (same output, same exit status).
func shellHints(env []string, self string) []string {
	why := "each command runs in its own jail, so it can't signal what an earlier command started. Stop it with: " + self + " stop "
	tail := " (or " + self + " stop :PORT; -9 to force). Only what this session's own commands started can be stopped."
	hint := why + "PID" + tail
	q := func(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
	kill := `() { builtin kill "$@"; local __kr=$? __ka; if [ $__kr -ne 0 ]; then for __ka in "$@"; do case $__ka in ''|-*|%*|*[!0-9]*) ;; *) if [ -e /proc/$__ka ] && ! builtin kill -0 $__ka 2>/dev/null; then printf '%s\n' "kill: $__ka: "` + q(why) + `"$__ka"` + q(tail) + ` >&2; break; fi;; esac; done; fi; return $__kr; }`
	ext := func(name string) string {
		return `() { local __ke __kr; { __ke=$(command ` + name + ` "$@" 2>&1 >&3 3>&-); __kr=$?; } 3>&1; [ -z "$__ke" ] || printf '%s\n' "$__ke" >&2; case $__ke in *'not permitted'*) printf '%s\n' "` + name + `: "` + q(hint) + ` >&2;; esac; return $__kr; }`
	}
	add := map[string]string{"BASH_FUNC_kill%%": kill, "BASH_FUNC_pkill%%": ext("pkill"), "BASH_FUNC_killall%%": ext("killall")}
	out := make([]string, 0, len(env)+len(add))
	for _, kv := range env {
		k, _, _ := strings.Cut(kv, "=")
		if _, ok := add[k]; !ok {
			out = append(out, kv)
		}
	}
	for _, k := range []string{"BASH_FUNC_kill%%", "BASH_FUNC_pkill%%", "BASH_FUNC_killall%%"} {
		out = append(out, k+"="+add[k])
	}
	return out
}
