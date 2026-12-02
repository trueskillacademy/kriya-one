package main

import (
	"reflect"
	"strings"
	"testing"
	"time"
)

// The air mouse's click = Talk on macOS and Windows (0.4.7 N6b): the decisions, tested on any OS with fakes. The OS
// calls around them (IOKit seize, CGEventPost, WH_MOUSE_LL, Raw Input, SendInput) need a real Mac / PC: MAC-WIN-TEST.md.

func TestMacPointerEvent(t *testing.T) {
	for _, c := range []struct {
		page, usage uint32
		v           int64
		want        rawEvent
		ok          bool
	}{
		{0x09, 1, 1, ev(evTypeKey, ckBtnLeft, 1), true}, // the centre / left button: BTN_LEFT (readPass makes it Talk)
		{0x09, 1, 0, ev(evTypeKey, ckBtnLeft, 0), true},
		{0x09, 2, 1, ev(evTypeKey, ckBtnRight, 1), true},
		{0x09, 3, 1, ev(evTypeKey, ckBtnMiddle, 1), true},
		{0x09, 4, 1, ev(evTypeKey, ckBtnSide, 1), true},
		{0x09, 5, 1, ev(evTypeKey, ckBtnExtra, 1), true},
		{0x09, 6, 1, rawEvent{}, false},
		{0x01, 0x30, -7, ev(evTypeRel, passRelX, -7), true},
		{0x01, 0x31, 12, ev(evTypeRel, passRelY, 12), true},
		{0x01, 0x30, 0, rawEvent{}, false}, // no move
		{0x01, 0x38, 1, ev(evTypeRel, passRelWheel, 1), true},
		{0x0C, 0x238, -1, ev(evTypeRel, passRelHWheel, -1), true},
		{0x07, 0x4e, 1, rawEvent{}, false}, // a keyboard key on the pointer interface: not the pointer's
	} {
		got, ok := macPointerEvent(c.page, c.usage, c.v)
		if ok != c.ok || got != c.want {
			t.Errorf("page %#x usage %#x v %d: %+v %v, want %+v %v", c.page, c.usage, c.v, got, ok, c.want, c.ok)
		}
	}
}

func TestPointerFrame(t *testing.T) {
	f := pointerFrame([]rawEvent{
		ev(evTypeRel, passRelX, 3), ev(evTypeRel, passRelY, -2), ev(evTypeRel, passRelX, 1),
		ev(evTypeKey, ckBtnLeft, 1),                                // Talk: never posted
		ev(evTypeKey, ckBtnRight, 1), ev(evTypeKey, ckBtnRight, 2), // a repeat is no change
		ev(evTypeRel, passRelWheel, -1), ev(evTypeRel, passRelHWheel, 2), ev(evTypeRel, 0x0b, -120), // hi-res: left out
		synEv,
	})
	want := ptrFrame{DX: 4, DY: -2, Wheel: -1, HWheel: 2, Buttons: []ptrButton{{ckBtnRight, true}}}
	if !reflect.DeepEqual(f, want) {
		t.Fatalf("%+v, want %+v", f, want)
	}
	if f := pointerFrame([]rawEvent{ev(evTypeKey, ckBtnLeft, 0), synEv}); f.DX != 0 || len(f.Buttons) != 0 {
		t.Fatalf("the left button alone posts nothing: %+v", f)
	}
}

func TestMacButtons(t *testing.T) {
	if _, _, _, _, ok := macButton(ckBtnLeft); ok {
		t.Fatal("the left button is Talk, never posted")
	}
	b, down, up, drag, ok := macButton(ckBtnRight)
	if !ok || b != 1 || down != cgEventRightMouseDown || up != cgEventRightMouseUp || drag != cgEventRightMouseDragged {
		t.Fatal("right", b, down, up, drag)
	}
	for code, num := range map[uint16]uint32{ckBtnMiddle: 2, ckBtnSide: 3, ckBtnExtra: 4} {
		b, down, up, drag, ok := macButton(code)
		if !ok || b != num || down != cgEventOtherMouseDown || up != cgEventOtherMouseUp || drag != cgEventOtherMouseDragged {
			t.Fatal(code, b, down, up, drag)
		}
	}
	if typ, b := macMoveType(map[uint16]bool{}); typ != cgEventMouseMoved || b != 0 {
		t.Fatal("no button held: a move", typ, b)
	}
	if typ, b := macMoveType(map[uint16]bool{ckBtnMiddle: true}); typ != cgEventOtherMouseDragged || b != 2 {
		t.Fatal("middle held: a drag", typ, b)
	}
	if typ, b := macMoveType(map[uint16]bool{ckBtnRight: true, ckBtnMiddle: true}); typ != cgEventRightMouseDragged || b != 1 {
		t.Fatal("right and middle held: a right drag", typ, b)
	}
}

