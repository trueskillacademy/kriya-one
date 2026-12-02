package main

// Item 87 (desk control fast and reliable), with fakes given by explicit path (KRIYA_HOST_SYSTEMD_RUN,
// KRIYA_HOST_SYSTEMCTL, KRIYA_HOST_UINPUT) and a fake AT-SPI helper and CDP server:
//   (a) accessibility: Chromium / Electron started with --force-renderer-accessibility; an element without an action
//       is clicked through its parent's action or focus + its key, never coordinates; a Chrome without a tree is named
//   (b) the absolute pointer: uinput events exactly at the asked point, the screen size kept, the move read back
//       where it can be (a miss is not clicked)
//   (c) open: in the user's session (its env from the service manager or found), a new window waited for, failures
//       said, no duplicates
//   (d) Kriya's Chrome through CDP on 127.0.0.1: numbered elements, exact clicks, typing, the same guard
//   and the timing log.

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// b21Helper: the fake helper with a window list (that can change), a pointer to read back and `act` answers.
type b21Helper struct {
	*fakeHelper
	wmu  sync.Mutex
	wins func() []any
	pos  map[string]any // pointer_pos
	act  map[string]any // act's answer
}

func (h *b21Helper) call(op string, a map[string]any, t time.Duration) (map[string]any, error) {
	switch op {
	case "windows":
		h.wmu.Lock()
		defer h.wmu.Unlock()
		h.fakeHelper.mu.Lock()
		h.fakeHelper.calls = append(h.fakeHelper.calls, op)
		h.fakeHelper.args = append(h.fakeHelper.args, a)
		h.fakeHelper.mu.Unlock()
		var ws []any
		if h.wins != nil {
			ws = h.wins()
		}
		return map[string]any{"windows": ws}, nil
	case "pointer_pos":
		if h.pos != nil {
			return h.pos, nil
		}
	case "act":
		if h.act != nil {
			r, err := h.fakeHelper.call(op, a, t)
			if err != nil {
				return nil, err
			}
			for k, v := range h.act {
				r[k] = v
			}
			return r, nil
		}
	}
	return h.fakeHelper.call(op, a, t)
}

