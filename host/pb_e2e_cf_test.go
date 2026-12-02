package main

// The b15 drive session on a real Android (the Cuttlefish emulator as the phone), with the real u2.jar and scrcpy:
//   PB_E2E_ADB=<an adb binary, explicit path> PB_E2E_TARGET=127.0.0.1:6520 [PB_E2E_REPORT=<file.json>] \
//     go test -run TestE2EDriveOnCuttlefish -v -timeout 15m .
// Skipped without PB_E2E_ADB. The bridge's own adb server (a free port, a temp HOME) connects to the target; nothing
// links to a launchpad (the ops run through bridge.do, as a request from the relay would). It snapshots the phone's
// state first (screen timeout, stay-on, /data/local/tmp, the packages) and restores / compares it at the end.
// Measures before (uiautomator dump, `input`, screencap PNG) and after (u2, scrcpy, u2 JPEG), and checks: a read via
// u2 under 500 ms on an animated screen, u2 bound to loopback only, a [n]-style tap (expect), scroll_to without any
// tap, typing into an unfocused search field, close_app removing the app from Recents, the keep-alive holding the
// screen on past the timeout (and the phone sleeping without it), timings.

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"
)

func freePort(t *testing.T) int {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := l.Addr().(*net.TCPAddr).Port
	l.Close()
	return p
}

func median(v []int64) int64 {
	if len(v) == 0 {
		return -1
	}
	s := append([]int64{}, v...)
	sort.Slice(s, func(i, j int) bool { return s[i] < s[j] })
	return s[len(s)/2]
}

