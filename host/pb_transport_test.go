package main

import (
	"bytes"
	"log"
	"strings"
	"sync"
	"testing"
	"time"
)

// b20 (item 86 b–d): the link order, device_connect({via}), the preferred link, USB that is plugged in but not
// allowed, and the reconnect back-off (the desk log: "connect 100.81.148.55:42715: dial tcp …: i/o timeout" and the
// same "unreachable" line every 7 s).

const usbDevLine = lanSerial + " device usb:1-4 product:tegu model:Pixel_10 device:tegu transport_id:3"

func TestLinkOrder(t *testing.T) {
	for _, c := range []struct{ pin, pref, want string }{
		{"", "", "usb lan tailscale"},
		{"", "tailscale", "tailscale usb lan"},
		{"", "lan", "lan usb tailscale"},
		{"usb", "tailscale", "usb tailscale lan"},
		{"tailscale", "", "tailscale usb lan"},
	} {
		if got := strings.Join(linkOrder(c.pin, c.pref), " "); got != c.want {
			t.Errorf("pin %q pref %q: %s, want %s", c.pin, c.pref, got, c.want)
		}
	}
	for in, want := range map[string]string{"USB": "usb", "wifi": "lan", "Wi-Fi": "lan", "tailscale": "tailscale", "auto": "", "": ""} {
		if got, ok := normLink(in); !ok || got != want {
			t.Errorf("normLink(%q) = %q %v", in, got, ok)
		}
	}
	if _, ok := normLink("bluetooth"); ok {
		t.Error("bluetooth is not a link")
	}
	if reachBackoff(1) != 0 || reachBackoff(2) != 5*time.Second || reachBackoff(3) != 10*time.Second || reachBackoff(30) != 2*time.Minute {
		t.Errorf("backoff: %v %v %v %v", reachBackoff(1), reachBackoff(2), reachBackoff(3), reachBackoff(30))
	}
}

// (c) with USB plugged in, the bridge uses USB even though a Tailscale transport is up (a Wireless debugging host was
// used before); and device_connect without a host keeps USB.
func TestUSBFirstWhenPluggedIn(t *testing.T) {
	f, b := lanPhone(t)
	b.cfg.Phone.Serialno = lanSerial
	f.mu.Lock()
	f.devices = tsAddr + " device product:x model:Pixel_10 device:y\n" + usbDevLine
	f.mu.Unlock()
	b.adbTick()
	if d := b.device(); d == nil || d.serial != lanSerial {
		t.Fatalf("attached: %+v", b.device())
	}
	if tr := transportNow(b); tr["kind"] != "usb" {
		t.Fatalf("transport: %+v", tr)
	}
	if !strings.Contains(b.line, "over USB") {
		t.Fatalf("line: %s", b.line)
	}
	if _, err := b.do("connect", map[string]any{}); err != nil {
		t.Fatal(err)
	}
	if d := b.device(); d == nil || d.serial != lanSerial {
		t.Fatalf("connect without a host kept USB: %+v", b.device())
	}
}

// (c) device_connect({via}) forces a link and keeps it (the next ticks don't move back); via usb comes back.
func TestConnectViaPinsTheLink(t *testing.T) {
	f, b := lanPhone(t)
	b.cfg.Phone.Serialno = lanSerial
	f.mu.Lock()
	f.devices = usbDevLine
	f.mu.Unlock()
	b.adbTick()
	if d := b.device(); d == nil || d.serial != lanSerial {
		t.Fatalf("usb first: %+v", b.device())
	}
	r, err := b.do("connect", map[string]any{"via": "tailscale"})
	if err != nil {
		t.Fatal(err)
	}
	if d := b.device(); d == nil || d.serial != tsAddr {
		t.Fatalf("via tailscale: %+v %v", b.device(), r)
	}
	b.adbTick()
	b.adbTick()
	if d := b.device(); d == nil || d.serial != tsAddr {
		t.Fatalf("the pin holds over the ticks: %+v", b.device())
	}
	if _, err := b.do("connect", map[string]any{"via": "usb"}); err != nil {
		t.Fatal(err)
	}
	if d := b.device(); d == nil || d.serial != lanSerial {
		t.Fatalf("via usb: %+v", b.device())
	}
	// the Tailscale transport was not torn down by forcing USB (it is the fallback when unplugged)…
	f.mu.Lock()
	f.devices = strings.ReplaceAll(f.devices, usbDevLine, "")
	f.mu.Unlock()
	b.adbTick()
	if d := b.device(); d == nil || d.serial != tsAddr {
		t.Fatalf("unplugged: falls back to Tailscale: %+v (%s)", b.device(), b.line)
	}
	if _, err := b.do("connect", map[string]any{"via": "carrier pigeon"}); err == nil || err.(*opError).Code != "bad_args" {
		t.Fatalf("bad via: %v", err)
	}
}