func script(t *testing.T, name, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func readFile(t *testing.T, p string) string {
	t.Helper()
	b, _ := os.ReadFile(p)
	return string(b)
}

// ---------------------------------------------------------------- (a) accessibility

func TestDeskA11yLaunchArgs(t *testing.T) {
	chrome := appEntry{ID: "google-chrome", Name: "Google Chrome", Exec: "/usr/bin/google-chrome-stable %U"}
	argv, err := execArgv(chrome, "https://example.test/", a11yArgs(chrome))
	if err != nil || strings.Join(argv, " ") != "/usr/bin/google-chrome-stable --force-renderer-accessibility https://example.test/" {
		t.Fatalf("%q %v", argv, err)
	}
	for _, e := range []appEntry{
		{ID: "chromium_chromium", Name: "Chromium", Exec: "/snap/bin/chromium %U"},
		{ID: "code", Name: "Visual Studio Code", Exec: "/usr/share/code/code --unity-launch %F"},
		{ID: "org.chromium.Chromium", Name: "Chromium", Exec: "/usr/bin/flatpak run --branch=stable --command=chromium org.chromium.Chromium @@u %U @@"},
		{ID: "brave-browser", Name: "Brave Web Browser", Exec: "/usr/bin/brave-browser-stable %U"},
	} {
		if a := a11yArgs(e); len(a) != 1 || a[0] != "--force-renderer-accessibility" {
			t.Errorf("%s: %v", e.ID, a)
		}
	}
	for _, e := range []appEntry{
		{ID: "firefox_firefox", Name: "Firefox Web Browser", Exec: "/snap/bin/firefox %u"},
		{ID: "org.gnome.Nautilus", Name: "Files", Exec: "nautilus --new-window %U"},
		{ID: "org.gnome.TextEditor", Name: "Text Editor", Exec: "gnome-text-editor %U"},
	} {
		if a := a11yArgs(e); len(a) != 0 {
			t.Errorf("%s: no flags, got %v", e.ID, a)
		}
	}
	if a, _ := splitExec(`"/opt/My App/app" --flag="a b" %f`); strings.Join(a, "|") != "/opt/My App/app|--flag=a b|%f" {
		t.Fatalf("%q", a)
	}
	if a11yEnv["ACCESSIBILITY_ENABLED"] != "1" {
		t.Fatal("apps get ACCESSIBILITY_ENABLED=1")
	}
}

func TestDeskClickWithoutAnActionFocusesAndPresses(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	h := &b21Helper{fakeHelper: fh, act: map[string]any{"action": "focus", "via": "focus", "press": "Enter"}}
	d.helper = h
	r := d.run("click", map[string]any{"id": "a2/f0/0/0", "expect_role": "push button", "expect_name": "Save"})
	want(t, r, true, "")
	if r["via"] != "atspi+portal" || !strings.Contains(fh.log(), `keysym {"down":[65293]}`) || strings.Contains(fh.log(), "pointer") {
		t.Fatalf("focus + Enter, no pointer: %v\n%s", r, fh.log())
	}
	// the guard still comes first
	want(t, d.run("click", map[string]any{"id": "a2/f0/0/1"}), false, "needs_approval")
}

func TestDeskReadNamesAChromeWithoutATree(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	fh.tree = map[string]any{"window": map[string]any{"app": "Google Chrome", "title": "X", "pid": 77.0}, "nodes": []any{map[string]any{"id": "a1/f0", "role": "frame", "name": "X"}}}
	r := d.run("read", nil)
	want(t, r, true, "")
	if r["hint"] != "chrome_no_a11y" || r["web"] != nil {
		t.Fatalf("%v", r)
	}
	fh.tree = map[string]any{"window": map[string]any{"app": "Text Editor"}, "nodes": []any{}}
	if r := d.run("read", nil); r["hint"] != nil {
		t.Fatalf("only for Chromium: %v", r)
	}
}

// ---------------------------------------------------------------- (b) the absolute pointer

type fakeAbs struct {
	mu  sync.Mutex
	log []string
}

func (f *fakeAbs) add(s string) error {
	f.mu.Lock()
	f.log = append(f.log, s)
	f.mu.Unlock()
	return nil
}
func (f *fakeAbs) move(fx, fy float64) error {
	return f.add(fmt.Sprintf("move %d %d", scaleAbs(fx), scaleAbs(fy)))
}
func (f *fakeAbs) button(n string, c int) error { return f.add(fmt.Sprintf("button %s %d", n, c)) }
func (f *fakeAbs) wheel(dx, dy int) error       { return f.add(fmt.Sprintf("wheel %d %d", dx, dy)) }
func (f *fakeAbs) close() error                 { return f.add("close") }

func TestDeskAbsolutePointerClicksExactly(t *testing.T) {
	d, _, _ := testDesk(t, "ydotool")
	dir := t.TempDir()
	logf := filepath.Join(dir, "argv.log")
	d.inputs["ydotool"] = newYdotool(script(t, "ydotool", "echo \"$*\" >> "+logf+"\n"))
	fa := &fakeAbs{}
	d.abs = fa
	// no screenshot yet, nothing kept: the coordinates can't be mapped
	want(t, d.run("click", map[string]any{"x": 10.0, "y": 10.0}), false, "no_screen_size")
	d.keepScreenSize(1920, 1080)
	d.shotW, d.shotH = 0, 0 // a restarted Kriya Host: the size from disk
	r := d.run("click", map[string]any{"x": 960.0, "y": 540.0, "clicks": 2.0})
	want(t, r, true, "")
	if r["via"] != "uinput" || r["pointer"] != "absolute" {
		t.Fatalf("%v", r)
	}
	want(t, d.run("scroll", map[string]any{"dy": 2.0}), true, "")
	want(t, d.run("key", map[string]any{"keys": "ctrl+s"}), true, "")
	fa.mu.Lock()
	got := strings.Join(fa.log, "\n")
	fa.mu.Unlock()
	if got != "move 16392 16399\nbutton left 2\nwheel 0 2" {
		t.Fatalf("the device got:\n%s", got)
	}
	if a := readFile(t, logf); a != "key 29:1 31:1 31:0 29:0\n" {
		t.Fatalf("keys stay with ydotool, no mousemove: %q", a)
	}
}

func TestDeskPointerIsReadBackWhereItCanBe(t *testing.T) {
	d, fh, _ := testDesk(t, "ydotool")
	dir := t.TempDir()
	logf := filepath.Join(dir, "argv.log")
	d.inputs["ydotool"] = newYdotool(script(t, "ydotool", "echo \"$*\" >> "+logf+"\n"))
	h := &b21Helper{fakeHelper: fh}
	d.helper = h
	d.session = "x11"
	h.pos = map[string]any{"x": 300.0, "y": 200.0} // accelerated: not where it was asked
	r := d.run("click", map[string]any{"x": 100.0, "y": 50.0})
	want(t, r, false, "pointer_miss")
	if strings.Contains(readFile(t, logf), "click") {
		t.Fatalf("no click after a miss:\n%s", readFile(t, logf))
	}
	if strings.Count(readFile(t, logf), "mousemove") != 2 {
		t.Fatalf("moved again once:\n%s", readFile(t, logf))
	}
	h.pos = map[string]any{"x": 101.0, "y": 49.0}
	r = d.run("click", map[string]any{"x": 100.0, "y": 50.0})
	want(t, r, true, "")
	if r["pointer"] != "verified" {
		t.Fatalf("%v", r)
	}
	// Wayland: nothing to read back; ydotool's relative move says so
	d.session = "wayland"
	r = d.run("click", map[string]any{"x": 100.0, "y": 50.0})
	if r["pointer"] != "unverified" || r["via"] != "ydotool" {
		t.Fatalf("%v", r)
	}
}

func TestDeskPortalUsesTheKeptScreenSize(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	d.keepScreenSize(3840, 2160) // HiDPI, from an earlier process
	want(t, d.run("click", map[string]any{"x": 1000.0, "y": 500.0}), true, "")
	if !strings.Contains(fh.log(), `pointer {"x":500,"y":250}`) {
		t.Fatalf("the screenshot's pixels mapped to the stream:\n%s", fh.log())
	}
}

// ---------------------------------------------------------------- (c) open in the user's session

type sessionFakes struct {
	runLog, ctlLog, unitState, launched string
}

// fakeSession: systemctl (the manager's env, a unit's state) and systemd-run (logs argv, marks the launch) by path.
func fakeSession(t *testing.T, d *deskCtl) *sessionFakes {
	t.Helper()
	dir := t.TempDir()
	f := &sessionFakes{runLog: filepath.Join(dir, "run.log"), ctlLog: filepath.Join(dir, "ctl.log"), unitState: filepath.Join(dir, "unit"), launched: filepath.Join(dir, "launched")}
	envf := filepath.Join(dir, "env")
	_ = os.WriteFile(envf, []byte("HOME=/home/u\nWAYLAND_DISPLAY=wayland-0\nDISPLAY=:0\nXDG_SESSION_TYPE=wayland\nDBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus\nODD=$'a\\nb'\n"), 0o600)
	_ = os.WriteFile(f.unitState, []byte("ActiveState=active\nResult=success\nExecMainStatus=0\nLoadState=loaded\n"), 0o600)
	ctl := script(t, "systemctl", fmt.Sprintf("echo \"$*\" >> %s\ncase \"$*\" in *show-environment*) cat %s;; *\" show \"*) cat %s;; esac\n", f.ctlLog, envf, f.unitState))
	run := script(t, "systemd-run", fmt.Sprintf(`echo "$*" >> %s
for a in "$@"; do case "$a" in --user-data-dir=*) p="${a#--user-data-dir=}"; [ -n "$FAKE_CDP_PORT" ] && printf '%%s\n/devtools/browser/x\n' "$FAKE_CDP_PORT" > "$p/DevToolsActivePort";; esac; done
[ -n "$FAKE_RUN_FAIL" ] && { echo "Failed to start transient service unit" >&2; exit 1; }
echo x >> %s
`, f.runLog, f.launched))
	t.Setenv("KRIYA_HOST_SYSTEMCTL", ctl)
	t.Setenv("KRIYA_HOST_SYSTEMD_RUN", run)
	d.launcher = newAppLauncher()
	return f
}

func (f *sessionFakes) launches() int { return strings.Count(readFileQuiet(f.launched), "x") }

func readFileQuiet(p string) string { b, _ := os.ReadFile(p); return string(b) }

func appsDir(t *testing.T, entries map[string]string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "applications")
	_ = os.MkdirAll(dir, 0o755)
	for id, body := range entries {
		_ = os.WriteFile(filepath.Join(dir, id+".desktop"), []byte("[Desktop Entry]\nType=Application\n"+body), 0o644)
	}
	t.Setenv("XDG_DATA_HOME", filepath.Dir(dir))
	t.Setenv("XDG_DATA_DIRS", filepath.Join(t.TempDir(), "none"))
}

