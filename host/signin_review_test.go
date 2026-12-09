package main

import (
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"
)

// dev.5 security review of EN3 (headless engine sign-in), findings L1 and L2.

// L1: a pasted code that the engine prints back (a rejected code, a TUI that echoes what is typed) must never come
// back to the panel in the status screen, not in the code's own answer and not in later polls.
func TestSigninPastedCodeNeverInTheScreen(t *testing.T) {
	c, binDir := signinHost(t)
	prev := signinSubmitWait
	signinSubmitWait = 700 * time.Millisecond
	t.Cleanup(func() { signinSubmitWait = prev })
	writeFakeCLI(t, binDir, "claude", `
if [ "$1" = "--version" ]; then echo "2.1.340 (Claude Code)"; exit 0; fi
echo "If the browser didn't open, visit:"
echo "https://claude.ai/oauth/authorize?z-fake"
printf "Paste code here if prompted > "
read code
echo "You pasted: $code"
echo "Invalid code, try again"
printf "Paste code here if prompted > "
read again
`)
	r := call(t, c, "signin", map[string]any{"engine": "claude", "action": "start"})
	if r["status"] != "waiting-code" {
		t.Fatalf("expected waiting-code, got %+v", r)
	}
	const code = "SECRETPASTEDCODE42#STATE7"
	b, _ := json.Marshal(map[string]any{"engine": "claude", "action": "code", "code": code})
	res, _ := dispatch(c, "signin", b)
	out, _ := json.Marshal(res)
	if strings.Contains(string(out), code) || strings.Contains(string(out), "SECRETPASTEDCODE42") {
		t.Fatalf("the code's answer holds the pasted code: %s", out)
	}
	st := call(t, c, "signin", map[string]any{"engine": "claude", "action": "status"})
	if s := fmtScreen(st); strings.Contains(s, "SECRETPASTEDCODE42") {
		t.Fatalf("a later status shows the pasted code: %q", s)
	}
	if s := fmtScreen(st); !strings.Contains(s, "Invalid code, try again") || !strings.Contains(s, "[the pasted code is not shown]") {
		t.Fatalf("the fake engine's echo line is missing (test broken?): %q", s)
	}
}

// L2: "one sign-in per engine at a time" holds when starts arrive together (a double click; the host runs each call
// in its own goroutine): exactly one starts, the others are refused, and one process runs.
func TestSigninParallelStartsOnlyOne(t *testing.T) {
	c, binDir := signinHost(t)
	writeFakeCLI(t, binDir, "codex", `
if [ "$1" = "--version" ]; then echo "codex-cli 0.154.0"; exit 0; fi
echo "https://auth.openai.com/codex/device"
echo "one-time code"
echo "WXYZ-98765"
sleep 30
`)
	const n = 6
	var wg sync.WaitGroup
	var mu sync.Mutex
	okN, refused := 0, 0
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			_, err := dispatch(c, "signin", []byte(`{"engine":"codex","action":"start"}`))
			mu.Lock()
			defer mu.Unlock()
			if err == nil {
				okN++
			} else if strings.Contains(err.Error(), "already running") {
				refused++
			} else {
				t.Errorf("unexpected error: %v", err)
			}
		}()
	}
	close(start)
	wg.Wait()
	if okN != 1 || refused != n-1 {
		t.Fatalf("parallel starts: %d started, %d refused; want 1 and %d", okN, refused, n-1)
	}
	// The one session is the live one, and cancel ends it.
	st := call(t, c, "signin", map[string]any{"engine": "codex", "action": "status"})
	if st["status"] != "waiting-user" {
		t.Fatalf("expected the one running session, got %+v", st)
	}
	st = call(t, c, "signin", map[string]any{"engine": "codex", "action": "cancel"})
	if st["status"] != "idle" {
		t.Fatalf("expected idle after cancel, got %+v", st)
	}
	// After cancel the engine can be started again.
	r := call(t, c, "signin", map[string]any{"engine": "codex", "action": "start"})
	if r["status"] != "waiting-user" {
		t.Fatalf("expected a fresh start after cancel, got %+v", r)
	}
}
