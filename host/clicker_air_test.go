package main

import (
	"encoding/json"
	"errors"
	"os"
	"sync"
	"testing"
	"time"
)

// The air mouse's click = Talk (0.4.5 N6): a fake source whose nodes give raw events (as evdev does), and a fake
// virtual mouse that records what goes back to the desktop.

type rawNode struct {
	dev clickerDev
	evs []rawEvent
	gap time.Duration // between events (0: all at once)
}

type rawSrc struct {
	mu     sync.Mutex
	nodes  []*rawNode
	opened map[string]bool // path → grabbed
	open   map[string]*rawReader
	hold   bool // keep readers open after their events (a device still plugged in)
}

type rawReader struct {
	ch   chan rawEvent
	done chan struct{}
	once sync.Once
}

func (r *rawReader) NextRaw() (rawEvent, error) {
	select {
	case e, ok := <-r.ch:
		if !ok {
			return rawEvent{}, errors.New("unplugged")
		}
		return e, nil
	case <-r.done:
		return rawEvent{}, errors.New("closed")
	}
}

func (r *rawReader) Next() (rawKey, error) {
	for {
		e, err := r.NextRaw()
		if err != nil {
			return rawKey{}, err
		}
		if e.Type == evTypeKey {
			return rawKey{e.Code, e.Value}, nil
		}
	}
}

func (r *rawReader) Close() error { r.once.Do(func() { close(r.done) }); return nil }

func (s *rawSrc) List() []clickerDev {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []clickerDev
	for _, n := range s.nodes {
		out = append(out, n.dev)
	}
	return out
}

func (s *rawSrc) Open(d clickerDev, grab bool) (clickerReader, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, n := range s.nodes {
		if n.dev.Path != d.Path {
			continue
		}
		if s.opened == nil {
			s.opened, s.open = map[string]bool{}, map[string]*rawReader{}
		}
		s.opened[d.Path] = grab
		r := &rawReader{ch: make(chan rawEvent, len(n.evs)+1), done: make(chan struct{})}
		s.open[d.Path] = r
		go func(n *rawNode) {
			for _, e := range n.evs {
				if n.gap > 0 {
					time.Sleep(n.gap)
				}
				r.ch <- e
			}
			if !s.hold {
				close(r.ch)
			}
		}(n)
		return r, nil
	}
	return nil, os.ErrNotExist
}

type fakeOut struct {
	mu     sync.Mutex
	writes [][]rawEvent
	closed bool
}

func (o *fakeOut) Write(evs []rawEvent) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.writes = append(o.writes, append([]rawEvent(nil), evs...))
	return nil
}
func (o *fakeOut) Close() error { o.mu.Lock(); o.closed = true; o.mu.Unlock(); return nil }

// withPointer: clickerPointerOpen returns out (or err) for the test; clickerCanPass is the platform's (Linux: true).
func withPointer(t *testing.T, out clickerPointerOut, err error) *int {
	t.Helper()
	if !clickerCanPass {
		t.Skip("this platform can't pass the pointer through")
	}
	n := new(int)
	old := clickerPointerOpen
	clickerPointerOpen = func() (clickerPointerOut, error) {
		*n++
		if err != nil {
			return nil, err
		}
		return out, nil
	}
	t.Cleanup(func() { clickerPointerOpen = old })
	return n
}

var (
	norwiiKb    = clickerDev{Path: "event4", Name: "Norwii 3243:03f2 Keyboard", VID: 0x3243, PID: 0x03f2, Keys: true, Readable: true}
	norwiiMouse = clickerDev{Path: "event3", Name: "Norwii 3243:03f2 Mouse", VID: 0x3243, PID: 0x03f2, Pointer: true, Buttons: true, Readable: true}
	norwiiCfg   = func(air string) *ClickerConfig {
		return &ClickerConfig{Enabled: true, Devices: []ClickerDevice{{VID: 0x3243, PID: 0x03f2}}, AirClick: air}
	}
)

func ev(t, c uint16, v int32) rawEvent { return rawEvent{t, c, v} }

var synEv = ev(evTypeSyn, 0, 0)

const tRelX, tRelY = 0x00, 0x01 // REL_X, REL_Y (clicker_linux.go has them as ckRelX / ckRelY)

