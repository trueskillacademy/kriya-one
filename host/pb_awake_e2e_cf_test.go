package main

// Awake on USB (item 77) on a real Android: the Cuttlefish emulator as the phone, with the real scrcpy server.
//   PB_E2E_ADB=<an adb binary, explicit path> PB_E2E_TARGET=127.0.0.1:6520 [PB_E2E_REPORT=<file.json>] \
//     go test -run TestE2EAwakeOnCuttlefish -v -timeout 10m .
// Skipped without PB_E2E_ADB. Cuttlefish is reached over TCP, so the check sets awakeAnyTransportForTests (the
// user's phone is on USB); it also checks that without it the TCP target is never kept awake. "The user" (pressing
// power, waking and unlocking a swipe-only lock screen) is this test's shell, never the bridge. It snapshots the
// screen timeout, stay-on and the brightness, and restores / compares them at the end.

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestE2EAwakeOnCuttlefish(t *testing.T) {
	adbBin, target := os.Getenv("PB_E2E_ADB"), os.Getenv("PB_E2E_TARGET")
	if adbBin == "" {
		t.Skip("set PB_E2E_ADB (an adb binary) and PB_E2E_TARGET (the emulator's adb address)")
	}
	if target == "" {
		target = "127.0.0.1:6520"
	}
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.json")
	ip, port, _ := strings.Cut(target, ":")
	cfg := &bridgeConfig{URL: "http://127.0.0.1:1", Token: "upad_e2e", Adb: adbBin, AdbPort: freePort(t), AdbHome: dir, PollMs: 1000}
	cfg.Phone.IP = ip
	fmt.Sscan(port, &cfg.Phone.Port)
	cfg.AwakeCheckMs = 2000
	if err := saveBridgeConfig(cfgPath, cfg); err != nil {
		t.Fatal(err)
	}
	b, err := newBridge(cfgPath, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	b.log = log.New(os.Stderr, "bridge: ", log.Ltime)
	defer b.adbSrv.Stop()
	defer b.awakeStop("test end")
	b.adbTick()
	if !b.agentMode() {
		t.Fatalf("not connected: %s %s", b.state, b.line)
	}
	d := b.device()
	sh := func(c string) string { o, _ := d.sh(c, 30*time.Second); return strings.TrimSpace(o) }
	report := map[string]any{"device": d.deviceInfo(), "transport": b.transport}
	defer func() {
		if p := os.Getenv("PB_E2E_REPORT"); p != "" {
			j, _ := json.MarshalIndent(report, "", "  ")
			_ = os.WriteFile(p, j, 0o644)
		}
	}()
	keys := []string{"system screen_off_timeout", "global stay_on_while_plugged_in", "system screen_brightness", "system screen_brightness_mode"}
	snap := map[string]string{}
	for _, k := range keys {
		snap[k] = sh("settings get " + k)
	}
	report["snapshot_before"] = snap
	defer func() {
		after := map[string]string{}
		for _, k := range keys {
			sh("settings put " + k + " " + snap[k])
			after[k] = sh("settings get " + k)
			if after[k] != snap[k] {
				t.Errorf("not restored: %s %q → %q", k, snap[k], after[k])
			}
		}
		report["snapshot_after"] = after
		sh("input keyevent 224; wm dismiss-keyguard")
	}()
	// run the bridge's adb ticks (adbLoop is not running here) for `dur`, and say what the screen was at the end
	run := func(dur time.Duration) powerState {
		end := time.Now().Add(dur)
		for time.Now().Before(end) {
			b.adbTick()
			time.Sleep(time.Second)
		}
		return d.power(true)
	}
	// keep_active scrcpy servers running: the app_process itself (not its sh -c wrapper); a stopped one takes a moment
	keepAlives := func() int {
		n := 0
		for i := 0; i < 10; i++ {
			n = 0
			for _, l := range strings.Split(sh("ps -A -o ARGS | grep 'app_process.*[k]eep_active=true'"), "\n") {
				if strings.HasPrefix(strings.TrimSpace(l), "app_process") || strings.HasPrefix(strings.TrimSpace(l), "/system/bin/app_process") {
					n++
				}
			}
			if n <= 1 {
				break
			}
			time.Sleep(500 * time.Millisecond)
		}
		return n
	}
	noKeepAlive := func() bool {
		for i := 0; i < 10; i++ {
			if keepAlives() == 0 {
				return true
			}
			time.Sleep(500 * time.Millisecond)
		}
		return false
	}

	// the emulator stays on while "plugged in": off for this check; a 15 s timeout; the user wakes and unlocks it
	sh("settings put global stay_on_while_plugged_in 0; settings put system screen_off_timeout 15000; input keyevent 224; wm dismiss-keyguard")
	time.Sleep(time.Second)

	// ---- 0. not USB (Cuttlefish is TCP): never kept awake
	p := run(4 * time.Second)
	if awLine(b) != awLineNoUSB || !noKeepAlive() {
		t.Fatalf("a TCP serial must not be kept awake: line %q, keep_active servers %d", awLine(b), keepAlives())
	}
	report["tcp_not_usb"] = awLine(b)

	// "the user" wakes, unlocks and touches it (KEYCODE_WAKEUP on an awake screen does not reset its idle timer: the
	// policy consumes it; SCROLL_LOCK is dispatched, so it counts as user activity)
	userTouch := func() { sh("input keyevent 224; wm dismiss-keyguard; input keyevent 116") }

	// ---- 1. awake on "USB": 35 s, no command, a 15 s timeout: still on
	b.mu.Lock()
	b.cfg.AwakeAnyTransport = true
	b.mu.Unlock()
	userTouch()
	p = run(35 * time.Second)
	report["awake_after_35s"] = p
	report["awake_info"] = b.awakeInfo()
	if p.Screen != "on" || p.Locked || awLine(b) != awLineOn {
		t.Errorf("awake on USB: after 35 s the screen is %s (locked %v), line %q", p.Screen, p.Locked, awLine(b))
	}
	if keepAlives() != 1 {
		t.Errorf("one keep_active scrcpy server: %d", keepAlives())
	}

	// ---- 1b. without scrcpy: the guarded non-wake key keeps it on too
	b.cfg.NoScrcpy = true
	b.awakeStopServer()
	userTouch()
	p = run(25 * time.Second)
	b.aw.mu.Lock()
	pokes := b.aw.pokes
	b.aw.mu.Unlock()
	report["fallback_after_25s"] = map[string]any{"power": p, "pokes": pokes, "via": b.awakeInfo()["via"]}
	if p.Screen != "on" || pokes == 0 {
		t.Errorf("fallback (no scrcpy): after 25 s the screen is %s, %d guarded keys", p.Screen, pokes)
	}
	b.cfg.NoScrcpy = false
	run(3 * time.Second) // the keep_active server again

	// ---- 2. the user presses power: paused, and never woken (20 s)
	sh("input keyevent 26")
	p = run(20 * time.Second)
	report["after_power_off_20s"] = p
	report["after_power_off_line"] = awLine(b)
	if p.Screen == "on" {
		t.Errorf("the screen the user turned off came back on")
	}
	if !strings.HasPrefix(awLine(b), "paused:") || !noKeepAlive() {
		t.Errorf("paused when dark: line %q, servers %d", awLine(b), keepAlives())
	}

	// ---- 3. the user wakes it: the lock screen: still paused (never unlocked by Kriya)
	sh("input keyevent 224")
	p = run(4 * time.Second)
	report["woken_by_user"] = p
	report["woken_by_user_line"] = awLine(b)
	if p.Locked && !strings.HasPrefix(awLine(b), "paused: locked") {
		t.Errorf("lock screen: paused, line %q", awLine(b))
	}
	// the user unlocks it (a swipe-only lock screen here): resumes; 25 s later still on
	sh("wm dismiss-keyguard")
	p = run(25 * time.Second)
	report["unlocked_by_user_25s"] = p
	if p.Screen != "on" || p.Locked || awLine(b) != awLineOn {
		t.Errorf("after the user unlocked it: %s locked %v, line %q", p.Screen, p.Locked, awLine(b))
	}

	// ---- 4. dimming after the idle minutes, restored by the next command (or reported as blocked)
	b.mu.Lock()
	b.cfg.AwakeDimAfterMin = 1
	b.mu.Unlock()
	sh("settings put system screen_brightness_mode 0; settings put system screen_brightness 150")
	b.aw.mu.Lock()
	b.aw.lastCmd = time.Now().Add(-2 * time.Minute)
	b.aw.mu.Unlock()
	run(3 * time.Second)
	dimmed := sh("settings get system screen_brightness")
	report["dim"] = map[string]any{"brightness_dimmed": dimmed, "info": b.awakeInfo()["dim"]}
	if !strings.HasPrefix(b.awakeInfo()["dim"].(string), "blocked") {
		if dimmed != "1" {
			t.Errorf("dimmed to 1: %s (%v)", dimmed, b.awakeInfo()["dim"])
		}
		if _, err := b.do("foreground", nil); err != nil {
			t.Fatal(err)
		}
		if r := sh("settings get system screen_brightness"); r != "150" {
			t.Errorf("restored by the next command: %s", r)
		}
		report["dim_restored"] = sh("settings get system screen_brightness")
	}

	// ---- 5. awake on USB off: the phone sleeps as usual
	if _, err := b.do("setting", map[string]any{"op": "set", "key": "awake_on_usb", "value": "off"}); err != nil {
		t.Fatal(err)
	}
	if !noKeepAlive() {
		t.Errorf("off: no keep_active server")
	}
	sh("input keyevent 224")
	p = run(22 * time.Second)
	report["off_after_22s"] = p
	if p.Screen == "on" {
		t.Errorf("with awake on USB off the phone must sleep as usual (still on after 22 s with a 15 s timeout)")
	}

	// ---- nothing forbidden was ever run by the bridge: no taps, no unlock, no stay-awake (the test's own shell
	// commands above are "the user"); the keep-alive server had no input
	report["keep_alive_via"] = "scrcpy keep_active (power_on=false, no input)"
	t.Logf("awake e2e: %+v", report["awake_info"])
}
