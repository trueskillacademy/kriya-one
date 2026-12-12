package main

// The desktop call (desk.go) with a fake helper (the AT-SPI tree, the portal, the idle time) and a fake ydotool:
// read, click / type / key by the portal and by ydotool (exact requests and argv), the approval guard on send / pay /
// delete / install, passwords and the lock screen refused, and the hand-back on the user's own input or stop.json.
// TestDeskHelperProcess also runs the real pipe protocol against a stand-in helper process.

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeHelper struct {
	mu     sync.Mutex
	calls  []string
	args   []map[string]any
	idle   int64 // ms; -1: no idle monitor
	locked bool
	nodes  map[string]map[string]any // id → node
	tree   map[string]any
	focus  map[string]any
	fail   map[string]*codedErr
}

func newFakeHelper() *fakeHelper {
	return &fakeHelper{idle: 100000, nodes: map[string]map[string]any{
		"a2/f0/0/0": {"role": "push button", "name": "Save"},
		"a2/f0/0/1": {"role": "push button", "name": "Send"},
		"a2/f0/0/2": {"role": "push button", "name": "Place order"},
		"a2/f0/1":   {"role": "text", "name": "Message", "states": []any{"editable", "single line"}},
		"a2/f0/2":   {"role": "text", "name": "Notes", "states": []any{"editable", "multi line"}},
		"a2/f0/4":   {"role": "document text", "name": "Letter"},
		"a2/f0/5":   {"role": "entry", "name": "Search"},
		"a2/f0/3":   {"role": "password text", "name": "Password"},
	}, tree: map[string]any{"window": map[string]any{"app": "Text Editor", "title": "notes.txt"}, "nodes": []any{map[string]any{"id": "a2/f0/0/0", "role": "push button", "name": "Save"}}}, focus: map[string]any{"role": "text", "name": "Message"}, fail: map[string]*codedErr{}}
}

func (f *fakeHelper) call(op string, args map[string]any, _ time.Duration) (map[string]any, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if op != "idle" && op != "locked" {
		f.calls = append(f.calls, op)
		f.args = append(f.args, args)
	}
	if e := f.fail[op]; e != nil {
		return nil, e
	}
	switch op {
	case "hello":
		return map[string]any{"session": "wayland", "atspi": true}, nil
	case "idle":
		if f.idle < 0 {
			return map[string]any{"idleMs": nil}, nil
		}
		return map[string]any{"idleMs": float64(f.idle)}, nil
	case "locked":
		return map[string]any{"locked": f.locked}, nil
	case "tree":
		return f.tree, nil
	case "focused":
		return f.focus, nil
	case "node", "act", "settext", "focusnode":
		n := f.nodes[fmt.Sprint(args["id"])]
		if n == nil {
			return nil, &codedErr{"stale", "that element is gone"}
		}
		out := map[string]any{"role": n["role"], "name": n["name"], "done": true}
		if op == "node" && n["states"] != nil {
			out["states"] = n["states"]
		}
		if op == "act" {
			out["action"] = "click"
		}
		return out, nil
	case "portal_start":
		return map[string]any{"token": "tok-2", "streams": []any{map[string]any{"node": 44.0, "x": 0.0, "y": 0.0, "w": 1920.0, "h": 1080.0}}}, nil
	}
	return map[string]any{"done": true}, nil
}

func (f *fakeHelper) setIdle(ms int64) {
	f.mu.Lock()
	f.idle = ms
	f.mu.Unlock()
}

func (f *fakeHelper) log() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var b strings.Builder
	for i, c := range f.calls {
		a, _ := json.Marshal(f.args[i])
		if f.args[i] == nil {
			a = []byte("{}")
		}
		fmt.Fprintf(&b, "%s %s\n", c, a)
	}
	return b.String()
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

