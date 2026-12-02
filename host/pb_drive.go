package main

// The agent's drive session on the phone (Kriya items 72 and 73). From the first device_* step until ~2 minutes
// after the last one, the bridge keeps:
//   - a control-only scrcpy server with keep_active (PowerManager.userActivity every 4 s: it holds the screen on
//     under a work policy that blocks "Stay awake" and caps the timeout), which also takes the agent's input (real
//     DOWN/MOVE/UP gestures with a hold, wheel scrolls, keys, text, clipboard paste) over one open socket;
//   - u2 (pb_u2.go) for the UI hierarchy (no idle wait) and small JPEG screenshots.
// Then both stop and the phone sleeps and locks as usual. The keyguard is never touched: a locked phone answers
// "locked: hand to the user". Without scrcpy the input falls back to `input`; without u2 the UI to `uiautomator dump`.
//
// New ops (caps "act", "fast_ui", "routes", "power_state", "timings"): act {steps, approved, keepAwake} (a batch run
// here in one request, stopping at the first failure, then one fresh observation), power_state, timings,
// close_app, settings_page, setting, hide_keyboard, and open_app {pkg, url}. Outward taps (send, pay, post…) in a
// batch or by [n] are refused unless the tool checked an approval (approved:true); payment / PIN screens and
// password fields are refused like every other agent input (sensitive_screen).

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

// ---------------------------------------------------------------- timings

type opTiming struct {
	Op    string           `json:"op"`
	Ms    int64            `json:"ms"`
	Parts map[string]int64 `json:"parts,omitempty"`
	Src   string           `json:"src,omitempty"` // u2 | dump | scrcpy | input
	At    int64            `json:"at"`
}

func (t *opTiming) add(part string, since time.Time) {
	if t == nil {
		return
	}
	if t.Parts == nil {
		t.Parts = map[string]int64{}
	}
	t.Parts[part] += time.Since(since).Milliseconds()
}

type timingLog struct {
	mu   sync.Mutex
	ring []opTiming
}

func (l *timingLog) push(t opTiming) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.ring = append(l.ring, t)
	if len(l.ring) > 60 {
		l.ring = l.ring[len(l.ring)-60:]
	}
}

// summary: the last steps and the median per op and per part.
func (l *timingLog) summary() map[string]any {
	l.mu.Lock()
	defer l.mu.Unlock()
	by := map[string][]int64{}
	for _, t := range l.ring {
		by[t.Op] = append(by[t.Op], t.Ms)
		for p, v := range t.Parts {
			by[t.Op+"."+p] = append(by[t.Op+"."+p], v)
		}
	}
	med := map[string]int64{}
	for k, v := range by {
		sort.Slice(v, func(i, j int) bool { return v[i] < v[j] })
		med[k] = v[len(v)/2]
	}
	last := l.ring
	if len(last) > 10 {
		last = last[len(last)-10:]
	}
	return map[string]any{"median": med, "last": append([]opTiming{}, last...), "count": len(l.ring)}
}

// ---------------------------------------------------------------- the drive session

type drive struct {
	b      *bridge
	d      *phoneDev
	mu     sync.Mutex
	ctl    *mirror
	ctlErr error
	ctlAt  time.Time
	u2     *u2Server
	u2Err  error
	u2At   time.Time
	until  time.Time
	timer  *time.Timer
	keep   bool
	waker  *time.Ticker
	ended  bool
	shown  string // power state line at the start

	lastInput time.Time // the last tap / open (b23, pb_ready.go: the screen may still be changing)
}

func (b *bridge) driveIdle() time.Duration {
	if b.cfg.DriveIdleMs > 0 {
		return time.Duration(b.cfg.DriveIdleMs) * time.Millisecond
	}
	return 2 * time.Minute
}

func (b *bridge) keepAwakeOn() bool { return b.cfg.KeepAwake == nil || *b.cfg.KeepAwake }

// engage: an agent step on `d`: (re)start the session window, keep the screen awake, wake a dark (unlocked) screen.
func (b *bridge) engage(d *phoneDev, a map[string]any) *drive {
	b.mu.Lock()
	v := b.drv
	if v == nil || v.d != d || v.ended {
		v = &drive{b: b, d: d}
		b.drv = v
	}
	keep := b.keepAwakeOn() && a["keepAwake"] != false
	b.mu.Unlock()
	v.mu.Lock()
	v.until = time.Now().Add(b.driveIdle())
	if v.timer != nil {
		v.timer.Stop()
	}
	v.timer = time.AfterFunc(b.driveIdle(), func() { b.endDrive(v, "idle") })
	changed := keep != v.keep
	v.keep = keep
	v.mu.Unlock()
	if changed && v.ctl != nil {
		// keep_active is a server option: restart the control server with the new choice
		v.mu.Lock()
		old := v.ctl
		v.ctl = nil
		v.mu.Unlock()
		old.stop(nil)
	}
	v.control()
	if keep {
		v.startWaker()
	} else {
		v.stopWaker()
	}
	return v
}

// endDrive: the session is over (idle, disconnect, agent mode off, bridge stop): scrcpy and u2 are stopped.
func (b *bridge) endDrive(v *drive, why string) {
	if v == nil {
		return
	}
	v.mu.Lock()
	if v.ended || (why == "idle" && time.Now().Before(v.until.Add(-50*time.Millisecond))) {
		v.mu.Unlock()
		return
	}
	v.ended = true
	ctl, u2 := v.ctl, v.u2
	v.ctl, v.u2 = nil, nil
	if v.timer != nil {
		v.timer.Stop()
	}
	v.mu.Unlock()
	v.stopWaker()
	if ctl != nil {
		ctl.stop(nil)
	}
	if u2 != nil {
		u2.stop()
	}
	b.mu.Lock()
	if b.drv == v {
		b.drv = nil
	}
	b.mu.Unlock()
	b.log.Printf("drive session ended (%s): keep-alive off, u2 stopped", why)
}

func (b *bridge) stopDrive(why string) {
	b.mu.Lock()
	v := b.drv
	b.mu.Unlock()
	b.endDrive(v, why)
}

// control: the session's control-only scrcpy (keep_active when the keep-alive is on); nil when it can't start
// (then the input falls back to `input`). A failed start is retried after 30 s.
func (v *drive) control() *mirror {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.ctl != nil && !v.ctl.isClosed() {
		return v.ctl
	}
	if v.ended || (v.ctlErr != nil && time.Since(v.ctlAt) < 30*time.Second) || v.b.cfg.NoScrcpy {
		return nil
	}
	m := &mirror{adb: v.b.adb, serial: v.d.serial, video: false, keepActive: v.keep}
	if err := m.start(); err != nil {
		v.ctlErr, v.ctlAt = err, time.Now()
		v.b.log.Printf("scrcpy control for the agent: %v (input falls back to `input`)", err)
		return nil
	}
	v.ctl, v.ctlErr = m, nil
	return m
}

// startWaker: without scrcpy's keep_active, a wake key every 30 s (weaker: it turns a dark screen on again).
func (v *drive) startWaker() {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.waker != nil || (v.ctl != nil && v.ctl.keepActive) {
		return
	}
	t := time.NewTicker(30 * time.Second)
	v.waker = t
	go func() {
		for range t.C {
			v.mu.Lock()
			on := v.ctl != nil && v.ctl.keepActive && !v.ctl.isClosed()
			v.mu.Unlock()
			if !on {
				_, _ = v.d.sh("input keyevent 224", 5*time.Second)
			}
		}
	}()
}

func (v *drive) stopWaker() {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.waker != nil {
		v.waker.Stop()
		v.waker = nil
	}
}

// ui: u2 when it runs (started on demand; a failed start is retried after 60 s), else nil.
func (v *drive) ui() *u2Server {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.u2 != nil && !v.u2.isClosed() {
		return v.u2
	}
	if v.ended || v.b.cfg.NoU2 || (v.u2Err != nil && time.Since(v.u2At) < 60*time.Second) {
		return nil
	}
	u := &u2Server{adb: v.b.adb, serial: v.d.serial, jar: v.b.u2Jar}
	if err := u.start(); err != nil {
		v.u2Err, v.u2At = err, time.Now()
		v.b.log.Printf("u2: %v (UI reads fall back to uiautomator dump)", err)
		return nil
	}
	v.u2, v.u2Err = u, nil
	v.b.log.Printf("u2 running (port %d on the phone's loopback)", u.port)
	return u
}

func (v *drive) state() map[string]any {
	v.mu.Lock()
	defer v.mu.Unlock()
	s := map[string]any{"until": v.until.UnixMilli()}
	switch {
	case !v.keep:
		s["keepAwake"] = "off"
	case v.ctl != nil && v.ctl.keepActive && !v.ctl.isClosed():
		s["keepAwake"] = "on (scrcpy keep-active)"
	default:
		s["keepAwake"] = "on (wake key every 30 s)"
	}
	switch {
	case v.u2 != nil && !v.u2.isClosed():
		s["ui"] = fmt.Sprintf("u2 (loopback port %d)", v.u2.port)
	case v.u2Err != nil:
		s["ui"] = "uiautomator dump (u2: " + firstLine(v.u2Err.Error()) + ")"
	default:
		s["ui"] = "u2 (starts with the next read)"
	}
	if v.ctl != nil && !v.ctl.isClosed() {
		s["input"] = "scrcpy"
	} else {
		s["input"] = "input (shell)"
	}
	return s
}

// ---------------------------------------------------------------- power and lock state

type powerState struct {
	Screen string `json:"screen"` // on | off | doze
	Locked bool   `json:"locked"`
	Line   string `json:"line"`
}

var (
	reWake    = regexp.MustCompile(`mWakefulness=(\w+)`)
	reKgTrue  = regexp.MustCompile(`(?:mKeyguardShowing|isKeyguardShowing|mShowingLockscreen|mDreamingLockscreen|KeyguardShowing)=true`)
	reDisplay = regexp.MustCompile(`mScreenOn(?:Fully)?=(true|false)|Display Power: state=(ON|OFF|DOZE)`)
)

