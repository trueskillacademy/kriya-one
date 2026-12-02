package main

// The clicker bridge (docs/CLICKER.md): a wireless presenter (e.g. a Norwii N9S: a USB dongle that is a keyboard
// with PageUp / PageDown / B / . / F5 / Esc / Tab / Enter, a consumer control with the volume keys, and an air mouse)
// read straight from the device while `kriya-host run` is connected, held exclusively where the OS allows it (Linux
// EVIOCGRAB, macOS seize), and streamed to Kriya over the machine's WebSocket as {t:"clicker", ev:{…}}. Kriya One
// hands each event to its panel (web/clicker.js clickerFromHost → fromBridge), which maps it with the same mapping as
// the keyboard (web/clicker-map.js), whatever has the focus there: a text box, a cross-origin canvas page.
//
// The events are those of the TV's Python bridge (deploy/tv-kiosk/clicker-bridge): evdev code names (KEY_PAGEDOWN)
// and the browser's KeyboardEvent.key, so the learn screen and the mapping need nothing new:
//
//	{type:"hello", source:"host", devices:[{name, vid, pid, kind, grabbed, error}], configured, seize, pointer:"os"}
//	{type:"key", key:"PageDown", code:"KEY_PAGEDOWN", down:true, repeat:false, id:"h…-12", at:<unix ms>, seize:true}
//	{type:"button", button:2, code:"BTN_RIGHT", down:true, id, at, seize}   (MouseEvent.button numbering)
//
// The air mouse (a node that moves the pointer) is left to the OS: its movement and left click keep working on the
// desktop as with any mouse, so the Kriya page's own controls can be clicked with it. Only the keyboard and consumer
// nodes are grabbed. A node with both pointer movement and keys is read without a grab (seize:false), and the panel
// drops the copy of a key that also reached it as a keyboard key (web/clicker.js, the double-input guard).
//
//	kriya-host clicker learn [--vid 0x3243 --pid 0x0122] [--name N]   press a presenter button: that device is saved
//	kriya-host clicker list      every input device: VID:PID, name, kind, whether it can be read
//	kriya-host clicker status    the clicker settings and the configured devices now
//	kriya-host clicker test [--all]   print the events (the configured devices, grabbed; --all: every device, not grabbed)
//	kriya-host clicker on|off    turn the bridge on or off (join --clicker / --clicker-only turn it on)
//	kriya-host clicker air-click talk|mouse   the air mouse's click: Talk (the default) or an ordinary click
//
// The air mouse's click = Talk (0.4.5 N6, AirClick): the pointer node is held too and every event but BTN_LEFT goes
// back to the desktop through a virtual mouse (Linux: uinput, clicker_linux.go clickerPointerOpen), so the pointer
// still moves and its other buttons still click; BTN_LEFT becomes {type:"action", action:"talk", phase:"down"} and
// {type:"action-up"} on release (web/clicker.js fromBridge: a press toggles Talk, a long hold is push to talk). One
// press is one Talk: a BTN_LEFT that another node of the presenter reports for the same press is dropped (airTalkGate).
// Without the virtual mouse (Linux: no write access to /dev/uinput; macOS: Accessibility or Input Monitoring not given)
// the pointer node stays the OS's and the hello says airClick:"mouse" with the reason. macOS (0.4.7 N6b) seizes the
// air mouse and re-posts the rest with CGEventPost; Windows can't seize it, so a low-level mouse hook swallows just its
// left button (clicker_pass.go says how, clicker_darwin.go / clicker_windows.go do it).

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ClickerConfig: config.json "clicker".
type ClickerConfig struct {
	Enabled bool `json:"enabled"`
	// Only: this machine is joined for the clicker alone (install.sh --clicker-only, or kriya-clicker.tgz): no jobs, no desktop, no phone.
	Only    bool            `json:"only,omitempty"`
	Devices []ClickerDevice `json:"devices,omitempty"`
	// AirClick: what the air mouse's click (its centre / left button, BTN_LEFT on the pointer node) does: "talk"
	// (the default, as the old desk bridge mapped it: Kriya Host takes the pointer node, turns the click into Talk and
	// gives the movement back to the desktop through a virtual mouse) or "mouse" (an ordinary click; the node is left
	// to the OS). 0.4.5 N6.
	AirClick string `json:"airClick,omitempty"`
}

// clickerAirTalk: the air mouse's click is Talk (on unless the user said "mouse").
func clickerAirTalk(cfg *ClickerConfig) bool { return cfg != nil && cfg.AirClick != "mouse" }

// ClickerDevice: one presenter, by USB vendor and product (every input node of it), else by name.
type ClickerDevice struct {
	VID  uint16 `json:"vid"`
	PID  uint16 `json:"pid"`
	Name string `json:"name,omitempty"`
}

func (d ClickerDevice) String() string {
	s := fmt.Sprintf("%04x:%04x", d.VID, d.PID)
	if d.Name != "" {
		s += " " + d.Name
	}
	return s
}

func clickerOnly(c *Config) bool { return c != nil && c.Clicker != nil && c.Clicker.Only }

// ---------------------------------------------------------------- the key table (linux/input.h codes)

const (
	ckBtnLeft, ckBtnRight, ckBtnMiddle, ckBtnSide, ckBtnExtra = 0x110, 0x111, 0x112, 0x113, 0x114
)

type keyName struct{ code, key string }

