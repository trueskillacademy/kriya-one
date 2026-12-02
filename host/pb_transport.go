package main

// The link to the phone (b20, item 86 b–d): which transport the bridge uses, in what order, and how it retries.
//
//   - Order: USB first when the phone is plugged in and allowed, then Wi-Fi (the LAN), then Tailscale; a preferred
//     link (the bridge setting `preferred_link`: auto | usb | wifi | tailscale, kept in the config) goes first, and
//     device_connect({via}) pins one link for this connection (until the next connect without `via`).
//   - USB that is plugged in but not usable (unauthorized, no permissions, offline) is named in the status line, so
//     "USB is plugged in but the bridge stays on Tailscale" says why.
//   - Reconnects back off per address (no redial of a stale Tailscale port every 7 s), and a failure is logged once
//     per change, not every tick. New addresses (mDNS shows a new Wireless debugging port) and USB are tried at once.
//   - Over Tailscale the path is pinged every 20 s while attached: it keeps the WireGuard path warm (a direct path is
//     found and kept instead of falling back to DERP) and the status shows the path now.

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

// transportConfig: the bridgeConfig fields of this file (embedded there, so the JSON keys are flat).
type transportConfig struct {
	PreferredLink string `json:"preferredLink,omitempty"` // "" (auto) | usb | lan | tailscale
}

type reachTry struct {
	fails int
	next  time.Time
	err   string
}

// transportState: the bridge's runtime link state (b.tp).
type transportState struct {
	mu     sync.Mutex
	pin    string               // device_connect({via}): this link first until the next connect without via
	reach  map[string]*reachTry // per address: consecutive failures and when to try again
	usb    string               // our phone on USB, not usable: its adb state ("unauthorized", "no", "offline"), else ""
	warm   string               // the Tailscale serial kept warm (one pinger at a time)
	logged map[string]string    // the last message logged per key (log once per change)
}

var linkKinds = []string{"usb", "lan", "tailscale"}

// warmEvery: how often the Tailscale path is pinged while the phone is attached over it (tests shorten it).
var warmEvery = 20 * time.Second

// reachBackoff: the wait after the n-th consecutive failure of an address (the first retry is the next tick).
func reachBackoff(fails int) time.Duration {
	if fails < 2 {
		return 0
	}
	d := 5 * time.Second
	for i := 2; i < fails && d < 2*time.Minute; i++ {
		d *= 2
	}
	return min(d, 2*time.Minute)
}

// normLink: the user's words for a link → usb | lan | tailscale ("" = auto); ok false for anything else.
func normLink(s string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "", "auto", "default", "any":
		return "", true
	case "usb", "cable", "wired":
		return "usb", true
	case "wifi", "wi-fi", "lan", "wireless", "wireless debugging":
		return "lan", true
	case "tailscale", "ts", "vpn":
		return "tailscale", true
	}
	return "", false
}

// userLink: the setting's value as the user says it.
func userLink(k string) string {
	switch k {
	case "usb":
		return "usb"
	case "lan":
		return "wifi"
	case "tailscale":
		return "tailscale"
	}
	return "auto"
}

// linkLabel: how a link reads in a line ("over USB").
func linkLabel(k string) string {
	switch k {
	case "usb":
		return "USB"
	case "lan":
		return "Wi-Fi"
	case "tailscale":
		return "Tailscale"
	}
	return "auto"
}

// linkOrder: the pinned link, then the preferred one, then USB, Wi-Fi, Tailscale.
func linkOrder(pin, pref string) []string {
	var out []string
	for _, k := range append([]string{pin, pref}, linkKinds...) {
		if k != "" && !contains(out, k) {
			out = append(out, k)
		}
	}
	return out
}

func rankOf(order []string) map[string]int {
	r := map[string]int{}
	for i, k := range order {
		r[k] = i
	}
	return r
}

