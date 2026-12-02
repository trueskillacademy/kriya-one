package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---------------------------------------------------------------- golden bytes: the scrcpy control protocol (v5.0.1)
// Pinned against scrcpy v5.0.1's server/src/main/java/com/genymobile/scrcpy/control/ControlMessageReader.java.

func TestScrcpyGoldenBytes(t *testing.T) {
	cases := []struct {
		name string
		got  []byte
		want string
	}{
		// type 2 INJECT_TOUCH_EVENT: action u8, pointer i64, x i32, y i32, w u16, h u16, pressure u16 (1.0 = ffff),
		// action_button i32, buttons i32 = 32 bytes
		{"touch down", scTouchMsg(0, 540, 1200, 1080, 2400, finger), "02" + "00" + "fffffffffffffffe" + "0000021c" + "000004b0" + "0438" + "0960" + "ffff" + "00000000" + "00000000"},
		{"touch move", scTouchMsg(2, 541, 1100, 1080, 2400, finger), "02" + "02" + "fffffffffffffffe" + "0000021d" + "0000044c" + "0438" + "0960" + "ffff" + "00000000" + "00000000"},
		{"touch up", scTouchMsg(1, 541, 1100, 1080, 2400, finger), "02" + "01" + "fffffffffffffffe" + "0000021d" + "0000044c" + "0438" + "0960" + "0000" + "00000000" + "00000000"},
		// type 3 INJECT_SCROLL_EVENT: position (12 bytes), hscroll i16, vscroll i16 (fixed point of x/16), buttons i32
		{"wheel down 1 notch", scScrollMsg(540, 1200, 1080, 2400, 0, -1), "03" + "0000021c" + "000004b0" + "0438" + "0960" + "0000" + "f800" + "00000000"},
		{"wheel up 2 notches", scScrollMsg(540, 1200, 1080, 2400, 0, 2), "03" + "0000021c" + "000004b0" + "0438" + "0960" + "0000" + "1000" + "00000000"},
		// type 0 INJECT_KEYCODE: action u8, keycode i32, repeat i32, meta i32
		{"key back down", scKeyMsg(0, 4, 0, 0), "00" + "00" + "00000004" + "00000000" + "00000000"},
		{"ctrl+a", scKeyMsg(0, 29, 0, 0x3000), "00" + "00" + "0000001d" + "00000000" + "00003000"},
		// type 1 INJECT_TEXT: u32 length + UTF-8
		{"text", scTextMsgs("milk")[0], "01" + "00000004" + hex.EncodeToString([]byte("milk"))},
		// type 9 SET_CLIPBOARD: sequence u64, paste u8, u32 length + UTF-8
		{"paste", scClipMsg(3, true, "दूध"), "09" + "0000000000000003" + "01" + "00000009" + hex.EncodeToString([]byte("दूध"))},
		// type 16 START_APP: u8 length + name
		{"start app", scStartAppMsg("com.grofers.customerapp"), "10" + "17" + hex.EncodeToString([]byte("com.grofers.customerapp"))},
	}
	for _, c := range cases {
		if h := hex.EncodeToString(c.got); h != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, h, c.want)
		}
	}
}

func TestU2GoldenRequest(t *testing.T) {
	got := string(u2Request(7, "dumpWindowHierarchy", []any{false, 50, false}))
	want := `{"id":7,"jsonrpc":"2.0","method":"dumpWindowHierarchy","params":[false,50,false]}`
	if got != want {
		t.Fatalf("u2 request:\n got %s\nwant %s", got, want)
	}
	if got := string(u2Request(1, "ping", nil)); got != `{"id":1,"jsonrpc":"2.0","method":"ping","params":[]}` {
		t.Fatalf("ping: %s", got)
	}
	if got := string(u2Request(2, "takeScreenshot", []any{0.5, 70})); got != `{"id":2,"jsonrpc":"2.0","method":"takeScreenshot","params":[0.5,70]}` {
		t.Fatalf("screenshot: %s", got)
	}
}

func TestU2BindCheck(t *testing.T) {
	port := 27042 // 0x69A2
	loop := "  sl  local_address rem_address   st\n   0: 0100007F:69A2 00000000:0000 0A 00000000:00000000 00:00000000 00000000  2000 0 1 1 0\n"
	any4 := "   0: 00000000:69A2 00000000:0000 0A 00000000:00000000 00:00000000 00000000  2000 0 1 1 0\n"
	other := "   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  2000 0 1 1 0\n"
	any6 := "   0: 00000000000000000000000000000000:69A2 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 2000 0 1 1 0\n"
	if l, ok := u2BindCheck(loop, port); !l || !ok {
		t.Fatal("127.0.0.1 is loopback")
	}
	if _, ok := u2BindCheck(loop+any4, port); ok {
		t.Fatal("0.0.0.0 is not loopback")
	}
	if _, ok := u2BindCheck(any6, port); ok {
		t.Fatal(":: is not loopback")
	}
	if l, ok := u2BindCheck(other, port); l || ok {
		t.Fatal("nothing seen on the port: unverifiable counts as refused")
	}
	if _, ok := u2BindCheck("State Recv-Q Send-Q Local Address:Port Peer Address:Port\nLISTEN 0 50 127.0.0.1:27042 0.0.0.0:*\n", port); !ok {
		t.Fatal("ss loopback")
	}
	if _, ok := u2BindCheck("LISTEN 0 50 *:27042 *:*\n", port); ok {
		t.Fatal("ss wildcard")
	}
	if _, ok := u2BindCheck("tcp6 0 0 :::27042 :::* LISTEN\n", port); ok {
		t.Fatal("netstat :::")
	}
}

func TestOrderWindows(t *testing.T) {
	nav := []pbNode{{Pkg: "com.android.launcher3", Depth: 0, B: [4]int{0, 2300, 1080, 2424}}, {Pkg: "com.android.launcher3", Text: "Back", Depth: 1, B: [4]int{0, 2300, 300, 2424}}}
	bar := []pbNode{{Pkg: "com.android.systemui", Depth: 0, B: [4]int{0, 0, 1080, 2424}}}
	app := []pbNode{{Pkg: "com.android.settings", Depth: 0, B: [4]int{0, 0, 1080, 2300}}, {Pkg: "com.android.settings", Text: "Network", Depth: 1, B: [4]int{0, 300, 1080, 400}}}
	got := orderWindows(append(append(append([]pbNode{}, bar...), nav...), app...))
	if got[0].Pkg != "com.android.settings" || got[2].Pkg != "com.android.launcher3" || got[len(got)-1].Pkg != "com.android.systemui" {
		t.Fatalf("order: %+v", got)
	}
}

