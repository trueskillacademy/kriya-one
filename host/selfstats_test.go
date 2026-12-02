package main

import (
	"runtime"
	"strings"
	"testing"
)

// Item 106: kriya-host's own heartbeat in its caps (every 30 s): its memory, when it started, its last error,
// shown in the launchpad's Health view. The error is short and carries no secrets.
func TestSelfStats(t *testing.T) {
	// Other tests (the launchpad heal's ALERT) note errors too: start clean.
	lastErr.Lock()
	lastErr.msg = ""
	lastErr.Unlock()
	s := selfStats()
	if runtime.GOOS == "linux" {
		if mb, _ := s["rssMB"].(float64); mb <= 0 {
			t.Fatalf("rssMB = %v", s["rssMB"])
		}
	}
	if s["lastError"] != nil {
		t.Fatalf("no error yet: %v", s["lastError"])
	}
	if _, ok := s["startedAt"].(string); !ok {
		t.Fatal("startedAt")
	}
	noteError("connect https://lp.example.test/x?token=abcdef0123456789abcdef: refused " + strings.Repeat("x", 400))
	s = selfStats()
	e, _ := s["lastError"].(string)
	if e == "" || len(e) > 300 || strings.Contains(e, "abcdef0123456789") {
		t.Fatalf("lastError = %q", e)
	}
	if !strings.Contains(e, "token=…") {
		t.Fatalf("scrubbed: %q", e)
	}
	if s["lastErrorAt"] == nil {
		t.Fatal("lastErrorAt")
	}
	if c := capabilities(&Config{Root: t.TempDir()}); c.Self == nil {
		t.Fatal("caps carry self")
	}
}
