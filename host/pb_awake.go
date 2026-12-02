package main

// Awake on USB (Kriya item 77). While the user's phone is attached to the bridge over USB (an adb serial with a
// "usb:" field in `adb devices -l`, never ip:port), its screen is on and it is unlocked, kriya-host keeps it awake
// with the b15 keep-alive: its own control-only scrcpy server with keep_active (PowerManager.userActivity every
// 4 s), started with power_on=false and sent no input at all. A monitor checks the phone every 10–60 s (a third of
// the phone's screen timeout, 60 s under a 5-minute cap) and only ever:
//   - keeps the screen awake if it is awake now: a screen that is off or dozing (the user pressed power), or a lock
//     screen, pauses the keep-alive (the server is stopped), so the phone's own policy turns it off and locks it;
//     it resumes once the user has woken AND unlocked the phone themselves;
//   - never wakes the screen, never unlocks, never touches the keyguard or the device policy (no "Stay awake",
//     no stay_on_while_plugged_in, no wm dismiss-keyguard, no taps).
// It stops when the phone is unplugged or the link becomes Wi-Fi / Tailscale (adb device state, every adb tick).
// Without scrcpy, the fallback is one non-wake key (SCROLL_LOCK: no app acts on it, and Android drops a non-wake
// key on a dark screen), sent only from a shell line that first sees the screen awake and unlocked.
//
// Optional dimming (awakeDimAfterMin, default off): after N minutes with no agent command the brightness goes to
// the minimum (manual mode, 1/255); the next agent command, the screen going off or locked, and the next connection
// after an unplug restore the brightness and mode it had. A policy that blocks the writes is detected (the value
// read back) and reported, and nothing more is tried.
//
// Settings (the bridge config, ~/.kriya-host/phone-bridge/config.json; the bridge is one phone, so they are that
// phone's): awakeOnUsb (default on), awakeDimAfterMin (0 = off). From the agent: device_awake({on}) and
// device_setting awake_dim_after_min, both through the op `setting` (keys awake_on_usb, awake_dim_after_min);
// from the launchpad: the "awake on USB" switch next to agent mode (server message awake_on_usb {on}).

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// awakeConfig: the bridgeConfig fields of this file (embedded there, so the JSON keys are flat).
type awakeConfig struct {
	AwakeOnUSB       *bool        `json:"awakeOnUsb,omitempty"`       // default on
	AwakeDimAfterMin int          `json:"awakeDimAfterMin,omitempty"` // 0: never dim
	AwakeDimSaved    *awakeBright `json:"awakeDimSaved,omitempty"`    // the brightness to restore (dimmed now)
	// Tests: check every AwakeCheckMs; AwakeAnyTransport keeps a non-USB serial awake too (the emulator check only).
	AwakeCheckMs      int  `json:"awakeCheckMs,omitempty"`
	AwakeAnyTransport bool `json:"awakeAnyTransportForTests,omitempty"`
}

type awakeBright struct {
	Brightness string `json:"brightness"`
	Mode       string `json:"mode"`
}

// awakeUSB: the monitor's state (bridge.aw).
type awakeUSB struct {
	mu        sync.Mutex
	serial    string    // the USB transport being watched ("" = not on USB / off)
	usbOK     string    // the serial last confirmed as USB by `adb devices -l`
	ctl       *mirror   // the keep_active scrcpy server (nil while paused)
	ctlErr    error     // its last start error (retried after 60 s)
	ctlAt     time.Time //
	line      string    // awake on USB | paused: … | off (setting) | not on USB
	checkAt   time.Time // the last check
	timeoutMs int       // the phone's screen_off_timeout (read on attach)
	busy      bool
	lastCmd   time.Time // the last agent command (dimming)
	dimmed    bool
	dimErr    string // the policy blocked the brightness writes
	pokes     int    // fallback keys sent (no scrcpy)
}

const (
	awLineOn    = "awake on USB"
	awLineOff   = "off (setting)"
	awLineNoUSB = "not on USB"
)

func init() { bridgeCaps = append(bridgeCaps, "awake_usb") }

func (b *bridge) awakeOnUSBLocked() bool { return b.cfg.AwakeOnUSB == nil || *b.cfg.AwakeOnUSB }

func (b *bridge) awakeSettings() (on bool, dimMin int, any bool, checkMs int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.awakeOnUSBLocked(), b.cfg.AwakeDimAfterMin, b.cfg.AwakeAnyTransport, b.cfg.AwakeCheckMs
}