func TestClampToDisplays(t *testing.T) {
	two := []cgRect{{0, 0, 1920, 1080}, {1920, 0, 1280, 800}}
	for _, c := range []struct {
		x, y, dx, dy, wx, wy float64
		d                    []cgRect
	}{
		{100, 100, 5, -3, 105, 97, two},
		{1910, 500, 20, 0, 1930, 500, two},    // onto the second display
		{100, 5, 0, -50, 100, 0, two},         // the top edge
		{2000, 700, 0, 200, 2000, 799, two},   // the second display is shorter: its bottom edge
		{1919, 1000, 30, 0, 1919, 1000, two},  // below the second display: stays at the first one's right edge
		{10, 10, -500, -500, -490, -490, nil}, // no displays known: as it is
	} {
		x, y := clampToDisplays(c.x, c.y, c.dx, c.dy, c.d)
		if x != c.wx || y != c.wy {
			t.Errorf("(%v,%v)+(%v,%v) → (%v,%v), want (%v,%v)", c.x, c.y, c.dx, c.dy, x, y, c.wx, c.wy)
		}
	}
}

func TestMacPassPermissionText(t *testing.T) {
	one := macPassPermissionText([]string{"Accessibility"})
	if !strings.Contains(one, "kriya-host Accessibility yet") || !strings.Contains(one, "Privacy & Security → Accessibility,") || !strings.Contains(one, "kriya-host start") {
		t.Fatal(one)
	}
	two := macPassPermissionText([]string{"Input Monitoring", "Accessibility"})
	if !strings.Contains(two, "Input Monitoring and Accessibility") || !strings.Contains(two, "→ Input Monitoring, and → Accessibility") {
		t.Fatal(two)
	}
}

// A permission to give (macOS) is said as it is in the hello, so Settings → Clicker shows it plainly; other failures
// keep "no virtual mouse:" (Linux unchanged).
func TestClickerAirClickPermissionWhy(t *testing.T) {
	why := macPassPermissionText([]string{"Accessibility"})
	withPointer(t, nil, clickerPermError(why))
	src := &rawSrc{hold: true, nodes: []*rawNode{{dev: norwiiKb}, {dev: norwiiMouse}}}
	c := &collector{}
	m := newClickerManager(src, func() *ClickerConfig { return norwiiCfg("") }, c.emit, func(string, ...any) {})
	m.scan()
	defer m.closeAll()
	if h := c.lastHello(); h["airClick"] != "mouse" || h["airClickWhy"] != why {
		t.Fatalf("hello: %v", h)
	}
	src.mu.Lock()
	_, opened := src.opened["event3"]
	src.mu.Unlock()
	if opened {
		t.Fatal("no permission: the air mouse is not seized (the cursor must keep moving)")
	}
}