// clickerKeys: evdev code → its name and the browser's KeyboardEvent.key (clicker_bridge.py KEYS).
var clickerKeys = func() map[uint16]keyName {
	k := map[uint16]keyName{
		1: {"KEY_ESC", "Escape"}, 14: {"KEY_BACKSPACE", "Backspace"}, 15: {"KEY_TAB", "Tab"}, 28: {"KEY_ENTER", "Enter"},
		57: {"KEY_SPACE", " "}, 12: {"KEY_MINUS", "-"}, 13: {"KEY_EQUAL", "="}, 26: {"KEY_LEFTBRACE", "["},
		27: {"KEY_RIGHTBRACE", "]"}, 39: {"KEY_SEMICOLON", ";"}, 40: {"KEY_APOSTROPHE", "'"}, 41: {"KEY_GRAVE", "`"},
		43: {"KEY_BACKSLASH", "\\"}, 51: {"KEY_COMMA", ","}, 52: {"KEY_DOT", "."}, 53: {"KEY_SLASH", "/"},
		102: {"KEY_HOME", "Home"}, 103: {"KEY_UP", "ArrowUp"}, 104: {"KEY_PAGEUP", "PageUp"}, 105: {"KEY_LEFT", "ArrowLeft"},
		106: {"KEY_RIGHT", "ArrowRight"}, 107: {"KEY_END", "End"}, 108: {"KEY_DOWN", "ArrowDown"},
		109: {"KEY_PAGEDOWN", "PageDown"}, 110: {"KEY_INSERT", "Insert"}, 111: {"KEY_DELETE", "Delete"},
		113: {"KEY_MUTE", "AudioVolumeMute"}, 114: {"KEY_VOLUMEDOWN", "AudioVolumeDown"}, 115: {"KEY_VOLUMEUP", "AudioVolumeUp"},
		119: {"KEY_PAUSE", "Pause"}, 158: {"KEY_BACK", "BrowserBack"}, 159: {"KEY_FORWARD", "BrowserForward"},
		163: {"KEY_NEXTSONG", "MediaTrackNext"}, 164: {"KEY_PLAYPAUSE", "MediaPlayPause"}, 165: {"KEY_PREVIOUSSONG", "MediaTrackPrevious"},
		166: {"KEY_STOPCD", "MediaStop"}, 116: {"KEY_POWER", "Power"}, 142: {"KEY_SLEEP", "Standby"}, 143: {"KEY_WAKEUP", "WakeUp"},
		207: {"KEY_PLAY", "MediaPlay"}, 0x1A9: {"KEY_PRESENTATION", "Unidentified"},
	}
	for i, ch := range "1234567890" {
		k[uint16(2+i)] = keyName{"KEY_" + string(ch), string(ch)}
	}
	for _, row := range []struct {
		s     string
		start int
	}{{"qwertyuiop", 16}, {"asdfghjkl", 30}, {"zxcvbnm", 44}} {
		for i, ch := range row.s {
			k[uint16(row.start+i)] = keyName{"KEY_" + strings.ToUpper(string(ch)), string(ch)}
		}
	}
	for i := 0; i < 10; i++ {
		k[uint16(59+i)] = keyName{fmt.Sprintf("KEY_F%d", i+1), fmt.Sprintf("F%d", i+1)}
	}
	k[87], k[88] = keyName{"KEY_F11", "F11"}, keyName{"KEY_F12", "F12"}
	for i := 0; i < 12; i++ {
		k[uint16(183+i)] = keyName{fmt.Sprintf("KEY_F%d", 13+i), fmt.Sprintf("F%d", 13+i)}
	}
	return k
}()

var clickerModifiers = map[uint16]string{42: "shift", 54: "shift", 29: "ctrl", 97: "ctrl", 56: "alt", 100: "alt", 125: "meta", 126: "meta"}

// clickerButtons: evdev mouse button → MouseEvent.button.
var clickerButtons = map[uint16]int{ckBtnLeft: 0, ckBtnMiddle: 1, ckBtnRight: 2, ckBtnSide: 3, ckBtnExtra: 4}
var clickerButtonNames = map[uint16]string{ckBtnLeft: "BTN_LEFT", ckBtnRight: "BTN_RIGHT", ckBtnMiddle: "BTN_MIDDLE", ckBtnSide: "BTN_SIDE", ckBtnExtra: "BTN_EXTRA"}

func clickerCodeName(code uint16) string {
	if k, ok := clickerKeys[code]; ok {
		return k.code
	}
	if n, ok := clickerButtonNames[code]; ok {
		return n
	}
	return fmt.Sprintf("CODE_%d", code)
}

// hidKeyboard, hidConsumer: HID usages (keyboard page 0x07, consumer page 0x0C) → evdev codes (macOS reads HID).
var hidKeyboard = func() map[uint32]uint16 {
	m := map[uint32]uint16{
		0x28: 28, 0x29: 1, 0x2A: 14, 0x2B: 15, 0x2C: 57, 0x2D: 12, 0x2E: 13, 0x2F: 26, 0x30: 27, 0x31: 43, 0x33: 39,
		0x34: 40, 0x35: 41, 0x36: 51, 0x37: 52, 0x38: 53, 0x44: 87, 0x45: 88, 0x48: 119, 0x49: 110, 0x4A: 102, 0x4B: 104,
		0x4C: 111, 0x4D: 107, 0x4E: 109, 0x4F: 106, 0x50: 105, 0x51: 108, 0x52: 103, 0x7F: 113, 0x80: 115, 0x81: 114,
		0xE0: 29, 0xE1: 42, 0xE2: 56, 0xE3: 125, 0xE4: 97, 0xE5: 54, 0xE6: 100, 0xE7: 126,
	}
	byKey := map[string]uint16{}
	for code, k := range clickerKeys {
		byKey[k.key] = code
	}
	for i := 0; i < 26; i++ {
		m[uint32(0x04+i)] = byKey[string(rune('a'+i))]
	}
	for i, ch := range "1234567890" {
		m[uint32(0x1E+i)] = byKey[string(ch)]
	}
	for i := 0; i < 10; i++ {
		m[uint32(0x3A+i)] = byKey[fmt.Sprintf("F%d", i+1)]
	}
	for i := 0; i < 12; i++ {
		m[uint32(0x68+i)] = byKey[fmt.Sprintf("F%d", 13+i)]
	}
	return m
}()

var hidConsumer = map[uint32]uint16{0xE9: 115, 0xEA: 114, 0xE2: 113, 0xCD: 164, 0xB5: 163, 0xB6: 165, 0xB7: 166, 0xB0: 207, 0x224: 158, 0x225: 159}

// clickerBeforeLearn: asks the OS for input permission first where it has such a prompt (macOS Input Monitoring).
var clickerBeforeLearn = func() {}

// ---------------------------------------------------------------- devices and events

// clickerDev: one input node (Linux /dev/input/eventN, a macOS HID interface, a Windows raw input device).
type clickerDev struct {
	Path    string
	Name    string
	VID     uint16
	PID     uint16
	Pointer bool // moves the pointer (an air mouse): left to the OS
	Keys    bool // sends keyboard or consumer keys
	Buttons bool // sends mouse buttons
	// Readable: it can be opened now (Linux: permissions); Err says why not.
	Readable bool
	Err      string
}