func TestDeskSessionEnvironment(t *testing.T) {
	rt := t.TempDir()
	x11 := t.TempDir()
	_ = os.WriteFile(filepath.Join(rt, "bus"), nil, 0o600)
	_ = os.WriteFile(filepath.Join(rt, "wayland-1"), nil, 0o600)
	_ = os.WriteFile(filepath.Join(rt, "wayland-1.lock"), nil, 0o600)
	_ = os.WriteFile(filepath.Join(rt, ".mutter-Xwaylandauth.ABC123"), nil, 0o600)
	_ = os.WriteFile(filepath.Join(x11, "X1"), nil, 0o600)
	_ = os.WriteFile(filepath.Join(x11, "X0"), nil, 0o600)
	// a service started before the session: no display at all in its own env, no service manager to ask
	p := sessionProbe{runtimeDir: rt, x11Dir: x11, base: []string{"PATH=/usr/bin", "HOME=/home/u"}}
	v, src := p.vars()
	wantV := map[string]string{"XDG_RUNTIME_DIR": rt, "DBUS_SESSION_BUS_ADDRESS": "unix:path=" + filepath.Join(rt, "bus"), "WAYLAND_DISPLAY": "wayland-1", "XAUTHORITY": filepath.Join(rt, ".mutter-Xwaylandauth.ABC123"), "DISPLAY": ":0", "XDG_SESSION_TYPE": "wayland"}
	for k, w := range wantV {
		if v[k] != w || src[k] != "found" {
			t.Errorf("%s = %q (%s), want %q found", k, v[k], src[k], w)
		}
	}
	// the manager's values win (GNOME put them there); a stale own WAYLAND_DISPLAY (no socket) is replaced
	d, _, _ := testDesk(t, "portal")
	fakeSession(t, d)
	p2 := defaultProbe()
	p2.runtimeDir, p2.x11Dir, p2.base = rt, x11, []string{"XDG_RUNTIME_DIR=" + rt, "WAYLAND_DISPLAY=wayland-9"}
	v, src = p2.vars()
	if v["DISPLAY"] != ":0" || src["DISPLAY"] != "manager" || v["WAYLAND_DISPLAY"] != "wayland-0" || v["DBUS_SESSION_BUS_ADDRESS"] != "unix:path=/run/user/1000/bus" {
		t.Fatalf("%v %v", v, src)
	}
	p3 := sessionProbe{runtimeDir: rt, x11Dir: x11, base: []string{"XDG_RUNTIME_DIR=" + rt, "WAYLAND_DISPLAY=wayland-9"}}
	if v3, _ := p3.vars(); v3["WAYLAND_DISPLAY"] != "wayland-1" {
		t.Fatalf("a stale own value is replaced by the socket that is there: %v", v3)
	}
	if _, ok := v["ODD"]; ok {
		t.Fatal("only the session's keys")
	}
	if missingGraphics(map[string]string{}) == "" || missingGraphics(v) != "" {
		t.Fatal("missingGraphics")
	}
}