const powerCmd = "dumpsys power | grep -m3 -E 'mWakefulness=|Display Power: state='; dumpsys window | grep -m6 -E 'mDreamingLockscreen=|isKeyguardShowing|mKeyguardShowing|mShowingLockscreen'; dumpsys activity activities | grep -m2 -E 'mKeyguardShowing|isKeyguardShowing'"

// parsePower: the screen (dumpsys power) and the keyguard (any of the fields Android versions use).
func parsePower(out string) powerState {
	p := powerState{Screen: "on"}
	if m := reWake.FindStringSubmatch(out); m != nil {
		switch m[1] {
		case "Asleep":
			p.Screen = "off"
		case "Dozing", "Dreaming":
			p.Screen = "doze"
		}
	}
	if m := reDisplay.FindStringSubmatch(out); m != nil && (m[1] == "false" || m[2] == "OFF") && p.Screen == "on" {
		p.Screen = "off"
	}
	p.Locked = reKgTrue.MatchString(out)
	switch {
	case p.Locked:
		p.Line = "locked"
	case p.Screen != "on":
		p.Line = "screen off"
	default:
		p.Line = "awake"
	}
	return p
}

func (d *phoneDev) power(fresh bool) powerState {
	d.mu.Lock()
	if !fresh && time.Since(d.powerAt) < time.Second {
		p := d.pw
		d.mu.Unlock()
		return p
	}
	d.mu.Unlock()
	out, err := d.sh(powerCmd, 10*time.Second)
	if err != nil {
		return powerState{Screen: "on", Line: "unknown"}
	}
	p := parsePower(out)
	d.mu.Lock()
	d.pw, d.powerAt = p, time.Now()
	d.mu.Unlock()
	return p
}

const lockedMsg = "locked: hand to the user. The phone shows its lock screen; ask the user to unlock it (Kriya never types a PIN, pattern or password), then try again"

// awake: the screen must be on and unlocked for the agent. A dark screen that isn't locked yet is woken.
func (v *drive) awake(t *opTiming) error {
	t0 := time.Now()
	defer t.add("power", t0)
	p := v.d.power(false)
	if p.Locked {
		return oerr("locked", lockedMsg)
	}
	if p.Screen != "on" {
		if m := v.control(); m != nil {
			_ = m.key(224)
		} else {
			_, _ = v.d.sh("input keyevent 224", 5*time.Second)
		}
		time.Sleep(400 * time.Millisecond)
		p = v.d.power(true)
		if p.Locked {
			return oerr("locked", lockedMsg)
		}
		if p.Screen != "on" {
			return oerr("locked", "the phone's screen is off and did not wake: hand to the user")
		}
	}
	return nil
}

// ---------------------------------------------------------------- the UI through u2 (or the dump)

var reIMEPkg = regexp.MustCompile(`(?i)inputmethod|\.ime\b|keyboard|swiftkey|honeyboard`)

// cleanNodes: what the agent can see: visible, non-empty, on the screen; not the keyboard's keys.
func cleanNodes(in []pbNode, w, h int) []pbNode {
	out := in[:0:0]
	for _, n := range in {
		if !n.Visible || n.B[2]-n.B[0] <= 1 || n.B[3]-n.B[1] <= 1 {
			continue
		}
		if w > 0 && (n.B[2] <= 0 || n.B[3] <= 0 || n.B[0] >= w || n.B[1] >= h) {
			continue
		}
		if reIMEPkg.MatchString(n.Pkg) {
			continue
		}
		out = append(out, n)
	}
	return out
}

// reA11yChooser: Android's accessibility shortcut / button chooser ("Tap a feature to start using it"; older:
// "Choose a feature to use when you tap the accessibility button"), shown by SystemUI or the system ("android").
var reA11yChooser = regexp.MustCompile(`(?i)^(tap a feature to start using it|choose (a )?features? to use( when you tap the accessibility button| with the accessibility (button|shortcut))?|choose what to use with the accessibility (button|shortcut))`)

// dropA11yChooser: leave out the window of the accessibility chooser (it is the system's, over the app; the bridge's
// u2 session made it pop up before b16, and it would shift the agent's [n] numbers and its "what changed").
func dropA11yChooser(nodes []pbNode) []pbNode {
	start := -1
	isChooser := func(win []pbNode) bool {
		if len(win) == 0 || (win[0].Pkg != "com.android.systemui" && win[0].Pkg != "android") {
			return false
		}
		for _, n := range win {
			if reA11yChooser.MatchString(strings.TrimSpace(n.Text)) {
				return true
			}
		}
		return false
	}
	out := nodes[:0:0]
	flush := func(end int) {
		if start >= 0 && !isChooser(nodes[start:end]) {
			out = append(out, nodes[start:end]...)
		}
	}
	for i, n := range nodes {
		if n.Depth == 0 || start < 0 {
			flush(i)
			start = i
		}
	}
	flush(len(nodes))
	return out
}

// orderWindows: u2 dumps every window in no fixed order (a HashSet). The app's own window first (the largest root;
// the system UI last), so the app in front is the first package, and the rows read top to bottom.
func orderWindows(nodes []pbNode) []pbNode {
	type win struct {
		nodes []pbNode
		area  int
		sys   bool
	}
	var ws []win
	for _, n := range nodes {
		if n.Depth == 0 || len(ws) == 0 {
			ws = append(ws, win{area: (n.B[2] - n.B[0]) * (n.B[3] - n.B[1]), sys: n.Pkg == "com.android.systemui"})
		}
		ws[len(ws)-1].nodes = append(ws[len(ws)-1].nodes, n)
	}
	sort.SliceStable(ws, func(i, j int) bool {
		if ws[i].sys != ws[j].sys {
			return !ws[i].sys
		}
		return ws[i].area > ws[j].area
	})
	out := make([]pbNode, 0, len(nodes))
	for _, w := range ws {
		out = append(out, w.nodes...)
	}
	return out
}

// read: the screen's nodes now, from u2 when it runs (else `uiautomator dump`), cached as the last dump.
func (v *drive) read(t *opTiming, maxNodes int) ([]pbNode, string, error) {
	t0 := time.Now()
	defer t.add("hier", t0)
	if t != nil { // b20: how many reads a step costs (device_status shows it)
		if t.Parts == nil {
			t.Parts = map[string]int64{}
		}
		t.Parts["reads"]++
	}
	d := v.d
	if u := v.ui(); u != nil {
		x, err := u.hierarchy()
		if err == nil {
			nodes, err := parseUIXML(x, maxNodes)
			if err == nil {
				nodes = dropA11yChooser(nodes)
				ime := imeVisible(nodes)
				s, _ := d.screenInfo(false)
				if s != nil {
					nodes = cleanNodes(nodes, s.W, s.H)
				}
				nodes = orderWindows(nodes)
				pkg := ""
				for _, n := range nodes {
					if n.Pkg != "" && n.Pkg != "com.android.systemui" {
						pkg = n.Pkg
						break
					}
				}
				if t != nil {
					t.Src = "u2"
				}
				d.mu.Lock()
				d.lastDump.at, d.lastDump.nodes, d.lastDump.pkg, d.lastDump.ime = time.Now(), nodes, pkg, ime
				d.mu.Unlock()
				return nodes, pkg, nil
			}
		}
		v.b.log.Printf("u2 read failed (%v): restarting it next time", err)
		v.mu.Lock()
		if v.u2 == u {
			v.u2 = nil
		}
		v.mu.Unlock()
		u.stop()
	}
	if t != nil {
		t.Src = "dump"
	}
	nodes, pkg, err := d.uiDump(maxNodes)
	if err == nil {
		nodes = dropA11yChooser(nodes)
		if s, _ := d.screenInfo(false); s != nil {
			nodes = cleanNodes(nodes, s.W, s.H)
		}
	}
	return nodes, pkg, err
}

// fresh: the last read when younger than 1.5 s and nothing was done since, else a new one.
func (v *drive) fresh(t *opTiming) ([]pbNode, string, error) {
	v.d.mu.Lock()
	nodes, pkg, ok := v.d.lastDump.nodes, v.d.lastDump.pkg, time.Since(v.d.lastDump.at) < 1500*time.Millisecond
	v.d.mu.Unlock()
	if ok {
		return nodes, pkg, nil
	}
	return v.read(t, 0)
}

// changed: the screen was acted on; the next guard reads it again.
func (d *phoneDev) changed() {
	d.mu.Lock()
	d.lastDump.at = time.Time{}
	d.mu.Unlock()
}

// sigOf: a stable signature of the screen (sorted: Android returns windows in a different order each time).
func sigOf(nodes []pbNode) string {
	rows := make([]string, 0, len(nodes))
	for _, n := range nodes {
		if l := nodeLabel(n); l != "" || n.Click || n.Edit {
			rows = append(rows, fmt.Sprintf("%s|%s|%v", l, n.ID, n.B))
		}
	}
	sort.Strings(rows)
	return strings.Join(rows, "\n")
}

// ---------------------------------------------------------------- outward taps (lib/ui.mjs, the same rules)

var (
	reOutward = regexp.MustCompile(`(?i)\b(send|sent|post|publish|share|tweet|reply|forward|pay|payment|paid|transfer|checkout|check out|place order|order now|buy|purchase|subscribe|book now|confirm (payment|order|booking|transfer)|donate|upi|submit order|proceed to pay|call)\b`)
	reSafe    = regexp.MustCompile(`(?i)\b(share (the )?screen|cancel|back|close|dismiss|not now|skip|later)\b`)
)

// reActionLabel (b22): a label that reads as an action control (an imperative at its start: "Pay ₹499", "Slide to
// Pay", "Place order", "Video call"), not a name that has the word in it ("C&C Payment Approvals Request").
var reActionLabel = regexp.MustCompile(`(?i)^\W*((slide|swipe) to (pay|order|send|confirm|place order)|send|post|publish|share|tweet|reply|forward|pay|transfer|checkout|check out|place order|order now|buy|purchase|subscribe|book now|confirm (payment|order|booking|transfer)|donate|submit order|proceed to pay|call|voice call|video call|upi pay)\b`)

