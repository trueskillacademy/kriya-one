package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// b20 (item 86 d): a tap step over a slow link (Tailscale through DERP: every UI read and shell call costs a round
// trip plus the transfer). The fake phone adds a delay to each u2 read and each shell call; the step is timed with the
// old settle (two reads always) and the new one (one read when a read is slow). `go test -run TestSlowLinkStep -v`
// prints the table for INTEGRATOR-NOTES.
func TestSlowLinkStep(t *testing.T) {
	const readDelay, shellDelay = 700 * time.Millisecond, 150 * time.Millisecond
	run := func(slow time.Duration) (opTiming, int) {
		f, fs, b := driveRig(t)
		inner := fs.u2XML
		fs.mu.Lock()
		fs.u2XML = func() string { time.Sleep(readDelay); return inner() }
		fs.mu.Unlock()
		f.mu.Lock()
		sh := f.exec
		f.exec = func(cmd string) string { time.Sleep(shellDelay); return sh(cmd) }
		f.mu.Unlock()
		old := slowRead
		slowRead = slow
		defer func() { slowRead = old }()
		// the agent read the screen a while ago (its think time): the bridge's last read is stale
		if _, err := b.do("ui_dump", map[string]any{"fast": true}); err != nil {
			t.Fatal(err)
		}
		b.dev.mu.Lock()
		b.dev.lastDump.at = time.Now().Add(-10 * time.Second)
		b.dev.mu.Unlock()
		fs.mu.Lock()
		before := len(fs.u2Calls)
		fs.mu.Unlock()
		r, err := b.do("act", map[string]any{"steps": []any{map[string]any{"op": "tap", "x": 470.0, "y": 520.0, "expect": map[string]any{"label": "Item 1", "b": []any{40.0, 420.0, 900.0, 620.0}}}}})
		if err != nil {
			t.Fatal(err)
		}
		m := r.(map[string]any)
		if m["failed"] != nil {
			t.Fatalf("failed: %+v", m["failed"])
		}
		fs.mu.Lock()
		reads := 0
		for _, c := range fs.u2Calls[before:] {
			if c == "dumpWindowHierarchy" {
				reads++
			}
		}
		fs.mu.Unlock()
		return *m["t"].(*opTiming), reads
	}
	oldT, oldReads := run(0)
	newT, newReads := run(slowRead)
	if newReads >= oldReads {
		t.Fatalf("reads per tap: before %d, after %d", oldReads, newReads)
	}
	if newT.Ms >= oldT.Ms {
		t.Fatalf("ms per tap: before %d, after %d", oldT.Ms, newT.Ms)
	}
	row := func(name string, x opTiming, reads int) string {
		return fmt.Sprintf("| %s | %d | %d | %d | %d | %d |", name, x.Ms, reads, x.Parts["hier"], x.Parts["power"], x.Parts["input"])
	}
	t.Log("\n" + strings.Join([]string{
		fmt.Sprintf("tap step on a fake slow link (u2 read +%s, shell call +%s)", readDelay, shellDelay),
		"| bridge | ms | UI reads | hier ms | power ms | input ms |",
		"|---|---|---|---|---|---|",
		row("before (settle reads twice)", oldT, oldReads),
		row("after (one read when slow)", newT, newReads),
	}, "\n"))
}