func TestE2EDriveOnCuttlefish(t *testing.T) {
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
	if err := saveBridgeConfig(cfgPath, cfg); err != nil {
		t.Fatal(err)
	}
	b, err := newBridge(cfgPath, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	b.log = log.New(os.Stderr, "bridge: ", log.Ltime)
	defer b.adbSrv.Stop()
	defer b.stopDrive("test end")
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

	// ---- snapshot
	snap := map[string]string{
		"screen_off_timeout": sh("settings get system screen_off_timeout"),
		"stay_on":            sh("settings get global stay_on_while_plugged_in"),
		"tmp":                sh("ls /data/local/tmp | sort"),
		"packages":           sh("pm list packages | sort | md5sum"),
	}
	report["snapshot_before"] = snap
	defer func() {
		sh("settings put system screen_off_timeout " + snap["screen_off_timeout"])
		sh("rm -f " + u2Remote + "; rm -rf /data/local/tmp/u2") // what the session pushed (kept by the bridge between sessions)
		after := map[string]string{
			"screen_off_timeout": sh("settings get system screen_off_timeout"),
			"stay_on":            sh("settings get global stay_on_while_plugged_in"),
			"tmp":                sh("ls /data/local/tmp | sort"),
			"packages":           sh("pm list packages | sort | md5sum"),
		}
		report["snapshot_after"] = after
		for k, v := range snap {
			if after[k] != v && k != "tmp" {
				t.Errorf("state changed: %s %q → %q", k, v, after[k])
			}
		}
		if strings.Contains(after["tmp"], "kriya-u2") {
			t.Errorf("u2.jar left in /data/local/tmp")
		}
	}()
	sh("input keyevent 224; wm dismiss-keyguard; settings put system screen_off_timeout 600000")

	// an animated screen: the Clock with a running timer (it redraws all the time: uiautomator dump waits for idle)
	sh("am start -a android.intent.action.SET_TIMER --ei android.intent.extra.alarm.LENGTH 3600 --ez android.intent.extra.alarm.SKIP_UI false")
	defer sh("am start -a android.intent.action.DISMISS_TIMER; am force-stop com.android.deskclock")
	time.Sleep(2 * time.Second)

	// ---- before: the old path (no u2, no scrcpy)
	b.cfg.NoU2, b.cfg.NoScrcpy = true, true
	var oldRead, oldTap, oldShot []int64
	for i := 0; i < 3; i++ {
		t0 := time.Now()
		_, err := b.do("ui_dump", map[string]any{})
		oldRead = append(oldRead, time.Since(t0).Milliseconds())
		if err != nil {
			report["old_read_error"] = err.Error()
		}
	}
	for i := 0; i < 3; i++ {
		t0 := time.Now()
		_, _ = d.sh("input tap 5 5", 15*time.Second) // a corner (no target): just the input's cost
		oldTap = append(oldTap, time.Since(t0).Milliseconds())
		t0 = time.Now()
		_, _ = d.screenshot(0)
		oldShot = append(oldShot, time.Since(t0).Milliseconds())
	}
	b.stopDrive("switching to the new path")
	b.cfg.NoU2, b.cfg.NoScrcpy = false, false

	// ---- after: u2 + scrcpy
	start := time.Now()
	r, err := b.do("ui_dump", map[string]any{"fast": true})
	if err != nil {
		t.Fatal(err)
	}
	report["session_start_ms"] = time.Since(start).Milliseconds()
	if r.(map[string]any)["src"] != "u2" {
		t.Fatalf("u2 did not start (src %v)", r.(map[string]any)["src"])
	}
	b.mu.Lock()
	u := b.drv.u2
	b.mu.Unlock()
	listen := sh("cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; ss -ltn 2>/dev/null")
	if l, ok := u2BindCheck(listen, u.port); !l || !ok {
		t.Fatalf("u2 must listen on loopback only (port %d):\n%s", u.port, listen)
	}
	report["u2_bind"] = fmt.Sprintf("127.0.0.1:%d only", u.port)
	var newRead, newTap, newShot []int64
	for i := 0; i < 5; i++ {
		t0 := time.Now()
		if _, err := b.do("ui_dump", map[string]any{"fast": true}); err != nil {
			t.Fatal(err)
		}
		newRead = append(newRead, time.Since(t0).Milliseconds())
	}
	b.mu.Lock()
	v := b.drv
	b.mu.Unlock()
	for i := 0; i < 3; i++ {
		t0 := time.Now()
		if err := v.tap(nil, 5, 5, 0); err != nil {
			t.Fatal(err)
		}
		newTap = append(newTap, time.Since(t0).Milliseconds())
		t0 = time.Now()
		if _, err := b.do("screenshot", map[string]any{"format": "jpeg", "scale": 0.5}); err != nil {
			t.Fatal(err)
		}
		newShot = append(newShot, time.Since(t0).Milliseconds())
	}
	report["latency_ms"] = map[string]any{
		"read_before_uiautomator_dump": oldRead, "read_after_u2": newRead,
		"tap_before_input": oldTap, "tap_after_scrcpy": newTap,
		"screenshot_before_png_full": oldShot, "screenshot_after_jpeg_half": newShot,
		"median": map[string]int64{"read_before": median(oldRead), "read_after": median(newRead), "tap_before": median(oldTap), "tap_after": median(newTap), "shot_before": median(oldShot), "shot_after": median(newShot)},
	}
	if median(newRead) >= 500 {
		t.Errorf("u2 read on an animated screen: median %d ms (want < 500)", median(newRead))
	}

	// ---- Settings: scroll_to (never taps), a [n]-style tap, typing into the unfocused search field
	sh("am force-stop com.android.settings; am start -a android.settings.SETTINGS")
	time.Sleep(2 * time.Second)
	before := sh("dumpsys activity activities | grep -m1 topResumedActivity")
	res, _ := b.do("act", map[string]any{"steps": []any{map[string]any{"op": "scroll_to", "text": "System", "max": 10.0}}})
	am := res.(map[string]any)
	report["scroll_to"] = am["steps"]
	if am["failed"] != nil {
		t.Errorf("scroll_to System: %+v", am["failed"])
	}
	after := sh("dumpsys activity activities | grep -m1 topResumedActivity")
	act := func(s string) string { return regexp.MustCompile(`u0 (\S+) t(\d+)`).FindString(s) }
	report["scroll_to_activity"] = []string{act(before), act(after)}
	if act(before) == "" || act(before) != act(after) {
		t.Errorf("scroll_to changed the activity (a tap?): %s → %s", before, after)
	}
	// the found row, tapped the way device_tap "[n]" does it: with the element to expect
	if st, _ := am["steps"].([]map[string]any); len(st) == 1 && st[0]["found"] != nil {
		f := st[0]["found"].(map[string]any)
		bb := f["b"].([4]int)
		t0 := time.Now()
		res, _ = b.do("act", map[string]any{"steps": []any{map[string]any{"op": "tap", "x": float64(f["x"].(int)), "y": float64(f["y"].(int)), "expect": map[string]any{"label": f["label"], "b": []any{float64(bb[0]), float64(bb[1]), float64(bb[2]), float64(bb[3])}}}}})
		report["tap_n_ms"] = time.Since(t0).Milliseconds()
		if res.(map[string]any)["failed"] != nil {
			t.Errorf("[n] tap: %+v", res.(map[string]any)["failed"])
		}
		time.Sleep(time.Second)
		report["after_tap_n"] = sh("dumpsys activity activities | grep -m1 topResumedActivity")
		sh("input keyevent 4")
	}
	sh("am force-stop com.android.settings; am start -a android.settings.SETTINGS")
	time.Sleep(2 * time.Second)
	t0 := time.Now()
	res, _ = b.do("act", map[string]any{"steps": []any{map[string]any{"op": "text", "text": "battery", "hide_keyboard": true}}})
	report["type_unfocused_ms"] = time.Since(t0).Milliseconds()
	am = res.(map[string]any)
	report["type_unfocused"] = am["steps"]
	if am["failed"] != nil {
		t.Errorf("type into the unfocused search field: %+v", am["failed"])
	} else {
		typed := false
		for _, n := range am["nodes"].([]pbNode) {
			if n.Edit && strings.Contains(strings.ToLower(n.Text), "battery") {
				typed = true
			}
		}
		if !typed {
			t.Errorf("the search field does not show the text")
		}
	}

	// ---- close_app: the Recents card goes too
	sh("input keyevent 3")
	time.Sleep(time.Second)
	cr, err := b.do("close_app", map[string]any{"pkg": "com.android.settings"})
	report["close_app"] = cr
	if err != nil {
		t.Errorf("close_app: %v", err)
	}
	if ids := recentsOf(sh("dumpsys activity recents"), "com.android.settings"); len(ids) != 0 {
		t.Errorf("Settings is still in Recents (%v): am stack remove may not be allowed", ids)
	}

	// ---- keep-alive: a 15 s timeout, 25 s with the session on: still awake; then without: it sleeps
	// the emulator stays on while "plugged in" (stay_on_while_plugged_in): off for this check, restored after
	sh("settings put global stay_on_while_plugged_in 0; settings put system screen_off_timeout 15000; input keyevent 224")
	defer sh("settings put global stay_on_while_plugged_in " + snap["stay_on"])
	_, _ = b.do("act", map[string]any{"steps": []any{map[string]any{"op": "wait", "ms": 10.0}}})
	time.Sleep(25 * time.Second)
	_, _ = b.do("act", map[string]any{"steps": []any{map[string]any{"op": "wait", "ms": 10.0}}}) // still driving
	p := d.power(true)
	report["keep_alive_after_25s"] = p
	if p.Screen != "on" {
		t.Errorf("keep-alive: the screen went %s within the session", p.Screen)
	}
	time.Sleep(10 * time.Second)
	p = d.power(true)
	report["keep_alive_after_35s"] = p
	if p.Screen != "on" {
		t.Errorf("keep-alive: the screen went %s within the session (35 s)", p.Screen)
	}
	b.stopDrive("keep-alive check: off")
	sh("input keyevent 224")
	time.Sleep(22 * time.Second)
	p = d.power(true)
	report["without_keep_alive_after_22s"] = p
	if p.Screen == "on" {
		t.Errorf("without the keep-alive the phone must sleep as usual (still on after 22 s with a 15 s timeout)")
	}
	sh("settings put system screen_off_timeout " + snap["screen_off_timeout"])
	sh("input keyevent 224; wm dismiss-keyguard")

	// ---- timings, power state, u2 gone after the session
	tm, _ := b.do("timings", nil)
	report["timings"] = tm
	ps, _ := b.do("power_state", nil)
	report["power_state"] = ps
	b.stopDrive("end")
	time.Sleep(500 * time.Millisecond)
	if n := sh("ps -A -o ARGS | grep -c '[c]om.wetest.uia2.Main'"); n != "0" {
		t.Errorf("u2 still running after the session: %s", n)
	}
	t.Logf("latency: %+v", report["latency_ms"])
}