func isActionLabel(t string) bool { return reActionLabel.MatchString(t) && isOutwardLabel(t) }

func isOutwardLabel(t string) bool {
	if t == "" {
		return false
	}
	if reSafe.MatchString(t) && !reOutward.MatchString(reSafe.ReplaceAllString(t, "")) {
		return false
	}
	if isMethodChoice(t) {
		return false
	}
	return reOutward.MatchString(t)
}

// b23 (item 95): choosing a payment METHOD is navigation (Blinkit's "PAY USING", "Google Pay UPI", "Payment
// methods", "Add new UPI ID"); only the final pay button is gated. A label is a method choice when, with the method
// words taken out, nothing outward is left, and it has no amount and no confirming verb ("UPI Pay", "Pay ₹245", "Pay
// now", "Proceed to pay" stay gated). lib/ui.mjs has the same rule.
var (
	reMethodWords = regexp.MustCompile(`(?i)\b(pay(ing)? using|payment (methods?|options?|modes?)|(select|choose|change|add) (a |new |your |another )*(payment|upi|card|bank|wallet)s?( (id|method|app|account)s?)?|(google|amazon|whatsapp|samsung) pay|phonepe|bhim|other upi( (apps?|ids?))?|upi (ids?|apps?|lite)|upi|cash on delivery)\b`)
	reMethodNot   = regexp.MustCompile(`(?i)(₹|\brs\.?\s*\d|\binr\s*\d|\$\s*\d|\b(pay now|proceed|place order|confirm|slide|swipe|checkout|check out|buy|send|transfer)\b)`)
)

func isMethodChoice(t string) bool {
	return reMethodWords.MatchString(t) && !reMethodNot.MatchString(t) && !reOutward.MatchString(reMethodWords.ReplaceAllString(t, " "))
}

// elementAt: the smallest labelled (or clickable) node under a point; a clickable without text is named by the text
// inside it.
func elementAt(nodes []pbNode, x, y int) *pbNode {
	var best *pbNode
	area := 0
	for i := range nodes {
		n := &nodes[i]
		if x < n.B[0] || x > n.B[2] || y < n.B[1] || y > n.B[3] {
			continue
		}
		if nodeLabel(*n) == "" && !n.Click && !n.Edit {
			continue
		}
		a := (n.B[2] - n.B[0]) * (n.B[3] - n.B[1])
		if best == nil || a < area || (a == area && nodeLabel(*n) != "" && nodeLabel(*best) == "") {
			best, area = n, a
		}
	}
	if best != nil && nodeLabel(*best) == "" {
		for _, m := range nodes {
			if nodeLabel(m) != "" && m.B[0] >= best.B[0] && m.B[2] <= best.B[2] && m.B[1] >= best.B[1] && m.B[3] <= best.B[3] {
				c := *best
				c.Text = nodeLabel(m)
				return &c
			}
		}
	}
	return best
}

// reGenericName: tree labels that are not what the user sees (a web form's <input type=submit> is "Submit").
var reGenericName = regexp.MustCompile(`(?i)^(submit|button|image|img|link|input|unlabeled|unlabelled|null|view)$`)

// innerTexts: the texts drawn inside el's bounds (document order): any node's own text, not a clickable's (a nested
// button is an element of its own). A web view puts a button's caption beside it in the tree, inside its box.
func innerTexts(nodes []pbNode, el pbNode) []string {
	var out []string
	for _, m := range nodes {
		if m.Text == "" || m.Click || m.B == el.B {
			continue
		}
		if m.B[0] >= el.B[0] && m.B[2] <= el.B[2] && m.B[1] >= el.B[1] && m.B[3] <= el.B[3] {
			out = append(out, strings.TrimSpace(m.Text))
		}
	}
	return out
}

// visibleName: what the user sees on an element: its own text (unless a generic tree label like "Submit"), else the
// first text inside it (a list row's title, a web button's caption), else its description or hint.
func visibleName(nodes []pbNode, el pbNode) string {
	if t := strings.TrimSpace(el.Text); t != "" && !reGenericName.MatchString(t) {
		return t
	}
	if in := innerTexts(nodes, el); len(in) > 0 {
		return in[0]
	}
	return nodeLabel(el)
}

// tapElement: the element a tap at x, y acts on: the smallest clickable (or field, or switch) under the point, the one
// Android gives the tap to (a chat row, not the preview text inside it), else elementAt. Its Text is its visible
// name. guardNames says what the send guard judges.
func tapElement(nodes []pbNode, x, y int) (*pbNode, []string) {
	var best *pbNode
	area := 0
	for i := range nodes {
		n := &nodes[i]
		if !(n.Click || n.LongClick || n.Edit || n.Check) || x < n.B[0] || x > n.B[2] || y < n.B[1] || y > n.B[3] {
			continue
		}
		if a := (n.B[2] - n.B[0]) * (n.B[3] - n.B[1]); best == nil || a < area {
			best, area = n, a
		}
	}
	if best == nil {
		el := elementAt(nodes, x, y)
		if el == nil {
			return nil, nil
		}
		return el, []string{nodeLabel(*el)}
	}
	c := *best
	c.Text = visibleName(nodes, *best)
	return &c, guardNames(nodes, *best, c.Text)
}

// guardNames: the names the send guard judges for a tapped element: its visible name; a button's own labels too (a
// "Pay now" description over "₹120"); a row with two or more texts (a chat, a list item) only by its title, not the
// preview inside it ("Missed voice call" opens the chat; the Call button is an element of its own).
//
// b22: a list or card row only navigates, so it is judged at all only when its title (or its own label) reads as an
// action (isActionLabel: "Slide to Pay", "Pay ₹499"), not for a word in a name ("C&C Payment Approvals Request"). A
// Button with texts inside ("₹499" "Place order") is a control: all its labels count. A control inside a row, named
// like a text of that row (a chat's avatar), is judged like the row.
func guardNames(nodes []pbNode, el pbNode, vis string) []string {
	inner := innerTexts(nodes, el)
	own := []string{vis, el.Text, el.Desc}
	var names []string
	if len(inner) >= 2 {
		if strings.Contains(el.Cls, "Button") {
			return append(own, inner...)
		}
		for _, n := range own {
			if isActionLabel(n) {
				names = append(names, n)
			}
		}
		return names
	}
	rows := rowTexts(nodes, el)
	for _, n := range own {
		if n != "" && (!rows[squash(n)] || isActionLabel(n)) {
			names = append(names, n)
		}
	}
	return names
}

func squash(s string) string { return strings.ToLower(strings.Join(strings.Fields(s), " ")) }

// rowTexts: the texts of the list rows (clickables with two or more texts, not Buttons) around el.
func rowTexts(nodes []pbNode, el pbNode) map[string]bool {
	out := map[string]bool{}
	for _, r := range nodes {
		if !r.Click || r.B == el.B || strings.Contains(r.Cls, "Button") || !(el.B[0] >= r.B[0] && el.B[2] <= r.B[2] && el.B[1] >= r.B[1] && el.B[3] <= r.B[3]) {
			continue
		}
		if t := innerTexts(nodes, r); len(t) >= 2 {
			for _, s := range t {
				out[squash(s)] = true
			}
		}
	}
	return out
}

// labelsAt: every label under a point (the Play Store's Install check).
func labelsAt(nodes []pbNode, x, y int) string {
	var s []string
	for _, n := range nodes {
		if x >= n.B[0] && x <= n.B[2] && y >= n.B[1] && y <= n.B[3] {
			s = append(s, nodeLabel(n))
		}
	}
	return strings.Join(s, " ")
}

var reStoreInstall = regexp.MustCompile(`(?i)\b(install|update|buy|pre-?register)\b|₹|\$`)

// ---------------------------------------------------------------- input

type pt struct{ X, Y int }

func (v *drive) screen() (int, int) {
	s, err := v.d.screenInfo(false)
	if err != nil || s == nil {
		return 1080, 2400
	}
	return s.W, s.H
}

const finger = 0xfffffffffffffffe // scrcpy's generic finger

func (v *drive) tap(t *opTiming, x, y int, holdMs int) error {
	t0 := time.Now()
	defer t.add("input", t0)
	defer v.d.changed()
	defer v.markInput()
	if m := v.control(); m != nil {
		w, h := v.screen()
		if err := m.send(scTouchMsg(0, x, y, w, h, finger)); err == nil {
			if holdMs > 0 {
				time.Sleep(time.Duration(holdMs) * time.Millisecond)
			}
			if err := m.send(scTouchMsg(1, x, y, w, h, finger)); err == nil {
				return nil
			}
		}
	}
	cmd := fmt.Sprintf("input tap %d %d", x, y)
	if holdMs > 0 {
		cmd = fmt.Sprintf("input swipe %d %d %d %d %d", x, y, x, y, holdMs)
	}
	_, err := v.d.sh(cmd, 15*time.Second)
	return err
}

// gesturePath: DOWN at a, MOVEs every ~10 ms over ms, then held at b for holdMs (kills the fling), then UP.
func gesturePath(a, b pt, ms int) []pt {
	n := max(2, ms/10)
	out := make([]pt, 0, n+1)
	for i := 0; i <= n; i++ {
		f := float64(i) / float64(n)
		// ease-out: fast start, slow end (a real finger)
		e := 1 - (1-f)*(1-f)
		out = append(out, pt{a.X + int(float64(b.X-a.X)*e), a.Y + int(float64(b.Y-a.Y)*e)})
	}
	return out
}

