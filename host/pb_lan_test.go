package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// b15 hotfix 2: the bridge never moved to the LAN. The desk PC's adb showed the phone on mDNS
// ("adb-57311FDCR005QZ-hvusYJ  _adb-tls-connect._tcp  10.0.0.22:43203"), but the bridge kept the Tailscale
// transport (100.81.148.55:43203, relayed through DERP). The guid stored at pairing has another suffix than the one
// mDNS shows, so every mDNS row was filtered out; and connect with an explicit host returned at once while a
// Tailscale transport was up.

const (
	lanSerial = "57311FDCR005QZ"
	lanRow    = "adb-57311FDCR005QZ-hvusYJ\t_adb-tls-connect._tcp\t10.0.0.22:43203\n" // the real format (host:mdns:services)
	lanAddr   = "10.0.0.22:43203"
	tsAddr    = "100.81.148.55:43203"
)

// lanPhone: the Pixel paired over Tailscale; pairing stored a guid whose suffix differs from the one mDNS shows now.
// The fake adb is given by explicit path (it is never started: the fake smart-socket server answers host:version).
func lanPhone(t *testing.T) (*fakeAdb, *bridge) {
	t.Helper()
	f := newFakeAdb(t)
	f.multi = true
	f.exec = phoneShell(chatXML, map[string]string{"getprop": "Google\nPixel 10\n16\n36\n" + lanSerial + "\n"})
	f.accept = map[string]bool{lanAddr: true, tsAddr: true, "10.0.0.22:43955": true, "100.81.148.55:43955": true, "10.0.0.40:39999": true}
	b := testBridge(t, f)
	fake := filepath.Join(t.TempDir(), "adb")
	if err := os.WriteFile(fake, []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	b.cfg.Adb, b.adbSrv.Bin = fake, fake
	b.tsPing = func(string) string { return "DERP(fra) (relayed: slow)" }
	b.cfg.Phone.Guid = "adb-" + lanSerial + "-Qx81Lk"
	b.cfg.Phone.IP, b.cfg.Phone.Port = "100.81.148.55", 43203
	b.cfg.Phone.IPs = []string{"100.81.148.55"}
	return f, b
}

func onTailscale(f *fakeAdb) {
	f.mu.Lock()
	f.devices = tsAddr + " device product:x model:Pixel_10 device:y"
	f.mu.Unlock()
}

func transportNow(b *bridge) map[string]any {
	time.Sleep(60 * time.Millisecond) // noteTransport's tailscale ping runs in the background
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.transport
}

func TestLANSwitchFromTailscaleGuidMismatch(t *testing.T) {
	f, b := lanPhone(t)
	onTailscale(f)
	f.mdns = lanRow
	b.adbTick() // attaches the Tailscale transport, then looks for the phone on the LAN at once
	if !b.agentMode() {
		t.Fatal("connected")
	}
	f.mu.Lock()
	connects, discons, devs := append([]string{}, f.connects...), append([]string{}, f.discons...), f.devices
	f.mu.Unlock()
	if !contains(connects, lanAddr) || !contains(discons, tsAddr) {
		t.Fatalf("LAN connected first, then Tailscale dropped: connects %v disconnects %v", connects, discons)
	}
	if strings.Contains(devs, tsAddr) || !strings.Contains(devs, lanAddr) {
		t.Fatalf("devices: %q", devs)
	}
	if tr := transportNow(b); tr["kind"] != "lan" || tr["addr"] != lanAddr {
		t.Fatalf("transport: %+v", tr)
	}
	if b.cfg.Phone.IP != "10.0.0.22" || b.cfg.Phone.Port != 43203 || b.cfg.Phone.IPs[0] != "10.0.0.22" || !contains(b.cfg.Phone.IPs, "100.81.148.55") {
		t.Fatalf("phone: %+v", b.cfg.Phone)
	}
	if b.cfg.Phone.Serialno != lanSerial {
		t.Fatalf("serialno from getprop: %q", b.cfg.Phone.Serialno)
	}
	// shown in bridge_status: the bridge object and the top level
	st, _ := b.do("bridge_status", nil)
	m := st.(map[string]any)
	bi := m["bridge"].(map[string]any)
	tr, _ := bi["transport"].(map[string]any)
	if tr == nil || tr["kind"] != "lan" || tr["path"] == nil || m["transport"] == nil {
		t.Fatalf("bridge_status: %+v", m)
	}
	// the next ticks keep the LAN
	b.adbTick()
	if tr := transportNow(b); tr["kind"] != "lan" {
		t.Fatalf("after a tick: %+v", tr)
	}
}

func TestLANSwitchMatchedByPort(t *testing.T) {
	// an mDNS name that carries neither the guid nor the serial: the same port as the Tailscale transport matches it
	// (adbd listens on one port on every interface), and getprop ro.serialno on the new transport confirms it
	f, b := lanPhone(t)
	b.cfg.Phone.Guid = "adb-OLDGUID-xyz"
	onTailscale(f)
	f.mdns = "adb-RANDOMNAME-k2\t_adb-tls-connect._tcp\t10.0.0.22:43203\n"
	b.adbTick()
	if tr := transportNow(b); tr["kind"] != "lan" || tr["addr"] != lanAddr {
		f.mu.Lock()
		defer f.mu.Unlock()
		t.Fatalf("transport: %+v connects %v", tr, f.connects)
	}
}

func TestKeepTailscaleWithoutLANRow(t *testing.T) {
	f, b := lanPhone(t)
	b.cfg.Phone.Serialno = lanSerial
	onTailscale(f)
	// another phone on the Wi-Fi (another serial, another port): never tried
	f.mdns = "adb-OTHERPHONE99-abc\t_adb-tls-connect._tcp\t10.0.0.40:39999\n"
	b.adbTick()
	b.adbTick()
	f.mu.Lock()
	connects, discons := append([]string{}, f.connects...), append([]string{}, f.discons...)
	f.mu.Unlock()
	if len(connects) != 0 || len(discons) != 0 {
		t.Fatalf("no LAN row for this phone: connects %v disconnects %v", connects, discons)
	}
	if tr := transportNow(b); !b.agentMode() || tr["kind"] != "tailscale" || !strings.HasPrefix(str(tr["path"]), "DERP") {
		t.Fatalf("Tailscale kept: %+v", tr)
	}
}

func TestConnectExplicitHostFirst(t *testing.T) {
	f, b := lanPhone(t)
	onTailscale(f)
	b.adbTick()
	b.mu.Lock()
	b.lanTry = time.Now() // the automatic switch is throttled: connect must not wait for it
	b.mu.Unlock()
	f.mu.Lock()
	f.connects = nil
	f.mu.Unlock()
	// still on Tailscale (no mDNS: the Tailscale VPN hides it); the user reads the LAN address and port
	if _, err := b.do("connect", map[string]any{"host": "10.0.0.22:43955"}); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	connects, discons := append([]string{}, f.connects...), append([]string{}, f.discons...)
	f.mu.Unlock()
	if len(connects) == 0 || connects[0] != "10.0.0.22:43955" || !contains(discons, tsAddr) {
		t.Fatalf("the given host first: connects %v disconnects %v", connects, discons)
	}
	if tr := transportNow(b); tr["kind"] != "lan" || tr["addr"] != "10.0.0.22:43955" {
		t.Fatalf("transport: %+v", tr)
	}
	if b.cfg.Phone.IP != "10.0.0.22" || b.cfg.Phone.Port != 43955 || b.cfg.Phone.IPs[0] != "10.0.0.22" {
		t.Fatalf("stored: %+v", b.cfg.Phone)
	}
	// after device_disconnect too (the desk PC's case): the given host first, even with the Tailscale IP remembered
	b.do("disconnect", nil)
	b.cfg.Phone.IP, b.cfg.Phone.Port = "100.81.148.55", 43955
	f.mu.Lock()
	f.connects = nil
	f.mu.Unlock()
	if _, err := b.do("connect", map[string]any{"host": "10.0.0.22:43955"}); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	connects = append([]string{}, f.connects...)
	f.mu.Unlock()
	if len(connects) == 0 || connects[0] != "10.0.0.22:43955" {
		t.Fatalf("after disconnect: %v", connects)
	}
	if tr := transportNow(b); tr["kind"] != "lan" {
		t.Fatalf("after disconnect: %+v", tr)
	}
}

func TestReconnectPrefersLANWithNewPort(t *testing.T) {
	// Wireless debugging toggled: a new port (43955), shown only by mDNS; the remembered address is Tailscale's
	f, b := lanPhone(t)
	f.mdns = "adb-57311FDCR005QZ-hvusYJ\t_adb-tls-connect._tcp\t10.0.0.22:43955\n"
	b.adbTick()
	f.mu.Lock()
	connects := append([]string{}, f.connects...)
	f.mu.Unlock()
	if len(connects) == 0 || connects[0] != "10.0.0.22:43955" {
		t.Fatalf("the LAN (mDNS) first: %v", connects)
	}
	if tr := transportNow(b); tr["kind"] != "lan" {
		t.Fatalf("transport: %+v", tr)
	}
}

func TestMdnsTransportIsOurPhone(t *testing.T) {
	// a transport named by mDNS (adb-<serial>-<suffix>._adb-tls-connect._tcp) with a suffix other than the stored guid's
	_, b := lanPhone(t)
	if !b.isOurPhone("adb-57311FDCR005QZ-hvusYJ._adb-tls-connect._tcp") {
		t.Fatal("matched by the serial in the guid")
	}
	if b.isOurPhone("adb-OTHERPHONE99-abc._adb-tls-connect._tcp") {
		t.Fatal("another phone")
	}
}

func TestTimeoutOnTailscaleTriesLAN(t *testing.T) {
	f, b := lanPhone(t)
	onTailscale(f)
	b.mu.Lock()
	b.lanTry = time.Now() // no automatic switch yet
	b.mu.Unlock()
	b.adbTick()
	if tr := transportNow(b); tr["kind"] != "tailscale" {
		t.Fatalf("on Tailscale: %+v", tr)
	}
	f.mu.Lock()
	f.mdns = lanRow
	f.mu.Unlock()
	// not a timeout: reported as it is
	if _, err := b.retryOnLAN("screenshot", map[string]any{}, errors.New("adb: device offline")); err == nil {
		t.Fatal("other errors are reported")
	}
	if tr := transportNow(b); tr["kind"] != "tailscale" {
		t.Fatalf("no switch on other errors: %+v", tr)
	}
	// a push timed out over the relay: the bridge moves to the LAN and runs the op again there
	r, err := b.retryOnLAN("screenshot", map[string]any{}, errors.New("adb server: read tcp 127.0.0.1:5047: i/o timeout"))
	if err != nil || r == nil {
		t.Fatalf("retried on the LAN: %v", err)
	}
	if tr := transportNow(b); tr["kind"] != "lan" {
		t.Fatalf("moved: %+v", tr)
	}
	// an input op is not repeated (it may have run): the error says the bridge moved
	f.mu.Lock()
	f.mdns = ""
	f.accept[lanAddr] = false // the LAN does not answer for a moment
	f.mu.Unlock()
	onTailscale(f)
	b.adbTick()
	if tr := transportNow(b); tr["kind"] != "tailscale" {
		t.Fatalf("back on Tailscale: %+v", tr)
	}
	f.mu.Lock()
	f.mdns = lanRow
	f.accept[lanAddr] = true
	f.mu.Unlock()
	b.mu.Lock()
	b.lanTry = time.Now()
	b.lanBad = nil
	b.mu.Unlock()
	_, err = b.retryOnLAN("tap", map[string]any{"x": 1.0, "y": 1.0}, errors.New("adb: timed out: input tap 1 1"))
	if err == nil || !strings.Contains(err.Error(), "LAN") {
		t.Fatalf("tap: %v", err)
	}
}

// 17:49 on the desk: the phone answers ARP on 10.0.0.22 but drops unicast from the LAN (Tailscale on Android with
// an exit node / LAN access blocked); mDNS still shows the stale port 43203; Wireless debugging listens on 43955.
func lanBlocked(b *bridge, probes *[]string) {
	b.probe = func(a string) error {
		b.mu.Lock()
		*probes = append(*probes, a)
		b.mu.Unlock()
		if strings.HasPrefix(a, "10.0.0.22:") {
			return errors.New("dial tcp " + a + ": i/o timeout")
		}
		return nil
	}
}

func TestConnectNewPortOnEveryIP(t *testing.T) {
	f, b := lanPhone(t)
	var probes []string
	lanBlocked(b, &probes)
	b.cfg.Phone.IPs = []string{"100.81.148.55", "10.0.0.22"}
	f.mdns = lanRow // stale
	b.do("disconnect", nil)
	t0 := time.Now()
	if _, err := b.do("connect", map[string]any{"host": "10.0.0.22:43955"}); err != nil {
		t.Fatalf("connect: %v (probes %v)", err, probes)
	}
	if time.Since(t0) > 5*time.Second {
		t.Fatalf("the LAN failure must fall back quickly: %s", time.Since(t0))
	}
	b.mu.Lock()
	p := append([]string{}, probes...)
	b.mu.Unlock()
	if len(p) == 0 || p[0] != "10.0.0.22:43955" {
		t.Fatalf("the given host first: %v", p)
	}
	f.mu.Lock()
	connects := append([]string{}, f.connects...)
	f.mu.Unlock()
	if len(connects) == 0 || connects[0] != "100.81.148.55:43955" {
		t.Fatalf("the given port on the Tailscale IP next: %v", connects)
	}
	if tr := transportNow(b); tr["kind"] != "tailscale" || tr["addr"] != "100.81.148.55:43955" {
		t.Fatalf("transport: %+v", tr)
	}
	if !strings.Contains(b.line, "LAN 10.0.0.22 unreachable") || !strings.Contains(b.line, "Allow LAN access") {
		t.Fatalf("the line says why the LAN failed: %s", b.line)
	}
	if b.cfg.Phone.Port != 43955 {
		t.Fatalf("port: %+v", b.cfg.Phone)
	}
}

func TestLANFailureBacksOff(t *testing.T) {
	f, b := lanPhone(t)
	var probes []string
	lanBlocked(b, &probes)
	onTailscale(f)
	f.mdns = lanRow
	lanProbes := func() int {
		b.mu.Lock()
		defer b.mu.Unlock()
		n := 0
		for _, a := range probes {
			if strings.HasPrefix(a, "10.0.0.22:") {
				n++
			}
		}
		return n
	}
	b.adbTick()
	if lanProbes() == 0 {
		t.Fatal("the LAN row is tried")
	}
	if tr := transportNow(b); tr["kind"] != "tailscale" || !b.agentMode() {
		t.Fatalf("kept Tailscale: %+v", tr)
	}
	if !strings.Contains(b.line, "LAN 10.0.0.22 unreachable") {
		t.Fatalf("line: %s", b.line)
	}
	n := lanProbes()
	// a minute later: backed off (10 min), not tried again
	b.mu.Lock()
	b.lanTry = time.Time{}
	b.mu.Unlock()
	b.adbTick()
	// the connection drops: the reconnect skips the failed LAN address too and goes to Tailscale at once
	onTailscale(f)
	f.mu.Lock()
	f.devices = ""
	f.mu.Unlock()
	b.adbTick()
	if lanProbes() != n || !b.agentMode() {
		t.Fatalf("backed off: LAN probes %d → %d, %s", n, lanProbes(), b.state)
	}
	// after 10 minutes, tried again
	b.mu.Lock()
	for k := range b.lanBad {
		b.lanBad[k] = time.Now().Add(-11 * time.Minute)
	}
	b.lanTry = time.Time{}
	b.mu.Unlock()
	b.adbTick()
	if lanProbes() == n {
		t.Fatal("tried again after the back-off")
	}
}

// b16: the user turned Tailscale off on the phone; mDNS then announced the phone at 0.0.0.0, and the LAN IP did not
// answer. The status line said "LAN 0.0.0.0 unreachable". A row without a usable address is not a candidate, and the
// line says plainly that Wi-Fi debugging can't be reached, and to plug in USB.
func TestMdnsUnspecifiedAddrSkipped(t *testing.T) {
	f, b := lanPhone(t)
	b.cfg.Phone.Serialno = lanSerial
	b.cfg.Phone.IP, b.cfg.Phone.Port = "10.0.0.22", 43203
	b.cfg.Phone.IPs = []string{"10.0.0.22"}
	f.mdns = "adb-" + lanSerial + "-hvusYJ\t_adb-tls-connect._tcp\t0.0.0.0:43203\n" +
		"adb-" + lanSerial + "-hvusYJ\t_adb-tls-connect._tcp\t:43203\n" +
		"adb-" + lanSerial + "-hvusYJ\t_adb-tls-connect._tcp\t[::]:43203\n"
	for _, a := range b.candidates("") {
		if strings.HasPrefix(a, "0.0.0.0") || strings.HasPrefix(a, ":") || strings.HasPrefix(a, "[::]") {
			t.Fatalf("an unspecified address is a candidate: %v", b.candidates(""))
		}
	}
	var probes []string
	lanBlocked(b, &probes)
	b.adbTick()
	for _, p := range probes {
		if strings.HasPrefix(p, "0.0.0.0") || strings.HasPrefix(p, "[::]") {
			t.Fatalf("probed %s", p)
		}
	}
	if b.state != stOff || !strings.Contains(b.line, "Wi-Fi debugging isn't reachable from "+hostName()+"; plug in USB (fastest)") {
		t.Fatalf("line: %s %s", b.state, b.line)
	}
	if strings.Contains(b.line, "0.0.0.0") || strings.Contains(b.line, "LAN ") {
		t.Fatalf("the line names no address: %s", b.line)
	}
	if contains(b.cfg.Phone.IPs, "0.0.0.0") || b.cfg.Phone.IP == "0.0.0.0" {
		t.Fatalf("remembered 0.0.0.0: %+v", b.cfg.Phone)
	}
}

func TestUsableAddr(t *testing.T) {
	for a, want := range map[string]bool{"10.0.0.22:43203": true, "[fd7a::1]:5555": true, "100.81.148.55:43203": true,
		"0.0.0.0:43203": false, ":43203": false, "[::]:43203": false, "": false, "0.0.0.0": false} {
		if usableAddr(a) != want {
			t.Errorf("usableAddr(%q) = %v", a, !want)
		}
	}
	if m := parseMdns("adb-X\t_adb-tls-connect._tcp\t0.0.0.0:1234\nadb-Y\t_adb-tls-connect._tcp\t10.0.0.2:1234\n"); len(m) != 1 || m[0].Addr != "10.0.0.2:1234" {
		t.Fatalf("parseMdns: %+v", m)
	}
}
