package main

// The air mouse's click = Talk on macOS and Windows (0.4.7 N6b): the decisions, kept free of OS calls so they are
// unit-tested on any OS (clicker_pass_test.go). clicker_darwin.go and clicker_windows.go are the thin OS glue.
//
// macOS: the presenter's pointer interface is seized (IOKit, like its keyboard), its HID values become evdev-style
// rawEvents (macPointerEvent), clicker.go readPass turns BTN_LEFT into Talk and hands the rest, a report at a time,
// to the virtual mouse, which re-posts it with CGEventPost (pointerFrame says what to post, macButton how).
//
// Windows: nothing can be seized, so a low-level mouse hook (WH_MOUSE_LL) sees every left button event of every mouse
// and Raw Input says which device each came from. llGate pairs the two and decides: the presenter's left button is
// swallowed and becomes Talk; every other mouse's click goes through untouched (or, when Windows told the hook before
// Raw Input said whose click it was, it is held for a moment and given back with SendInput once that is known).

import (
	"strings"
	"time"
)

// evdev's relative axes (what rawEvent carries on every OS; Linux's own names are in clicker_linux.go).
const (
	passRelX, passRelY, passRelHWheel, passRelWheel = 0x00, 0x01, 0x06, 0x08
)

// macPointerEvent: one HID value of the seized pointer interface → an evdev-style event. Buttons (page 9, usage 1-5)
// are BTN_LEFT … BTN_EXTRA, 1 down / 0 up; X, Y and the wheel (Generic Desktop 0x30, 0x31, 0x38) and AC Pan (Consumer
// 0x238, the horizontal wheel) are relative moves. The HID wheel and evdev's REL_WHEEL both say up is positive; AC Pan
// and REL_HWHEEL both say right is positive. A zero move (and anything else) is nothing.
func macPointerEvent(page, usage uint32, v int64) (rawEvent, bool) {
	rel := func(code uint16) (rawEvent, bool) {
		if v == 0 {
			return rawEvent{}, false
		}
		return rawEvent{Type: evTypeRel, Code: code, Value: int32(v)}, true
	}
	switch {
	case page == 0x09 && usage >= 1 && usage <= 5:
		val := int32(0)
		if v != 0 {
			val = 1
		}
		return rawEvent{Type: evTypeKey, Code: [...]uint16{ckBtnLeft, ckBtnRight, ckBtnMiddle, ckBtnSide, ckBtnExtra}[usage-1], Value: val}, true
	case page == 0x01 && usage == 0x30:
		return rel(passRelX)
	case page == 0x01 && usage == 0x31:
		return rel(passRelY)
	case page == 0x01 && usage == 0x38:
		return rel(passRelWheel)
	case page == 0x0C && usage == 0x238:
		return rel(passRelHWheel)
	}
	return rawEvent{}, false
}

// ptrFrame: one report of the passed-through pointer, as the virtual mouse posts it: the move, the wheels and the
// buttons that changed (BTN_LEFT never: it is Talk, taken out before).
type ptrFrame struct {
	DX, DY, Wheel, HWheel int32
	Buttons               []ptrButton
}

type ptrButton struct {
	Code uint16
	Down bool
}

// pointerFrame: a report's events (up to SYN_REPORT) → what to post. Hi-res wheel codes are left out (macOS posts
// the wheel in lines); a key repeat (value 2) is not a change.
func pointerFrame(evs []rawEvent) ptrFrame {
	var f ptrFrame
	for _, e := range evs {
		switch e.Type {
		case evTypeRel:
			switch e.Code {
			case passRelX:
				f.DX += e.Value
			case passRelY:
				f.DY += e.Value
			case passRelWheel:
				f.Wheel += e.Value
			case passRelHWheel:
				f.HWheel += e.Value
			}
		case evTypeKey:
			if e.Code == ckBtnLeft || e.Value == 2 {
				continue
			}
			if _, ok := clickerButtons[e.Code]; ok {
				f.Buttons = append(f.Buttons, ptrButton{Code: e.Code, Down: e.Value != 0})
			}
		}
	}
	return f
}