func (v *drive) drag(t *opTiming, a, b pt, ms, holdMs int) error {
	t0 := time.Now()
	defer t.add("input", t0)
	defer v.d.changed()
	if m := v.control(); m != nil {
		w, h := v.screen()
		path := gesturePath(a, b, ms)
		step := time.Duration(ms) * time.Millisecond / time.Duration(len(path))
		err := m.send(scTouchMsg(0, a.X, a.Y, w, h, finger))
		for _, p := range path[1:] {
			if err != nil {
				break
			}
			time.Sleep(step)
			err = m.send(scTouchMsg(2, p.X, p.Y, w, h, finger))
		}
		if err == nil && holdMs > 0 {
			time.Sleep(time.Duration(holdMs) * time.Millisecond)
			err = m.send(scTouchMsg(2, b.X, b.Y, w, h, finger))
		}
		if err == nil {
			if err = m.send(scTouchMsg(1, b.X, b.Y, w, h, finger)); err == nil {
				return nil
			}
		}
		// a broken stream: lift the finger on a new one if we can, then the fallback
		v.b.log.Printf("scrcpy drag: %v", err)
	}
	_, err := v.d.sh(fmt.Sprintf("input swipe %d %d %d %d %d", a.X, a.Y, b.X, b.Y, ms+holdMs), 20*time.Second)
	return err
}

// wheel: mouse-wheel notches at a point (negative dy = the content moves up = see what is below).
func (v *drive) wheel(t *opTiming, x, y int, dx, dy float64) error {
	t0 := time.Now()
	defer t.add("input", t0)
	defer v.d.changed()
	if m := v.control(); m != nil {
		w, h := v.screen()
		if err := m.send(scScrollMsg(x, y, w, h, dx, dy)); err == nil {
			return nil
		}
	}
	axis := "VSCROLL"
	val := dy
	if dx != 0 {
		axis, val = "HSCROLL", dx
	}
	_, err := v.d.sh(fmt.Sprintf("input mouse scroll %d %d --axis %s,%g", x, y, axis, val), 10*time.Second)
	return err
}

func (v *drive) key(t *opTiming, k string) error {
	t0 := time.Now()
	defer t.add("input", t0)
	defer v.d.changed()
	cmd, code, ok := keyCommand(k)
	if !ok {
		return oerr("not_supported", "key %.30s is not supported", k)
	}
	if code > 0 {
		if m := v.control(); m != nil {
			if err := m.key(code); err == nil {
				return nil
			}
		}
	}
	_, err := v.d.sh(cmd, 15*time.Second)
	return err
}

func isASCII(s string) bool {
	for _, r := range s {
		if r < 0x20 || r > 0x7e {
			return false
		}
	}
	return true
}

func (v *drive) typeText(t *opTiming, s string) error {
	t0 := time.Now()
	defer t.add("input", t0)
	defer v.d.changed()
	if m := v.control(); m != nil {
		var err error
		if isASCII(s) {
			err = m.text(s)
		} else {
			err = m.paste(s)
		}
		if err == nil {
			return nil
		}
	}
	if arg, ok := inputTextArg(s); ok {
		_, err := v.d.sh("input text "+arg, 30*time.Second)
		return err
	}
	return oerr("internal", "this text needs the scrcpy control channel, which did not start")
}

func (v *drive) selectAllDelete(t *opTiming) error {
	if m := v.control(); m != nil {
		_ = m.send(scKeyMsg(0, 29, 0, 0x3000))
		_ = m.send(scKeyMsg(1, 29, 0, 0x3000))
		return m.key(67)
	}
	_, err := v.d.sh("input keycombination 113 29; input keyevent 67", 10*time.Second)
	return err
}

var reIMEFlag = regexp.MustCompile(`\b(mInputShown|mWindowVisible|mIsInputViewShown|isInputViewShown)=(true|false)\b`)

// parseIMEShown: `dumpsys input_method` → is the keyboard up? The system's mInputShown decides when it is there
// (the IME's own mIsInputViewShown can stay true after the keyboard went away: b16, the WhatsApp chat closed by a
// Back); without it, every flag of the IME's own must say true.
func parseIMEShown(out string) bool {
	sys, own, ownAll := 0, 0, true
	sysShown := false
	for _, m := range reIMEFlag.FindAllStringSubmatch(out, -1) {
		if m[1] == "mInputShown" {
			sys++
			sysShown = sysShown || m[2] == "true"
			continue
		}
		own++
		ownAll = ownAll && m[2] == "true"
	}
	if sys > 0 {
		return sysShown
	}
	return own > 0 && ownAll
}

// keyboardShown: is the soft keyboard up (the system's view)?
func (d *phoneDev) keyboardShown() bool {
	out, err := d.sh("dumpsys input_method | grep -E 'mInputShown=|mWindowVisible=|mIsInputViewShown=|isInputViewShown='", 10*time.Second)
	if err != nil {
		return false
	}
	return parseIMEShown(out)
}

// imeVisible: a visible window of a keyboard app among the raw nodes (before cleanNodes drops it).
func imeVisible(nodes []pbNode) bool {
	for _, n := range nodes {
		if n.Visible && reIMEPkg.MatchString(n.Pkg) && n.B[2]-n.B[0] > 1 && n.B[3]-n.B[1] > 1 {
			return true
		}
	}
	return false
}

// hideKeyboard: Back, only when the keyboard is really up: the system says so, and, when u2 runs, its read shows the
// keyboard's window. Otherwise nothing is pressed (a Back would close the app's screen instead).
func (v *drive) hideKeyboard(t *opTiming) (bool, error) {
	if !v.d.keyboardShown() {
		return false, nil
	}
	if v.ui() != nil {
		var rt opTiming
		if _, _, err := v.read(&rt, 0); err == nil && rt.Src == "u2" {
			v.d.mu.Lock()
			ime := v.d.lastDump.ime
			v.d.mu.Unlock()
			if !ime {
				v.b.log.Printf("hide keyboard: dumpsys says shown, but u2 sees no keyboard window: no Back")
				return false, nil
			}
		}
	}
	if err := v.key(t, "back"); err != nil {
		return false, err
	}
	time.Sleep(250 * time.Millisecond)
	return true, nil
}

// ---------------------------------------------------------------- guards

// guardTap: the agent's tap at x, y: not on a payment / PIN screen, not on the Play Store's Install, not an outward
// button unless approved; with `expect`, the element the agent saw must still be there.
func (v *drive) guardTap(t *opTiming, x, y int, approved bool, expect map[string]any) (*pbNode, error) {
	nodes, pkg, err := v.fresh(t)
	if err != nil {
		return nil, err
	}
	if why := sensitiveScreen(nodes, pkg); why != "" {
		return nil, oerr("sensitive_screen", "this is %s: the user finishes it on the phone", why)
	}
	if expect != nil {
		if !stillThere(nodes, expect) {
			return nil, oerr("stale", "the screen changed since it was read: that element is not there now (read the screen again)")
		}
	}
	el, names := tapElement(nodes, x, y)
	if pkg == "com.android.vending" && reStoreInstall.MatchString(labelsAt(nodes, x, y)) {
		return el, oerr("install", "not tapped: installing apps on the phone is the user's. Ask the user to tap Install in the Play Store themselves.")
	}
	if !approved {
		for _, l := range names {
			if isOutwardLabel(l) {
				return el, oerr("needs_approval", "%s", firstNonEmpty(nodeLabel(*el), l))
			}
		}
		// nothing found under the point: what the agent saw there
		if el == nil && isOutwardLabel(str(expect["label"])) {
			return nil, oerr("needs_approval", "%s", str(expect["label"]))
		}
	}
	return el, nil
}

// stillThere: a node with the same label and about the same bounds (±12 px) as the one the agent saw.
func stillThere(nodes []pbNode, e map[string]any) bool {
	lab := str(e["label"])
	bb, _ := e["b"].([]any)
	if len(bb) != 4 {
		return false
	}
	var want [4]int
	for i := range want {
		want[i] = int(num(bb[i], -1))
	}
	for _, n := range nodes {
		if lab != "" && nodeLabel(n) != lab {
			continue
		}
		ok := true
		for i := 0; i < 4; i++ {
			if d := n.B[i] - want[i]; d > 12 || d < -12 {
				ok = false
			}
		}
		if ok {
			return true
		}
	}
	return false
}

func (v *drive) guardInput(t *opTiming, password bool) error {
	nodes, pkg, err := v.fresh(t)
	if err != nil {
		return err
	}
	if why := sensitiveScreen(nodes, pkg); why != "" {
		return oerr("sensitive_screen", "this is %s: the user finishes it on the phone", why)
	}
	if password {
		for _, n := range nodes {
			if n.Focus && n.Password {
				return oerr("sensitive_screen", "a password field has the focus: the user types it")
			}
		}
	}
	return nil
}

// ---------------------------------------------------------------- scrolling (never taps)

// scrollBox: the scrollable container to scroll (the largest one on screen that fits the direction), else the
// screen's middle band.
func scrollBox(nodes []pbNode, w, h int, horizontal bool) [4]int {
	best := [4]int{0, h / 6, w, h * 5 / 6}
	area := 0
	for _, n := range nodes {
		if !n.Scroll {
			continue
		}
		bw, bh := n.B[2]-n.B[0], n.B[3]-n.B[1]
		if bw < 100 || bh < 100 || (horizontal && bw < bh/3) {
			continue
		}
		if a := bw * bh; a > area {
			best, area = n.B, a
		}
	}
	return best
}

// scroll: move the content `dir` (down = show what is below) by `amount` of the container: a drag with a hold at
// the end (no fling: the content moves by the finger's distance), or a fast fling with fling:true.
func (v *drive) scroll(t *opTiming, dir string, amount float64, fling bool, at *pt) error {
	nodes, _, err := v.fresh(t)
	if err != nil {
		return err
	}
	w, h := v.screen()
	horizontal := dir == "left" || dir == "right"
	box := scrollBox(nodes, w, h, horizontal)
	cx, cy := (box[0]+box[2])/2, (box[1]+box[3])/2
	if at != nil {
		cx, cy = at.X, at.Y
	}
	amount = max(0.1, min(0.9, amount))
	bw, bh := float64(box[2]-box[0]), float64(box[3]-box[1])
	var a, b pt
	switch dir {
	case "down": // content up: the finger goes up
		d := int(bh * amount / 2)
		a, b = pt{cx, cy + d}, pt{cx, cy - d}
	case "up":
		d := int(bh * amount / 2)
		a, b = pt{cx, cy - d}, pt{cx, cy + d}
	case "right": // show what is to the right: the finger goes left
		d := int(bw * amount / 2)
		a, b = pt{cx + d, cy}, pt{cx - d, cy}
	case "left":
		d := int(bw * amount / 2)
		a, b = pt{cx - d, cy}, pt{cx + d, cy}
	default:
		return oerr("bad_args", "dir: up, down, left or right")
	}
	clampPt := func(p pt) pt { return pt{max(1, min(w-2, p.X)), max(1, min(h-2, p.Y))} }
	a, b = clampPt(a), clampPt(b)
	if fling {
		return v.drag(t, a, b, 100, 0)
	}
	return v.drag(t, a, b, 260, 160)
}