func TestDeskOpenInTheUserSession(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	f := fakeSession(t, d)
	appsDir(t, map[string]string{"org.gnome.Nautilus": "Name=Files\nExec=nautilus --new-window %U\n", "firefox_firefox": "Name=Firefox Web Browser\nExec=/snap/bin/firefox %u\n"})
	h := &b21Helper{fakeHelper: fh}
	h.wins = func() []any {
		ws := []any{map[string]any{"app": "Files", "title": "Home", "active": true}}
		if f.launches() > 0 {
			ws = append(ws, map[string]any{"app": "Firefox", "title": "Mozilla Firefox", "active": true})
		}
		return ws
	}
	d.helper = h
	// Files has a window: not started again
	r := d.run("open", map[string]any{"app": "Files"})
	want(t, r, true, "")
	if r["already"] != true || f.launches() != 0 {
		t.Fatalf("%v", r)
	}
	// Firefox: started in the session, its window waited for
	r = d.run("open", map[string]any{"app": "Firefox", "url": "https://example.test/a"})
	want(t, r, true, "")
	if r["window"] != "Mozilla Firefox" || r["how"] != "systemd-run" || f.launches() != 1 {
		t.Fatalf("%v", r)
	}
	argv := readFile(t, f.runLog)
	for _, w := range []string{"--user ", "--unit=app-kriya-firefox_firefox-", "--setenv=WAYLAND_DISPLAY=wayland-0", "--setenv=DISPLAY=:0", "--setenv=DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus", "--setenv=ACCESSIBILITY_ENABLED=1", "-- /snap/bin/firefox https://example.test/a\n"} {
		if !strings.Contains(argv, w) {
			t.Fatalf("missing %q in %s", w, argv)
		}
	}
	if strings.Contains(argv, "HOME=") {
		t.Fatalf("only the session's variables: %s", argv)
	}
	if r["ms"] == nil || !strings.Contains(fmt.Sprint(r["timing"]), "launch") {
		t.Fatalf("timing: %v", r)
	}
}

func TestDeskOpenSaysWhenNothingCameUp(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	f := fakeSession(t, d)
	appsDir(t, map[string]string{"google-chrome": "Name=Google Chrome\nExec=/usr/bin/google-chrome-stable %U\n", "gimp": "Name=GNU Image Manipulation Program\nExec=gimp %U\n"})
	d.cfg.UserChrome = true // the user's own Chrome (no CDP): the plain launch
	h := &b21Helper{fakeHelper: fh}
	var showWin bool
	h.wins = func() []any {
		if showWin {
			return []any{map[string]any{"app": "Google Chrome", "title": "New Tab", "active": true}}
		}
		return nil
	}
	d.helper = h
	// started, still running, no window: said so
	r := d.run("open", map[string]any{"app": "Chrome"})
	want(t, r, false, "no_window")
	if !strings.Contains(fmt.Sprint(r["error"]), "Don't open it again") || f.launches() != 1 {
		t.Fatalf("%v", r)
	}
	if !strings.Contains(readFile(t, f.runLog), "-- /usr/bin/google-chrome-stable --force-renderer-accessibility\n") {
		t.Fatalf("%s", readFile(t, f.runLog))
	}
	// asked again while it comes up: waited for, not a second Chrome
	r = d.run("open", map[string]any{"app": "Chrome"})
	want(t, r, false, "no_window")
	if f.launches() != 1 {
		t.Fatalf("no duplicate: %d launches", f.launches())
	}
	showWin = true
	r = d.run("open", map[string]any{"app": "Chrome"})
	want(t, r, true, "")
	if r["late"] != true || f.launches() != 1 {
		t.Fatalf("%v (%d launches)", r, f.launches())
	}
	// a unit that failed: not started, said with its status, reset
	_ = os.WriteFile(f.unitState, []byte("ActiveState=failed\nResult=exit-code\nExecMainStatus=127\nLoadState=loaded\n"), 0o600)
	r = d.run("open", map[string]any{"app": "GNU Image"})
	want(t, r, false, "not_started")
	if !strings.Contains(fmt.Sprint(r["error"]), "exit status 127") || !strings.Contains(readFile(t, f.ctlLog), "reset-failed app-kriya-gimp-") {
		t.Fatalf("%v\n%s", r, readFile(t, f.ctlLog))
	}
	// systemd-run itself refused
	t.Setenv("FAKE_RUN_FAIL", "1")
	r = d.run("open", map[string]any{"app": "GNU Image", "new": true})
	want(t, r, false, "not_started")
}

func TestDeskOpenWithoutASession(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	appsDir(t, map[string]string{"gimp": "Name=GIMP\nExec=gimp\n"})
	d.helper = &b21Helper{fakeHelper: fh}
	d.launcher.probe = func() sessionProbe {
		return sessionProbe{runtimeDir: filepath.Join(t.TempDir(), "x"), x11Dir: filepath.Join(t.TempDir(), "y")}
	}
	r := d.run("open", map[string]any{"app": "GIMP"})
	want(t, r, false, "no_session")
}

// ---------------------------------------------------------------- (d) Kriya's Chrome through CDP

type fakeCDP struct {
	mu      sync.Mutex
	methods []string
	params  []map[string]any
	newTabs []string
	secret  bool
	stale   bool
	srv     *httptest.Server
}

func (f *fakeCDP) got() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var b strings.Builder
	for i, m := range f.methods {
		p, _ := json.Marshal(f.params[i])
		fmt.Fprintf(&b, "%s %s\n", m, p)
	}
	return b.String()
}