func (d clickerDev) kind() string {
	switch {
	case d.Pointer && d.Keys:
		return "pointer+keys"
	case d.Pointer:
		return "pointer"
	case d.Keys:
		return "keys"
	case d.Buttons:
		return "buttons"
	}
	return "other"
}

// rawKey: an EV_KEY event in evdev terms (macOS and Windows translate to these codes): value 1 down, 0 up, 2 repeat.
type rawKey struct {
	Code  uint16
	Value int32
}

// ClickerEvent: what Kriya gets (the Python bridge's event shape).
type ClickerEvent struct {
	Type   string `json:"type"`
	Action string `json:"action,omitempty"` // type "action" / "action-up": the panel's action (the air click: "talk")
	Phase  string `json:"phase,omitempty"`  // "down" (pressed) / "up"
	Key    string `json:"key,omitempty"`
	Code   string `json:"code,omitempty"`
	Button *int   `json:"button,omitempty"`
	Down   bool   `json:"down"`
	Repeat bool   `json:"repeat,omitempty"`
	Shift  bool   `json:"shift,omitempty"`
	Ctrl   bool   `json:"ctrl,omitempty"`
	Alt    bool   `json:"alt,omitempty"`
	Meta   bool   `json:"meta,omitempty"`
	ID     string `json:"id,omitempty"`
	At     int64  `json:"at,omitempty"`
	// Seize: the device is held exclusively, so this key reached no other program. False (Windows, a combined
	// pointer+keys node): the focused page may get the same key as a keyboard key too.
	Seize bool `json:"seize"`
}

// clickerTranslator: one device's raw key events → events for Kriya. Pure, for the tests.
type clickerTranslator struct {
	mods map[string]bool
}

func newClickerTranslator() *clickerTranslator {
	return &clickerTranslator{mods: map[string]bool{}}
}

func (t *clickerTranslator) feed(k rawKey) []ClickerEvent {
	if m, ok := clickerModifiers[k.Code]; ok {
		t.mods[m] = k.Value != 0
		return nil
	}
	if b, ok := clickerButtons[k.Code]; ok {
		if k.Value == 2 {
			return nil
		}
		b := b
		return []ClickerEvent{{Type: "button", Button: &b, Down: k.Value == 1, Code: clickerCodeName(k.Code)}}
	}
	key := "Unidentified"
	if n, ok := clickerKeys[k.Code]; ok {
		key = n.key
	}
	if t.mods["shift"] && len(key) == 1 {
		key = strings.ToUpper(key)
	}
	return []ClickerEvent{{Type: "key", Key: key, Code: clickerCodeName(k.Code), Down: k.Value != 0, Repeat: k.Value == 2,
		Shift: t.mods["shift"], Ctrl: t.mods["ctrl"], Alt: t.mods["alt"], Meta: t.mods["meta"]}}
}

// clickerMatch: is this node one of the configured presenters? By VID and PID (every node of the device), or by name
// when the learned device had no ids (some Bluetooth stacks, some Windows keyboards).
func clickerMatch(cfg *ClickerConfig, d clickerDev) bool {
	if cfg == nil {
		return false
	}
	for _, w := range cfg.Devices {
		if w.VID != 0 || w.PID != 0 {
			if d.VID == w.VID && d.PID == w.PID {
				return true
			}
			continue
		}
		if b := clickerBaseName(w.Name); b != "" && (d.Name == w.Name || strings.HasPrefix(d.Name, b)) {
			return true
		}
	}
	return false
}

// clickerBaseName: "Norwii N9S Keyboard" → "Norwii N9S" (the device's other nodes say Mouse, Consumer Control …).
func clickerBaseName(n string) string {
	n = strings.TrimSpace(n)
	for _, s := range []string{" Keyboard", " Mouse", " Consumer Control", " System Control"} {
		if strings.HasSuffix(n, s) {
			return strings.TrimSuffix(n, s)
		}
	}
	return n
}

// clickerPlanFor: clickerPlan, and with the air mouse's click = Talk (and a platform that can give the pointer back)
// a pure pointer node with buttons is read, grabbed and passed through (pass): its movement goes back to the OS.
func clickerPlanFor(cfg *ClickerConfig, d clickerDev) (read, grab, pass bool) {
	if d.Pointer && !d.Keys && d.Buttons && clickerAirTalk(cfg) && clickerCanPass {
		return true, true, true
	}
	read, grab = clickerPlan(d)
	return read, grab, false
}

// clickerPlan: what to do with a matching node: grab it (keys only), read it without a grab (pointer and keys on one
// node: the pointer must keep moving the OS cursor), or leave it to the OS (a pure pointer: the air mouse).
func clickerPlan(d clickerDev) (read, grab bool) {
	switch {
	case d.Pointer && !d.Keys:
		return false, false
	case d.Pointer:
		return true, false
	case d.Keys || d.Buttons:
		return true, clickerCanSeize
	}
	return false, false
}

// ---------------------------------------------------------------- the platform's side

type clickerReader interface {
	Next() (rawKey, error) // blocks; an error when the device is gone or closed
	Close() error
}

type clickerSource interface {
	List() []clickerDev
	Open(d clickerDev, grab bool) (clickerReader, error)
}

// rawEvent: any input event in evdev terms (type EV_KEY 1, EV_REL 2, EV_SYN 0 …), for the pointer pass-through.
type rawEvent struct {
	Type, Code uint16
	Value      int32
}

const (
	evTypeSyn, evTypeKey, evTypeRel = 0x00, 0x01, 0x02
)

// clickerRawReader: a reader that also gives every event (Linux evdev): what a passed-through pointer node needs.
type clickerRawReader interface {
	clickerReader
	NextRaw() (rawEvent, error)
}

// clickerPointerOut: the virtual mouse a passed-through pointer's events go back to the desktop through.
type clickerPointerOut interface {
	Write(evs []rawEvent) error
	Close() error
}

// clickerPointerOpen: make the virtual mouse (clicker_linux.go: uinput; elsewhere: not supported). Tests swap it.
var clickerPointerOpen = platformPointerOpen

