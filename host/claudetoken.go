package main

// The Claude token file (item 82): a long-lived token from `claude setup-token`, for machines whose stored claude.ai
// login would reach its time limit ("Login reached its time limit · Please run /login") and stop every job. The
// machine's owner writes it; kriya-host passes it to each Claude Code job it starts as CLAUDE_CODE_OAUTH_TOKEN, read
// afresh at each start (a new token needs no restart), never on a command line, in a log or in a job's spec.json.
//
// Which file: `kriya-host join --claude-token-file PATH` (config.json "claudeTokenFile"), else
// $KRIYA_HOST_CLAUDE_TOKEN_FILE, else ~/.config/claude-token.env when it exists. Its content: a line
// `CLAUDE_CODE_OAUTH_TOKEN=…` (optionally `export …` and quoted; the systemd EnvironmentFile format), or the token
// alone. It must be private to its owner (no group or other permissions), else it is not used.

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

const tokenVar = "CLAUDE_CODE_OAUTH_TOKEN"

func claudeTokenFile(c *Config) string {
	if c != nil && c.ClaudeTokenFile != "" {
		return c.ClaudeTokenFile
	}
	if p := os.Getenv("KRIYA_HOST_CLAUDE_TOKEN_FILE"); p != "" {
		return expand(p)
	}
	p := filepath.Join(home(), ".config", "claude-token.env")
	if _, err := os.Stat(p); err == nil {
		return p
	}
	return ""
}

// readClaudeToken: the token in the file; "" with no error when there is no file. An error says what is wrong with
// it (never its content).
func readClaudeToken(p string) (string, error) {
	if p == "" {
		return "", nil
	}
	st, err := os.Stat(p)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if st.IsDir() {
		return "", fmt.Errorf("%s is a folder", p)
	}
	if runtime.GOOS != "windows" && st.Mode().Perm()&0o077 != 0 {
		return "", fmt.Errorf("%s can be read by others (mode %o): chmod 600 it", p, st.Mode().Perm())
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return "", err
	}
	lines := strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n")
	tok, bare := "", []string{}
	for _, l := range lines {
		l = strings.TrimSpace(l)
		if l == "" || strings.HasPrefix(l, "#") {
			continue
		}
		l = strings.TrimSpace(strings.TrimPrefix(l, "export "))
		if k, v, ok := strings.Cut(l, "="); ok {
			if strings.TrimSpace(k) == tokenVar {
				tok = unquote(strings.TrimSpace(v))
			}
			continue
		}
		bare = append(bare, l)
	}
	if tok == "" && len(bare) == 1 {
		tok = unquote(bare[0])
	}
	if tok == "" {
		return "", fmt.Errorf("%s has no %s line", p, tokenVar)
	}
	if strings.ContainsAny(tok, " \t\"'`$;\\") {
		return "", fmt.Errorf("%s: the token has characters a token never has", p)
	}
	return tok, nil
}

func unquote(s string) string {
	if len(s) >= 2 && (s[0] == '"' || s[0] == '\'') && s[len(s)-1] == s[0] {
		return s[1 : len(s)-1]
	}
	return s
}

// withClaudeToken: env with the token from file f in place of any it had, when f has one; else env as it is.
func withClaudeToken(f string, env []string) []string {
	tok, err := readClaudeToken(f)
	if err != nil || tok == "" {
		return env
	}
	out := []string{}
	for _, e := range env {
		if !strings.HasPrefix(e, tokenVar+"=") {
			out = append(out, e)
		}
	}
	return append(out, tokenVar+"="+tok)
}

// tokenArgv: the command of a tmux job, through `kriya-host claude-exec FILE -- claude …` when a token file is set,
// so the token reaches Claude Code through its environment and not tmux's command line.
func tokenArgv(c *Config, argv []string) []string {
	f := claudeTokenFile(c)
	if f == "" || runtime.GOOS == "windows" {
		return argv
	}
	return append([]string{exePath(), "claude-exec", f, "--"}, argv...)
}

// cmdClaudeExec: kriya-host claude-exec FILE -- PROGRAM ARGS…: run PROGRAM in place of this process with the token
// from FILE in its environment (without it, and a line on stderr, when the file can't be used).
func cmdClaudeExec(args []string) {
	if len(args) < 3 || args[1] != "--" {
		fail("claude-exec <token file> -- <claude> [args…]")
	}
	if _, err := readClaudeToken(args[0]); err != nil {
		fmt.Fprintf(os.Stderr, "kriya-host: the Claude token file is not used: %v\n", err)
	}
	env := withClaudeToken(args[0], os.Environ())
	prog, err := exec.LookPath(args[2])
	if err != nil {
		fail("%s: %v", args[2], err)
	}
	if err := execReplace(prog, args[2:], env); err != nil {
		fail("%s: %v", args[2], err)
	}
}

// tokenFileLogin: "tokenfile" when the token file has a token (caps' Login), else "".
func tokenFileLogin(c *Config) string {
	if tok, err := readClaudeToken(claudeTokenFile(c)); err == nil && tok != "" {
		return "tokenfile"
	}
	return ""
}

// tokenFileState: what caps report about the token file (its path and whether it is usable; never its content).
func tokenFileState(c *Config) map[string]any {
	f := claudeTokenFile(c)
	if f == "" {
		return nil
	}
	tok, err := readClaudeToken(f)
	st := map[string]any{"path": f, "ok": err == nil && tok != ""}
	if err != nil {
		st["error"] = err.Error()
	} else if tok == "" {
		st["error"] = "no such file"
	}
	return st
}
