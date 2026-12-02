package main

// b23 (item 95): typing and tapping before the target screen / field is ready. A fake phone whose screen reacts to the
// bridge's control messages: a tap opens a search screen late, the keyboard comes up later still, characters typed
// before it is up are lost (the real "Chinu" → "hinu", "Home" → "me"), the focus moves late from the previously
// focused field (Investobuddy), and an opened app draws its window after its activity is resumed (MyGate behind
// WhatsApp).

import (
	"encoding/binary"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeField struct {
	id   string
	hint string
	b    [4]int
	text string
}

// fieldWorld: a screen with fields; what the bridge types lands in the focused one.
type fieldWorld struct {
	mu        sync.Mutex
	pkg       string // the app drawn (u2)
	front     string // the app resumed (dumpsys activity)
	extra     string // other nodes of the screen
	fields    []*fakeField
	focus     int // index into fields, -1: none
	kb        bool
	drop      int  // characters lost at the start of the next text while the keyboard is down
	dropAlso  int  // characters lost at the start of the next text even with the keyboard up (a flaky field)
	unread    bool // the field never shows its text (a web view)
	typed     []string
	typedKbUp []bool
	onTap     func(x, y int) // after a tap's UP
	onStart   func(pkg string)
	ctrl      bool
}

func (w *fieldWorld) xml() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	var sb strings.Builder
	fmt.Fprintf(&sb, `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">`+"\n")
	fmt.Fprintf(&sb, `<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="%s" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,0][1080,2400]">`+"\n", w.pkg)
	for i, f := range w.fields {
		txt := f.text
		if w.unread {
			txt = ""
		}
		fmt.Fprintf(&sb, `<node index="%d" text="%s" hint="%s" resource-id="%s:id/%s" class="android.widget.EditText" package="%s" content-desc="" clickable="true" enabled="true" focused="%v" scrollable="false" password="false" visible-to-user="true" bounds="[%d,%d][%d,%d]" />`+"\n",
			i, txt, f.hint, w.pkg, f.id, w.pkg, w.focus == i, f.b[0], f.b[1], f.b[2], f.b[3])
	}
	sb.WriteString(strings.ReplaceAll(w.extra, "%PKG%", w.pkg))
	sb.WriteString("</node>\n")
	if w.kb {
		sb.WriteString(gboardWin)
	}
	sb.WriteString("</hierarchy>")
	return sb.String()
}

func (w *fieldWorld) input(s string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.typed = append(w.typed, s)
	w.typedKbUp = append(w.typedKbUp, w.kb)
	if w.focus < 0 {
		return
	}
	r := []rune(s)
	n := w.dropAlso
	w.dropAlso = 0
	if !w.kb {
		n += w.drop
	}
	if n > len(r) {
		n = len(r)
	}
	w.fields[w.focus].text += string(r[n:])
}

func (w *fieldWorld) handle(m []byte) {
	switch m[0] {
	case scText:
		w.input(string(m[5:]))
	case scSetClip:
		if m[9] == 1 {
			w.input(string(m[14:]))
		}
	case scKey:
		code, meta := binary.BigEndian.Uint32(m[2:]), binary.BigEndian.Uint32(m[10:])
		w.mu.Lock()
		if m[1] == 0 && code == 29 && meta != 0 {
			w.ctrl = true // ctrl+a: the next DEL clears
		} else if m[1] == 0 && code == 67 && w.focus >= 0 {
			if w.ctrl {
				w.fields[w.focus].text = ""
			} else if r := []rune(w.fields[w.focus].text); len(r) > 0 {
				w.fields[w.focus].text = string(r[:len(r)-1])
			}
			w.ctrl = false
		}
		w.mu.Unlock()
	case scTouch:
		if m[1] == 1 {
			x, y := int(int32(binary.BigEndian.Uint32(m[10:]))), int(int32(binary.BigEndian.Uint32(m[14:])))
			w.mu.Lock()
			h := w.onTap
			w.mu.Unlock()
			if h != nil {
				go h(x, y)
			}
		}
	case 16: // START_APP
		w.mu.Lock()
		h := w.onStart
		w.mu.Unlock()
		if h != nil {
			go h(string(m[2:]))
		}
	}
}

func (w *fieldWorld) set(f func()) { w.mu.Lock(); f(); w.mu.Unlock() }