// airTalkGate: one press of the air mouse's click is one Talk, whichever node (or nodes) of the presenter report it.
// A BTN_LEFT down while another node's is held, or within airTalkDedupe of another node's, is dropped with its release.
type airTalkGate struct {
	held     string // the node whose press is down now
	lastPath string
	lastAt   time.Time
	dropped  map[string]bool // nodes whose press was dropped: their release is too
}

const airTalkDedupe = 250 * time.Millisecond

// press: value 1 down, 0 up, 2 repeat → whether to send it (and as down or up).
func (g *airTalkGate) press(path string, value int32, now time.Time) (send, down bool) {
	if g.dropped == nil {
		g.dropped = map[string]bool{}
	}
	switch value {
	case 1:
		if g.held != "" || (g.lastPath != "" && g.lastPath != path && now.Sub(g.lastAt) < airTalkDedupe) {
			g.dropped[path] = true
			return false, false
		}
		g.held, g.lastPath, g.lastAt = path, path, now
		return true, true
	case 0:
		if g.dropped[path] {
			delete(g.dropped, path)
			return false, false
		}
		if g.held == path {
			g.held = ""
			return true, false
		}
	}
	return false, false
}

// forget: a node closed (unplugged): a press it held is let go (its release won't come).
func (g *airTalkGate) forget(path string) (wasHeld bool) {
	delete(g.dropped, path)
	if g.held == path {
		g.held = ""
		return true
	}
	return false
}

// The platform's source (clicker_linux.go, clicker_darwin.go, clicker_windows.go, clicker_other.go); tests swap it.
var clickerSrc clickerSource = platformClicker{}

// ---------------------------------------------------------------- the running bridge

type clickerOpen struct {
	dev     clickerDev
	r       clickerReader
	grabbed bool
	pass    bool              // a pointer node passed through (its BTN_LEFT is Talk, the rest goes to clickerManager.out)
	hold    clickerHoldReader // a passed-through node's HID reports, for a hold that sends no button (clicker_hold.go)
}

type clickerManager struct {
	src  clickerSource
	cfg  func() *ClickerConfig
	emit func(any)
	logf func(string, ...any)

	mu      sync.Mutex
	helloMu sync.Mutex // held from a hello's status to its emit (hello), never inside mu
	open    map[string]*clickerOpen
	errs    map[string]string // path → why it couldn't be opened (once per path)
	last    string            // the last hello sent (JSON)
	seq     int64
	boot    string
	hinted  bool
	gate    airTalkGate
	holdAt  time.Time         // when the last hold to talk went down (clicker_hold.go, for the log)
	out     clickerPointerOut // the virtual mouse, while a passed-through node is open
	outErr  string            // why there is none (the air click stays a click)
}

func newClickerManager(src clickerSource, cfg func() *ClickerConfig, emit func(any), logf func(string, ...any)) *clickerManager {
	return &clickerManager{src: src, cfg: cfg, emit: emit, logf: logf, open: map[string]*clickerOpen{}, errs: map[string]string{}, boot: "h" + strconv.FormatInt(time.Now().Unix(), 36)}
}

var clickerNow struct {
	sync.Mutex
	m *clickerManager
}

// clickerStart: while a session is connected and the clicker is on. Returns when ctx ends (devices released).
// It always runs: turned on later (kriya-host clicker learn / on), it starts reading within a scan, without a restart.
func clickerStart(ctx context.Context, c *Config, emit func(any)) {
	cfg := func() *ClickerConfig {
		// The config is read again on every scan: `kriya-host clicker learn` beside a running service takes effect.
		if n, err := loadConfig(); err == nil && n.Clicker != nil {
			return n.Clicker
		}
		return c.Clicker
	}
	m := newClickerManager(clickerSrc, cfg, emit, func(f string, a ...any) { fmt.Fprintf(os.Stderr, "kriya-host: clicker: "+f+"\n", a...) })
	clickerNow.Lock()
	clickerNow.m = m
	clickerNow.Unlock()
	go func() {
		m.run(ctx, 3*time.Second)
		clickerNow.Lock()
		if clickerNow.m == m {
			clickerNow.m = nil
		}
		clickerNow.Unlock()
	}()
}

func (m *clickerManager) run(ctx context.Context, every time.Duration) {
	defer m.closeAll()
	m.scan()
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			m.scan()
		}
	}
}

func (m *clickerManager) closeAll() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for p, o := range m.open {
		o.close()
		delete(m.open, p)
	}
	m.closeOutLocked()
}

// closeOutLocked: the virtual mouse goes when no passed-through node is open. m.mu held.
func (m *clickerManager) closeOutLocked() {
	for _, o := range m.open {
		if o.pass {
			return
		}
	}
	if m.out != nil {
		_ = m.out.Close()
		m.out = nil
	}
}

// pointerOut: the virtual mouse, made on first need. nil (and outErr says why) when it can't be.
func (m *clickerManager) pointerOut() clickerPointerOut {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.out != nil {
		return m.out
	}
	out, err := clickerPointerOpen()
	if err != nil {
		why := "no virtual mouse: " + err.Error()
		var perm clickerPermError
		if errors.As(err, &perm) {
			why = perm.Error() // a permission to give (macOS): said as it is
		}
		if m.outErr != why {
			m.outErr = why
			m.logf("air mouse click = Talk: %s; the click stays a mouse click (kriya-host clicker air-click mouse turns this off)", why)
		}
		return nil
	}
	m.out, m.outErr = out, ""
	return out
}