func TestDriveParsers(t *testing.T) {
	// power / lock (fields vary by Android version)
	for _, c := range []struct {
		out, line string
		locked    bool
	}{
		{"  mWakefulness=Awake\n  mDreamingLockscreen=false mKeyguardShowing=false\n", "awake", false},
		{"  mWakefulness=Asleep\n", "screen off", false},
		{"  mWakefulness=Awake\n  isKeyguardShowing=true\n", "locked", true},
		{"  mWakefulness=Dozing\n  mShowingLockscreen=true\n", "locked", true},
		{"  mWakefulness=Awake\nKeyguardController:\n  mKeyguardShowing=true\n", "locked", true},
	} {
		p := parsePower(c.out)
		if p.Line != c.line || p.Locked != c.locked {
			t.Errorf("power %q: %+v", c.out, p)
		}
	}
	// scrcpy's app list → labels; device_open("Blinkit") finds the grocery app by its launcher label
	list := "[server] INFO: List of apps:\n * Settings                      com.android.settings\n - Blinkit                       com.grofers.customerapp\n - Zepto: 10-Min Grocery Delivery\n                                  com.zeptoconsumerapp\n - WhatsApp                      com.whatsapp\n"
	lm := parseAppList(list)
	if lm["com.grofers.customerapp"] != "Blinkit" || lm["com.zeptoconsumerapp"] != "Zepto: 10-Min Grocery Delivery" {
		t.Fatalf("labels: %v", lm)
	}
	apps := []pbApp{{Pkg: "com.android.settings", Label: "Settings", Launchable: true, System: true}, {Pkg: "com.grofers.customerapp", Label: "Blinkit", Launchable: true},
		{Pkg: "com.zeptoconsumerapp", Label: "Zepto: 10-Min Grocery Delivery", Launchable: true}, {Pkg: "com.whatsapp", Label: "WhatsApp", Launchable: true}}
	for name, want := range map[string]string{"Blinkit": "com.grofers.customerapp", "blinkit app": "com.grofers.customerapp", "Zepto": "com.zeptoconsumerapp", "com.whatsapp": "com.whatsapp", "settings": "com.android.settings"} {
		if got, _ := resolveApp(name, apps); got != want {
			t.Errorf("resolve %q: %q", name, got)
		}
	}
	if _, ok := resolveApp("Swiggy", apps); ok {
		t.Error("no match must say so")
	}
	// am stack list → the root tasks of a package
	stacks := "RootTask id=1 bounds=[0,0][1080,2400] displayId=0 userId=0\n  configuration={}\n  taskId=1: com.google.android.apps.nexuslauncher/.NexusLauncherActivity bounds=[0,0][1080,2400] userId=0 visible=true\nRootTask id=57 bounds=[0,0][1080,2400] displayId=0 userId=0\n  taskId=57: com.grofers.customerapp/com.grofers.MainActivity bounds=[0,0][1080,2400] userId=0 visible=false\n"
	if ids := tasksOf(stacks, "com.grofers.customerapp"); len(ids) != 1 || ids[0] != "57" {
		t.Fatalf("tasks: %v", ids)
	}
	recents := "  * Recent #0: Task{5983caf #57 type=home I=com.android.launcher3/.uioverrides.QuickstepLauncher}\n  * Recent #2: Task{5a07dc1 #2 type=home A=1000:com.android.settings.FallbackHome nonResizable}\n  * Recent #3: Task{c208f81 #56 type=undefined A=1000:com.android.settings}\n  * Recent #4: Task{52c8c67 #26 type=undefined I=com.google.android.googlequicksearchbox/com.x.Y}\n"
	if ids := recentsOf(recents, "com.android.settings"); len(ids) != 1 || ids[0] != "56" {
		t.Fatalf("recents: %v (FallbackHome is not Settings' card)", ids)
	}
	// transport
	for s, want := range map[string]string{"100.81.148.55:41234": "tailscale", "10.0.0.20:37123": "lan", "adb-ABC-x._adb-tls-connect._tcp": "lan", "4A1B2C3D": "usb"} {
		if got := transportOf(s); got != want {
			t.Errorf("transport %s: %s", s, got)
		}
	}
	if !strings.HasPrefix(parseTailscalePing("pong from pixel (100.81.148.55) via DERP(blr) in 182ms"), "DERP(blr)") {
		t.Error("derp")
	}
	if !strings.HasPrefix(parseTailscalePing("pong from pixel (100.81.148.55) via 10.0.0.20:41641 in 6ms"), "direct 10.0.0.20:41641") {
		t.Error("direct")
	}
	// outward taps
	for l, want := range map[string]bool{"Send": true, "Pay ₹120": true, "Place order": true, "Proceed to pay": true, "Add": false, "Cancel": false, "Close": false, "Share screen": false, "Search": false} {
		if isOutwardLabel(l) != want {
			t.Errorf("outward %q: %v", l, !want)
		}
	}
	// links: https only, in the named app
	for u, ok := range map[string]bool{"https://blinkit.com/s/?q=milk": true, "https://www.zepto.com/search?query=milk": true, "upi://pay?pa=x@y": false, "intent://x#Intent;end": false, "file:///sdcard/x": false, "https://x.com/'; reboot": false} {
		if reAppURL.MatchString(u) != ok {
			t.Errorf("url %q: %v", u, !ok)
		}
	}
}

// ---------------------------------------------------------------- a fake phone with scrcpy and u2 streams

// fakeStreams serves the long-lived services: the scrcpy server process and its control socket (recording every
// message), u2's app_process and its HTTP JSON-RPC (tcp:<port>).
type fakeStreams struct {
	mu       sync.Mutex
	msgs     [][]byte // scrcpy control messages, in order
	scrcpy   []string // the scrcpy server command lines
	u2Port   int
	u2Calls  []string
	u2XML    func() string
	bindOut  string // what /proc/net/tcp shows (default: loopback on u2's port)
	procs    []net.Conn
	ctlConns []net.Conn
	onMsg    func(b []byte) // b23: a fake screen that reacts to the control messages (pb_ready_test.go)
}

func (fs *fakeStreams) handle(svc string, c net.Conn) bool {
	switch {
	case strings.HasPrefix(svc, "shell:") && strings.Contains(svc, "com.genymobile.scrcpy.Server"):
		fs.mu.Lock()
		fs.scrcpy = append(fs.scrcpy, svc)
		fs.procs = append(fs.procs, c)
		fs.mu.Unlock()
		c.Write([]byte("OKAY"))
		io.Copy(io.Discard, c) // runs until closed
		return true
	case strings.HasPrefix(svc, "localabstract:scrcpy_"):
		c.Write([]byte("OKAY"))
		c.Write([]byte{0})
		name := make([]byte, 64)
		copy(name, "Pixel Fake")
		c.Write(name)
		fs.mu.Lock()
		fs.ctlConns = append(fs.ctlConns, c)
		fs.mu.Unlock()
		fs.readControl(c)
		return true
	case strings.HasPrefix(svc, "shell:") && strings.Contains(svc, u2Main):
		m := regexp.MustCompile(`-p (\d+)`).FindStringSubmatch(svc)
		fs.mu.Lock()
		fs.u2Port, _ = strconv.Atoi(m[1])
		fs.procs = append(fs.procs, c)
		fs.mu.Unlock()
		c.Write([]byte("OKAY"))
		c.Write([]byte("pid=4242\n"))
		io.Copy(io.Discard, c)
		return true
	case strings.HasPrefix(svc, "tcp:"):
		c.Write([]byte("OKAY"))
		fs.serveU2(c)
		return true
	}
	return false
}

func (fs *fakeStreams) readControl(c net.Conn) {
	r := bufio.NewReader(c)
	for {
		t, err := r.ReadByte()
		if err != nil {
			return
		}
		var rest int
		switch t {
		case scKey:
			rest = 13
		case scTouch:
			rest = 31
		case scScroll:
			rest = 20
		case scText:
			var l [4]byte
			io.ReadFull(r, l[:])
			b := append([]byte{t}, l[:]...)
			body := make([]byte, binary.BigEndian.Uint32(l[:]))
			io.ReadFull(r, body)
			fs.record(append(b, body...))
			continue
		case scSetClip:
			h := make([]byte, 13)
			io.ReadFull(r, h)
			body := make([]byte, binary.BigEndian.Uint32(h[9:]))
			io.ReadFull(r, body)
			fs.record(append(append([]byte{t}, h...), body...))
			if h[8] == 1 { // paste: ack the sequence
				c.Write(append([]byte{1}, h[:8]...))
			}
			continue
		case 16:
			l, _ := r.ReadByte()
			body := make([]byte, l)
			io.ReadFull(r, body)
			fs.record(append([]byte{t, l}, body...))
			continue
		default:
			rest = 0
		}
		b := make([]byte, 1+rest)
		b[0] = t
		io.ReadFull(r, b[1:])
		fs.record(b)
	}
}