func newFakeCDP(t *testing.T) *fakeCDP {
	f := &fakeCDP{}
	mux := http.NewServeMux()
	mux.HandleFunc("/json/version", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"Browser": "Chrome/140"})
	})
	mux.HandleFunc("/json/list", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]any{
			map[string]any{"id": "P1", "type": "page", "title": "Inbox", "url": "https://mail.example.test/", "webSocketDebuggerUrl": "ws://" + r.Host + "/devtools/page/P1"},
			map[string]any{"id": "S1", "type": "service_worker", "url": "https://x"},
			map[string]any{"id": "P2", "type": "page", "title": "Other", "url": "https://example.test/"},
		})
	})
	mux.HandleFunc("/json/new", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "PUT" {
			http.Error(w, "PUT", 405)
			return
		}
		f.mu.Lock()
		f.newTabs = append(f.newTabs, r.URL.RawQuery)
		f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"id": "P3", "type": "page"})
	})
	mux.HandleFunc("/devtools/page/", func(w http.ResponseWriter, r *http.Request) {
		conn, rw := wsAccept(t, w, r)
		defer conn.Close()
		for {
			msg, err := wsReadFrame(rw)
			if err != nil {
				return
			}
			var m struct {
				ID     int            `json:"id"`
				Method string         `json:"method"`
				Params map[string]any `json:"params"`
			}
			_ = json.Unmarshal(msg, &m)
			f.mu.Lock()
			f.methods = append(f.methods, m.Method)
			p := m.Params
			if m.Method == "Runtime.evaluate" { // just which script, not all of it
				e := fmt.Sprint(p["expression"])
				p = map[string]any{"arg": e[strings.LastIndex(e, ")(")+2 : len(e)-1]}
			}
			f.params = append(f.params, p)
			secret, stale := f.secret, f.stale
			f.mu.Unlock()
			res := map[string]any{}
			if m.Method == "Runtime.evaluate" {
				e := fmt.Sprint(m.Params["expression"])
				var v map[string]any
				switch {
				case strings.HasPrefix(e, deskWeb.Elements):
					v = map[string]any{"gen": "g1", "url": "https://mail.example.test/", "rows": []any{map[string]any{"role": "button", "name": "Compose", "state": []any{}, "x": 40, "y": 100}, map[string]any{"role": "button", "name": "Send", "state": []any{}, "x": 400, "y": 600}}, "more": 0, "below": 3}
				case strings.HasPrefix(e, deskWeb.Resolve) && stale:
					v = map[string]any{"stale": "[2] is gone from the page"}
				case strings.HasPrefix(e, deskWeb.Resolve):
					v = map[string]any{"x": 400.5, "y": 600.25, "under": `button "Send"`}
				case strings.HasPrefix(e, deskWeb.Focus):
					if secret {
						v = map[string]any{"secret": true}
					} else {
						v = map[string]any{"ok": true}
					}
				case strings.HasPrefix(e, deskWeb.Focused):
					v = map[string]any{"secret": secret}
				}
				res = map[string]any{"result": map[string]any{"type": "object", "value": v}}
			}
			// an event first: skipped by the client
			_ = wsWriteFrame(rw, []byte(`{"method":"Page.frameNavigated","params":{}}`))
			b, _ := json.Marshal(map[string]any{"id": m.ID, "result": res})
			if wsWriteFrame(rw, b) != nil {
				return
			}
		}
	})
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f.srv = &httptest.Server{Listener: l, Config: &http.Server{Handler: mux}}
	f.srv.Start()
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeCDP) port() int { return f.srv.Listener.Addr().(*net.TCPAddr).Port }

func wsAccept(t *testing.T, w http.ResponseWriter, r *http.Request) (net.Conn, *bufio.ReadWriter) {
	sum := sha1.Sum([]byte(r.Header.Get("Sec-WebSocket-Key") + wsGUID))
	conn, rw, err := w.(http.Hijacker).Hijack()
	if err != nil {
		t.Error(err)
		return nil, nil
	}
	_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + base64.StdEncoding.EncodeToString(sum[:]) + "\r\n\r\n")
	_ = rw.Flush()
	return conn, rw
}

func wsReadFrame(r *bufio.ReadWriter) ([]byte, error) {
	h := make([]byte, 2)
	if _, err := io.ReadFull(r, h); err != nil {
		return nil, err
	}
	n := uint64(h[1] & 0x7f)
	if n == 126 {
		b := make([]byte, 2)
		_, _ = io.ReadFull(r, b)
		n = uint64(binary.BigEndian.Uint16(b))
	} else if n == 127 {
		b := make([]byte, 8)
		_, _ = io.ReadFull(r, b)
		n = binary.BigEndian.Uint64(b)
	}
	var mask [4]byte
	if h[1]&0x80 != 0 {
		_, _ = io.ReadFull(r, mask[:])
	}
	p := make([]byte, n)
	if _, err := io.ReadFull(r, p); err != nil {
		return nil, err
	}
	for i := range p {
		p[i] ^= mask[i%4]
	}
	if h[0]&0x0f == 0x8 {
		return nil, io.EOF
	}
	return p, nil
}