func matchText(n pbNode, q string) bool {
	q = strings.ToLower(strings.TrimSpace(q))
	if q == "" {
		return false
	}
	for _, s := range []string{n.Text, n.Desc, n.Hint} {
		if s != "" && strings.Contains(strings.ToLower(s), q) {
			return true
		}
	}
	return false
}

// scrollTo: scroll until a node with `text` is fully on screen (at most max scrolls), or to the top/bottom
// (text ""; until nothing moves). Never taps.
func (v *drive) scrollTo(t *opTiming, text, dir string, maxN int) (map[string]any, error) {
	if dir == "" {
		dir = "down"
	}
	maxN = max(1, min(25, maxN))
	w, h := v.screen()
	prev := ""
	for i := 0; i <= maxN; i++ {
		nodes, _, err := v.read(t, 0)
		if err != nil {
			return nil, err
		}
		if text != "" {
			for _, n := range nodes {
				// fully on screen, below the status bar and above the navigation bar
				if matchText(n, text) && n.B[1] >= h/30 && n.B[3] <= h-h/30 && n.B[0] >= 0 && n.B[2] <= w {
					return map[string]any{"found": map[string]any{"label": nodeLabel(n), "x": (n.B[0] + n.B[2]) / 2, "y": (n.B[1] + n.B[3]) / 2, "b": n.B}, "scrolls": i}, nil
				}
			}
		}
		sig := sigOf(nodes)
		if sig == prev {
			if text == "" {
				return map[string]any{"end": true, "scrolls": i - 1}, nil
			}
			return nil, oerr("not_found", "\"%.60s\" is not on this screen: scrolled %s to the end (%d scrolls)", text, dir, i-1)
		}
		prev = sig
		if i == maxN {
			break
		}
		if err := v.scroll(t, dir, 0.6, text == "", nil); err != nil {
			return nil, err
		}
		time.Sleep(250 * time.Millisecond)
	}
	if text == "" {
		return map[string]any{"end": false, "scrolls": maxN}, nil
	}
	return nil, oerr("not_found", "\"%.60s\" did not come into view after %d scrolls %s", text, maxN, dir)
}

// ---------------------------------------------------------------- typing (focuses the field itself)

var reSearchy = regexp.MustCompile(`(?i)search|query|find|\bq\b|SearchView|search_src_text`)

func isSearchy(n *pbNode) bool {
	return n != nil && reSearchy.MatchString(n.ID+" "+n.Hint+" "+n.Desc+" "+n.Cls)
}

func focused(nodes []pbNode) *pbNode {
	for i := range nodes {
		if nodes[i].Focus && (nodes[i].Edit || nodes[i].Click) {
			return &nodes[i]
		}
	}
	return nil
}

// pickField: the field to type into when nothing has the focus: a search field first, else the top-most field.
func pickField(nodes []pbNode) *pbNode {
	var best *pbNode
	for i := range nodes {
		n := &nodes[i]
		if !n.Edit || !n.Enabled || n.Password {
			continue
		}
		if best == nil || (isSearchy(n) && !isSearchy(best)) || (isSearchy(n) == isSearchy(best) && n.B[1] < best.B[1]) {
			best = n
		}
	}
	return best
}

// typeInto: focus the field (at x, y; else the focused one; else pickField; a search *button* opens its field),
// replace its text (replace: "auto" = search fields only, true, false), type, then Enter, then hide the keyboard
// (hideKb: the default since b16; keep_keyboard turns it off). b23 (pb_ready.go): right after a tap / open the screen
// settles first; the focus must be on the target field and the keyboard up before the first character; the field is
// read back and typed again when characters were lost.
func (v *drive) typeInto(t *opTiming, text string, at *pt, replace string, enter, hideKb bool) (map[string]any, error) {
	changed := v.inputRecent()
	if changed {
		v.settle(t, 1200*time.Millisecond) // a search bar tapped just before may still be opening its screen
	}
	nodes, _, err := v.fresh(t)
	if err != nil {
		return nil, err
	}
	var before *pbNode
	if f := focused(nodes); f != nil {
		c := *f
		before = &c
	}
	tapped := false
	if at != nil {
		if err := v.tap(t, at.X, at.Y, 0); err != nil {
			return nil, err
		}
		tapped = true
	} else if before == nil {
		field := pickField(nodes)
		if field == nil {
			// a search icon/button that opens the field (Blinkit, Zepto: a tappable bar that is not an EditText yet)
			for i := range nodes {
				if nodes[i].Click && isSearchy(&nodes[i]) {
					field = &nodes[i]
					break
				}
			}
		}
		if field == nil {
			return nil, oerr("no_focused_field", "no text field on this screen (give target, or tap the field first)")
		}
		if err := v.tap(t, (field.B[0]+field.B[2])/2, (field.B[1]+field.B[3])/2, 0); err != nil {
			return nil, err
		}
		tapped = true
	}
	f, _, err := v.waitFocus(t, nodes, at, before, tapped)
	if err != nil {
		return nil, err
	}
	if err := v.guardInput(t, true); err != nil {
		return nil, err
	}
	ime := v.waitIME(t, changed || tapped)
	rep := replace == "true" || (replace != "false" && isSearchy(f))
	rep = rep && fieldValue(*f) != ""
	want := text
	if !rep {
		want = fieldValue(*f) + text
	}
	if rep {
		if err := v.selectAllDelete(t); err != nil {
			return nil, err
		}
	}
	verified, retyped, holds := false, 0, ""
	if text != "" {
		if err := v.typeText(t, text); err != nil {
			return nil, err
		}
		if verified, retyped, holds, err = v.verifyTyped(t, f, want); err != nil {
			return nil, err
		}
	}
	if enter {
		time.Sleep(120 * time.Millisecond)
		if err := v.key(t, "enter"); err != nil {
			return nil, err
		}
	}
	// the keyboard goes away by default, so what comes next (results, the chat) gets the whole screen:
	// "hidden" (Back pressed), "down" (it was not up: Enter closed it), "kept" (keep_keyboard)
	kb := "kept"
	if hideKb {
		time.Sleep(150 * time.Millisecond)
		kb = "down"
		if hid, _ := v.hideKeyboard(t); hid {
			kb = "hidden"
		}
	}
	res := map[string]any{"field": map[string]any{"label": firstNonEmpty(f.Hint, f.Desc, shortID(f.ID)), "b": f.B}, "replaced": rep, "keyboardHidden": kb != "kept", "keyboard": kb,
		"ime": ime, "verified": verified, "retyped": retyped}
	if text != "" && !verified && holds != "" {
		res["holds"] = clipS(holds, 120)
	}
	return res, nil
}

func shortID(id string) string {
	if i := strings.Index(id, ":id/"); i >= 0 {
		return id[i+4:]
	}
	return id
}

// ---------------------------------------------------------------- direct routes

// openApp: the launcher activity (scrcpy START_APP when it runs, else monkey), or a link inside that app only.
func (v *drive) openApp(t *opTiming, pkg, url string) error {
	t0 := time.Now()
	defer t.add("shell", t0)
	defer v.d.changed()
	if !rePkg.MatchString(pkg) {
		return oerr("bad_args", "pkg: a package name")
	}
	if url != "" {
		if !reAppURL.MatchString(url) {
			return oerr("bad_args", "url: an https:// (or http://) link, opened in that app only")
		}
		out, err := v.d.sh("am start -W -a android.intent.action.VIEW -d "+devQuote(url)+" -p "+pkg+" 2>&1", 20*time.Second)
		if err != nil {
			return err
		}
		if regexp.MustCompile(`(?i)Error|unable to resolve|No Activity`).MatchString(out) {
			return oerr("not_found", "%s does not open that link (no matching link in the app)", pkg)
		}
		return nil
	}
	if m := v.control(); m != nil {
		if err := m.send(scStartAppMsg(pkg)); err == nil {
			for i := 0; i < 10; i++ {
				time.Sleep(200 * time.Millisecond)
				if fg, _, _ := v.d.foreground(); fg == pkg {
					return nil
				}
			}
		}
	}
	return v.d.openApp(pkg)
}

var reAppURL = regexp.MustCompile(`^https?://[A-Za-z0-9.-]+(:\d+)?(/[^\s'"\\]*)?$`)

var reRootTask = regexp.MustCompile(`(?m)^RootTask id=(\d+)`)
var reTaskPkg = regexp.MustCompile(`(?m)^\s+taskId=(\d+): ([\w.]+)/`)

// tasksOf: the root task ids that hold `pkg`'s activities (`am stack list`).
func tasksOf(out, pkg string) []string {
	var ids []string
	secs := regexp.MustCompile(`(?m)^RootTask `).Split(out, -1)
	for _, s := range secs {
		m := reRootTask.FindStringSubmatch("RootTask " + s)
		if m == nil {
			continue
		}
		for _, t := range reTaskPkg.FindAllStringSubmatch(s, -1) {
			if t[2] == pkg {
				ids = append(ids, m[1])
				break
			}
		}
	}
	return ids
}

var reRecent = regexp.MustCompile(`Recent #\d+: Task\{\w+ #(\d+) type=(\w+) (?:A=\d+:([\w.]+)|I=([\w.]+)/)`)