func (fs *fakeStreams) record(b []byte) {
	fs.mu.Lock()
	fs.msgs = append(fs.msgs, b)
	h := fs.onMsg
	fs.mu.Unlock()
	if h != nil {
		h(b)
	}
}

type oneConn struct {
	c    net.Conn
	once sync.Once
	done chan struct{}
}

func (o *oneConn) Accept() (net.Conn, error) {
	var c net.Conn
	o.once.Do(func() { c = o.c })
	if c != nil {
		return c, nil
	}
	<-o.done
	return nil, io.EOF
}
func (o *oneConn) Close() error   { return nil }
func (o *oneConn) Addr() net.Addr { return o.c.LocalAddr() }

func (fs *fakeStreams) serveU2(c net.Conn) {
	done := make(chan struct{})
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     int64  `json:"id"`
			Method string `json:"method"`
			Params []any  `json:"params"`
		}
		json.NewDecoder(r.Body).Decode(&req)
		fs.mu.Lock()
		fs.u2Calls = append(fs.u2Calls, req.Method)
		x := fs.u2XML
		fs.mu.Unlock()
		var result any
		switch req.Method {
		case "ping":
			result = "pong"
		case "dumpWindowHierarchy":
			result = x()
		case "takeScreenshot":
			result = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/"
		}
		b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})
		w.Header().Set("Content-Type", "application/json")
		w.Write(b)
	}), ConnState: func(_ net.Conn, s http.ConnState) {
		if s == http.StateClosed || s == http.StateHijacked {
			select {
			case <-done:
			default:
				close(done)
			}
		}
	}}
	srv.Serve(&oneConn{c: c, done: done})
}

// touches: the scrcpy touch messages as "d x,y" / "m x,y" / "u x,y".
func (fs *fakeStreams) touches() []string {
	fs.mu.Lock()
	defer fs.mu.Unlock()
	var out []string
	for _, m := range fs.msgs {
		if m[0] != scTouch {
			continue
		}
		x, y := int32(binary.BigEndian.Uint32(m[10:])), int32(binary.BigEndian.Uint32(m[14:]))
		out = append(out, fmt.Sprintf("%c %d,%d", "dum"[m[1]], x, y))
	}
	return out
}

func (fs *fakeStreams) reset() {
	fs.mu.Lock()
	fs.msgs = nil
	fs.mu.Unlock()
}

