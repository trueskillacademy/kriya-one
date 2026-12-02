package main

import (
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
	"time"
)

// Kriya item 77: awake on USB (pb_awake.go).

const usbLine = "FAKE01 device usb:1-1 product:x model:Pixel_Fake device:y transport_id:3"
const wifiLine = "10.0.0.5:40001 device product:x model:Pixel_Fake device:y"

// awakePhone: the fake phone's screen, keyguard and settings, as the monitor sees them.
type awakePhone struct {
	mu      sync.Mutex
	screen  string // Awake | Asleep | Dozing
	locked  bool
	set     map[string]string // system settings
	blocked bool              // the work policy refuses brightness writes
	puts    []string
}

func (p *awakePhone) exec(inner func(string) string) func(string) string {
	return func(cmd string) string {
		p.mu.Lock()
		defer p.mu.Unlock()
		switch {
		case strings.Contains(cmd, "input keyevent 116"): // the guarded fallback: the shell line checks first
			if p.screen == "Awake" && !p.locked {
				return "poked\n"
			}
			return ""
		case strings.Contains(cmd, "mWakefulness"): // powerCmd
			return fmt.Sprintf("  mWakefulness=%s\n  mKeyguardShowing=%v\n", p.screen, p.locked)
		case strings.HasPrefix(cmd, "settings put system "):
			out := ""
			for _, one := range strings.Split(cmd, ";") {
				f := strings.Fields(strings.TrimSuffix(strings.TrimSpace(one), " 2>&1"))
				if len(f) < 5 {
					continue
				}
				p.puts = append(p.puts, f[3]+"="+f[4])
				if p.blocked && strings.HasPrefix(f[3], "screen_brightness") {
					out += "java.lang.SecurityException: Permission denial: user restriction no_config_brightness\n"
					continue
				}
				p.set[f[3]] = f[4]
			}
			return out
		case strings.HasPrefix(cmd, "settings get system "):
			return p.set[strings.TrimPrefix(cmd, "settings get system ")] + "\n"
		}
		return inner(cmd)
	}
}

func (p *awakePhone) state(screen string, locked bool) {
	p.mu.Lock()
	p.screen, p.locked = screen, locked
	p.mu.Unlock()
}

// awakeRig: the fake phone on USB, with fake scrcpy streams (the keep-active server) when withScrcpy.
func awakeRig(t *testing.T, devices string, withScrcpy bool) (*fakeAdb, *fakeStreams, *awakePhone, *bridge) {
	t.Helper()
	f := newFakeAdb(t)
	fs := &fakeStreams{}
	ph := &awakePhone{screen: "Awake", set: map[string]string{"screen_off_timeout": "300000", "screen_brightness": "180", "screen_brightness_mode": "1"}}
	shell := phoneShell(chatXML, map[string]string{"stat -c %s " + scrcpyRemote: fmt.Sprint(len(scrcpyJar)) + "\n"})
	f.exec = ph.exec(shell)
	f.stream = fs.handle
	f.devices = devices
	b := testBridge(t, f)
	b.cfg.NoScrcpy = !withScrcpy
	b.cfg.Phone.Serialno, b.cfg.Phone.IP, b.cfg.Phone.Guid = "FAKE01", "10.0.0.5", "adb-FAKE01-abc"
	b.cfg.AwakeCheckMs = 1
	t.Cleanup(func() { b.awakeStop("test end"); b.stopDrive("test end") })
	return f, fs, ph, b
}