// linkRank: the rank of each link now (0 = first). Never call it with b.mu held.
func (b *bridge) linkRank() map[string]int {
	b.tp.mu.Lock()
	pin := b.tp.pin
	b.tp.mu.Unlock()
	b.mu.Lock()
	pref := b.cfg.PreferredLink
	b.mu.Unlock()
	return rankOf(linkOrder(pin, pref))
}

// linkInfoLocked: the `link` object of bridge info (b.mu held): the setting, the pin, the order, USB's state.
func (b *bridge) linkInfoLocked() map[string]any {
	b.tp.mu.Lock()
	pin, usb := b.tp.pin, b.tp.usb
	b.tp.mu.Unlock()
	var order []string
	for _, k := range linkOrder(pin, b.cfg.PreferredLink) {
		order = append(order, userLink(k))
	}
	m := map[string]any{"preferred": userLink(b.cfg.PreferredLink), "order": order}
	if pin != "" {
		m["via"] = userLink(pin)
	}
	if usb != "" {
		m["usb"] = usb
		m["usbLine"] = usbHint(usb)
	}
	return m
}

// usbHint: what to do when the phone is on USB but adb can't use it.
func usbHint(state string) string {
	switch state {
	case "":
		return ""
	case "unauthorized":
		return fmt.Sprintf("USB: the phone is plugged into %s but hasn't allowed it: on the phone, tap Allow on \"Allow USB debugging?\" (tick \"Always allow from this computer\")", hostName())
	case "no", "no permissions":
		return fmt.Sprintf("USB: the phone is plugged into %s but adb can't open it (another adb server holds it, or the USB permissions)", hostName())
	}
	return fmt.Sprintf("USB: the phone is plugged into %s but adb says %q: unplug and plug it in again", hostName(), state)
}

// usbTransports: the USB transports that are our phone (by serial), or the only USB device when the phone's serial
// isn't known yet (attach checks ro.serialno).
func (b *bridge) usbTransports(devs []adbDevice) []adbDevice {
	var all, ours []adbDevice
	for _, d := range devs {
		if transportOf(d.Serial) != "usb" || strings.HasPrefix(d.Serial, "emulator-") {
			continue
		}
		all = append(all, d)
		if b.isOurPhone(d.Serial) {
			ours = append(ours, d)
		}
	}
	b.mu.Lock()
	known := b.cfg.Phone.Serialno != "" || serialFromGuid(b.cfg.Phone.Guid) != ""
	b.mu.Unlock()
	if len(ours) == 0 && !known && len(all) == 1 {
		return all
	}
	return ours
}

// noteUSB: remember whether our phone shows on USB in a state adb can't use (the status line says what to do).
func (b *bridge) noteUSB(devs []adbDevice) {
	st := ""
	for _, d := range b.usbTransports(devs) {
		if d.State == "device" {
			st = ""
			break
		}
		st = d.State
	}
	b.tp.mu.Lock()
	changed := st != b.tp.usb
	b.tp.usb = st
	b.tp.mu.Unlock()
	if changed && st != "" {
		b.log.Printf("%s", usbHint(st))
	}
}

func (b *bridge) usbLine() string {
	b.tp.mu.Lock()
	defer b.tp.mu.Unlock()
	return usbHint(b.tp.usb)
}

// logOnce: log msg under key only when it differs from the last one logged there.
func (b *bridge) logOnce(key, msg string) {
	b.tp.mu.Lock()
	if b.tp.logged == nil {
		b.tp.logged = map[string]string{}
	}
	same := b.tp.logged[key] == msg
	b.tp.logged[key] = msg
	b.tp.mu.Unlock()
	if !same {
		b.log.Printf("%s", msg)
	}
}

// reachWait: is address a backed off now (it failed recently, several times in a row)?
func (b *bridge) reachWait(a string) bool {
	b.tp.mu.Lock()
	defer b.tp.mu.Unlock()
	r := b.tp.reach[a]
	return r != nil && time.Now().Before(r.next)
}

