package main

// The Norwii BLE Presenter Dongle's held ▲ (R5d / R5c, 0.4.9). Its keyboard interface (3243:03f2) sends nothing while
// ▲ or ▼ is held, only one burst when the hold is recognised (desk capture 2026-12-02 17:08):
//
//	▲ held: GUI+Enter, Alt+GUI+P, Shift+F5 (~40 ms apart)    ▼ held: b    (▲ / ▼ short: ← / →)
//
// GUI+Enter and Alt+GUI+P are desktop shortcuts (PowerPoint presenter macros), not buttons: they reach Kriya as
// nothing. Shift+F5 is the hold itself and reaches Kriya as a plain F5: the default map's hold ▲ (repeat the last
// reply), as on the USB presenter (web/clicker-map.js DEFAULT_BINDINGS).
// ▼ held (b; "." on an N9S) is Review mode on/off (the founder, R5d): one {type:"action", action:"reviewmode"} per
// hold, which the panel runs as it is (web/clicker.js fromBridge → handlers.reviewMode, the panel's review button), so
// no panel change is needed. While a take is recorded a short ▼ (next) still cancels it.
// The device is grabbed, so none of this reaches the desktop either.

import "time"

const (
	norwiiVID = 0x3243
	// norwiiBurstGap: the burst's keys come ~40 ms apart; a GUI+Enter followed later than this by Alt+GUI+P is not it.
	norwiiBurstGap = 200 * time.Millisecond
	// norwiiBurstMax: the whole burst is over within this (Shift+F5 ~90 ms after GUI+Enter).
	norwiiBurstMax = 500 * time.Millisecond
)

// norwiiMacroFilter: one Norwii keyboard node's events → the same, with the ▲ hold's burst made one plain F5 and the
// ▼ hold's key the reviewmode action. Pure.
// A GUI+Enter waits for the next event: Alt+GUI+P after it is the burst; anything else gives it back first.
type norwiiMacroFilter struct {
	pend    []ClickerEvent // a GUI+Enter (and its release) waiting to see whether the burst follows
	pendAt  time.Time
	burst   bool // inside the burst: Alt+GUI+P swallowed, Shift+F5 next
	burstAt time.Time
	// held: "▲" or "▼" when a hold was recognised (the caller logs it and clears it).
	held string
}

// norwiiDownHold: the ▼ hold's key, plain.
func norwiiDownHold(ev ClickerEvent) bool {
	return ev.Type == "key" && (ev.Code == "KEY_B" || ev.Code == "KEY_DOT") && !ev.Shift && !ev.Ctrl && !ev.Alt && !ev.Meta
}

func norwiiMetaEnter(ev ClickerEvent) bool {
	return ev.Type == "key" && ev.Code == "KEY_ENTER" && ev.Meta && !ev.Alt && !ev.Ctrl
}

func (f *norwiiMacroFilter) feed(ev ClickerEvent, at time.Time) []ClickerEvent {
	if f.burst && at.Sub(f.burstAt) > norwiiBurstMax {
		f.burst = false
	}
	if f.burst && ev.Type == "key" {
		switch {
		case ev.Code == "KEY_P" && ev.Alt && ev.Meta:
			return nil
		case ev.Code == "KEY_F5":
			if !ev.Down {
				f.burst = false
			} else {
				f.held = "▲"
			}
			ev.Shift, ev.Ctrl, ev.Alt, ev.Meta = false, false, false, false
			return []ClickerEvent{ev}
		}
		f.burst = false
	}
	if len(f.pend) > 0 {
		if norwiiMetaEnter(ev) && !ev.Down {
			f.pend = append(f.pend, ev)
			return nil
		}
		if ev.Type == "key" && ev.Code == "KEY_P" && ev.Alt && ev.Meta && ev.Down && at.Sub(f.pendAt) <= norwiiBurstGap {
			f.pend, f.burst, f.burstAt = nil, true, f.pendAt
			return nil
		}
		out := f.pend
		f.pend = nil
		return append(out, f.feed(ev, at)...)
	}
	if norwiiMetaEnter(ev) && ev.Down && !ev.Repeat {
		f.pend, f.pendAt = []ClickerEvent{ev}, at
		return nil
	}
	if norwiiDownHold(ev) {
		if !ev.Down || ev.Repeat {
			return nil
		}
		f.held = "▼"
		return []ClickerEvent{{Type: "action", Action: "reviewmode", Code: ev.Code, Down: true}}
	}
	return []ClickerEvent{ev}
}