// macOS CGEvent types and mouse buttons (CGEventTypes.h).
const (
	cgEventMouseMoved        = 5
	cgEventRightMouseDown    = 3
	cgEventRightMouseUp      = 4
	cgEventRightMouseDragged = 7
	cgEventOtherMouseDown    = 25
	cgEventOtherMouseUp      = 26
	cgEventOtherMouseDragged = 27
	cgEventScrollWheel       = 22
)

// macButton: an evdev button → the CGEvent mouse button number and its down, up and dragged event types. BTN_LEFT
// is not one: the left button is Talk and never posted.
func macButton(code uint16) (button uint32, down, up, dragged uint32, ok bool) {
	switch code {
	case ckBtnRight:
		return 1, cgEventRightMouseDown, cgEventRightMouseUp, cgEventRightMouseDragged, true
	case ckBtnMiddle:
		return 2, cgEventOtherMouseDown, cgEventOtherMouseUp, cgEventOtherMouseDragged, true
	case ckBtnSide:
		return 3, cgEventOtherMouseDown, cgEventOtherMouseUp, cgEventOtherMouseDragged, true
	case ckBtnExtra:
		return 4, cgEventOtherMouseDown, cgEventOtherMouseUp, cgEventOtherMouseDragged, true
	}
	return 0, 0, 0, 0, false
}

// macMoveType: the event a move is posted as: dragged while a button is held (the lowest held one), else moved.
func macMoveType(held map[uint16]bool) (typ, button uint32) {
	for _, c := range []uint16{ckBtnRight, ckBtnMiddle, ckBtnSide, ckBtnExtra} {
		if held[c] {
			b, _, _, drag, _ := macButton(c)
			return drag, b
		}
	}
	return cgEventMouseMoved, 0
}

// cgRect: a display's bounds in global points (CGRect, flat: purego passes it as four doubles).
type cgRect struct{ X, Y, W, H float64 }

func (r cgRect) has(x, y float64) bool { return x >= r.X && x < r.X+r.W && y >= r.Y && y < r.Y+r.H }

// clampToDisplays: where a move from (x, y) by (dx, dy) lands: the new point when it is on a display, else the
// nearest point of the display the pointer was on (the pointer stops at a screen edge, as a real mouse's does).
// No displays known: the point as it is.
func clampToDisplays(x, y, dx, dy float64, displays []cgRect) (float64, float64) {
	nx, ny := x+dx, y+dy
	if len(displays) == 0 {
		return nx, ny
	}
	for _, d := range displays {
		if d.has(nx, ny) {
			return nx, ny
		}
	}
	d := displays[0]
	for _, c := range displays {
		if c.has(x, y) {
			d = c
			break
		}
	}
	clamp := func(v, lo, hi float64) float64 {
		if v < lo {
			return lo
		}
		if v > hi {
			return hi
		}
		return v
	}
	return clamp(nx, d.X, d.X+d.W-1), clamp(ny, d.Y, d.Y+d.H-1)
}

// ---------------------------------------------------------------- Windows: the low-level hook's gate

// llGate pairs the low-level mouse hook's left button events (which don't say which mouse) with Raw Input's (which
// do), in order. Windows doesn't promise which of the two comes first, so:
//
//   - Raw Input first (it is queued when the hook runs): the hook's event takes it and is swallowed as Talk when it is
//     the presenter's, else let through.
//   - The hook first: the event is swallowed for now (pending); when Raw Input says whose it was, it becomes Talk (the
//     presenter's) or is given back with SendInput (anyone else's: reinject). A pending event that no Raw Input claims
//     within llPendingMax is given back as well (a click Raw Input never reports: touch, a pen …).
//
// Injected events (SendInput, the desk's remote control, our own reinjections) always pass and Raw Input with no
// device (hDevice 0: injected) is not counted.
//
// noDefer (KRIYA_HOST_CLICKER_HOOK=nodefer, in case a real PC shows the hook-first case hurts: SendInput can't click
// into an elevated window, UIPI): an event whose Raw Input isn't known yet goes through at once instead; if it was
// the presenter's, that one press is an ordinary click.
type llGate struct {
	raw     []llRaw  // Raw Input left button events no hook event has taken yet
	pending []llHook // hook events swallowed while waiting for their Raw Input (passed: let through, noDefer)
	noDefer bool
}