// reachFailed: one more failure of address a; logged once per distinct error.
func (b *bridge) reachFailed(a string, err error) {
	msg := "unreachable"
	if err != nil {
		msg = err.Error()
	}
	b.tp.mu.Lock()
	if b.tp.reach == nil {
		b.tp.reach = map[string]*reachTry{}
	}
	r := b.tp.reach[a]
	if r == nil {
		r = &reachTry{}
		b.tp.reach[a] = r
	}
	r.fails++
	wait := reachBackoff(r.fails)
	r.next = time.Now().Add(wait)
	r.err = msg
	b.tp.mu.Unlock()
	line := fmt.Sprintf("connect %s: %s", a, msg)
	if wait > 0 {
		line += fmt.Sprintf(" (failed %d times: next try in %s, sooner on a new address from mDNS or USB)", r.fails, wait)
	}
	b.logOnce("reach:"+a, strings.SplitN(line, " (failed", 2)[0])
	if wait >= 2*time.Minute {
		b.logOnce("reach-max:"+a, line)
	}
}

func (b *bridge) reachOK(a string) {
	b.tp.mu.Lock()
	delete(b.tp.reach, a)
	delete(b.tp.logged, "reach:"+a)
	delete(b.tp.logged, "reach-max:"+a)
	b.tp.mu.Unlock()
}

// liftBackoff: the user asked to connect now: every address may be tried again.
func (b *bridge) liftBackoff() {
	b.tp.mu.Lock()
	b.tp.reach = nil
	b.tp.mu.Unlock()
	b.mu.Lock()
	b.lanBad = nil
	b.mu.Unlock()
}

// sortByLink: addresses in the link order (stable within one link).
func sortByLink(addrs []string, rank map[string]int) {
	sort.SliceStable(addrs, func(i, j int) bool { return rank[transportOf(addrs[i])] < rank[transportOf(addrs[j])] })
}

// betterLinkThan: is some network link ranked before the current transport's (worth looking for once a minute)?
func betterLinkThan(cur string, rank map[string]int) bool {
	k := transportOf(cur)
	return rank["lan"] < rank[k] || rank["tailscale"] < rank[k]
}

// connectVia: device_connect({host?, via}). An empty via is the default order (connectOp); usb / lan / tailscale
// connects that link now and pins it (it stays first until the next connect without via).
func (b *bridge) connectVia(addr, via string) (map[string]any, error) {
	k, ok := normLink(via)
	if !ok {
		return nil, oerr("bad_args", "via: usb, wifi or tailscale")
	}
	b.tp.mu.Lock()
	b.tp.pin = k
	b.tp.mu.Unlock()
	if k == "" {
		return b.connectOp(addr)
	}
	if b.isPaused() {
		return nil, oerr("agent_mode_off", "agent mode is off for this phone in Kriya (My account → your phones)")
	}
	addr = strings.TrimSpace(addr)
	if addr != "" && !reAddr.MatchString(addr) {
		return nil, oerr("bad_args", "host: the IP address & port shown on the phone's Wireless debugging screen")
	}
	b.connMu.Lock()
	defer b.connMu.Unlock()
	b.mu.Lock()
	b.cfg.Hold = false
	b.mu.Unlock()
	b.saveCfg()
	if err := b.adbSrv.Ensure(); err != nil {
		return nil, oerr("internal", "adb: %v", err)
	}
	b.liftBackoff()
	b.mu.Lock()
	b.lanTry = time.Time{}
	b.mu.Unlock()
	out, err := b.adb.Host("host:devices-l", 5*time.Second)
	if err != nil {
		return nil, oerr("internal", "adb: %v", err)
	}
	devs := parseDevices(out)
	b.noteUSB(devs)
	cur := b.connectedSerial()
	if k == "usb" {
		for _, d := range b.usbTransports(devs) {
			if d.State == "device" {
				if b.device() == nil || b.device().serial != d.Serial {
					b.attach(d.Serial)
				}
				return map[string]any{"connected": true, "via": "usb", "line": b.line}, nil
			}
		}
		why := b.usbLine()
		if why == "" {
			why = fmt.Sprintf("no phone on USB at %s: plug the cable into %s and allow USB debugging on the phone", hostName(), hostName())
		}
		if cur != "" {
			return map[string]any{"connected": true, "via": transportOf(cur), "line": b.line, "warning": why + "; still connected " + "over " + linkLabel(transportOf(cur))}, nil
		}
		return nil, oerr("no_usb", "%s", why)
	}
	if cur != "" && transportOf(cur) == k && (addr == "" || cur == addr) {
		if b.device() == nil || b.device().serial != cur {
			b.attach(cur)
		}
		return map[string]any{"connected": true, "via": userLink(k), "line": b.line}, nil
	}
	var last error = fmt.Errorf("no %s address known for the phone", linkLabel(k))
	for _, a := range b.candidates(addr) {
		if a != addr && transportOf(a) != k {
			continue
		}
		if err := b.connectOne(a); err != nil {
			last = err
			b.reachFailed(a, err)
			continue
		}
		b.reachOK(a)
		b.remember(a)
		b.attach(a)
		if k == "lan" {
			b.dropTailscaleExcept(a)
		}
		return map[string]any{"connected": true, "via": userLink(k), "line": b.line}, nil
	}
	msg := fmt.Sprintf("can't reach the phone over %s: %s", linkLabel(k), errLine(last))
	if k == "tailscale" {
		msg += " (Tailscale on the phone on? Wireless debugging on? its port changes when it is turned on again: give the new IP address & port)"
	}
	if cur != "" {
		return map[string]any{"connected": true, "via": userLink(transportOf(cur)), "line": b.line, "warning": msg + "; still connected over " + linkLabel(transportOf(cur))}, nil
	}
	return nil, oerr("unreachable", "%s", msg)
}

