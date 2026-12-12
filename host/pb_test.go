package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"image"
	"image/png"
	"io"
	"log"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

const chatXML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.example.chat" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,0][1080,2400]">
  <node index="0" text="Chats with Asha &amp; Co" resource-id="com.example.chat:id/title" class="android.widget.TextView" package="com.example.chat" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[40,120][800,220]" />
  <node index="1" text="" hint="Message" resource-id="com.example.chat:id/entry" class="android.widget.EditText" package="com.example.chat" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="true" scrollable="false" long-clickable="true" password="false" selected="false" bounds="[40,2200][900,2320]" />
  <node index="2" text="Send" resource-id="com.example.chat:id/send" class="android.widget.ImageButton" package="com.example.chat" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[920,2200][1060,2320]" />
  <node index="3" text="hunter2" resource-id="com.example.chat:id/pw" class="android.widget.EditText" package="com.example.chat" content-desc="" checkable="false" checked="false" clickable="true" enabled="false" focusable="true" focused="false" scrollable="false" long-clickable="false" password="true" selected="false" bounds="[40,300][900,400]" />
</node></hierarchy>`

func TestParseUIXML(t *testing.T) {
	n, err := parseUIXML([]byte(chatXML), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(n) != 5 {
		t.Fatalf("nodes: %d", len(n))
	}
	if n[0].Depth != 0 || n[1].Depth != 1 || n[1].Text != "Chats with Asha & Co" || n[1].ID != "com.example.chat:id/title" {
		t.Fatalf("title: %+v", n[1])
	}
	e := n[2]
	if !e.Edit || !e.Focus || !e.Click || !e.LongClick || e.Hint != "Message" || e.B != [4]int{40, 2200, 900, 2320} || !e.Visible || !e.Enabled {
		t.Fatalf("entry: %+v", e)
	}
	if p := n[4]; !p.Password || p.Text != "" || p.Enabled {
		t.Fatalf("a password field never carries its text: %+v", p)
	}
	if m, _ := parseUIXML([]byte(chatXML), 2); len(m) != 2 {
		t.Fatalf("maxNodes: %d", len(m))
	}
	if _, err := parseUIXML([]byte("ERROR: could not get idle state."), 0); err == nil {
		t.Fatal("not a dump must fail")
	}
}

func TestSensitiveScreen(t *testing.T) {
	nodes, _ := parseUIXML([]byte(chatXML), 0)
	if why := sensitiveScreen(nodes, "com.example.chat"); why != "" {
		t.Fatalf("a chat is not sensitive: %s", why)
	}
	pin := append([]pbNode{}, nodes...)
	pin = append(pin, pbNode{Text: "Enter UPI PIN", Pkg: "com.example.chat"})
	if why := sensitiveScreen(pin, ""); why == "" {
		t.Fatal("PIN text")
	}
	pad := []pbNode{}
	for i := 0; i < 10; i++ {
		pad = append(pad, pbNode{Text: strconv.Itoa(i)})
	}
	if sensitiveScreen(pad, "com.phonepe.app") == "" || sensitiveScreen(pad, "com.example.calc") != "" {
		t.Fatal("a digit pad is sensitive in a payment app only")
	}
	if sensitiveScreen([]pbNode{{Password: true}}, "com.hdfc.bank") == "" {
		t.Fatal("password field in a bank app")
	}
	if sensitiveScreen([]pbNode{{Password: true, Focus: true}}, "com.example") == "" {
		t.Fatal("a focused password field")
	}
}

func TestParsers(t *testing.T) {
	s, err := parseScreen("Physical size: 1080x2424\nPhysical density: 420\n    mCurrentRotation=ROTATION_90\n")
	if err != nil || s.W != 2424 || s.H != 1080 || s.Density != 420 || s.Rotation != 1 {
		t.Fatalf("screen: %+v %v", s, err)
	}
	s, _ = parseScreen("Physical size: 1080x2400\nOverride size: 720x1600\nPhysical density: 420\nOverride density: 320\nmRotation=0")
	if s.W != 720 || s.H != 1600 || s.Density != 320 || s.Rotation != 0 {
		t.Fatalf("override: %+v", s)
	}
	if !parseLocked("    mKeyguardShowing=true\n  mWakefulness=Awake") || !parseLocked("mKeyguardShowing=false\n mWakefulness=Asleep") || parseLocked("isKeyguardShowing=false\nmKeyguardShowing=false\n  mWakefulness=Awake") {
		t.Fatal("locked")
	}
	win := `  Window #6 Window{aa11 u0 com.android.systemui}:
    mAttrs={ fl=NOT_FOCUSABLE SECURE }
  Window #7 Window{99433dc u0 com.example.bank/com.example.bank.Pay}:
    mAttrs={(0,0)(fillxfill) ty=BASE_APPLICATION
      fl=LAYOUT_IN_SCREEN SECURE HARDWARE_ACCELERATED
      pfl=NO_MOVE_ANIMATION
  mCurrentFocus=Window{99433dc u0 com.example.bank/com.example.bank.Pay}`
	if !parseSecure(win) {
		t.Fatal("secure focused window")
	}
	if parseSecure(strings.Replace(win, "LAYOUT_IN_SCREEN SECURE", "LAYOUT_IN_SCREEN", 1)) {
		t.Fatal("only the focused window counts")
	}
	d := parseDevices("10.0.97.2:34907     device product:aosp model:Pixel_8 device:x transport_id:1\nadb-ABC-x._adb-tls-connect._tcp offline\n")
	if len(d) != 2 || d[0].Model != "Pixel_8" || d[1].State != "offline" {
		t.Fatalf("devices: %+v", d)
	}
	m := parseMdns("adb-CUTTLE-gh6z9h\t_adb-tls-connect._tcp\t10.0.99.94:34907\nadb-CUTTLE-gh6z9h\t_adb._tcp\t10.0.99.94:5555\n")
	if len(m) != 2 || m[0].Type != "_adb-tls-connect._tcp" || m[0].Addr != "10.0.99.94:34907" {
		t.Fatalf("mdns: %+v", m)
	}
	apps := parseApps("package:com.whatsapp\npackage:com.example.x\n", "com.whatsapp/.Main\ncom.android.settings/.Settings\n", false)
	if len(apps) != 3 || apps[0].Pkg != "com.android.settings" || !apps[0].System || !apps[0].Launchable || apps[2].Pkg != "com.whatsapp" || apps[2].System {
		t.Fatalf("apps: %+v", apps)
	}
	if a, ok := inputTextArg("it's 100% fine"); !ok || a != `'it'\''s%s100\%%sfine'` {
		t.Fatalf("input text: %s", a)
	}
	if _, ok := inputTextArg("héllo"); ok {
		t.Fatal("input text is ASCII only")
	}
	if c, k, ok := keyCommand("back"); !ok || c != "input keyevent 4" || k != 4 {
		t.Fatal("back")
	}
	if c, _, ok := keyCommand("notifications"); !ok || !strings.HasPrefix(c, "cmd statusbar") {
		t.Fatal("notifications")
	}
	if _, _, ok := keyCommand("rm -rf"); ok {
		t.Fatal("unknown keys are refused")
	}
}

