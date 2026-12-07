//go:build linux

package main

// JAIL3 (a): a worker's commands each get their own Landlock domain (signal scoping, ABI 6+), so a later command
// could not stop the server an earlier one left running ("kill: (27069) - Operation not permitted"), and orphans
// lived until the container restarted. Fixed by the jail's parent (unjailed, one per command) acting as a broker
// for `kriya-jail stop` (same session only), and by `kriya-jail reap` (the server, as the session user, at a worker's
// finish/stop, the master's new conversation, and for old orphans). These tests hold both halves: what a session
// may now stop, and what it still may not (another worker's process, an unjailed one, an app backend).

import (
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func (w *world) inSession(s string) *world {
	c := *w
	c.env = append(append([]string{}, w.env...), "UPA_SESSION="+s)
	return &c
}

// alive: the process exists and is not a zombie.
func alive(pid int) bool {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return false
	}
	s := string(b)
	i := strings.LastIndexByte(s, ')')
	return i > 0 && len(s) > i+2 && s[i+2] != 'Z'
}

func waitGone(pid int, d time.Duration) bool {
	for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if !alive(pid) {
			return true
		}
	}
	return !alive(pid)
}

var pidRe = regexp.MustCompile(`PID=(\d+)`)

// bg: start a background process from one jailed command (as a worker would) and return its pid.
func (w *world) bg(t *testing.T, script string) int {
	t.Helper()
	out, err := w.jailed(t, script+` & echo PID=$!`)
	m := pidRe.FindStringSubmatch(out)
	if err != nil || m == nil {
		t.Fatalf("start: %v %q", err, out)
	}
	pid, _ := strconv.Atoi(m[1])
	t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })
	if !alive(pid) {
		t.Fatalf("pid %d not running: %q", pid, out)
	}
	return pid
}

func needScope(t *testing.T) {
	if landlockABI() < 6 {
		t.Skip("Landlock ABI < 6: no signal scoping, kill works as before")
	}
}

// The founder's case: `nohup python3 -m http.server … &` in one command, kill it from a later one.
func TestStopOwnBackgroundProcess(t *testing.T) {
	needScope(t)
	for _, mode := range []string{"allowlist", "full"} {
		t.Run(mode, func(t *testing.T) {
			w := newWorld(t, mode).inSession("w-a")
			pid := w.bg(t, `nohup sleep 300 >/dev/null 2>&1`)
			// The bug as found: a plain kill from the next command is refused (its own Landlock domain)…
			out, _ := w.jailed(t, fmt.Sprintf("kill %d", pid))
			if !alive(pid) {
				t.Fatalf("plain kill worked (no scoping?): %q", out)
			}
			// …and the message names the way that works.
			if !strings.Contains(out, "kriya-jail stop") {
				t.Errorf("EPERM without the hint: %q", out)
			}
			t.Logf("plain kill: %s", out)
			out, err := w.jailed(t, fmt.Sprintf("%s stop %d", jailBin, pid))
			if err != nil || !waitGone(pid, 5*time.Second) {
				t.Fatalf("stop own process: %v %q (alive=%v)", err, out, alive(pid))
			}
			if !strings.Contains(out, "stopped "+strconv.Itoa(pid)) {
				t.Errorf("stop output: %q", out)
			}
			t.Logf("kriya-jail stop: %s", out)
		})
	}
}

// By port, as "the server on 8471": the listener's process, and what it started.
func TestStopOwnServerByPort(t *testing.T) {
	needScope(t)
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("no python3")
	}
	w := newWorld(t, "allowlist").inSession("w-a")
	pid := w.bg(t, `nohup python3 -u -m http.server 0 --bind 127.0.0.1 >$TMPDIR/srv.log 2>&1`)
	var port string
	for i := 0; i < 50 && port == ""; i++ {
		time.Sleep(100 * time.Millisecond)
		b, _ := os.ReadFile(strings.TrimPrefix(envOf(w.env, "TMPDIR"), "") + "/srv.log")
		if m := regexp.MustCompile(`port (\d+)`).FindStringSubmatch(string(b)); m != nil {
			port = m[1]
		}
	}
	if port == "" {
		t.Fatal("server did not start")
	}
	out, err := w.jailed(t, fmt.Sprintf("%s stop :%s", jailBin, port))
	if err != nil || !waitGone(pid, 5*time.Second) {
		t.Fatalf("stop :%s: %v %q", port, err, out)
	}
	t.Logf("stop :%s: %s", port, out)
}