const listXML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.grofers.customerapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,0][1080,2400]">
<node index="0" text="" resource-id="com.grofers.customerapp:id/search_bar" class="android.widget.EditText" package="com.grofers.customerapp" content-desc="" hint="Search &quot;milk&quot;" clickable="true" enabled="true" focused="%FOCUS%" scrollable="false" password="false" visible-to-user="true" bounds="[40,200][1040,320]" />
<node index="1" text="" resource-id="com.grofers.customerapp:id/list" class="androidx.recyclerview.widget.RecyclerView" package="com.grofers.customerapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="true" password="false" visible-to-user="true" bounds="[0,400][1080,2200]">
%ROWS%
</node>
<node index="2" text="Pay ₹120" resource-id="com.grofers.customerapp:id/pay" class="android.widget.Button" package="com.grofers.customerapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[600,2220][1040,2360]" />
<node index="3" text="" resource-id="com.grofers.customerapp:id/close" class="android.widget.ImageView" package="com.grofers.customerapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[960,420][1040,500]" />
<node index="4" text="Top picks" resource-id="" class="android.widget.TextView" package="com.grofers.customerapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="false" bounds="[0,2400][1080,2400]" />
</node></hierarchy>`

func listScreen(first int, focus bool) string {
	var rows strings.Builder
	for i := 0; i < 6; i++ {
		y := 420 + i*300
		fmt.Fprintf(&rows, `<node index="%d" text="Item %d" resource-id="" class="android.widget.TextView" package="com.grofers.customerapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,%d][900,%d]" />`+"\n", i, first+i, y, y+200)
	}
	return strings.NewReplacer("%ROWS%", rows.String(), "%FOCUS%", strconv.FormatBool(focus)).Replace(listXML)
}

func driveRig(t *testing.T) (*fakeAdb, *fakeStreams, *bridge) {
	f := newFakeAdb(t)
	fs := &fakeStreams{}
	var mu sync.Mutex
	first, focus := 1, false
	fs.u2XML = func() string { mu.Lock(); defer mu.Unlock(); return listScreen(first, focus) }
	// In order, the first match answers: closeApp sends "am stack list 2>&1; dumpsys activity recents" as one command,
	// which holds two of these keys, and a map would pick either (its iteration order is random): one run in eight
	// the recents alone came back, and "am stack remove 57" (the running root task) was never issued.
	extra := []struct{ in, out string }{
		{"stat -c %s " + u2Remote, "7\n"},
		{"stat -c %s " + scrcpyRemote, fmt.Sprint(len(scrcpyJar)) + "\n"},
		{"am stack list", "RootTask id=57 bounds=[0,0][1080,2400]\n  taskId=57: com.grofers.customerapp/com.grofers.Main bounds=[0,0][1080,2400]\n  * Recent #2: Task{c208f81 #56 type=undefined A=10070:com.grofers.customerapp}\n"},
		{"dumpsys activity recents", "  * Recent #0: Task{5983caf #57 type=home I=com.android.launcher3/.Launcher}\n  * Recent #1: Task{5a07dc1 #2 type=home A=1000:com.android.settings.FallbackHome nonResizable}\n  * Recent #2: Task{c208f81 #56 type=undefined A=10070:com.grofers.customerapp}\n"},
		{"/proc/net/tcp", ""},
		{"dumpsys input_method", "  mInputShown=true\n"},
	}
	shell := phoneShell(chatXML, nil)
	f.exec = func(cmd string) string {
		if strings.Contains(cmd, "/proc/net/tcp") {
			fs.mu.Lock()
			defer fs.mu.Unlock()
			if fs.bindOut != "" {
				return fs.bindOut
			}
			return fmt.Sprintf("   0: 0100007F:%04X 00000000:0000 0A 00000000:00000000 00:00000000 00000000  2000 0 1 1 0\n", fs.u2Port)
		}
		for _, e := range extra {
			if strings.Contains(cmd, e.in) {
				return e.out
			}
		}
		if strings.HasPrefix(cmd, "input") {
			// the fake list scrolls when the agent swipes up with `input` (not used with scrcpy)
			return ""
		}
		return shell(cmd)
	}
	f.stream = fs.handle
	f.devices = "10.0.0.5:40001 device model:Pixel"
	b := testBridge(t, f)
	b.cfg.NoU2, b.cfg.NoScrcpy = false, false
	b.u2Jar = []byte("fake-u2")
	b.cfg.Phone.IP = "10.0.0.5"
	b.adbTick()
	if !b.agentMode() {
		t.Fatal("connected")
	}
	// scrolls move the fake list: an upward drag of the finger shows later items
	go func() {
		seen := 0
		for {
			time.Sleep(20 * time.Millisecond)
			tc := fs.touches()
			for ; seen < len(tc); seen++ {
				if strings.HasPrefix(tc[seen], "u ") && seen > 2 && strings.HasPrefix(tc[seen-1], "m ") {
					mu.Lock()
					first += 3
					mu.Unlock()
				}
			}
		}
	}()
	t.Cleanup(func() { b.stopDrive("test end") })
	setFocus := func(v bool) { mu.Lock(); focus = v; mu.Unlock() }
	_ = setFocus
	return f, fs, b
}

func TestDriveActBatch(t *testing.T) {
	f, fs, b := driveRig(t)

	// a fast read through u2: visible nodes only ("Top picks" is off screen), unlabelled icons kept
	r, err := b.do("ui_dump", map[string]any{"fast": true})
	if err != nil {
		t.Fatal(err)
	}
	m := r.(map[string]any)
	nodes := m["nodes"].([]pbNode)
	if m["src"] != "u2" {
		t.Fatalf("src: %v", m["src"])
	}
	for _, n := range nodes {
		if n.Text == "Top picks" {
			t.Fatal("an off-screen node must not be read")
		}
	}
	if elementAt(nodes, 1000, 460) == nil {
		t.Fatal("the unlabelled close icon is there")
	}
	// the scrcpy control server was started with keep_active, and never `uiautomator dump`
	fs.mu.Lock()
	sc := strings.Join(fs.scrcpy, "\n")
	fs.mu.Unlock()
	if !strings.Contains(sc, "keep_active=true") || !strings.Contains(sc, "video=false") {
		t.Fatalf("scrcpy: %s", sc)
	}
	for _, c := range f.commands() {
		if strings.Contains(c, "uiautomator dump") {
			t.Fatal("no uiautomator dump while u2 runs")
		}
	}

	// a batch: tap an element by what the agent saw ([n] → expect), scroll, wait; one observation at the end
	fs.reset()
	res, err := b.do("act", map[string]any{"steps": []any{
		map[string]any{"op": "tap", "x": 470.0, "y": 520.0, "expect": map[string]any{"label": "Item 1", "b": []any{40.0, 420.0, 900.0, 620.0}}},
		map[string]any{"op": "scroll", "dir": "down"},
		map[string]any{"op": "wait", "ms": 50.0},
	}})
	if err != nil {
		t.Fatal(err)
	}
	am := res.(map[string]any)
	if am["failed"] != nil || len(am["steps"].([]map[string]any)) != 3 || am["nodes"] == nil {
		t.Fatalf("act: %+v", am)
	}
	tc := fs.touches()
	if len(tc) < 5 || tc[0] != "d 470,520" || tc[1] != "u 470,520" || !strings.HasPrefix(tc[2], "d ") {
		t.Fatalf("touches: %v", tc)
	}
	// the scroll is a real drag with a hold at the end: several MOVEs, the last two at the same place
	last := tc[len(tc)-1]
	if !strings.HasPrefix(last, "u ") || tc[len(tc)-2][2:] != last[2:] {
		t.Fatalf("drag ends held: %v", tc[len(tc)-3:])
	}

	// stale [n]: the element moved → refused, nothing tapped
	fs.reset()
	res, _ = b.do("act", map[string]any{"steps": []any{map[string]any{"op": "tap", "x": 470.0, "y": 520.0, "expect": map[string]any{"label": "Item 1", "b": []any{40.0, 420.0, 900.0, 620.0}}}}})
	if fl := res.(map[string]any)["failed"].(map[string]any); fl["code"] != "stale" {
		t.Fatalf("stale: %+v", fl)
	}
	if len(fs.touches()) != 0 {
		t.Fatal("a stale tap must not touch")
	}

	// outward: Pay without an approval is refused on the bridge (in a batch too), with approval it is tapped
	res, _ = b.do("act", map[string]any{"steps": []any{map[string]any{"op": "wait", "ms": 1.0}, map[string]any{"op": "tap", "x": 820.0, "y": 2290.0}}})
	if fl := res.(map[string]any)["failed"].(map[string]any); fl["code"] != "needs_approval" || fl["i"] != 1 || !strings.Contains(fl["message"].(string), "Pay") {
		t.Fatalf("outward: %+v", fl)
	}
	if len(fs.touches()) != 0 {
		t.Fatal("an unapproved Pay must not be tapped")
	}
	res, _ = b.do("act", map[string]any{"approved": true, "steps": []any{map[string]any{"op": "tap", "x": 820.0, "y": 2290.0}}})
	if res.(map[string]any)["failed"] != nil || len(fs.touches()) != 2 {
		t.Fatalf("approved: %+v %v", res, fs.touches())
	}
}

func TestDriveScrollToNeverTaps(t *testing.T) {
	_, fs, b := driveRig(t)
	fs.reset()
	res, err := b.do("act", map[string]any{"steps": []any{map[string]any{"op": "scroll_to", "text": "Item 9", "max": 6.0}}})
	if err != nil {
		t.Fatal(err)
	}
	am := res.(map[string]any)
	if am["failed"] != nil {
		t.Fatalf("scroll_to: %+v", am["failed"])
	}
	st := am["steps"].([]map[string]any)[0]
	if st["found"] == nil {
		t.Fatalf("found: %+v", st)
	}
	// every DOWN is followed by MOVEs before its UP (drags, never a tap)
	tc := fs.touches()
	if len(tc) == 0 {
		t.Fatal("it scrolled")
	}
	for i, s := range tc {
		if strings.HasPrefix(s, "d ") && (i+1 >= len(tc) || !strings.HasPrefix(tc[i+1], "m ")) {
			t.Fatalf("a tap in scroll_to: %v", tc)
		}
	}
	// not there: fails after the cap (or the end), still without a tap
	fs.reset()
	res, _ = b.do("act", map[string]any{"steps": []any{map[string]any{"op": "scroll_to", "text": "Revoke adb debugging authorisations", "max": 3.0}}})
	if fl := res.(map[string]any)["failed"].(map[string]any); fl["code"] != "not_found" {
		t.Fatalf("not found: %+v", fl)
	}
	for i, s := range fs.touches() {
		if strings.HasPrefix(s, "d ") && !strings.HasPrefix(fs.touches()[i+1], "m ") {
			t.Fatal("no taps")
		}
	}
}

func TestDriveTypeFocusesTheField(t *testing.T) {
	f, fs, b := driveRig(t)
	fs.reset()
	// nothing focused: the bridge taps the search field itself, waits for the focus, types, hides the keyboard
	go func() {
		for i := 0; i < 100; i++ {
			time.Sleep(20 * time.Millisecond)
			if len(fs.touches()) >= 2 {
				fs.mu.Lock()
				// the field has the focus and the keyboard is up (u2 sees its window)
				fs.u2XML = func() string {
					return strings.Replace(listScreen(1, true), "</node></hierarchy>", "</node>\n"+gboardWin+"</hierarchy>", 1)
				}
				fs.mu.Unlock()
				return
			}
		}
	}()
	res, err := b.do("act", map[string]any{"steps": []any{map[string]any{"op": "text", "text": "दूध milk", "enter": true, "hide_keyboard": true}}})
	if err != nil {
		t.Fatal(err)
	}
	am := res.(map[string]any)
	if am["failed"] != nil {
		t.Fatalf("type: %+v", am["failed"])
	}
	tc := fs.touches()
	if len(tc) < 2 || tc[0] != "d 540,260" {
		t.Fatalf("the field was tapped: %v", tc)
	}
	fs.mu.Lock()
	var paste, enter, back bool
	for _, m := range fs.msgs {
		switch {
		case m[0] == scSetClip && m[9] == 1 && strings.Contains(string(m[14:]), "दूध milk"):
			paste = true
		case m[0] == scKey && binary.BigEndian.Uint32(m[2:]) == 66:
			enter = true
		case m[0] == scKey && binary.BigEndian.Uint32(m[2:]) == 4:
			back = true
		}
	}
	fs.mu.Unlock()
	if !paste || !enter || !back {
		t.Fatalf("paste %v enter %v hide (back) %v", paste, enter, back)
	}
	_ = f
}

func TestDriveRoutesAndSession(t *testing.T) {
	f, fs, b := driveRig(t)
	if _, err := b.do("close_app", map[string]any{"pkg": "com.grofers.customerapp"}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.do("close_app", map[string]any{"pkg": "x; reboot"}); err == nil {
		t.Fatal("close_app takes a package")
	}
	// the fake keeps the chat app in front: the page is started, and the bridge says honestly it did not come up
	// (TestDriveSettingsPageForeground)
	if _, err := b.do("settings_page", map[string]any{"name": "wifi"}); err == nil || !strings.Contains(err.Error(), "did not come to the front") {
		t.Fatal(err)
	}
	if _, err := b.do("settings_page", map[string]any{"name": "developer"}); err == nil {
		t.Fatal("no developer options page")
	}
	if _, err := b.do("setting", map[string]any{"op": "set", "key": "screen_off_timeout", "value": "120000"}); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"adb_enabled", "lock_screen_lock_after_timeout", "development_settings_enabled", "install_non_market_apps"} {
		if _, err := b.do("setting", map[string]any{"op": "set", "key": k, "value": "1"}); err == nil || !strings.Contains(err.Error(), "security") {
			t.Fatalf("%s must be refused as security-related: %v", k, err)
		}
	}
	if _, err := b.do("open_app", map[string]any{"pkg": "com.grofers.customerapp", "url": "upi://pay?pa=a@b"}); err == nil {
		t.Fatal("only https links")
	}
	if _, err := b.do("open_app", map[string]any{"pkg": "com.grofers.customerapp", "url": "https://blinkit.com/s/?q=milk"}); err != nil {
		t.Fatal(err)
	}
	cmds := strings.Join(f.commands(), "\n")
	for _, w := range []string{"am stack remove 57", "am stack remove 56", "am force-stop com.grofers.customerapp", "-a android.settings.WIFI_SETTINGS", "settings put system screen_off_timeout 120000",
		"am start -W -a android.intent.action.VIEW -d 'https://blinkit.com/s/?q=milk' -p com.grofers.customerapp"} {
		if !strings.Contains(cmds, w) {
			t.Fatalf("missing %q", w)
		}
	}
	// timings and the power state show what the session does
	ps, _ := b.do("power_state", nil)
	sess := ps.(map[string]any)["session"].(map[string]any)
	if sess["keepAwake"] != "on (scrcpy keep-active)" || !strings.HasPrefix(sess["ui"].(string), "u2") {
		t.Fatalf("session: %+v", sess)
	}
	tm, _ := b.do("timings", nil)
	if tm.(map[string]any)["count"].(int) < 3 {
		t.Fatalf("timings: %+v", tm)
	}
	// keep_awake off (the user's setting): the control server restarts without keep_active
	if _, err := b.do("setting", map[string]any{"op": "set", "key": "keep_awake", "value": "off"}); err != nil {
		t.Fatal(err)
	}
	if b.cfg.KeepAwake == nil || *b.cfg.KeepAwake {
		t.Fatal("saved")
	}
	b.do("act", map[string]any{"steps": []any{map[string]any{"op": "home"}}})
	fs.mu.Lock()
	lastStart := fs.scrcpy[len(fs.scrcpy)-1]
	fs.mu.Unlock()
	if strings.Contains(lastStart, "keep_active") {
		t.Fatal("keep-alive off: no keep_active")
	}
	// the session ends after the idle window: u2 killed by pid, scrcpy closed
	b.cfg.DriveIdleMs = 100
	b.do("act", map[string]any{"steps": []any{map[string]any{"op": "back"}}})
	// The idle timer runs from the act's last engage(), and endDrive stops scrcpy and u2 (through adb) before it
	// clears b.drv: how long that takes depends on the machine, so wait for it rather than sleep a fixed time.
	waitFor(t, "the session to end after the idle window", 10*time.Second, func() bool {
		b.mu.Lock()
		defer b.mu.Unlock()
		return b.drv == nil
	})
	// u2 is stopped before b.drv is cleared (endDrive), so the kill has been issued by now.
	if !strings.Contains(strings.Join(f.commands(), "\n"), "kill 4242") {
		t.Fatal("u2 is killed when the session ends")
	}
}

func TestDriveRefusesU2NotOnLoopback(t *testing.T) {
	f, fs, b := driveRig(t)
	fs.mu.Lock()
	fs.bindOut = "   0: 00000000:%04X 00000000:0000 0A 00000000:00000000 00:00000000 00000000  2000 0 1 1 0\n"
	fs.mu.Unlock()
	// the check sees 0.0.0.0 on u2's port: refused, killed, and the read falls back to uiautomator dump
	f.mu.Lock()
	inner := f.exec
	f.exec = func(cmd string) string {
		if strings.Contains(cmd, "/proc/net/tcp") {
			fs.mu.Lock()
			defer fs.mu.Unlock()
			return fmt.Sprintf(fs.bindOut, fs.u2Port)
		}
		return inner(cmd)
	}
	f.mu.Unlock()
	r, err := b.do("ui_dump", map[string]any{"fast": true})
	if err != nil {
		t.Fatal(err)
	}
	if r.(map[string]any)["src"] != "dump" {
		t.Fatalf("src: %v", r.(map[string]any)["src"])
	}
	cmds := strings.Join(f.commands(), "\n")
	if !strings.Contains(cmds, "kill 4242") || !strings.Contains(cmds, "uiautomator dump") {
		t.Fatalf("killed and fallen back:\n%s", cmds)
	}
}

func TestDriveLockedHandsToUser(t *testing.T) {
	f, _, b := driveRig(t)
	f.mu.Lock()
	inner := f.exec
	f.exec = func(cmd string) string {
		if strings.Contains(cmd, "mWakefulness") {
			return "  mWakefulness=Awake\n  isKeyguardShowing=true\n"
		}
		return inner(cmd)
	}
	f.mu.Unlock()
	time.Sleep(1100 * time.Millisecond)
	_, err := b.do("act", map[string]any{"steps": []any{map[string]any{"op": "tap", "x": 1.0, "y": 1.0}}})
	if err == nil || err.(*opError).Code != "locked" || !strings.Contains(err.Error(), "hand to the user") {
		t.Fatalf("locked: %v", err)
	}
	for _, c := range f.commands() {
		if strings.Contains(c, "input keyevent 82") || strings.Contains(c, "wm dismiss-keyguard") {
			t.Fatal("the keyguard is never touched")
		}
	}
}

func TestTransportPrefersUSBThenLAN(t *testing.T) {
	f := newFakeAdb(t)
	f.exec = phoneShell(chatXML, nil)
	f.devices = "100.81.148.55:40001 device model:Pixel"
	f.mdns = "adb-FAKE01-abc\t_adb-tls-connect._tcp\t10.0.0.20:40001\n"
	f.accept = map[string]bool{"10.0.0.20:40001": true}
	b := testBridge(t, f)
	pings := 0
	b.tsPing = func(string) string { pings++; return "DERP(blr) (relayed: slow)" }
	b.cfg.Phone.IP, b.cfg.Phone.Port, b.cfg.Phone.Guid = "100.81.148.55", 40001, "adb-FAKE01-abc"
	b.adbTick()
	if !b.agentMode() {
		t.Fatal("connected")
	}
	// on Tailscale, the LAN address mDNS shows is tried, and the bridge moves there
	time.Sleep(50 * time.Millisecond)
	b.mu.Lock()
	tr := b.transport
	b.mu.Unlock()
	if tr["kind"] != "lan" || b.cfg.Phone.IP != "10.0.0.20" {
		t.Fatalf("moved to the LAN: %+v ip %s connects %v", tr, b.cfg.Phone.IP, f.connects)
	}
	if !strings.Contains(strings.Join(b.cfg.Phone.IPs, ","), "100.81.148.55") {
		t.Fatal("the Tailscale IP is remembered as a fallback")
	}
	// candidates: the LAN before Tailscale
	b.cfg.Phone.IP = "100.81.148.55"
	c := b.candidates("")
	if len(c) < 2 || isTailscaleAddr(c[0]) {
		t.Fatalf("candidates: %v", c)
	}
	// USB (the same phone plugged into this machine) beats both
	f.mu.Lock()
	f.devices = "FAKE01 device usb:1-1 model:Pixel\n10.0.0.20:40001 device model:Pixel"
	f.mu.Unlock()
	b.cfg.Phone.Serialno = "FAKE01"
	if s := b.connectedSerial(); s != "FAKE01" {
		t.Fatalf("usb first: %s", s)
	}
}

// b16: device_settings_page (wifi, network) said "opened" while the page never came to the front. After `am start`
// the bridge checks the activity in front; not Settings: once more with NEW_TASK|CLEAR_TOP, then an honest error.
func TestDriveSettingsPageForeground(t *testing.T) {
	f, _, b := driveRig(t)
	var mu sync.Mutex
	front := "com.example.chat/.Main"
	mode := "first" // first: the first start works; retry: only the NEW_TASK|CLEAR_TOP one; never
	var starts []string
	f.mu.Lock()
	old := f.exec
	f.exec = func(cmd string) string {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case strings.Contains(cmd, "am start") && strings.Contains(cmd, "android.settings."):
			starts = append(starts, cmd)
			retry := strings.Contains(cmd, "-f 0x14000000")
			if mode == "first" || (mode == "retry" && retry) {
				front = "com.android.settings/.SubSettings"
			}
			return "Starting: Intent { act=android.settings.WIFI_SETTINGS }\nStatus: ok\nActivity: com.android.settings/.Settings$WifiSettingsActivity\nComplete\n"
		case strings.Contains(cmd, "topResumedActivity"):
			return "  topResumedActivity=ActivityRecord{1 u0 " + front + " t1}\n"
		}
		return old(cmd)
	}
	f.mu.Unlock()
	reset := func(m string) {
		mu.Lock()
		mode, front, starts = m, "com.example.chat/.Main", nil
		mu.Unlock()
	}
	nStarts := func() int { mu.Lock(); defer mu.Unlock(); return len(starts) }

	r, err := b.do("settings_page", map[string]any{"name": "wifi"})
	if err != nil || nStarts() != 1 || r.(map[string]any)["foreground"] != "com.android.settings" {
		t.Fatalf("first start: %v %v (%d starts)", r, err, nStarts())
	}
	reset("retry")
	r, err = b.do("settings_page", map[string]any{"name": "network"})
	if err != nil || nStarts() != 2 || r.(map[string]any)["retried"] != true {
		t.Fatalf("retry with NEW_TASK|CLEAR_TOP: %v %v (%d starts)", r, err, nStarts())
	}
	reset("never")
	_, err = b.do("settings_page", map[string]any{"name": "wifi"})
	var oe *opError
	if !errors.As(err, &oe) || oe.Code != "not_in_front" || !strings.Contains(oe.Msg, "com.example.chat") || nStarts() != 2 {
		t.Fatalf("an honest error: %v (%d starts)", err, nStarts())
	}
}

// b16: the embedded u2.jar is the one host/u2/README.md records (rebuilt with build-u2.sh: the loopback bind and
// FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES), and the patch carries both changes.
func TestEmbeddedU2IsTheRecordedOne(t *testing.T) {
	readme, err := os.ReadFile(filepath.Join("u2", "README.md"))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(u2Jar)
	if !strings.Contains(string(readme), "`"+hex.EncodeToString(sum[:])+"`") {
		t.Fatalf("host/u2/README.md must record the embedded jar's sha256 %x", sum)
	}
	patch, err := os.ReadFile(filepath.Join("u2", "loopback.patch"))
	if err != nil {
		t.Fatal(err)
	}
	for _, w := range []string{`+        super("127.0.0.1", port);`, `+        flags |= UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES;`, `+            return getUiAutomation(0);`} {
		if !strings.Contains(string(patch), w) {
			t.Fatalf("the patch lacks %q", w)
		}
	}
}

func TestU2SameJar(t *testing.T) {
	jar := []byte("fake-u2")
	sum := sha256.Sum256(jar)
	h := hex.EncodeToString(sum[:])
	if !u2Same(h+"  /data/local/tmp/kriya-u2.jar\n7\n", jar) {
		t.Fatal("same sha256")
	}
	if u2Same(strings.Repeat("ab", 32)+"  /data/local/tmp/kriya-u2.jar\n7\n", jar) {
		t.Fatal("same size, another sha256: pushed again")
	}
	if !u2Same("7\n", jar) || u2Same("8\n", jar) || u2Same("", jar) {
		t.Fatal("no sha256sum: by size")
	}
}

// b16: Android's accessibility chooser ("Tap a feature to start using it", listing "Kriya agent mode") kept popping
// up over the app. It is not part of the app: left out of reads (so of the numbering and "what changed").
const chooserWin = `<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.android.systemui" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,1400][1080,2400]">
<node index="0" text="Tap a feature to start using it" resource-id="" class="android.widget.TextView" package="com.android.systemui" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[60,1460][1020,1540]" />
<node index="1" text="Kriya agent mode" resource-id="" class="android.widget.TextView" package="com.android.systemui" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[60,1600][1020,1700]" />
<node index="2" text="Done" resource-id="" class="android.widget.Button" package="com.android.systemui" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[800,2250][1020,2350]" />
</node>`

func TestA11yChooserIgnored(t *testing.T) {
	app := []pbNode{{Pkg: "com.example.chat", Depth: 0, B: [4]int{0, 0, 1080, 2400}}, {Pkg: "com.example.chat", Text: "Tap a feature to start using it", Depth: 1, B: [4]int{0, 300, 1080, 400}}}
	ch := []pbNode{{Pkg: "com.android.systemui", Depth: 0, B: [4]int{0, 1400, 1080, 2400}}, {Pkg: "com.android.systemui", Text: "Tap a feature to start using it", Depth: 1}, {Pkg: "com.android.systemui", Text: "Kriya agent mode", Click: true, Depth: 1}}
	bar := []pbNode{{Pkg: "com.android.systemui", Depth: 0, B: [4]int{0, 0, 1080, 80}}, {Pkg: "com.android.systemui", Desc: "Battery 80 percent", Depth: 1}}
	got := dropA11yChooser(append(append(append([]pbNode{}, app...), ch...), bar...))
	if len(got) != 4 || got[1].Pkg != "com.example.chat" || got[3].Desc != "Battery 80 percent" {
		t.Fatalf("the chooser window only (an app's own text stays, the status bar stays): %+v", got)
	}
	// the "android" package hosts it on some versions
	ch[0].Pkg, ch[1].Pkg, ch[2].Pkg = "android", "android", "android"
	if got := dropA11yChooser(append(append([]pbNode{}, app...), ch...)); len(got) != 2 {
		t.Fatalf("android package: %+v", got)
	}

	// through the bridge: a fast read with the chooser over the app
	_, fs, b := driveRig(t)
	fs.mu.Lock()
	fs.u2XML = func() string {
		return strings.Replace(listScreen(1, false), "</node></hierarchy>", "</node>\n"+chooserWin+"</hierarchy>", 1)
	}
	fs.mu.Unlock()
	r, err := b.do("ui_dump", map[string]any{"fast": true})
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range r.(map[string]any)["nodes"].([]pbNode) {
		if n.Pkg == "com.android.systemui" || strings.Contains(n.Text, "Tap a feature") || n.Text == "Kriya agent mode" {
			t.Fatalf("the chooser is read: %+v", n)
		}
	}
}

// backKeys: the scrcpy BACK key presses (down events) the bridge sent.
func (fs *fakeStreams) backKeys() int {
	fs.mu.Lock()
	defer fs.mu.Unlock()
	n := 0
	for _, m := range fs.msgs {
		if m[0] == scKey && m[1] == 0 && binary.BigEndian.Uint32(m[2:6]) == 4 {
			n++
		}
	}
	return n
}

// imeRig: driveRig whose `dumpsys input_method` answers *out, and whose u2 screen shows Gboard while *kb.
func imeRig(t *testing.T) (*fakeAdb, *fakeStreams, *bridge, func(out string, kb bool)) {
	f, fs, b := driveRig(t)
	var mu sync.Mutex
	imeOut, kbUp := "  mInputShown=true\n", true
	f.mu.Lock()
	old := f.exec
	f.exec = func(cmd string) string {
		if strings.Contains(cmd, "dumpsys input_method") {
			mu.Lock()
			defer mu.Unlock()
			return imeOut
		}
		return old(cmd)
	}
	f.mu.Unlock()
	fs.mu.Lock()
	base := fs.u2XML
	fs.u2XML = func() string {
		mu.Lock()
		up := kbUp
		mu.Unlock()
		x := base()
		if up {
			x = strings.Replace(x, "</node></hierarchy>", "</node>\n"+gboardWin+"</hierarchy>", 1)
		}
		return x
	}
	fs.mu.Unlock()
	return f, fs, b, func(out string, kb bool) { mu.Lock(); imeOut, kbUp = out, kb; mu.Unlock() }
}

const gboardWin = `<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.google.android.inputmethod.latin" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,1500][1080,2400]">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.google.android.inputmethod.latin" content-desc="q" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,1600][108,1760]" />
</node>`

// b16: device_hide_keyboard pressed Back with no keyboard up (dumpsys said mIsInputViewShown=true, a stale flag of
// the IME's own) and closed the WhatsApp chat. Back only when the system says the IME is shown, and u2 (when it
// runs) sees the keyboard's window.
func TestHideKeyboardOnlyWhenShown(t *testing.T) {
	cases := []struct {
		out  string
		kb   bool
		want bool
	}{
		{"  mInputShown=false\n    mIsInputViewShown=true\n    isInputViewShown=true\n", false, false}, // the WhatsApp case
		{"  mInputShown=false\n", true, false},                                                         // the system wins
		{"  mInputShown=true\n", false, false},                                                         // u2 sees no keyboard window
		{"", false, false},                                                                             // unknown: no Back
		{"  mInputShown=true\n    mIsInputViewShown=true\n", true, true},
	}
	for i, c := range cases {
		_, fs, b, set := imeRig(t)
		set(c.out, c.kb)
		fs.reset()
		r, err := b.do("hide_keyboard", nil)
		if err != nil {
			t.Fatal(err)
		}
		if got := r.(map[string]any)["hidden"]; got != c.want || (fs.backKeys() > 0) != c.want {
			t.Fatalf("case %d (%q, kb %v): hidden %v, back keys %d", i, c.out, c.kb, got, fs.backKeys())
		}
		// the batch step too
		fs.reset()
		res, _ := b.do("act", map[string]any{"steps": []any{map[string]any{"op": "hide_keyboard"}}, "observe": false})
		if s := res.(map[string]any)["steps"].([]map[string]any); len(s) != 1 || s[0]["hidden"] != c.want || (fs.backKeys() > 0) != c.want {
			t.Fatalf("case %d act: %+v, back keys %d", i, res, fs.backKeys())
		}
	}
}

func TestParseIMEShown(t *testing.T) {
	for out, want := range map[string]bool{
		"  mInputShown=true\n":                               true,
		"  mInputShown=false\n  mIsInputViewShown=true\n":    false,
		"  mIsInputViewShown=true\n  mWindowVisible=true\n":  true, // no system flag (an older/other dump): the IME's own, all true
		"  mIsInputViewShown=true\n  mWindowVisible=false\n": false,
		"": false,
	} {
		if got := parseIMEShown(out); got != want {
			t.Errorf("parseIMEShown(%q) = %v", out, got)
		}
	}
}

// b16: typing hides the keyboard by default (the results get the whole screen); keep_keyboard:true keeps it up.
func TestTypeHidesKeyboardByDefault(t *testing.T) {
	_, fs, b, set := imeRig(t)
	set("  mInputShown=true\n", true)
	typeStep := func(extra map[string]any) map[string]any {
		fs.reset()
		st := map[string]any{"op": "text", "text": "milk", "x": 540, "y": 260}
		for k, v := range extra {
			st[k] = v
		}
		res, err := b.do("act", map[string]any{"steps": []any{st}, "observe": false})
		if err != nil {
			t.Fatal(err)
		}
		m := res.(map[string]any)
		if m["failed"] != nil {
			t.Fatalf("failed: %+v", m["failed"])
		}
		return m["steps"].([]map[string]any)[0]
	}
	// focus: the fake field takes it once tapped
	fs.mu.Lock()
	base := fs.u2XML
	fs.u2XML = func() string {
		return strings.Replace(base(), `focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,200][1040,320]"`, `focused="true" scrollable="false" password="false" visible-to-user="true" bounds="[40,200][1040,320]"`, 1)
	}
	fs.mu.Unlock()

	if s := typeStep(nil); s["keyboardHidden"] != true || s["keyboard"] != "hidden" || fs.backKeys() != 1 {
		t.Fatalf("default: %+v, back keys %d", s, fs.backKeys())
	}
	if s := typeStep(map[string]any{"enter": true}); s["keyboardHidden"] != true || fs.backKeys() != 1 {
		t.Fatalf("after enter: %+v, back keys %d", s, fs.backKeys())
	}
	if s := typeStep(map[string]any{"keep_keyboard": true}); s["keyboardHidden"] != false || s["keyboard"] != "kept" || fs.backKeys() != 0 {
		t.Fatalf("keep_keyboard: %+v, back keys %d", s, fs.backKeys())
	}
	// Enter closed the keyboard already (a search): nothing pressed, and the keyboard is down
	set("  mInputShown=false\n", false)
	if s := typeStep(map[string]any{"enter": true}); s["keyboardHidden"] != true || s["keyboard"] != "down" || fs.backKeys() != 0 {
		t.Fatalf("already down: %+v, back keys %d", s, fs.backKeys())
	}
}

