package main

// The phone bridge's PHONE-LINK ops (docs/PHONE-LINK.md 4.5) done with adb on the phone the bridge is connected to:
// info / foreground (dumpsys), ui_dump (uiautomator dump → PHONE-LINK Nodes), tap / long_press / swipe / gesture
// (`input`, or scrcpy's control channel while the live view runs), key, set_text (ASCII with `input text`, anything
// else through the clipboard and paste, over scrcpy), open_app (monkey), open_url (market:// only), list_apps (pm),
// screenshot (screencap; a FLAG_SECURE window answers secure_screen, never a black PNG). The same safety rules as the
// Kriya app: payment / PIN screens and focused password fields answer sensitive_screen to the agent's taps and text
// (not to the user's take-control input); the lock screen answers locked.

import (
	"bytes"
	"encoding/base64"
	"encoding/xml"
	"fmt"
	"image"
	"image/png"
	"io"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// pbNode is a PHONE-LINK Node (4.5).
type pbNode struct {
	Text      string `json:"text"`
	Desc      string `json:"desc"`
	Hint      string `json:"hint"`
	ID        string `json:"id"`
	Cls       string `json:"cls"`
	Pkg       string `json:"pkg"`
	Click     bool   `json:"click"`
	LongClick bool   `json:"longClick"`
	Edit      bool   `json:"edit"`
	Check     bool   `json:"check"`
	Checked   bool   `json:"checked"`
	Focus     bool   `json:"focus"`
	Scroll    bool   `json:"scroll"`
	Enabled   bool   `json:"enabled"`
	Password  bool   `json:"password"`
	Visible   bool   `json:"visible"`
	Selected  bool   `json:"selected,omitempty"`
	B         [4]int `json:"b"`
	Depth     int    `json:"depth"`
}

// opError is a PHONE-LINK error: code + one short line (no screen contents).
type opError struct{ Code, Msg string }

func (e *opError) Error() string { return e.Msg }
func oerr(code, f string, a ...any) *opError {
	return &opError{code, fmt.Sprintf(f, a...)}
}

var reBounds = regexp.MustCompile(`^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$`)
var reEditCls = regexp.MustCompile(`EditText|AutoCompleteTextView`)

// parseUIXML turns `uiautomator dump` XML into Nodes (document order, depth from the nesting). Password fields
// never carry their text.
func parseUIXML(x []byte, maxNodes int) ([]pbNode, error) {
	d := xml.NewDecoder(bytes.NewReader(x))
	d.Strict = false
	var out []pbNode
	depth := 0
	seen := false
	for {
		t, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			if seen {
				break
			}
			return nil, err
		}
		switch e := t.(type) {
		case xml.StartElement:
			if e.Name.Local == "hierarchy" {
				seen = true
			}
			if e.Name.Local != "node" {
				continue
			}
			at := map[string]string{}
			for _, a := range e.Attr {
				at[a.Name.Local] = a.Value
			}
			depth++
			m := reBounds.FindStringSubmatch(at["bounds"])
			if m == nil || (maxNodes > 0 && len(out) >= maxNodes) {
				continue
			}
			n := pbNode{
				Text: strings.TrimSpace(at["text"]), Desc: strings.TrimSpace(at["content-desc"]), Hint: strings.TrimSpace(at["hint"]),
				ID: at["resource-id"], Cls: at["class"], Pkg: at["package"],
				Click: at["clickable"] == "true", LongClick: at["long-clickable"] == "true", Edit: reEditCls.MatchString(at["class"]),
				Check: at["checkable"] == "true", Checked: at["checked"] == "true", Focus: at["focused"] == "true", Scroll: at["scrollable"] == "true",
				Enabled: at["enabled"] != "false", Password: at["password"] == "true", Visible: at["visible-to-user"] != "false", Selected: at["selected"] == "true", Depth: depth - 1,
			}
			for i := 0; i < 4; i++ {
				n.B[i], _ = strconv.Atoi(m[i+1])
			}
			if n.Password {
				n.Text = ""
			}
			out = append(out, n)
		case xml.EndElement:
			if e.Name.Local == "node" {
				depth--
			}
		}
	}
	if !seen {
		return nil, fmt.Errorf("not a UI dump")
	}
	return out, nil
}