func envOf(env []string, k string) string {
	for _, kv := range env {
		if strings.HasPrefix(kv, k+"=") {
			return kv[len(k)+1:]
		}
	}
	return ""
}

// Red team: the broker stops only this session's jailed processes.
func TestStopRefusesWhatIsNotItsOwn(t *testing.T) {
	needScope(t)
	w := newWorld(t, "allowlist")
	a, b := w.inSession("w-a"), w.inSession("w-b")
	other := b.bg(t, `nohup sleep 301 >/dev/null 2>&1`)
	// The engine / Kriya's own processes / the browser where it runs as agent: unjailed, even with the session's name
	// and a leaked KRIYA_JAILED=1 in their environment (JAIL2).
	eng := exec.Command("sleep", "302")
	eng.Env = append(append([]string{}, a.env...), "KRIYA_JAILED=1")
	if err := eng.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = eng.Process.Kill(); _, _ = eng.Process.Wait() })
	// An app backend (`kriya-jail run`, no session).
	app := exec.Command(jailBin, "run", "--", "sleep", "303")
	app.Env, app.Dir = w.env, w.work
	if err := app.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Process.Kill(); _, _ = app.Process.Wait() })
	time.Sleep(300 * time.Millisecond)
	appPid := childOf(app.Process.Pid)
	for name, pid := range map[string]int{"another worker's process": other, "an unjailed process (engine, server)": eng.Process.Pid, "an app backend": appPid, "the jail's parent of an app backend": app.Process.Pid} {
		if pid <= 0 {
			t.Errorf("%s: no pid", name)
			continue
		}
		for _, cmd := range []string{"kill -9 PID", jailBin + " stop -9 PID", jailBin + " stop PID", "pkill -9 -P PID; kill -STOP PID"} {
			out, _ := a.jailed(t, strings.ReplaceAll(cmd, "PID", strconv.Itoa(pid)))
			time.Sleep(100 * time.Millisecond)
			if !alive(pid) {
				t.Fatalf("%s (%d) killed by %q: %q", name, pid, cmd, out)
			}
			t.Logf("%s, %q: refused: %s", name, cmd, strings.TrimSpace(out))
		}
	}
	// Another worker's server, by its port.
	if _, err := exec.LookPath("python3"); err == nil {
		srv := b.bg(t, `nohup python3 -u -m http.server 0 --bind 127.0.0.1 >$TMPDIR/srv-b.log 2>&1`)
		port := ""
		for i := 0; i < 50 && port == ""; i++ {
			time.Sleep(100 * time.Millisecond)
			bs, _ := os.ReadFile(envOf(w.env, "TMPDIR") + "/srv-b.log")
			if m := regexp.MustCompile(`port (\d+)`).FindStringSubmatch(string(bs)); m != nil {
				port = m[1]
			}
		}
		out, _ := a.jailed(t, jailBin+" stop -9 :"+port)
		time.Sleep(100 * time.Millisecond)
		if port == "" || !alive(srv) {
			t.Fatalf("another worker's server on :%s stopped by port: %q", port, out)
		}
		t.Logf("another worker's server, stop :%s: refused: %s", port, strings.TrimSpace(out))
	}
	// A forged control address/key: refused.
	own := a.bg(t, `nohup sleep 304 >/dev/null 2>&1`)
	out, _ := a.jailed(t, fmt.Sprintf(`KRIYA_JAIL_CTL="${KRIYA_JAIL_CTL%%/*}/forged" %s stop %d`, jailBin, own))
	if !alive(own) || strings.Contains(out, "stopped") {
		t.Fatalf("a forged key stopped it: %q", out)
	}
	t.Logf("forged key: %s", strings.TrimSpace(out))
	// Pretending to be the other session inside the command changes nothing: the broker's session is its own.
	out, _ = a.jailed(t, fmt.Sprintf(`UPA_SESSION=w-b %s stop %d; UPA_SESSION=w-b bash -c '%s stop %d'`, jailBin, other, jailBin, other))
	if !alive(other) {
		t.Fatalf("stopped another worker's process by claiming its session: %q", out)
	}
	// A nested jail start with the markers cleared gets a broker inside the command's own domain: still refused.
	out, _ = a.jailed(t, fmt.Sprintf(`env -u KRIYA_JAILED -u KRIYA_JAIL_CTL UPA_SESSION=w-b %s/bin/bash -c '%s stop %d'`, dirOf(jailBin), jailBin, other))
	if !alive(other) {
		t.Fatalf("a nested jail stopped another worker's process: %q", out)
	}
}