// scan: open the matching nodes that aren't open, close the ones gone or no longer configured, say hello on change.
func (m *clickerManager) scan() {
	cfg := m.cfg()
	if cfg == nil || !cfg.Enabled {
		m.closeAll()
		m.mu.Lock()
		said := m.last != ""
		m.mu.Unlock()
		if said {
			m.hello(cfg) // turned off: the panel shows it
		}
		return
	}
	want := map[string]clickerDev{}
	passOK, wantPass := true, false
	{
		for _, d := range m.src.List() {
			read, _, pass := clickerPlanFor(cfg, d)
			if !read || !clickerMatch(cfg, d) {
				continue
			}
			if pass {
				m.mu.Lock()
				_, already := m.open[d.Path]
				m.mu.Unlock()
				// No virtual mouse (no /dev/uinput access): the pointer node stays the desktop's.
				if !already && passOK && m.pointerOut() == nil {
					passOK = false
				}
				if !already && !passOK {
					continue
				}
			}
			wantPass = wantPass || pass
			want[d.Path] = d
		}
	}
	m.mu.Lock()
	for p, o := range m.open {
		_, ok := want[p]
		// Air click turned off (or on) since it was opened: open it again the new way.
		if ok {
			_, _, pass := clickerPlanFor(cfg, o.dev)
			ok = pass == o.pass
		}
		if !ok {
			o.close()
			delete(m.open, p)
			if m.gate.forget(p) {
				m.talkUpLocked(o)
			}
		}
	}
	if !wantPass {
		m.closeOutLocked()
	}
	var toOpen []clickerDev
	var holdRetry []*clickerOpen
	for p, d := range want {
		if o, ok := m.open[p]; !ok {
			toOpen = append(toOpen, d)
		} else if o.pass && o.hold == nil {
			holdRetry = append(holdRetry, o) // its hidraw wasn't readable: a udev rule added since works without a restart
		}
	}
	m.mu.Unlock()
	for _, o := range holdRetry {
		m.openHold(o)
	}
	sort.Slice(toOpen, func(i, j int) bool { return toOpen[i].Path < toOpen[j].Path })
	var opened []*clickerOpen
	for _, d := range toOpen {
		_, grab, pass := clickerPlanFor(cfg, d)
		r, err := m.src.Open(d, grab)
		if err == nil && pass {
			if _, raw := r.(clickerRawReader); !raw {
				_ = r.Close()
				err = errors.New("this platform can't pass the pointer through")
			}
		}
		if err != nil && grab && errors.Is(err, errClickerBusy) {
			err = fmt.Errorf("%w (another program holds it: a second kriya-host, clicker-bridge or `kriya-host clicker test`?)", err)
		}
		m.mu.Lock()
		if err != nil {
			if m.errs[d.Path] != err.Error() {
				m.errs[d.Path] = err.Error()
				m.logf("%s (%s): %v", d.Path, d.Name, err)
				if errors.Is(err, os.ErrPermission) && !m.hinted {
					m.hinted = true
					m.logf("%s", clickerPermissionHint(d))
				}
			}
			m.mu.Unlock()
			continue
		}
		delete(m.errs, d.Path)
		o := &clickerOpen{dev: d, r: r, grabbed: grab, pass: pass}
		m.open[d.Path] = o
		m.mu.Unlock()
		how := "grabbed (held exclusively)"
		if pass {
			how = "grabbed: its click is Talk, its movement goes back to the desktop (a virtual mouse)"
		} else if !grab {
			how = "reading (not grabbed: the OS gets its keys too)"
		}
		m.logf("%s %04x:%04x %q %s", d.Path, d.VID, d.PID, d.Name, how)
		if pass {
			m.openHold(o)
		}
		opened = append(opened, o)
	}
	// A pointer node that couldn't be opened after all: no idle virtual mouse left behind.
	m.mu.Lock()
	m.closeOutLocked()
	m.mu.Unlock()
	// The hello that names the new nodes goes first, then their readers start: Kriya never gets a node's keys before
	// the hello that says it is open, and a node that ends at once says so in a later hello (gone), never an earlier one.
	m.hello(cfg)
	for _, o := range opened {
		if o.pass {
			go m.readPass(o, cfg)
		} else {
			go m.read(o, cfg)
		}
	}
}

// emitEv: an event with its id, time and seize, to Kriya.
func (m *clickerManager) emitEv(ev ClickerEvent, seize bool) {
	m.mu.Lock()
	m.seq++
	ev.ID = fmt.Sprintf("%s-%d", m.boot, m.seq)
	m.mu.Unlock()
	ev.At = time.Now().UnixMilli()
	ev.Seize = seize
	m.emit(ev)
}

// talk: the air click's press or release through the gate (one press, one Talk, across nodes).
func (m *clickerManager) talk(o *clickerOpen, value int32) {
	m.mu.Lock()
	send, down := m.gate.press(o.dev.Path, value, time.Now())
	m.mu.Unlock()
	if !send {
		return
	}
	m.emitEv(airTalkEvent(down), true)
}

// talkUpLocked: a held air click whose node went away is let go (push to talk ends). m.mu held.
func (m *clickerManager) talkUpLocked(o *clickerOpen) {
	go m.emitEv(airTalkEvent(false), true)
}

// airTalkEvent: Talk pressed (phase down) or let go (action-up: older panels ignore that type).
func airTalkEvent(down bool) ClickerEvent {
	if down {
		return ClickerEvent{Type: "action", Action: "talk", Phase: "down", Code: "BTN_LEFT", Down: true}
	}
	return ClickerEvent{Type: "action-up", Action: "talk", Phase: "up", Code: "BTN_LEFT"}
}

// gone: a node's reader ended (unplugged or closed).
func (m *clickerManager) gone(o *clickerOpen, err error) {
	m.mu.Lock()
	if m.open[o.dev.Path] == o {
		delete(m.open, o.dev.Path)
		m.logf("%s (%s): gone (%v)", o.dev.Path, o.dev.Name, err)
		if m.gate.forget(o.dev.Path) {
			m.talkUpLocked(o)
		}
		m.closeOutLocked()
	}
	o.close() // o.hold is set under m.mu (openHold)
	m.mu.Unlock()
	m.hello(m.cfg())
}

// readPass: a passed-through pointer node: BTN_LEFT is Talk; movement, the wheel and the other buttons go back to the
// desktop through the virtual mouse, a report (up to SYN_REPORT) at a time.
func (m *clickerManager) readPass(o *clickerOpen, cfg *ClickerConfig) {
	rr := o.r.(clickerRawReader)
	var pending []rawEvent
	for {
		e, err := rr.NextRaw()
		if err != nil {
			m.gone(o, err)
			return
		}
		switch {
		case e.Type == evTypeKey && e.Code == ckBtnLeft:
			m.talk(o, e.Value)
		case e.Type == evTypeKey || e.Type == evTypeRel:
			pending = append(pending, e)
		case e.Type == evTypeSyn && e.Code == 0:
			if len(pending) == 0 {
				continue
			}
			m.mu.Lock()
			out := m.out
			m.mu.Unlock()
			if out != nil {
				_ = out.Write(append(pending, rawEvent{evTypeSyn, 0, 0}))
			}
			pending = pending[:0]
		}
	}
}