// recentsOf: the Recents task ids of `pkg` (`dumpsys activity recents`; not home tasks; an exact package, so
// com.android.settings.FallbackHome is not com.android.settings).
func recentsOf(out, pkg string) []string {
	var ids []string
	for _, m := range reRecent.FindAllStringSubmatch(out, -1) {
		if m[2] == "home" {
			continue
		}
		if m[3] == pkg || m[4] == pkg {
			ids = append(ids, m[1])
		}
	}
	return ids
}

// closeApp: its Recents cards and tasks (am stack remove takes a running root task or a Recents task id), then the
// process (am force-stop).
func (v *drive) closeApp(t *opTiming, pkg string) (map[string]any, error) {
	t0 := time.Now()
	defer t.add("shell", t0)
	defer v.d.changed()
	if !rePkg.MatchString(pkg) {
		return nil, oerr("bad_args", "pkg: a package name")
	}
	list, _ := v.d.sh("am stack list 2>&1; dumpsys activity recents", 15*time.Second)
	ids := map[string]bool{}
	for _, id := range append(tasksOf(list, pkg), recentsOf(list, pkg)...) {
		ids[id] = true
	}
	removed := 0
	var note string
	for id := range ids {
		out, _ := v.d.sh("am stack remove "+id+" 2>&1", 10*time.Second)
		if strings.TrimSpace(out) == "" {
			removed++
		} else {
			note = firstLine(out)
		}
	}
	if _, err := v.d.sh("am force-stop "+pkg, 15*time.Second); err != nil {
		return nil, err
	}
	left, _ := v.d.sh("dumpsys activity recents", 10*time.Second)
	res := map[string]any{"stopped": true, "removedTasks": removed, "inRecents": len(recentsOf(left, pkg)) > 0}
	if note != "" {
		res["note"] = note
	}
	return res, nil
}

// settingsPages: device_settings_page names → Settings intents (no security, lock, account, developer or
// accessibility pages).
var settingsPages = map[string]string{
	"wifi": "android.settings.WIFI_SETTINGS", "bluetooth": "android.settings.BLUETOOTH_SETTINGS", "display": "android.settings.DISPLAY_SETTINGS",
	"sound": "android.settings.SOUND_SETTINGS", "battery": "android.intent.action.POWER_USAGE_SUMMARY", "location": "android.settings.LOCATION_SOURCE_SETTINGS",
	"apps": "android.settings.MANAGE_APPLICATIONS_SETTINGS", "app": "android.settings.APPLICATION_DETAILS_SETTINGS", "app_notifications": "android.settings.APP_NOTIFICATION_SETTINGS",
	"notifications": "android.settings.NOTIFICATION_SETTINGS", "date": "android.settings.DATE_SETTINGS", "language": "android.settings.LOCALE_SETTINGS",
	"storage": "android.settings.INTERNAL_STORAGE_SETTINGS", "data_usage": "android.settings.DATA_USAGE_SETTINGS", "network": "android.settings.WIRELESS_SETTINGS",
	"airplane": "android.settings.AIRPLANE_MODE_SETTINGS", "nfc": "android.settings.NFC_SETTINGS", "settings": "android.settings.SETTINGS",
	"default_apps": "android.settings.MANAGE_DEFAULT_APPS_SETTINGS", "night_light": "android.settings.NIGHT_DISPLAY_SETTINGS", "dnd": "android.settings.ZEN_MODE_PRIORITY_SETTINGS",
	"cast": "android.settings.CAST_SETTINGS", "mobile_data": "android.settings.DATA_ROAMING_SETTINGS", "hotspot": "android.settings.TETHER_SETTINGS",
}

func settingsPageNames() []string {
	var n []string
	for k := range settingsPages {
		n = append(n, k)
	}
	sort.Strings(n)
	return n
}

var reStartedActivity = regexp.MustCompile(`(?m)^Activity: ([\w.]+)/`)

// settingsPage: `am start -W` the page's intent, then check what is in front. Not the Settings app: once more with
// FLAG_ACTIVITY_NEW_TASK|CLEAR_TOP (an older Settings task may be brought to the front instead, or the start may be
// dropped), then an honest error naming what is in front.
func (v *drive) settingsPage(t *opTiming, name, pkg string) (map[string]any, error) {
	t0 := time.Now()
	defer t.add("shell", t0)
	defer v.d.changed()
	act, ok := settingsPages[strings.ToLower(strings.TrimSpace(name))]
	if !ok {
		return nil, oerr("bad_args", "no settings page %q (pages: %s)", name, strings.Join(settingsPageNames(), ", "))
	}
	intent := "-a " + act
	switch name {
	case "app":
		if !rePkg.MatchString(pkg) {
			return nil, oerr("bad_args", "the app page needs pkg")
		}
		intent += " -d package:" + pkg
	case "app_notifications":
		if !rePkg.MatchString(pkg) {
			return nil, oerr("bad_args", "the app_notifications page needs pkg")
		}
		intent += " --es android.provider.extra.APP_PACKAGE " + pkg
	}
	fg := ""
	for i, flags := range []string{"", " -f 0x14000000"} { // 0x14000000 = FLAG_ACTIVITY_NEW_TASK | FLAG_ACTIVITY_CLEAR_TOP
		out, err := v.d.sh("am start -W"+flags+" "+intent+" 2>&1", 15*time.Second)
		if err != nil {
			return nil, err
		}
		if regexp.MustCompile(`(?i)Error|unable to resolve`).MatchString(out) {
			return nil, oerr("not_found", "this phone has no %s settings page", name)
		}
		want := "com.android.settings"
		if m := reStartedActivity.FindStringSubmatch(out); m != nil {
			want = m[1]
		}
		for k := 0; k < 8; k++ {
			p, a, _ := v.d.foreground()
			fg = firstNonEmpty(a, p)
			if p == want || (p != "" && strings.Contains(p, "settings") && want == "com.android.settings") {
				return map[string]any{"foreground": p, "activity": a, "retried": i > 0}, nil
			}
			time.Sleep(250 * time.Millisecond)
		}
		v.b.log.Printf("settings page %s: %s in front after am start%s", name, firstNonEmpty(fg, "nothing"), flags)
	}
	return nil, oerr("not_in_front", "the %s settings page did not come to the front (in front: %s); open it on the phone, or device_screenshot to see what is there", name, firstNonEmpty(fg, "unknown"))
}

// safeSettings: what device_setting may read and write: {namespace, check(value)}. Nothing about adb, the lock,
// accounts, installs or developer options.
type safeSetting struct {
	ns    string
	valid func(string) bool
	hint  string
}

func intIn(lo, hi int) func(string) bool {
	return func(s string) bool { n, err := strconv.Atoi(s); return err == nil && n >= lo && n <= hi }
}

var safeSettings = map[string]safeSetting{
	"screen_off_timeout":      {"system", intIn(10000, 1800000), "milliseconds, 10000–1800000 (a work policy may cap it)"},
	"screen_brightness":       {"system", intIn(0, 255), "0–255"},
	"screen_brightness_mode":  {"system", intIn(0, 1), "0 manual, 1 adaptive"},
	"accelerometer_rotation":  {"system", intIn(0, 1), "0 or 1 (auto-rotate)"},
	"haptic_feedback_enabled": {"system", intIn(0, 1), "0 or 1"},
	"font_scale": {"system", func(s string) bool {
		f, err := strconv.ParseFloat(s, 64)
		return err == nil && f >= 0.85 && f <= 2
	}, "0.85–2.0"},
}

var reUnsafeSetting = regexp.MustCompile(`(?i)adb|lock|password|pin|pattern|account|develop|install|verifier|usb|debug|secure|credential|accessib|device_admin|vpn|biometric|face|finger`)

func (v *drive) setting(t *opTiming, op, key, value string) (map[string]any, error) {
	t0 := time.Now()
	defer t.add("shell", t0)
	key = strings.TrimSpace(key)
	s, ok := safeSettings[key]
	if !ok {
		why := "not on the list"
		if reUnsafeSetting.MatchString(key) {
			why = "security-related: never changed by Kriya"
		}
		names := make([]string, 0, len(safeSettings))
		for k := range safeSettings {
			names = append(names, k)
		}
		sort.Strings(names)
		return nil, oerr("bad_args", "setting %q is %s (settings: %s, keep_awake)", key, why, strings.Join(names, ", "))
	}
	if op == "set" {
		if !s.valid(strings.TrimSpace(value)) {
			return nil, oerr("bad_args", "%s: %s", key, s.hint)
		}
		if _, err := v.d.sh(fmt.Sprintf("settings put %s %s %s", s.ns, key, strings.TrimSpace(value)), 10*time.Second); err != nil {
			return nil, err
		}
	}
	out, err := v.d.sh(fmt.Sprintf("settings get %s %s", s.ns, key), 10*time.Second)
	if err != nil {
		return nil, err
	}
	got := strings.TrimSpace(out)
	res := map[string]any{"key": key, "value": got}
	if op == "set" && got != strings.TrimSpace(value) {
		res["note"] = "the phone kept " + got + " (a policy on the phone may cap or block it)"
	}
	return res, nil
}

// ---------------------------------------------------------------- app labels (scrcpy's app list)

var reAppRow = regexp.MustCompile(`(?m)^\s*([*-])\s+(.+?)\s{2,}([A-Za-z][\w]*(?:\.[\w]+)+)\s*$`)

var reAppName = regexp.MustCompile(`^\s*[*-] (.+?)\s*$`)
var reAppPkgLine = regexp.MustCompile(`^\s+([A-Za-z][\w]*(?:\.[\w]+)+)\s*$`)

// parseAppList: scrcpy's `list_apps=true` output: " * Settings                      com.android.settings"; a name
// of 30+ characters puts the package on the next line.
func parseAppList(out string) map[string]string {
	m := map[string]string{}
	pending := ""
	for _, l := range strings.Split(strings.ReplaceAll(out, "\r", ""), "\n") {
		if r := reAppRow.FindStringSubmatch(l); r != nil {
			m[r[3]] = strings.TrimSpace(r[2])
			pending = ""
			continue
		}
		if pending != "" {
			if r := reAppPkgLine.FindStringSubmatch(l); r != nil {
				m[r[1]] = pending
			}
			pending = ""
			continue
		}
		if r := reAppName.FindStringSubmatch(l); r != nil {
			pending = r[1]
		}
	}
	return m
}