// awakeEvery: how often the monitor looks at the phone: a third of its screen timeout, 10–60 s.
func (b *bridge) awakeEvery() time.Duration {
	_, _, _, ms := b.awakeSettings()
	if ms > 0 {
		return time.Duration(ms) * time.Millisecond
	}
	b.aw.mu.Lock()
	t := b.aw.timeoutMs
	b.aw.mu.Unlock()
	if t <= 0 {
		return 30 * time.Second
	}
	return min(60*time.Second, max(10*time.Second, time.Duration(t/3)*time.Millisecond))
}

// isUSBSerial: an adb serial over USB: no ip:port / mDNS name (transportOf), and `adb devices -l` lists it in
// state "device" with a usb: field (an emulator-5554 has none).
func isUSBDevicesLine(out, serial string) bool {
	for _, l := range strings.Split(out, "\n") {
		f := strings.Fields(l)
		if len(f) < 2 || f[0] != serial || f[1] != "device" {
			continue
		}
		for _, kv := range f[2:] {
			if strings.HasPrefix(kv, "usb:") {
				return true
			}
		}
	}
	return false
}

func (b *bridge) isUSB(serial string) bool {
	if serial == "" || transportOf(serial) != "usb" {
		return false
	}
	b.aw.mu.Lock()
	ok := b.aw.usbOK == serial
	b.aw.mu.Unlock()
	if ok {
		return true
	}
	out, err := b.adb.Host("host:devices-l", 5*time.Second)
	if err != nil || !isUSBDevicesLine(out, serial) {
		return false
	}
	b.aw.mu.Lock()
	b.aw.usbOK = serial
	b.aw.mu.Unlock()
	return true
}

// awakeTick: from adbTick, with the phone up on `serial` (every poll, ~5 s). Not USB (Wi-Fi, Tailscale), or the
// setting off: stop. On USB: a check when one is due (in the background: adbTick holds connMu).
func (b *bridge) awakeTick(serial string) {
	on, _, anyT, _ := b.awakeSettings()
	b.mu.Lock()
	saved := b.cfg.AwakeDimSaved != nil
	b.mu.Unlock()
	usb := on && (b.isUSB(serial) || (anyT && serial != ""))
	if !usb {
		why := map[bool]string{true: "the link is not USB (" + transportOf(serial) + ")", false: "awake on USB is off"}[on]
		b.awakeStop(why)
		if saved {
			b.awakeGo(serial) // restore a brightness left dimmed (unplugged while dimmed)
		}
		return
	}
	every := b.awakeEvery() // (locks b.mu, then aw.mu: never while holding aw.mu)
	b.aw.mu.Lock()
	moved := b.aw.serial != serial
	due := moved || time.Since(b.aw.checkAt) >= every
	b.aw.mu.Unlock()
	if moved {
		b.awakeStop("the phone moved to " + serial)
		b.aw.mu.Lock()
		b.aw.serial, b.aw.lastCmd, b.aw.timeoutMs = serial, time.Now(), 0
		b.aw.mu.Unlock()
		b.log.Printf("awake on USB: watching %s", serial)
	}
	if due {
		b.awakeGo(serial)
	}
}

func (b *bridge) awakeGo(serial string) {
	b.aw.mu.Lock()
	if b.aw.busy {
		b.aw.mu.Unlock()
		return
	}
	b.aw.busy = true
	b.aw.mu.Unlock()
	go func() {
		defer func() { b.aw.mu.Lock(); b.aw.busy = false; b.aw.mu.Unlock() }()
		b.awakeCheck(serial)
	}()
}

// devOn: the attached phone when it is on `serial`.
func (b *bridge) devOn(serial string) *phoneDev {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.dev == nil || b.dev.serial != serial {
		return nil
	}
	return b.dev
}