// macOS end to end with fakes: HID values of the seized air mouse, batched with a SYN per report (as the run loop
// does), through readPass: the left button is Talk, the rest reaches the virtual mouse, and what it would post has
// no left button in it.
func TestClickerAirClickMacFlow(t *testing.T) {
	out := &fakeOut{}
	withPointer(t, out, nil)
	hid := func(vals ...[3]int64) []rawEvent {
		var evs []rawEvent
		for _, v := range vals {
			if e, ok := macPointerEvent(uint32(v[0]), uint32(v[1]), v[2]); ok {
				evs = append(evs, e)
			}
		}
		return append(evs, synEv)
	}
	var evs []rawEvent
	evs = append(evs, hid([3]int64{1, 0x30, 4}, [3]int64{1, 0x31, -1})...)
	evs = append(evs, hid([3]int64{9, 1, 1})...) // centre press
	evs = append(evs, hid([3]int64{1, 0x30, 2}, [3]int64{9, 1, 0})...)
	evs = append(evs, hid([3]int64{9, 2, 1})...)
	evs = append(evs, hid([3]int64{9, 2, 0}, [3]int64{1, 0x38, -1})...)
	src := &rawSrc{nodes: []*rawNode{{dev: norwiiMouse, evs: evs}}}
	c := &collector{}
	m := newClickerManager(src, func() *ClickerConfig { return norwiiCfg("") }, c.emit, func(string, ...any) {})
	m.scan()
	defer m.closeAll()
	waitAir(t, "talk down and up", func() bool { return len(c.events()) >= 2 })
	waitAir(t, "4 reports posted", func() bool { out.mu.Lock(); defer out.mu.Unlock(); return len(out.writes) >= 4 })
	if e := c.events(); e[0].Type != "action" || e[0].Action != "talk" || e[1].Type != "action-up" {
		t.Fatalf("%+v", e)
	}
	out.mu.Lock()
	defer out.mu.Unlock()
	var frames []ptrFrame
	for _, w := range out.writes {
		frames = append(frames, pointerFrame(w))
		for _, e := range w {
			if e.Type == evTypeKey && e.Code == ckBtnLeft {
				t.Fatal("the left button reached the virtual mouse")
			}
		}
	}
	want := []ptrFrame{{DX: 4, DY: -1}, {DX: 2}, {Buttons: []ptrButton{{ckBtnRight, true}}}, {Wheel: -1, Buttons: []ptrButton{{ckBtnRight, false}}}}
	if !reflect.DeepEqual(frames, want) {
		t.Fatalf("%+v\nwant %+v", frames, want)
	}
}

// ---------------------------------------------------------------- Windows: the hook's gate

const pres = `\\?\hid#vid_3243&pid_03f2&mi_01`

func TestLLGateRawFirst(t *testing.T) {
	var g llGate
	t0 := time.Unix(100, 0)
	// The presenter: Raw Input is queued before the hook runs: swallowed, Talk.
	if acts := g.rawInput(pres, true, t0); len(acts) != 0 {
		t.Fatal(acts)
	}
	sw, acts := g.hook(true, false, t0)
	if !sw || !reflect.DeepEqual(acts, []llAct{{Talk: true, Down: true, Path: pres}}) {
		t.Fatal(sw, acts)
	}
	g.rawInput(pres, false, t0.Add(80*time.Millisecond))
	sw, acts = g.hook(false, false, t0.Add(80*time.Millisecond))
	if !sw || !reflect.DeepEqual(acts, []llAct{{Talk: true, Down: false, Path: pres}}) {
		t.Fatal(sw, acts)
	}
	// Another mouse: through, untouched.
	g.rawInput("", true, t0.Add(time.Second))
	if sw, acts := g.hook(true, false, t0.Add(time.Second)); sw || len(acts) != 0 {
		t.Fatal("someone else's click is theirs", sw, acts)
	}
	g.rawInput("", false, t0.Add(time.Second))
	if sw, _ := g.hook(false, false, t0.Add(time.Second)); sw {
		t.Fatal("and its release")
	}
	if len(g.raw) != 0 || len(g.pending) != 0 {
		t.Fatal("all paired", g)
	}
}

func TestLLGateHookFirst(t *testing.T) {
	var g llGate
	t0 := time.Unix(100, 0)
	// The hook runs before Raw Input says whose the click is: held, then Talk (the presenter's) …
	if sw, acts := g.hook(true, false, t0); !sw || len(acts) != 0 {
		t.Fatal("held until Raw Input says", sw, acts)
	}
	if acts := g.rawInput(pres, true, t0.Add(time.Millisecond)); !reflect.DeepEqual(acts, []llAct{{Talk: true, Down: true, Path: pres}}) {
		t.Fatal(acts)
	}
	// … or given back to Windows (anyone else's), in order.
	g.hook(true, false, t0.Add(time.Second))
	g.hook(false, false, t0.Add(time.Second+time.Millisecond))
	if acts := g.rawInput("", true, t0.Add(time.Second+2*time.Millisecond)); !reflect.DeepEqual(acts, []llAct{{Reinject: true, Down: true}}) {
		t.Fatal(acts)
	}
	if acts := g.rawInput("", false, t0.Add(time.Second+3*time.Millisecond)); !reflect.DeepEqual(acts, []llAct{{Reinject: true, Down: false}}) {
		t.Fatal(acts)
	}
	if len(g.raw) != 0 || len(g.pending) != 0 {
		t.Fatal("all paired", g)
	}
}