// transportOp: the setting preferred_link (auto | usb | wifi | tailscale), kept in the bridge config.
func (b *bridge) transportOp(op string, a map[string]any) (any, bool, error) {
	if op != "setting" || str(a["key"]) != "preferred_link" {
		return nil, false, nil
	}
	if str(a["op"]) == "set" {
		k, ok := normLink(str(a["value"]))
		if !ok {
			return nil, true, oerr("bad_args", "preferred_link: auto, usb, wifi or tailscale")
		}
		b.mu.Lock()
		b.cfg.PreferredLink = k
		b.lanTry = time.Time{} // look for the preferred link at the next tick
		b.mu.Unlock()
		b.saveCfg()
		b.log.Printf("preferred link: %s", userLink(k))
		b.kick()
	}
	b.mu.Lock()
	info := b.linkInfoLocked()
	b.mu.Unlock()
	return map[string]any{"key": "preferred_link", "value": info["preferred"], "order": info["order"], "note": "the bridge uses the first link in this order that answers; USB only when the phone is plugged in"}, true, nil
}

// keepWarm: while the phone is attached over Tailscale, ping its address every warmEvery: the WireGuard path stays
// up (a direct path is kept instead of DERP), and the transport's path in the status is kept current.
func (b *bridge) keepWarm(serial string) {
	b.tp.mu.Lock()
	if b.tp.warm == serial {
		b.tp.mu.Unlock()
		return
	}
	b.tp.warm = serial
	b.tp.mu.Unlock()
	ip, _, _ := strings.Cut(serial, ":")
	go func() {
		defer func() {
			b.tp.mu.Lock()
			if b.tp.warm == serial {
				b.tp.warm = ""
			}
			b.tp.mu.Unlock()
		}()
		for {
			time.Sleep(warmEvery)
			b.mu.Lock()
			d := b.dev
			b.mu.Unlock()
			if d == nil || d.serial != serial {
				return
			}
			path := b.tsPing(ip)
			b.mu.Lock()
			if b.transport != nil && b.transport["addr"] == serial && path != "" {
				b.transport = map[string]any{"kind": "tailscale", "addr": serial, "path": path}
			}
			b.mu.Unlock()
			b.logOnce("ts-path", fmt.Sprintf("transport: tailscale (%s), path %s", serial, path))
		}
	}()
}