func (w *fieldWorld) field(i int) string { w.mu.Lock(); defer w.mu.Unlock(); return w.fields[i].text }

// readyRig: driveRig whose screen is the fieldWorld (u2), whose `dumpsys input_method` follows its keyboard and
// whose `dumpsys activity` names its resumed app.
func readyRig(t *testing.T, w *fieldWorld) (*fakeAdb, *fakeStreams, *bridge) {
	f, fs, b := driveRig(t)
	f.mu.Lock()
	old := f.exec
	f.exec = func(cmd string) string {
		if strings.Contains(cmd, "dumpsys input_method") {
			w.mu.Lock()
			defer w.mu.Unlock()
			return fmt.Sprintf("  mInputShown=%v\n", w.kb)
		}
		if strings.Contains(cmd, "topResumedActivity") {
			w.mu.Lock()
			defer w.mu.Unlock()
			return fmt.Sprintf("  topResumedActivity=ActivityRecord{1 u0 %s/.Main t9}\n", w.front)
		}
		return old(cmd)
	}
	f.mu.Unlock()
	fs.mu.Lock()
	fs.u2XML = w.xml
	fs.onMsg = w.handle
	fs.mu.Unlock()
	return f, fs, b
}

func actSteps(t *testing.T, b *bridge, steps ...map[string]any) ([]map[string]any, map[string]any) {
	t.Helper()
	b.device().changed()
	var raw []any
	for _, s := range steps {
		raw = append(raw, s)
	}
	res, err := b.do("act", map[string]any{"steps": raw, "observe": false})
	if err != nil {
		t.Fatal(err)
	}
	m := res.(map[string]any)
	fl, _ := m["failed"].(map[string]any)
	st, _ := m["steps"].([]map[string]any)
	return st, fl
}

const waSearchBar = `<node index="9" text="" resource-id="%PKG%:id/my_search_bar" class="android.widget.LinearLayout" package="%PKG%" content-desc="Search" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,200][1040,320]" />
`

// "Chinu" → "hinu", "Ven Rack" → "N Rack": device_act [tap search, type] typed while the search screen was opening and
// before the keyboard was up. The bridge waits for the focused field and the keyboard, then types; nothing is lost.
func TestTypeWaitsForTheKeyboardAfterATap(t *testing.T) {
	w := &fieldWorld{pkg: "com.whatsapp", front: "com.whatsapp", extra: waSearchBar, focus: -1, drop: 1}
	_, _, b := readyRig(t, w)
	w.set(func() {
		w.onTap = func(x, y int) {
			time.Sleep(150 * time.Millisecond) // the search screen opens with its field focused
			w.set(func() {
				w.extra = ""
				w.fields = []*fakeField{{id: "search_input", hint: "Search…", b: [4]int{40, 200, 1040, 320}}}
				w.focus = 0
			})
			time.Sleep(450 * time.Millisecond) // the keyboard comes up later
			w.set(func() { w.kb = true })
		}
	})
	st, fl := actSteps(t, b, map[string]any{"op": "tap", "x": 540.0, "y": 260.0}, map[string]any{"op": "text", "text": "Chinu", "keep_keyboard": true})
	if fl != nil {
		t.Fatalf("failed: %+v", fl)
	}
	if got := w.field(0); got != "Chinu" {
		t.Fatalf("the field holds %q", got)
	}
	w.mu.Lock()
	typed, up := append([]string{}, w.typed...), append([]bool{}, w.typedKbUp...)
	w.mu.Unlock()
	if len(typed) != 1 || !up[0] {
		t.Fatalf("typed once, with the keyboard up: %q %v", typed, up)
	}
	if s := st[1]; s["verified"] != true || s["retyped"] != 0 {
		t.Fatalf("result: %+v", s)
	}
}

