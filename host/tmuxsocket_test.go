package main

// NAT-HOST6: each Kriya Host has a tmux server of its own. Two Kriya Hosts on one machine (two Kriya Ones) shared the
// `kriya-host` socket: one's jobs, keepalive and token sat in the other's server.

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestTmuxSocketPerHome(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("KRIYA_HOST_TMUX_SOCKET", "")
	old := tmuxSocket
	tmuxSocket = ""
	t.Cleanup(func() { tmuxSocket = old })
	sock := func(home string) string {
		t.Setenv("KRIYA_HOST_HOME", home)
		return tmuxSock()
	}
	// The machine's own keeps its name (its running jobs are found after an update).
	if s := sock(""); s != "kriya-host" {
		t.Fatalf("default: %q", s)
	}
	if s := sock(filepath.Join(h, ".kriya-host")); s != "kriya-host" {
		t.Fatalf("~/.kriya-host: %q", s)
	}
	if s := sock(filepath.Join(h, ".kriya-host-professional")); s != "kriya-host-professional" {
		t.Fatalf("named: %q", s)
	}
	a, b := sock(filepath.Join(h, "x", "kh")), sock(filepath.Join(h, "y", "kh"))
	if a == b || !strings.HasPrefix(a, "kriya-host-") || a == "kriya-host" || len(a) > 40 {
		t.Fatalf("other folders: %q %q", a, b)
	}
	if s := sock(filepath.Join(h, ".kriya-host-We!rd name/")); strings.ContainsAny(s, " !/") || !strings.HasPrefix(s, "kriya-host-") {
		t.Fatalf("sanitised: %q", s)
	}
	t.Setenv("KRIYA_HOST_TMUX_SOCKET", "kriya-host-t1")
	if s := sock(filepath.Join(h, ".kriya-host-professional")); s != "kriya-host-t1" {
		t.Fatalf("override: %q", s)
	}
	if signinTmuxSocket() != "kriya-host-t1-signin" {
		t.Fatal(signinTmuxSocket())
	}
}

// Live (tmux on PATH): two Kriya Host homes, two servers; a session started for one isn't seen by the other.
func TestTmuxSocketTwoHostsLive(t *testing.T) {
	real, err := exec.LookPath("tmux")
	if err != nil {
		t.Skip("no tmux")
	}
	h := t.TempDir()
	// Isolation (14 Dec 2026: a check here once killed the machine's live Kriya Host server): tmux runs through a
	// wrapper that puts every server in this test's own TMUX_TMPDIR and refuses the names live servers use.
	// A short folder of its own (a socket path has ~104 bytes; a test's temp dir under macOS's TMPDIR is longer).
	tdir, err := os.MkdirTemp("/tmp", "kh6-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(tdir) })
	wrap := filepath.Join(h, "tmux-wrap")
	script := "#!/bin/sh\nfor a in \"$@\"; do case \"$a\" in kriya-host|kriya-host-signin|kriya-one-*) echo 'test tmux: refused socket' \"$a\" >&2; exit 99 ;; esac; done\n" +
		"TMUX_TMPDIR='" + tdir + "' exec '" + real + "' \"$@\"\n"
	if err := os.WriteFile(wrap, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	oldBin := tmuxBin
	tmuxBin = wrap
	t.Cleanup(func() { tmuxBin = oldBin })
	t.Setenv("HOME", h)
	t.Setenv("KRIYA_HOST_TMUX_SOCKET", "")
	old := tmuxSocket
	tmuxSocket = ""
	t.Cleanup(func() { tmuxSocket = old })
	one, two := filepath.Join(h, ".kriya-host-h6a"), filepath.Join(h, ".kriya-host-h6b")
	for _, d := range []string{one, two} {
		_ = os.MkdirAll(d, 0o700)
	}
	// Never a socket a real Kriya Host may use: only the two named after this test's folders (a broken tmuxSock that
	// fell back to "kriya-host" would otherwise kill the machine's live server in the cleanup: 14 Dec 2026).
	for _, d := range []string{one, two} {
		t.Setenv("KRIYA_HOST_HOME", d)
		if s := tmuxSock(); s != "kriya-host-"+strings.TrimPrefix(filepath.Base(d), ".kriya-host-") {
			t.Fatalf("refusing to run: %s gets socket %q", d, s)
		}
	}
	kill := func(d string) {
		t.Setenv("KRIYA_HOST_HOME", d)
		if s := tmuxSock(); strings.HasSuffix(s, "-h6a") || strings.HasSuffix(s, "-h6b") {
			tmux("", "kill-server")
		}
	}
	t.Setenv("KRIYA_HOST_HOME", one)
	t.Cleanup(func() { kill(one); kill(two) })
	if r := tmux("", "new-session", "-d", "-s", "upa-hw-hwh6", "sleep 60"); r.Code != 0 {
		t.Fatalf("%+v", r)
	}
	if r := tmux("", "has-session", "-t", "=upa-hw-hwh6"); r.Code != 0 {
		t.Fatal("not in its own server")
	}
	t.Setenv("KRIYA_HOST_HOME", two)
	if r := tmux("", "has-session", "-t", "=upa-hw-hwh6"); r.Code == 0 {
		t.Fatal("the other Kriya Host sees it")
	}
}
