package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// The Claude token file (item 82): jobs get CLAUDE_CODE_OAUTH_TOKEN from it, never through a command line or a file
// kriya-host writes. A fake token only.
const fakeTok = "fake-token-for-kriya-host-tests-0123456789"

func writeTok(t *testing.T, p, content string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
	_ = os.Chmod(p, mode)
}

func TestReadClaudeToken(t *testing.T) {
	d := t.TempDir()
	p := filepath.Join(d, "tok.env")
	for _, content := range []string{
		"CLAUDE_CODE_OAUTH_TOKEN=" + fakeTok + "\n",
		"# from claude setup-token\nexport CLAUDE_CODE_OAUTH_TOKEN=\"" + fakeTok + "\"\r\n",
		"OTHER=1\nCLAUDE_CODE_OAUTH_TOKEN='" + fakeTok + "'\n",
		fakeTok + "\n",
	} {
		writeTok(t, p, content, 0o600)
		if tok, err := readClaudeToken(p); err != nil || tok != fakeTok {
			t.Fatalf("%q: %q %v", content, tok, err)
		}
	}
	if tok, err := readClaudeToken(filepath.Join(d, "missing")); tok != "" || err != nil {
		t.Fatalf("missing: %q %v", tok, err)
	}
	writeTok(t, p, "OTHER=1\n", 0o600)
	if _, err := readClaudeToken(p); err == nil || strings.Contains(err.Error(), fakeTok) {
		t.Fatalf("no token line: %v", err)
	}
	writeTok(t, p, "CLAUDE_CODE_OAUTH_TOKEN=a b; rm -rf /\n", 0o600)
	if _, err := readClaudeToken(p); err == nil {
		t.Fatal("a token with spaces and ; was taken")
	}
	if runtime.GOOS != "windows" {
		writeTok(t, p, "CLAUDE_CODE_OAUTH_TOKEN="+fakeTok+"\n", 0o644)
		if _, err := readClaudeToken(p); err == nil || !strings.Contains(err.Error(), "chmod 600") || strings.Contains(err.Error(), fakeTok) {
			t.Fatalf("a file others can read: %v", err)
		}
	}
}

func TestClaudeTokenFileChoice(t *testing.T) {
	c := testHost(t)
	t.Setenv("KRIYA_HOST_CLAUDE_TOKEN_FILE", "")
	if f := claudeTokenFile(c); f != "" {
		t.Fatalf("no file anywhere: %q", f)
	}
	def := filepath.Join(home(), ".config", "claude-token.env")
	writeTok(t, def, "CLAUDE_CODE_OAUTH_TOKEN="+fakeTok+"\n", 0o600)
	if f := claudeTokenFile(c); f != def {
		t.Fatalf("the default: %q", f)
	}
	t.Setenv("KRIYA_HOST_CLAUDE_TOKEN_FILE", "~/other.env")
	if f := claudeTokenFile(c); f != filepath.Join(home(), "other.env") {
		t.Fatalf("the env var: %q", f)
	}
	c.ClaudeTokenFile = "/configured/tok.env"
	if f := claudeTokenFile(c); f != "/configured/tok.env" {
		t.Fatalf("the config: %q", f)
	}
	if a := tokenArgv(c, []string{"claude", "--resume", "x"}); runtime.GOOS != "windows" && (len(a) != 7 || a[1] != "claude-exec" || a[2] != "/configured/tok.env" || a[3] != "--" || a[4] != "claude") {
		t.Fatalf("argv %v", a)
	}
	c.ClaudeTokenFile = ""
	t.Setenv("KRIYA_HOST_CLAUDE_TOKEN_FILE", "")
	os.Remove(def)
	if a := tokenArgv(c, []string{"claude"}); len(a) != 1 {
		t.Fatalf("no file: argv %v", a)
	}
}

func TestCapsTokenFile(t *testing.T) {
	c := testHost(t)
	t.Setenv("KRIYA_HOST_CLAUDE_TOKEN_FILE", "")
	writeTok(t, filepath.Join(home(), ".config", "claude-token.env"), "CLAUDE_CODE_OAUTH_TOKEN="+fakeTok+"\n", 0o600)
	caps := capabilities(c)
	if caps.Claude.Login != "tokenfile" || caps.Claude.TokenFile["ok"] != true {
		t.Fatalf("%+v", caps.Claude)
	}
	b, _ := json.Marshal(caps)
	if strings.Contains(string(b), fakeTok) {
		t.Fatal("the token is in the caps")
	}
}