// WhatsApp search "Home" → only "me": characters were lost although the field looked ready. The bridge reads the
// field back and types it again (replacing what is there).
func TestTypeReadsBackAndRetypesLostCharacters(t *testing.T) {
	w := &fieldWorld{pkg: "com.whatsapp", front: "com.whatsapp", kb: true, focus: 0, dropAlso: 2,
		fields: []*fakeField{{id: "search_input", hint: "Search…", b: [4]int{40, 200, 1040, 320}}}}
	_, _, b := readyRig(t, w)
	st, fl := actSteps(t, b, map[string]any{"op": "text", "text": "Home", "keep_keyboard": true})
	if fl != nil {
		t.Fatalf("failed: %+v", fl)
	}
	if got := w.field(0); got != "Home" {
		t.Fatalf("the field holds %q", got)
	}
	if s := st[0]; s["verified"] != true || s["retyped"] != 1 {
		t.Fatalf("result: %+v", s)
	}
	// appending (replace false) keeps what was there, and the read-back expects both
	w.set(func() { w.fields[0].text = "Ven"; w.dropAlso = 2 }) // " Rack" → "ack"
	st, fl = actSteps(t, b, map[string]any{"op": "text", "text": " Rack", "replace": false, "keep_keyboard": true})
	if fl != nil || w.field(0) != "Ven Rack" || st[0]["verified"] != true {
		t.Fatalf("append: %q %+v %+v", w.field(0), st, fl)
	}
}

// WhatsApp's search field holds U+200B + the name: zero-width characters do not count as a mismatch (no retype).
func TestTypeReadBackIgnoresZeroWidth(t *testing.T) {
	w := &fieldWorld{pkg: "com.whatsapp", front: "com.whatsapp", kb: true, focus: 0,
		fields: []*fakeField{{id: "search_input", hint: "Search…", b: [4]int{40, 200, 1040, 320}, text: "\u200b"}}}
	_, _, b := readyRig(t, w)
	st, fl := actSteps(t, b, map[string]any{"op": "text", "text": "Chinnu", "replace": false, "keep_keyboard": true})
	if fl != nil || st[0]["verified"] != true || st[0]["retyped"] != 0 {
		t.Fatalf("%+v %+v (field %q)", st, fl, w.field(0))
	}
}

// A field that never shows its text (a web view): typed once, not retyped (that would type it twice), and the result
// says it could not be read back.
func TestTypeUnreadableFieldIsNotRetyped(t *testing.T) {
	w := &fieldWorld{pkg: "com.example.web", front: "com.example.web", kb: true, focus: 0, unread: true,
		fields: []*fakeField{{id: "q", hint: "", b: [4]int{40, 200, 1040, 320}}}}
	_, _, b := readyRig(t, w)
	st, fl := actSteps(t, b, map[string]any{"op": "text", "text": "milk", "keep_keyboard": true})
	if fl != nil || st[0]["verified"] != false || st[0]["retyped"] != 0 {
		t.Fatalf("%+v %+v", st, fl)
	}
	w.mu.Lock()
	n := len(w.typed)
	w.mu.Unlock()
	if n != 1 {
		t.Fatalf("typed %d times", n)
	}
}

// Investobuddy: device_type into "[n]" typed into the previously focused field. With a target the bridge waits until
// the focus is on the field under the target; if it never moves there, nothing is typed.
func TestTypeIntoTargetWaitsForItsFocus(t *testing.T) {
	two := func() []*fakeField {
		return []*fakeField{{id: "amount", hint: "Amount", b: [4]int{40, 400, 1040, 520}, text: "5000"}, {id: "years", hint: "Years", b: [4]int{40, 700, 1040, 820}}}
	}
	w := &fieldWorld{pkg: "com.investobuddy", front: "com.investobuddy", kb: true, focus: 0, fields: two()}
	_, _, b := readyRig(t, w)
	w.set(func() {
		w.onTap = func(x, y int) {
			time.Sleep(400 * time.Millisecond) // the focus moves late
			w.set(func() {
				if y >= 700 && y <= 820 {
					w.focus = 1
				}
			})
		}
	})
	_, fl := actSteps(t, b, map[string]any{"op": "text", "text": "10", "x": 540.0, "y": 760.0, "keep_keyboard": true})
	if fl != nil {
		t.Fatalf("failed: %+v", fl)
	}
	if w.field(0) != "5000" || w.field(1) != "10" {
		t.Fatalf("amount %q, years %q", w.field(0), w.field(1))
	}
	// the focus never moves: refused, nothing typed into the other field
	w.set(func() { w.fields = two(); w.focus = 0; w.onTap = nil; w.typed = nil })
	_, fl = actSteps(t, b, map[string]any{"op": "text", "text": "10", "x": 540.0, "y": 760.0, "keep_keyboard": true})
	if fl == nil || fl["code"] != "no_focused_field" {
		t.Fatalf("must fail: %+v", fl)
	}
	w.mu.Lock()
	n := len(w.typed)
	w.mu.Unlock()
	if n != 0 || w.field(0) != "5000" {
		t.Fatalf("typed %d, amount %q", n, w.field(0))
	}
}

