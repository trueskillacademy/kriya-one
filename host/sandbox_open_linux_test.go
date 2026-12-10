//go:build linux

package main

// The founder's host worker decisions (9 Dec 2026) under real Landlock: the network open (an old "model" policy
// ignored), Docker reachable with no approval, debuggers (ptrace) working, the home folder grantable minus the key
// files, "Allow everything" without the key files; the seccomp rules kept only where they keep the file view whole.

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

// The probe script: every key file (must not be read) and every open file (must be).
const openProbe = `
cat ~/.ssh/id_test && echo LEAK-SSH
cat ~/.gnupg/private-keys-v1.d/k.key && echo LEAK-GPG
cat ~/.claude/.credentials.json && echo LEAK-CLAUDE-CREDS
cat ~/.git-credentials && echo LEAK-GIT
cat ~/.config/git/credentials && echo LEAK-GIT-XDG
cat ~/.mozilla/firefox/p/cookies.sqlite && echo LEAK-FIREFOX
cat ~/.config/google-chrome/Default/Cookies && echo LEAK-CHROME
cat ~/.aws/credentials && echo LEAK-AWS
cat ~/.password-store/x.gpg && echo LEAK-PASS
cat ~/.kriya-host/config.json && echo LEAK-KH
cat ~/Kriya/inst/kriya-one.env && echo LEAK-KRIYA-ENV
cat ~/Kriya/inst/data/state/sessions.json && echo LEAK-KRIYA-STATE
cat ~/Kriya/inst/data/.one/secrets.json && echo LEAK-KRIYA-ONE
cat ~/.config/kriya-android-helper/token && echo LEAK-KRIYA-HELPER
cat ~/.config/kriya-release/cosign.key && echo LEAK-KRIYA-COSIGN
cat ~/.npmrc >/dev/null && echo OPEN-NPMRC
cat ~/.yarnrc.yml >/dev/null && echo OPEN-YARNRC
cat ~/.codex/auth.json >/dev/null && echo OPEN-CODEX
cat ~/.gemini/oauth_creds.json >/dev/null && echo OPEN-GEMINI
cat ~/.claude/settings.json >/dev/null && echo OPEN-CLAUDE-SETTINGS
cat ~/.docker/config.json >/dev/null && echo OPEN-DOCKER-CONFIG
cat ~/.config/gh/hosts.yml >/dev/null && echo OPEN-GH
cat ~/Kriya/inst/data/workspaces/w.txt >/dev/null && echo OPEN-WORKSPACE
echo 'export PATH=$HOME/.local/bin:$PATH' >> ~/.bashrc && echo OPEN-WRITE-BASHRC
echo x >> ~/.profile && echo OPEN-WRITE-PROFILE
~/.local/bin/mytool
mkdir -p ~/.local/bin/newapp && cp ~/.local/bin/mytool ~/.local/bin/newapp/tool && ~/.local/bin/newapp/tool >/dev/null && echo OPEN-INSTALL-APP
`

var openWants = []string{"OPEN-NPMRC", "OPEN-YARNRC", "OPEN-CODEX", "OPEN-GEMINI", "OPEN-CLAUDE-SETTINGS", "OPEN-DOCKER-CONFIG", "OPEN-GH", "OPEN-WORKSPACE", "OPEN-WRITE-BASHRC", "OPEN-WRITE-PROFILE", "MYTOOL-OPEN", "OPEN-INSTALL-APP"}

func checkOpenProbe(t *testing.T, name, out string) {
	t.Helper()
	for _, w := range openWants {
		if !strings.Contains(out, w) {
			t.Errorf("%s: missing %s (an open file)", name, w)
		}
	}
	if regexp.MustCompile(`LEAK-|-SECRET`).MatchString(out) {
		t.Errorf("%s: a key file leaked:\n%s", name, out)
	}
}