func wsWriteFrame(w *bufio.ReadWriter, p []byte) error {
	h := []byte{0x81}
	switch {
	case len(p) < 126:
		h = append(h, byte(len(p)))
	case len(p) < 65536:
		h = append(h, 126, byte(len(p)>>8), byte(len(p)))
	default:
		h = append(h, 127)
		h = binary.BigEndian.AppendUint64(h, uint64(len(p)))
	}
	_, _ = w.Write(h)
	_, _ = w.Write(p)
	return w.Flush()
}

func TestDeskKriyaChromeOpensWithCDPOnLoopbackOnly(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	f := fakeSession(t, d)
	cdp := newFakeCDP(t)
	t.Setenv("FAKE_CDP_PORT", strconv.Itoa(cdp.port()))
	appsDir(t, map[string]string{"google-chrome": "Name=Google Chrome\nExec=/usr/bin/google-chrome-stable %U\n"})
	d.helper = &b21Helper{fakeHelper: fh}
	r := d.run("open", map[string]any{"app": "Chrome"})
	want(t, r, true, "")
	if r["web"] != true || f.launches() != 1 {
		t.Fatalf("%v", r)
	}
	profile := filepath.Join(deskDir(), "chrome-profile")
	argv := readFile(t, f.runLog)
	if !strings.Contains(argv, "-- /usr/bin/google-chrome-stable --user-data-dir="+profile+" --remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --force-renderer-accessibility --no-first-run --no-default-browser-check\n") {
		t.Fatalf("%s", argv)
	}
	if st, err := os.Stat(profile); err != nil || st.Mode().Perm() != 0o700 {
		t.Fatalf("its own private profile: %v", err)
	}
	var c kriyaChrome
	_ = json.Unmarshal([]byte(readFile(t, chromeStatePath())), &c)
	if c.Port != cdp.port() || c.Profile != profile {
		t.Fatalf("%+v", c)
	}
	// again: nothing started; a url opens in a new tab
	r = d.run("open", map[string]any{"app": "Chrome", "url": "https://example.test/x?y=1"})
	want(t, r, true, "")
	if r["already"] != true || f.launches() != 1 || len(cdp.newTabs) != 1 || cdp.newTabs[0] != "https%3A%2F%2Fexample.test%2Fx%3Fy%3D1" {
		t.Fatalf("%v %v", r, cdp.newTabs)
	}
	if loopbackOnly(cdp.port()) != nil {
		t.Fatal("a 127.0.0.1 listener is loopback only")
	}
	if chromeProfileFor("/snap/bin/chromium") != filepath.Join(home(), "snap", "chromium", "common", "kriya-profile") {
		t.Fatal("a snap's profile lives in its own folder")
	}
}

func chromeRunning(t *testing.T, d *deskCtl) *fakeCDP {
	t.Helper()
	cdp := newFakeCDP(t)
	b, _ := json.Marshal(kriyaChrome{Port: cdp.port(), Profile: filepath.Join(deskDir(), "chrome-profile")})
	_ = os.MkdirAll(deskDir(), 0o700)
	_ = os.WriteFile(chromeStatePath(), b, 0o600)
	return cdp
}

