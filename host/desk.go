package main

// The desktop call (docs/DESKTOP-CONTROL.md, Kriya item 79): the agent drives this machine's own desktop (a GNOME
// Wayland PC: the user's desk), through the built-in `desktop` tool → the agent's upa server → the launchpad
// (/agent-api/desktops, launchpad/server/desktoplink.ts) → this call. Off until the machine's user turns it on here
// (`kriya-host desktop enable`): Kriya can't turn it on.
//
//	read        the active window's accessibility tree (AT-SPI), for the tool's numbered elements
//	click       an element by its AT-SPI id (its own action: press/click/activate), or x, y on the screen
//	type        text into an element or the focused field (never a password field)
//	key         a key or chord ("ctrl+s", "Enter"); the lock screen / session / VT chords are refused
//	scroll      dx, dy steps (at x, y)
//	open        an app by name (its .desktop file, gtk-launch)
//	windows / focus   the open windows; bring one to the front (the overview's search)
//	screenshot  the screen (the Screenshot portal), a half-size JPEG unless full
//	status      on/off, input, session, lock, driving
//
// Input goes through the RemoteDesktop portal (a one-time grant, kept by a restore token in
// ~/.kriya-host/desktop/config.json) or ydotool (uinput) as the fallback. Never on the lock screen, never into a
// password field. A click on Send/Pay/Delete/Install-like elements and typed install/delete commands need the
// tool's approval (outward_check), passed as `approved`. While it drives, the agent's steps keep a ring on Kriya
// Desktop's dot ($XDG_RUNTIME_DIR/kriya-desktop-drive/state.json); any physical key press or mouse move (Mutter's
// idle time resets), a tap on the dot, a clicker press or the user starting to talk (stop.json) hands control back
// at once: the next steps are refused until the user lets it carry on.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

const deskAppID = "ai.kriya.KriyaHost"

// How long after its last step the agent counts as driving (the dot's ring, user input hands back); after it, the
// user's own use of the PC is theirs again. The portal session stays open a little longer, then closes (GNOME shows
// a "being controlled" indicator while it is open).
const (
	deskRingWindow   = 20 * time.Second
	deskPortalLinger = 2 * time.Minute
	deskHoldAfter    = 15 * time.Second
	deskIdleMargin   = 400 * time.Millisecond
)

type deskConfig struct {
	Enabled     bool   `json:"enabled"`
	Input       string `json:"input,omitempty"` // auto | portal | ydotool
	PortalToken string `json:"portalToken,omitempty"`
	Ydotool     string `json:"ydotool,omitempty"`
	UserChrome  bool   `json:"userChrome,omitempty"` // open the user's own Chrome, not Kriya's (no CDP)
	// LocalOff: the machine's user ran `kriya-host desktop disable` here: Kriya can't turn it on again remotely
	// (desktop_setup, desk_remote.go) until they run `kriya-host desktop enable`.
	LocalOff bool `json:"localOff,omitempty"`
}

func deskDir() string     { return filepath.Join(baseDir(), "desktop") }
func deskCfgPath() string { return filepath.Join(deskDir(), "config.json") }

func loadDeskConfig() *deskConfig {
	c := &deskConfig{Input: "auto"}
	if b, err := os.ReadFile(deskCfgPath()); err == nil {
		_ = json.Unmarshal(b, c)
	}
	if c.Input != "portal" && c.Input != "ydotool" {
		c.Input = "auto"
	}
	return c
}

func saveDeskConfig(c *deskConfig) error {
	if err := os.MkdirAll(deskDir(), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	tmp := deskCfgPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, deskCfgPath())
}

// deskDriveDir: where Kriya Desktop's dot reads the ring and writes stop.json (src/dot/drive.ts there).
func deskDriveDir() string {
	if rt := os.Getenv("XDG_RUNTIME_DIR"); rt != "" && filepath.IsAbs(rt) {
		return filepath.Join(rt, "kriya-desktop-drive")
	}
	return filepath.Join(deskDir(), "drive")
}

type deskCtl struct {
	mu      sync.Mutex // one desktop call at a time
	cfg     *deskConfig
	helper  helperConn
	inputs  map[string]deskInput
	now     func() time.Time
	dir     string
	logf    func(string, ...any)
	reload  func()
	session string // x11 | wayland (from the helper's hello)
	deskExt        // item 87: launches, the absolute pointer, Kriya's Chrome, timing (desk_ext.go)

	portalOpen bool
	streams    [][4]int // the portal's monitor streams: x, y, w, h (logical px)
	shotW      int      // the last screenshot's size (physical px), to map its pixels to the stream's
	shotH      int

	dm           sync.Mutex // the drive state (also the monitor's)
	activeUntil  time.Time
	sessionStart time.Time
	ref          time.Time // the agent's last injected input (or the session's start)
	injecting    bool
	handback     string
	heldUntil    time.Time
	stopSeen     int64
	monitoring   bool
	lastOp       time.Time
	quit         chan struct{} // closed by shutdown (tests)
}