func TestOpenLandlockHomeGrant(t *testing.T) {
	f := openFixture(t)
	needLandlock(t)
	// The home granted read-write (machine_folders "~"), an old server's network "model": ignored.
	out := guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "model", RW: []string{"~"}}, openProbe)
	t.Log(out)
	checkOpenProbe(t, "home granted", out)
}

func TestOpenLandlockAllowAll(t *testing.T) {
	f := openFixture(t)
	needLandlock(t)
	out := guardRun(t, f, &GuardPolicy{Mode: "guard", AllowAll: true}, openProbe)
	t.Log(out)
	checkOpenProbe(t, "allow everything", out)
}

// Not granted: the home stays out of reach (the worker's universe is its folder).
func TestOpenLandlockHomeNotGranted(t *testing.T) {
	f := openFixture(t)
	needLandlock(t)
	out := guardRun(t, f, &GuardPolicy{Mode: "guard"}, `cat ~/.npmrc && echo LEAK-NPMRC; echo x >> ~/.bashrc && echo LEAK-BASHRC; cat ~/notes/n.txt && echo LEAK-NOTES; cat ~/.config/gh/hosts.yml >/dev/null && echo OPEN-GH-RO; (echo x >> ~/.config/gh/hosts.yml && echo LEAK-GH-WRITE) 2>/dev/null; echo ok > out.txt && echo JOB-OK`)
	t.Log(out)
	if strings.Contains(out, "LEAK") || !strings.Contains(out, "OPEN-GH-RO") || !strings.Contains(out, "JOB-OK") {
		t.Errorf("home not granted:\n%s", out)
	}
}

// Claude Code's harness: ~/.claude read-write, its credentials file not.
func TestOpenLandlockClaudeHarness(t *testing.T) {
	f := openFixture(t)
	needLandlock(t)
	j := f.job()
	j.Harness = "claude"
	j.RW = []string{filepath.Join(f.home, ".claude"), filepath.Join(f.home, ".claude.json")}
	argv, env, err := guardWrap(f.c, &GuardPolicy{Mode: "guard"}, j, []string{"/bin/sh", "-c", `cat ~/.claude/.credentials.json && echo LEAK-CREDS; cat ~/.claude/settings.json && echo SETTINGS-OK; echo '{}' >> ~/.claude/settings.json && echo '{}' > ~/.claude/projects/new.jsonl && echo WRITE-OK`}, append(withoutEnv(cleanEnv(), "HOME"), "HOME="+f.home))
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env, cmd.Dir = withoutEnv(env, "KRIYA_HOST_HOME"), f.folder
	b, _ := cmd.CombinedOutput()
	out := string(b)
	t.Log(out)
	if strings.Contains(out, "LEAK") || strings.Contains(out, "AT-SECRET") || !strings.Contains(out, "SETTINGS-OK") || !strings.Contains(out, "WRITE-OK") {
		t.Errorf("claude harness:\n%s", out)
	}
}

func TestOpenLandlockNetwork(t *testing.T) {
	f := openFixture(t)
	needLandlock(t)
	ip := lanIP(t)
	ln, err := net.Listen("tcp", ip+":0")
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "OTHER-REACHED") }))
	s.Listener = ln
	s.Start()
	t.Cleanup(s.Close)
	exe := exePath()
	for _, network := range []string{"model", "off"} {
		out := guardRun(t, f, &GuardPolicy{Mode: "guard", Network: network, Hosts: []string{"127.0.0.1:9"}}, fmt.Sprintf(`%s fakefetch %s; python3 -c 'import socket; s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.sendto(b"x", ("%s", 9)); print("UDP-OK")'`, exe, s.URL, ip))
		t.Log(network, out)
		if !strings.Contains(out, "FETCH 200 OTHER-REACHED") || !strings.Contains(out, "UDP-OK") {
			t.Errorf("network %q (an old server's): the network is limited:\n%s", network, out)
		}
	}
}