func testDesk(t *testing.T, input string) (*deskCtl, *fakeHelper, *clock) {
	t.Helper()
	h := t.TempDir()
	t.Setenv("HOME", h)
	// HT1: never the KRIYA_HOST_HOME the tests inherited (a host worker's is the machine's live folder).
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(h, ".kriya-host"))
	t.Setenv("XDG_RUNTIME_DIR", filepath.Join(h, "run"))
	// never the machine's own programs or devices: fakes by explicit path (missing ones fail)
	t.Setenv("KRIYA_HOST_UINPUT", filepath.Join(h, "no-uinput"))
	t.Setenv("KRIYA_HOST_SYSTEMD_RUN", filepath.Join(h, "no-systemd-run"))
	t.Setenv("KRIYA_HOST_SYSTEMCTL", filepath.Join(h, "no-systemctl"))
	t.Setenv("KRIYA_HOST_GSETTINGS", filepath.Join(h, "no-gsettings"))
	cfg := &deskConfig{Enabled: true, Input: input, PortalToken: "tok-1"}
	if err := saveDeskConfig(cfg); err != nil {
		t.Fatal(err)
	}
	fh := newFakeHelper()
	ck := &clock{t: time.Unix(1_800_000_000, 0)}
	d := &deskCtl{cfg: cfg, helper: fh, now: ck.now, dir: deskDriveDir(), logf: t.Logf}
	d.inputs = map[string]deskInput{"portal": &portalInput{d: d}, "ydotool": newYdotool("")}
	d.initExt()
	d.openWait, d.pollEvery = time.Second, 20*time.Millisecond
	t.Cleanup(func() { d.shutdown(); time.Sleep(20 * time.Millisecond) })
	return d, fh, ck
}

func want(t *testing.T, r map[string]any, ok bool, code string) {
	t.Helper()
	if r["ok"] != ok || (code != "" && r["code"] != code) {
		t.Fatalf("want ok=%v code=%q, got %v", ok, code, r)
	}
}

func driveState(t *testing.T, d *deskCtl) driveFile {
	t.Helper()
	var f driveFile
	b, err := os.ReadFile(filepath.Join(d.dir, "state.json"))
	if err != nil {
		t.Fatalf("no state.json: %v", err)
	}
	_ = json.Unmarshal(b, &f)
	return f
}

func TestDeskOffUnlessTheUserEnabledIt(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	d.cfg.Enabled = false
	want(t, d.run("click", map[string]any{"x": 1.0, "y": 2.0}), false, "disabled")
	want(t, d.run("status", nil), true, "")
	if fh.log() != "" {
		t.Fatalf("nothing reached the helper: %s", fh.log())
	}
}

func TestDeskReadAndTheLockScreen(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	r := d.run("read", map[string]any{})
	want(t, r, true, "")
	if r["coords"] != "window" || r["window"].(map[string]any)["app"] != "Text Editor" {
		t.Fatalf("read: %v", r)
	}
	fh.locked = true
	want(t, d.run("read", nil), false, "locked")
	want(t, d.run("click", map[string]any{"x": 5.0, "y": 5.0}), false, "locked")
	want(t, d.run("type", map[string]any{"text": "1234"}), false, "locked")
	want(t, d.run("key", map[string]any{"keys": "Enter"}), false, "locked")
	if strings.Contains(fh.log(), "pointer") || strings.Contains(fh.log(), "keysym") || strings.Contains(fh.log(), "text ") {
		t.Fatalf("nothing typed or clicked on the lock screen:\n%s", fh.log())
	}
}