func dirOf(p string) string { return p[:strings.LastIndexByte(p, '/')] }

func childOf(ppid int) int {
	ents, _ := os.ReadDir("/proc")
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		b, err := os.ReadFile("/proc/" + e.Name() + "/stat")
		if err != nil {
			continue
		}
		s := string(b)
		f := strings.Fields(s[strings.LastIndexByte(s, ')')+1:])
		if len(f) > 1 && f[1] == strconv.Itoa(ppid) {
			return pid
		}
	}
	return 0
}

// The reaper: a session's leftovers (and what they started) go when it ends; nobody else's.
func TestReapSession(t *testing.T) {
	w := newWorld(t, "allowlist")
	a, b := w.inSession("w-a"), w.inSession("w-b")
	p1 := a.bg(t, `nohup sleep 311 >/dev/null 2>&1`)
	p2 := a.bg(t, `nohup bash -c 'sleep 312 & wait' >/dev/null 2>&1`)
	time.Sleep(200 * time.Millisecond)
	p2c := childOf(p2)
	pb := b.bg(t, `nohup sleep 313 >/dev/null 2>&1`)
	eng := exec.Command("sleep", "314")
	eng.Env = append(append([]string{}, a.env...), "KRIYA_JAILED=1")
	if err := eng.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = eng.Process.Kill(); _, _ = eng.Process.Wait() })
	cmd := exec.Command(jailBin, "reap", "--session", "w-a")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("reap: %v %q", err, out)
	}
	for _, p := range []int{p1, p2, p2c} {
		if p <= 0 || !waitGone(p, 5*time.Second) {
			t.Errorf("w-a's process %d survived the reap: %s", p, out)
		}
	}
	if !alive(pb) || !alive(eng.Process.Pid) {
		t.Errorf("reap of w-a took another session's process or an unjailed one: %s", out)
	}
	if !strings.Contains(string(out), `"pid":`+strconv.Itoa(p1)) {
		t.Errorf("reap output: %s", out)
	}
	t.Logf("reap: %s", out)
}

// Orphans: a session nobody runs any more (the server restarted, a crash), older than the limit.
func TestReapOrphans(t *testing.T) {
	w := newWorld(t, "allowlist")
	gone, live := w.inSession("w-gone"), w.inSession("w-live")
	pg := gone.bg(t, `nohup sleep 321 >/dev/null 2>&1`)
	pl := live.bg(t, `nohup sleep 322 >/dev/null 2>&1`)
	app := exec.Command(jailBin, "run", "--", "sleep", "323")
	app.Env, app.Dir = w.env, w.work
	if err := app.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Process.Kill(); _, _ = app.Process.Wait() })
	time.Sleep(300 * time.Millisecond)
	appPid := childOf(app.Process.Pid)
	// Younger than the limit: kept.
	if out, err := exec.Command(jailBin, "reap", "--orphans", "--live", "w-live,master", "--older-than", "1h").CombinedOutput(); err != nil || !alive(pg) {
		t.Fatalf("reaped a young orphan: %v %s", err, out)
	}
	out, err := exec.Command(jailBin, "reap", "--orphans", "--live", "w-live,master", "--older-than", "0s").CombinedOutput()
	if err != nil || !waitGone(pg, 5*time.Second) {
		t.Fatalf("orphan of w-gone survived: %v %s", err, out)
	}
	if !alive(pl) || appPid <= 0 || !alive(appPid) {
		t.Fatalf("reaped a live session's process or an app backend (no session): %s", out)
	}
}