const myGateExtra = `<node index="5" text="Visitors" resource-id="" class="android.widget.TextView" package="%PKG%" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[600,1500][1000,1600]" />
`
const waChatsExtra = `<node index="5" text="Visitors" resource-id="" class="android.widget.TextView" package="%PKG%" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,500][500,600]" />
`

// MyGate: device_tap by text right after device_open tapped at the old coordinates while WhatsApp was still in front.
// The open step waits until the app's window is really drawn; a tap by text is found on the current screen.
func TestOpenWaitsUntilTheAppIsInFront(t *testing.T) {
	w := &fieldWorld{pkg: "com.whatsapp", front: "com.whatsapp", extra: waChatsExtra, focus: -1}
	_, fs, b := readyRig(t, w)
	w.set(func() {
		w.onStart = func(pkg string) {
			time.Sleep(200 * time.Millisecond)
			w.set(func() { w.front = pkg }) // resumed first
			time.Sleep(700 * time.Millisecond)
			w.set(func() { w.pkg, w.extra = pkg, myGateExtra }) // drawn later
		}
	})
	fs.reset()
	st, fl := actSteps(t, b, map[string]any{"op": "open", "pkg": "com.mygate.user"}, map[string]any{"op": "tap", "text": "Visitors", "x": 270.0, "y": 550.0})
	if fl != nil {
		t.Fatalf("failed: %+v", fl)
	}
	if st[0]["foreground"] != "com.mygate.user" {
		t.Fatalf("open: %+v", st[0])
	}
	tc := touchesAfter(fs, 2)
	if len(tc) != 2 || tc[0] != "d 800,1550" {
		t.Fatalf("the tap must land on MyGate's Visitors: %v", tc)
	}
	// the app never comes up (WhatsApp stays drawn): the open step fails, so nothing after it taps WhatsApp
	w.set(func() { w.pkg, w.front, w.extra = "com.whatsapp", "com.whatsapp", waChatsExtra; w.onStart = nil })
	fs.reset()
	_, fl = actSteps(t, b, map[string]any{"op": "open", "pkg": "com.mygate.user"}, map[string]any{"op": "tap", "text": "Visitors"})
	if fl == nil || fl["code"] != "not_in_front" || fl["i"] != 0 {
		t.Fatalf("must fail at open: %+v", fl)
	}
	if len(fs.touches()) != 0 {
		t.Fatalf("nothing tapped: %v", fs.touches())
	}
}

// A tap by text waits (briefly) for the text on the current screen and never taps what is not there.
func TestTapByTextOnTheCurrentScreen(t *testing.T) {
	w := &fieldWorld{pkg: "com.mygate.user", front: "com.mygate.user", focus: -1}
	_, fs, b := readyRig(t, w)
	go func() { time.Sleep(400 * time.Millisecond); w.set(func() { w.extra = myGateExtra }) }()
	fs.reset()
	st, fl := actSteps(t, b, map[string]any{"op": "tap", "text": "visitors"})
	if fl != nil || st[0]["label"] != "Visitors" {
		t.Fatalf("%+v %+v", st, fl)
	}
	if tc := touchesAfter(fs, 2); len(tc) != 2 || tc[0] != "d 800,1550" {
		t.Fatalf("touches %v", tc)
	}
	fs.reset()
	_, fl = actSteps(t, b, map[string]any{"op": "tap", "text": "Daily help"})
	if fl == nil || fl["code"] != "not_found" || len(fs.touches()) != 0 {
		t.Fatalf("not there: %+v %v", fl, fs.touches())
	}
}

// touchesAfter: the touches once n arrived (the fake reads the control socket on its own goroutine), ≤ 1 s.
func touchesAfter(fs *fakeStreams, n int) []string {
	for i := 0; i < 50 && len(fs.touches()) < n; i++ {
		time.Sleep(20 * time.Millisecond)
	}
	return fs.touches()
}

