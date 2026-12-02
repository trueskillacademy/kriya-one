package main

// The Claude token in the jobs' tmux server (batch 22 item 89). tmux copies a new server's global environment from
// the client that starts it, so ensureTmuxServer starts it with the token file's token (claudetoken.go) in that
// client's environment: every session then has CLAUDE_CODE_OAUTH_TOKEN, also after a reboot or a restart of this
// service, without anyone typing `tmux set-environment -g` again. A server that is already running without it (one an
// older kriya-host started) gets it through `tmux source-file` of a private file that is removed at once: the token
// never goes on a command line. (Claude Code jobs also get it from `kriya-host claude-exec` as they start.)

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// tmuxBin: the tmux program (KRIYA_HOST_TMUX: tests use a fake). tmuxScope: start the server in its own systemd scope.
var (
	tmuxBin   = firstNonEmpty(os.Getenv("KRIYA_HOST_TMUX"), "tmux")
	tmuxScope = true
)

// tmuxServerEnv: what a new tmux server starts with: the login basics and the token, when there is one.
func tmuxServerEnv(c *Config) []string { return withClaudeToken(claudeTokenFile(c), cleanEnv()) }

// syncTmuxToken: the running server's global environment gets the token file's token, when it lacks it or has an
// older one.
func syncTmuxToken(c *Config) {
	tok, err := readClaudeToken(claudeTokenFile(c))
	if err != nil || tok == "" {
		return
	}
	r := tmux("", "show-environment", "-g", tokenVar)
	if r.Code == 0 && strings.TrimSpace(r.Stdout) == tokenVar+"="+tok {
		return
	}
	if r.Code != 0 && tmux("", "list-sessions").Code != 0 {
		return // no server
	}
	_ = os.MkdirAll(baseDir(), 0o700)
	p := filepath.Join(baseDir(), "tmux-env-"+strconv.FormatInt(time.Now().UnixNano(), 36))
	if err := os.WriteFile(p, []byte("set-environment -g "+tokenVar+" \""+tok+"\"\n"), 0o600); err != nil {
		return
	}
	defer os.Remove(p)
	tmux("", "source-file", p)
}