type llRaw struct {
	clicker string // the presenter pointer's device path ("": another mouse)
	down    bool
	at      time.Time
}

type llHook struct {
	down, passed bool
	at           time.Time
}

// llAct: what the Windows side does after a gate call: Talk (down or up) for the presenter, or SendInput a left
// button event (down or up) back to Windows.
type llAct struct {
	Talk, Reinject, Down bool
	Path                 string // Talk: the presenter pointer's device path
}

const (
	llPendingMax = 200 * time.Millisecond // a swallowed event waits this long for its Raw Input, then is given back
	llRawMax     = 500 * time.Millisecond // a Raw Input event no hook event took is forgotten after this
)

// hook: the low-level hook saw a left button event (down or up). swallow: return 1 from the hook. acts: done now.
func (g *llGate) hook(down, injected bool, now time.Time) (swallow bool, acts []llAct) {
	if injected {
		return false, nil
	}
	acts = g.expire(now)
	if len(g.pending) == 0 {
		for len(g.raw) > 0 {
			r := g.raw[0]
			g.raw = g.raw[1:]
			if r.down != down {
				continue // a Raw Input event whose hook event never came (or came injected)
			}
			if r.clicker != "" {
				return true, append(acts, llAct{Talk: true, Down: down, Path: r.clicker})
			}
			return false, acts
		}
	}
	// Not known yet whose it is (or older events still wait: keep the order).
	g.pending = append(g.pending, llHook{down: down, at: now, passed: g.noDefer})
	return !g.noDefer, acts
}

// rawInput: Raw Input reported a left button event of a real device (clicker: the presenter pointer's device path, or
// "" for any other mouse).
func (g *llGate) rawInput(clicker string, down bool, now time.Time) []llAct {
	acts := g.expire(now)
	for len(g.pending) > 0 {
		p := g.pending[0]
		g.pending = g.pending[1:]
		if p.passed {
			if p.down != down {
				continue
			}
			return acts // it went through already (noDefer): only paired
		}
		if p.down != down {
			// A swallowed event this Raw Input doesn't belong to: give it back rather than lose it.
			acts = append(acts, llAct{Reinject: true, Down: p.down})
			continue
		}
		if clicker != "" {
			return append(acts, llAct{Talk: true, Down: down, Path: clicker})
		}
		return append(acts, llAct{Reinject: true, Down: down})
	}
	g.raw = append(g.raw, llRaw{clicker: clicker, down: down, at: now})
	return acts
}

// expire: pending events that waited too long go back to Windows; old Raw Input is forgotten. Also called on a timer.
func (g *llGate) expire(now time.Time) []llAct {
	var acts []llAct
	for len(g.pending) > 0 && now.Sub(g.pending[0].at) >= llPendingMax {
		if !g.pending[0].passed {
			acts = append(acts, llAct{Reinject: true, Down: g.pending[0].down})
		}
		g.pending = g.pending[1:]
	}
	for len(g.raw) > 0 && now.Sub(g.raw[0].at) >= llRawMax {
		g.raw = g.raw[1:]
	}
	return acts
}

// reset: the hook is gone: whatever is pending goes back to Windows.
func (g *llGate) reset() []llAct {
	var acts []llAct
	for _, p := range g.pending {
		if !p.passed {
			acts = append(acts, llAct{Reinject: true, Down: p.down})
		}
	}
	g.pending, g.raw = nil, nil
	return acts
}

// clickerPermError: the virtual mouse can't be made until the user gives a permission. Its text is what Settings →
// Clicker shows as it is (the hello's airClickWhy), without "no virtual mouse:" before it.
type clickerPermError string

func (e clickerPermError) Error() string { return string(e) }

// macPassPermissionText: the plain words for the permissions macOS still has to give kriya-host.
func macPassPermissionText(miss []string) string {
	what := strings.Join(miss, " and ")
	where := "System Settings → Privacy & Security → " + strings.Join(miss, ", and → ")
	return "macOS hasn't given kriya-host " + what + " yet, so the air-mouse click stays a click. Open " + where + ", turn kriya-host on there (add it with + if it isn't listed), then run `kriya-host start`."
}
