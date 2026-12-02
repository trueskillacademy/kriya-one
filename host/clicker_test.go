package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// A fake device source: nodes with scripted key events; Open records whether it was grabbed.
type fakeNode struct {
	dev  clickerDev
	keys []rawKey
	err  error
}

type fakeSrc struct {
	mu     sync.Mutex
	nodes  []*fakeNode
	opened map[string]bool // path → grabbed
}

type fakeReader struct {
	ch   chan rawKey
	done chan struct{}
	once sync.Once
}

func (r *fakeReader) Next() (rawKey, error) {
	select {
	case k, ok := <-r.ch:
		if !ok {
			return rawKey{}, errors.New("unplugged") // its scripted events are over: the device went away
		}
		return k, nil
	case <-r.done:
		return rawKey{}, errors.New("closed")
	}
}
func (r *fakeReader) Close() error { r.once.Do(func() { close(r.done) }); return nil }

func (s *fakeSrc) List() []clickerDev {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []clickerDev
	for _, n := range s.nodes {
		out = append(out, n.dev)
	}
	return out
}

func (s *fakeSrc) Open(d clickerDev, grab bool) (clickerReader, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, n := range s.nodes {
		if n.dev.Path != d.Path {
			continue
		}
		if n.err != nil {
			return nil, n.err
		}
		if s.opened == nil {
			s.opened = map[string]bool{}
		}
		s.opened[d.Path] = grab
		r := &fakeReader{ch: make(chan rawKey, len(n.keys)), done: make(chan struct{})}
		for _, k := range n.keys {
			r.ch <- k
		}
		close(r.ch)
		return r, nil
	}
	return nil, os.ErrNotExist
}

func TestClickerKeyTable(t *testing.T) {
	for code, want := range map[uint16][2]string{
		104: {"KEY_PAGEUP", "PageUp"}, 109: {"KEY_PAGEDOWN", "PageDown"}, 48: {"KEY_B", "b"}, 52: {"KEY_DOT", "."},
		63: {"KEY_F5", "F5"}, 1: {"KEY_ESC", "Escape"}, 15: {"KEY_TAB", "Tab"}, 28: {"KEY_ENTER", "Enter"},
		115: {"KEY_VOLUMEUP", "AudioVolumeUp"}, 114: {"KEY_VOLUMEDOWN", "AudioVolumeDown"}, 66: {"KEY_F8", "F8"},
		88: {"KEY_F12", "F12"}, 183: {"KEY_F13", "F13"}, 2: {"KEY_1", "1"}, 11: {"KEY_0", "0"}, 30: {"KEY_A", "a"},
	} {
		k := clickerKeys[code]
		if k.code != want[0] || k.key != want[1] {
			t.Errorf("code %d: %v, want %v", code, k, want)
		}
	}
	if clickerCodeName(0x111) != "BTN_RIGHT" || clickerCodeName(999) != "CODE_999" {
		t.Error("button / unknown names")
	}
	// macOS's HID usages land on the same codes.
	for _, c := range []struct {
		page, usage uint32
		code        uint16
	}{{7, 0x4B, 104}, {7, 0x4E, 109}, {7, 0x05, 48}, {7, 0x37, 52}, {7, 0x3E, 63}, {7, 0x29, 1}, {7, 0x2B, 15}, {7, 0x28, 28}, {0x0C, 0xE9, 115}, {0x0C, 0xEA, 114}, {7, 0x1E, 2}, {7, 0x27, 11}, {7, 0x68, 183}} {
		if got := hidKeyboard[c.usage]; c.page == 7 && got != c.code {
			t.Errorf("HID 7/%x → %d, want %d", c.usage, got, c.code)
		}
		if got := hidConsumer[c.usage]; c.page == 0x0C && got != c.code {
			t.Errorf("HID C/%x → %d, want %d", c.usage, got, c.code)
		}
	}
}