func (d *deskCtl) shutdown() {
	d.dm.Lock()
	defer d.dm.Unlock()
	if d.quit == nil {
		d.quit = make(chan struct{})
	}
	select {
	case <-d.quit:
	default:
		close(d.quit)
	}
}

var (
	deskOnce sync.Once
	deskInst *deskCtl
)

func theDesk() *deskCtl {
	deskOnce.Do(func() {
		cfg := loadDeskConfig()
		d := &deskCtl{cfg: cfg, helper: newProcHelper(), now: time.Now, dir: deskDriveDir(), logf: func(f string, a ...any) { fmt.Fprintf(os.Stderr, f+"\n", a...) }}
		d.inputs = map[string]deskInput{"portal": &portalInput{d: d}, "ydotool": newYdotool(cfg.Ydotool)}
		d.initExt()
		d.reload = func() {
			c := loadDeskConfig()
			if c.Ydotool != d.cfg.Ydotool {
				d.inputs["ydotool"] = newYdotool(c.Ydotool)
			}
			d.cfg = c
		}
		deskInst = d
	})
	return deskInst
}

func (d *deskCtl) log(f string, a ...any) { d.logf(f, a...) }

func deskFail(code, msg string) map[string]any {
	return map[string]any{"ok": false, "code": code, "error": msg}
}

// opDesktop: Kriya's `desktop` call {op, args}.
func opDesktop(a map[string]any) (any, error) {
	d := theDesk()
	op := sArg(a, "op")
	args, _ := a["args"].(map[string]any)
	if args == nil {
		args = map[string]any{}
	}
	return d.run(op, args), nil
}

func (d *deskCtl) run(op string, a map[string]any) map[string]any {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.reload != nil {
		d.reload() // `kriya-host desktop enable|disable|grant` change the file while this service runs
	}
	if op == "stop" { // the user takes control back from Kriya (Kriya One's Stop now): always, even when off
		return d.stopNow()
	}
	if op != "status" && !d.cfg.Enabled {
		return deskFail("disabled", "desktop control is off on this machine: its user turns it on there with `kriya-host desktop enable` (Kriya One: Settings → Devices → Machines → Computer control)")
	}
	d.rec.begin()
	res := d.runOp(op, a)
	d.finishStep(op, res)
	return res
}

func (d *deskCtl) runOp(op string, a map[string]any) map[string]any {
	var res map[string]any
	var err error
	switch op {
	case "status":
		res, err = d.status()
	case "read":
		res, err = d.read(a)
	case "click":
		res, err = d.click(a)
	case "type":
		res, err = d.typeText(a)
	case "key":
		res, err = d.key(a)
	case "scroll":
		res, err = d.scrollOp(a)
	case "open":
		res, err = d.open(a)
	case "windows":
		res, err = d.hcall("windows", nil, 15*time.Second)
	case "focus":
		res, err = d.focus(a)
	case "screenshot":
		res, err = d.screenshot(a)
	default:
		var ok bool
		if res, ok, err = d.runExt(op, a); !ok {
			return deskFail("bad_op", fmt.Sprintf("unknown desktop op %q", trunc(op, 30)))
		}
	}
	if err != nil {
		if ce, ok := err.(*codedErr); ok {
			return deskFail(ce.Code, ce.Msg)
		}
		return deskFail("error", trunc(err.Error(), 300))
	}
	res["ok"] = true
	return res
}