// tick: one adb tick, then wait for the monitor's check to finish.
func tick(t *testing.T, b *bridge) {
	t.Helper()
	time.Sleep(3 * time.Millisecond) // AwakeCheckMs = 1: every tick is due
	b.adbTick()
	for i := 0; i < 400; i++ {
		b.aw.mu.Lock()
		busy := b.aw.busy
		b.aw.mu.Unlock()
		if !busy {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the awake check did not finish")
}

func awLine(b *bridge) string { return b.awakeInfo()["line"].(string) }

func serverRunning(b *bridge) bool {
	b.aw.mu.Lock()
	defer b.aw.mu.Unlock()
	return b.aw.ctl != nil && !b.aw.ctl.isClosed()
}

// forbidden: what awake on USB must never send: taps / swipes, wake or power keys, unlock, the keyguard, "Stay
// awake" or any setting that bypasses the policy.
var forbidden = []string{"input tap", "input swipe", "input touchscreen", "keyevent 224", "keyevent 26", "keyevent 82", "KEYCODE_WAKEUP", "KEYCODE_POWER",
	"dismiss-keyguard", "locksettings", "stay_on_while_plugged_in", "svc power", "screen_off_timeout ", "lock_screen", "wm dismiss", "dpm "}

func checkNothingForbidden(t *testing.T, f *fakeAdb, fs *fakeStreams) {
	t.Helper()
	for _, c := range f.commands() {
		if strings.HasPrefix(c, "settings get system screen_off_timeout") {
			continue // reading the timeout (for the check interval) is fine
		}
		for _, bad := range forbidden {
			if strings.Contains(c, bad) {
				t.Fatalf("awake on USB sent %q (%q)", c, bad)
			}
		}
	}
	fs.mu.Lock()
	defer fs.mu.Unlock()
	if len(fs.msgs) != 0 {
		t.Fatalf("no input at all on the keep-active server's control socket: %d messages", len(fs.msgs))
	}
	for _, s := range fs.scrcpy {
		if !strings.Contains(s, "keep_active=true") || !strings.Contains(s, "power_on=false") || !strings.Contains(s, "video=false") || !strings.Contains(s, "stay_awake=false") {
			t.Fatalf("the keep-active server: keep_active, power_on=false, no video, no stay_awake: %s", s)
		}
	}
}

func TestAwakeOnlyOnUSBSerials(t *testing.T) {
	if !isUSBDevicesLine(usbLine, "FAKE01") || isUSBDevicesLine(wifiLine, "10.0.0.5:40001") || isUSBDevicesLine("emulator-5554 device product:sdk model:x", "emulator-5554") ||
		isUSBDevicesLine("FAKE01 unauthorized usb:1-1", "FAKE01") || isUSBDevicesLine("FAKE01 offline usb:1-1", "FAKE01") {
		t.Fatal("isUSBDevicesLine")
	}
	// over Wi-Fi: nothing
	f, fs, _, b := awakeRig(t, wifiLine, true)
	tick(t, b)
	tick(t, b)
	if !b.agentMode() || serverRunning(b) || awLine(b) != awLineNoUSB {
		t.Fatalf("Wi-Fi: no keep-alive (line %q)", awLine(b))
	}
	fs.mu.Lock()
	n := len(fs.scrcpy)
	fs.mu.Unlock()
	if n != 0 {
		t.Fatal("Wi-Fi: no scrcpy started")
	}
	// on USB: the keep-active server, no input
	f.mu.Lock()
	f.devices = usbLine + "\n" + wifiLine
	f.mu.Unlock()
	tick(t, b)
	if !serverRunning(b) || awLine(b) != awLineOn || b.awakeInfo()["active"] != true {
		t.Fatalf("USB: awake on USB (line %q)", awLine(b))
	}
	if via := b.awakeInfo()["via"]; via != "scrcpy keep-active" {
		t.Fatalf("via: %v", via)
	}
	tick(t, b) // the next check keeps the same server
	fs.mu.Lock()
	n = len(fs.scrcpy)
	fs.mu.Unlock()
	if n != 1 {
		t.Fatalf("one keep-active server: %d", n)
	}
	checkNothingForbidden(t, f, fs)
	// the status the launchpad gets, and power_state (device_status)
	if bi := b.hello()["bridge"].(map[string]any)["awake"].(map[string]any); bi["line"] != awLineOn || bi["setting"] != "on" {
		t.Fatalf("hello: %+v", bi)
	}
	ps, err := b.do("power_state", nil)
	if err != nil {
		t.Fatal(err)
	}
	if aw := ps.(map[string]any)["awake"].(map[string]any); aw["line"] != awLineOn {
		t.Fatalf("power_state: %+v", aw)
	}
}

func TestAwakeStopsOnUnplugAndWiFi(t *testing.T) {
	f, fs, _, b := awakeRig(t, usbLine+"\n"+wifiLine, true)
	tick(t, b)
	if !serverRunning(b) {
		t.Fatal("on USB")
	}
	// the cable comes out with Wi-Fi debugging still up: the bridge moves to Wi-Fi, the keep-alive stops
	f.mu.Lock()
	f.devices = wifiLine
	f.mu.Unlock()
	tick(t, b)
	if b.device() == nil || transportOf(b.device().serial) != "lan" {
		t.Fatal("on Wi-Fi now")
	}
	if serverRunning(b) || awLine(b) != awLineNoUSB {
		t.Fatalf("Wi-Fi: the keep-alive stops (line %q)", awLine(b))
	}
	tick(t, b)
	if serverRunning(b) {
		t.Fatal("not started again on Wi-Fi")
	}
	// back on USB, then unplugged with no Wi-Fi: stopped, the phone is gone
	f.mu.Lock()
	f.devices = usbLine
	f.mu.Unlock()
	tick(t, b)
	if !serverRunning(b) {
		t.Fatal("back on USB")
	}
	f.mu.Lock()
	f.devices = ""
	f.mu.Unlock()
	tick(t, b)
	if b.device() != nil || serverRunning(b) || awLine(b) != awLineNoUSB {
		t.Fatalf("unplugged: stopped (line %q)", awLine(b))
	}
	// USB but unauthorized / offline: not a USB "device"
	f.mu.Lock()
	f.devices = "FAKE01 offline usb:1-1"
	f.mu.Unlock()
	tick(t, b)
	if serverRunning(b) {
		t.Fatal("offline: nothing")
	}
	checkNothingForbidden(t, f, fs)
}

func TestAwakeNeverWakesTapsOrUnlocks(t *testing.T) {
	f, fs, ph, b := awakeRig(t, usbLine, true)
	tick(t, b)
	if !serverRunning(b) {
		t.Fatal("awake and unlocked: kept awake")
	}
	// the user pressed power: paused, and never woken
	ph.state("Asleep", false)
	tick(t, b)
	if serverRunning(b) || !strings.HasPrefix(awLine(b), "paused: screen off") {
		t.Fatalf("screen off: paused (line %q)", awLine(b))
	}
	ph.state("Dozing", false)
	tick(t, b)
	if serverRunning(b) || !strings.HasPrefix(awLine(b), "paused: screen doze") {
		t.Fatalf("doze: paused (line %q)", awLine(b))
	}
	// the user woke it: the lock screen: still paused (never unlocked)
	ph.state("Awake", true)
	tick(t, b)
	if serverRunning(b) || !strings.HasPrefix(awLine(b), "paused: locked") {
		t.Fatalf("locked: paused (line %q)", awLine(b))
	}
	// unlocked by the user (fingerprint): resumes
	ph.state("Awake", false)
	tick(t, b)
	if !serverRunning(b) || awLine(b) != awLineOn {
		t.Fatalf("unlocked by the user: resumes (line %q)", awLine(b))
	}
	checkNothingForbidden(t, f, fs)
}

func TestAwakeFallbackGuardedNonWakeKey(t *testing.T) {
	f, fs, ph, b := awakeRig(t, usbLine, false) // no scrcpy
	tick(t, b)
	if awLine(b) != awLineOn || b.awakeInfo()["via"] != "a guarded non-wake key (no scrcpy)" {
		t.Fatalf("fallback: %+v", b.awakeInfo())
	}
	pokes := func() int {
		n := 0
		for _, c := range f.commands() {
			if strings.Contains(c, "input keyevent") {
				if c != awakePokeCmd {
					t.Fatalf("only the guarded line sends a key: %q", c)
				}
				n++
			}
		}
		return n
	}
	if pokes() != 1 {
		t.Fatal("one guarded key per check")
	}
	// screen off / locked: not even the guarded line runs
	ph.state("Asleep", false)
	tick(t, b)
	ph.state("Awake", true)
	tick(t, b)
	if pokes() != 1 {
		t.Fatal("no key while dark or locked")
	}
	// the guard itself: the keyguard check first, the wake check second, a non-wake key (116), never 224
	if !strings.Contains(awakePokeCmd, "=true' && exit 0;") || !strings.Contains(awakePokeCmd, "mWakefulness=Awake' && input keyevent 116") {
		t.Fatal("the guard")
	}
	checkNothingForbidden(t, f, fs)
}

func TestAwakeSettingPersists(t *testing.T) {
	f, fs, _, b := awakeRig(t, "", true)
	// with no phone attached: the setting is the bridge's, kept in its config
	r, err := b.do("setting", map[string]any{"op": "set", "key": "awake_on_usb", "value": "off"})
	if err != nil || r.(map[string]any)["value"] != "off" {
		t.Fatalf("set off: %v %v", r, err)
	}
	c, err := loadBridgeConfig(b.cfgPath)
	if err != nil || c.AwakeOnUSB == nil || *c.AwakeOnUSB {
		t.Fatalf("saved off: %+v", c)
	}
	if _, err := b.do("setting", map[string]any{"op": "set", "key": "awake_on_usb", "value": "maybe"}); err == nil {
		t.Fatal("on or off")
	}
	// off: on USB nothing happens
	f.mu.Lock()
	f.devices = usbLine
	f.mu.Unlock()
	tick(t, b)
	if serverRunning(b) || awLine(b) != awLineOff {
		t.Fatalf("off: nothing (line %q)", awLine(b))
	}
	// on (the launchpad's switch: server message awake_on_usb): starts at once, saved
	b.setAwakeOnUSB(true)
	tick(t, b)
	if !serverRunning(b) {
		t.Fatal("on: kept awake")
	}
	if c, _ := loadBridgeConfig(b.cfgPath); c.AwakeOnUSB == nil || !*c.AwakeOnUSB {
		t.Fatal("saved on")
	}
	// off while running: stops at once
	if _, err := b.do("setting", map[string]any{"op": "set", "key": "awake_on_usb", "value": "off"}); err != nil {
		t.Fatal(err)
	}
	if serverRunning(b) || awLine(b) != awLineOff {
		t.Fatal("off: stopped")
	}
	r, _ = b.do("setting", map[string]any{"op": "get", "key": "awake_on_usb"})
	if r.(map[string]any)["value"] != "off" {
		t.Fatalf("get: %v", r)
	}
	// a bridge restarted from the saved config keeps it
	b2, err := newBridge(b.cfgPath, io.Discard)
	if err != nil || b2.awakeInfo()["setting"] != "off" {
		t.Fatalf("restart: %v", err)
	}
	checkNothingForbidden(t, f, fs)
}

func TestAwakeDimRestoresBrightness(t *testing.T) {
	f, fs, ph, b := awakeRig(t, usbLine, true)
	if _, err := b.do("setting", map[string]any{"op": "set", "key": "awake_dim_after_min", "value": "5"}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.do("setting", map[string]any{"op": "set", "key": "awake_dim_after_min", "value": "-3"}); err == nil {
		t.Fatal("minutes")
	}
	tick(t, b)
	if ph.set["screen_brightness"] != "180" || b.awakeInfo()["dim"] != "after 5 idle min" {
		t.Fatalf("not idle yet: %+v", b.awakeInfo())
	}
	// 6 idle minutes: the minimum, manual mode; the previous brightness kept in the config
	b.aw.mu.Lock()
	b.aw.lastCmd = time.Now().Add(-6 * time.Minute)
	b.aw.mu.Unlock()
	tick(t, b)
	ph.mu.Lock()
	got, mode := ph.set["screen_brightness"], ph.set["screen_brightness_mode"]
	ph.mu.Unlock()
	if got != "1" || mode != "0" || !strings.HasPrefix(b.awakeInfo()["dim"].(string), "dimmed") {
		t.Fatalf("dimmed: %s mode %s %+v", got, mode, b.awakeInfo())
	}
	if c, _ := loadBridgeConfig(b.cfgPath); c.AwakeDimSaved == nil || c.AwakeDimSaved.Brightness != "180" || c.AwakeDimSaved.Mode != "1" {
		t.Fatalf("saved: %+v", c.AwakeDimSaved)
	}
	tick(t, b) // still idle: not dimmed twice (the saved value stays 180)
	if b.cfg.AwakeDimSaved == nil || b.cfg.AwakeDimSaved.Brightness != "180" {
		t.Fatal("dimmed once")
	}
	// the next agent command restores both
	if _, err := b.do("foreground", nil); err != nil {
		t.Fatal(err)
	}
	ph.mu.Lock()
	got, mode = ph.set["screen_brightness"], ph.set["screen_brightness_mode"]
	ph.mu.Unlock()
	if got != "180" || mode != "1" || b.cfg.AwakeDimSaved != nil {
		t.Fatalf("restored: %s mode %s", got, mode)
	}
	// unplugged while dimmed: restored on the next connection (here: over Wi-Fi)
	b.aw.mu.Lock()
	b.aw.lastCmd = time.Now().Add(-6 * time.Minute)
	b.aw.mu.Unlock()
	tick(t, b)
	if ph.set["screen_brightness"] != "1" {
		t.Fatal("dimmed again")
	}
	f.mu.Lock()
	f.devices = ""
	f.mu.Unlock()
	tick(t, b)
	f.mu.Lock()
	f.devices = wifiLine
	f.mu.Unlock()
	tick(t, b)
	tick(t, b)
	ph.mu.Lock()
	got = ph.set["screen_brightness"]
	ph.mu.Unlock()
	if got != "180" || b.cfg.AwakeDimSaved != nil {
		t.Fatalf("restored on the next connection: %s", got)
	}
	// the screen going off restores it too
	f.mu.Lock()
	f.devices = usbLine
	f.mu.Unlock()
	tick(t, b)
	b.aw.mu.Lock()
	b.aw.lastCmd = time.Now().Add(-6 * time.Minute)
	b.aw.mu.Unlock()
	tick(t, b)
	ph.state("Asleep", false)
	tick(t, b)
	if ph.set["screen_brightness"] != "180" {
		t.Fatal("restored when the screen goes off")
	}
	checkNothingForbidden(t, f, fs)
}

func TestAwakeDimBlockedIsReported(t *testing.T) {
	f, fs, ph, b := awakeRig(t, usbLine, true)
	ph.blocked = true
	b.do("setting", map[string]any{"op": "set", "key": "awake_dim_after_min", "value": "1"})
	tick(t, b) // attached on USB: the idle clock starts
	b.aw.mu.Lock()
	b.aw.lastCmd = time.Now().Add(-2 * time.Minute)
	b.aw.mu.Unlock()
	tick(t, b)
	dim := b.awakeInfo()["dim"].(string)
	if !strings.HasPrefix(dim, "blocked by the phone") || !strings.Contains(dim, "SecurityException") {
		t.Fatalf("reported: %q", dim)
	}
	if ph.set["screen_brightness"] != "180" || ph.set["screen_brightness_mode"] != "1" || b.cfg.AwakeDimSaved != nil {
		t.Fatalf("nothing changed: %+v", ph.set)
	}
	// not tried again on every check
	ph.mu.Lock()
	n := len(ph.puts)
	ph.mu.Unlock()
	tick(t, b)
	tick(t, b)
	ph.mu.Lock()
	n2 := len(ph.puts)
	ph.mu.Unlock()
	if n2 != n {
		t.Fatalf("tried again: %d → %d", n, n2)
	}
	// the keep-alive itself still runs
	if !serverRunning(b) || awLine(b) != awLineOn {
		t.Fatal("still awake on USB")
	}
	// the same in power_state (device_status)
	ps, _ := b.do("power_state", nil)
	if aw := ps.(map[string]any)["awake"].(map[string]any); !strings.HasPrefix(aw["dim"].(string), "blocked") {
		t.Fatalf("power_state: %+v", aw)
	}
	checkNothingForbidden(t, f, fs)
}

func TestAwakeCheckInterval(t *testing.T) {
	_, _, _, b := awakeRig(t, usbLine, true)
	b.cfg.AwakeCheckMs = 0
	for ms, want := range map[int]time.Duration{300000: 60 * time.Second, 60000: 20 * time.Second, 15000: 10 * time.Second, 0: 30 * time.Second} {
		b.aw.timeoutMs = ms
		if got := b.awakeEvery(); got != want {
			t.Errorf("timeout %d: every %v, want %v", ms, got, want)
		}
	}
}
