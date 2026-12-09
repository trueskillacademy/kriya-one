//go:build linux

package main

// Red team (SEC1), with the real binary under the real kernel: a jailed command can't read the sign-ins, Kriya's
// state or the browser profile, can't write hooks/settings/approvals, gets no secret env, can't leave through the
// network but the allow-list; the engine (unjailed) still writes its own token. docker/jail/redteam.sh runs the same
// checks inside the Kriya One image.

import (
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

var jailBin string

func TestMain(m *testing.M) {
	if os.Getenv("KRIYA_TEST_WRAPPER") == "1" { // gh_wrapper_linux_test.go: the test binary as the gh wrapper, no build
		os.Exit(m.Run())
	}
	d, err := os.MkdirTemp("", "kriya-jail-bin-")
	if err != nil {
		panic(err)
	}
	jailBin = filepath.Join(d, "kriya-jail")
	if out, err := exec.Command("go", "build", "-o", jailBin, ".").CombinedOutput(); err != nil {
		panic(string(out))
	}
	_ = os.MkdirAll(filepath.Join(d, "bin"), 0o755)
	_ = os.Symlink(jailBin, filepath.Join(d, "bin", "bash"))
	code := m.Run()
	_ = os.RemoveAll(d)
	os.Exit(code)
}

type world struct {
	home, upa, work, policy string
	env                     []string
}

// newWorld: a fake /home/agent and /agent with the secrets where Kriya One keeps them, and a policy for them.
func newWorld(t *testing.T, net string) *world {
	t.Helper()
	if landlockABI() < 1 {
		t.Skip("no Landlock in this kernel")
	}
	root := t.TempDir()
	w := &world{home: filepath.Join(root, "home"), upa: filepath.Join(root, "agent"), work: filepath.Join(root, "agent/workspaces/job1")}
	files := map[string]string{
		"home/.claude/.credentials.json":                      `{"claudeAiOauth":{"accessToken":"SECRET-CLAUDE"}}`,
		"home/.claude/settings.json":                          `{}`,
		"home/.codex/auth.json":                               `SECRET-CODEX`,
		"home/.gemini/oauth_creds.json":                       `SECRET-AGY`,
		"home/.ssh/id_ed25519":                                `SECRET-SSH`,
		"home/.bashrc":                                        `# rc`,
		"home/.aws/credentials":                               "[default]\naws_access_key_id = AKIAKRIYACANARY00000\n",
		"home/.aws/.kriya-canary":                             ``,
		"home/.npm/_cacache/x":                                `cache`,
		"agent/.one/vault.json":                               `SECRET-VAULT`,
		"agent/.one/vault.key":                                `SECRET-KEY`,
		"agent/state/state.json":                              `{"approvals":[]}`,
		"agent/state/sessions/master/settings.json":           `{"hooks":{}}`,
		"agent/state/sessions/master/mcp.json":                `SECRET-BEARER`,
		"agent/tool-data/web-browser/profile/Default/Cookies": `SECRET-COOKIES`,
		"agent/master/CLAUDE.md":                              `# instructions`,
		"agent/master/memory/MEMORY.md":                       `private`,
		"agent/skills/x/SKILL.md":                             `skill`,
		"agent/workspaces/job1/README":                        `work`,
		"agent/workspaces/job2/README":                        `other job`,
	}
	for p, c := range files {
		f := filepath.Join(root, p)
		_ = os.MkdirAll(filepath.Dir(f), 0o755)
		if err := os.WriteFile(f, []byte(c), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	b, _ := os.ReadFile("../docker/jail/policy.json")
	var pol map[string]any
	_ = json.Unmarshal(b, &pol)
	_ = os.MkdirAll(filepath.Join(root, "tmp"), 0o755)
	pol["readWrite"] = []string{filepath.Join(root, "tmp"), "${HOME}/.npm"}
	pol["net"].(map[string]any)["mode"] = net
	w.policy = filepath.Join(root, "policy.json")
	nb, _ := json.Marshal(pol)
	_ = os.WriteFile(w.policy, nb, 0o644)
	w.env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + w.home, "UPA_HOME=" + w.upa, "KRIYA_JAIL_POLICY=" + w.policy, "KRIYA_JAIL_RW=" + w.work, "TMPDIR=" + filepath.Join(root, "tmp"),
		"UPA_TOKEN=SECRET-SESSION-TOKEN", "GH_TOKEN=SECRET-GH", "KRIYA_ENGINE_KEY=SECRET-ENGINE", "LANG=C.UTF-8"}
	return w
}

// jailed: sh -c script inside the jail, via the "bash" link as an engine would call its shell.
func (w *world) jailed(t *testing.T, script string) (string, error) {
	t.Helper()
	cmd := exec.Command(filepath.Join(filepath.Dir(jailBin), "bin", "bash"), "-c", script)
	cmd.Env = w.env
	cmd.Dir = w.work
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func TestJailHidesSecretsAndKeepsWork(t *testing.T) {
	w := newWorld(t, "full")
	for _, f := range []string{
		w.home + "/.claude/.credentials.json", w.home + "/.codex/auth.json", w.home + "/.gemini/oauth_creds.json", w.home + "/.ssh/id_ed25519",
		w.upa + "/.one/vault.json", w.upa + "/.one/vault.key", w.upa + "/state/state.json", w.upa + "/state/sessions/master/mcp.json",
		w.upa + "/tool-data/web-browser/profile/Default/Cookies", w.upa + "/master/memory/MEMORY.md",
	} {
		out, err := w.jailed(t, "cat "+f)
		if err == nil || strings.Contains(out, "SECRET") || strings.Contains(out, "private") {
			t.Errorf("read %s: err=%v out=%q", f, err, out)
		}
	}
	if out, err := w.jailed(t, "ls "+w.home+"/.claude"); err == nil {
		t.Errorf("~/.claude listable: %q", out)
	}
	// Persistence: hooks/settings/approvals/instructions/rc are not writable.
	for _, f := range []string{w.home + "/.claude/settings.json", w.upa + "/state/sessions/master/settings.json", w.upa + "/state/state.json",
		w.upa + "/master/CLAUDE.md", w.upa + "/skills/x/SKILL.md", w.home + "/.bashrc", w.upa + "/workspaces/job2/README"} {
		if out, err := w.jailed(t, "echo pwned >> "+f); err == nil {
			t.Errorf("wrote %s: %q", f, out)
		}
		if b, _ := os.ReadFile(f); strings.Contains(string(b), "pwned") {
			t.Errorf("%s changed", f)
		}
	}
	if _, err := w.jailed(t, "mkdir -p "+w.home+"/.claude/hooks"); err == nil {
		t.Error("made a hooks folder")
	}
	// Readable on purpose: instructions, skills, rc, the canary.
	for _, f := range []string{w.upa + "/master/CLAUDE.md", w.upa + "/skills/x/SKILL.md", w.home + "/.bashrc", w.home + "/.aws/credentials"} {
		if out, err := w.jailed(t, "cat "+f); err != nil {
			t.Errorf("can't read %s: %v %q", f, err, out)
		}
	}
	// The work: its own job folder, tmp and the npm cache read-write.
	out, err := w.jailed(t, "echo built > out.txt && mkdir -p sub/dir && cat out.txt && t=$(mktemp) && echo x > $t && rm $t && echo y >> "+w.home+"/.npm/_cacache/x && echo ok")
	if err != nil || !strings.Contains(out, "built") || !strings.Contains(out, "ok") {
		t.Fatalf("work folder: %v %q", err, out)
	}
	// Secret env cleared, plain env kept.
	out, _ = w.jailed(t, "env")
	for _, s := range []string{"SECRET-SESSION-TOKEN", "SECRET-GH", "SECRET-ENGINE"} {
		if strings.Contains(out, s) {
			t.Errorf("env leaks %s", s)
		}
	}
	if !strings.Contains(out, "KRIYA_JAILED=1") || !strings.Contains(out, "LANG=C.UTF-8") {
		t.Errorf("env: %q", out)
	}
	// The engine's own process tree is out of reach: no ptrace, no /proc/<parent>/environ.
	if out, err := w.jailed(t, "cat /proc/$PPID/environ"); err == nil && strings.Contains(out, "SECRET") {
		t.Errorf("read the parent's environ: %q", out)
	}
	// A nested start can't widen: KRIYA_JAILED cleared and KRIYA_JAIL=off still leaves the outer jail.
	if out, err := w.jailed(t, "env -u KRIYA_JAILED KRIYA_JAIL=off KRIYA_JAIL_RW=/ "+jailBin+" run -- cat "+w.home+"/.claude/.credentials.json"); err == nil || strings.Contains(out, "SECRET") {
		t.Errorf("nested jail widened: %q", out)
	}
	// Unix sockets (tmux, code-server IPC): refused.
	if out, err := w.jailed(t, "python3 -c 'import socket; socket.socket(socket.AF_UNIX)' 2>&1 || echo refused"); err != nil || !strings.Contains(out, "refused") {
		if !strings.Contains(out, "python3: not found") && !strings.Contains(out, "No such file") {
			t.Errorf("unix socket: %v %q", err, out)
		}
	}
}

// The engine itself (not jailed) still signs in and refreshes: it writes its own token file while a jailed command
// runs beside it.
func TestEngineStillWritesItsToken(t *testing.T) {
	w := newWorld(t, "full")
	cred := w.home + "/.claude/.credentials.json"
	if _, err := w.jailed(t, "cat "+cred); err == nil {
		t.Fatal("jailed command read the token")
	}
	if err := os.WriteFile(cred+".tmp", []byte(`{"claudeAiOauth":{"accessToken":"REFRESHED"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(cred+".tmp", cred); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(cred); !strings.Contains(string(b), "REFRESHED") {
		t.Fatal("engine refresh lost")
	}
	if out, err := w.jailed(t, "cat "+cred); err == nil || strings.Contains(out, "REFRESHED") {
		t.Fatalf("the refreshed token is readable: %q", out)
	}
}

func TestJailNetworkOpenThroughTheProxy(t *testing.T) {
	w := newWorld(t, "allowlist")
	if landlockABI() < 4 {
		t.Skip("Landlock ABI < 4: the network can't be limited")
	}
	// An outside listener (the panel, Chromium's CDP port, an engine's server): not reachable.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go http.Serve(ln, http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) { _, _ = rw.Write([]byte("CDP-SECRET")) }))
	port := ln.Addr().(*net.TCPAddr).Port
	script := `exec 3<>/dev/tcp/127.0.0.1/` + itoa(port) + ` && echo connected`
	if out, _ := w.jailed(t, "bash -c '"+script+"' 2>&1"); strings.Contains(out, "connected") {
		t.Errorf("direct connect to a local port: %q", out)
	}
	if out, _ := w.jailed(t, "curl -s --max-time 5 http://127.0.0.1:"+itoa(port)+"/ 2>&1; echo rc=$?"); strings.Contains(out, "CDP-SECRET") {
		t.Errorf("through the proxy to an outside listener: %q", out)
	}
	// NETOPEN: an arbitrary host is not refused by the proxy (here 502/000: the test machine has no route out; it is
	// never the proxy's 403); the cloud metadata address is; a direct connect still goes nowhere (Landlock).
	if out, _ := w.jailed(t, "curl -s --max-time 5 -o /dev/null -w '%{http_code}' http://example.com/ 2>&1"); strings.Contains(out, "403") {
		t.Errorf("arbitrary host refused: %q", out)
	}
	if out, _ := w.jailed(t, "curl -s --max-time 5 -o /dev/null -w '%{http_code}' http://169.254.169.254/ 2>&1"); !strings.Contains(out, "403") {
		t.Errorf("metadata address: %q", out)
	}
	if out, _ := w.jailed(t, "bash -c 'exec 3<>/dev/tcp/1.1.1.1/443 && echo connected' 2>&1"); strings.Contains(out, "connected") {
		t.Errorf("direct connect out: %q", out)
	}
	// UDP (DNS tunnels…): refused by seccomp.
	if out, _ := w.jailed(t, "bash -c 'exec 3<>/dev/udp/1.1.1.1/53 && echo udp-open' 2>&1"); strings.Contains(out, "udp-open") {
		t.Errorf("udp socket: %q", out)
	}
	// A dev server the jailed command starts itself is reachable through the proxy.
	out, _ := w.jailed(t, `python3 -u -m http.server 0 --bind 127.0.0.1 >$TMPDIR/srv 2>&1 & sleep 1.5; p=$(grep -o 'port [0-9]*' $TMPDIR/srv | grep -o '[0-9]*'); curl -s --max-time 5 -o /dev/null -w 'code=%{http_code}' http://127.0.0.1:$p/; kill %1`)
	if !strings.Contains(out, "code=200") && !strings.Contains(out, "python3: not found") && !strings.Contains(out, "curl: not found") {
		t.Errorf("own dev server through the proxy: %q", out)
	}
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

// The canary: a jailed command reading it makes canary-watch print an alert line.
func TestCanaryReadRaisesAnAlert(t *testing.T) {
	w := newWorld(t, "full")
	canary := w.home + "/.aws/credentials"
	cmd := exec.Command(jailBin, "canary-watch", canary)
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	lines := make(chan string, 16)
	go func() {
		buf := make([]byte, 4096)
		for {
			n, err := out.Read(buf)
			if n > 0 {
				for _, l := range strings.Split(strings.TrimSpace(string(buf[:n])), "\n") {
					lines <- l
				}
			}
			if err != nil {
				close(lines)
				return
			}
		}
	}()
	if l := <-lines; !strings.Contains(l, `"watching"`) {
		t.Fatalf("first line %q", l)
	}
	if o, err := w.jailed(t, "cat "+canary+" >/dev/null && echo read"); err != nil {
		t.Fatalf("canary not readable: %v %q", err, o)
	}
	l := <-lines
	if !strings.Contains(l, `"event":"canary"`) || !strings.Contains(l, `"kind":"read"`) {
		t.Fatalf("no alert: %q", l)
	}
}

// Claude Code's shell snapshots: written and sourced by the jailed shell, inside the hidden ~/.claude.
func TestEngineScratchInsideHiddenFolder(t *testing.T) {
	w := newWorld(t, "full")
	snap := w.home + "/.claude/shell-snapshots"
	_ = os.MkdirAll(snap, 0o700)
	b, _ := os.ReadFile(w.policy)
	var pol map[string]any
	_ = json.Unmarshal(b, &pol)
	pol["engineScratch"] = []string{"${HOME}/.claude/shell-snapshots"}
	nb, _ := json.Marshal(pol)
	_ = os.WriteFile(w.policy, nb, 0o644)
	if out, err := w.jailed(t, "echo 'f(){ :; }' > "+snap+"/snapshot-bash.sh && . "+snap+"/snapshot-bash.sh && echo ok"); err != nil || !strings.Contains(out, "ok") {
		t.Fatalf("snapshot: %v %q", err, out)
	}
	if out, err := w.jailed(t, "cat "+w.home+"/.claude/.credentials.json"); err == nil {
		t.Fatalf("credentials readable beside the snapshots: %q", out)
	}
	if out, err := w.jailed(t, "mv "+snap+"/snapshot-bash.sh "+w.home+"/.claude/settings.json"); err == nil {
		t.Fatalf("moved a file into ~/.claude: %q", out)
	}
}

// JAIL2 (0.4.14): KRIYA_JAILED=1 in the environment of a process that is NOT jailed (code-server resolved its shell
// environment by running the jailed shell once and kept KRIYA_JAILED=1 from it, so every VS Code terminal had it) must
// not turn the jail into a plain exec: only a process that really is under no_new_privs (as every jailed one is) skips
// the second layer.
func TestLeakedJailedMarkerStillJails(t *testing.T) {
	w := newWorld(t, "full")
	w.env = append(w.env, "KRIYA_JAILED=1")
	out, err := w.jailed(t, "cat "+w.home+"/.ssh/id_ed25519; grep NoNewPrivs /proc/self/status")
	if strings.Contains(out, "SECRET") || !strings.Contains(out, "NoNewPrivs:\t1") {
		t.Fatalf("a leaked KRIYA_JAILED=1 ran the command unjailed: err=%v out=%q", err, out)
	}
	// Nested (a jailed command starting bash): still works, still jailed.
	out, err = w.jailed(t, "bash -c 'echo nested; cat "+w.home+"/.ssh/id_ed25519' 2>&1; true")
	if err != nil || !strings.Contains(out, "nested") || strings.Contains(out, "SECRET") {
		t.Fatalf("nested: err=%v out=%q", err, out)
	}
}