func (m *clickerManager) read(o *clickerOpen, cfg *ClickerConfig) {
	tr := newClickerTranslator()
	air := clickerAirTalk(cfg)
	var norwii *norwiiMacroFilter // the Norwii's held ▲ / ▼ (clicker_norwii.go)
	if o.dev.VID == norwiiVID && o.grabbed {
		norwii = &norwiiMacroFilter{}
	}
	for {
		k, err := o.r.Next()
		if err != nil {
			m.gone(o, err)
			return
		}
		// A grabbed node's own BTN_LEFT is the air click too (some presenters report it on the keyboard node): Talk,
		// once, with the pointer node's copy of the same press dropped.
		if air && o.grabbed && k.Code == ckBtnLeft {
			m.talk(o, k.Value)
			continue
		}
		evs := tr.feed(k)
		if norwii != nil {
			now := time.Now()
			var out []ClickerEvent
			for _, ev := range evs {
				out = append(out, norwii.feed(ev, now)...)
			}
			evs = out
			if norwii.held != "" {
				what := map[string]string{"▲": "▲ held: repeat (its desktop shortcuts dropped)", "▼": "▼ held: review mode on/off"}[norwii.held]
				norwii.held = ""
				m.logf("%s: %s", o.dev.Path, what)
			}
		}
		for _, ev := range evs {
			if ev.Type == "button" && !o.grabbed {
				continue // the OS acts on the mouse buttons of a node it keeps: never twice
			}
			m.emitEv(ev, o.grabbed)
		}
	}
}

type clickerDevView struct {
	Path    string `json:"path"`
	Name    string `json:"name"`
	VID     string `json:"vid"`
	PID     string `json:"pid"`
	Kind    string `json:"kind"`
	Grabbed bool   `json:"grabbed"`
	Error   string `json:"error,omitempty"`
}

// status: the hello (also what the caps and `kriya-host clicker status` show).
func (m *clickerManager) status(cfg *ClickerConfig) map[string]any {
	m.mu.Lock()
	defer m.mu.Unlock()
	devs := []clickerDevView{}
	seize := len(m.open) > 0
	pass := false
	for _, o := range m.open {
		devs = append(devs, clickerDevView{Path: o.dev.Path, Name: o.dev.Name, VID: fmt.Sprintf("%04x", o.dev.VID), PID: fmt.Sprintf("%04x", o.dev.PID), Kind: o.dev.kind(), Grabbed: o.grabbed})
		seize = seize && o.grabbed
		pass = pass || o.pass
	}
	for p, e := range m.errs {
		devs = append(devs, clickerDevView{Path: p, Error: e})
	}
	sort.Slice(devs, func(i, j int) bool { return devs[i].Path < devs[j].Path })
	pointer := "os"
	if pass {
		pointer = "forward"
	}
	st := map[string]any{"type": "hello", "source": "host", "enabled": cfg != nil && cfg.Enabled, "devices": devs, "configured": cfg != nil && len(cfg.Devices) > 0, "seize": seize, "pointer": pointer}
	// The air mouse's click: "talk" (set, and the pointer node is passed through now, or no air mouse is connected),
	// or "mouse" (turned off, or it can't be: airClickWhy).
	switch {
	case !clickerAirTalk(cfg):
		st["airClick"] = "mouse"
	case !clickerCanPass:
		st["airClick"], st["airClickWhy"] = "mouse", clickerPassNote
	case m.outErr != "" && !pass:
		st["airClick"], st["airClickWhy"] = "mouse", m.outErr
	default:
		st["airClick"] = "talk"
	}
	return st
}

func (m *clickerManager) hello(cfg *ClickerConfig) {
	// One hello at a time, from its state to its emit: a reader's gone() and a scan otherwise both take a status, and
	// the older one (still naming the node that went) could be sent last and stay what Kriya shows.
	m.helloMu.Lock()
	defer m.helloMu.Unlock()
	st := m.status(cfg)
	b, _ := json.Marshal(st)
	m.mu.Lock()
	same := string(b) == m.last
	m.last = string(b)
	m.mu.Unlock()
	if !same {
		m.emit(st)
	}
}

// clickerCapsInfo: caps.clicker, so Kriya's Machines page shows it (nil when the clicker is off).
func clickerCapsInfo(c *Config) map[string]any {
	if c == nil || c.Clicker == nil || !c.Clicker.Enabled {
		return nil
	}
	out := map[string]any{"enabled": true, "only": c.Clicker.Only, "configured": len(c.Clicker.Devices) > 0, "seize": clickerCanSeize, "devices": []clickerDevView{}}
	clickerNow.Lock()
	m := clickerNow.m
	clickerNow.Unlock()
	if m != nil {
		st := m.status(c.Clicker)
		out["devices"], out["seize"] = st["devices"], st["seize"]
		out["airClick"] = st["airClick"]
	} else {
		out["airClick"] = map[bool]string{true: "talk", false: "mouse"}[clickerAirTalk(c.Clicker)]
	}
	return out
}

// opClicker: the "clicker" call (status). The one call besides health a clicker-only machine answers. With
// {"airClick": "talk" | "mouse"} it sets the air mouse's click first (Settings → Clicker in Kriya One); the running
// bridge picks it up on its next scan (a few seconds).
func opClicker(c *Config, a map[string]any) (any, error) {
	if v, ok := a["airClick"]; ok {
		s, _ := v.(string)
		if s != "talk" && s != "mouse" {
			return nil, errors.New(`airClick is "talk" or "mouse"`)
		}
		if c.Clicker == nil {
			c.Clicker = &ClickerConfig{}
		}
		c.Clicker.AirClick = s
		if err := saveConfig(c); err != nil {
			return nil, err
		}
	}
	if i := clickerCapsInfo(c); i != nil {
		return i, nil
	}
	return map[string]any{"enabled": false}, nil
}

var errClickerOnly = errors.New("this machine is joined for the clicker only (kriya-clicker): it runs no jobs, desktop or phone calls")

// clickerOnlyAllows: the calls a clicker-only machine answers.
func clickerOnlyAllows(op string) bool { return op == "health" || op == "clicker" || op == "ping" }

var errClickerBusy = errors.New("the device is busy")