// awakeCheck: one look at the phone: keep it awake (it is awake and unlocked), pause (it is not), dim when idle.
func (b *bridge) awakeCheck(serial string) {
	d := b.devOn(serial)
	if d == nil {
		return
	}
	b.aw.mu.Lock()
	b.aw.checkAt = time.Now()
	watching := b.aw.serial == serial
	needTimeout := b.aw.timeoutMs == 0
	b.aw.mu.Unlock()
	if !watching {
		b.awakeRestore(d, "back on "+transportOf(serial)) // not on USB: only a brightness left to restore
		return
	}
	if needTimeout {
		if out, err := d.sh("settings get system screen_off_timeout", 5*time.Second); err == nil {
			if n, err := strconv.Atoi(strings.TrimSpace(out)); err == nil && n > 0 {
				b.aw.mu.Lock()
				b.aw.timeoutMs = n
				b.aw.mu.Unlock()
			}
		}
	}
	p := d.power(true)
	switch {
	case p.Locked:
		b.awakePause(d, "paused: locked (the phone sleeps as usual; it resumes after the user unlocks it)")
		return
	case p.Screen != "on":
		b.awakePause(d, "paused: screen "+p.Screen+" (never woken by Kriya; it resumes when the user turns it on and unlocks it)")
		return
	}
	if m := b.awakeServer(serial); m == nil {
		b.awakePoke(d)
	}
	b.awakeSetLine(awLineOn)
	b.awakeMaybeDim(d)
}

// awakeServer: the keep_active scrcpy server, (re)started when it is not running; nil without scrcpy.
func (b *bridge) awakeServer(serial string) *mirror {
	b.aw.mu.Lock()
	if b.aw.ctl != nil && !b.aw.ctl.isClosed() {
		m := b.aw.ctl
		b.aw.mu.Unlock()
		return m
	}
	b.aw.ctl = nil
	if b.cfg.NoScrcpy || (b.aw.ctlErr != nil && time.Since(b.aw.ctlAt) < 60*time.Second) {
		b.aw.mu.Unlock()
		return nil
	}
	b.aw.mu.Unlock()
	// video off: power_on=false (scrcpy never turns the screen on); no input is ever sent on its control socket
	m := &mirror{adb: b.adb, serial: serial, video: false, keepActive: true}
	if err := m.start(); err != nil {
		b.aw.mu.Lock()
		b.aw.ctlErr, b.aw.ctlAt = err, time.Now()
		b.aw.mu.Unlock()
		b.log.Printf("awake on USB: scrcpy keep-active: %v (falling back to a guarded non-wake key)", err)
		return nil
	}
	b.aw.mu.Lock()
	defer b.aw.mu.Unlock()
	if b.aw.serial != serial { // stopped meanwhile
		go m.stop(nil)
		return nil
	}
	b.aw.ctl, b.aw.ctlErr = m, nil
	b.log.Printf("awake on USB: keep-active on (%s)", serial)
	return m
}

// awakePokeCmd: without scrcpy: KEYCODE_SCROLL_LOCK (116: not a wake key, so a screen that went dark meanwhile
// stays dark; no app acts on it), only if the screen is awake and the keyguard is not showing, in one shell line.
const awakePokeCmd = "dumpsys window | grep -qE '(mDreamingLockscreen|isKeyguardShowing|mKeyguardShowing|mShowingLockscreen)=true' && exit 0; dumpsys power | grep -q 'mWakefulness=Awake' && input keyevent 116 && echo poked"

func (b *bridge) awakePoke(d *phoneDev) {
	out, _ := d.sh(awakePokeCmd, 10*time.Second)
	if strings.Contains(out, "poked") {
		b.aw.mu.Lock()
		b.aw.pokes++
		b.aw.mu.Unlock()
	}
}

func (b *bridge) awakeSetLine(line string) {
	b.aw.mu.Lock()
	changed := b.aw.line != line
	b.aw.line = line
	b.aw.mu.Unlock()
	if changed {
		b.log.Printf("awake on USB: %s", line)
		b.sendStatus(nil)
	}
}

func (b *bridge) awakeStopServer() {
	b.aw.mu.Lock()
	m := b.aw.ctl
	b.aw.ctl = nil
	b.aw.mu.Unlock()
	if m != nil {
		m.stop(nil)
	}
}

// awakePause: the phone is dark or locked: no keep-alive (its policy applies), the brightness back.
func (b *bridge) awakePause(d *phoneDev, line string) {
	b.awakeStopServer()
	b.awakeRestore(d, "the screen is off or locked")
	b.awakeSetLine(line)
}

// awakeStop: unplugged, on Wi-Fi, the setting off, the bridge stopping: the monitor ends.
func (b *bridge) awakeStop(why string) {
	b.aw.mu.Lock()
	was := b.aw.serial != "" || b.aw.ctl != nil
	b.aw.serial, b.aw.usbOK = "", ""
	b.aw.mu.Unlock()
	b.awakeStopServer()
	if was {
		b.log.Printf("awake on USB: stopped (%s): the phone's own screen timeout and lock apply", why)
	}
	on, _, _, _ := b.awakeSettings()
	b.awakeSetLine(map[bool]string{true: awLineNoUSB, false: awLineOff}[on])
}

