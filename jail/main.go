// kriya-jail (SEC1): runs a command an agent asked for under Landlock + seccomp, with secret environment variables
// cleared and the network limited to an allow-list, so it can't read the engines' sign-ins, Kriya's state, the
// browser profile or keys, nor write hooks, settings, memory or the approvals store. The engines themselves are not
// jailed: they reach it as their shell (docs: DESIGN.md of SEC1, docker/jail/README.md).
//
//	/opt/upa/jail/bin/bash -c CMD        (a link named bash or sh: the jailed /bin/bash or /bin/sh)
//	kriya-jail run [--] PROGRAM ARGS…    (the server's app backends)
//	kriya-jail status                    (JSON: is Landlock there, which ABI, can it limit the network)
//	kriya-jail canary-watch FILE         (the server, as upa: one JSON line per open of the canary file)
//	kriya-jail rules                     (the resolved plan, for tests and support)
//	kriya-jail stop [-SIG] PID|:PORT…    (inside a command: stop what this session's commands started, JAIL3)
//	kriya-jail reap --session NAME | --orphans --live NAMES --older-than D   (the server, as the session user)
//	git-credential-kriya get             (a link: git's credential helper for github.com, GH1 gitcred.go)
//	gh ARGS…                             (a link at /usr/local/bin/gh: the real gh with the GitHub sign-in, GH1)
package main

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

func fail(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "kriya-jail: "+format+"\n", a...)
	os.Exit(126)
}

func main() {
	a0 := filepath.Base(os.Args[0])
	switch strings.TrimPrefix(a0, "-") {
	case credHelperName: // GH1: git's credential helper for github.com (gitcred.go)
		cmdGitCredential(os.Args[1:])
		return
	case ghWrapperName: // GH1: /usr/local/bin/gh
		cmdGhWrapper(os.Args[1:])
		return
	case "bash":
		jailExec(shellPath("KRIYA_JAIL_BASH", "/bin/bash"), os.Args)
	case "sh":
		jailExec(shellPath("KRIYA_JAIL_SH", "/bin/sh"), os.Args)
	}
	if len(os.Args) < 2 {
		fail("usage: kriya-jail run [--] PROGRAM ARGS… | status | canary-watch FILE | rules | stop PID|:PORT | reap …")
	}
	switch os.Args[1] {
	case "run":
		args := os.Args[2:]
		if len(args) > 0 && args[0] == "--" {
			args = args[1:]
		}
		if len(args) == 0 {
			fail("run: no program")
		}
		prog, err := exec.LookPath(args[0])
		if err != nil {
			fail("%s: %v", args[0], err)
		}
		jailExec(prog, args)
	case "inner":
		cmdInner(os.Args[2:])
	case "status":
		cmdStatus()
	case "canary-watch":
		if len(os.Args) < 3 {
			fail("canary-watch FILE")
		}
		cmdCanaryWatch(os.Args[2])
	case "rules":
		cmdRules()
	case "stop":
		cmdStop(os.Args[2:])
	case "reap":
		cmdReap(os.Args[2:])
	case "drain":
		cmdDrain()
	default:
		fail("unknown command %q", os.Args[1])
	}
}

// shellPath: the real shell behind the link (an env override for tests only matters outside the jail).
func shellPath(k, def string) string {
	if v := os.Getenv(k); v != "" && filepath.IsAbs(v) {
		return v
	}
	return def
}