func TestScrcpyMessages(t *testing.T) {
	m := scTouchMsg(0, 100, 200, 1080, 2400, 0xfffffffffffffffe)
	if len(m) != 32 || m[0] != scTouch || binary.BigEndian.Uint32(m[10:]) != 100 || binary.BigEndian.Uint16(m[18:]) != 1080 || binary.BigEndian.Uint16(m[22:]) != 0xffff {
		t.Fatalf("touch: %x", m)
	}
	c := scClipMsg(7, true, "नमस्ते")
	if c[0] != scSetClip || binary.BigEndian.Uint64(c[1:]) != 7 || c[9] != 1 || string(c[14:]) != "नमस्ते" {
		t.Fatalf("clip: %x", c)
	}
	long := strings.Repeat("é", 400)
	parts := scTextMsgs(long)
	total := ""
	for _, p := range parts {
		if len(p)-5 > 300 {
			t.Fatal("≤ 300 bytes per text message")
		}
		total += string(p[5:])
	}
	if total != long {
		t.Fatal("text split must keep whole runes")
	}
	if avcCodec([]byte{0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0}) != "avc1.42c01f" {
		t.Fatal("codec")
	}
	if w := wirePack(wKey, []byte{1, 2}); len(w) != 7 || w[0] != wKey || binary.BigEndian.Uint32(w[1:]) != 2 {
		t.Fatal("wire")
	}
}