// ---------------------------------------------------------------- dimming

var reSettingsDenied = regexp.MustCompile(`(?i)SecurityException|Permission denial|not allowed|restricted|DISALLOW_`)

func (b *bridge) awakeMaybeDim(d *phoneDev) {
	_, dimMin, _, _ := b.awakeSettings()
	b.aw.mu.Lock()
	idle := time.Since(b.aw.lastCmd)
	skip := dimMin <= 0 || b.aw.dimmed || b.aw.dimErr != "" || idle < time.Duration(dimMin)*time.Minute
	b.aw.mu.Unlock()
	if skip {
		return
	}
	get := func(k string) string {
		out, _ := d.sh("settings get system "+k, 5*time.Second)
		return strings.TrimSpace(out)
	}
	prev := awakeBright{Brightness: get("screen_brightness"), Mode: get("screen_brightness_mode")}
	if _, err := strconv.Atoi(prev.Brightness); err != nil {
		b.awakeDimBlocked("the brightness can't be read (" + firstNonEmpty(prev.Brightness, "empty") + ")")
		return
	}
	b.mu.Lock()
	b.cfg.AwakeDimSaved = &prev
	b.mu.Unlock()
	b.saveCfg()
	o1, _ := d.sh("settings put system screen_brightness_mode 0 2>&1", 5*time.Second)
	o2, _ := d.sh("settings put system screen_brightness 1 2>&1", 5*time.Second)
	if reSettingsDenied.MatchString(o1+o2) || get("screen_brightness") != "1" {
		why := firstLine(strings.TrimSpace(o1 + " " + o2))
		if why == "" {
			why = "the phone kept brightness " + get("screen_brightness")
		}
		b.awakeRestore(d, "dimming was blocked")
		b.awakeDimBlocked(why)
		return
	}
	b.aw.mu.Lock()
	b.aw.dimmed = true
	b.aw.mu.Unlock()
	b.log.Printf("awake on USB: dimmed after %d idle min (was %s, mode %s)", dimMin, prev.Brightness, prev.Mode)
	b.sendStatus(nil)
}

func (b *bridge) awakeDimBlocked(why string) {
	b.aw.mu.Lock()
	b.aw.dimErr = "blocked by the phone (a work policy may forbid brightness changes): " + why
	b.aw.mu.Unlock()
	b.log.Printf("awake on USB: dimming %s", why)
	b.sendStatus(nil)
}

// awakeRestore: the brightness and mode saved before dimming, put back (no-op when nothing is saved).
func (b *bridge) awakeRestore(d *phoneDev, why string) {
	b.mu.Lock()
	s := b.cfg.AwakeDimSaved
	b.mu.Unlock()
	if s == nil || d == nil {
		return
	}
	cmd := ""
	if _, err := strconv.Atoi(s.Mode); err == nil {
		cmd = "settings put system screen_brightness_mode " + s.Mode + "; "
	}
	if _, err := strconv.Atoi(s.Brightness); err == nil {
		cmd = "settings put system screen_brightness " + s.Brightness + "; " + cmd // the mode last (adaptive)
	}
	if cmd != "" {
		if _, err := d.sh(cmd, 5*time.Second); err != nil {
			return // kept: tried again on the next command / connection
		}
	}
	b.mu.Lock()
	b.cfg.AwakeDimSaved = nil
	b.mu.Unlock()
	b.saveCfg()
	b.aw.mu.Lock()
	b.aw.dimmed = false
	b.aw.mu.Unlock()
	b.log.Printf("awake on USB: brightness restored to %s (mode %s): %s", s.Brightness, s.Mode, why)
	b.sendStatus(nil)
}

// awakeActivity: an agent command: the idle clock starts again; a dimmed screen gets its brightness back.
func (b *bridge) awakeActivity() {
	b.aw.mu.Lock()
	b.aw.lastCmd = time.Now()
	b.aw.mu.Unlock()
	b.mu.Lock()
	saved := b.cfg.AwakeDimSaved != nil
	d := b.dev
	b.mu.Unlock()
	if saved {
		b.awakeRestore(d, "an agent command")
	}
}