// jailExec: run prog (argv[0] kept as given) in the jail. Never returns.
func jailExec(prog string, argv []string) {
	environ := os.Environ()
	env := envMap(environ)
	// Already inside the jail (a jailed command starting bash): the outer jail applies, nothing to add. Clearing the
	// marker only makes the jail apply again (Landlock layers narrow, never widen).
	// The marker alone is not proof (JAIL2): an unjailed process can carry it (code-server kept it from resolving its
	// shell environment through the jailed shell), so it counts only under no_new_privs, which every jailed process has.
	if (env["KRIYA_JAILED"] == "1" && noNewPrivs()) || env["KRIYA_JAIL"] == "off" {
		execOrFail(prog, argv, environ)
	}
	abi := landlockABI()
	if abi < 1 {
		// Degraded: no Landlock in this kernel. The server shows it (Settings badge, one inbox notice); the command
		// runs as before rather than not at all.
		execOrFail(prog, argv, environ)
	}
	pol, err := loadPolicy(env)
	if err != nil {
		fail("no jail policy (%v): refusing to run the command unjailed; set KRIYA_JAIL=off in the server's environment to turn the jail off", err)
	}
	pl := resolvePlan(pol, env)
	clean := append(packageEnv(scrubEnv(environ, pol), pol), "KRIYA_JAILED=1")
	limited := netLimited(pl, abi)
	// JAIL3: a session's command (UPA_SESSION, set by the server for the engine) keeps this process outside the jail
	// as the broker for `kriya-jail stop` (proc_linux.go): with signal scoping (ABI 6+) the command can't signal what
	// an earlier one started. Without a session (an app backend's `kriya-jail run`) nothing can ask it: exec in place.
	session := env["UPA_SESSION"]
	if !limited && session == "" {
		enterAndExec(pl, abi, nil, prog, argv, clean)
	}
	self, err := os.Executable()
	if err != nil {
		fail("%v", err)
	}
	audit := auditLogger(env["KRIYA_JAIL_LOG"])
	cenv := clean
	var ctl *ctlServer
	if session != "" {
		c, err := startCtl(session, audit)
		if err != nil {
			fail("control port: %v", err)
		}
		ctl = c
		cenv = append(cenv, c.Env())
		if abi >= 6 {
			cenv = shellHints(cenv, self)
		}
	}
	if limited {
		// A limited network: this process also stays outside as the allow-list proxy; the child enters the jail.
		px, err := startProxy(pl, audit, session)
		if err != nil {
			fail("proxy: %v", err)
		}
		cenv = append(append(cenv, px.Env()...), "KRIYA_JAIL_PROXY_PORT="+strconv.Itoa(px.Port()))
		if ctl != nil {
			ctl.proxyURL = "http://" + px.ln.Addr().String() // GH1: git must reach GitHub through this proxy only
		}
	}
	cmd := &exec.Cmd{Path: self, Args: append([]string{"kriya-jail", "inner", prog}, argv...), Env: cenv, Stdin: os.Stdin, Stdout: os.Stdout, Stderr: os.Stderr}
	// SB1: a refused file is said in plain words after the error line, and logged (explain.go). Not for a terminal.
	finish := func() {}
	if env["KRIYA_JAIL_EXPLAIN"] != "0" && !isTTY(os.Stderr) {
		if f, err := scanStderr(cmd, pl, audit, session); err == nil {
			finish = f
		}
	}
	code := runChild(cmd, finish)
	os.Exit(code)
}

func execOrFail(prog string, argv, env []string) {
	if err := syscall.Exec(prog, argv, env); err != nil {
		fail("%s: %v", prog, err)
	}
}

// enterAndExec: Landlock + seccomp on this thread, then exec (the jail stays with the program and its children).
// ports: the loopback ports the jail may connect to when the network is limited (the parent's proxy and control port).
func enterAndExec(pl *Plan, abi int, ports []int, prog string, argv, env []string) {
	runtime.LockOSThread()
	if err := applyLandlock(pl, abi, ports...); err != nil {
		fail("%v", err)
	}
	f, err := seccompFilter(netLimited(pl, abi))
	if err != nil {
		fail("%v", err)
	}
	if err := applySeccomp(f); err != nil {
		fail("%v", err)
	}
	execOrFail(prog, argv, env)
}

// cmdInner: kriya-jail inner PROG ARGV… (started by jailExec with the clean env and the proxy's port).
func cmdInner(args []string) {
	if len(args) < 2 {
		fail("inner PROG ARGV…")
	}
	environ := os.Environ()
	env := envMap(environ)
	pol, err := loadPolicy(env)
	if err != nil {
		fail("no jail policy: %v", err)
	}
	pl := resolvePlan(pol, env)
	port, _ := strconv.Atoi(env["KRIYA_JAIL_PROXY_PORT"])
	if port == 0 && netLimited(pl, landlockABI()) {
		fail("inner: no proxy port")
	}
	ports := []int{port}
	if ctl := env["KRIYA_JAIL_CTL"]; ctl != "" {
		addr, _, _ := strings.Cut(ctl, "/")
		if _, p, err := net.SplitHostPort(addr); err == nil {
			cp, _ := strconv.Atoi(p)
			ports = append(ports, cp)
		}
	}
	enterAndExec(pl, landlockABI(), ports, args[0], args[1:], environ)
}