type collector struct {
	mu  sync.Mutex
	got []any
}

func (c *collector) emit(v any) { c.mu.Lock(); c.got = append(c.got, v); c.mu.Unlock() }
func (c *collector) events() []ClickerEvent {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []ClickerEvent
	for _, v := range c.got {
		if e, ok := v.(ClickerEvent); ok {
			out = append(out, e)
		}
	}
	return out
}
func (c *collector) lastHello() map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := len(c.got) - 1; i >= 0; i-- {
		if h, ok := c.got[i].(map[string]any); ok {
			return h
		}
	}
	return nil
}

func waitAir(t *testing.T, what string, f func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for !f() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestClickerAirClickPlan(t *testing.T) {
	for _, c := range []struct {
		cfg              *ClickerConfig
		d                clickerDev
		read, grab, pass bool
	}{
		{norwiiCfg(""), norwiiMouse, clickerCanPass, clickerCanPass, clickerCanPass}, // on by default
		{norwiiCfg("talk"), norwiiMouse, clickerCanPass, clickerCanPass, clickerCanPass},
		{norwiiCfg("mouse"), norwiiMouse, false, false, false},                     // an ordinary click: the OS's
		{norwiiCfg(""), norwiiKb, true, clickerCanSeize, false},                    // the keyboard as before
		{norwiiCfg(""), clickerDev{Pointer: true}, false, false, false},            // a pointer with no buttons: nothing to take
		{norwiiCfg(""), clickerDev{Pointer: true, Keys: true}, true, false, false}, // pointer+keys: read, not grabbed, as before
	} {
		r, g, p := clickerPlanFor(c.cfg, c.d)
		if r != c.read || g != c.grab || p != c.pass {
			t.Errorf("%+v air=%q: %v %v %v, want %v %v %v", c.d, c.cfg.AirClick, r, g, p, c.read, c.grab, c.pass)
		}
	}
	if clickerAirTalk(nil) || !clickerAirTalk(&ClickerConfig{}) || clickerAirTalk(&ClickerConfig{AirClick: "mouse"}) {
		t.Error("clickerAirTalk")
	}
}

func TestAirTalkGate(t *testing.T) {
	var g airTalkGate
	t0 := time.Now()
	at := func(ms int) time.Time { return t0.Add(time.Duration(ms) * time.Millisecond) }
	check := func(path string, v int32, ms int, send, down bool) {
		t.Helper()
		s, d := g.press(path, v, at(ms))
		if s != send || (send && d != down) {
			t.Fatalf("%s %d @%d: %v %v, want %v %v", path, v, ms, s, d, send, down)
		}
	}
	// One node: press, release, press again.
	check("event3", 1, 0, true, true)
	check("event3", 2, 50, false, false) // autorepeat
	check("event3", 0, 120, true, false)
	check("event3", 1, 400, true, true)
	check("event3", 0, 500, true, false)
	// Two nodes report the same press: the second is dropped, its release too.
	check("event3", 1, 1000, true, true)
	check("event4", 1, 1010, false, false)
	check("event3", 0, 1100, true, false)
	check("event4", 0, 1105, false, false)
	// The other node's copy arriving after the first's release, still within the dedupe window: dropped.
	check("event3", 1, 2000, true, true)
	check("event3", 0, 2050, true, false)
	check("event4", 1, 2080, false, false)
	check("event4", 0, 2120, false, false)
	// Well after: the other node is a press of its own.
	check("event4", 1, 3000, true, true)
	check("event4", 0, 3100, true, false)
	// A stray release (its press came before the bridge started): nothing.
	check("event3", 0, 4000, false, false)
	// A node unplugged while held: forget lets it go.
	check("event3", 1, 5000, true, true)
	if !g.forget("event3") || g.forget("event3") {
		t.Fatal("forget")
	}
	check("event4", 1, 6000, true, true)
}

func TestClickerAirClickTalkAndMotion(t *testing.T) {
	out := &fakeOut{}
	opens := withPointer(t, out, nil)
	src := &rawSrc{hold: true, nodes: []*rawNode{
		{dev: norwiiKb, evs: []rawEvent{ev(evTypeKey, 109, 1), synEv, ev(evTypeKey, 109, 0), synEv}},
		{dev: norwiiMouse, gap: 2 * time.Millisecond, evs: []rawEvent{
			ev(evTypeRel, tRelX, 5), ev(evTypeRel, tRelY, -3), synEv, // motion: back to the desktop
			ev(4, 4, 0x90001), ev(evTypeKey, ckBtnLeft, 1), synEv, // MSC_SCAN + the click: Talk (nothing to the desktop)
			ev(evTypeRel, tRelX, 1), synEv, // moving while held
			ev(evTypeKey, ckBtnLeft, 0), synEv, // release: Talk's release
			ev(evTypeKey, ckBtnRight, 1), synEv, ev(evTypeKey, ckBtnRight, 0), synEv, // the right button stays a click
			ev(evTypeRel, 0x08, -1), synEv, // the wheel
		}},
	}}
	c := &collector{}
	m := newClickerManager(src, func() *ClickerConfig { return norwiiCfg("") }, c.emit, func(string, ...any) {})
	m.scan()
	waitAir(t, "the talk press and release and the key", func() bool { return len(c.events()) >= 4 })
	waitAir(t, "the pointer writes", func() bool { out.mu.Lock(); defer out.mu.Unlock(); return len(out.writes) >= 5 })
	src.mu.Lock()
	if g, ok := src.opened["event3"]; !ok || !g {
		t.Fatalf("the pointer node is grabbed: %v", src.opened)
	}
	if g := src.opened["event4"]; g != clickerCanSeize {
		t.Fatal("the keyboard node as before")
	}
	src.mu.Unlock()
	if *opens != 1 {
		t.Fatalf("one virtual mouse, made %d", *opens)
	}
	var talk []ClickerEvent
	for _, e := range c.events() {
		if e.Code == "BTN_LEFT" {
			talk = append(talk, e)
		}
		if e.Type == "button" {
			t.Fatalf("no button event goes to Kriya from the pointer node: %+v", e)
		}
	}
	if len(talk) != 2 || talk[0].Type != "action" || talk[0].Action != "talk" || talk[0].Phase != "down" || !talk[0].Seize || talk[0].ID == "" ||
		talk[1].Type != "action-up" || talk[1].Action != "talk" || talk[0].ID == talk[1].ID {
		t.Fatalf("one Talk press and its release: %+v", talk)
	}
	out.mu.Lock()
	want := [][]rawEvent{
		{ev(evTypeRel, tRelX, 5), ev(evTypeRel, tRelY, -3), synEv},
		{ev(evTypeRel, tRelX, 1), synEv},
		{ev(evTypeKey, ckBtnRight, 1), synEv},
		{ev(evTypeKey, ckBtnRight, 0), synEv},
		{ev(evTypeRel, 0x08, -1), synEv},
	}
	b1, _ := json.Marshal(out.writes)
	b2, _ := json.Marshal(want)
	out.mu.Unlock()
	if string(b1) != string(b2) {
		t.Fatalf("to the desktop:\n got %s\nwant %s", b1, b2)
	}
	h := c.lastHello()
	if h["airClick"] != "talk" || h["pointer"] != "forward" {
		t.Fatalf("hello: %v", h)
	}
	// Turned off (Settings → Clicker / kriya-host clicker air-click mouse): the node goes back to the OS, the mouse goes.
	m.cfg = func() *ClickerConfig { return norwiiCfg("mouse") }
	m.scan()
	m.mu.Lock()
	_, still := m.open["event3"]
	m.mu.Unlock()
	out.mu.Lock()
	closed := out.closed
	out.mu.Unlock()
	if still || !closed {
		t.Fatalf("air click off: node released (%v), virtual mouse closed (%v)", !still, closed)
	}
	if h := c.lastHello(); h["airClick"] != "mouse" || h["pointer"] != "os" {
		t.Fatalf("hello after off: %v", h)
	}
	m.closeAll()
}

// One press = exactly one Talk: a presenter that reports the click on its keyboard node too.
func TestClickerAirClickDedupeAcrossNodes(t *testing.T) {
	withPointer(t, &fakeOut{}, nil)
	kb := norwiiKb
	kb.Buttons = true
	src := &rawSrc{hold: true, nodes: []*rawNode{
		{dev: kb, evs: []rawEvent{ev(evTypeKey, ckBtnLeft, 1), synEv, ev(evTypeKey, ckBtnLeft, 0), synEv}},
		{dev: norwiiMouse, evs: []rawEvent{ev(evTypeKey, ckBtnLeft, 1), synEv, ev(evTypeKey, ckBtnLeft, 0), synEv}},
	}}
	c := &collector{}
	m := newClickerManager(src, func() *ClickerConfig { return norwiiCfg("") }, c.emit, func(string, ...any) {})
	m.scan()
	defer m.closeAll()
	waitAir(t, "a talk", func() bool { return len(c.events()) >= 2 })
	time.Sleep(100 * time.Millisecond)
	evs := c.events()
	if len(evs) != 2 || evs[0].Type != "action" || evs[1].Type != "action-up" {
		t.Fatalf("one press, one Talk: %+v", evs)
	}
}

// No virtual mouse (no write access to /dev/uinput): the air mouse stays the desktop's, and the hello says why.
func TestClickerAirClickNoUinput(t *testing.T) {
	opens := withPointer(t, nil, os.ErrPermission)
	src := &rawSrc{hold: true, nodes: []*rawNode{{dev: norwiiKb}, {dev: norwiiMouse}}}
	c := &collector{}
	var logs []string
	var lmu sync.Mutex
	m := newClickerManager(src, func() *ClickerConfig { return norwiiCfg("") }, c.emit, func(f string, a ...any) { lmu.Lock(); logs = append(logs, f); lmu.Unlock() })
	m.scan()
	m.scan()
	defer m.closeAll()
	src.mu.Lock()
	_, opened := src.opened["event3"]
	src.mu.Unlock()
	if opened {
		t.Fatal("the pointer node must stay the OS's")
	}
	if *opens != 2 {
		t.Fatalf("tried again each scan: %d", *opens)
	}
	h := c.lastHello()
	if h["airClick"] != "mouse" || h["airClickWhy"] == nil {
		t.Fatalf("hello: %v", h)
	}
	lmu.Lock()
	defer lmu.Unlock()
	if len(logs) == 0 {
		t.Fatal("logged once")
	}
}

// A held click whose node is unplugged: Talk is let go (push to talk doesn't stay stuck).
func TestClickerAirClickUnpluggedWhileHeld(t *testing.T) {
	withPointer(t, &fakeOut{}, nil)
	src := &rawSrc{nodes: []*rawNode{{dev: norwiiMouse, evs: []rawEvent{ev(evTypeKey, ckBtnLeft, 1), synEv}}}}
	c := &collector{}
	m := newClickerManager(src, func() *ClickerConfig { return norwiiCfg("") }, c.emit, func(string, ...any) {})
	m.scan()
	defer m.closeAll()
	waitAir(t, "press and release", func() bool { return len(c.events()) >= 2 })
	if evs := c.events(); evs[0].Type != "action" || evs[1].Type != "action-up" {
		t.Fatalf("%+v", evs)
	}
}

// Kriya One's Settings → Clicker sets it through the "clicker" call; the config keeps it.
func TestClickerOpSetsAirClick(t *testing.T) {
	t.Setenv("KRIYA_HOST_HOME", t.TempDir())
	c := &Config{Root: t.TempDir(), Clicker: &ClickerConfig{Enabled: true, Devices: []ClickerDevice{{VID: 1, PID: 2}}}}
	if err := saveConfig(c); err != nil {
		t.Fatal(err)
	}
	r, err := dispatch(c, "clicker", json.RawMessage(`{"airClick":"mouse"}`))
	if err != nil || r.(map[string]any)["airClick"] != "mouse" {
		t.Fatal(r, err)
	}
	back, err := loadConfig()
	if err != nil || back.Clicker.AirClick != "mouse" {
		t.Fatal(back, err)
	}
	if _, err := dispatch(c, "clicker", json.RawMessage(`{"airClick":"left"}`)); err == nil {
		t.Fatal("only talk or mouse")
	}
	if r, _ := dispatch(c, "clicker", json.RawMessage(`{"airClick":"talk"}`)); r.(map[string]any)["airClick"] != "talk" {
		t.Fatal(r)
	}
}
