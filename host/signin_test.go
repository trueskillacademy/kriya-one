package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// EN3: Headless engine sign-in on a joined machine (Claude Code, Codex, Antigravity).

func signinHost(t *testing.T) (*Config, string) {
	t.Helper()
	c := harnessHost(t)
	c.Claude = ""
	binDir := filepath.Join(home(), ".local", "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+":/usr/bin:/bin")
	t.Setenv("KRIYA_HOST_SIGNIN_PIPES", "1")
	resetSigninForTest()
	t.Cleanup(resetSigninForTest)
	return c, binDir
}

func writeFakeCLI(t *testing.T, dir, name, script string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestSigninClaudeCodeFlow(t *testing.T) {
	c, binDir := signinHost(t)
	writeFakeCLI(t, binDir, "claude", `
if [ "$1" = "--version" ]; then echo "2.1.340 (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "login" ]; then
  echo "Opening browser to sign in..."
  echo "If the browser didn't open, visit:"
  echo "https://claude.ai/oauth/authorize?z-fake-claude-token-123"
  printf "Paste code here if prompted > "
  read code
  if [ "$code" = "VALID_CODE#STATE99" ]; then
    mkdir -p "$HOME/.claude"
    printf '{"ok":true}\n' > "$HOME/.claude/.credentials.json"
    echo "Login successful!"
    exit 0
  fi
  echo "Invalid code"
  exit 1
fi
exit 0
`)

	r := call(t, c, "signin", map[string]any{"engine": "claude", "action": "start"})
	if r["status"] != "waiting-code" {
		t.Fatalf("expected waiting-code, got %+v", r)
	}
	if r["url"] != "https://claude.ai/oauth/authorize?z-fake-claude-token-123" {
		t.Fatalf("unexpected url: %+v", r)
	}
	if r["signedIn"] != false {
		t.Fatalf("expected signedIn false: %+v", r)
	}

	// Second concurrent start must be rejected (one at a time per engine).
	if _, err := dispatch(c, "signin", []byte(`{"engine":"claude","action":"start"}`)); err == nil || !strings.Contains(err.Error(), "already") {
		t.Fatalf("expected concurrent start rejection, got %v", err)
	}

	// Submit code -> Claude writes credentials file -> probe reports signed in.
	r = call(t, c, "signin", map[string]any{"engine": "claude", "action": "code", "code": "VALID_CODE#STATE99"})
	if r["status"] != "signed-in" || r["signedIn"] != true {
		t.Fatalf("expected signed-in after valid code, got %+v", r)
	}
	// Never echo the submitted code or credentials back.
	if strings.Contains(fmtScreen(r), "VALID_CODE#STATE99") {
		t.Fatalf("code leaked in response: %+v", r)
	}
}

func TestSigninCodexDeviceFlow(t *testing.T) {
	c, binDir := signinHost(t)
	trigger := filepath.Join(home(), "codex-approve")
	writeFakeCLI(t, binDir, "codex", `
if [ "$1" = "--version" ]; then echo "codex-cli 0.154.0"; exit 0; fi
if [ "$1" = "login" ] && [ "$2" = "--device-auth" ]; then
  echo "1. Open this link in your browser and sign in to your account"
  echo "   https://auth.openai.com/codex/device"
  echo ""
  echo "2. Enter this one-time code (expires in 15 minutes)"
  echo "   ABCD-12345"
  i=0
  while [ ! -f "`+trigger+`" ] && [ $i -lt 50 ]; do
    sleep 0.1
    i=$((i+1))
  done
  if [ -f "`+trigger+`" ]; then
    mkdir -p "$HOME/.codex"
    printf '{"tokens":{}}\n' > "$HOME/.codex/auth.json"
    exit 0
  fi
  exit 1
fi
exit 0
`)

	r := call(t, c, "signin", map[string]any{"engine": "codex", "action": "start"})
	if r["status"] != "waiting-user" {
		t.Fatalf("expected waiting-user, got %+v", r)
	}
	if r["url"] != "https://auth.openai.com/codex/device" || r["code"] != "ABCD-12345" {
		t.Fatalf("unexpected url/code: %+v", r)
	}

	// User completes login in browser -> codex writes auth.json -> status poll sees signed-in.
	if err := os.WriteFile(trigger, []byte("ok"), 0o600); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "codex signed in", 5*time.Second, func() bool {
		st := call(t, c, "signin", map[string]any{"engine": "codex", "action": "status"})
		return st["status"] == "signed-in" && st["signedIn"] == true
	})
}

func TestSigninAgyGoogleOAuthFlow(t *testing.T) {
	c, binDir := signinHost(t)
	marker := filepath.Join(home(), ".gemini", "antigravity-signed-in")
	writeFakeCLI(t, binDir, "agy", `
if [ "$1" = "--version" ]; then echo "1.5.16"; exit 0; fi
if [ "$1" = "models" ]; then
  if [ -f "`+marker+`" ]; then
    echo "gemini-4-hydrogen-high	Gemini 4 Hydrogen (High)"
    exit 0
  fi
  echo "Please sign in to Antigravity" >&2
  exit 1
fi
echo "Select login method:"
echo "> 1. Google OAuth"
read choice
echo "Your browser should open automatically. If not:"
echo ""
echo "https://accounts.google.com/o/oauth2/auth?client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-"
echo "callback&state=xyz"
echo ""
echo "authorization code..."
read code
if [ "$code" = "4/0A-fake-google-auth-code" ]; then
  mkdir -p "$HOME/.gemini"
  touch "`+marker+`"
  echo "Signed in!"
  exit 0
fi
echo "Invalid authorization code"
exit 1
`)

	r := call(t, c, "signin", map[string]any{"engine": "agy", "action": "start"})
	if r["status"] != "waiting-code" {
		t.Fatalf("expected waiting-code for agy, got %+v", r)
	}
	wantURL := "https://accounts.google.com/o/oauth2/auth?client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=xyz"
	if r["url"] != wantURL {
		t.Fatalf("expected unwrapped url %q, got %+v", wantURL, r["url"])
	}

	r = call(t, c, "signin", map[string]any{"engine": "agy", "action": "code", "code": "4/0A-fake-google-auth-code"})
	if r["status"] != "signed-in" || r["signedIn"] != true {
		t.Fatalf("expected agy signed-in, got %+v", r)
	}
}

func TestSigninCancelAndTimeoutAndValidation(t *testing.T) {
	c, binDir := signinHost(t)
	writeFakeCLI(t, binDir, "codex", `
if [ "$1" = "--version" ]; then echo "codex-cli 0.154.0"; exit 0; fi
echo "https://auth.openai.com/codex/device"
echo "one-time code"
echo "WXYZ-98765"
sleep 30
`)

	// Cancel frees the engine for a fresh start.
	r := call(t, c, "signin", map[string]any{"engine": "codex", "action": "start"})
	if r["status"] != "waiting-user" {
		t.Fatalf("expected waiting-user, got %+v", r)
	}
	r = call(t, c, "signin", map[string]any{"engine": "codex", "action": "cancel"})
	if r["status"] != "idle" {
		t.Fatalf("expected idle after cancel, got %+v", r)
	}

	// Clean timeout kills the process and marks timed-out.
	prev := signinTimeout
	signinTimeout = 600 * time.Millisecond
	t.Cleanup(func() { signinTimeout = prev })
	r = call(t, c, "signin", map[string]any{"engine": "codex", "action": "start"})
	if r["status"] != "waiting-user" {
		t.Fatalf("expected waiting-user before timeout, got %+v", r)
	}
	waitFor(t, "signin timeout", 5*time.Second, func() bool {
		st := call(t, c, "signin", map[string]any{"engine": "codex", "action": "status"})
		return st["status"] == "timed-out"
	})

	// Validation: bad engine, bad action, bad code with newline.
	for _, raw := range []string{
		`{"engine":"opencode","action":"start"}`,
		`{"engine":"claude","action":"rm"}`,
		`{"engine":"claude","action":"code","code":"bad\nrm -rf"}`,
	} {
		if _, err := dispatch(c, "signin", []byte(raw)); err == nil {
			t.Fatalf("expected validation error for %s", raw)
		}
	}
}

func fmtScreen(r map[string]any) string {
	s, _ := r["screen"].(string)
	return s
}