// labels: package → launcher label, cached 10 minutes (scrcpy's server lists them from PackageManager).
func (b *bridge) labels(d *phoneDev) map[string]string {
	d.mu.Lock()
	if d.labelMap != nil && time.Since(d.labelAt) < 10*time.Minute {
		m := d.labelMap
		d.mu.Unlock()
		return m
	}
	d.mu.Unlock()
	if b.cfg.NoScrcpy {
		return nil
	}
	size, _ := d.sh("stat -c %s "+scrcpyRemote+" 2>/dev/null", 10*time.Second)
	if strings.TrimSpace(size) != fmt.Sprint(len(scrcpyJar)) {
		_, _ = d.sh("rm -f "+scrcpyRemote, 10*time.Second)
		if err := d.adb.Push(d.serial, scrcpyJar, scrcpyRemote, 0o644); err != nil {
			return nil
		}
		_, _ = d.sh("chmod 0444 "+scrcpyRemote, 10*time.Second)
	}
	out, err := d.sh("CLASSPATH="+scrcpyRemote+" app_process / com.genymobile.scrcpy.Server "+scrcpyVersion+" list_apps=true log_level=info 2>&1", 40*time.Second)
	if err != nil {
		return nil
	}
	m := parseAppList(out)
	if len(m) == 0 {
		return nil
	}
	d.mu.Lock()
	d.labelMap, d.labelAt = m, time.Now()
	d.mu.Unlock()
	return m
}

