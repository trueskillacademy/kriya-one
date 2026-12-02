package main

import (
	"testing"
	"time"
)

// R5d / R5c (0.4.9): the Norwii BLE Presenter Dongle's keyboard interface (3243:03f2), desk capture 17:08
// (r5d-clicker-holds cap-snap.log, hidraw2), as the evdev events the kernel makes of those reports:
//
//	▲ held:  GUI+Enter (17:08:43.092–.102), Alt+GUI+P (.132–.142), Shift+F5 (.172–.182), then nothing while held
//	▼ held:  b (17:08:49.612–.662), then nothing while held
//	▼ short: → (KEY_RIGHT), ▲ short: ← (KEY_LEFT)
//
// The ▲ hold must reach Kriya as one plain F5 (0.4.8: hold ▲ = repeat), with no Meta+Enter or Alt+Meta+P on the way
// (stray desktop shortcuts, backlog R5c); ▼ held is Review mode on/off (the founder, 17:16: the panel's "reviewmode"
// action, once per hold); short presses pass unchanged.

type timedKey struct {
	ms int
	k  rawKey
}

func norwiiUpHold(at int) []timedKey {
	return []timedKey{
		{at, rawKey{125, 1}}, {at, rawKey{28, 1}}, {at + 10, rawKey{28, 0}}, {at + 10, rawKey{125, 0}},
		{at + 40, rawKey{56, 1}}, {at + 40, rawKey{125, 1}}, {at + 40, rawKey{25, 1}}, {at + 50, rawKey{25, 0}}, {at + 50, rawKey{56, 0}}, {at + 50, rawKey{125, 0}},
		{at + 80, rawKey{42, 1}}, {at + 80, rawKey{63, 1}}, {at + 90, rawKey{63, 0}}, {at + 90, rawKey{42, 0}},
	}
}

func feedNorwii(keys []timedKey) []ClickerEvent {
	t0 := time.Unix(1_800_000_000, 0)
	tr := newClickerTranslator()
	var f norwiiMacroFilter
	var out []ClickerEvent
	for _, k := range keys {
		for _, ev := range tr.feed(k.k) {
			out = append(out, f.feed(ev, t0.Add(time.Duration(k.ms)*time.Millisecond))...)
		}
	}
	return out
}

func TestNorwiiUpHoldIsOneF5(t *testing.T) {
	evs := feedNorwii(norwiiUpHold(0))
	if len(evs) != 2 {
		t.Fatalf("▲ held: %+v, want F5 down and up only", evs)
	}
	for i, ev := range evs {
		if ev.Type != "key" || ev.Key != "F5" || ev.Down != (i == 0) || ev.Shift || ev.Meta || ev.Alt || ev.Ctrl {
			t.Errorf("event %d: %+v, want a plain F5 %v", i, ev, i == 0)
		}
	}
}

func TestNorwiiDownHoldAndShortPresses(t *testing.T) {
	keys := []timedKey{
		{0, rawKey{48, 1}}, {50, rawKey{48, 0}}, // ▼ held: b
		{5950, rawKey{105, 1}}, {5990, rawKey{105, 0}}, // ▲ short: ←
		{7750, rawKey{106, 1}}, {7790, rawKey{106, 0}}, // ▼ short: →
	}
	evs := feedNorwii(keys)
	if len(evs) != 5 {
		t.Fatalf("%+v, want reviewmode, then ← and → down and up", evs)
	}
	if ev := evs[0]; ev.Type != "action" || ev.Action != "reviewmode" || ev.Phase != "" || ev.Key != "" {
		t.Errorf("▼ held: %+v, want one action reviewmode (no phase: not push to talk)", ev)
	}
	want := []string{"ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowRight"}
	for i, ev := range evs[1:] {
		if ev.Type != "key" || ev.Key != want[i] || ev.Down != (i%2 == 0) {
			t.Errorf("event %d: %+v, want %s down=%v", i+1, ev, want[i], i%2 == 0)
		}
	}
	// The other hold ▼ key of the Norwii family ("." on an N9S) too; a b with a modifier is just a key.
	evs = feedNorwii([]timedKey{{0, rawKey{52, 1}}, {50, rawKey{52, 0}}, {100, rawKey{42, 1}}, {100, rawKey{48, 1}}, {150, rawKey{48, 0}}, {150, rawKey{42, 0}}})
	if len(evs) != 3 || evs[0].Action != "reviewmode" || evs[1].Key != "B" || !evs[1].Shift {
		t.Errorf("'.' held, then Shift+b: %+v", evs)
	}
}

// Not the macro: Meta+Enter alone (no Alt+Meta+P after it) is not swallowed for good, and a burst long after an
// earlier one is recognised again. A Shift+F5 on its own stays as it is.
func TestNorwiiMacroFilterOnlyTheBurst(t *testing.T) {
	evs := feedNorwii([]timedKey{{0, rawKey{125, 1}}, {0, rawKey{28, 1}}, {10, rawKey{28, 0}}, {10, rawKey{125, 0}}, {1000, rawKey{48, 1}}, {1050, rawKey{48, 0}}})
	if len(evs) != 3 || evs[0].Key != "Enter" || !evs[0].Meta || !evs[0].Down || evs[1].Key != "Enter" || evs[1].Down || evs[2].Action != "reviewmode" {
		t.Fatalf("Meta+Enter alone: %+v, want it given back before the b", evs)
	}
	evs = feedNorwii([]timedKey{{0, rawKey{42, 1}}, {0, rawKey{63, 1}}, {10, rawKey{63, 0}}, {10, rawKey{42, 0}}})
	if len(evs) != 2 || evs[0].Key != "F5" || !evs[0].Shift {
		t.Fatalf("Shift+F5 alone: %+v", evs)
	}
	evs = feedNorwii(append(norwiiUpHold(0), norwiiUpHold(6000)...))
	if len(evs) != 4 {
		t.Fatalf("two ▲ holds: %+v, want two F5 taps", evs)
	}
}