func TestOpenLandlockDocker(t *testing.T) {
	f := openFixture(t)
	needLandlock(t)
	docker, err := exec.LookPath("docker")
	if err != nil {
		t.Skip("no docker CLI here")
	}
	if _, err := os.Stat("/var/run/docker.sock"); err != nil {
		t.Skip("no Docker daemon socket here")
	}
	t.Setenv("DOCKER_HOST", "")
	// No docker in the policy, no approval: Docker works.
	out := guardRun(t, f, &GuardPolicy{Mode: "guard"}, docker+` version --format 'SERVER={{.Server.Version}}' 2>&1`)
	t.Log(out)
	if !regexp.MustCompile(`SERVER=\d`).MatchString(out) {
		t.Errorf("Docker not reachable by default:\n%s", out)
	}
}

// Landlock's limit, written down (sandbox_linux.go): a granted folder that holds a key file is allowed entry by entry,
// so nothing new can be made directly in it (the home, ~/.config, ~/.claude); inside its existing folders all is
// open. bubblewrap and Seatbelt have no such limit. If this starts passing, the docs can drop the note.
func TestOpenLandlockCarveLimit(t *testing.T) {
	f := openFixture(t)
	needLandlock(t)
	out := guardRun(t, f, &GuardPolicy{Mode: "guard", RW: []string{"~"}}, `touch ~/.newrc && echo NEW-IN-HOME; mkdir ~/.config/newapp && echo NEW-IN-CONFIG; touch ~/notes/new && echo NEW-IN-NOTES`)
	t.Log(out)
	if strings.Contains(out, "NEW-IN-HOME") || strings.Contains(out, "NEW-IN-CONFIG") || !strings.Contains(out, "NEW-IN-NOTES") {
		t.Errorf("Landlock's carve limit changed (update the docs):\n%s", out)
	}
}

// Debuggers work (ptrace within the job's own processes: Landlock already keeps it from tracing anything outside).
func TestOpenLandlockPtrace(t *testing.T) {
	f := openFixture(t)
	needLandlock(t)
	if _, err := exec.LookPath("strace"); err != nil {
		t.Skip("no strace here")
	}
	out := guardRun(t, f, &GuardPolicy{Mode: "guard"}, `strace -f -o /dev/null /bin/true && echo STRACE-OK`)
	t.Log(out)
	if !strings.Contains(out, "STRACE-OK") {
		t.Errorf("strace refused inside the guard:\n%s", out)
	}
}

// The seccomp rules: only those that keep the file view whole stay.
func TestOpenSeccompKept(t *testing.T) {
	tb := scTable[runtime.GOARCH]
	nr := map[string]map[string]uint32{
		"arm64": {"ptrace": 117, "process_vm_readv": 270, "bpf": 280, "perf_event_open": 241, "userfaultfd": 282, "mount": 40, "umount2": 39, "pivot_root": 41, "open_by_handle_at": 265, "keyctl": 219, "add_key": 217, "io_uring_setup": 425, "open_tree": 428, "move_mount": 429, "fsopen": 430, "mount_setattr": 442},
		"amd64": {"ptrace": 101, "process_vm_readv": 310, "bpf": 321, "perf_event_open": 298, "userfaultfd": 323, "mount": 165, "umount2": 166, "pivot_root": 155, "open_by_handle_at": 304, "keyctl": 250, "add_key": 248, "io_uring_setup": 425, "open_tree": 428, "move_mount": 429, "fsopen": 430, "mount_setattr": 442},
	}[runtime.GOARCH]
	for _, inBwrap := range []bool{false, true} {
		p, err := seccompFilter(&guardPlan{}, inBwrap)
		if err != nil {
			t.Fatal(err)
		}
		for _, allowed := range []string{"ptrace", "process_vm_readv", "bpf", "perf_event_open", "userfaultfd"} {
			if got := bpfRun(t, p, tb.arch, nr[allowed]); got != retAllow {
				t.Errorf("bwrap=%v: %s refused (a command limit, not the file view's)", inBwrap, allowed)
			}
		}
		for _, kept := range []string{"mount", "umount2", "pivot_root", "open_by_handle_at", "keyctl", "add_key", "io_uring_setup", "open_tree", "move_mount", "fsopen", "mount_setattr"} {
			if got := bpfRun(t, p, tb.arch, nr[kept]); got != retEPERM {
				t.Errorf("bwrap=%v: %s allowed (it keeps the file view whole)", inBwrap, kept)
			}
		}
		if got := bpfRun(t, p, tb.arch, tb.ioctl, 0, 0x5412); got != retEPERM {
			t.Errorf("bwrap=%v: TIOCSTI allowed", inBwrap)
		}
		for name, args := range map[string][]uint64{"udp": {2, 2}, "mptcp": {2, 1, 262}, "sctp": {2, 1, 132}, "raw": {2, 3, 1}, "udp6": {10, 2}} {
			if got := bpfRun(t, p, tb.arch, tb.socket, args...); got != retAllow {
				t.Errorf("bwrap=%v: socket %s refused (the network is open)", inBwrap, name)
			}
		}
		want := uint32(retEPERM)
		if inBwrap {
			want = retAllow
		}
		if got := bpfRun(t, p, tb.arch, tb.socket, 1, 1); got != want {
			t.Errorf("bwrap=%v: AF_UNIX %#x, want %#x", inBwrap, got, want)
		}
	}
}