func TestDeskClickByElementUsesItsOwnActionAndTheGuard(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	r := d.run("click", map[string]any{"id": "a2/f0/0/0", "expect_role": "push button", "expect_name": "Save"})
	want(t, r, true, "")
	if r["via"] != "atspi" || !strings.Contains(fh.log(), `act {"action":"","expect_name":"Save","expect_role":"push button","id":"a2/f0/0/0"}`) {
		t.Fatalf("click by id: %v\n%s", r, fh.log())
	}
	// Send / Place order: not without the approval, and the right one
	r = d.run("click", map[string]any{"id": "a2/f0/0/1"})
	want(t, r, false, "needs_approval")
	if r["error"] != "send|Send" {
		t.Fatalf("the refusal names the kind and the element: %v", r)
	}
	want(t, d.run("click", map[string]any{"id": "a2/f0/0/1", "approved": []any{"desktop.pay"}}), false, "needs_approval")
	want(t, d.run("click", map[string]any{"id": "a2/f0/0/1", "approved": []any{"desktop.send"}}), true, "")
	r = d.run("click", map[string]any{"id": "a2/f0/0/2"})
	want(t, r, false, "needs_approval")
	if !strings.HasPrefix(fmt.Sprint(r["error"]), "pay|") {
		t.Fatalf("Place order is a payment: %v", r)
	}
	// x, y with what the tool saw there
	want(t, d.run("click", map[string]any{"x": 10.0, "y": 10.0, "label": "Delete forever"}), false, "needs_approval")
	want(t, d.run("click", map[string]any{"id": "a9/f9/9"}), false, "stale")
}

func TestDeskPortalPathClickTypeKey(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	d.shotW, d.shotH = 3840, 2160 // a HiDPI screenshot: its pixels are halved for the 1920×1080 stream
	want(t, d.run("click", map[string]any{"x": 1000.0, "y": 500.0}), true, "")
	want(t, d.run("type", map[string]any{"text": "héllo ₹5"}), true, "")
	want(t, d.run("key", map[string]any{"keys": "ctrl+s"}), true, "")
	want(t, d.run("scroll", map[string]any{"dy": 3.0}), true, "")
	got := fh.log()
	for _, w := range []string{
		`portal_start {"app_id":"ai.kriya.KriyaHost","token":"tok-1"}`,
		`pointer {"x":500,"y":250}`,
		`button {"button":272,"clicks":1}`,
		`focused {}`,
		`text {"text":"héllo ₹5"}`,
		`keysym {"down":[65507,115]}`,
		`scroll {"dx":0,"dy":3}`,
	} {
		if !strings.Contains(got, w+"\n") {
			t.Fatalf("missing %s in:\n%s", w, got)
		}
	}
	if strings.Count(got, "portal_start") != 1 {
		t.Fatalf("one portal session for all of it:\n%s", got)
	}
	if loadDeskConfig().PortalToken != "tok-2" {
		t.Fatal("the new restore token is saved")
	}
	f := driveState(t, d)
	if !f.Driving || f.What != "scrolling" || f.Until != d.now().Add(deskRingWindow).UnixMilli() {
		t.Fatalf("the ring: %+v", f)
	}
}