// (c) the user prefers Tailscale (11 Nov): a bridge setting, kept in the config; Tailscale first when it answers.
func TestPreferredLinkSetting(t *testing.T) {
	f, b := lanPhone(t)
	b.cfg.Phone.Serialno = lanSerial
	r, err := b.do("setting", map[string]any{"op": "set", "key": "preferred_link", "value": "tailscale"})
	if err != nil {
		t.Fatal(err)
	}
	if m := r.(map[string]any); m["value"] != "tailscale" || strings.Join(m["order"].([]string), ",") != "tailscale,usb,wifi" {
		t.Fatalf("setting: %+v", m)
	}
	c, _ := loadBridgeConfig(b.cfgPath)
	if c.PreferredLink != "tailscale" {
		t.Fatalf("saved: %+v", c.transportConfig)
	}
	f.mu.Lock()
	f.devices = usbDevLine + "\n" + tsAddr + " device product:x model:Pixel_10 device:y"
	f.mu.Unlock()
	b.adbTick()
	if d := b.device(); d == nil || d.serial != tsAddr {
		t.Fatalf("preferred tailscale: %+v", b.device())
	}
	// on USB only, it looks for Tailscale (once a minute) and moves there
	f.mu.Lock()
	f.devices = usbDevLine
	f.mu.Unlock()
	b.adbTick()
	b.mu.Lock()
	b.lanTry = time.Time{}
	b.mu.Unlock()
	b.adbTick()
	if d := b.device(); d == nil || d.serial != tsAddr {
		t.Fatalf("moved to the preferred link: %+v (%s)", b.device(), strings.Join(f.connects, ","))
	}
	if g, _ := b.do("setting", map[string]any{"op": "get", "key": "preferred_link"}); g.(map[string]any)["value"] != "tailscale" {
		t.Fatalf("get: %+v", g)
	}
	if _, err := b.do("setting", map[string]any{"op": "set", "key": "preferred_link", "value": "nfc"}); err == nil {
		t.Fatal("nfc refused")
	}
	info := b.bridgeInfo()["link"].(map[string]any)
	if info["preferred"] != "tailscale" {
		t.Fatalf("bridge info: %+v", info)
	}
}

// USB is plugged in but the phone hasn't allowed this computer: the line says so, and via usb answers what to do.
func TestUSBUnauthorizedIsNamed(t *testing.T) {
	f, b := lanPhone(t)
	b.cfg.Phone.Serialno = lanSerial
	f.mu.Lock()
	f.devices = lanSerial + " unauthorized usb:1-4 transport_id:3\n" + tsAddr + " device product:x model:Pixel_10 device:y"
	f.mu.Unlock()
	b.adbTick()
	if d := b.device(); d == nil || d.serial != tsAddr {
		t.Fatalf("on Tailscale: %+v", b.device())
	}
	if !strings.Contains(b.line, "Allow USB debugging") {
		t.Fatalf("line names USB: %s", b.line)
	}
	r, err := b.do("connect", map[string]any{"via": "usb"})
	if err != nil {
		t.Fatal(err)
	}
	if w := r.(map[string]any)["warning"]; !strings.Contains(str(w), "Allow USB debugging") || !strings.Contains(str(w), "still connected over Tailscale") {
		t.Fatalf("warning: %v", r)
	}
	f.mu.Lock()
	f.devices = lanSerial + " unauthorized usb:1-4 transport_id:3"
	f.mu.Unlock()
	b.dropDev("test", false)
	if _, err := b.do("connect", map[string]any{"via": "usb"}); err == nil || err.(*opError).Code != "no_usb" {
		t.Fatalf("no usb: %v", err)
	}
}