func trunc(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// ---------------------------------------------------------------- the drive state: the ring and the hand-back

type driveFile struct {
	Driving  bool   `json:"driving"`
	What     string `json:"what,omitempty"`
	Until    int64  `json:"until"`
	Handback string `json:"handback,omitempty"`
	At       int64  `json:"at"`
}

func (d *deskCtl) writeDrive(f driveFile) {
	f.At = d.now().UnixMilli()
	if err := os.MkdirAll(d.dir, 0o700); err != nil {
		return
	}
	b, _ := json.Marshal(f)
	tmp := filepath.Join(d.dir, fmt.Sprintf("state.json.%d.tmp", os.Getpid()))
	if os.WriteFile(tmp, b, 0o600) == nil {
		_ = os.Rename(tmp, filepath.Join(d.dir, "state.json"))
	}
}

// stopRequest: stop.json from Kriya Desktop (a tap on the dot, a clicker press, the user starting to talk) newer
// than the drive session's start and not yet handled.
func (d *deskCtl) stopRequest() string {
	b, err := os.ReadFile(filepath.Join(d.dir, "stop.json"))
	if err != nil {
		return ""
	}
	var s struct {
		At     int64  `json:"at"`
		Reason string `json:"reason"`
	}
	if json.Unmarshal(b, &s) != nil || s.At <= d.stopSeen || s.At < d.sessionStart.UnixMilli()-1000 {
		return ""
	}
	d.stopSeen = s.At
	r := strings.TrimSpace(s.Reason)
	if r == "" {
		r = "stop"
	}
	return trunc(r, 60)
}

// userActed: did a person use the mouse or keyboard after the agent's last input? Mutter's idle time resets on any
// input (the agent's own too): shorter than the time since our last input means someone else did something.
func userActed(idleMs int64, sinceRef time.Duration) bool {
	return idleMs >= 0 && time.Duration(idleMs)*time.Millisecond+deskIdleMargin < sinceRef
}

func (d *deskCtl) idleMs() int64 {
	r, err := d.hcall("idle", nil, 3*time.Second)
	if err != nil || r["idleMs"] == nil {
		return -1
	}
	return int64(dnum(r["idleMs"]))
}

// checkHandback: the hand-back conditions (dm held). Returns the reason, or "".
func (d *deskCtl) checkHandback(now time.Time) string {
	if r := d.stopRequest(); r != "" {
		return r
	}
	if d.injecting {
		return ""
	}
	if userActed(d.idleMs(), now.Sub(d.ref)) {
		return "you used the mouse or keyboard"
	}
	return ""
}

// adoptSession: a drive session (or a hand-back) another process of Kriya Host left in state.json (a restart, or
// `kriya-host desktop call` from a terminal) carries on: its ring, its reference time, its hold.
func (d *deskCtl) adoptSession(now time.Time) {
	b, err := os.ReadFile(filepath.Join(d.dir, "state.json"))
	if err != nil {
		return
	}
	var f driveFile
	if json.Unmarshal(b, &f) != nil || f.At <= 0 {
		return
	}
	at := time.UnixMilli(f.At)
	until := time.UnixMilli(f.Until)
	if f.Driving && until.After(now) && until.Sub(now) <= deskRingWindow {
		d.activeUntil, d.sessionStart, d.ref = until, at, at
	} else if f.Handback != "" && now.Sub(at) < deskHoldAfter {
		d.handback, d.heldUntil = f.Handback, at.Add(deskHoldAfter)
	}
}

func (d *deskCtl) handBack(reason string, now time.Time) {
	d.handback = reason
	d.heldUntil = now.Add(deskHoldAfter)
	d.activeUntil = time.Time{}
	d.log("desktop: control handed back to the user (%s)", reason)
	d.writeDrive(driveFile{Driving: false, Handback: reason})
}

func (d *deskCtl) userControl() *codedErr {
	return &codedErr{"user_control", fmt.Sprintf("not done: the user took control of the desktop (%s). Don't carry on by yourself: ask the user whether to continue (then read the screen again)", d.handback)}
}

// preflight before a step that acts on the desktop: the lock screen, the hand-back, the ring.
func (d *deskCtl) preflight(what string) error {
	d.dm.Lock()
	defer d.dm.Unlock()
	now := d.now()
	if d.activeUntil.IsZero() && d.heldUntil.IsZero() {
		d.adoptSession(now)
	}
	if now.Before(d.heldUntil) {
		return d.userControl()
	}
	if now.After(d.activeUntil) { // a new drive session
		d.sessionStart, d.ref, d.handback = now, now, ""
	} else if r := d.checkHandback(now); r != "" {
		d.handBack(r, now)
		return d.userControl()
	}
	if locked, _ := d.locked(); locked {
		return &codedErr{"locked", "the screen is locked: only the user unlocks it (never typed for them)"}
	}
	d.activeUntil = now.Add(deskRingWindow)
	d.lastOp = now
	d.writeDrive(driveFile{Driving: true, What: trunc(what, 70), Until: d.activeUntil.UnixMilli()})
	d.ensureMonitor()
	return nil
}

// inject wraps the agent's own input: the idle time it resets is not the user's.
func (d *deskCtl) inject(fn func() error) error {
	d.dm.Lock()
	d.injecting = true
	d.dm.Unlock()
	err := fn()
	d.dm.Lock()
	d.injecting = false
	d.ref = d.now()
	d.dm.Unlock()
	return err
}

// ensureMonitor: while the agent drives, the user's input and stop.json are watched (every 300 ms) so control goes
// back at once, not only at the next step; the ring ends with the window; the portal session closes after a while.
func (d *deskCtl) ensureMonitor() {
	if d.monitoring {
		return
	}
	d.monitoring = true
	if d.quit == nil {
		d.quit = make(chan struct{})
	}
	quit := d.quit
	go func() {
		for {
			select {
			case <-quit:
				return
			case <-time.After(300 * time.Millisecond):
			}
			d.dm.Lock()
			now := d.now()
			if d.activeUntil.IsZero() || now.After(d.activeUntil) {
				if !d.activeUntil.IsZero() {
					d.writeDrive(driveFile{Driving: false})
					d.activeUntil = time.Time{}
				}
				if now.Sub(d.lastOp) < deskPortalLinger {
					d.dm.Unlock()
					continue
				}
				d.monitoring = false
				d.dm.Unlock()
				d.closePortal()
				return
			}
			if r := d.checkHandback(now); r != "" {
				d.handBack(r, now)
			}
			d.dm.Unlock()
		}
	}()
}

func (d *deskCtl) closePortal() {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.portalOpen {
		_, _ = d.helper.call("portal_stop", nil, 10*time.Second)
		d.portalOpen = false
	}
	d.closeAbs()
}

func (d *deskCtl) locked() (bool, error) {
	r, err := d.hcall("locked", nil, 5*time.Second)
	if err != nil {
		return false, err
	}
	l, _ := r["locked"].(bool)
	return l, nil
}

// ---------------------------------------------------------------- the guard: send, pay, delete, install

var (
	reSend    = regexp.MustCompile(`(?i)\b(send|post|publish|reply|submit|share|tweet|comment|forward)\b`)
	rePay     = regexp.MustCompile(`(?i)\b(pay|buy|checkout|check out|place order|purchase|transfer|donate|subscribe|confirm payment)\b`)
	reDelete  = regexp.MustCompile(`(?i)\b(delete|remove|erase|empty trash|discard|uninstall|format|wipe)\b`)
	reInstall = regexp.MustCompile(`(?i)\b(install|upgrade|update all|get the app)\b`)
	// typed commands (a terminal)
	reCmdInstall = regexp.MustCompile(`(?i)\b(sudo|apt(-get)?\s+(install|upgrade|dist-upgrade)|snap\s+install|flatpak\s+install|pip3?\s+install|npm\s+(i|install)\s+-g|curl[^|]*\|\s*(ba)?sh|wget[^|]*\|\s*(ba)?sh|dpkg\s+-i)\b`)
	reCmdDelete  = regexp.MustCompile(`(?i)(\brm\s+-[a-z]*[rf]|\bapt(-get)?\s+(remove|purge|autoremove)\b|\bsnap\s+remove\b|\bflatpak\s+uninstall\b|\bmkfs\b|\bdd\s+if=|\bshred\b)`)
)

// outwardKind: what a click on an element with this label does that needs the user's approval ("" = nothing).
func outwardKind(label string) string {
	switch {
	case rePay.MatchString(label):
		return "pay"
	case reInstall.MatchString(label):
		return "install"
	case reDelete.MatchString(label):
		return "delete"
	case reSend.MatchString(label):
		return "send"
	}
	return ""
}

func commandKind(text string) string {
	switch {
	case reCmdDelete.MatchString(text):
		return "delete"
	case reCmdInstall.MatchString(text):
		return "install"
	}
	return ""
}

// approvedFor: the tool passes `approved: ["desktop.send", …]` after an outward_check of an APPROVED approval.
func approvedFor(a map[string]any, kind string) bool {
	switch v := a["approved"].(type) {
	case string:
		return v == "desktop."+kind
	case []any:
		for _, x := range v {
			if s, _ := x.(string); s == "desktop."+kind {
				return true
			}
		}
	}
	return false
}

func needsApproval(kind, what string) *codedErr {
	return &codedErr{"needs_approval", fmt.Sprintf("%s|%s", kind, trunc(what, 80))}
}

// ---------------------------------------------------------------- the ops

func (d *deskCtl) hello() map[string]any {
	r, err := d.hcall("hello", nil, 15*time.Second)
	if err != nil {
		return map[string]any{"error": trunc(err.Error(), 200)}
	}
	if s, _ := r["session"].(string); s != "" {
		d.session = s
	}
	return r
}

func (d *deskCtl) status() (map[string]any, error) {
	out := map[string]any{"enabled": d.cfg.Enabled, "input": d.cfg.Input, "granted": d.cfg.PortalToken != ""}
	if !d.cfg.Enabled {
		return out, nil
	}
	out["helper"] = d.hello()
	if v, err := toolkitA11y(""); err == nil {
		out["a11y"] = v == "true"
	}
	d.dm.Lock()
	out["driving"] = d.now().Before(d.activeUntil)
	if d.now().Before(d.heldUntil) {
		out["handback"] = d.handback
	}
	d.dm.Unlock()
	return out, nil
}

func (d *deskCtl) read(a map[string]any) (map[string]any, error) {
	if d.session == "" {
		d.hello()
	}
	if locked, err := d.locked(); err == nil && locked {
		return nil, &codedErr{"locked", "the screen is locked: only the user unlocks it"}
	}
	max := dnum(a["max"])
	if max <= 0 || max > 800 {
		max = 600
	}
	r, err := d.hcall("tree", map[string]any{"max": max}, 20*time.Second)
	if err != nil {
		return nil, err
	}
	// On Wayland an app knows only its own window: AT-SPI's "screen" coordinates are relative to the window.
	if d.session == "x11" {
		r["coords"] = "screen"
	} else {
		r["coords"] = "window"
	}
	d.annotateRead(r)
	return r, nil
}

func (d *deskCtl) input() (deskInput, error) {
	switch d.cfg.Input {
	case "portal":
		return d.inputs["portal"], nil
	case "ydotool":
		return d.withAbs(d.inputs["ydotool"]), nil
	}
	if p := d.inputs["portal"].(*portalInput); p != nil {
		if err := p.session(); err == nil {
			return p, nil
		} else if ce, ok := err.(*codedErr); ok && ce.Code == "portal_denied" {
			return nil, &codedErr{"portal_denied", "the user did not allow remote control (GNOME's dialog): ask them, then try again"}
		} else {
			d.log("desktop: the RemoteDesktop portal is not available (%v): trying ydotool", err)
		}
	}
	return d.withAbs(d.inputs["ydotool"]), nil
}

// toStream: a screenshot pixel → the portal stream's logical pixel (HiDPI: the screenshot is physical).
func (d *deskCtl) toStream(x, y int) (int, int) {
	d.screenSize()
	if len(d.streams) == 0 || d.shotW == 0 || d.streams[0][2] == 0 {
		return x, y
	}
	s := d.streams[0]
	return s[0] + x*s[2]/d.shotW, s[1] + y*s[3]/d.shotH
}

func xyArgs(a map[string]any) (int, int, bool) {
	x, okx := a["x"].(float64)
	y, oky := a["y"].(float64)
	if !okx || !oky || x < 0 || y < 0 || x > 20000 || y > 20000 {
		return 0, 0, false
	}
	return int(x), int(y), true
}

func (d *deskCtl) click(a map[string]any) (map[string]any, error) {
	id := sArg(a, "id")
	if id != "" {
		node, err := d.hcall("node", map[string]any{"id": id, "expect_role": a["expect_role"], "expect_name": a["expect_name"]}, 10*time.Second)
		if err != nil {
			return nil, err
		}
		label := fmt.Sprintf("%v", node["name"])
		if k := outwardKind(label); k != "" && !approvedFor(a, k) {
			return nil, needsApproval(k, label)
		}
		if err := d.preflight(fmt.Sprintf("clicking “%s”", trunc(label, 40))); err != nil {
			return nil, err
		}
		r, err := d.hcall("act", map[string]any{"id": id, "action": sArg(a, "action"), "expect_role": a["expect_role"], "expect_name": a["expect_name"]}, 15*time.Second)
		if err != nil {
			return nil, err
		}
		r["via"] = "atspi"
		if k, _ := r["press"].(string); k != "" { // no action of its own: focused, then its key (Enter / space)
			chord, _ := parseKeys(k)
			in, err := d.input()
			if err != nil {
				return nil, err
			}
			if err := d.inject(func() error { return in.keys(chord) }); err != nil {
				return nil, err
			}
			r["via"] = "atspi+" + in.name()
		}
		return r, nil
	}
	x, y, ok := xyArgs(a)
	if !ok {
		return nil, &codedErr{"bad_args", "give id (from read) or x, y (screen pixels, as the screenshot shows them)"}
	}
	// What is at x, y only the tool knows (the screenshot): it checks the approval before it sends x, y.
	if k := sArg(a, "label"); k != "" {
		if kind := outwardKind(k); kind != "" && !approvedFor(a, kind) {
			return nil, needsApproval(kind, k)
		}
	}
	button := sArg(a, "button")
	if button == "" {
		button = "left"
	}
	if _, ok := portalButtons[button]; !ok {
		return nil, &codedErr{"bad_args", "button: left, right or middle"}
	}
	clicks := dnum(a["clicks"])
	if clicks < 1 || clicks > 3 {
		clicks = 1
	}
	if err := d.preflight(fmt.Sprintf("clicking at %d, %d", x, y)); err != nil {
		return nil, err
	}
	in, err := d.input()
	if err != nil {
		return nil, err
	}
	sure := ""
	if err := d.inject(func() error {
		var err error
		if sure, err = d.pointerTo(in, x, y); err != nil {
			return err
		}
		return in.click(button, clicks)
	}); err != nil {
		return nil, err
	}
	return map[string]any{"via": in.name(), "x": x, "y": y, "button": button, "clicks": clicks, "pointer": sure}, nil
}

func (d *deskCtl) typeText(a map[string]any) (map[string]any, error) {
	text := sArg(a, "text")
	if text == "" || len(text) > 4000 {
		return nil, &codedErr{"bad_args", "text: 1 to 4000 characters"}
	}
	if k := commandKind(text); k != "" && !approvedFor(a, k) {
		return nil, needsApproval(k, text)
	}
	id := sArg(a, "id")
	mode := ""
	if id != "" {
		node, err := d.hcall("node", map[string]any{"id": id, "expect_role": a["expect_role"], "expect_name": a["expect_name"]}, 10*time.Second)
		if err != nil {
			return nil, err
		}
		if node["role"] == "password text" {
			return nil, &codedErr{"password", "a password field: the user types passwords themselves (never typed for them)"}
		}
		if err := d.preflight("typing"); err != nil {
			return nil, err
		}
		// Replace the text only of a single-line field, unless replace says otherwise: a multi-line text area or a
		// document gets the text at its caret (AT-SPI set_text_contents would replace the whole buffer).
		replace := singleLine(node)
		if b, ok := a["replace"].(bool); ok {
			replace = b
		}
		if replace {
			if r, err := d.hcall("settext", map[string]any{"id": id, "text": text}, 10*time.Second); err == nil && r["done"] == true {
				return map[string]any{"via": "atspi", "chars": len([]rune(text)), "mode": "replace"}, nil
			}
		}
		if _, err := d.hcall("focusnode", map[string]any{"id": id}, 10*time.Second); err != nil {
			return nil, err
		}
		mode = "caret"
	} else {
		f, err := d.hcall("focused", nil, 10*time.Second)
		if err == nil && f["role"] == "password text" {
			return nil, &codedErr{"password", "the focused field is a password field: the user types passwords themselves"}
		}
		if err := d.preflight("typing"); err != nil {
			return nil, err
		}
	}
	in, err := d.input()
	if err != nil {
		return nil, err
	}
	if err := d.inject(func() error { return in.text(text) }); err != nil {
		return nil, err
	}
	out := map[string]any{"via": in.name(), "chars": len([]rune(text))}
	if mode != "" {
		out["mode"] = mode
	}
	return out, nil
}

// singleLine: an element whose text desktop_type may replace by default. AT-SPI says "single line" / "multi line"
// in its states; without them only an entry-like role counts. A text area, a document, a terminal never.
func singleLine(node map[string]any) bool {
	states := map[string]bool{}
	if ss, ok := node["states"].([]any); ok {
		for _, s := range ss {
			states[fmt.Sprint(s)] = true
		}
	}
	switch {
	case states["multi line"]:
		return false
	case states["single line"]:
		return true
	}
	switch fmt.Sprint(node["role"]) {
	case "entry", "spin button", "combo box":
		return true
	}
	return false
}

func (d *deskCtl) key(a map[string]any) (map[string]any, error) {
	chord, err := parseKeys(sArg(a, "keys"))
	if err != nil {
		return nil, &codedErr{"bad_args", err.Error()}
	}
	if err := d.preflight("pressing " + sArg(a, "keys")); err != nil {
		return nil, err
	}
	in, err := d.input()
	if err != nil {
		return nil, err
	}
	if err := d.inject(func() error { return in.keys(chord) }); err != nil {
		return nil, err
	}
	names := make([]string, len(chord))
	for i, k := range chord {
		names[i] = k.Name
	}
	return map[string]any{"via": in.name(), "keys": strings.Join(names, "+")}, nil
}

func (d *deskCtl) scrollOp(a map[string]any) (map[string]any, error) {
	dx, dy := dnum(a["dx"]), dnum(a["dy"])
	if dx == 0 && dy == 0 {
		dy = 3
	}
	if dx < -30 || dx > 30 || dy < -30 || dy > 30 {
		return nil, &codedErr{"bad_args", "dx, dy: -30 to 30 steps (positive dy scrolls down)"}
	}
	if err := d.preflight("scrolling"); err != nil {
		return nil, err
	}
	in, err := d.input()
	if err != nil {
		return nil, err
	}
	x, y, at := xyArgs(a)
	if err := d.inject(func() error {
		if at {
			if err := in.pointer(x, y); err != nil {
				return err
			}
		}
		return in.scroll(dx, dy)
	}); err != nil {
		return nil, err
	}
	return map[string]any{"via": in.name(), "dx": dx, "dy": dy}, nil
}

// focus: bring a window to the front. GNOME on Wayland lets no app raise another's window; the overview's search
// does it for the user's own apps: Super, the name, Enter.
func (d *deskCtl) focus(a map[string]any) (map[string]any, error) {
	name := strings.TrimSpace(sArg(a, "name"))
	if name == "" || len(name) > 60 || strings.ContainsAny(name, "\n\r\t") {
		return nil, &codedErr{"bad_args", "name: the app or window to bring to the front"}
	}
	if err := d.preflight("switching to " + name); err != nil {
		return nil, err
	}
	in, err := d.input()
	if err != nil {
		return nil, err
	}
	super, _ := parseKeys("super")
	enter, _ := parseKeys("Enter")
	if err := d.inject(func() error {
		if err := in.keys(super); err != nil {
			return err
		}
		time.Sleep(500 * time.Millisecond)
		if err := in.text(name); err != nil {
			return err
		}
		time.Sleep(700 * time.Millisecond)
		return in.keys(enter)
	}); err != nil {
		return nil, err
	}
	return map[string]any{"via": in.name(), "focused": name}, nil
}

func (d *deskCtl) screenshot(a map[string]any) (map[string]any, error) {
	if locked, err := d.locked(); err == nil && locked {
		return nil, &codedErr{"locked", "the screen is locked"}
	}
	r, err := d.hcall("screenshot", nil, 60*time.Second)
	if err != nil {
		return nil, err
	}
	raw, err := base64.StdEncoding.DecodeString(fmt.Sprintf("%v", r["png"]))
	if err != nil || len(raw) == 0 {
		return nil, fmt.Errorf("the screenshot portal gave no image")
	}
	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("screenshot: %v", err)
	}
	b := img.Bounds()
	d.shotW, d.shotH = b.Dx(), b.Dy()
	d.keepScreenSize(d.shotW, d.shotH)
	if a["full"] == true {
		if len(raw) <= 5<<20 { // the link to Kriya carries messages up to 8 MiB (base64 adds a third)
			return map[string]any{"mime": "image/png", "base64": base64.StdEncoding.EncodeToString(raw), "width": d.shotW, "height": d.shotH, "scale": 1}, nil
		}
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
			return nil, err
		}
		return map[string]any{"mime": "image/jpeg", "base64": base64.StdEncoding.EncodeToString(buf.Bytes()), "width": d.shotW, "height": d.shotH, "scale": 1}, nil
	}
	half := shrink(img, 2)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, half, &jpeg.Options{Quality: 72}); err != nil {
		return nil, err
	}
	return map[string]any{"mime": "image/jpeg", "base64": base64.StdEncoding.EncodeToString(buf.Bytes()), "width": half.Bounds().Dx(), "height": half.Bounds().Dy(), "scale": 2, "screen": []int{d.shotW, d.shotH}}, nil
}