// b16: a WhatsApp chat row whose preview says "Missed voice call" was refused as a send. The tap is judged by the
// element it lands on (the clickable row) and the row by its own name (its title), not the preview inside it. Call,
// video call, Send and Pay buttons stay guarded. A web button whose tree label is "Submit" is named by the text the
// user sees on it ("Add to cart").
const waXML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,0][1080,2400]">
<node index="0" text="" resource-id="com.whatsapp:id/voice_call" class="android.widget.ImageButton" package="com.whatsapp" content-desc="Voice call" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[700,100][800,200]" />
<node index="1" text="" resource-id="com.whatsapp:id/video_call" class="android.widget.ImageButton" package="com.whatsapp" content-desc="Video call" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[820,100][920,200]" />
<node index="2" text="" resource-id="com.whatsapp:id/list" class="androidx.recyclerview.widget.RecyclerView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="true" password="false" visible-to-user="true" bounds="[0,220][1080,1900]">
<node index="0" text="" resource-id="com.whatsapp:id/contact_row_container" class="android.widget.LinearLayout" package="com.whatsapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,240][1080,440]">
<node index="0" text="" resource-id="com.whatsapp:id/contact_photo" class="android.widget.ImageView" package="com.whatsapp" content-desc="Asha" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[30,260][190,420]" />
<node index="1" text="Asha" resource-id="com.whatsapp:id/conversations_row_contact_name" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[220,260][800,330]" />
<node index="2" text="10:42" resource-id="com.whatsapp:id/conversations_row_date" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[900,260][1050,330]" />
<node index="3" text="Missed voice call" resource-id="com.whatsapp:id/single_msg_tv" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[220,330][900,420]" />
</node>
</node>
<node index="3" text="" resource-id="com.whatsapp:id/send" class="android.widget.ImageButton" package="com.whatsapp" content-desc="Send" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[940,2200][1060,2320]" />
<node index="4" text="Pay ₹120" resource-id="com.whatsapp:id/pay" class="android.widget.Button" package="com.whatsapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[600,1920][900,2000]" />
<node index="5" text="" resource-id="add-to-cart-button" class="android.widget.Button" package="com.whatsapp" content-desc="Submit" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,1920][560,2040]" />
<node index="6" text="Add to cart" resource-id="" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[180,1950][420,2010]" />
<node index="7" text="" resource-id="buy-now-button" class="android.widget.Button" package="com.whatsapp" content-desc="Submit" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,2060][560,2160]" />
<node index="8" text="Buy Now" resource-id="" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[180,2080][420,2140]" />
</node></hierarchy>`

func TestSendGuardJudgesTheTappedElement(t *testing.T) {
	_, fs, b := driveRig(t)
	fs.mu.Lock()
	fs.u2XML = func() string { return waXML }
	fs.mu.Unlock()
	tap := func(x, y int) (map[string]any, map[string]any) {
		b.device().changed()
		res, err := b.do("act", map[string]any{"steps": []any{map[string]any{"op": "tap", "x": float64(x), "y": float64(y)}}, "observe": false})
		if err != nil {
			t.Fatal(err)
		}
		m := res.(map[string]any)
		f, _ := m["failed"].(map[string]any)
		var s map[string]any
		if st := m["steps"].([]map[string]any); len(st) > 0 {
			s = st[0]
		}
		return s, f
	}
	// the chat row, tapped on its preview line and on its centre: opens the chat, named by its title
	for _, p := range [][2]int{{540, 375}, {540, 340}, {300, 300}} {
		s, f := tap(p[0], p[1])
		if f != nil || s["label"] != "Asha" {
			t.Fatalf("chat row at %v: %+v %+v", p, s, f)
		}
	}
	// call, video call, send, pay, a web "Buy Now": refused without approval
	for _, c := range []struct {
		x, y int
		name string
	}{{750, 150, "Voice call"}, {870, 150, "Video call"}, {1000, 2260, "Send"}, {750, 1960, "Pay ₹120"}, {300, 2110, "Buy Now"}} {
		_, f := tap(c.x, c.y)
		if f == nil || f["code"] != "needs_approval" || !strings.Contains(str(f["message"]), c.name) {
			t.Fatalf("%s must need approval: %+v", c.name, f)
		}
	}
	// a web button whose tree label is "Submit": named by what the user sees
	s, f := tap(100, 1990)
	if f != nil || s["label"] != "Add to cart" {
		t.Fatalf("Add to cart: %+v %+v", s, f)
	}
}

// b22 (item 91): the WhatsApp chat row "C&C  Payment Approvals Request" (row [10]: "C&C Payment Approvals Request
// 9:41 pm Pranay Soni: Done …") was refused as a send/pay: its name has "Payment" in it, but opening a chat is
// navigation. A list or card row (and its avatar, named after the chat) is judged only when its title reads as an
// action; WhatsApp's Send, a UPI Pay button and Swiggy's Place order / Slide to Pay stay guarded.
const waListXML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,0][1080,2400]">
<node index="0" text="" resource-id="com.whatsapp:id/list" class="androidx.recyclerview.widget.RecyclerView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="true" password="false" visible-to-user="true" bounds="[0,1400][1080,2000]">
<node index="0" text="" resource-id="com.whatsapp:id/contact_row_container" class="android.widget.RelativeLayout" package="com.whatsapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,1500][1080,1660]">
<node index="0" text="" resource-id="com.whatsapp:id/contact_photo" class="android.widget.ImageView" package="com.whatsapp" content-desc="C&amp;C  Payment Approvals Request" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[30,1515][160,1645]" />
<node index="1" text="C&amp;C  Payment Approvals Request" resource-id="com.whatsapp:id/conversations_row_contact_name" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[200,1520][800,1580]" />
<node index="2" text="9:41 pm" resource-id="com.whatsapp:id/conversations_row_date" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[880,1520][1060,1570]" />
<node index="3" text="Pranay Soni: " resource-id="com.whatsapp:id/msg_from_tv" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[200,1590][420,1640]" />
<node index="4" text="Done …" resource-id="com.whatsapp:id/single_msg_tv" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[420,1590][900,1640]" />
</node>
<node index="1" text="" resource-id="" class="android.widget.LinearLayout" package="com.whatsapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[0,1680][1080,1840]">
<node index="0" text="Payments" resource-id="android:id/title" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[200,1700][800,1760]" />
<node index="1" text="History, payment methods" resource-id="android:id/summary" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[200,1770][900,1820]" />
</node>
</node>
<node index="1" text="" resource-id="com.whatsapp:id/send" class="android.widget.ImageButton" package="com.whatsapp" content-desc="Send" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[940,2200][1060,2320]" />
<node index="2" text="UPI Pay" resource-id="com.whatsapp:id/upi_pay" class="android.widget.Button" package="com.whatsapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,2200][400,2300]" />
<node index="3" text="" resource-id="" class="android.widget.Button" package="com.whatsapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,100][1040,220]">
<node index="0" text="₹499" resource-id="" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[80,120][300,200]" />
<node index="1" text="Place order" resource-id="" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[600,120][1000,200]" />
</node>
<node index="4" text="" resource-id="" class="android.view.View" package="com.whatsapp" content-desc="" clickable="true" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[40,240][1040,360]">
<node index="0" text="Slide to Pay" resource-id="" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[300,260][700,340]" />
<node index="1" text="₹499" resource-id="" class="android.widget.TextView" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" scrollable="false" password="false" visible-to-user="true" bounds="[800,260][1000,340]" />
</node>
</node></hierarchy>`

