//go:build linux

package main

// JAIL4 (founder, 7 Dec): in the city-park bake-off one worker's test server collided with another's on 8765/8766, and
// one worker opened the other's page as its own. A jailed command may now reach a loopback listener only when it is a
// jailed process of the same session (UPA_SESSION, as the JAIL3a stop broker checks it); a jailed listener of no
// session (an app backend's `kriya-jail run`) keeps the rule before. The server also gives each session its own block
// of ports ($PORT, $KRIYA_PORT_BASE: server/sessionports.ts), so they don't collide to begin with.

import (
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestLoopbackVerdictSameSessionOnly(t *testing.T) {
	jailed := func(s string) procInfo { return procInfo{Jailed: true, NNP: true, Session: s} }
	for _, c := range []struct {
		name    string
		holders []procInfo
		session string
		want    bool
	}{
		{"its own session's server", []procInfo{jailed("w-a")}, "w-a", true},
		{"another session's server", []procInfo{jailed("w-b")}, "w-a", false},
		{"an app backend (jailed, no session)", []procInfo{jailed("")}, "w-a", true},
		{"an app backend from an app backend", []procInfo{jailed("")}, "", true},
		{"a session's server from an app backend", []procInfo{jailed("w-a")}, "", false},
		{"an unjailed listener (Kriya, the engine, Chromium's DevTools)", []procInfo{{Session: "w-a"}}, "w-a", false},
		{"the marker without no_new_privs is not jailed", []procInfo{{Jailed: false, NNP: false, Session: "w-a"}}, "w-a", false},
		{"one holder of another session among them", []procInfo{jailed("w-a"), jailed("w-b")}, "w-a", false},
		{"no listener", nil, "w-a", false},
	} {
		if got, why := loopbackVerdict(c.holders, c.session); got != c.want {
			t.Errorf("%s: %v (%s), want %v", c.name, got, why, c.want)
		}
	}
}

func TestLoopbackDenyMessageNamesThePorts(t *testing.T) {
	pl := &Plan{DenyPort: map[int]bool{}}
	p, err := startProxy(pl, nil, "w-a")
	if err != nil {
		t.Fatal(err)
	}
	defer p.ln.Close()
	a, b := net.Pipe()
	go func() { p.deny(b, "127.0.0.1:8766"); b.Close() }()
	ob, _ := io.ReadAll(a)
	out := string(ob)
	if !strings.Contains(out, "403") || !strings.Contains(out, "not a server this session's commands started") || !strings.Contains(out, "$PORT") {
		t.Errorf("403 body: %q", out)
	}
}

// startServer: a python http.server on a free port, started from one jailed command of w's session; its port.
func (w *world) startServer(t *testing.T, name string) string {
	t.Helper()
	log := envOf(w.env, "TMPDIR") + "/" + name + ".log"
	w.bg(t, `nohup python3 -u -m http.server 0 --bind 127.0.0.1 >`+log+` 2>&1`)
	for i := 0; i < 50; i++ {
		time.Sleep(100 * time.Millisecond)
		b, _ := os.ReadFile(log)
		if m := regexp.MustCompile(`port (\d+)`).FindStringSubmatch(string(b)); m != nil {
			return m[1]
		}
	}
	t.Fatalf("%s: server did not start", name)
	return ""
}

func TestJail4OnlyTheSessionsOwnLoopbackServers(t *testing.T) {
	w := newWorld(t, "allowlist")
	if landlockABI() < 4 {
		t.Skip("Landlock ABI < 4: the network can't be limited")
	}
	for _, bin := range []string{"python3", "curl"} {
		if _, err := exec.LookPath(bin); err != nil {
			t.Skip("no " + bin)
		}
	}
	a, b := w.inSession("w-a"), w.inSession("w-b")
	pa := a.startServer(t, "a")
	pb := b.startServer(t, "b")
	// An app backend (kriya-jail run: jailed, no session).
	pn := w.startServer(t, "none")
	code := func(x *world, port string) string {
		out, _ := x.jailed(t, fmt.Sprintf("curl -s --max-time 5 -o /dev/null -w 'code=%%{http_code}' http://127.0.0.1:%s/", port))
		return out
	}
	if out := code(a, pa); !strings.Contains(out, "code=200") {
		t.Errorf("w-a to its own server :%s: %q", pa, out)
	}
	if out := code(a, pb); !strings.Contains(out, "code=403") {
		t.Errorf("w-a to w-b's server :%s: %q (want 403)", pb, out)
	}
	if out := code(b, pa); !strings.Contains(out, "code=403") {
		t.Errorf("w-b to w-a's server :%s: %q (want 403)", pa, out)
	}
	if out := code(b, pb); !strings.Contains(out, "code=200") {
		t.Errorf("w-b to its own server :%s: %q", pb, out)
	}
	if out := code(a, pn); !strings.Contains(out, "code=200") {
		t.Errorf("w-a to an app backend's (no session) :%s: %q", pn, out)
	}
	// Claiming the other session in the command changes nothing: the proxy's session is its parent's.
	if out, _ := a.jailed(t, fmt.Sprintf("UPA_SESSION=w-b curl -s --max-time 5 -o /dev/null -w 'code=%%{http_code}' http://127.0.0.1:%s/", pb)); !strings.Contains(out, "code=403") {
		t.Errorf("w-a claiming w-b: %q (want 403)", out)
	}
	// Nor does a nested jail started with the other session in its environment (its parent sits in w-a's jail).
	if out, _ := a.jailed(t, fmt.Sprintf("env -u KRIYA_JAILED UPA_SESSION=w-b %s/bin/bash -c \"curl -s --max-time 5 -o /dev/null -w 'code=%%{http_code}' http://127.0.0.1:%s/\"", dirOf(jailBin), pb)); strings.Contains(out, "code=200") {
		t.Errorf("w-a through a nested jail as w-b: %q", out)
	}
	// A direct connect (not through the proxy) is still refused by Landlock.
	if out, _ := a.jailed(t, "bash -c 'exec 3<>/dev/tcp/127.0.0.1/"+pb+" && echo connected' 2>&1"); strings.Contains(out, "connected") {
		t.Errorf("direct connect to w-b's server: %q", out)
	}
}