// shrink: a box filter, f×f pixels → one.
func shrink(src image.Image, f int) *image.RGBA {
	b := src.Bounds()
	w, h := b.Dx()/f, b.Dy()/f
	if w < 1 || h < 1 {
		w, h, f = b.Dx(), b.Dy(), 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	n := uint32(f * f)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var r, g, bl, al uint32
			for j := 0; j < f; j++ {
				for i := 0; i < f; i++ {
					cr, cg, cb, ca := src.At(b.Min.X+x*f+i, b.Min.Y+y*f+j).RGBA()
					r, g, bl, al = r+cr, g+cg, bl+cb, al+ca
				}
			}
			o := dst.PixOffset(x, y)
			dst.Pix[o], dst.Pix[o+1], dst.Pix[o+2], dst.Pix[o+3] = uint8(r/n>>8), uint8(g/n>>8), uint8(bl/n>>8), uint8(al/n>>8)
		}
	}
	return dst
}

// ---------------------------------------------------------------- caps and the command line

// deskSupported: the OSes with a desktop driver (desk_helper.py: AT-SPI and the GNOME portals). macOS and Windows:
// not yet (GAP.md of item B4 has the plan); their caps say so, so Kriya One can tell the user why.
func deskSupported() bool { return runtime.GOOS == "linux" }

