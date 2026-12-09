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
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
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
	return tokenArgvFile(claudeTokenFile(c), argv)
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

// ---------------------------------------------------------------- guarded Claude Code on a Mac

// Claude Code on macOS keeps its claude.ai login in the Keychain (item "Claude Code-credentials"), and the guard
// denies the Keychains to the job (always blocked; a Seatbelt rule precise enough to let the Security framework
// read that one item and no other can't be written: the client reads the keychain file itself). So Kriya Host, outside
// the sandbox, reads the login through /usr/bin/security (the tool that item's access list already trusts: no prompt)
// and hands the job only its access token, as CLAUDE_CODE_OAUTH_TOKEN, through a 0600 file under ~/.kriya-host
// (blocked to the job): never the refresh token, a command line, a log or the job's own folders. The access token
// lasts hours: a long job, or a Mac whose login lapses, wants `claude setup-token` and the token file (item 82),
// which wins over this.
//
// Linux, the same since 9 Dec 2026 (Claude Code's credentials are a key file, hidden from every guarded job): Kriya
// Host reads ~/.claude/.credentials.json outside the sandbox and hands the job only its access token; the rest of
// ~/.claude stays the job's read-write runtime (ops.go).

// keychainClaude: the Keychain item's secret (tests replace it).
var keychainClaude = readKeychainClaude

func readKeychainClaude() ([]byte, error) {
	out, err := exec.Command("/usr/bin/security", "find-generic-password", "-s", "Claude Code-credentials", "-w").Output()
	if err != nil {
		return nil, fmt.Errorf("security find-generic-password: %v", err)
	}
	return out, nil
}

// credentialsClaude: Claude Code's credentials file on Linux (tests replace it).
var credentialsClaude = func() ([]byte, error) {
	return os.ReadFile(filepath.Join(home(), ".claude", ".credentials.json"))
}

// claudeJobTokenFile: the token file a Claude Code job starts with: the owner's (item 82) when set; for a guarded job
// on the claude.ai login, one written from the login (a Mac: the Keychain's; Linux: ~/.claude/.credentials.json);
// else "" (none).
func claudeJobTokenFile(c *Config, job string, pol *GuardPolicy, endpoint bool, goos string) (string, error) {
	if f := claudeTokenFile(c); f != "" {
		return f, nil
	}
	if (goos != "darwin" && goos != "linux") || endpoint || pol == nil || pol.Mode != "guard" {
		return "", nil
	}
	var raw []byte
	var err error
	if goos == "darwin" {
		if raw, err = keychainClaude(); err != nil {
			return "", fmt.Errorf("the guard keeps the Keychain from Claude Code, and Kriya Host could not read its login from the Keychain for it (%v): sign in with `claude` on this Mac, or set up a token file with `claude setup-token` (Kriya Host: --claude-token-file)", err)
		}
	} else if raw, err = credentialsClaude(); errors.Is(err, os.ErrNotExist) {
		return "", nil // signed in another way (an API key in the environment): nothing to hand over
	} else if err != nil {
		return "", fmt.Errorf("the guard hides Claude Code's credentials file from the job, and Kriya Host could not read its login there for it (%v): sign in with `claude` on this machine, or set up a token file with `claude setup-token` (Kriya Host: --claude-token-file)", err)
	}
	var cred struct {
		OAuth struct {
			AccessToken string `json:"accessToken"`
			ExpiresAt   int64  `json:"expiresAt"`
		} `json:"claudeAiOauth"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(string(raw))), &cred); err != nil || cred.OAuth.AccessToken == "" {
		return "", errors.New("Claude Code's login has no access token: sign in with `claude` on this machine, or set up a token file with `claude setup-token`")
	}
	if cred.OAuth.ExpiresAt > 0 && time.UnixMilli(cred.OAuth.ExpiresAt).Before(time.Now().Add(5*time.Minute)) {
		return "", errors.New("Claude Code's login has expired (a guarded job can't refresh it): run `claude` once on this machine, or set up a long-lived token file with `claude setup-token`")
	}
	f := filepath.Join(stateRoot(), job+".claude-token")
	if err := os.WriteFile(f, []byte(tokenVar+"="+cred.OAuth.AccessToken+"\n"), 0o600); err != nil {
		return "", err
	}
	_ = os.Chmod(f, 0o600)
	return f, nil
}

// tokenArgvFile: argv through `kriya-host claude-exec FILE -- …` (the token in the environment of what it runs).
func tokenArgvFile(f string, argv []string) []string {
	if f == "" || runtime.GOOS == "windows" {
		return argv
	}
	return append([]string{exePath(), "claude-exec", f, "--"}, argv...)
}