func TestLLGateInjectedAndExpiry(t *testing.T) {
	var g llGate
	t0 := time.Unix(100, 0)
	// SendInput (the desk, our own reinjection): always through, nothing counted.
	if sw, acts := g.hook(true, true, t0); sw || len(acts) != 0 || len(g.pending) != 0 {
		t.Fatal(sw, acts)
	}
	// A click Raw Input never reports (touch, a pen): given back after llPendingMax.
	g.hook(true, false, t0)
	if acts := g.expire(t0.Add(llPendingMax / 2)); len(acts) != 0 {
		t.Fatal("not yet", acts)
	}
	if acts := g.expire(t0.Add(llPendingMax)); !reflect.DeepEqual(acts, []llAct{{Reinject: true, Down: true}}) {
		t.Fatal(acts)
	}
	// Raw Input no hook event took (its hook event came injected, or never): forgotten, then not paired by mistake.
	g.rawInput(pres, true, t0)
	sw, acts := g.hook(true, false, t0.Add(llRawMax))
	if !sw || len(acts) != 0 || len(g.pending) != 1 {
		t.Fatal("a stale presenter press must not make a later click Talk", sw, acts)
	}
	// The hook goes: what it holds goes back.
	if acts := g.reset(); !reflect.DeepEqual(acts, []llAct{{Reinject: true, Down: true}}) || len(g.pending) != 0 {
		t.Fatal(acts)
	}
}

func TestLLGateMismatch(t *testing.T) {
	var g llGate
	t0 := time.Unix(100, 0)
	// A Raw Input release whose hook event never came is skipped; the press after it pairs with its own.
	g.rawInput("", false, t0)
	g.rawInput(pres, true, t0)
	if sw, acts := g.hook(true, false, t0); !sw || !reflect.DeepEqual(acts, []llAct{{Talk: true, Down: true, Path: pres}}) {
		t.Fatal(sw, acts)
	}
	// A held press whose Raw Input turns out to be a release: the press goes back, the release pairs on.
	g.hook(true, false, t0)
	g.hook(false, false, t0)
	if acts := g.rawInput("", false, t0); !reflect.DeepEqual(acts, []llAct{{Reinject: true, Down: true}, {Reinject: true, Down: false}}) {
		t.Fatal(acts)
	}
}

// KRIYA_HOST_CLICKER_HOOK=nodefer: nothing is held; a click whose Raw Input comes late just goes through (and is
// only paired afterwards, so it can't make a later click Talk).
func TestLLGateNoDefer(t *testing.T) {
	g := llGate{noDefer: true}
	t0 := time.Unix(100, 0)
	if sw, acts := g.hook(true, false, t0); sw || len(acts) != 0 {
		t.Fatal("through at once", sw, acts)
	}
	if acts := g.rawInput(pres, true, t0); len(acts) != 0 || len(g.raw) != 0 || len(g.pending) != 0 {
		t.Fatal("paired, nothing to do", acts, g)
	}
	// Raw Input first still works: the presenter's press is Talk.
	g.rawInput(pres, false, t0)
	if sw, acts := g.hook(false, false, t0); !sw || !reflect.DeepEqual(acts, []llAct{{Talk: true, Path: pres}}) {
		t.Fatal(sw, acts)
	}
	g.hook(true, false, t0)
	if acts := g.expire(t0.Add(llPendingMax)); len(acts) != 0 {
		t.Fatal("a passed event is never given back again", acts)
	}
	g.hook(true, false, t0)
	if acts := g.reset(); len(acts) != 0 {
		t.Fatal(acts)
	}
}