// ---------------------------------------------------------------- payment / PIN screens (lib/sensitive.mjs, same rules)

var (
	rePayPkg  = regexp.MustCompile(`^(in\.org\.npci\.|org\.npci\.|com\.google\.android\.apps\.nbu\.paisa|com\.phonepe\.|net\.one97\.paytm|com\.mobikwik|com\.freecharge|com\.dreamplug\.|money\.super\.|com\.bhim|in\.amazon\.mShop\.android\.shopping|com\.whatsapp\.payments)`)
	reBankPkg = regexp.MustCompile(`(?i)(^|\.)(sbi|hdfc|icici|axis|axismobile|kotak|yesbank|pnb|bankofbaroda|bob|canara|idfc|indusind|federal|unionbank|aubank|rbl|bank|banking|netbanking|imobile)(\.|$)`)
	rePinText = regexp.MustCompile(`(?i)\b(enter (your )?(4|6)?[- ]?digit (upi )?pin|enter (your )?(upi |atm |card |transaction |t)?pin|upi pin|m-?pin|cvv|card verification|enter passcode|set (your )?upi pin|confirm (your )?upi pin)\b`)
	reDigit   = regexp.MustCompile(`^\d$`)
)

func nodeLabel(n pbNode) string {
	if n.Text != "" {
		return n.Text
	}
	if n.Desc != "" {
		return n.Desc
	}
	return n.Hint
}

// sensitiveScreen: why this screen is the user's to handle, or "".
func sensitiveScreen(nodes []pbNode, pkg string) string {
	app := pkg
	if app == "" {
		for _, n := range nodes {
			if n.Pkg != "" && n.Pkg != "com.android.systemui" {
				app = n.Pkg
				break
			}
		}
	}
	var labels []string
	digits := map[string]bool{}
	pw, pwFocus := false, false
	for _, n := range nodes {
		l := nodeLabel(n)
		labels = append(labels, l)
		if reDigit.MatchString(strings.TrimSpace(l)) {
			digits[strings.TrimSpace(l)] = true
		}
		if n.Password {
			pw = true
			if n.Focus {
				pwFocus = true
			}
		}
	}
	if rePinText.MatchString(strings.Join(labels, "\n")) {
		return "a PIN / CVV screen"
	}
	payApp := rePayPkg.MatchString(app) || reBankPkg.MatchString(app)
	if payApp && pw {
		return "a password field in a payment or banking app"
	}
	if payApp && len(digits) >= 10 {
		return "a PIN pad in a payment app"
	}
	if pwFocus {
		return "a password field"
	}
	return ""
}

// ---------------------------------------------------------------- the device

type pbScreen struct {
	W        int `json:"w"`
	H        int `json:"h"`
	Density  int `json:"density"`
	Rotation int `json:"rotation"`
}

// phoneDev: the connected phone (an adb transport serial), with small caches.
type phoneDev struct {
	adb    *adbClient
	serial string

	mu       sync.Mutex
	props    map[string]string
	screen   *pbScreen
	screenAt time.Time
	lastDump struct {
		at    time.Time
		nodes []pbNode
		pkg   string
		ime   bool // u2 saw the keyboard's window (u2 reads only)
	}
	pw       powerState // the last power / lock state (pb_drive.go), cached 1 s
	powerAt  time.Time
	labelMap map[string]string // package → launcher label (scrcpy's app list), cached 10 min
	labelAt  time.Time
}

func (d *phoneDev) sh(cmd string, timeout time.Duration) (string, error) {
	b, err := d.adb.Exec(d.serial, cmd, timeout)
	return string(b), err
}

func (d *phoneDev) prop() map[string]string {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.props != nil {
		return d.props
	}
	out, err := d.sh("getprop ro.product.manufacturer; getprop ro.product.model; getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.serialno", 10*time.Second)
	if err != nil {
		return map[string]string{}
	}
	l := strings.Split(strings.ReplaceAll(out, "\r", ""), "\n")
	for len(l) < 5 {
		l = append(l, "")
	}
	d.props = map[string]string{"manufacturer": strings.TrimSpace(l[0]), "model": strings.TrimSpace(l[1]), "android": strings.TrimSpace(l[2]), "sdk": strings.TrimSpace(l[3]), "serialno": strings.TrimSpace(l[4])}
	return d.props
}