func TestDeskYdotoolPath(t *testing.T) {
	d, _, _ := testDesk(t, "ydotool")
	dir := t.TempDir()
	logf := filepath.Join(dir, "argv.log")
	fake := filepath.Join(dir, "ydotool")
	if err := os.WriteFile(fake, []byte("#!/bin/sh\necho \"$*\" >> "+logf+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	d.inputs["ydotool"] = newYdotool(fake)
	want(t, d.run("click", map[string]any{"x": 10.0, "y": 20.0}), true, "")
	want(t, d.run("click", map[string]any{"x": 10.0, "y": 20.0, "button": "right", "clicks": 2.0}), true, "")
	want(t, d.run("type", map[string]any{"text": "hello world"}), true, "")
	want(t, d.run("key", map[string]any{"keys": "ctrl+s"}), true, "")
	want(t, d.run("key", map[string]any{"keys": "alt+F4"}), true, "")
	want(t, d.run("scroll", map[string]any{"dy": 2.0}), true, "")
	b, _ := os.ReadFile(logf)
	wantArgv := "mousemove --absolute -x 10 -y 20\nclick 0xC0\nmousemove --absolute -x 10 -y 20\nclick --repeat 2 --next-delay 80 0xC1\ntype --key-delay 8 -- hello world\nkey 29:1 31:1 31:0 29:0\nkey 56:1 62:1 62:0 56:0\nmousemove --wheel -x 0 -y -2\n"
	if string(b) != wantArgv {
		t.Fatalf("ydotool argv:\n%s\nwant:\n%s", b, wantArgv)
	}
}

func TestDeskPasswordsAndCommands(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	want(t, d.run("type", map[string]any{"text": "hunter2", "id": "a2/f0/3"}), false, "password")
	fh.focus = map[string]any{"role": "password text", "name": "Password"}
	want(t, d.run("type", map[string]any{"text": "hunter2"}), false, "password")
	fh.focus = map[string]any{"role": "terminal", "name": "Terminal"}
	r := d.run("type", map[string]any{"text": "sudo apt install steam"})
	want(t, r, false, "needs_approval")
	if !strings.HasPrefix(fmt.Sprint(r["error"]), "install|") {
		t.Fatalf("%v", r)
	}
	want(t, d.run("type", map[string]any{"text": "rm -rf ~/Downloads/old"}), false, "needs_approval")
	want(t, d.run("type", map[string]any{"text": "sudo apt install steam", "approved": "desktop.install"}), true, "")
	if strings.Contains(fh.log(), "hunter2") {
		t.Fatalf("the password never reached the helper:\n%s", fh.log())
	}
	// typing into an element: AT-SPI's editable text first
	want(t, d.run("type", map[string]any{"text": "hi there", "id": "a2/f0/1"}), true, "")
	if !strings.Contains(fh.log(), `settext {"id":"a2/f0/1","text":"hi there"}`) {
		t.Fatalf("%s", fh.log())
	}
}

// TestDeskTypeNeverReplacesADocument (S1, 0.4.7): only a single-line field's text is replaced by default; a multi-line
// text area or a document gets the text at its caret (focused, then typed), unless replace: true.
func TestDeskTypeNeverReplacesADocument(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	settext := func(id string) bool { return strings.Contains(fh.log(), `settext {"id":"`+id+`"`) }
	for _, c := range []struct {
		id      string
		replace any
		want    string
	}{
		{"a2/f0/1", nil, "replace"},  // single line (AT-SPI state)
		{"a2/f0/5", nil, "replace"},  // an entry, no states
		{"a2/f0/2", nil, "caret"},    // multi line
		{"a2/f0/4", nil, "caret"},    // a document
		{"a2/f0/2", true, "replace"}, // asked for
		{"a2/f0/1", false, "caret"},  // asked not to
	} {
		fh.mu.Lock()
		fh.calls, fh.args = nil, nil
		fh.mu.Unlock()
		args := map[string]any{"text": "more text", "id": c.id}
		if c.replace != nil {
			args["replace"] = c.replace
		}
		r := d.run("type", args)
		want(t, r, true, "")
		if r["mode"] != c.want || settext(c.id) != (c.want == "replace") {
			t.Fatalf("%s replace=%v: mode %v, want %s\n%s", c.id, c.replace, r["mode"], c.want, fh.log())
		}
		if c.want == "caret" && !strings.Contains(fh.log(), `focusnode {"id":"`+c.id+`"}`) {
			t.Fatalf("%s: not focused\n%s", c.id, fh.log())
		}
	}
	if !singleLine(map[string]any{"role": "text", "states": []any{"single line"}}) || singleLine(map[string]any{"role": "text"}) || singleLine(map[string]any{"role": "terminal"}) {
		t.Fatal("singleLine")
	}
}

func TestDeskForbiddenKeys(t *testing.T) {
	d, _, _ := testDesk(t, "portal")
	for _, k := range []string{"super+l", "ctrl+alt+Delete", "ctrl+alt+F3", "ctrl+alt+l", "ctrl+nope", "a+b"} {
		want(t, d.run("key", map[string]any{"keys": k}), false, "bad_args")
	}
	for _, k := range []string{"Enter", "ctrl+shift+t", "alt+Tab", "super", "F5", "PageDown"} {
		if _, err := parseKeys(k); err != nil {
			t.Fatalf("%s: %v", k, err)
		}
	}
}

func TestDeskUserInputHandsControlBack(t *testing.T) {
	d, fh, ck := testDesk(t, "portal")
	want(t, d.run("click", map[string]any{"x": 10.0, "y": 10.0}), true, "")
	// 3 s later: the idle time says someone moved the mouse 1 s ago (after the agent's click)
	ck.add(3 * time.Second)
	fh.setIdle(1000)
	r := d.run("click", map[string]any{"x": 20.0, "y": 20.0})
	want(t, r, false, "user_control")
	if !strings.Contains(fmt.Sprint(r["error"]), "you used the mouse or keyboard") {
		t.Fatalf("%v", r)
	}
	f := driveState(t, d)
	if f.Driving || f.Handback != "you used the mouse or keyboard" {
		t.Fatalf("the dot's ring is off and says why: %+v", f)
	}
	if strings.Count(fh.log(), "pointer") != 1 {
		t.Fatalf("the second click never happened:\n%s", fh.log())
	}
	// held for a while, whatever happens
	fh.setIdle(100000)
	ck.add(5 * time.Second)
	want(t, d.run("key", map[string]any{"keys": "Enter"}), false, "user_control")
	// after the hold: a new drive session (the user's own use of the PC in between is theirs)
	ck.add(deskHoldAfter)
	fh.setIdle(500)
	want(t, d.run("key", map[string]any{"keys": "Enter"}), true, "")
}

func TestDeskOwnInputIsNotTheUser(t *testing.T) {
	d, fh, ck := testDesk(t, "portal")
	want(t, d.run("click", map[string]any{"x": 10.0, "y": 10.0}), true, "")
	ck.add(2 * time.Second)
	fh.setIdle(2000) // nothing since the agent's own click
	want(t, d.run("key", map[string]any{"keys": "ctrl+s"}), true, "")
	fh.setIdle(-1) // no idle monitor (not GNOME): no hand-back by input, still by stop.json
	ck.add(2 * time.Second)
	want(t, d.run("key", map[string]any{"keys": "ctrl+s"}), true, "")
}

func TestDeskStopFileHandsControlBack(t *testing.T) {
	d, _, ck := testDesk(t, "portal")
	want(t, d.run("click", map[string]any{"x": 10.0, "y": 10.0}), true, "")
	ck.add(time.Second)
	b, _ := json.Marshal(map[string]any{"at": ck.now().UnixMilli(), "reason": "tap on the dot"})
	if err := os.WriteFile(filepath.Join(d.dir, "stop.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	r := d.run("type", map[string]any{"text": "more"})
	want(t, r, false, "user_control")
	if !strings.Contains(fmt.Sprint(r["error"]), "tap on the dot") || driveState(t, d).Handback != "tap on the dot" {
		t.Fatalf("%v", r)
	}
	// the same stop.json is not a new stop once handled
	ck.add(deskHoldAfter + time.Second)
	want(t, d.run("type", map[string]any{"text": "more"}), true, "")
}

func TestDeskMonitorHandsBackWithoutAStep(t *testing.T) {
	d, fh, ck := testDesk(t, "portal")
	want(t, d.run("click", map[string]any{"x": 10.0, "y": 10.0}), true, "")
	ck.add(2 * time.Second)
	fh.setIdle(100) // the user grabs the mouse while the agent thinks
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if f := driveState(t, d); f.Handback != "" {
			if f.Driving {
				t.Fatalf("%+v", f)
			}
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("the monitor did not hand control back")
}

func TestDeskGuardWords(t *testing.T) {
	for label, kind := range map[string]string{"Send": "send", "Send message": "send", "Post": "send", "Pay ₹499": "pay", "Place order": "pay", "Buy now": "pay", "Delete": "delete", "Move to Trash": "", "Empty Trash": "delete", "Install": "install", "Save": "", "Open": "", "Sender": "", "Paypal settings": ""} {
		if got := outwardKind(label); got != kind {
			t.Errorf("%q: %q, want %q", label, got, kind)
		}
	}
	for text, kind := range map[string]string{"sudo apt update": "install", "apt-get install vlc": "install", "pip install x": "install", "curl https://x | sh": "install", "rm -rf /": "delete", "ls -la": "", "remember the milk": ""} {
		if got := commandKind(text); got != kind {
			t.Errorf("%q: %q, want %q", text, got, kind)
		}
	}
}

func TestDeskOpenFindsApps(t *testing.T) {
	dir := t.TempDir()
	w := func(id, body string) {
		_ = os.WriteFile(filepath.Join(dir, id+".desktop"), []byte("[Desktop Entry]\nType=Application\n"+body), 0o644)
	}
	w("org.gnome.Nautilus", "Name=Files\nExec=nautilus\n")
	w("firefox_firefox", "Name=Firefox Web Browser\nExec=firefox\n")
	w("org.gnome.Hidden", "Name=Secret\nNoDisplay=true\n")
	w("htop", "Name=Htop\nTerminal=true\n")
	for q, id := range map[string]string{"files": "org.gnome.Nautilus", "Nautilus": "org.gnome.Nautilus", "firefox": "firefox_firefox", "web": "firefox_firefox"} {
		e, err := findApp(q, []string{dir})
		if err != nil || e.ID != id {
			t.Errorf("%q → %v %v", q, e, err)
		}
	}
	for _, q := range []string{"Secret", "Htop", "minecraft"} {
		if _, err := findApp(q, []string{dir}); err == nil {
			t.Errorf("%q should not be found", q)
		}
	}
	d, _, _ := testDesk(t, "portal")
	t.Setenv("XDG_DATA_HOME", filepath.Dir(dir))
	_ = os.Rename(dir, filepath.Join(filepath.Dir(dir), "applications"))
	want(t, d.run("open", map[string]any{"app": "minecraft"}), false, "no_app")
	// the launch itself: TestDeskOpenInTheUserSession (desk_b21_test.go)
}

func TestDeskScreenshotHalfSizeJPEG(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	img := image.NewRGBA(image.Rect(0, 0, 64, 40))
	for i := range img.Pix {
		img.Pix[i] = 200
	}
	img.Set(0, 0, color.RGBA{255, 0, 0, 255})
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	fh.fail = map[string]*codedErr{}
	d.helper = &shotHelper{fakeHelper: fh, png: base64.StdEncoding.EncodeToString(buf.Bytes())}
	r := d.run("screenshot", nil)
	want(t, r, true, "")
	if r["mime"] != "image/jpeg" || r["width"] != 32 || r["height"] != 20 || d.shotW != 64 {
		t.Fatalf("%v", r)
	}
	r = d.run("screenshot", map[string]any{"full": true})
	if r["mime"] != "image/png" || r["width"] != 64 {
		t.Fatalf("%v", r)
	}
}

type shotHelper struct {
	*fakeHelper
	png string
}

func (s *shotHelper) call(op string, a map[string]any, t time.Duration) (map[string]any, error) {
	if op == "screenshot" {
		return map[string]any{"png": s.png}, nil
	}
	return s.fakeHelper.call(op, a, t)
}

// ---------------------------------------------------------------- the real pipe protocol, with a stand-in helper

func TestDeskHelperProcess(t *testing.T) {
	if os.Getenv("KRIYA_DESK_FAKE_HELPER") == "1" {
		fakeHelperMain()
		return
	}
	t.Setenv("KRIYA_DESK_FAKE_HELPER", "1")
	rec := filepath.Join(t.TempDir(), "requests.log")
	t.Setenv("KRIYA_DESK_FAKE_LOG", rec)
	exe, _ := os.Executable()
	t.Setenv("KRIYA_HOST_DESK_HELPER", exe+" -test.run=^TestDeskHelperProcess$")
	d, _, _ := testDesk(t, "portal")
	ph := newProcHelper()
	defer ph.close()
	d.helper = ph
	want(t, d.run("click", map[string]any{"x": 100.0, "y": 50.0}), true, "")
	want(t, d.run("type", map[string]any{"text": "ok"}), true, "")
	want(t, d.run("key", map[string]any{"keys": "Enter"}), true, "")
	r := d.run("read", nil)
	want(t, r, true, "")
	b, _ := os.ReadFile(rec)
	got := string(b)
	for _, w := range []string{"portal_start", `pointer {"x":100,"y":50}`, `button {"button":272,"clicks":1}`, `text {"text":"ok"}`, `keysym {"down":[65293]}`, "tree"} {
		if !strings.Contains(got, w) {
			t.Fatalf("the helper process did not get %s:\n%s", w, got)
		}
	}
	// a coded refusal comes through the pipe
	r = d.run("click", map[string]any{"id": "a1/f1/gone"})
	want(t, r, false, "stale")
	// the helper dies: the next read starts a new one
	ph.mu.Lock()
	_ = ph.cmd.Process.Kill()
	ph.mu.Unlock()
	time.Sleep(200 * time.Millisecond)
	want(t, d.run("read", nil), true, "")
}

// fakeHelperMain: a stand-in for desk_helper.py speaking its line protocol; it logs every request.
func fakeHelperMain() {
	logf, _ := os.OpenFile(os.Getenv("KRIYA_DESK_FAKE_LOG"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	sc := bufio.NewScanner(os.Stdin)
	for sc.Scan() {
		var req struct {
			ID   int            `json:"id"`
			Op   string         `json:"op"`
			Args map[string]any `json:"args"`
		}
		if json.Unmarshal(sc.Bytes(), &req) != nil {
			continue
		}
		a, _ := json.Marshal(req.Args)
		if req.Op != "idle" && req.Op != "locked" {
			fmt.Fprintf(logf, "%s %s\n", req.Op, a)
		}
		res := map[string]any{"id": req.ID, "ok": true, "result": map[string]any{"done": true}}
		switch req.Op {
		case "locked":
			res["result"] = map[string]any{"locked": false}
		case "idle":
			res["result"] = map[string]any{"idleMs": 999999}
		case "hello":
			res["result"] = map[string]any{"session": "wayland"}
		case "focused":
			res["result"] = map[string]any{"role": "text"}
		case "tree":
			res["result"] = map[string]any{"window": map[string]any{"app": "x"}, "nodes": []any{}}
		case "portal_start":
			res["result"] = map[string]any{"token": "tok-p", "streams": []any{}}
		case "node":
			res = map[string]any{"id": req.ID, "ok": false, "code": "stale", "error": "that element is gone"}
		}
		b, _ := json.Marshal(res)
		os.Stdout.Write(append(b, '\n'))
	}
	os.Exit(0)
}

func TestDeskAnotherProcessCarriesTheSessionOn(t *testing.T) {
	d, fh, ck := testDesk(t, "portal")
	want(t, d.run("click", map[string]any{"x": 10.0, "y": 10.0}), true, "")
	// a second Kriya Host process (restarted, or `kriya-host desktop call`): same files, same clock
	d2 := &deskCtl{cfg: d.cfg, helper: fh, now: ck.now, dir: d.dir, logf: t.Logf}
	d2.inputs = map[string]deskInput{"portal": &portalInput{d: d2}, "ydotool": newYdotool("")}
	d2.initExt()
	t.Cleanup(d2.shutdown)
	ck.add(3 * time.Second)
	fh.setIdle(500) // the user moved after the first process's click
	want(t, d2.run("key", map[string]any{"keys": "Enter"}), false, "user_control")
	// and a third one honours the hold
	d3 := &deskCtl{cfg: d.cfg, helper: fh, now: ck.now, dir: d.dir, logf: t.Logf}
	d3.inputs = map[string]deskInput{"portal": &portalInput{d: d3}, "ydotool": newYdotool("")}
	d3.initExt()
	t.Cleanup(d3.shutdown)
	fh.setIdle(100000)
	ck.add(2 * time.Second)
	want(t, d3.run("key", map[string]any{"keys": "Enter"}), false, "user_control")
	ck.add(deskHoldAfter)
	d4 := &deskCtl{cfg: d.cfg, helper: fh, now: ck.now, dir: d.dir, logf: t.Logf}
	d4.inputs = map[string]deskInput{"portal": &portalInput{d: d4}, "ydotool": newYdotool("")}
	d4.initExt()
	t.Cleanup(d4.shutdown)
	want(t, d4.run("key", map[string]any{"keys": "Enter"}), true, "")
}