// resolveApp: a package for "Blinkit", "zepto", "com.whatsapp": the package, the launcher label (exact, then a
// word), then the package's words.
func resolveApp(name string, apps []pbApp) (string, bool) {
	n := strings.TrimSpace(name)
	l := strings.ToLower(n)
	for _, a := range apps {
		if a.Pkg == n {
			return a.Pkg, true
		}
	}
	for _, a := range apps {
		if a.Launchable && a.Label != "" && strings.ToLower(a.Label) == l {
			return a.Pkg, true
		}
	}
	words := strings.FieldsFunc(l, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
	best, score := "", 0
	for _, a := range apps {
		if !a.Launchable {
			continue
		}
		s := 0
		lw := strings.FieldsFunc(strings.ToLower(a.Label), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
		for _, w := range words {
			if w == "app" || w == "the" || w == "google" {
				continue
			}
			for _, x := range lw {
				if x == w || (len(w) >= 4 && strings.HasPrefix(x, w)) {
					s += 3
				}
			}
			for _, p := range strings.Split(strings.ToLower(a.Pkg), ".") {
				if p == w || (len(w) >= 4 && strings.HasPrefix(p, w)) {
					s += 2
				}
			}
		}
		if s > 0 && !a.System {
			s++
		}
		if s > score {
			best, score = a.Pkg, s
		}
	}
	return best, best != ""
}

// ---------------------------------------------------------------- transport

// transportOf: how the bridge reaches the phone: usb, lan or tailscale (100.64.0.0/10).
func transportOf(serial string) string {
	host := serial
	if i := strings.LastIndex(serial, ":"); i > 0 {
		host = strings.Trim(serial[:i], "[]")
	}
	if strings.Contains(serial, "._adb-tls-connect") {
		return "lan"
	}
	ip := net.ParseIP(host)
	if ip == nil {
		if !strings.Contains(serial, ":") {
			return "usb"
		}
		return "lan"
	}
	if _, ts, _ := net.ParseCIDR("100.64.0.0/10"); ts.Contains(ip) {
		return "tailscale"
	}
	return "lan"
}

func isTailscaleAddr(a string) bool { return transportOf(a) == "tailscale" }

// tailscalePing: "direct" (with the endpoint) or "DERP(<region>)", from `tailscale ping -c 1`.
func tailscalePing(ip string) string {
	bin, err := exec.LookPath("tailscale")
	if err != nil {
		return "unknown (no tailscale CLI)"
	}
	cmd := exec.Command(bin, "ping", "-c", "1", "--timeout", "5s", ip)
	out, _ := cmd.CombinedOutput()
	return parseTailscalePing(string(out))
}

func parseTailscalePing(out string) string {
	if m := regexp.MustCompile(`via (DERP\([^)]*\))`).FindStringSubmatch(out); m != nil {
		return m[1] + " (relayed: slow)"
	}
	if m := regexp.MustCompile(`via ([0-9a-fA-F.:\[\]]+:\d+) in ([\d.]+ms)`).FindStringSubmatch(out); m != nil {
		return "direct " + m[1] + " " + m[2]
	}
	return "unknown"
}

// ---------------------------------------------------------------- the ops

func asPt(a map[string]any) *pt {
	if a["x"] == nil || a["y"] == nil {
		return nil
	}
	x, y := int(num(a["x"], -1)), int(num(a["y"], -1))
	if x < 0 || y < 0 {
		return nil
	}
	return &pt{x, y}
}

func boolArg(v any) bool { b, _ := v.(bool); return b }

// step runs one act step. Its result (or nil) and an error that stops the batch.
func (v *drive) step(t *opTiming, s map[string]any, approved bool) (map[string]any, error) {
	op := str(s["op"])
	switch op {
	case "tap", "long_press":
		p := asPt(s)
		if p == nil && str(s["text"]) == "" {
			return nil, oerr("bad_args", "tap: x, y (screen pixels) or text")
		}
		exp, _ := s["expect"].(map[string]any)
		if q := str(s["text"]); q != "" {
			// b23: a tap by text is found on the screen as it is now (x, y from an older read are ignored)
			n, err := v.findText(t, q)
			if err != nil {
				return nil, err
			}
			p, exp = &pt{(n.B[0] + n.B[2]) / 2, (n.B[1] + n.B[3]) / 2}, nil
		}
		el, err := v.guardTap(t, p.X, p.Y, approved, exp)
		if err != nil {
			return nil, err
		}
		hold := 0
		if op == "long_press" || boolArg(s["long"]) {
			hold = int(max(400, min(5000, num(s["ms"], 700))))
		}
		if err := v.tap(t, p.X, p.Y, hold); err != nil {
			return nil, err
		}
		r := map[string]any{"x": p.X, "y": p.Y}
		if el != nil {
			r["label"] = nodeLabel(*el)
		}
		return r, nil
	case "swipe":
		if err := v.guardInput(t, false); err != nil {
			return nil, err
		}
		a := pt{int(num(s["x1"], 0)), int(num(s["y1"], 0))}
		b := pt{int(num(s["x2"], 0)), int(num(s["y2"], 0))}
		return map[string]any{}, v.drag(t, a, b, int(max(50, min(5000, num(s["ms"], 300)))), int(max(0, min(2000, num(s["hold"], 0)))))
	case "scroll":
		if err := v.guardInput(t, false); err != nil {
			return nil, err
		}
		n := int(max(1, min(20, num(s["times"], 1))))
		for i := 0; i < n; i++ {
			if w := num(s["wheel"], 0); w != 0 {
				ww, hh := v.screen()
				p := asPt(s)
				if p == nil {
					p = &pt{ww / 2, hh / 2}
				}
				dy := -w
				if str(s["dir"]) == "up" {
					dy = w
				}
				if err := v.wheel(t, p.X, p.Y, 0, dy); err != nil {
					return nil, err
				}
			} else if err := v.scroll(t, str(s["dir"]), num(s["amount"], 0.6), boolArg(s["fling"]), asPt(s)); err != nil {
				return nil, err
			}
			if i+1 < n {
				time.Sleep(200 * time.Millisecond)
			}
		}
		return map[string]any{}, nil
	case "scroll_to":
		if err := v.guardInput(t, false); err != nil {
			return nil, err
		}
		dir := str(s["dir"])
		if boolArg(s["top"]) {
			dir = "up"
		}
		return v.scrollTo(t, str(s["text"]), dir, int(num(s["max"], 8)))
	case "key":
		k := str(s["key"])
		if k == "enter" || k == "delete" {
			if err := v.guardInput(t, true); err != nil {
				return nil, err
			}
		}
		return map[string]any{}, v.key(t, k)
	case "home", "back":
		return map[string]any{}, v.key(t, op)
	case "text":
		if err := v.guardInput(t, true); err != nil {
			return nil, err
		}
		txt := str(s["text"])
		if len(txt) > 4000 {
			return nil, oerr("bad_args", "text: at most 4000 characters")
		}
		rep := "auto"
		switch s["replace"] {
		case true:
			rep = "true"
		case false:
			rep = "false"
		}
		// the keyboard is hidden after typing unless keep_keyboard (an explicit hide_keyboard:false, from a tool before
		// b16, keeps it too)
		hide := !boolArg(s["keep_keyboard"])
		if h, ok := s["hide_keyboard"].(bool); ok && !h {
			hide = false
		}
		return v.typeInto(t, txt, asPt(s), rep, boolArg(s["enter"]), hide)
	case "hide_keyboard":
		hid, err := v.hideKeyboard(t)
		return map[string]any{"hidden": hid}, err
	case "open":
		// b23: done when the app is really in front (drawn), not after a fixed wait
		return v.openAndWait(t, str(s["pkg"]), str(s["url"]))
	case "close":
		return v.closeApp(t, str(s["pkg"]))
	case "wait":
		time.Sleep(time.Duration(max(0, min(10000, num(s["ms"], 1000)))) * time.Millisecond)
		v.d.changed()
		return map[string]any{}, nil
	case "wait_for":
		q := str(s["text"])
		until := time.Now().Add(time.Duration(max(200, min(8000, num(s["ms"], 3000)))) * time.Millisecond)
		for {
			nodes, _, err := v.read(t, 0)
			if err != nil {
				return nil, err
			}
			for _, n := range nodes {
				if matchText(n, q) {
					return map[string]any{"found": nodeLabel(n)}, nil
				}
			}
			if time.Now().After(until) {
				return nil, oerr("not_found", "\"%.60s\" did not appear", q)
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
	return nil, oerr("bad_args", "unknown step %.30q", op)
}

// slowRead: a UI read at least this slow ends settle after one read (0: always compare two reads).
var slowRead = 600 * time.Millisecond

// settle: wait (≤ cap) until two reads in a row show the same screen; returns the last read.
func (v *drive) settle(t *opTiming, cap time.Duration) ([]pbNode, string, error) {
	end := time.Now().Add(cap)
	r0 := time.Now()
	nodes, pkg, err := v.read(t, 0)
	if err == nil && slowRead > 0 && time.Since(r0) >= slowRead {
		// b20 (item 86 d): on a slow link (Tailscale through DERP) one read takes seconds, so the screen has settled
		// by the time it arrives; a second read only doubles the step's time
		return nodes, pkg, err
	}
	for err == nil && time.Now().Before(end) {
		time.Sleep(150 * time.Millisecond)
		n2, p2, e2 := v.read(t, 0)
		if e2 != nil {
			break
		}
		same := sigOf(n2) == sigOf(nodes)
		nodes, pkg = n2, p2
		if same {
			break
		}
	}
	return nodes, pkg, err
}

// observe: the screen for the agent after acting: nodes (cleaned), the app, the screen size.
func (v *drive) observe(t *opTiming, settleCap time.Duration) (map[string]any, error) {
	nodes, pkg, err := v.settle(t, settleCap)
	if err != nil {
		return nil, err
	}
	w, h := v.screen()
	res := map[string]any{"pkg": pkg, "screen": map[string]any{"w": w, "h": h}, "nodes": nodes}
	if why := sensitiveScreen(nodes, pkg); why != "" {
		res["nodes"] = []pbNode{}
		res["sensitive"] = why
		v.b.sendStatus(map[string]any{"sensitive": true})
	}
	return res, nil
}

// act: the batch. Steps run in order; the first failure stops it. One fresh observation at the end (observe:false
// skips it).
func (b *bridge) act(d *phoneDev, a map[string]any, t *opTiming) (any, error) {
	steps, _ := a["steps"].([]any)
	if len(steps) == 0 || len(steps) > 30 {
		return nil, oerr("bad_args", "steps: 1 to 30")
	}
	v := b.engage(d, a)
	if err := v.awake(t); err != nil {
		return nil, err
	}
	approved := a["approved"] == true
	var done []map[string]any
	var failed map[string]any
	for i, raw := range steps {
		s, _ := raw.(map[string]any)
		if s == nil {
			failed = map[string]any{"i": i, "code": "bad_args", "message": "a step is an object"}
			break
		}
		t0 := time.Now()
		r, err := v.step(t, s, approved)
		if r == nil {
			r = map[string]any{}
		}
		r["op"], r["ms"] = str(s["op"]), time.Since(t0).Milliseconds()
		if err != nil {
			code, msg := "internal", err.Error()
			var oe *opError
			if errors.As(err, &oe) {
				code, msg = oe.Code, oe.Msg
			}
			failed = map[string]any{"i": i, "op": str(s["op"]), "code": code, "message": firstLine(msg)}
			break
		}
		done = append(done, r)
		if i+1 < len(steps) && str(s["op"]) != "wait" {
			time.Sleep(time.Duration(max(0, min(3000, num(s["settle_ms"], 250)))) * time.Millisecond)
		}
	}
	res := map[string]any{"steps": done}
	if failed != nil {
		res["failed"] = failed
	}
	if a["observe"] != false {
		obs, err := v.observe(t, time.Duration(max(0, min(4000, num(a["settle_ms"], 1200))))*time.Millisecond)
		if err == nil {
			for k, x := range obs {
				res[k] = x
			}
		} else {
			res["observeError"] = firstLine(err.Error())
		}
	}
	return res, nil
}

// fastScreenshot: a JPEG from u2 at `scale` (default 0.5). FLAG_SECURE answers secure_screen.
func (b *bridge) fastScreenshot(d *phoneDev, a map[string]any, t *opTiming) (any, error) {
	v := b.engage(d, a)
	if err := v.awake(t); err != nil {
		return nil, err
	}
	t0 := time.Now()
	sec := d.secure()
	t.add("secure", t0)
	if sec {
		return nil, oerr("secure_screen", "the app in front blocks screenshots (FLAG_SECURE)")
	}
	scale := max(0.1, min(1, num(a["scale"], 0.5)))
	q := int(max(30, min(95, num(a["quality"], 70))))
	if u := v.ui(); u != nil {
		t1 := time.Now()
		j, err := u.screenshot(scale, q)
		t.add("shot", t1)
		if err == nil {
			w, h := v.screen()
			if t != nil {
				t.Src = "u2"
			}
			return map[string]any{"jpeg": base64.StdEncoding.EncodeToString(j), "scale": scale, "w": int(float64(w) * scale), "h": int(float64(h) * scale), "screen": map[string]any{"w": w, "h": h}}, nil
		}
	}
	// fallback: screencap PNG, scaled
	t1 := time.Now()
	w, _ := v.screen()
	r, err := d.screenshot(int(float64(w) * scale))
	t.add("shot", t1)
	return r, err
}

func (b *bridge) powerOp(d *phoneDev) map[string]any {
	p := d.power(true)
	res := map[string]any{"screen": p.Screen, "locked": p.Locked, "line": p.Line, "keepAwakeSetting": b.keepAwakeOn()}
	b.mu.Lock()
	v := b.drv
	tr := b.transport
	b.mu.Unlock()
	if v != nil && !v.ended {
		res["session"] = v.state()
	} else {
		res["session"] = map[string]any{"keepAwake": "idle (starts with the next step)", "ui": "u2 (starts with the next read)"}
	}
	if tr != nil {
		res["transport"] = tr
	}
	res["kb"] = d.keyboardShown()
	res["awake"] = b.awakeInfo() // pb_awake.go
	return res
}

// driveOp: the ops of this file. Called with opMu held and the phone connected.
func (b *bridge) driveOp(d *phoneDev, op string, a map[string]any, t *opTiming) (any, bool, error) {
	switch op {
	case "act":
		r, err := b.act(d, a, t)
		return r, true, err
	case "action": // pb_actions.go (item 81)
		r, err := b.action(d, a, t)
		return r, true, err
	case "power_state":
		return b.powerOp(d), true, nil
	case "timings":
		return b.timings.summary(), true, nil
	case "close_app":
		v := b.engage(d, a)
		r, err := v.closeApp(t, str(a["pkg"]))
		return r, true, err
	case "settings_page":
		v := b.engage(d, a)
		if err := v.awake(t); err != nil {
			return nil, true, err
		}
		r, err := v.settingsPage(t, str(a["name"]), str(a["pkg"]))
		return r, true, err
	case "setting":
		if str(a["key"]) == "keep_awake" {
			if str(a["op"]) == "set" {
				on := strings.ToLower(strings.TrimSpace(str(a["value"])))
				val := on == "on" || on == "true" || on == "1"
				if !val && on != "off" && on != "false" && on != "0" {
					return nil, true, oerr("bad_args", "keep_awake: on or off")
				}
				b.mu.Lock()
				b.cfg.KeepAwake = &val
				b.mu.Unlock()
				b.saveCfg()
				if !val {
					b.mu.Lock()
					v := b.drv
					b.mu.Unlock()
					if v != nil {
						v.mu.Lock()
						v.keep = false
						old := v.ctl
						v.ctl = nil
						v.mu.Unlock()
						v.stopWaker()
						if old != nil {
							old.stop(nil)
						}
					}
				}
			}
			return map[string]any{"key": "keep_awake", "value": map[bool]string{true: "on", false: "off"}[b.keepAwakeOn()]}, true, nil
		}
		v := b.engage(d, a)
		op := str(a["op"])
		if op != "set" {
			op = "get"
		}
		r, err := v.setting(t, op, str(a["key"]), str(a["value"]))
		return r, true, err
	case "hide_keyboard":
		v := b.engage(d, a)
		hid, err := v.hideKeyboard(t)
		return map[string]any{"hidden": hid}, true, err
	case "screenshot":
		if a["format"] == "jpeg" {
			r, err := b.fastScreenshot(d, a, t)
			return r, true, err
		}
	case "ui_dump":
		if a["fast"] == true {
			v := b.engage(d, a)
			if err := v.awake(t); err != nil {
				return nil, true, err
			}
			nodes, pkg, err := v.read(t, int(num(a["maxNodes"], 2000)))
			if err != nil {
				return nil, true, err
			}
			w, h := v.screen()
			sens := sensitiveScreen(nodes, pkg) != ""
			b.sendStatus(map[string]any{"sensitive": sens})
			return map[string]any{"pkg": pkg, "screen": map[string]any{"w": w, "h": h}, "nodes": nodes, "src": t.Src}, true, nil
		}
	case "open_app":
		if a["url"] != nil || a["name"] != nil {
			v := b.engage(d, a)
			if err := v.awake(t); err != nil {
				return nil, true, err
			}
			pkg := str(a["pkg"])
			if pkg == "" {
				apps, err := b.appsWithLabels(d)
				if err != nil {
					return nil, true, err
				}
				p, ok := resolveApp(str(a["name"]), apps)
				if !ok {
					return nil, true, oerr("not_found", "no app on the phone matches %q", str(a["name"]))
				}
				pkg = p
			}
			r, err := v.openAndWait(t, pkg, str(a["url"]))
			if err != nil {
				return nil, true, err
			}
			r["pkg"] = pkg
			return r, true, nil
		}
	case "list_apps":
		apps, err := b.appsWithLabels(d)
		if err != nil {
			return nil, true, err
		}
		return map[string]any{"apps": apps}, true, nil
	}
	return nil, false, nil
}

func (b *bridge) appsWithLabels(d *phoneDev) ([]pbApp, error) {
	apps, err := d.listApps(true)
	if err != nil {
		return nil, err
	}
	if lm := b.labels(d); lm != nil {
		for i := range apps {
			apps[i].Label = lm[apps[i].Pkg]
		}
	}
	return apps, nil
}