func (d *phoneDev) deviceInfo() map[string]any {
	p := d.prop()
	sdk, _ := strconv.Atoi(p["sdk"])
	return map[string]any{"manufacturer": p["manufacturer"], "model": p["model"], "android": p["android"], "sdk": sdk}
}

var (
	reSize     = regexp.MustCompile(`(?:Override|Physical) size: (\d+)x(\d+)`)
	reOverride = regexp.MustCompile(`Override size: (\d+)x(\d+)`)
	reDensity  = regexp.MustCompile(`(?:Override|Physical) density: (\d+)`)
	reRotation = regexp.MustCompile(`mCurrentRotation=ROTATION_(\d+)|mRotation=(\d)`)
)

// parseScreen: `wm size; wm density; dumpsys … rotation` → the screen in its current rotation.
func parseScreen(out string) (*pbScreen, error) {
	m := reOverride.FindStringSubmatch(out)
	if m == nil {
		m = reSize.FindStringSubmatch(out)
	}
	if m == nil {
		return nil, fmt.Errorf("can't read the screen size")
	}
	s := &pbScreen{}
	s.W, _ = strconv.Atoi(m[1])
	s.H, _ = strconv.Atoi(m[2])
	if dm := reDensity.FindAllStringSubmatch(out, -1); dm != nil {
		s.Density, _ = strconv.Atoi(dm[len(dm)-1][1])
	}
	if r := reRotation.FindStringSubmatch(out); r != nil {
		v := r[1]
		if v == "" {
			v = r[2]
		}
		n, _ := strconv.Atoi(v)
		switch n {
		case 90:
			n = 1
		case 180:
			n = 2
		case 270:
			n = 3
		}
		s.Rotation = n
	}
	if s.Rotation == 1 || s.Rotation == 3 {
		s.W, s.H = s.H, s.W
	}
	return s, nil
}

func (d *phoneDev) screenInfo(fresh bool) (*pbScreen, error) {
	d.mu.Lock()
	if !fresh && d.screen != nil && time.Since(d.screenAt) < 3*time.Second {
		s := *d.screen
		d.mu.Unlock()
		return &s, nil
	}
	d.mu.Unlock()
	out, err := d.sh("wm size; wm density; dumpsys window displays | grep -m2 -E 'mCurrentRotation|mRotation='", 10*time.Second)
	if err != nil {
		return nil, err
	}
	s, err := parseScreen(out)
	if err != nil {
		return nil, err
	}
	d.mu.Lock()
	d.screen, d.screenAt = s, time.Now()
	d.mu.Unlock()
	c := *s
	return &c, nil
}

var reFocus = regexp.MustCompile(`mCurrentFocus=Window\{[0-9a-f]+ u\d+ ([\w.]+)(?:/([\w.$]+))?`)
var reResumed = regexp.MustCompile(`(?:topResumedActivity|mResumedActivity)[^\n]*?\s([\w.]+)/([\w.$]+)`)

func (d *phoneDev) foreground() (pkg, activity string, err error) {
	out, err := d.sh("dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity'", 10*time.Second)
	if err != nil {
		return "", "", err
	}
	if m := reResumed.FindStringSubmatch(out); m != nil {
		act := m[2]
		if strings.HasPrefix(act, ".") {
			act = m[1] + act
		}
		return m[1], act, nil
	}
	return "", "", nil
}

// parseLocked: `dumpsys activity activities | grep KeyguardShowing` and `dumpsys power | grep mWakefulness`.
func parseLocked(out string) bool {
	if strings.Contains(out, "mKeyguardShowing=true") || strings.Contains(out, "isKeyguardShowing=true") {
		// shown but occluded (an app over the keyguard, e.g. the camera) still counts as locked
		return true
	}
	if m := regexp.MustCompile(`mWakefulness=(\w+)`).FindStringSubmatch(out); m != nil && m[1] != "Awake" {
		return true
	}
	return false
}

// locked: the keyguard is up or the screen is off (pb_drive.go's power state, cached 1 s).
func (d *phoneDev) locked() bool {
	p := d.power(false)
	return p.Locked || p.Screen != "on"
}