// ---------------------------------------------------------------- a fake adb server (smart sockets)

type fakeAdb struct {
	ln       net.Listener
	mu       sync.Mutex
	cmds     []string
	devices  string // host:devices-l answer
	mdns     string
	pairOK   bool
	connects []string
	discons  []string        // host:disconnect:<serial> calls
	accept   map[string]bool // host:connect answers "connected" for these too (besides 10.0.0.5:40001)
	multi    bool            // several transports at once: connect adds one, disconnect removes only that one
	exec     func(cmd string) string
	// stream: a long-lived device service (shell:, tcp:, localabstract:); true = handled (it owns the conn)
	stream func(svc string, c net.Conn) bool
}

func newFakeAdb(t *testing.T) *fakeAdb {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeAdb{ln: ln, pairOK: true}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serve(c)
		}
	}()
	t.Cleanup(func() { ln.Close() })
	return f
}

func readReq(r *bufio.Reader) (string, error) {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return "", err
	}
	n, _ := strconv.ParseUint(string(h[:]), 16, 32)
	b := make([]byte, n)
	_, err := io.ReadFull(r, b)
	return string(b), err
}

func okay(c net.Conn, s string) { fmt.Fprintf(c, "OKAY%04x%s", len(s), s) }

func (f *fakeAdb) serve(c net.Conn) {
	defer c.Close()
	r := bufio.NewReader(c)
	req, err := readReq(r)
	if err != nil {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case req == "host:version":
		okay(c, "0029")
	case req == "host:devices-l":
		okay(c, f.devices)
	case req == "host:mdns:services":
		okay(c, f.mdns)
	case strings.HasPrefix(req, "host:pair:"):
		if f.pairOK {
			okay(c, "Successfully paired to "+strings.SplitN(req, ":", 4)[3]+" [guid=adb-FAKE01-abc]")
		} else {
			okay(c, "Failed: Wrong password or connection was dropped.")
		}
	case strings.HasPrefix(req, "host:connect:"):
		a := strings.TrimPrefix(req, "host:connect:")
		f.connects = append(f.connects, a)
		if a == "10.0.0.5:40001" || f.accept[a] {
			line := a + " device product:x model:Pixel_Fake device:y"
			if f.multi && f.devices != "" {
				if !strings.Contains("\n"+f.devices, "\n"+a+" ") {
					f.devices += "\n" + line
				}
			} else {
				f.devices = line
			}
			okay(c, "connected to "+a)
		} else {
			okay(c, "failed to connect to "+a)
		}
	case strings.HasPrefix(req, "host:disconnect:"):
		gone := strings.TrimPrefix(req, "host:disconnect:")
		f.discons = append(f.discons, gone)
		if f.multi {
			var keep []string
			for _, l := range strings.Split(f.devices, "\n") {
				if l != "" && !strings.HasPrefix(l, gone+" ") {
					keep = append(keep, l)
				}
			}
			f.devices = strings.Join(keep, "\n")
		} else {
			f.devices = ""
		}
		okay(c, "disconnected")
	case strings.HasPrefix(req, "host:transport:"):
		c.Write([]byte("OKAY"))
		svc, err := readReq(r)
		if err != nil {
			return
		}
		if f.stream != nil && !strings.HasPrefix(svc, "exec:") && svc != "sync:" {
			st := f.stream
			f.cmds = append(f.cmds, svc)
			f.mu.Unlock()
			handled := st(svc, c)
			f.mu.Lock()
			if handled {
				return
			}
		}
		cmd := strings.TrimPrefix(svc, "exec:")
		f.cmds = append(f.cmds, cmd)
		c.Write([]byte("OKAY"))
		out := ""
		if f.exec != nil {
			out = f.exec(cmd)
		}
		c.Write([]byte(out))
	default:
		fmt.Fprintf(c, "FAIL%04x%s", len("unknown"), "unknown")
	}
}