// ---------------------------------------------------------------- status and controls

// awakeInfoLocked (b.mu held): for bridge_status / hello / status and power_state.
func (b *bridge) awakeInfoLocked() map[string]any {
	on, dimMin := b.awakeOnUSBLocked(), b.cfg.AwakeDimAfterMin
	b.aw.mu.Lock()
	defer b.aw.mu.Unlock()
	line := b.aw.line
	if line == "" {
		line = map[bool]string{true: awLineNoUSB, false: awLineOff}[on]
	}
	m := map[string]any{"setting": map[bool]string{true: "on", false: "off"}[on], "active": line == awLineOn, "line": line}
	switch {
	case b.aw.dimErr != "":
		m["dim"] = b.aw.dimErr
	case dimMin <= 0:
		m["dim"] = "off"
	case b.aw.dimmed:
		m["dim"] = "dimmed (the brightness comes back with the next command)"
	default:
		m["dim"] = fmt.Sprintf("after %d idle min", dimMin)
	}
	if b.aw.ctl != nil && !b.aw.ctl.isClosed() {
		m["via"] = "scrcpy keep-active"
	} else if b.aw.pokes > 0 {
		m["via"] = "a guarded non-wake key (no scrcpy)"
	}
	return m
}

func (b *bridge) awakeInfo() map[string]any {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.awakeInfoLocked()
}

func parseOnOff(s string) (bool, bool) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "on", "true", "1", "yes":
		return true, true
	case "off", "false", "0", "no":
		return false, true
	}
	return false, false
}

// setAwakeOnUSB: the user's switch (device_awake, the launchpad), kept in the config.
func (b *bridge) setAwakeOnUSB(on bool) {
	b.mu.Lock()
	b.cfg.AwakeOnUSB = &on
	b.mu.Unlock()
	b.saveCfg()
	b.log.Printf("awake on USB turned %s", map[bool]string{true: "on", false: "off"}[on])
	if !on {
		b.awakeStop("turned off")
		b.mu.Lock()
		d := b.dev
		b.mu.Unlock()
		b.awakeRestore(d, "awake on USB turned off")
		return
	}
	b.awakeSetLine(awLineNoUSB)
	b.kick() // adbTick → awakeTick at once
}

// awakeOp: the ops of this file, before the phone check (the settings work with the phone unplugged), and the
// idle clock / brightness for every agent command. handled = false: the caller goes on.
func (b *bridge) awakeOp(op string, a map[string]any) (any, bool, error) {
	if op == "setting" {
		switch str(a["key"]) {
		case "awake_on_usb":
			if str(a["op"]) == "set" {
				on, ok := parseOnOff(str(a["value"]))
				if !ok {
					return nil, true, oerr("bad_args", "awake_on_usb: on or off")
				}
				b.setAwakeOnUSB(on)
			}
			i := b.awakeInfo()
			return map[string]any{"key": "awake_on_usb", "value": i["setting"], "note": i["line"], "awake": i}, true, nil
		case "awake_dim_after_min":
			if str(a["op"]) == "set" {
				v := strings.TrimSpace(str(a["value"]))
				n, err := strconv.Atoi(v)
				if off, ok := parseOnOff(v); ok && !off {
					n, err = 0, nil
				}
				if err != nil || n < 0 || n > 240 {
					return nil, true, oerr("bad_args", "awake_dim_after_min: minutes, 1–240 (0 or off: never dim)")
				}
				b.mu.Lock()
				b.cfg.AwakeDimAfterMin = n
				b.mu.Unlock()
				b.saveCfg()
				b.aw.mu.Lock()
				b.aw.dimErr = "" // try again with the new setting
				b.aw.mu.Unlock()
				if n == 0 {
					b.mu.Lock()
					d := b.dev
					b.mu.Unlock()
					b.awakeRestore(d, "dimming turned off")
				}
			}
			b.mu.Lock()
			n := b.cfg.AwakeDimAfterMin
			b.mu.Unlock()
			i := b.awakeInfo()
			return map[string]any{"key": "awake_dim_after_min", "value": strconv.Itoa(n), "note": i["dim"], "awake": i}, true, nil
		}
	}
	switch op {
	case "bridge_status", "power_state", "timings", "info", "video_keyframe", "video_stop", "pair", "connect", "disconnect":
	default:
		if b.device() != nil {
			b.awakeActivity()
		}
	}
	return nil, false, nil
}