func TestClickerTranslate(t *testing.T) {
	tr := newClickerTranslator()
	evs := tr.feed(rawKey{109, 1})
	if len(evs) != 1 || evs[0].Type != "key" || evs[0].Key != "PageDown" || evs[0].Code != "KEY_PAGEDOWN" || !evs[0].Down || evs[0].Repeat {
		t.Fatalf("%+v", evs)
	}
	if e := tr.feed(rawKey{109, 2})[0]; !e.Repeat || !e.Down {
		t.Fatalf("repeat %+v", e)
	}
	if e := tr.feed(rawKey{109, 0})[0]; e.Down {
		t.Fatalf("up %+v", e)
	}
	if tr.feed(rawKey{42, 1}) != nil { // shift: no event, but it changes the next key
		t.Fatal("modifier sent")
	}
	if e := tr.feed(rawKey{48, 1})[0]; e.Key != "B" || !e.Shift {
		t.Fatalf("shift+b %+v", e)
	}
	if e := tr.feed(rawKey{63, 1})[0]; e.Key != "F5" || !e.Shift {
		t.Fatalf("shift+F5 %+v", e)
	}
	tr.feed(rawKey{42, 0})
	b := tr.feed(rawKey{0x111, 1})
	if len(b) != 1 || b[0].Type != "button" || *b[0].Button != 2 || !b[0].Down || b[0].Code != "BTN_RIGHT" {
		t.Fatalf("button %+v", b)
	}
	if tr.feed(rawKey{0x111, 2}) != nil {
		t.Fatal("button repeat sent")
	}
	if e := tr.feed(rawKey{0x1A9, 1})[0]; e.Key != "Unidentified" || e.Code != "KEY_PRESENTATION" {
		t.Fatalf("%+v", e)
	}
}

// The JSON is what web/clicker.js fromBridge reads (the Python bridge's shape).
func TestClickerEventJSON(t *testing.T) {
	e := newClickerTranslator().feed(rawKey{104, 1})[0]
	e.ID, e.At, e.Seize = "hk1-3", 1700000000000, true
	b, _ := json.Marshal(e)
	if string(b) != `{"type":"key","key":"PageUp","code":"KEY_PAGEUP","down":true,"id":"hk1-3","at":1700000000000,"seize":true}` {
		t.Fatal(string(b))
	}
	btn := newClickerTranslator().feed(rawKey{0x110, 0})[0]
	b, _ = json.Marshal(btn)
	if string(b) != `{"type":"button","code":"BTN_LEFT","button":0,"down":false,"seize":false}` {
		t.Fatal(string(b))
	}
}

func TestClickerMatchAndPlan(t *testing.T) {
	cfg := &ClickerConfig{Enabled: true, Devices: []ClickerDevice{{VID: 0x3243, PID: 0x0122}, {Name: "BT Presenter"}}}
	kb := clickerDev{Path: "/dev/input/event5", Name: "Norwii N9S Keyboard", VID: 0x3243, PID: 0x0122, Keys: true}
	mouse := clickerDev{Path: "/dev/input/event6", Name: "Norwii N9S Mouse", VID: 0x3243, PID: 0x0122, Pointer: true, Buttons: true}
	both := clickerDev{Path: "/dev/input/event7", Name: "Norwii N9S", VID: 0x3243, PID: 0x0122, Pointer: true, Keys: true}
	other := clickerDev{Path: "/dev/input/event2", Name: "AT keyboard", VID: 1, PID: 1, Keys: true}
	bt := clickerDev{Path: "/dev/input/event9", Name: "BT Presenter Consumer Control", Keys: true}
	for _, c := range []struct {
		d    clickerDev
		want bool
	}{{kb, true}, {mouse, true}, {both, true}, {other, false}, {bt, true}, {clickerDev{Name: "BT Presenter"}, true}, {clickerDev{Name: "Other"}, false}} {
		if clickerMatch(cfg, c.d) != c.want {
			t.Errorf("match %q: want %v", c.d.Name, c.want)
		}
	}
	if clickerMatch(nil, kb) {
		t.Error("nil config matched")
	}
	if r, g := clickerPlan(kb); !r || g != clickerCanSeize {
		t.Error("keyboard: read and grab")
	}
	if r, _ := clickerPlan(mouse); r {
		t.Error("the air mouse is left to the OS")
	}
	if r, g := clickerPlan(both); !r || g {
		t.Error("pointer+keys: read, not grabbed")
	}
	if clickerBaseName("Norwii N9S Consumer Control") != "Norwii N9S" || clickerBaseName("X") != "X" {
		t.Error("base name")
	}
	cc := addClickerDevice(nil, ClickerDevice{VID: 0x3243, PID: 0x0122, Name: "Norwii N9S"})
	cc = addClickerDevice(cc, ClickerDevice{VID: 0x3243, PID: 0x0122, Name: "Norwii N9S again"})
	if !cc.Enabled || len(cc.Devices) != 1 || cc.Devices[0].Name != "Norwii N9S again" {
		t.Fatalf("%+v", cc)
	}
	if v, err := parseHex16("0x3243"); err != nil || v != 0x3243 {
		t.Fatal(v, err)
	}
}