// clickerPermissionHint: what to run once so this user may read the presenter.
func clickerPermissionHint(d clickerDev) string {
	return clickerPermissionHintOS(d)
}

func linuxUdevHint(vid, pid uint16) string {
	v, p := "xxxx", "yyyy"
	if vid != 0 || pid != 0 {
		v, p = fmt.Sprintf("%04x", vid), fmt.Sprintf("%04x", pid)
	}
	return fmt.Sprintf(`this user can't read the presenter (/dev/input/event* is root:input 0660). Once, either:
  sudo tee /etc/udev/rules.d/70-kriya-clicker.rules >/dev/null <<'EOF'
SUBSYSTEM=="input", ATTRS{idVendor}=="%s", ATTRS{idProduct}=="%s", MODE="0660", GROUP="input", TAG+="uaccess"
EOF
  sudo udevadm control --reload && sudo udevadm trigger
(then unplug and replug the dongle), or: sudo usermod -aG input $USER (and log out and in; that gives every keyboard)`, v, p)
}

// ---------------------------------------------------------------- learn (pure part, for the tests)

// clickerLearnFrom: open every readable node (no grab) and return the first device a key or button is pressed on
// (the left button is ignored: clicking the terminal is not the presenter). settle: presses in the first moments are
// ignored (the Enter that started the command is let go then).
func clickerLearnFrom(ctx context.Context, src clickerSource, settle time.Duration) (clickerDev, rawKey, error) {
	type hit struct {
		d clickerDev
		k rawKey
	}
	hits := make(chan hit, 1)
	var readers []clickerReader
	var mu sync.Mutex
	defer func() {
		mu.Lock()
		for _, r := range readers {
			_ = r.Close()
		}
		mu.Unlock()
	}()
	opened := map[string]bool{}
	start := time.Now()
	denied := 0
	openAll := func() {
		for _, d := range src.List() {
			if opened[d.Path] || !(d.Keys || d.Buttons) {
				continue
			}
			opened[d.Path] = true
			r, err := src.Open(d, false)
			if err != nil {
				if errors.Is(err, os.ErrPermission) {
					denied++
				}
				continue
			}
			mu.Lock()
			readers = append(readers, r)
			mu.Unlock()
			go func(d clickerDev, r clickerReader) {
				for {
					k, err := r.Next()
					if err != nil {
						return
					}
					if k.Value != 1 || k.Code == ckBtnLeft || time.Since(start) < settle {
						continue
					}
					if _, mod := clickerModifiers[k.Code]; mod {
						continue
					}
					select {
					case hits <- hit{d, k}:
					default:
					}
					return
				}
			}(d, r)
		}
	}
	openAll()
	if len(readers) == 0 && denied > 0 {
		return clickerDev{}, rawKey{}, fmt.Errorf("%w: no input device can be read by this user", os.ErrPermission)
	}
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		select {
		case h := <-hits:
			return h.d, h.k, nil
		case <-ctx.Done():
			return clickerDev{}, rawKey{}, ctx.Err()
		case <-t.C:
			openAll() // a dongle plugged in meanwhile
		}
	}
}

// learnedDevice: a device to save from a node (its name without "Keyboard" & co. when it has no ids).
func learnedDevice(d clickerDev) ClickerDevice {
	return ClickerDevice{VID: d.VID, PID: d.PID, Name: clickerBaseName(d.Name)}
}

// addClickerDevice: the clicker config with this device in it (once) and on.
func addClickerDevice(cc *ClickerConfig, d ClickerDevice) *ClickerConfig {
	if cc == nil {
		cc = &ClickerConfig{}
	}
	cc.Enabled = true
	for i, x := range cc.Devices {
		if (x.VID != 0 || x.PID != 0) && x.VID == d.VID && x.PID == d.PID || (x.VID == 0 && x.PID == 0 && d.VID == 0 && d.PID == 0 && x.Name == d.Name) {
			cc.Devices[i] = d
			return cc
		}
	}
	cc.Devices = append(cc.Devices, d)
	return cc
}

// ---------------------------------------------------------------- the CLI

func parseHex16(s string) (uint16, error) {
	s = strings.TrimPrefix(strings.ToLower(strings.TrimSpace(s)), "0x")
	v, err := strconv.ParseUint(s, 16, 16)
	return uint16(v), err
}

func cmdClicker(args []string) {
	if len(args) == 0 {
		fmt.Println("usage: kriya-host clicker learn [--vid 0xXXXX --pid 0xXXXX] | list | status | test [--all] | on | off | air-click talk|mouse")
		os.Exit(2)
	}
	switch args[0] {
	case "list":
		devs := clickerSrc.List()
		if len(devs) == 0 {
			fmt.Println("no input devices found" + clickerListNote())
			return
		}
		var cfg *ClickerConfig
		if c, err := loadConfig(); err == nil {
			cfg = c.Clicker
		}
		for _, d := range devs {
			fmt.Println(clickerDevLine(d, cfg))
		}
		if n := clickerListNote(); n != "" {
			fmt.Println(n)
		}
	case "status":
		c, err := loadConfig()
		if err != nil {
			fail("%v", err)
		}
		cc := c.Clicker
		if cc == nil {
			cc = &ClickerConfig{}
		}
		fmt.Printf("clicker: %s%s · seize: %v (%s)\n", map[bool]string{true: "on", false: "off"}[cc.Enabled], map[bool]string{true: " · this machine is for the clicker only", false: ""}[cc.Only], clickerCanSeize, clickerSeizeNote)
		fmt.Printf("air mouse click: %s\n", map[bool]string{true: "Talk (kriya-host clicker air-click mouse: an ordinary click)", false: "an ordinary click (kriya-host clicker air-click talk: Talk)"}[clickerAirTalk(cc)])
		if len(cc.Devices) == 0 {
			fmt.Println("no presenter learned yet: kriya-host clicker learn")
		}
		for _, w := range cc.Devices {
			fmt.Printf("presenter %s\n", w)
		}
		found := 0
		for _, d := range clickerSrc.List() {
			if clickerMatch(cc, d) {
				found++
				fmt.Println("  " + clickerDevLine(d, cc))
			}
		}
		if len(cc.Devices) > 0 && found == 0 {
			fmt.Println("  not connected now (unplugged, or asleep)")
		}
		fmt.Printf("service: %v\n", serviceStatus())
	case "on", "off":
		c, err := loadConfig()
		if err != nil {
			fail("%v", err)
		}
		if c.Clicker == nil {
			c.Clicker = &ClickerConfig{}
		}
		if args[0] == "off" && c.Clicker.Only {
			fail("this machine is joined for the clicker only; kriya-host uninstall removes it")
		}
		c.Clicker.Enabled = args[0] == "on"
		if err := saveConfig(c); err != nil {
			fail("%v", err)
		}
		fmt.Printf("clicker %s (a running kriya-host picks it up within a few seconds, no restart needed)\n", args[0])
	case "air-click":
		if len(args) != 2 || (args[1] != "talk" && args[1] != "mouse") {
			fail("usage: kriya-host clicker air-click talk|mouse  (the air mouse's click: Talk, the default, or an ordinary click)")
		}
		c, err := loadConfig()
		if err != nil {
			fail("%v", err)
		}
		if c.Clicker == nil {
			c.Clicker = &ClickerConfig{}
		}
		c.Clicker.AirClick = args[1]
		if err := saveConfig(c); err != nil {
			fail("%v", err)
		}
		fmt.Printf("air mouse click: %s (a running kriya-host picks it up within a few seconds)\n", map[string]string{"talk": "Talk", "mouse": "an ordinary mouse click"}[args[1]])
	case "learn":
		cmdClickerLearn(args[1:])
	case "test":
		cmdClickerTest(args[1:])
	default:
		fail("unknown clicker command %q", args[0])
	}
}