// The desk log (11 Nov): a stale Tailscale address redialled every tick, and the same two lines logged every 7 s.
// Now: back-off per address, the error logged once, the unreachable line once; a new mDNS port is tried at once.
func TestReconnectBacksOffAndLogsOnce(t *testing.T) {
	f, b := lanPhone(t)
	var buf bytes.Buffer
	var mu sync.Mutex
	b.log = log.New(lockedWriter{&mu, &buf}, "", 0)
	f.mu.Lock()
	f.accept = map[string]bool{} // nothing answers
	f.mu.Unlock()
	b.cfg.Phone.IPs = []string{"100.81.148.55"}
	b.cfg.Phone.Port = 42715
	for i := 0; i < 8; i++ {
		b.adbTick()
	}
	f.mu.Lock()
	n := 0
	for _, c := range f.connects {
		if c == "100.81.148.55:42715" {
			n++
		}
	}
	f.mu.Unlock()
	if n > 2 {
		t.Fatalf("redialled the stale address %d times in 8 ticks", n)
	}
	if b.state != stOff {
		t.Fatalf("state: %s", b.state)
	}
	mu.Lock()
	out := buf.String()
	mu.Unlock()
	if c := strings.Count(out, "connect 100.81.148.55:42715:"); c != 1 {
		t.Fatalf("the failure logged %d times:\n%s", c, out)
	}
	if c := strings.Count(out, "unreachable: "); c != 1 {
		t.Fatalf("the unreachable line logged %d times:\n%s", c, out)
	}
	// Wireless debugging was turned on again: mDNS shows the new port; it is tried at once
	f.mu.Lock()
	f.accept = map[string]bool{"10.0.0.22:43955": true}
	f.mdns = "adb-" + lanSerial + "-hvusYJ\t_adb-tls-connect._tcp\t10.0.0.22:43955\n"
	f.mu.Unlock()
	b.adbTick()
	if d := b.device(); d == nil || d.serial != "10.0.0.22:43955" {
		t.Fatalf("new port: %+v (%s)", b.device(), b.line)
	}
	// a connect from the user lifts the back-off
	b.liftBackoff()
	if b.reachWait("100.81.148.55:42715") {
		t.Fatal("lifted")
	}
}

// (b) the transport is cleared when the phone drops (device_status no longer claims a link).
func TestTransportClearedOnDrop(t *testing.T) {
	f, b := lanPhone(t)
	b.cfg.Phone.Serialno = lanSerial
	f.mu.Lock()
	f.devices = usbDevLine
	f.mu.Unlock()
	b.adbTick()
	if tr := transportNow(b); tr["kind"] != "usb" {
		t.Fatalf("usb: %+v", tr)
	}
	b.dropDev("test", false)
	if tr := transportNow(b); tr != nil {
		t.Fatalf("cleared: %+v", tr)
	}
}

// Over Tailscale the path is pinged while attached (kept warm, and the status shows the path now).
func TestTailscaleKeptWarm(t *testing.T) {
	old := warmEvery
	warmEvery = 30 * time.Millisecond
	defer func() { warmEvery = old }()
	f, b := lanPhone(t)
	var pings int
	var mu sync.Mutex
	path := "DERP(fra)"
	b.tsPing = func(string) string {
		mu.Lock()
		defer mu.Unlock()
		pings++
		if pings > 2 {
			path = "direct 10.0.0.22:41641"
		}
		return path
	}
	onTailscale(f)
	b.adbTick()
	time.Sleep(250 * time.Millisecond)
	mu.Lock()
	n := pings
	mu.Unlock()
	if n < 3 {
		t.Fatalf("pinged %d times", n)
	}
	if tr := transportNow(b); !strings.HasPrefix(str(tr["path"]), "direct") {
		t.Fatalf("path now: %+v", tr)
	}
}

type lockedWriter struct {
	mu *sync.Mutex
	w  *bytes.Buffer
}

func (l lockedWriter) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.w.Write(p)
}