// runChild: start, forward the usual signals, and exit the way the child did.
func runChild(cmd *exec.Cmd, afterExit func()) int {
	sigs := make(chan os.Signal, 8)
	signal.Notify(sigs, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGQUIT, syscall.SIGUSR1, syscall.SIGUSR2, syscall.SIGWINCH, syscall.SIGCONT, syscall.SIGTSTP)
	if err := cmd.Start(); err != nil {
		fail("%v", err)
	}
	go func() {
		for s := range sigs {
			_ = cmd.Process.Signal(s)
		}
	}()
	err := cmd.Wait()
	signal.Stop(sigs)
	afterExit()
	if err == nil {
		return 0
	}
	if ee, ok := err.(*exec.ExitError); ok {
		if ws, ok := ee.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
			signal.Reset(ws.Signal())
			_ = syscall.Kill(os.Getpid(), ws.Signal())
			time.Sleep(100 * time.Millisecond)
			return 128 + int(ws.Signal())
		}
		return ee.ExitCode()
	}
	return 126
}

var auditMu sync.Mutex

// auditLogger: JSON lines appended to the server's jail log (state/logs/jail.jsonl), when it gave one.
func auditLogger(file string) func(map[string]any) {
	return func(ev map[string]any) {
		ev["at"] = time.Now().UTC().Format(time.RFC3339)
		ev["pid"] = os.Getpid()
		b, _ := json.Marshal(ev)
		if file == "" {
			return
		}
		auditMu.Lock()
		defer auditMu.Unlock()
		if f, err := os.OpenFile(file, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o660); err == nil {
			_, _ = f.Write(append(b, '\n'))
			f.Close()
		}
	}
}

type status struct {
	Available bool   `json:"available"`
	ABI       int    `json:"abi"`
	Network   bool   `json:"network"`
	Seccomp   bool   `json:"seccomp"`
	Policy    string `json:"policy"`
	Reason    string `json:"reason,omitempty"`
}

func cmdStatus() {
	env := envMap(os.Environ())
	s := status{ABI: landlockABI(), Policy: "ok"}
	s.Available = s.ABI >= 1
	s.Network = s.ABI >= 4
	_, err := seccompFilter(false)
	s.Seccomp = err == nil
	if _, err := loadPolicy(env); err != nil {
		s.Policy = err.Error()
	}
	switch {
	case !s.Available:
		s.Reason = "this kernel has no Landlock (Linux 5.13+ with landlock in the LSM list): commands run unjailed"
	case !s.Network:
		s.Reason = fmt.Sprintf("Landlock ABI %d can't limit the network (Linux 6.7+ can): folders are jailed, the network is not", s.ABI)
	}
	b, _ := json.Marshal(s)
	fmt.Println(string(b))
}

func cmdRules() {
	env := envMap(os.Environ())
	pol, err := loadPolicy(env)
	if err != nil {
		fail("%v", err)
	}
	pl := resolvePlan(pol, env)
	abi := landlockABI()
	out := map[string]any{"abi": abi, "hide": pl.Hide, "rw": pl.RW, "ro": pl.RO, "net": pl.Net, "netLimited": netLimited(pl, abi), "canary": pl.Canary}
	var rs []string
	for _, r := range rules(pl, max(abi, 1)) {
		rs = append(rs, r.Path)
	}
	out["rules"] = rs
	b, _ := json.MarshalIndent(out, "", " ")
	fmt.Println(string(b))
}

// noNewPrivs: is this process under no_new_privs (PR_GET_NO_NEW_PRIVS)? Every jailed process is (Landlock needs it).
func noNewPrivs() bool {
	r, _, e := syscall.Syscall(syscall.SYS_PRCTL, 39 /* PR_GET_NO_NEW_PRIVS */, 0, 0)
	return e == 0 && r == 1
}