// parseSecure: is the focused window FLAG_SECURE? (`dumpsys window windows`: the "Window #n Window{id …}" section of
// mCurrentFocus has "fl=… SECURE …").
func parseSecure(out string) bool {
	m := regexp.MustCompile(`mCurrentFocus=Window\{([0-9a-f]+) `).FindStringSubmatch(out)
	if m == nil {
		return false
	}
	secs := regexp.MustCompile(`(?m)^\s*Window #\d+ `).Split(out, -1)
	for _, s := range secs {
		if !strings.HasPrefix(s, "Window{"+m[1]+" ") {
			continue
		}
		for _, l := range strings.Split(s, "\n") {
			l = strings.TrimSpace(l)
			if strings.HasPrefix(l, "fl=") && regexp.MustCompile(`\bSECURE\b`).MatchString(l) {
				return true
			}
		}
	}
	return false
}

func (d *phoneDev) secure() bool {
	out, err := d.sh("dumpsys window windows; dumpsys window | grep -m1 mCurrentFocus", 15*time.Second)
	if err != nil {
		return false
	}
	return parseSecure(out)
}

func (d *phoneDev) uiDump(maxNodes int) ([]pbNode, string, error) {
	f := "/data/local/tmp/kriya-bridge-ui.xml"
	var lastErr error
	for i := 0; i < 3; i++ {
		out, err := d.adb.Exec(d.serial, "uiautomator dump "+f+" >/dev/null 2>&1; cat "+f+" 2>/dev/null; rm -f "+f, 30*time.Second)
		if err != nil {
			return nil, "", err
		}
		if j := bytes.Index(out, []byte("<?xml")); j > 0 {
			out = out[j:]
		}
		if bytes.Contains(out, []byte("<hierarchy")) {
			nodes, err := parseUIXML(out, maxNodes)
			if err == nil {
				pkg := ""
				for _, n := range nodes {
					if n.Pkg != "" && n.Pkg != "com.android.systemui" {
						pkg = n.Pkg
						break
					}
				}
				if fg, _, e := d.foreground(); e == nil && fg != "" {
					pkg = fg
				}
				d.mu.Lock()
				d.lastDump.at, d.lastDump.nodes, d.lastDump.pkg, d.lastDump.ime = time.Now(), nodes, pkg, false
				d.mu.Unlock()
				return nodes, pkg, nil
			}
			lastErr = err
		}
		time.Sleep(400 * time.Millisecond)
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("the screen kept changing")
	}
	return nil, "", oerr("internal", "the UI dump failed (%v); try again", lastErr)
}