func TestDeskWebReadClickType(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	want(t, d.run("web_read", nil), false, "no_web")
	cdp := chromeRunning(t, d)
	r := d.run("web_read", nil)
	want(t, r, true, "")
	rows, _ := r["rows"].([]any)
	if r["tab"] != "P1" || r["gen"] != "g1" || len(rows) != 2 || len(r["tabs"].([]any)) != 2 {
		t.Fatalf("%v", r)
	}
	// Compose: an exact CDP click at its point
	want(t, d.run("web_click", map[string]any{"n": 1.0, "gen": "g1", "role": "button", "name": "Compose"}), true, "")
	// Send: not without the approval, and nothing reached the page
	n := strings.Count(cdp.got(), "Input.dispatchMouseEvent")
	r = d.run("web_click", map[string]any{"n": 2.0, "gen": "g1", "role": "button", "name": "Send"})
	want(t, r, false, "needs_approval")
	if r["error"] != "send|Send" || strings.Count(cdp.got(), "Input.dispatchMouseEvent") != n {
		t.Fatalf("%v", r)
	}
	r = d.run("web_click", map[string]any{"n": 2.0, "gen": "g1", "role": "button", "name": "Send", "approved": []any{"desktop.send"}})
	want(t, r, true, "")
	got := cdp.got()
	for _, w := range []string{
		`Runtime.evaluate {"arg":"{\"gen\":\"g1\",\"n\":2,\"name\":\"Send\",\"role\":\"button\"}"}`,
		`Page.bringToFront {}`,
		`Input.dispatchMouseEvent {"type":"mouseMoved","x":400.5,"y":600.25}`,
		`Input.dispatchMouseEvent {"button":"left","buttons":1,"clickCount":1,"type":"mousePressed","x":400.5,"y":600.25}`,
		`Input.dispatchMouseEvent {"button":"left","buttons":1,"clickCount":1,"type":"mouseReleased","x":400.5,"y":600.25}`,
	} {
		if !strings.Contains(got, w+"\n") {
			t.Fatalf("missing %s in\n%s", w, got)
		}
	}
	if r["via"] != "cdp" {
		t.Fatalf("%v", r)
	}
	// an old list, or a changed page: stale
	want(t, d.run("web_click", map[string]any{"n": 1.0, "gen": "old", "role": "button", "name": "Compose"}), false, "stale")
	cdp.stale = true
	want(t, d.run("web_click", map[string]any{"n": 1.0, "gen": "g1", "role": "button", "name": "Compose"}), false, "stale")
	cdp.stale = false
	// typing: into [1] (the page replaces a single-line field's text: "auto"), Enter after; a secret field never
	want(t, d.run("web_type", map[string]any{"n": 1.0, "gen": "g1", "role": "button", "name": "Compose", "text": "héllo", "enter": true}), true, "")
	if g := cdp.got(); !strings.Contains(g, `Input.insertText {"text":"héllo"}`) || !strings.Contains(g, `"key":"Enter"`) || !strings.Contains(g, `\"replace\":\"auto\"`) {
		t.Fatalf("%s", g)
	}
	want(t, d.run("web_type", map[string]any{"n": 1.0, "gen": "g1", "role": "button", "name": "Compose", "text": "x", "replace": true}), true, "")
	want(t, d.run("web_type", map[string]any{"n": 1.0, "gen": "g1", "role": "button", "name": "Compose", "text": "y", "replace": false}), true, "")
	if g := cdp.got(); !strings.Contains(g, `\"replace\":true`) || !strings.Contains(g, `\"replace\":false`) {
		t.Fatalf("%s", g)
	}
	cdp.secret = true
	want(t, d.run("web_type", map[string]any{"n": 1.0, "gen": "g1", "role": "textbox", "name": "Password", "text": "hunter2"}), false, "password")
	want(t, d.run("web_type", map[string]any{"text": "hunter2"}), false, "password")
	if strings.Contains(cdp.got(), "hunter2") {
		t.Fatal("the password never reached the page")
	}
	cdp.secret = false
	want(t, d.run("web_type", map[string]any{"text": "sudo apt install x"}), false, "needs_approval")
	// goto
	want(t, d.run("web_goto", map[string]any{"url": "javascript:alert(1)"}), false, "bad_args")
	want(t, d.run("web_goto", map[string]any{"url": "https://example.test/b"}), true, "")
	want(t, d.run("web_goto", map[string]any{"url": "https://example.test/c", "new_tab": true}), true, "")
	if !strings.Contains(cdp.got(), `Page.navigate {"url":"https://example.test/b"}`) || len(cdp.newTabs) != 1 {
		t.Fatalf("%s %v", cdp.got(), cdp.newTabs)
	}
	// the lock screen and the hand-back hold for web steps too
	fh.locked = true
	want(t, d.run("web_read", nil), false, "locked")
	want(t, d.run("web_click", map[string]any{"n": 1.0, "gen": "g1", "role": "button", "name": "Compose"}), false, "stale") // after goto: read again
}

func TestDeskWebStepsHonourTheHandback(t *testing.T) {
	d, _, ck := testDesk(t, "portal")
	cdp := chromeRunning(t, d)
	want(t, d.run("web_read", nil), true, "")
	want(t, d.run("web_click", map[string]any{"n": 1.0, "gen": "g1", "role": "button", "name": "Compose"}), true, "")
	ck.add(time.Second)
	b, _ := json.Marshal(map[string]any{"at": ck.now().UnixMilli(), "reason": "tap on the dot"})
	_ = os.WriteFile(filepath.Join(d.dir, "stop.json"), b, 0o600)
	n := strings.Count(cdp.got(), "mousePressed")
	want(t, d.run("web_click", map[string]any{"n": 1.0, "gen": "g1", "role": "button", "name": "Compose"}), false, "user_control")
	want(t, d.run("web_type", map[string]any{"text": "more"}), false, "user_control")
	if strings.Count(cdp.got(), "mousePressed") != n || strings.Contains(cdp.got(), "more") {
		t.Fatalf("nothing after the hand-back:\n%s", cdp.got())
	}
}

func TestDeskReadKnowsKriyasChrome(t *testing.T) {
	d, fh, _ := testDesk(t, "portal")
	chromeRunning(t, d)
	proc := t.TempDir()
	old := procRoot
	procRoot = proc
	defer func() { procRoot = old }()
	_ = os.MkdirAll(filepath.Join(proc, "4242"), 0o755)
	_ = os.WriteFile(filepath.Join(proc, "4242", "cmdline"), []byte("/opt/google/chrome/chrome\x00--user-data-dir="+filepath.Join(deskDir(), "chrome-profile")+"\x00--remote-debugging-port=0\x00"), 0o644)
	_ = os.MkdirAll(filepath.Join(proc, "99"), 0o755)
	_ = os.WriteFile(filepath.Join(proc, "99", "cmdline"), []byte("/opt/google/chrome/chrome\x00"), 0o644)
	fh.tree = map[string]any{"window": map[string]any{"app": "Google Chrome", "title": "Inbox", "pid": 4242.0}, "nodes": []any{}}
	if r := d.run("read", nil); r["web"] != true {
		t.Fatalf("Kriya's Chrome in front: %v", r)
	}
	fh.tree = map[string]any{"window": map[string]any{"app": "Google Chrome", "title": "Mine", "pid": 99.0}, "nodes": []any{}}
	if r := d.run("read", nil); r["web"] != nil || r["hint"] != "chrome_no_a11y" {
		t.Fatalf("the user's own Chrome is never driven by CDP: %v", r)
	}
}

// ---------------------------------------------------------------- timing