func TestClickerManagerStreams(t *testing.T) {
	src := &fakeSrc{nodes: []*fakeNode{
		{dev: clickerDev{Path: "k", Name: "Norwii N9S Keyboard", VID: 0x3243, PID: 0x0122, Keys: true, Readable: true}, keys: []rawKey{{109, 1}, {109, 0}}},
		{dev: clickerDev{Path: "m", Name: "Norwii N9S Mouse", VID: 0x3243, PID: 0x0122, Pointer: true, Buttons: true, Readable: true}},
		{dev: clickerDev{Path: "x", Name: "Laptop keyboard", VID: 1, PID: 2, Keys: true, Readable: true}, keys: []rawKey{{30, 1}}},
		{dev: clickerDev{Path: "d", Name: "Denied", VID: 0x3243, PID: 0x0122, Keys: true}, err: os.ErrPermission},
	}}
	var mu sync.Mutex
	var got []any
	emit := func(v any) { mu.Lock(); got = append(got, v); mu.Unlock() }
	var logs []string // logged from the readers' goroutines too (gone): under mu
	// The air mouse's click as an ordinary click: its node stays the OS's (clicker_air_test.go has the Talk side).
	cfg := &ClickerConfig{Enabled: true, Devices: []ClickerDevice{{VID: 0x3243, PID: 0x0122}}, AirClick: "mouse"}
	m := newClickerManager(src, func() *ClickerConfig { return cfg }, emit, func(f string, a ...any) { mu.Lock(); logs = append(logs, f); mu.Unlock() })
	m.scan()
	deadline := time.Now().Add(2 * time.Second)
	for {
		mu.Lock()
		n := 0
		for _, v := range got {
			if _, ok := v.(ClickerEvent); ok {
				n++
			}
		}
		hello := false
		if len(got) > 0 {
			_, hello = got[len(got)-1].(map[string]any)
		}
		mu.Unlock()
		if (n == 2 && hello) || time.Now().After(deadline) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	src.mu.Lock()
	if g, ok := src.opened["k"]; !ok || g != clickerCanSeize {
		t.Errorf("keyboard node not opened/grabbed: %v", src.opened)
	}
	if _, ok := src.opened["m"]; ok {
		t.Error("the air mouse was opened")
	}
	if _, ok := src.opened["x"]; ok {
		t.Error("another keyboard was opened")
	}
	src.mu.Unlock()
	mu.Lock()
	defer mu.Unlock()
	hello, ok := got[0].(map[string]any)
	if !ok || hello["type"] != "hello" || hello["configured"] != true {
		t.Fatalf("first a hello: %#v", got)
	}
	var keys []ClickerEvent
	for _, v := range got {
		if e, ok := v.(ClickerEvent); ok {
			keys = append(keys, e)
		}
	}
	if len(keys) != 2 || keys[0].Key != "PageDown" || !keys[0].Down || keys[1].Down || keys[0].ID == keys[1].ID || !strings.HasPrefix(keys[0].ID, m.boot+"-") || keys[0].Seize != clickerCanSeize || keys[0].At == 0 {
		t.Fatalf("%+v", keys)
	}
	joined := strings.Join(logs, "\n")
	if !strings.Contains(joined, "%s") {
		t.Fatalf("permission hint logged: %v", logs)
	}
	// The keyboard's events end (the fake device is unplugged): it is dropped and a new hello says so.
	last, _ := got[len(got)-1].(map[string]any)
	if last == nil || last["type"] != "hello" {
		t.Fatalf("a hello after the device went: %#v", got[len(got)-1])
	}
}

func TestClickerOffClosesAndSaysSo(t *testing.T) {
	src := &fakeSrc{nodes: []*fakeNode{{dev: clickerDev{Path: "k", VID: 1, PID: 2, Keys: true}}}}
	var got []any
	cfg := &ClickerConfig{Enabled: false, Devices: []ClickerDevice{{VID: 1, PID: 2}}}
	m := newClickerManager(src, func() *ClickerConfig { return cfg }, func(v any) { got = append(got, v) }, func(string, ...any) {})
	m.scan()
	if len(got) != 0 || len(src.opened) != 0 {
		t.Fatal("off: nothing opened, nothing said")
	}
}

func TestClickerLearn(t *testing.T) {
	src := &fakeSrc{nodes: []*fakeNode{
		{dev: clickerDev{Path: "mouse", Name: "USB Mouse", VID: 9, PID: 9, Pointer: true, Buttons: true}, keys: []rawKey{{ckBtnLeft, 1}}},
		{dev: clickerDev{Path: "k", Name: "Norwii N9S Keyboard", VID: 0x3243, PID: 0x0122, Keys: true}, keys: []rawKey{{28, 0}, {42, 1}, {109, 1}}},
	}}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	d, k, err := clickerLearnFrom(ctx, src, 0)
	if err != nil || d.Path != "k" || k.Code != 109 {
		t.Fatal(d, k, err)
	}
	if src.opened["k"] {
		t.Fatal("learn must not grab")
	}
	if ld := learnedDevice(d); ld.VID != 0x3243 || ld.PID != 0x0122 || ld.Name != "Norwii N9S" {
		t.Fatal(ld)
	}
	// Every device refused: a permission error (the CLI prints the udev rule).
	src2 := &fakeSrc{nodes: []*fakeNode{{dev: clickerDev{Path: "k", Keys: true}, err: os.ErrPermission}}}
	if _, _, err := clickerLearnFrom(ctx, src2, 0); !errors.Is(err, os.ErrPermission) {
		t.Fatal(err)
	}
}

func TestClickerOnlyDispatch(t *testing.T) {
	c := &Config{Root: t.TempDir(), Clicker: &ClickerConfig{Enabled: true, Only: true}}
	for _, op := range []string{"start", "task", "tmux", "desktop", "phonebridge", "syncin", "prepare", "jobkill"} {
		if _, err := dispatch(c, op, json.RawMessage(`{}`)); !errors.Is(err, errClickerOnly) {
			t.Errorf("%s: %v", op, err)
		}
	}
	if r, err := dispatch(c, "clicker", nil); err != nil || r.(map[string]any)["only"] != true {
		t.Fatal(r, err)
	}
	if _, err := dispatch(c, "ping", nil); err != nil {
		t.Fatal(err)
	}
	if caps := capabilities(c); len(caps.Jobs) != 0 || caps.Clicker == nil || caps.Clicker["only"] != true {
		t.Fatalf("caps: %+v %+v", caps.Jobs, caps.Clicker)
	}
	// Not clicker-only: the usual calls go through (an unknown one is still unknown, not refused).
	c2 := &Config{Root: t.TempDir()}
	if _, err := dispatch(c2, "nope", nil); err == nil || errors.Is(err, errClickerOnly) {
		t.Fatal(err)
	}
}