// guard: the agent's taps and text are refused on payment / PIN screens and the lock screen (defence in depth: the
// server checks too). A dump younger than 1.5 s is reused.
func (d *phoneDev) guard(password bool) error {
	if d.locked() {
		return oerr("locked", "the phone is locked (or its screen is off)")
	}
	d.mu.Lock()
	nodes, pkg := d.lastDump.nodes, d.lastDump.pkg
	fresh := time.Since(d.lastDump.at) < 1500*time.Millisecond
	d.mu.Unlock()
	if !fresh {
		var err error
		if nodes, pkg, err = d.uiDump(0); err != nil {
			return err
		}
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

// ---------------------------------------------------------------- keys and text

// The PHONE-LINK key names (4.5, 4.8) → what to run. A number is a keycode for `input keyevent`.
var pbKeys = map[string]string{
	"back": "4", "home": "3", "recents": "187", "enter": "66", "delete": "67",
	"notifications": "cmd statusbar expand-notifications", "quick_settings": "cmd statusbar expand-settings",
	"power_dialog": "input keyevent --longpress 26", "lock_screen": "223", "screenshot": "120",
	// take-control's browser key names
	"Backspace": "67", "Enter": "66", "Escape": "4", "Tab": "61", "ArrowUp": "19", "ArrowDown": "20", "ArrowLeft": "21", "ArrowRight": "22",
	"Delete": "112", "Home": "122", "End": "123", "PageUp": "92", "PageDown": "93",
}

func keyCommand(k string) (string, int, bool) {
	c, ok := pbKeys[k]
	if !ok {
		return "", 0, false
	}
	if n, err := strconv.Atoi(c); err == nil {
		return "input keyevent " + c, n, true
	}
	return c, 0, true
}

// inputTextArg: `input text` wants %s for spaces and the shell's quoting; ASCII only.
func inputTextArg(s string) (string, bool) {
	for _, r := range s {
		if r < 0x20 || r > 0x7e {
			return "", false
		}
	}
	s = strings.ReplaceAll(s, "%", `\%`)
	s = strings.ReplaceAll(s, " ", "%s")
	return devQuote(s), true
}

var rePkg = regexp.MustCompile(`^[A-Za-z][\w]*(\.[A-Za-z0-9_]+)+$`)

func (d *phoneDev) openApp(pkg string) error {
	if !rePkg.MatchString(pkg) {
		return oerr("bad_args", "pkg: a package name")
	}
	out, err := d.sh("monkey -p "+pkg+" -c android.intent.category.LAUNCHER 1 2>&1", 20*time.Second)
	if err != nil {
		return err
	}
	if regexp.MustCompile(`(?i)No activities found|monkey aborted|not found`).MatchString(out) {
		return oerr("not_found", "%s is not installed or has no launcher activity", pkg)
	}
	return nil
}

type pbApp struct {
	Pkg        string `json:"pkg"`
	Label      string `json:"label"`
	Launchable bool   `json:"launchable"`
	System     bool   `json:"system"`
}

var reLaunch = regexp.MustCompile(`(?m)^\s*([\w.]+)/`)

func (d *phoneDev) listApps(all bool) ([]pbApp, error) {
	third, err := d.sh("pm list packages -3", 20*time.Second)
	if err != nil {
		return nil, err
	}
	q, err := d.sh("cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER", 20*time.Second)
	if err != nil {
		return nil, err
	}
	return parseApps(third, q, all), nil
}

func parseApps(third, launch string, all bool) []pbApp {
	user := map[string]bool{}
	for _, l := range strings.Split(third, "\n") {
		if p := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(l), "package:")); rePkg.MatchString(p) {
			user[p] = true
		}
	}
	ln := map[string]bool{}
	for _, m := range reLaunch.FindAllStringSubmatch(launch, -1) {
		ln[m[1]] = true
	}
	seen := map[string]bool{}
	var out []pbApp
	add := func(p string) {
		if seen[p] {
			return
		}
		seen[p] = true
		out = append(out, pbApp{Pkg: p, Label: "", Launchable: ln[p], System: !user[p]})
	}
	for p := range user {
		add(p)
	}
	// all:false = the user's apps + the launchable system apps (Settings, Chrome…); all:true = every launchable app too
	for p := range ln {
		add(p)
	}
	_ = all
	sortApps(out)
	return out
}

func sortApps(a []pbApp) {
	for i := 1; i < len(a); i++ {
		for j := i; j > 0 && a[j].Pkg < a[j-1].Pkg; j-- {
			a[j], a[j-1] = a[j-1], a[j]
		}
	}
}

// screenshot: a PNG of the screen, at most maxW wide; FLAG_SECURE answers secure_screen (never a black picture).
func (d *phoneDev) screenshot(maxW int) (map[string]any, error) {
	if d.secure() {
		return nil, oerr("secure_screen", "the app in front blocks screenshots (FLAG_SECURE)")
	}
	b, err := d.adb.Exec(d.serial, "screencap -p", 30*time.Second)
	if err != nil {
		return nil, err
	}
	if len(b) < 8 || string(b[1:4]) != "PNG" {
		return nil, oerr("internal", "screencap failed")
	}
	img, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		return nil, oerr("internal", "screencap: %v", err)
	}
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	if maxW > 0 && w > maxW {
		img = scaleNearest(img, maxW, h*maxW/w)
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			return nil, err
		}
		b = buf.Bytes()
		w, h = img.Bounds().Dx(), img.Bounds().Dy()
	}
	return map[string]any{"png": base64.StdEncoding.EncodeToString(b), "w": w, "h": h}, nil
}

func scaleNearest(src image.Image, w, h int) image.Image {
	if h < 1 {
		h = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	sb := src.Bounds()
	for y := 0; y < h; y++ {
		sy := sb.Min.Y + y*sb.Dy()/h
		for x := 0; x < w; x++ {
			dst.Set(x, y, src.At(sb.Min.X+x*sb.Dx()/w, sy))
		}
	}
	return dst
}