func (f *fakeAdb) commands() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.cmds...)
}

func testBridge(t *testing.T, f *fakeAdb) *bridge {
	dir := t.TempDir()
	cfg := filepath.Join(dir, "config.json")
	if err := saveBridgeConfig(cfg, &bridgeConfig{URL: "http://127.0.0.1:1", Token: "upad_xxxxxxxxxxxxxxxxxxxxxxxx", PollMs: 50}); err != nil {
		t.Fatal(err)
	}
	b, err := newBridge(cfg, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	b.log = log.New(io.Discard, "", 0)
	b.probe = func(string) error { return nil }
	// the fallbacks (input, uiautomator dump) unless a test gives fake scrcpy / u2 streams
	b.cfg.NoU2, b.cfg.NoScrcpy = true, true
	port := f.ln.Addr().(*net.TCPAddr).Port
	b.adbSrv.Port = port
	b.adb = b.adbSrv.client()
	return b
}

// phoneShell answers the device commands like a phone with `screen` in front.
func phoneShell(screen string, extra map[string]string) func(string) string {
	return func(cmd string) string {
		for k, v := range extra {
			if strings.Contains(cmd, k) {
				return v
			}
		}
		switch {
		case strings.HasPrefix(cmd, "getprop"):
			return "Google\nPixel Fake\n15\n35\nFAKE01\n"
		case strings.HasPrefix(cmd, "wm size"):
			return "Physical size: 1080x2400\nPhysical density: 420\n mCurrentRotation=ROTATION_0\n"
		case strings.Contains(cmd, "topResumedActivity"):
			return "  topResumedActivity=ActivityRecord{1 u0 com.example.chat/.Main t1}\n"
		case strings.Contains(cmd, "KeyguardShowing"):
			return "mKeyguardShowing=false\n  mWakefulness=Awake\n"
		case strings.HasPrefix(cmd, "uiautomator dump"):
			return screen
		case strings.HasPrefix(cmd, "dumpsys window windows"):
			return "  mCurrentFocus=Window{1 u0 com.example.chat/.Main}"
		case strings.HasPrefix(cmd, "screencap"):
			var buf bytes.Buffer
			_ = png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 40, 80)))
			return buf.String()
		}
		return ""
	}
}