// deskCapsInfo: rides in the caps (30 s, and at once after desktop_setup): whether the agent may drive this desktop.
func deskCapsInfo() map[string]any {
	if !deskSupported() {
		return map[string]any{"enabled": false, "supported": false}
	}
	c := loadDeskConfig()
	if !c.Enabled {
		out := map[string]any{"enabled": false, "supported": true}
		if c.LocalOff {
			out["localOff"] = true
		}
		return out
	}
	return map[string]any{"enabled": true, "supported": true, "input": c.Input, "granted": c.PortalToken != "", "session": os.Getenv("XDG_SESSION_TYPE")}
}

func cmdDesktop(args []string) {
	if len(args) == 0 {
		fmt.Println("usage: kriya-host desktop enable [--input auto|portal|ydotool] [--ydotool PATH] [--no-a11y] | disable | status | grant | a11y on|off|status | call <op> [json]")
		os.Exit(2)
	}
	c := loadDeskConfig()
	switch args[0] {
	case "enable":
		if !deskSupported() {
			fail("desktop control is Linux only for now (GNOME); %s is planned", runtime.GOOS)
		}
		c.Enabled, c.LocalOff = true, false
		for i := 1; i+1 < len(args); i++ {
			switch args[i] {
			case "--input":
				c.Input = args[i+1]
			case "--ydotool":
				c.Ydotool = args[i+1]
			}
		}
		if c.Input != "portal" && c.Input != "ydotool" {
			c.Input = "auto"
		}
		if err := saveDeskConfig(c); err != nil {
			fail("%v", err)
		}
		fmt.Printf("desktop control on (input: %s); Kriya Host's service picks it up at its next desktop call.\n", c.Input)
		if !hasArg(args, "--no-a11y") {
			if _, err := toolkitA11y("true"); err != nil {
				fmt.Printf("accessibility: not switched on (%v); kriya-host desktop a11y on tries again\n", err)
			} else {
				fmt.Println("accessibility on (GNOME's toolkit-accessibility): apps started from now on show desktop_read their elements; restart Chrome / Electron apps that are open.")
			}
		}
		fmt.Println("Then, once, with someone at the desk: kriya-host desktop grant (GNOME asks to allow remote control).")
	case "disable":
		c.Enabled, c.LocalOff = false, true
		c.PortalToken = ""
		if err := saveDeskConfig(c); err != nil {
			fail("%v", err)
		}
		fmt.Println("desktop control off (the portal grant forgotten). Kriya can't turn it on again from its settings until you run kriya-host desktop enable here.")
	case "status":
		a11y, aerr := toolkitA11y("")
		if aerr != nil {
			a11y = aerr.Error()
		}
		vars, src := defaultProbe().vars()
		sess := map[string]string{}
		for k, v := range vars {
			sess[k] = v + " (" + src[k] + ")"
		}
		b, _ := json.MarshalIndent(map[string]any{"enabled": c.Enabled, "input": c.Input, "granted": c.PortalToken != "", "localOff": c.LocalOff, "config": deskCfgPath(), "driveDir": deskDriveDir(), "a11y": a11y, "session": sess, "kriyaChrome": !c.UserChrome}, "", "  ")
		fmt.Println(string(b))
	case "grant":
		if !c.Enabled {
			fail("desktop control is off: kriya-host desktop enable first")
		}
		d := theDesk()
		fmt.Println("Starting the remote desktop session: GNOME shows a dialog, choose Share / Allow (and Remember).")
		if err := d.inputs["portal"].(*portalInput).session(); err != nil {
			fail("the portal: %v", err)
		}
		fmt.Printf("granted (restore token saved in %s). Kriya Host uses it without asking again.\n", deskCfgPath())
		_, _ = d.helper.call("portal_stop", nil, 10*time.Second)
	case "a11y":
		v := ""
		if len(args) > 1 && (args[1] == "on" || args[1] == "off") {
			v = map[string]string{"on": "true", "off": "false"}[args[1]]
		}
		got, err := toolkitA11y(v)
		if err != nil {
			fail("%v", err)
		}
		fmt.Printf("toolkit-accessibility: %s\n", got)
	case "call":
		// The machine's own user tries a step by hand (the integrator's e2e script): the same code as Kriya's call.
		if len(args) < 2 {
			fail("usage: kriya-host desktop call <op> ['{json args}']")
		}
		var ca map[string]any
		if len(args) > 2 {
			if err := json.Unmarshal([]byte(args[2]), &ca); err != nil {
				fail("args: %v", err)
			}
		}
		r := theDesk().run(args[1], ca)
		if b64, ok := r["base64"].(string); ok {
			r["base64"] = fmt.Sprintf("(%d base64 characters)", len(b64))
		}
		b, _ := json.MarshalIndent(r, "", "  ")
		fmt.Println(string(b))
		if r["ok"] != true {
			os.Exit(1)
		}
	default:
		fail("unknown desktop command %q", args[0])
	}
}

func hasArg(args []string, a string) bool {
	for _, x := range args {
		if x == a {
			return true
		}
	}
	return false
}