func clickerDevLine(d clickerDev, cfg *ClickerConfig) string {
	s := fmt.Sprintf("%04x:%04x  %-36q %-12s %s", d.VID, d.PID, d.Name, d.kind(), d.Path)
	if !d.Readable {
		s += "  (can't read: " + firstNonEmpty(d.Err, "permission") + ")"
	}
	if clickerMatch(cfg, d) {
		read, grab, pass := clickerPlanFor(cfg, d)
		switch {
		case pass:
			s += "  [presenter: grabbed; its click is Talk, its movement goes back to the desktop]"
		case grab:
			s += "  [presenter: grabbed]"
		case read:
			s += "  [presenter: read, not grabbed]"
		default:
			s += "  [presenter: left to the OS (the air mouse)]"
		}
	}
	return s
}

func cmdClickerLearn(args []string) {
	fs := flag.NewFlagSet("clicker learn", flag.ExitOnError)
	vid := fs.String("vid", "", "the presenter's USB vendor id (hex), instead of pressing a button")
	pid := fs.String("pid", "", "its product id (hex)")
	name := fs.String("name", "", "its name (optional)")
	wait := fs.Duration("timeout", 60*time.Second, "how long to wait for a press")
	_ = fs.Parse(args)
	c, cerr := loadConfig()
	var d ClickerDevice
	if *vid != "" || *pid != "" {
		v, err1 := parseHex16(*vid)
		p, err2 := parseHex16(*pid)
		if err1 != nil || err2 != nil {
			fail("--vid and --pid are hex, like 0x3243")
		}
		d = ClickerDevice{VID: v, PID: p, Name: *name}
	} else {
		clickerBeforeLearn()
		fmt.Println("Press any button on your clicker (not the mouse's left button)…")
		ctx, cancel := context.WithTimeout(context.Background(), *wait)
		defer cancel()
		dev, k, err := clickerLearnFrom(ctx, clickerSrc, 600*time.Millisecond)
		if err != nil {
			if errors.Is(err, os.ErrPermission) {
				fail("%v\n%s", err, clickerPermissionHint(clickerDev{}))
			}
			fail("no press seen (%v)%s", err, clickerListNote())
		}
		d = learnedDevice(dev)
		if *name != "" {
			d.Name = *name
		}
		fmt.Printf("Got %s from %q (%04x:%04x, %s).\n", clickerCodeName(k.Code), dev.Name, dev.VID, dev.PID, dev.Path)
	}
	if cerr != nil {
		fmt.Printf("Presenter %s. This machine isn't joined yet: join it (with --clicker), then run kriya-host clicker learn --vid 0x%04x --pid 0x%04x\n", d, d.VID, d.PID)
		return
	}
	c.Clicker = addClickerDevice(c.Clicker, d)
	if err := saveConfig(c); err != nil {
		fail("%v", err)
	}
	fmt.Printf("Saved presenter %s; the clicker is on. A running kriya-host picks it up within a few seconds.\n", d)
	if hint := clickerAfterLearnNote(d); hint != "" {
		fmt.Println(hint)
	}
}

func cmdClickerTest(args []string) {
	all := len(args) > 0 && args[0] == "--all"
	var cfg *ClickerConfig
	if c, err := loadConfig(); err == nil {
		cfg = c.Clicker
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	emit := func(v any) {
		b, _ := json.Marshal(v)
		fmt.Println(string(b))
	}
	if all {
		fmt.Println("Every input device, not grabbed (Ctrl-C stops):")
		src := clickerSrc
		for _, d := range src.List() {
			if !(d.Keys || d.Buttons) {
				continue
			}
			r, err := src.Open(d, false)
			if err != nil {
				fmt.Printf("%s %q: %v\n", d.Path, d.Name, err)
				continue
			}
			go func(d clickerDev, r clickerReader) {
				tr := newClickerTranslator()
				for {
					k, err := r.Next()
					if err != nil {
						return
					}
					for _, ev := range tr.feed(k) {
						emit(map[string]any{"device": d.Name, "path": d.Path, "vid": fmt.Sprintf("%04x", d.VID), "pid": fmt.Sprintf("%04x", d.PID), "ev": ev})
					}
				}
			}(d, r)
		}
		<-ctx.Done()
		return
	}
	if cfg == nil || len(cfg.Devices) == 0 {
		fail("no presenter learned yet: kriya-host clicker learn (or clicker test --all)")
	}
	on := *cfg
	on.Enabled = true
	fmt.Println("The presenter's events, as Kriya would get them (Ctrl-C stops):")
	m := newClickerManager(clickerSrc, func() *ClickerConfig { return &on }, emit, func(f string, a ...any) { fmt.Fprintf(os.Stderr, "clicker: "+f+"\n", a...) })
	m.run(ctx, 3*time.Second)
}