func TestBridgePairConnectAndOps(t *testing.T) {
	f := newFakeAdb(t)
	f.exec = phoneShell(chatXML, nil)
	b := testBridge(t, f)

	// no phone yet: device ops answer agent_mode_off, info says not connected
	if _, err := b.do("tap", map[string]any{"x": 1.0, "y": 2.0}); err == nil || err.(*opError).Code != "agent_mode_off" {
		t.Fatalf("tap without a phone: %v", err)
	}
	b.adbTick()
	if b.state != stNoPhone {
		t.Fatalf("state: %s", b.state)
	}
	// pairing: bad code refused before adb is asked
	if _, err := b.do("pair", map[string]any{"code": "12ab", "host": "10.0.0.5:37000"}); err == nil || err.(*opError).Code != "bad_args" {
		t.Fatal("bad code")
	}
	// mDNS advertises an address this machine can't route to: the bridge tries the paired IP with that port
	f.mu.Lock()
	f.mdns = "adb-FAKE01-abc\t_adb-tls-connect._tcp\t10.0.99.9:40001\n"
	f.mu.Unlock()
	r, err := b.do("pair", map[string]any{"code": "123456", "host": "10.0.0.5:37000"})
	if err != nil {
		t.Fatal(err)
	}
	if res := r.(map[string]any); res["connected"] != true {
		t.Fatalf("pair: %+v", res)
	}
	if b.cfg.Phone.Guid != "adb-FAKE01-abc" || b.cfg.Phone.IP != "10.0.0.5" || b.cfg.Phone.Port != 40001 || !b.agentMode() {
		t.Fatalf("remembered: %+v", b.cfg.Phone)
	}
	// the token and the pairing code never land in the state file; the config is 0600
	st, _ := os.ReadFile(b.statePath)
	if strings.Contains(string(st), "upad_") || strings.Contains(string(st), "123456") {
		t.Fatal("state.json must not hold secrets")
	}
	if fi, _ := os.Stat(b.cfgPath); fi.Mode().Perm() != 0o600 {
		t.Fatalf("config mode %v", fi.Mode())
	}

	// ops
	if _, err := b.do("tap", map[string]any{"x": 540.0, "y": 1200.0}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.do("swipe", map[string]any{"x1": 1.0, "y1": 2.0, "x2": 3.0, "y2": 4.0}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.do("key", map[string]any{"key": "home"}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.do("key", map[string]any{"key": "volume_up; reboot"}); err == nil || err.(*opError).Code != "not_supported" {
		t.Fatal("unknown key")
	}
	res, err := b.do("set_text", map[string]any{"text": "hi there"})
	if err != nil {
		t.Fatal(err)
	}
	if fl := res.(map[string]any)["field"].(map[string]any); fl["label"] != "Message" {
		t.Fatalf("field: %+v", fl)
	}
	dump, err := b.do("ui_dump", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	if d := dump.(map[string]any); d["pkg"] != "com.example.chat" || len(d["nodes"].([]pbNode)) != 5 {
		t.Fatalf("dump: %+v", d)
	}
	shot, err := b.do("screenshot", map[string]any{"maxW": 20.0})
	if err != nil {
		t.Fatal(err)
	}
	sm := shot.(map[string]any)
	pngb, _ := base64.StdEncoding.DecodeString(sm["png"].(string))
	if sm["w"] != 20 || sm["h"] != 40 || string(pngb[1:4]) != "PNG" {
		t.Fatalf("screenshot scaled to maxW: %v×%v", sm["w"], sm["h"])
	}
	if _, err := b.do("open_url", map[string]any{"url": "https://evil.example"}); err == nil {
		t.Fatal("only market:// links")
	}
	if _, err := b.do("open_app", map[string]any{"pkg": "com.x; rm -rf /"}); err == nil {
		t.Fatal("open_app takes a package name only")
	}
	info, _ := b.do("info", nil)
	if im := info.(map[string]any); im["agentMode"] != true || im["foreground"] != "com.example.chat" {
		t.Fatalf("info: %+v", im)
	}
	want := []string{"input tap 540 1200", "input swipe 1 2 3 4 300", "input keyevent 3", "input text 'hi%sthere'"}
	got := strings.Join(f.commands(), "\n")
	for _, w := range want {
		if !strings.Contains(got, w) {
			t.Fatalf("missing %q in:\n%s", w, got)
		}
	}

	// the adb connection drops: the bridge notices, and reconnects through mDNS + the remembered IP
	f.mu.Lock()
	f.devices = ""
	f.mu.Unlock()
	b.adbTick()
	if f.devices == "" || !b.agentMode() {
		t.Fatalf("reconnect: %s %v", b.state, f.connects)
	}

	// disconnect holds until connect
	b.do("disconnect", nil)
	b.adbTick()
	if b.agentMode() || b.state != stHold {
		t.Fatalf("hold: %s", b.state)
	}
	if _, err := b.do("connect", map[string]any{}); err != nil || !b.agentMode() {
		t.Fatalf("connect: %v", err)
	}

	// agent mode off in Kriya: adb dropped, connect refused, until on again
	b.setAgentMode(false)
	if b.agentMode() || f.devices != "" {
		t.Fatal("paused must drop adb")
	}
	if _, err := b.do("connect", nil); err == nil || err.(*opError).Code != "agent_mode_off" {
		t.Fatal("connect while paused")
	}
	b.setAgentMode(true)
	b.adbTick()
	if !b.agentMode() {
		t.Fatalf("resume: %s", b.state)
	}

	// Wireless debugging off: one clear line
	f.mu.Lock()
	f.devices, f.mdns = "", ""
	f.mu.Unlock()
	b.cfg.Phone.Port = 1
	b.adbTick()
	if b.state != stOff || !strings.Contains(b.line, "Wireless debugging") {
		t.Fatalf("off: %s %s", b.state, b.line)
	}
}

func TestBridgeRefusesSensitive(t *testing.T) {
	f := newFakeAdb(t)
	pinXML := strings.Replace(chatXML, "Chats with Asha &amp; Co", "Enter UPI PIN", 1)
	f.exec = phoneShell(pinXML, nil)
	f.devices = "10.0.0.5:40001 device model:Pixel"
	b := testBridge(t, f)
	b.cfg.Phone.IP = "10.0.0.5"
	b.adbTick()
	if !b.agentMode() {
		t.Fatal("connected")
	}
	for _, op := range []string{"tap", "swipe", "set_text"} {
		_, err := b.do(op, map[string]any{"x": 1.0, "y": 1.0, "text": "1234"})
		if err == nil || err.(*opError).Code != "sensitive_screen" {
			t.Fatalf("%s on a PIN screen: %v", op, err)
		}
	}
	// keys that leave are fine; enter is not
	if _, err := b.do("key", map[string]any{"key": "back"}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.do("key", map[string]any{"key": "enter"}); err == nil {
		t.Fatal("enter on a PIN screen")
	}
	for _, c := range f.commands() {
		if strings.HasPrefix(c, "input tap") || strings.HasPrefix(c, "input text") {
			t.Fatalf("nothing may reach the phone: %s", c)
		}
	}

	// a focused password field (no payment app): text refused
	pwXML := strings.Replace(strings.Replace(chatXML, `focused="true" scrollable="false" long-clickable="true" password="false"`, `focused="false" scrollable="false" long-clickable="true" password="false"`, 1),
		`enabled="false" focusable="true" focused="false" scrollable="false" long-clickable="false" password="true"`, `enabled="true" focusable="true" focused="true" scrollable="false" long-clickable="false" password="true"`, 1)
	f.mu.Lock()
	f.exec = phoneShell(pwXML, nil)
	f.mu.Unlock()
	time.Sleep(1600 * time.Millisecond) // the cached dump expires
	if _, err := b.do("set_text", map[string]any{"text": "secret"}); err == nil || err.(*opError).Code != "sensitive_screen" {
		t.Fatalf("password field: %v", err)
	}

	// FLAG_SECURE: the screenshot answers secure_screen, never a black PNG
	f.mu.Lock()
	f.exec = phoneShell(chatXML, map[string]string{"dumpsys window windows": "  Window #1 Window{1 u0 com.bank/.Pay}:\n      fl=SECURE\n  mCurrentFocus=Window{1 u0 com.bank/.Pay}"})
	f.mu.Unlock()
	if _, err := b.do("screenshot", nil); err == nil || err.(*opError).Code != "secure_screen" {
		t.Fatalf("secure: %v", err)
	}
	// locked: no dump, no screenshot, no taps
	f.mu.Lock()
	f.exec = phoneShell(chatXML, map[string]string{"KeyguardShowing": "mKeyguardShowing=true\nmWakefulness=Awake"})
	f.mu.Unlock()
	time.Sleep(1100 * time.Millisecond) // the power / lock state is cached 1 s
	for _, op := range []string{"ui_dump", "screenshot", "tap"} {
		if _, err := b.do(op, map[string]any{"x": 1.0, "y": 1.0}); err == nil || err.(*opError).Code != "locked" {
			t.Fatalf("%s locked: %v", op, err)
		}
	}
}

func TestBridgePairFails(t *testing.T) {
	f := newFakeAdb(t)
	f.pairOK = false
	b := testBridge(t, f)
	_, err := b.do("pair", map[string]any{"code": "123456", "host": "10.0.0.5:37000"})
	if err == nil || err.(*opError).Code != "pair_failed" || strings.Contains(err.Error(), "123456") {
		t.Fatalf("pair failure (and the code is never echoed): %v", err)
	}
}

func TestUnzipStaysInside(t *testing.T) {
	var buf bytes.Buffer
	zw := newZip(&buf, map[string]string{"platform-tools/adb": "#!/bin/sh\n", "platform-tools/lib64/x.so": "x", "../evil": "no", "other/y": "no"})
	_ = zw
	dir := t.TempDir()
	if err := unzipTo(buf.Bytes(), dir, "platform-tools/"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "platform-tools", "adb")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "other")); err == nil {
		t.Fatal("only the prefix")
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(dir), "evil")); err == nil {
		t.Fatal("no path outside")
	}
}

func newZip(w io.Writer, files map[string]string) error {
	zw := zip.NewWriter(w)
	for name, body := range files {
		h := &zip.FileHeader{Name: name, Method: zip.Store}
		h.SetMode(0o755)
		f, err := zw.CreateHeader(h)
		if err != nil {
			return err
		}
		_, _ = f.Write([]byte(body))
	}
	return zw.Close()
}

func TestInstallBridgeNoService(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	// HT1: never the KRIYA_HOST_HOME the tests inherited (a host worker's is the machine's live folder).
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(h, ".kriya-host"))
	if _, err := installBridge("not-a-token", "https://kriya.example", "/bin/true", 5047, false); err == nil {
		t.Fatal("a token that isn't upad_ is refused")
	}
	tok := "upad_" + strings.Repeat("a", 40)
	r, err := installBridge(tok, "https://kriya.example/", "/bin/true", 5050, false)
	if err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(bridgeCfgPath())
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("config: %v %v", fi, err)
	}
	if r["installed"] != true || r["url"] != "https://kriya.example" || r["service"] != "not installed" {
		t.Fatalf("status: %+v", r)
	}
	// the remembered phone and the token survive a reinstall without a token (an update)
	c, _ := loadBridgeConfig(bridgeCfgPath())
	c.Phone.IP, c.Phone.Port = "10.0.0.20", 40001
	_ = saveBridgeConfig(bridgeCfgPath(), c)
	if _, err := installBridge("", "", "", 0, false); err != nil {
		t.Fatal(err)
	}
	c, _ = loadBridgeConfig(bridgeCfgPath())
	if c.Token != tok || c.Phone.IP != "10.0.0.20" || c.AdbPort != 5050 {
		t.Fatalf("kept: %+v", c)
	}
	if strings.Contains(fmt.Sprint(bridgeStatus()), "upad_") || strings.Contains(fmt.Sprint(bridgeCapsInfo()), "upad_") {
		t.Fatal("status and caps never carry the token")
	}
	if u := uninstallBridge(); u["ok"] != true {
		t.Fatal("uninstall")
	}
	if _, err := os.Stat(bridgeCfgPath()); err == nil {
		t.Fatal("the token goes with uninstall")
	}
	if bridgeCapsInfo() != nil {
		t.Fatal("no caps when not installed")
	}
}

func TestEmbeddedScrcpyIsTheVendoredOne(t *testing.T) {
	v, err := os.ReadFile(filepath.Join("..", "tools", "android-device", "vendor", "scrcpy-server-v5.0.1"))
	if err != nil {
		t.Skip("the tool's vendor folder is not here")
	}
	if !bytes.Equal(v, scrcpyJar) {
		t.Fatal("host/assets/scrcpy-server-v5.0.1 must be the copy in tools/android-device/vendor")
	}
}