func TestLooseTextAndLostChars(t *testing.T) {
	if looseText("\u200bChinnu\u00a0 ") != "chinnu" || looseText("₹1,000") != looseText("₹1000") || looseText("98765 43210") != "9876543210" {
		t.Fatal("looseText")
	}
	for _, c := range []struct {
		got, want string
		lost      bool
	}{{"me", "Home", true}, {"hinu", "Chinu", true}, {"N Rack", "Ven Rack", true}, {"", "Home", false}, {"Home", "Home", false}, {"Hoem", "Home", false}, {"Homes", "Home", false}} {
		if lostChars(c.got, c.want) != c.lost {
			t.Errorf("lostChars(%q, %q) != %v", c.got, c.want, c.lost)
		}
	}
}

// b23 (lower priority): Blinkit's "PAY USING" (choosing the payment method) was gated like a payment. Choosing a
// method is navigation; the final pay button stays gated.
const blinkitPayXML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.grofers.customerapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,0][1080,2400]">
<node index="0" text="" resource-id="" class="android.view.ViewGroup" package="com.grofers.customerapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,2200][520,2360]">
<node index="0" text="PAY USING" resource-id="" class="android.widget.TextView" package="com.grofers.customerapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,2210][400,2260]" />
<node index="1" text="Google Pay UPI" resource-id="" class="android.widget.TextView" package="com.grofers.customerapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,2270][480,2340]" />
</node>
<node index="1" text="" resource-id="" class="android.widget.Button" package="com.grofers.customerapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[540,2200][1040,2360]">
<node index="0" text="₹245" resource-id="" class="android.widget.TextView" package="com.grofers.customerapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[560,2220][760,2340]" />
<node index="1" text="Pay Now" resource-id="" class="android.widget.TextView" package="com.grofers.customerapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[780,2220][1020,2340]" />
</node>
<node index="2" text="Add new UPI ID" resource-id="" class="android.widget.TextView" package="com.grofers.customerapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,1000][1040,1100]" />
<node index="3" text="PhonePe UPI" resource-id="" class="android.widget.RadioButton" package="com.grofers.customerapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,1150][1040,1250]" />
</node></hierarchy>`

func TestPaymentMethodChoiceIsNavigation(t *testing.T) {
	for _, l := range []string{"PAY USING", "Pay using Google Pay UPI", "Google Pay UPI", "PhonePe UPI", "Payment methods", "Payment options", "Add new UPI ID", "Choose payment method", "Other UPI apps", "Change payment method", "Cash on delivery"} {
		if isOutwardLabel(l) {
			t.Errorf("%q is choosing a method", l)
		}
	}
	for _, l := range []string{"Pay", "Pay ₹245", "Pay Now", "UPI Pay", "Proceed to pay", "Pay with UPI", "Place order", "Pay ₹245 using Google Pay UPI", "Confirm payment", "Send"} {
		if !isOutwardLabel(l) {
			t.Errorf("%q stays gated", l)
		}
	}
	_, fs, b := driveRig(t)
	fs.mu.Lock()
	fs.u2XML = func() string { return blinkitPayXML }
	fs.mu.Unlock()
	for _, p := range [][2]int{{260, 2280}, {540, 1050}, {540, 1200}} {
		if _, fl := actSteps(t, b, map[string]any{"op": "tap", "x": float64(p[0]), "y": float64(p[1])}); fl != nil {
			t.Fatalf("method choice at %v refused: %+v", p, fl)
		}
	}
	if _, fl := actSteps(t, b, map[string]any{"op": "tap", "x": 800.0, "y": 2280.0}); fl == nil || fl["code"] != "needs_approval" {
		t.Fatalf("Pay Now must need approval: %+v", fl)
	}
}

// An open that brings up another app's window first (a permission dialog) counts as opened once it stays; the
// launcher during the switch does not.
func TestOpenAcceptsADialogOverTheApp(t *testing.T) {
	w := &fieldWorld{pkg: "com.whatsapp", front: "com.whatsapp", focus: -1}
	_, _, b := readyRig(t, w)
	w.set(func() {
		w.onStart = func(pkg string) {
			time.Sleep(100 * time.Millisecond)
			w.set(func() { w.pkg, w.front = "com.google.android.apps.nexuslauncher", pkg })
			time.Sleep(300 * time.Millisecond)
			w.set(func() { w.pkg = "com.google.android.permissioncontroller" })
		}
	})
	st, fl := actSteps(t, b, map[string]any{"op": "open", "pkg": "com.mygate.user"})
	if fl != nil || st[0]["foreground"] != "com.google.android.permissioncontroller" {
		t.Fatalf("%+v %+v", st, fl)
	}
}