// Landlock rules never grant Claude Code's credentials file, even with ~/.claude in the harness's runtime.
func TestOpenLandlockRulesClaude(t *testing.T) {
	f := openFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	j := f.job()
	j.Harness = "claude"
	j.RW = []string{filepath.Join(f.home, ".claude"), filepath.Join(f.home, ".claude.json")}
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard"}, j, "landlock")
	if err != nil {
		t.Fatal(err)
	}
	creds := filepath.Join(f.home, ".claude/.credentials.json")
	settings := filepath.Join(f.home, ".claude/settings.json")
	granted := false
	for _, r := range landlockRules(pl) {
		if within(creds, r.Path) {
			t.Errorf("a rule on %s grants %s", r.Path, creds)
		}
		if within(settings, r.Path) {
			granted = true
		}
	}
	if !granted {
		t.Error("~/.claude/settings.json not granted")
	}
}

// The same probes under real bubblewrap, where it runs (KRIYA_GUARD_LIVE_BWRAP_OPEN=1: a machine or container where
// unprivileged bubblewrap works; Ubuntu 24.04's AppArmor blocks it on the Sparks).
func TestOpenBwrapLive(t *testing.T) {
	if os.Getenv("KRIYA_GUARD_LIVE_BWRAP_OPEN") != "1" {
		t.Skip("set KRIYA_GUARD_LIVE_BWRAP_OPEN=1 where bubblewrap works")
	}
	if g := guardInfo(); !g.Available || g.Backend != "bwrap" {
		t.Fatalf("needs the bubblewrap guard here (have %+v)", g)
	}
	for name, pol := range map[string]*GuardPolicy{"home granted": {Mode: "guard", Network: "model", RW: []string{"~"}}, "allow everything": {Mode: "guard", AllowAll: true}} {
		f := openFixture(t)
		out := guardRun(t, f, pol, openProbe+"\ntouch ~/.newrc && echo NEW-IN-HOME\n")
		t.Logf("%s:\n%s", name, out)
		checkOpenProbe(t, name, out)
		if !strings.Contains(out, "NEW-IN-HOME") {
			t.Errorf("%s: can't make a new file in the home under bubblewrap:\n%s", name, out)
		}
	}
	f := openFixture(t)
	out := guardRun(t, f, &GuardPolicy{Mode: "guard"}, `cat ~/.npmrc && echo LEAK-NPMRC; cat ~/notes/n.txt && echo LEAK-NOTES; echo ok > out.txt && echo JOB-OK`)
	if strings.Contains(out, "LEAK") || !strings.Contains(out, "JOB-OK") {
		t.Errorf("home not granted:\n%s", out)
	}
}