// The token reaches a job started through the supervisor; it is not in spec.json.
func TestTokenReachesJob(t *testing.T) {
	c := testHost(t)
	t.Setenv("KRIYA_HOST_CLAUDE_TOKEN_FILE", "")
	writeTok(t, filepath.Join(home(), ".config", "claude-token.env"), "CLAUDE_CODE_OAUTH_TOKEN="+fakeTok+"\n", 0o600)
	folder := filepath.Join(c.Root, "tk")
	call(t, c, "prepare", map[string]any{"job": "hwtok1", "folder": folder, "sessionId": "00000000-0000-0000-0000-000000000002"})
	call(t, c, "start", map[string]any{"job": "hwtok1", "folder": folder, "args": []any{"fakeclaude"}})
	t.Cleanup(func() { tmuxCall(t, c, "", "kill-session", "-t", "=upa-hw-hwtok1") })
	pane := func() string {
		return tmuxCall(t, c, "", "capture-pane", "-p", "-J", "-t", "=upa-hw-hwtok1:", "-S", "-60")["stdout"].(string)
	}
	waitFor(t, "the prompt", 20*time.Second, func() bool { return strings.Contains(pane(), "fake claude ready") })
	tmuxCall(t, c, "token?", "load-buffer", "-b", "hw-upa-hw-hwtok1", "-")
	tmuxCall(t, c, "", "paste-buffer", "-p", "-d", "-b", "hw-upa-hw-hwtok1", "-t", "=upa-hw-hwtok1:")
	tmuxCall(t, c, "", "send-keys", "-t", "=upa-hw-hwtok1:", "Enter")
	waitFor(t, "the token line", 20*time.Second, func() bool { return strings.Contains(pane(), "token: ") })
	if !strings.Contains(pane(), "token: "+fakeTok) {
		t.Fatal(pane())
	}
	b, _ := os.ReadFile(filepath.Join(jobDir("hwtok1"), "spec.json"))
	if strings.Contains(string(b), fakeTok) || !strings.Contains(string(b), "claude-token.env") {
		t.Fatalf("spec.json: %s", b)
	}
}

// claude-exec runs the program with the token in its environment, in place of itself (tmux jobs).
func TestClaudeExec(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("tmux jobs only")
	}
	d := t.TempDir()
	p := filepath.Join(d, "tok.env")
	writeTok(t, p, "CLAUDE_CODE_OAUTH_TOKEN="+fakeTok+"\n", 0o600)
	exe, _ := os.Executable()
	// Never this process's own token, if it has one.
	clean := []string{}
	for _, e := range os.Environ() {
		if !strings.HasPrefix(e, "CLAUDE_CODE_OAUTH_TOKEN=") {
			clean = append(clean, e)
		}
	}
	cmd := exec.Command(exe, "claude-exec", p, "--", "sh", "-c", `printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN"`)
	cmd.Env = append(clean, "CLAUDE_CODE_OAUTH_TOKEN=stale-old-token")
	out, err := cmd.Output()
	if err != nil || string(out) != fakeTok {
		t.Fatalf("%q %v", out, err)
	}
	// A file others can read is not used (and the job still starts).
	_ = os.Chmod(p, 0o644)
	cmd = exec.Command(exe, "claude-exec", p, "--", "sh", "-c", `printf '%s' "${CLAUDE_CODE_OAUTH_TOKEN:-none}"`)
	cmd.Env = clean
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err = cmd.Output()
	if err != nil || string(out) != "none" || !strings.Contains(stderr.String(), "chmod 600") || strings.Contains(stderr.String(), fakeTok) {
		t.Fatalf("%q %v %q", out, err, stderr.String())
	}
}

// The machine's Claude Code version is in the caps (Kriya shows it and compares it with the version it is tested with).
func TestCapsClaudeVersion(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a shell script stands in for claude")
	}
	c := testHost(t)
	p := filepath.Join(home(), "bin", "claude")
	writeTok(t, p, "#!/bin/sh\necho '2.1.322 (Claude Code)'\n", 0o755)
	c.Claude = p
	if v := capabilities(c).Claude.Version; v != "2.1.322" {
		t.Fatalf("version %q", v)
	}
}
