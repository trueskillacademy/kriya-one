package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The jobs' tmux server gets the Claude token file's token as it starts (13 Nov 2026: after a reboot kriya-host
// started a new tmux server without it, and new host workers sat on "Login reached its time limit"), and a running
// server that lacks it gets it too, never through a command line. The fake tmux (KRIYA_HOST_TMUX) records its
// arguments, the token in its environment, and what it was asked to source.

const fakeTmux = `#!/bin/sh
D=__D__
echo "$*" >> $D/tmux.calls
while [ "$1" = -L ]; do shift 2; done
case "$1" in
list-sessions) [ -f $D/server ] || exit 1 ;;
new-session) touch $D/server; printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN" > $D/server.env ;;
show-environment) [ -s $D/server.env ] || exit 1; echo "CLAUDE_CODE_OAUTH_TOKEN=$(cat $D/server.env)" ;;
source-file) cat "$2" > $D/sourced; sed -n 's/^set-environment -g CLAUDE_CODE_OAUTH_TOKEN "\(.*\)"$/\1/p' "$2" | tr -d '\n' > $D/server.env ;;
esac
exit 0
`

func fakeTmuxHost(t *testing.T) (dir string, cfg *Config) {
	t.Helper()
	tmp := t.TempDir()
	t.Setenv("HOME", filepath.Join(tmp, "home"))
	// HT1: never the KRIYA_HOST_HOME the tests inherited (a host worker's is the machine's live folder).
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(tmp, "home", ".kriya-host"))
	dir = filepath.Join(tmp, "fake")
	_ = os.MkdirAll(dir, 0o755)
	_ = os.MkdirAll(filepath.Join(tmp, "home", ".kriya-host"), 0o700)
	bin := filepath.Join(dir, "tmux")
	if err := os.WriteFile(bin, []byte(strings.ReplaceAll(fakeTmux, "__D__", dir)), 0o755); err != nil {
		t.Fatal(err)
	}
	old, oldScope := tmuxBin, tmuxScope
	tmuxBin, tmuxScope = bin, false
	t.Cleanup(func() { tmuxBin, tmuxScope = old, oldScope })
	tok := filepath.Join(tmp, "claude-token.env")
	if err := os.WriteFile(tok, []byte("CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-testtoken\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return dir, &Config{ClaudeTokenFile: tok}
}

func TestTmuxServerStartsWithToken(t *testing.T) {
	dir, c := fakeTmuxHost(t)
	ensureTmuxServer(c)
	if b, _ := os.ReadFile(filepath.Join(dir, "server.env")); string(b) != "sk-ant-oat01-testtoken" {
		t.Fatalf("the new tmux server's environment has %q", b)
	}
	calls, _ := os.ReadFile(filepath.Join(dir, "tmux.calls"))
	if strings.Contains(string(calls), "testtoken") {
		t.Fatalf("the token went on a command line: %s", calls)
	}
}

func TestRunningTmuxServerGetsToken(t *testing.T) {
	dir, c := fakeTmuxHost(t)
	_ = os.WriteFile(filepath.Join(dir, "server"), nil, 0o644) // a server started without it (by an older kriya-host)
	ensureTmuxServer(c)
	if b, _ := os.ReadFile(filepath.Join(dir, "server.env")); string(b) != "sk-ant-oat01-testtoken" {
		t.Fatalf("the running server's global environment has %q", b)
	}
	calls, _ := os.ReadFile(filepath.Join(dir, "tmux.calls"))
	if strings.Contains(string(calls), "testtoken") {
		t.Fatalf("the token went on a command line: %s", calls)
	}
	// The file it sourced is gone, and was private.
	if m, _ := filepath.Glob(filepath.Join(home(), ".kriya-host", "tmux-env-*")); len(m) != 0 {
		t.Fatalf("left behind: %v", m)
	}
	// Already right: nothing sourced again.
	_ = os.Remove(filepath.Join(dir, "sourced"))
	syncTmuxToken(c)
	if _, err := os.Stat(filepath.Join(dir, "sourced")); err == nil {
		t.Fatal("sourced again although the server had the token")
	}
	// No token file: nothing at all.
	_ = os.Remove(filepath.Join(dir, "server.env"))
	syncTmuxToken(&Config{ClaudeTokenFile: filepath.Join(dir, "missing")})
	if _, err := os.Stat(filepath.Join(dir, "sourced")); err == nil {
		t.Fatal("sourced without a token file")
	}
}

// Opt-in (KRIYA_HOST_REAL_TMUX=1): the real tmux, started through systemd-run's scope where there is one, on a socket
// of its own: the new server's global environment has the token.
func TestRealTmuxServerGetsToken(t *testing.T) {
	if os.Getenv("KRIYA_HOST_REAL_TMUX") != "1" {
		t.Skip("KRIYA_HOST_REAL_TMUX=1 runs it")
	}
	tmp := t.TempDir()
	tok := filepath.Join(tmp, "claude-token.env")
	_ = os.WriteFile(tok, []byte("CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-realtmuxtest\n"), 0o600)
	old := tmuxSocket
	tmuxSocket = "kriya-host-b22test-" + filepath.Base(tmp)
	t.Cleanup(func() { tmux("", "kill-server"); tmuxSocket = old })
	c := &Config{ClaudeTokenFile: tok}
	ensureTmuxServer(c)
	if r := tmux("", "show-environment", "-g", tokenVar); strings.TrimSpace(r.Stdout) != tokenVar+"=sk-ant-oat01-realtmuxtest" {
		t.Fatalf("new server: %q %q", r.Stdout, r.Stderr)
	}
	tmux("", "set-environment", "-g", "-u", tokenVar) // lost (as on 13 Nov)
	ensureTmuxServer(c)
	if r := tmux("", "show-environment", "-g", tokenVar); strings.TrimSpace(r.Stdout) != tokenVar+"=sk-ant-oat01-realtmuxtest" {
		t.Fatalf("running server: %q %q", r.Stdout, r.Stderr)
	}
}