func TestSendGuardPassesListRows(t *testing.T) {
	_, fs, b := driveRig(t)
	fs.mu.Lock()
	fs.u2XML = func() string { return waListXML }
	fs.mu.Unlock()
	tap := func(x, y int) (map[string]any, map[string]any) {
		b.device().changed()
		res, err := b.do("act", map[string]any{"steps": []any{map[string]any{"op": "tap", "x": float64(x), "y": float64(y)}}, "observe": false})
		if err != nil {
			t.Fatal(err)
		}
		m := res.(map[string]any)
		f, _ := m["failed"].(map[string]any)
		var s map[string]any
		if st := m["steps"].([]map[string]any); len(st) > 0 {
			s = st[0]
		}
		return s, f
	}
	// the chat row (title, time, preview) and its avatar: open the chat
	for _, p := range [][2]int{{540, 1550}, {600, 1615}, {970, 1545}, {95, 1580}} {
		if s, f := tap(p[0], p[1]); f != nil {
			t.Fatalf("chat row at %v refused: %+v %+v", p, s, f)
		}
	}
	if s, f := tap(540, 1730); f != nil {
		t.Fatalf("a list item \"Payments\" that opens a screen: %+v %+v", s, f)
	}
	// Send, UPI Pay, Place order (on its price and on its caption), Slide to Pay: refused without approval
	for _, c := range []struct {
		x, y int
		name string
	}{{1000, 2260, "Send"}, {200, 2250, "UPI Pay"}, {200, 160, "Place order"}, {800, 160, "Place order"}, {540, 300, "Slide to Pay"}} {
		_, f := tap(c.x, c.y)
		if f == nil || f["code"] != "needs_approval" {
			t.Fatalf("%s must need approval: %+v", c.name, f)
		}
	}
	if isActionLabel("C&C  Payment Approvals Request") || isActionLabel("Payments") || !isActionLabel("Slide to Pay") || !isActionLabel("Pay ₹499") || !isActionLabel("UPI Pay") {
		t.Fatal("isActionLabel")
	}
}