func TestDeskTimingLog(t *testing.T) {
	d, _, _ := testDesk(t, "portal")
	r := d.run("type", map[string]any{"text": "secret note"})
	want(t, r, true, "")
	if _, ok := r["ms"].(int64); !ok || !strings.Contains(fmt.Sprint(r["timing"]), "focused ") || !strings.Contains(fmt.Sprint(r["timing"]), "text ") {
		t.Fatalf("%v", r)
	}
	want(t, d.run("click", map[string]any{"id": "a2/f0/0/1"}), false, "needs_approval")
	log := readFile(t, filepath.Join(deskDir(), "steps.log"))
	lines := strings.Split(strings.TrimSpace(log), "\n")
	if len(lines) != 2 {
		t.Fatalf("%s", log)
	}
	var l0, l1 map[string]any
	_ = json.Unmarshal([]byte(lines[0]), &l0)
	_ = json.Unmarshal([]byte(lines[1]), &l1)
	if l0["op"] != "type" || l0["ok"] != true || l0["via"] != "portal" || l1["code"] != "needs_approval" || l0["ms"] == nil {
		t.Fatalf("%v %v", l0, l1)
	}
	if strings.Contains(log, "secret note") || strings.Contains(log, "Send") {
		t.Fatal("never what was typed or read")
	}
}

func TestDeskToolkitAccessibilitySwitch(t *testing.T) {
	d, _, _ := testDesk(t, "portal")
	logf := filepath.Join(t.TempDir(), "gs.log")
	t.Setenv("KRIYA_HOST_GSETTINGS", script(t, "gsettings", "echo \"$*\" >> "+logf+"\n[ \"$1\" = get ] && echo true\nexit 0\n"))
	if v, err := toolkitA11y("true"); err != nil || v != "true" {
		t.Fatalf("%v %v", v, err)
	}
	if v, err := toolkitA11y(""); err != nil || v != "true" {
		t.Fatalf("%v %v", v, err)
	}
	if got := readFile(t, logf); got != "set org.gnome.desktop.interface toolkit-accessibility true\nget org.gnome.desktop.interface toolkit-accessibility\n" {
		t.Fatalf("%q", got)
	}
	if r := d.run("status", nil); r["a11y"] != true {
		t.Fatalf("status says it: %v", r)
	}
	// the agent has no op to change it
	want(t, d.run("a11y", map[string]any{"on": true}), false, "bad_op")
}

// TestDeskRealChromeCDP: the CDP path against a real Chromium (opt-in: KRIYA_DESK_REAL_CHROME=<its binary>; headless,
// a throwaway profile, a data: page): the fixed scripts of desk_web.json number the page, a click lands on the
// button, typing fills the field, a password field is refused.
func TestDeskRealChromeCDP(t *testing.T) {
	bin := os.Getenv("KRIYA_DESK_REAL_CHROME")
	if bin == "" {
		t.Skip("KRIYA_DESK_REAL_CHROME not set")
	}
	d, _, _ := testDesk(t, "portal")
	profile := filepath.Join(t.TempDir(), "profile")
	_ = os.MkdirAll(profile, 0o700)
	page := `data:text/html,<title>t</title><button onclick="document.title='clicked'">Compose</button><input aria-label="To"><input type="password" aria-label="PIN">`
	args := append(chromeArgs(profile), "--headless=new", "--no-sandbox", page)
	cmd := exec.Command(bin, args...)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _, _ = cmd.Process.Wait() }()
	var port int
	for i := 0; i < 100 && port == 0; i++ {
		time.Sleep(100 * time.Millisecond)
		port = readDevToolsPort(profile)
	}
	if port == 0 {
		t.Fatal("no DevToolsActivePort")
	}
	if err := loopbackOnly(port); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(kriyaChrome{Port: port, Profile: profile})
	_ = os.MkdirAll(deskDir(), 0o700)
	_ = os.WriteFile(chromeStatePath(), b, 0o600)
	var r map[string]any
	for i := 0; i < 50; i++ {
		if r = d.run("web_read", nil); r["ok"] == true && len(r["rows"].([]any)) >= 3 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	want(t, r, true, "")
	rows := r["rows"].([]any)
	t.Logf("rows: %v (ms %v, %v)", rows, r["ms"], r["timing"])
	name := func(i int) string { return fmt.Sprint(rows[i].(map[string]any)["name"]) }
	role := func(i int) string { return fmt.Sprint(rows[i].(map[string]any)["role"]) }
	if name(0) != "Compose" || name(1) != "To" || name(2) != "PIN" {
		t.Fatalf("%v", rows)
	}
	gen := fmt.Sprint(r["gen"])
	want(t, d.run("web_click", map[string]any{"n": 1.0, "gen": gen, "role": role(0), "name": "Compose"}), true, "")
	want(t, d.run("web_type", map[string]any{"n": 2.0, "gen": gen, "role": role(1), "name": "To", "text": "a@example.test"}), true, "")
	want(t, d.run("web_type", map[string]any{"n": 3.0, "gen": gen, "role": role(2), "name": "PIN", "text": "1234"}), false, "password")
	c := d.chromeAlive()
	pg, _ := c.pages()
	s, err := c.attach(pg[0])
	if err != nil {
		t.Fatal(err)
	}
	defer s.close()
	v, err := s.eval(`((o) => ({ title: document.title, to: document.querySelectorAll('input')[0].value, pin: document.querySelectorAll('input')[1].value }))`, map[string]any{})
	if err != nil || v["title"] != "clicked" || v["to"] != "a@example.test" || v["pin"] != "" {
		t.Fatalf("%v %v", v, err)
	}
}
