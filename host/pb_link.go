package main

// kriya-phone-bridge: the user's own Android phone as a Kriya device over Android's built-in Wireless debugging.
// It runs on a machine on the phone's Wi-Fi (joined with Kriya Host, its own user service), keeps ONE adb connection
// to the phone (its own adb server, pb_adb.go) and ONE outbound WebSocket to the launchpad, where it is a PHONE-LINK v1
// phone (docs/PHONE-LINK.md, the same relay the Kriya app uses): it registers with its own device token (an owned
// device, made by the user from Settings → Machines), and serves the ops with adb (pb_ops.go) and scrcpy
// (pb_scrcpy.go). So the android-device tool's `device` param, device_list, the live view and the approval and
// payment-screen rules work unchanged. Additions (additive within v1, announced as the cap "bridge"): the ops
// bridge_status, pair, connect, disconnect; the `bridge` object in hello/status; the server message agent_mode {on}
// (the switch in Kriya → My account); input events {t:"bridge"} from the live view's pairing form.
// Nothing listens on this machine; pairing keys stay in <adbHome>/.android here.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const phoneLinkProtocol = "kriya-phone-link.v1"

// bridgeConfig is ~/.kriya-host/phone-bridge/config.json (0600: it holds the device token).
type bridgeConfig struct {
	URL     string `json:"url"`
	Token   string `json:"token"`
	Adb     string `json:"adb,omitempty"`     // the adb binary (default: the fetched platform-tools, else adb on PATH)
	AdbPort int    `json:"adbPort,omitempty"` // its own adb server (default 5047: never the usual 5037)
	AdbHome string `json:"adbHome,omitempty"` // HOME for adb: keys in <adbHome>/.android (default: the user's home)
	// The phone (remembered after pairing / connecting).
	Phone struct {
		Guid string `json:"guid,omitempty"` // adb-<serial>-<id> from pairing / mDNS
		IP   string `json:"ip,omitempty"`
		Port int    `json:"port,omitempty"` // the last connect port (it changes when Wireless debugging is turned on again)
		// Every IP that worked (the LAN and the Tailscale address), and ro.serialno (the phone on USB).
		IPs      []string `json:"ips,omitempty"`
		Serialno string   `json:"serialno,omitempty"`
	} `json:"phone"`
	Paused bool `json:"paused,omitempty"` // agent mode turned off in Kriya (My account): no adb connection
	Hold   bool `json:"hold,omitempty"`   // disconnected by the user (live view / device_disconnect): no auto-reconnect
	// KeepAwake: keep the phone's screen on while the agent drives it (default on; device_setting keep_awake off).
	KeepAwake *bool `json:"keepAwake,omitempty"`
	// Tests: poll faster; a shorter drive session; no u2 / no scrcpy (the fallbacks).
	PollMs      int  `json:"pollMs,omitempty"`
	DriveIdleMs int  `json:"driveIdleMs,omitempty"`
	NoU2        bool `json:"noU2,omitempty"`
	NoScrcpy    bool `json:"noScrcpy,omitempty"`

	awakeConfig     // awake on USB (pb_awake.go): awakeOnUsb, awakeDimAfterMin
	transportConfig // the link order (pb_transport.go): preferredLink
}

func bridgeDir() string { return filepath.Join(baseDir(), "phone-bridge") }

func loadBridgeConfig(p string) (*bridgeConfig, error) {
	b, err := os.ReadFile(p)
	if err != nil {
		return nil, fmt.Errorf("no phone bridge config (%s): kriya-host phone-bridge install --token upad_… (or Settings → Machines → Phone bridge)", p)
	}
	var c bridgeConfig
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("%s: %v", p, err)
	}
	return &c, nil
}

func saveBridgeConfig(p string, c *bridgeConfig) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// ---------------------------------------------------------------- the bridge

// Bridge states (bridge.state): what the user sees as one line.
const (
	stNoPhone    = "no_phone"    // never paired: "Pair your phone"
	stConnecting = "connecting"  // trying
	stConnected  = "connected"   // adb up: agent mode on
	stOff        = "unreachable" // Wireless debugging off, or not on this Wi-Fi
	stPaused     = "paused"      // agent mode off in Kriya
	stHold       = "disconnected"
	stNoAdb      = "no_adb"
)

type bridge struct {
	cfgPath   string
	statePath string
	log       *log.Logger

	mu         sync.Mutex
	cfg        *bridgeConfig
	adbSrv     *adbServer
	adb        *adbClient
	dev        *phoneDev // nil while not connected
	state      string
	line       string
	phone      struct{ id, name string }
	ws         *wsConn
	wsMu       sync.Mutex
	opMu       sync.Mutex // device ops one at a time
	connMu     sync.Mutex // the adb connection's changes (keep-alive tick, pair, connect, disconnect, agent mode) one at a time
	mir        *mirror
	mirIdle    *time.Timer
	frames     chan []byte
	lastStatus string
	lastPoll   map[string]any
	touch      struct {
		down   bool
		t0     time.Time
		x0, y0 float64
		x, y   float64
	}
	wake  chan struct{}      // reconnect now
	probe func(string) error // can this machine reach addr? (tests replace it)

	drv       *drive         // the agent's drive session (pb_drive.go), nil when idle
	timings   timingLog      // per step: bridge time and its parts
	transport map[string]any // {kind: usb|lan|tailscale, addr, path}
	u2Jar     []byte         // tests: a stand-in for the embedded u2.jar
	lanTry    time.Time
	tsPing    func(ip string) string
	lanBad    map[string]time.Time // LAN addresses that failed: not tried again (automatically) for lanBackoff
	lanWhy    string               // why the LAN failed (the status line says it while on Tailscale)
	aw        awakeUSB             // awake on USB (pb_awake.go)
	tp        transportState       // the link: order, pin, back-off (pb_transport.go)
}

// lanBackoff: a LAN address that did not answer is not tried again automatically for this long (the phone may drop
// unicast from the LAN: Tailscale on Android with an exit node, or LAN access off). An explicit connect lifts it.
const lanBackoff = 10 * time.Minute

func tcpProbe(a string) error {
	c, err := net.DialTimeout("tcp", a, 2*time.Second)
	if err == nil {
		c.Close()
	}
	return err
}

func newBridge(cfgPath string, logw io.Writer) (*bridge, error) {
	c, err := loadBridgeConfig(cfgPath)
	if err != nil {
		return nil, err
	}
	b := &bridge{cfgPath: cfgPath, statePath: filepath.Join(filepath.Dir(cfgPath), "state.json"), cfg: c, log: log.New(logw, "phone-bridge: ", log.LstdFlags), wake: make(chan struct{}, 1), probe: tcpProbe, tsPing: tailscalePing}
	if c.AdbPort == 0 {
		c.AdbPort = 5047
	}
	bin := c.Adb
	if bin == "" {
		bin = findAdb()
	}
	b.adbSrv = &adbServer{Bin: bin, Port: c.AdbPort, Home: c.AdbHome, Log: io.Discard}
	b.adb = b.adbSrv.client()
	b.state = stConnecting
	return b, nil
}

// findAdb: the platform-tools fetched at install (~/.kriya-host/phone-bridge/platform-tools/adb), else adb on PATH.
func findAdb() string {
	p := filepath.Join(bridgeDir(), "platform-tools", "adb")
	if _, err := os.Stat(p); err == nil {
		return p
	}
	if p, err := exec.LookPath("adb"); err == nil {
		return p
	}
	return ""
}

func (b *bridge) pollEvery() time.Duration {
	if b.cfg.PollMs > 0 {
		return time.Duration(b.cfg.PollMs) * time.Millisecond
	}
	return 5 * time.Second
}

func (b *bridge) saveCfg() {
	if err := saveBridgeConfig(b.cfgPath, b.cfg); err != nil {
		b.log.Printf("can't save the config: %v", err)
	}
}

// bridgeInfo: the `bridge` object of hello / status (no secrets, no pairing codes).
func (b *bridge) bridgeInfo() map[string]any {
	host, _ := os.Hostname()
	m := map[string]any{"state": b.state, "line": b.line, "host": host, "version": version, "hold": b.cfg.Hold, "paused": b.cfg.Paused}
	if b.cfg.Phone.IP != "" {
		m["phoneAddr"] = b.cfg.Phone.IP
	}
	if b.transport != nil {
		tr := map[string]any{}
		for k, v := range b.transport {
			tr[k] = v
		}
		m["transport"] = tr
	}
	if b.lanWhy != "" {
		m["lan"] = b.lanWhy
	}
	m["awake"] = b.awakeInfoLocked() // pb_awake.go
	m["link"] = b.linkInfoLocked()   // pb_transport.go
	return m
}

func (b *bridge) setState(st, line string) {
	b.mu.Lock()
	changed := st != b.state || line != b.line
	b.state, b.line = st, line
	b.mu.Unlock()
	if changed {
		b.log.Printf("%s: %s", st, line)
		b.writeState()
		b.sendStatus(nil)
	}
}

// writeState: state.json next to the config, for `kriya-host status` and the caps Kriya Host reports.
func (b *bridge) writeState() {
	b.mu.Lock()
	s := map[string]any{"state": b.state, "line": b.line, "phoneId": b.phone.id, "phoneName": b.phone.name, "pid": os.Getpid(), "updatedAt": time.Now().UTC().Format(time.RFC3339)}
	if b.dev != nil {
		p := b.dev.prop()
		s["model"] = strings.TrimSpace(p["manufacturer"] + " " + p["model"])
	}
	b.mu.Unlock()
	j, _ := json.Marshal(s)
	_ = os.WriteFile(b.statePath, j, 0o600)
}

func (b *bridge) agentMode() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.dev != nil && !b.cfg.Paused
}

func (b *bridge) device() *phoneDev {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.cfg.Paused {
		return nil
	}
	return b.dev
}

// ---------------------------------------------------------------- the adb side: connect, keep, reconnect

const lineOff = "Wi-Fi debugging isn't reachable from %[1]s; plug in USB (fastest), or on the phone turn on Settings → System → Developer options → Wireless debugging (it turns off after a restart), on the same Wi-Fi as %[1]s"

func (b *bridge) adbLoop(ctx context.Context) {
	for {
		b.adbTick()
		select {
		case <-ctx.Done():
			return
		case <-b.wake:
		case <-time.After(b.pollEvery()):
		}
	}
}

// adbTick: one round of keeping the connection: is it up? if not, find the phone and connect.
func (b *bridge) adbTick() {
	b.connMu.Lock()
	defer b.connMu.Unlock()
	b.mu.Lock()
	paused, hold := b.cfg.Paused, b.cfg.Hold
	b.mu.Unlock()
	if paused {
		b.dropDev("agent mode is off in Kriya", true)
		b.dropPhoneTransports() // any connection to the phone, also one adb made by itself
		b.setState(stPaused, "Agent mode is off in Kriya (My account → your phones): the phone is not connected")
		return
	}
	if err := b.adbSrv.Ensure(); err != nil {
		b.dropDev("adb is not running", false)
		b.setState(stNoAdb, "adb is missing on "+hostName()+": "+err.Error())
		return
	}
	if hold {
		// disconnected by the user: never attach; drop any connection to the phone (also one adb made by itself)
		b.dropDev("disconnected by the user", true)
		b.dropPhoneTransports()
		b.setState(stHold, "Disconnected (by you). Say \"connect my phone\" or use Connect in the live view")
		return
	}
	if serial := b.connectedSerial(); serial != "" {
		b.mu.Lock()
		have := b.dev != nil && b.dev.serial == serial
		b.mu.Unlock()
		if !have {
			b.attach(serial)
		}
		if betterLinkThan(serial, b.linkRank()) { // pb_transport.go: a link ranked first may answer now
			b.tryLAN(serial, false)
		}
		b.dropTailscaleExcept(serial)
		b.awakeTick(serial) // pb_awake.go
		return
	}
	b.dropDev("the adb connection dropped", false)
	if b.cfg.Phone.Guid == "" && b.cfg.Phone.IP == "" {
		b.setState(stNoPhone, "No phone paired yet: on the phone open Developer options → Wireless debugging → Pair device with pairing code, then give the 6-digit code and the IP address & port")
		return
	}
	if err := b.tryConnect(""); err != nil {
		b.setState(stOff, b.offLine())
	}
}

// offLine: the line when the phone can't be reached at all. It names no address (an IP that didn't answer, or 0.0.0.0
// from mDNS, only confuses); a refused port says so (the user gives the new one).
func (b *bridge) offLine() string {
	line := fmt.Sprintf(lineOff, hostName())
	b.mu.Lock()
	why := b.lanWhy
	b.mu.Unlock()
	if strings.Contains(why, "refused") {
		line += ". Wireless debugging's port changed? Give the new IP address & port"
	}
	if u := b.usbLine(); u != "" { // pb_transport.go
		line = u + ". " + line
	}
	return line
}

// withLANWhy: the line, plus why the LAN failed (when it did).
func (b *bridge) withLANWhy(line string) string {
	b.mu.Lock()
	why := b.lanWhy
	b.mu.Unlock()
	if why == "" {
		return line
	}
	return line + ". " + why
}

// lanFailed: a LAN address did not answer: back off from it, and say why in the status line.
func (b *bridge) lanFailed(a string, err error) {
	ip, _, _ := strings.Cut(a, ":")
	why := fmt.Sprintf("LAN %s unreachable from %s (the phone may block local connections: Tailscale exit node / 'Allow LAN access')", ip, hostName())
	if err != nil && strings.Contains(err.Error(), "refused") {
		why = fmt.Sprintf("LAN %s refused (Wireless debugging's port changed? give the new IP address & port)", a)
	}
	b.mu.Lock()
	if b.lanBad == nil {
		b.lanBad = map[string]time.Time{}
	}
	b.lanBad[a] = time.Now()
	b.lanWhy = why
	b.mu.Unlock()
	b.log.Printf("LAN %s failed: %v; not tried again automatically for %s", a, err, lanBackoff)
}

// lanBackedOff: did LAN address a fail less than lanBackoff ago?
func (b *bridge) lanBackedOff(a string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	t, ok := b.lanBad[a]
	return ok && time.Since(t) < lanBackoff
}

// rememberIP: the IPs that worked, newest first, at most 4.
func rememberIP(ips []string, ip string) []string {
	if !usableAddr(ip) {
		return ips
	}
	out := []string{ip}
	for _, x := range ips {
		if x != ip && len(out) < 4 {
			out = append(out, x)
		}
	}
	return out
}

// noteTransport: how the phone is reached (shown in device_status); over Tailscale, whether the path is direct or
// relayed through DERP (logged: DERP adds 50–300 ms to every round trip).
func (b *bridge) noteTransport(serial string) {
	kind := transportOf(serial)
	tr := map[string]any{"kind": kind, "addr": serial, "path": map[string]string{"usb": "usb", "lan": "direct (LAN)", "tailscale": "checking…"}[kind]}
	b.mu.Lock()
	b.transport = tr
	b.mu.Unlock()
	if kind != "tailscale" {
		b.log.Printf("transport: %s (%s), path %s", kind, serial, tr["path"])
		return
	}
	go func() {
		ip, _, _ := strings.Cut(serial, ":")
		path := b.tsPing(ip)
		b.mu.Lock()
		tr2 := map[string]any{"kind": kind, "addr": serial, "path": path}
		if b.transport != nil && b.transport["addr"] == serial {
			b.transport = tr2
		}
		b.mu.Unlock()
		b.log.Printf("transport: tailscale (%s), path %s", serial, path)
		if strings.HasPrefix(path, "DERP") {
			b.log.Printf("WARNING: the phone is reached through a Tailscale relay (DERP): every step is slower; the bridge moves to the LAN as soon as the phone answers there (mDNS, checked every minute)")
		}
	}()
	b.keepWarm(serial) // pb_transport.go
}

// tryLAN: on Tailscale, look for the phone on the LAN (mDNS rows of this phone, its LAN IPs); connect there first,
// then drop the Tailscale transport. At most once a minute unless forced (a connect, an op that timed out). It says
// whether the bridge moved.
func (b *bridge) tryLAN(cur string, force bool) bool {
	b.mu.Lock()
	if !force && time.Since(b.lanTry) < time.Minute {
		b.mu.Unlock()
		return false
	}
	b.lanTry = time.Now()
	b.mu.Unlock()
	tried := 0
	rank := b.linkRank()
	for _, a := range b.candidates("") {
		if rank[transportOf(a)] >= rank[transportOf(cur)] || a == cur || b.lanBackedOff(a) || b.reachWait(a) {
			continue
		}
		tried++
		if err := b.switchTo(a, cur); err != nil {
			continue
		}
		return true
	}
	if tried == 0 {
		b.logOnce("trylan", fmt.Sprintf("on %s (%s): no address for a link ranked before it (mDNS shows none, or they failed less than %s ago)", transportOf(cur), cur, lanBackoff))
	} else {
		b.setState(stConnected, b.connectedLine(cur))
	}
	return false
}

// switchTo: connect LAN address a, wait for it, check it is the same phone (ro.serialno), attach it, then drop cur.
func (b *bridge) switchTo(a, cur string) error {
	err := b.connectOne(a)
	if err != nil {
		if isTailscaleAddr(a) {
			b.reachFailed(a, err) // pb_transport.go
		} else {
			b.lanFailed(a, err)
		}
		return err
	}
	want := b.cfg.Phone.Serialno
	if sn := (&phoneDev{adb: b.adb, serial: a}).prop()["serialno"]; want != "" && sn != "" && sn != want {
		_, _ = b.adb.Host("host:disconnect:"+a, 3*time.Second)
		b.log.Printf("LAN %s is another phone (%s, not %s): left alone", a, sn, want)
		return errors.New("another phone")
	}
	b.remember(a)
	b.attach(a)
	if cur != "" && cur != a && transportOf(cur) != "usb" { // a USB transport can't be disconnected
		_, _ = b.adb.Host("host:disconnect:"+cur, 3*time.Second)
		b.log.Printf("moved from %s (%s) to %s (%s)", transportOf(cur), cur, transportOf(a), a)
	}
	return nil
}

// connectOne: probe, host:connect, and wait until transport a is a device.
func (b *bridge) connectOne(a string) error {
	// a quick TCP probe first: an address this machine can't reach would hold adb's connect for many seconds
	if err := b.probe(a); err != nil {
		return err
	}
	out, err := b.adb.Host("host:connect:"+a, 15*time.Second)
	if err != nil {
		return err
	}
	if !strings.Contains(out, "connected to") {
		return errors.New(strings.TrimSpace(out))
	}
	var last error = errors.New("the phone did not come up")
	for i := 0; i < 30; i++ {
		devs, _ := b.adb.Host("host:devices-l", 3*time.Second)
		for _, d := range parseDevices(devs) {
			if d.Serial == a {
				if d.State == "device" {
					return nil
				}
				if d.State == "unauthorized" {
					last = errors.New("the phone refused this computer (pair it again)")
				}
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	_, _ = b.adb.Host("host:disconnect:"+a, 3*time.Second)
	return last
}

// remember: the address that worked (IP, port, and the IP among phone.ips).
func (b *bridge) remember(a string) {
	i := strings.LastIndex(a, ":")
	ip := strings.Trim(a[:i], "[]")
	p, _ := strconv.Atoi(a[i+1:])
	b.mu.Lock()
	b.cfg.Phone.IP, b.cfg.Phone.Port = ip, p
	b.cfg.Phone.IPs = rememberIP(b.cfg.Phone.IPs, ip)
	if !isTailscaleAddr(a) {
		b.lanWhy = ""
	}
	b.mu.Unlock()
	b.saveCfg()
}

// dropTailscaleExcept: on the LAN (or USB), drop the phone's Tailscale transports (the LAN wins when both answer).
func (b *bridge) dropTailscaleExcept(keep string) {
	if r := b.linkRank(); r[transportOf(keep)] > r["tailscale"] {
		return // Tailscale is preferred over this link: keep it (pb_transport.go)
	}
	out, err := b.adb.Host("host:devices-l", 5*time.Second)
	if err != nil {
		return
	}
	for _, d := range parseDevices(out) {
		if d.Serial != keep && transportOf(d.Serial) == "tailscale" && b.isOurPhone(d.Serial) {
			_, _ = b.adb.Host("host:disconnect:"+d.Serial, 3*time.Second)
			b.log.Printf("dropped the Tailscale transport %s: the phone answers on %s (%s)", d.Serial, transportOf(keep), keep)
		}
	}
}

// retryOnLAN: an op that timed out over Tailscale (a relayed DERP path drops pushes): try the LAN first; when the
// bridge moved, read-only ops run again there, others report that they may be tried again.
func (b *bridge) retryOnLAN(op string, a map[string]any, err error) (any, error) {
	if err == nil || !isTimeout(err) {
		return nil, err
	}
	b.mu.Lock()
	d := b.dev
	path := ""
	if b.transport != nil {
		path = str(b.transport["path"])
	}
	b.mu.Unlock()
	if d == nil || transportOf(d.serial) != "tailscale" {
		return nil, err
	}
	b.log.Printf("%s timed out over Tailscale (%s, path %s): trying the LAN before reporting it", op, d.serial, path)
	b.connMu.Lock()
	moved := b.tryLAN(d.serial, true)
	b.connMu.Unlock()
	if !moved {
		return nil, err
	}
	if retrySafe[op] {
		return b.do(op, a)
	}
	return nil, oerr("timeout", "%s timed out over Tailscale; the bridge has moved to the LAN: try again", op)
}

// retrySafe: ops that only read (or start a stream), run again after a move to the LAN.
var retrySafe = map[string]bool{"info": true, "ui_dump": true, "foreground": true, "list_apps": true, "screenshot": true, "video_start": true, "power_state": true, "timings": true}

func isTimeout(err error) bool {
	var oe *opError
	if errors.As(err, &oe) && oe.Code == "timeout" {
		return true
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return true
	}
	m := strings.ToLower(err.Error())
	return strings.Contains(m, "timeout") || strings.Contains(m, "timed out")
}

func hostName() string {
	h, _ := os.Hostname()
	if h == "" {
		return "this computer"
	}
	return h
}

// serialFromGuid: the serial in an mDNS guid adb-<serial>-<suffix> (the suffix changes when Wireless debugging is
// turned on again, so pairing may have stored another one than mDNS shows now).
func serialFromGuid(g string) string {
	s := strings.TrimPrefix(g, "adb-")
	if s == g || s == "" {
		return ""
	}
	if i := strings.LastIndex(s, "-"); i > 0 {
		s = s[:i]
	}
	return s
}

func phoneSerials(guid, serialno string) []string {
	var out []string
	for _, s := range []string{serialno, serialFromGuid(guid)} {
		if s != "" && !contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

func contains(xs []string, x string) bool {
	for _, s := range xs {
		if s == x {
			return true
		}
	}
	return false
}

// nameHasSerial: is an mDNS name (or an mDNS-named transport) adb-<serial>-… for one of these serials?
func nameHasSerial(name string, serials []string) bool {
	for _, s := range serials {
		if name == "adb-"+s || strings.HasPrefix(name, "adb-"+s+"-") || strings.HasPrefix(name, "adb-"+s+".") {
			return true
		}
	}
	return false
}

func addrPort(a string) string {
	if i := strings.LastIndex(a, ":"); i > 0 {
		return a[i+1:]
	}
	return ""
}

// isOurPhone: is adb transport `serial` the paired phone (its mDNS guid or serial, its USB serial, or a remembered IP)?
func (b *bridge) isOurPhone(serial string) bool {
	b.mu.Lock()
	ph := b.cfg.Phone
	b.mu.Unlock()
	ok := (ph.Guid != "" && strings.Contains(serial, ph.Guid)) || (ph.Serialno != "" && serial == ph.Serialno) || nameHasSerial(serial, phoneSerials(ph.Guid, ph.Serialno))
	for _, ip := range append([]string{ph.IP}, ph.IPs...) {
		if ip != "" && strings.HasPrefix(serial, ip+":") {
			ok = true
		}
	}
	return ok
}

// connectedSerial: the transport of our phone when it is up ("device" state), else "". USB first, then the LAN,
// then Tailscale (a relayed Tailscale path costs 50–300 ms per round trip).
func (b *bridge) connectedSerial() string {
	out, err := b.adb.Host("host:devices-l", 5*time.Second)
	if err != nil {
		return ""
	}
	rank := b.linkRank() // pb_transport.go: USB, Wi-Fi, Tailscale unless a link is preferred or pinned
	devs := parseDevices(out)
	b.noteUSB(devs)
	best, bestRank := "", 99
	for _, d := range devs {
		if d.State != "device" {
			continue
		}
		ours := b.isOurPhone(d.Serial)
		if !ours && transportOf(d.Serial) == "usb" {
			for _, u := range b.usbTransports(devs) {
				ours = ours || u.Serial == d.Serial
			}
		}
		if ours && rank[transportOf(d.Serial)] < bestRank {
			best, bestRank = d.Serial, rank[transportOf(d.Serial)]
		}
	}
	return best
}

// dropPhoneTransports: while held or paused, host:disconnect every network transport of our phone, in any state
// (also one adb made by itself). A USB transport can't be disconnected; it is simply never attached.
func (b *bridge) dropPhoneTransports() {
	out, err := b.adb.Host("host:devices-l", 5*time.Second)
	if err != nil {
		return // no adb server: nothing is connected
	}
	for _, d := range parseDevices(out) {
		if !b.isOurPhone(d.Serial) || transportOf(d.Serial) == "usb" {
			continue
		}
		if _, err := b.adb.Host("host:disconnect:"+d.Serial, 5*time.Second); err == nil {
			b.log.Printf("dropped adb's connection to the phone (%s): %s", d.Serial, map[bool]string{true: "agent mode is off", false: "disconnected by the user"}[b.isPaused()])
		}
	}
}

var reAddr = regexp.MustCompile(`^(\[?[0-9a-fA-F.:]+\]?|[\w.-]+):(\d{2,5})$`)

// candidates: where the phone's Wireless debugging may answer now. The address given first (an explicit host wins),
// then its port on every known IP of the phone (a new port after Wireless debugging was turned on again); then the LAN
// before Tailscale (the LAN is direct; Tailscale may be relayed through DERP): the mDNS rows of this phone (matched by
// the guid, by the serial in the name, or by the port of the current Tailscale transport), the remembered address,
// the known IPs with the remembered and the mDNS ports. Ports come only from mDNS, the given host and the last
// connect, never from a guess.
func (b *bridge) candidates(given string) []string {
	var out []string
	seen := map[string]bool{}
	add := func(a string) {
		if a != "" && !seen[a] && reAddr.MatchString(a) && usableAddr(a) {
			seen[a] = true
			out = append(out, a)
		}
	}
	rank := b.linkRank()
	b.mu.Lock()
	ph := b.cfg.Phone
	tsPort := ""
	if b.dev != nil && transportOf(b.dev.serial) == "tailscale" {
		tsPort = addrPort(b.dev.serial)
	}
	b.mu.Unlock()
	ips := []string{}
	for _, ip := range append([]string{ph.IP}, ph.IPs...) {
		if usableAddr(ip) && !contains(ips, ip) {
			ips = append(ips, ip)
		}
	}
	add(given)
	if gp := addrPort(given); gp != "" {
		for _, ip := range ips {
			add(joinAddr(ip, gp))
		}
	}
	// the last address that worked (an adb drop on the same Wi-Fi keeps the port)
	if ph.IP != "" && ph.Port > 0 {
		add(joinAddr(ph.IP, strconv.Itoa(ph.Port)))
	}
	serials := phoneSerials(ph.Guid, ph.Serialno)
	var ports []string
	if s, err := b.adb.Host("host:mdns:services", 5*time.Second); err == nil {
		for _, m := range parseMdns(s) {
			if m.Type != "_adb-tls-connect._tcp" {
				continue
			}
			ours := (ph.Guid != "" && strings.Contains(m.Name, ph.Guid)) || nameHasSerial(m.Name, serials) || (tsPort != "" && addrPort(m.Addr) == tsPort)
			if !ours && ph.Guid == "" && len(serials) == 0 {
				// nothing to match by but the IP (or nothing at all: the first connect after pairing without a guid)
				ours = len(ips) == 0
				for _, ip := range ips {
					ours = ours || strings.HasPrefix(m.Addr, ip+":")
				}
			}
			if !ours {
				continue
			}
			add(m.Addr)
			if p := addrPort(m.Addr); p != "" && !contains(ports, p) {
				ports = append(ports, p)
			}
		}
	}
	if ph.Port > 0 {
		ports = append(ports, strconv.Itoa(ph.Port))
	}
	for _, p := range ports {
		for _, ip := range ips {
			add(joinAddr(ip, p))
		}
	}
	// the LAN before Tailscale; the given address stays first
	rest := out
	if given != "" && len(out) > 0 && out[0] == given {
		rest = out[1:]
	}
	sortByLink(rest, rank) // pb_transport.go
	return out
}

func joinAddr(ip, port string) string {
	if strings.Contains(ip, ":") && !strings.HasPrefix(ip, "[") {
		return "[" + ip + "]:" + port
	}
	return ip + ":" + port
}

// tryConnect: host:connect to each candidate until our phone is a device: the given address first, then the LAN,
// then Tailscale. A LAN address that failed is skipped for lanBackoff (but never the given one), so a phone that
// drops unicast from the LAN costs one probe (~2 s) and the bridge goes on over Tailscale.
func (b *bridge) tryConnect(given string) error {
	cands := b.candidates(given)
	if len(cands) == 0 {
		return errors.New("no address for the phone")
	}
	b.setStateQuiet(stConnecting)
	var last error = errors.New("not reachable")
	for _, a := range cands {
		lan := !isTailscaleAddr(a)
		if a != given && ((lan && b.lanBackedOff(a)) || b.reachWait(a)) {
			continue
		}
		if err := b.connectOne(a); err != nil {
			last = err
			if lan {
				b.lanFailed(a, err)
			}
			b.reachFailed(a, err) // pb_transport.go: back off, log once per change
			continue
		}
		b.reachOK(a)
		b.remember(a)
		b.attach(a)
		if lan {
			b.dropTailscaleExcept(a)
		}
		return nil
	}
	return last
}

func (b *bridge) setStateQuiet(st string) {
	b.mu.Lock()
	// not from connected, nor from unreachable (each retry would flip it and log the same line again)
	if b.state != stConnected && b.state != stOff {
		b.state = st
	}
	b.mu.Unlock()
}

// attach: the phone is up on transport `serial`.
func (b *bridge) attach(serial string) {
	b.mu.Lock()
	old := b.dev
	b.mu.Unlock()
	if old != nil && old.serial != serial {
		b.stopDrive("the phone moved to " + transportOf(serial))
	}
	d := &phoneDev{adb: b.adb, serial: serial}
	p := d.prop()
	if p["serialno"] != "" && b.cfg.Phone.Serialno != p["serialno"] {
		b.mu.Lock()
		b.cfg.Phone.Serialno = p["serialno"]
		b.mu.Unlock()
		b.saveCfg()
	}
	if ip, _, ok := strings.Cut(serial, ":"); ok && net.ParseIP(strings.Trim(ip, "[]")) != nil {
		b.mu.Lock()
		b.cfg.Phone.IPs = rememberIP(b.cfg.Phone.IPs, strings.Trim(ip, "[]"))
		b.mu.Unlock()
	}
	b.noteTransport(serial)
	if b.cfg.Phone.Guid == "" && p["serialno"] != "" {
		b.mu.Lock()
		b.cfg.Phone.Guid = "adb-" + p["serialno"]
		b.mu.Unlock()
		b.saveCfg()
	}
	b.mu.Lock()
	b.dev = d
	b.mu.Unlock()
	model := strings.TrimSpace(p["manufacturer"] + " " + p["model"])
	b.log.Printf("connected to the phone (%s, Android %s)", model, p["android"])
	b.mu.Lock()
	if old == nil || old.serial != serial {
		b.lanTry = time.Time{} // a new connection: look for the LAN at once (adbTick → tryLAN)
	}
	b.mu.Unlock()
	b.setState(stConnected, b.connectedLine(serial))
	st := map[string]any{"agentMode": true, "device": d.deviceInfo()}
	if sc, err := d.screenInfo(true); err == nil {
		st["screen"] = sc
	}
	b.sendStatus(st)
}

// connectedLine: "Connected to <model> over …"; over Tailscale, plus why the LAN failed (when it did).
func (b *bridge) connectedLine(serial string) string {
	model := ""
	b.mu.Lock()
	d := b.dev
	b.mu.Unlock()
	if d != nil {
		p := d.prop()
		model = strings.TrimSpace(p["manufacturer"] + " " + p["model"])
	}
	line := fmt.Sprintf("Connected to %s %s", firstNonEmpty(model, "your phone"), map[string]string{"usb": "over USB", "lan": "over Wi-Fi", "tailscale": "over Tailscale"}[transportOf(serial)])
	if u := b.usbLine(); u != "" && transportOf(serial) != "usb" { // pb_transport.go
		line += ". " + u
	}
	if transportOf(serial) == "tailscale" {
		return b.withLANWhy(line)
	}
	return line
}

// dropDev: the phone is gone (or must go): stop the video, tell the launchpad (status agentMode:false; not "stop",
// which would fail the request that asked for it, e.g. disconnect).
func (b *bridge) dropDev(why string, disconnect bool) {
	b.stopDrive(why)
	b.awakeStop(why) // pb_awake.go
	b.mu.Lock()
	d := b.dev
	b.dev = nil
	m := b.mir
	b.mir = nil
	b.transport = nil // not connected: no transport to report (device_status says "not connected")
	b.mu.Unlock()
	if m != nil {
		m.stop(nil)
	}
	if d == nil {
		return
	}
	if disconnect {
		_, _ = b.adb.Host("host:disconnect:"+d.serial, 5*time.Second)
	}
	b.log.Printf("phone disconnected: %s", why)
	b.sendStatus(map[string]any{"video": false})
}

// ---------------------------------------------------------------- pairing and the bridge ops

var reCode = regexp.MustCompile(`^\d{6}$`)
var reGuid = regexp.MustCompile(`guid=(adb-[\w-]+)`)

// pair: `adb pair` (host:pair) with the 6-digit code and the pairing IP:port, then connect.
func (b *bridge) pair(code, host, connect string) (map[string]any, error) {
	if b.isPaused() {
		return nil, oerr("agent_mode_off", "agent mode is off for this phone in Kriya (My account → your phones)")
	}
	code = strings.TrimSpace(strings.ReplaceAll(code, " ", ""))
	host = strings.TrimSpace(host)
	if !reCode.MatchString(code) {
		return nil, oerr("bad_args", "code: the 6-digit Wi-Fi pairing code from Wireless debugging → Pair device with pairing code")
	}
	if !reAddr.MatchString(host) {
		return nil, oerr("bad_args", "host: the IP address & port shown under the pairing code (like 10.0.0.20:37123)")
	}
	if connect != "" && !reAddr.MatchString(connect) {
		return nil, oerr("bad_args", "connect: the IP address & port shown on the Wireless debugging screen")
	}
	if err := b.adbSrv.Ensure(); err != nil {
		return nil, oerr("internal", "adb: %v", err)
	}
	b.connMu.Lock()
	defer b.connMu.Unlock()
	out, err := b.adb.Host("host:pair:"+code+":"+host, 30*time.Second)
	if err != nil {
		return nil, oerr("pair_failed", "pairing failed: %s", errLine(err))
	}
	if !strings.Contains(out, "Successfully paired") {
		return nil, oerr("pair_failed", "pairing failed: %s (check the code and the IP address & port; the code changes each time the dialog opens)", strings.TrimSpace(firstLine(out)))
	}
	ip, _, _ := strings.Cut(host, ":")
	b.mu.Lock()
	b.cfg.Phone.IP = strings.Trim(ip, "[]")
	b.cfg.Phone.Port = 0
	if m := reGuid.FindStringSubmatch(out); m != nil {
		b.cfg.Phone.Guid = m[1]
	}
	b.cfg.Hold = false
	b.mu.Unlock()
	b.saveCfg()
	b.log.Printf("paired with the phone at %s", ip)
	// mDNS announces the connect port within a few seconds of pairing (adb's discovery can take ~15 s).
	var cerr error
	for i := 0; i < 15; i++ {
		if cerr = b.tryConnect(connect); cerr == nil {
			break
		}
		time.Sleep(time.Second)
	}
	if cerr != nil {
		b.setState(stOff, "Paired. Now give the IP address & port shown on the phone's Wireless debugging screen (connect)")
		return map[string]any{"paired": true, "connected": false, "line": b.line}, nil
	}
	return map[string]any{"paired": true, "connected": true, "line": b.line}, nil
}

func (b *bridge) connectOp(addr string) (map[string]any, error) {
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
	if addr != "" {
		// an explicit host: the user asked now, so the LAN back-off is lifted
		b.mu.Lock()
		b.lanBad = nil
		b.mu.Unlock()
	}
	if s := b.connectedSerial(); s != "" {
		if b.device() == nil || b.device().serial != s {
			b.attach(s)
		}
		if addr != "" && s != addr {
			// connected elsewhere (Tailscale): the given host first, then the same port on every known IP, the LAN
			for _, a := range b.candidates(addr) {
				if a == s || (a != addr && isTailscaleAddr(a)) {
					continue
				}
				if err := b.switchTo(a, s); err == nil {
					return map[string]any{"connected": true, "line": b.line}, nil
				}
			}
			b.setState(stConnected, b.connectedLine(s))
			return map[string]any{"connected": true, "line": b.line, "warning": "can't reach " + addr + ": still connected over " + transportOf(s)}, nil
		}
		if transportOf(s) == "tailscale" {
			b.tryLAN(s, true)
		}
		return map[string]any{"connected": true, "line": b.line}, nil
	}
	if b.cfg.Phone.Guid == "" && b.cfg.Phone.IP == "" && addr == "" {
		return nil, oerr("not_paired", "no phone paired yet: pair it first (Wireless debugging → Pair device with pairing code)")
	}
	if err := b.tryConnect(addr); err != nil {
		b.setState(stOff, b.offLine())
		return nil, oerr("unreachable", "%s", b.line)
	}
	return map[string]any{"connected": true, "line": b.line}, nil
}

func (b *bridge) disconnectOp() map[string]any {
	b.connMu.Lock()
	defer b.connMu.Unlock()
	b.mu.Lock()
	b.cfg.Hold = true
	b.mu.Unlock()
	b.saveCfg()
	b.dropDev("disconnected by the user", true)
	b.setState(stHold, "Disconnected (by you). Say \"connect my phone\" or use Connect in the live view")
	return map[string]any{"connected": false, "line": b.line}
}

func (b *bridge) isPaused() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.cfg.Paused
}

// setAgentMode: the switch in Kriya (server message agent_mode). Off drops the adb connection at once.
func (b *bridge) setAgentMode(on bool) {
	b.connMu.Lock()
	defer b.connMu.Unlock()
	b.mu.Lock()
	b.cfg.Paused = !on
	b.mu.Unlock()
	b.saveCfg()
	b.log.Printf("agent mode %s (Kriya)", map[bool]string{true: "on", false: "off"}[on])
	if !on {
		b.dropDev("agent mode was turned off in Kriya", true)
		b.setState(stPaused, "Agent mode is off in Kriya (My account → your phones): the phone is not connected")
	} else {
		b.setState(stConnecting, "Connecting to your phone…")
		b.kick()
	}
}

func (b *bridge) kick() {
	select {
	case b.wake <- struct{}{}:
	default:
	}
}

func errLine(err error) string {
	var ae *adbError
	if errors.As(err, &ae) {
		return firstLine(ae.Msg)
	}
	return firstLine(err.Error())
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// ---------------------------------------------------------------- the launchpad side: PHONE-LINK v1

var bridgeCaps = []string{"ui_dump", "tap", "long_press", "swipe", "gesture", "key", "set_text", "open_app", "open_url", "list_apps", "screenshot", "foreground", "video", "input", "bridge", "pair", "connect", "disconnect", "bridge_status",
	// b15 (pb_drive.go): the batch, the fast UI (u2) and JPEG screenshots, direct routes, power / lock, timings
	"act", "fast_ui", "jpeg", "routes", "close_app", "settings_page", "setting", "hide_keyboard", "power_state", "timings", "open_url_app", "labels", "actions",
	// b23 (pb_ready.go): a tap step with text is found on the screen as it is now; typing waits for the field and reads it back
	"tap_text"}

func (b *bridge) send(m map[string]any) {
	j, _ := json.Marshal(m)
	b.wsMu.Lock()
	ws := b.ws
	b.wsMu.Unlock()
	if ws != nil {
		_ = ws.WriteText(j)
	}
}

// sendStatus: status with agentMode, the screen, the bridge line, plus extra fields; skipped when nothing changed.
func (b *bridge) sendStatus(extra map[string]any) {
	m := map[string]any{"type": "status", "agentMode": b.agentMode()}
	b.mu.Lock()
	m["bridge"] = b.bridgeInfo()
	b.mu.Unlock()
	for k, v := range extra {
		m[k] = v
	}
	j, _ := json.Marshal(m)
	b.mu.Lock()
	same := string(j) == b.lastStatus
	b.lastStatus = string(j)
	b.mu.Unlock()
	if !same {
		b.send(m)
	}
}

func (b *bridge) hello() map[string]any {
	m := map[string]any{"type": "hello", "v": 1, "app": map[string]any{"version": "kriya-phone-bridge " + version, "build": 1}, "agentMode": b.agentMode(), "caps": bridgeCaps}
	if d := b.device(); d != nil {
		m["device"] = d.deviceInfo()
		if s, err := d.screenInfo(false); err == nil {
			m["screen"] = s
		}
	} else {
		m["device"] = map[string]any{"manufacturer": "", "model": "", "android": "", "sdk": 0}
		m["screen"] = map[string]any{}
	}
	b.mu.Lock()
	m["bridge"] = b.bridgeInfo()
	b.mu.Unlock()
	return m
}

// linkLoop: keep the WebSocket to the launchpad, with PHONE-LINK's backoff (1 s … 60 s, ±20 %).
func (b *bridge) linkLoop(ctx context.Context) error {
	backoff := time.Second
	for {
		start := time.Now()
		err := b.session(ctx)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var he *HTTPError
		var ce *CloseError
		if (errors.As(err, &he) && (he.Status == 401 || he.Status == 403 || he.Status == 426)) || (errors.As(err, &ce) && (ce.Code == 4401 || ce.Code == 4403 || ce.Code == 4426)) {
			// Revoked / not allowed / too old: wait for a new config (install again) instead of hammering.
			b.log.Printf("the launchpad refused this bridge (%v): waiting for a new token (kriya-host phone-bridge install)", err)
			b.writeStateLine("refused", "Kriya refused this phone bridge ("+err.Error()+"): set it up again from Settings → Machines")
			if !b.waitConfigChange(ctx) {
				return ctx.Err()
			}
			backoff = time.Second
			continue
		}
		if time.Since(start) > time.Minute {
			backoff = time.Second
		}
		wait := time.Duration(float64(backoff) * (0.8 + 0.4*rand.Float64()))
		b.log.Printf("link: %v; again in %s", err, wait.Round(time.Second))
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
		if backoff < time.Minute {
			backoff *= 2
		}
	}
}

func (b *bridge) writeStateLine(st, line string) {
	b.mu.Lock()
	b.state, b.line = st, line
	b.mu.Unlock()
	b.writeState()
}

func (b *bridge) waitConfigChange(ctx context.Context) bool {
	fi, _ := os.Stat(b.cfgPath)
	for {
		select {
		case <-ctx.Done():
			return false
		case <-time.After(10 * time.Second):
		}
		if n, err := os.Stat(b.cfgPath); err == nil && (fi == nil || n.ModTime() != fi.ModTime()) {
			if c, err := loadBridgeConfig(b.cfgPath); err == nil {
				b.mu.Lock()
				b.cfg.URL, b.cfg.Token = c.URL, c.Token
				b.mu.Unlock()
				return true
			}
		}
	}
}

func (b *bridge) session(ctx context.Context) error {
	b.mu.Lock()
	url, token := strings.TrimRight(b.cfg.URL, "/"), b.cfg.Token
	b.mu.Unlock()
	wsURL := url + "/api/device/phone-link" // wsDial upgrades an http(s) request
	h := http.Header{}
	h.Set("Authorization", "Bearer "+token)
	h.Set("Sec-WebSocket-Protocol", phoneLinkProtocol)
	h.Set("User-Agent", "kriya-phone-bridge/"+version)
	dctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	ws, err := wsDialBuf(dctx, wsURL, h, 256<<10) // answers never wait behind seconds of queued video (pb_video.go)
	cancel()
	if err != nil {
		return err
	}
	sctx, scancel := context.WithCancel(ctx)
	defer scancel()
	go func() { <-sctx.Done(); ws.Close() }()
	b.wsMu.Lock()
	b.ws = ws
	b.wsMu.Unlock()
	b.mu.Lock()
	b.lastStatus = ""
	b.mu.Unlock()
	defer func() {
		b.wsMu.Lock()
		b.ws = nil
		b.wsMu.Unlock()
		b.stopMirror()
	}()
	j, _ := json.Marshal(b.hello())
	if err := ws.WriteText(j); err != nil {
		return err
	}
	go b.pollLoop(sctx)
	for {
		msg, err := ws.ReadText(64 * 1024)
		if err != nil {
			return err
		}
		var m map[string]any
		if json.Unmarshal(msg, &m) != nil {
			continue
		}
		switch m["type"] {
		case "welcome":
			ph, _ := m["phone"].(map[string]any)
			b.mu.Lock()
			b.phone.id, _ = ph["id"].(string)
			b.phone.name, _ = ph["name"].(string)
			b.mu.Unlock()
			b.writeState()
			b.log.Printf("linked to %s as %s (%s)", url, b.phone.id, b.phone.name)
			b.sendStatus(nil)
		case "ping":
			b.send(map[string]any{"type": "pong", "t": m["t"]})
		case "req":
			go b.request(m)
		case "input":
			if ev, ok := m["events"].([]any); ok {
				go b.input(ev)
			}
		case "agent_mode":
			on, _ := m["on"].(bool)
			go b.setAgentMode(on)
		case "awake_on_usb": // pb_awake.go: the launchpad's switch
			on, _ := m["on"].(bool)
			go b.setAwakeOnUSB(on)
		}
	}
}

// pollLoop: status changes the launchpad shows (the app in front, locked, protected screen), at most every 2 s.
func (b *bridge) pollLoop(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(max(2*time.Second, b.pollEvery())):
		}
		d := b.device()
		if d == nil {
			continue
		}
		st := map[string]any{}
		if fg, _, err := d.foreground(); err == nil {
			st["foreground"] = fg
		} else {
			continue // the next adb tick notices a dead connection
		}
		st["locked"] = d.locked()
		if s, err := d.screenInfo(false); err == nil {
			st["screen"] = s
		}
		b.mu.Lock()
		video := b.mir != nil && b.mir.video
		b.mu.Unlock()
		st["video"] = video
		if video {
			st["secure"] = d.secure()
		}
		b.sendStatus(st)
	}
}

func (b *bridge) request(m map[string]any) {
	id := m["id"]
	op, _ := m["op"].(string)
	args, _ := m["args"].(map[string]any)
	if args == nil {
		args = map[string]any{}
	}
	t0 := time.Now()
	res, err := b.do(op, args)
	if err != nil {
		res, err = b.retryOnLAN(op, args, err)
	}
	if err != nil {
		var oe *opError
		code, msg := "internal", err.Error()
		if errors.As(err, &oe) {
			code, msg = oe.Code, oe.Msg
		} else if b.device() == nil {
			code, msg = "agent_mode_off", "the phone is not connected to the bridge"
		}
		b.log.Printf("%s failed: %s (%d ms)", op, code, time.Since(t0).Milliseconds())
		b.send(map[string]any{"type": "res", "id": id, "ok": false, "error": map[string]any{"code": code, "message": firstLine(msg)}})
		return
	}
	if res == nil {
		res = map[string]any{}
	}
	b.send(map[string]any{"type": "res", "id": id, "ok": true, "result": res})
}

func num(v any, d float64) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case string:
		if f, err := strconv.ParseFloat(x, 64); err == nil {
			return f
		}
	}
	return d
}

func str(v any) string { s, _ := v.(string); return s }

// do runs one op. Bridge ops work without a phone; the rest need it.
func (b *bridge) do(op string, a map[string]any) (any, error) {
	switch op {
	case "bridge_status":
		b.mu.Lock()
		defer b.mu.Unlock()
		return map[string]any{"bridge": b.bridgeInfo(), "agentMode": b.dev != nil && !b.cfg.Paused, "paired": b.cfg.Phone.Guid != "" || b.cfg.Phone.IP != "", "transport": b.transport}, nil
	case "pair":
		b.opMu.Lock()
		defer b.opMu.Unlock()
		return b.pair(str(a["code"]), str(a["host"]), str(a["connect"]))
	case "connect":
		b.opMu.Lock()
		defer b.opMu.Unlock()
		return b.connectVia(str(a["host"]), str(a["via"])) // pb_transport.go
	case "disconnect":
		return b.disconnectOp(), nil
	case "video_keyframe":
		b.mu.Lock()
		m := b.mir
		b.mu.Unlock()
		if m != nil && m.video {
			_ = m.resetVideo()
		}
		return map[string]any{}, nil
	case "video_stop":
		b.stopMirror()
		return map[string]any{}, nil
	}
	if r, handled, err := b.awakeOp(op, a); handled { // pb_awake.go
		return r, err
	}
	if r, handled, err := b.transportOp(op, a); handled { // pb_transport.go
		return r, err
	}
	d := b.device()
	if op == "info" {
		info := map[string]any{"agentMode": d != nil, "bridge": b.bridgeInfo()}
		if d == nil {
			return info, nil
		}
		info["device"] = d.deviceInfo()
		if s, err := d.screenInfo(true); err == nil {
			info["screen"] = s
		}
		fg, _, _ := d.foreground()
		info["foreground"] = fg
		info["locked"] = d.locked()
		return info, nil
	}
	if d == nil {
		if b.isPaused() {
			return nil, oerr("agent_mode_off", "agent mode is off for this phone in Kriya (My account → your phones)")
		}
		return nil, oerr("agent_mode_off", "the phone is not connected to the bridge: %s", b.line)
	}
	if op == "video_start" {
		// not behind the agent's ops (an act can take many seconds): scrcpy runs on its own (pb_video.go)
		return b.startVideo(d, a)
	}
	b.opMu.Lock()
	defer b.opMu.Unlock()
	t := &opTiming{Op: op, At: time.Now().UnixMilli()}
	t0 := time.Now()
	defer func() {
		t.Ms = time.Since(t0).Milliseconds()
		if op != "timings" && op != "power_state" {
			b.timings.push(*t)
		}
	}()
	if r, handled, err := b.driveOp(d, op, a, t); handled {
		if m, ok := r.(map[string]any); ok && err == nil {
			m["t"] = t
		}
		return r, err
	}
	switch op {
	case "foreground":
		p, act, err := d.foreground()
		if err != nil {
			return nil, err
		}
		return map[string]any{"pkg": p, "activity": act}, nil
	case "ui_dump":
		v := b.engage(d, a)
		if err := v.awake(t); err != nil {
			return nil, err
		}
		nodes, pkg, err := v.read(t, int(num(a["maxNodes"], 2000)))
		if err != nil {
			return nil, err
		}
		s, _ := d.screenInfo(false)
		if s == nil {
			s = &pbScreen{}
		}
		b.sendStatus(map[string]any{"sensitive": sensitiveScreen(nodes, pkg) != ""})
		return map[string]any{"pkg": pkg, "screen": map[string]any{"w": s.W, "h": s.H}, "nodes": nodes}, nil
	case "tap", "long_press":
		v := b.engage(d, a)
		if err := v.awake(t); err != nil {
			return nil, err
		}
		if err := v.guardInput(t, false); err != nil {
			return nil, err
		}
		x, y := int(num(a["x"], -1)), int(num(a["y"], -1))
		if x < 0 || y < 0 {
			return nil, oerr("bad_args", "x, y: screen pixels")
		}
		hold := 0
		if op == "long_press" {
			hold = int(max(300, min(5000, num(a["ms"], 700))))
		}
		return map[string]any{}, v.tap(t, x, y, hold)
	case "swipe":
		v := b.engage(d, a)
		if err := v.awake(t); err != nil {
			return nil, err
		}
		if err := v.guardInput(t, false); err != nil {
			return nil, err
		}
		return map[string]any{}, v.drag(t, pt{int(num(a["x1"], 0)), int(num(a["y1"], 0))}, pt{int(num(a["x2"], 0)), int(num(a["y2"], 0))}, int(max(50, min(5000, num(a["ms"], 300)))), int(max(0, min(2000, num(a["hold"], 0)))))
	case "gesture":
		v := b.engage(d, a)
		if err := v.awake(t); err != nil {
			return nil, err
		}
		if err := v.guardInput(t, false); err != nil {
			return nil, err
		}
		return b.gesture(d, a)
	case "key":
		k := str(a["key"])
		if _, _, ok := keyCommand(k); !ok {
			return nil, oerr("not_supported", "key %.30s is not supported", k)
		}
		v := b.engage(d, a)
		if k == "enter" || k == "delete" {
			if err := v.awake(t); err != nil {
				return nil, err
			}
			if err := v.guardInput(t, false); err != nil {
				return nil, err
			}
		}
		return map[string]any{}, v.key(t, k)
	case "set_text":
		return b.setText(d, str(a["text"]), str(a["mode"]))
	case "open_app":
		pkg := str(a["pkg"])
		if err := d.openApp(pkg); err != nil {
			return nil, err
		}
		time.Sleep(800 * time.Millisecond)
		fg, _, _ := d.foreground()
		return map[string]any{"foreground": fg}, nil
	case "open_url":
		u := str(a["url"])
		if !regexp.MustCompile(`^market://details\?id=[A-Za-z][\w]*(\.[A-Za-z0-9_]+)+$`).MatchString(u) {
			return nil, oerr("bad_args", "only market://details?id=<package> links")
		}
		_, err := d.sh("am start -a android.intent.action.VIEW -d "+devQuote(u), 15*time.Second)
		return map[string]any{}, err
	case "list_apps":
		apps, err := d.listApps(a["all"] == true)
		if err != nil {
			return nil, err
		}
		return map[string]any{"apps": apps}, nil
	case "screenshot":
		if d.locked() {
			return nil, oerr("locked", "the phone is locked (or its screen is off)")
		}
		return d.screenshot(int(num(a["maxW"], 1080)))
	}
	return nil, oerr("not_supported", "%.30s is not supported", op)
}

func (b *bridge) gesture(d *phoneDev, a map[string]any) (any, error) {
	strokes, _ := a["strokes"].([]any)
	if len(strokes) == 0 || len(strokes) > 10 {
		return nil, oerr("bad_args", "strokes: 1 to 10")
	}
	if len(strokes) > 1 {
		return nil, oerr("not_supported", "multi-finger gestures need the live view's control channel; use one stroke")
	}
	s, _ := strokes[0].(map[string]any)
	pts, _ := s["points"].([]any)
	if len(pts) < 1 || len(pts) > 50 {
		return nil, oerr("bad_args", "points: 1 to 50")
	}
	pt := func(i int) (int, int) {
		p, _ := pts[i].([]any)
		if len(p) < 2 {
			return 0, 0
		}
		return int(num(p[0], 0)), int(num(p[1], 0))
	}
	x1, y1 := pt(0)
	x2, y2 := pt(len(pts) - 1)
	ms := int(max(50, min(10000, num(s["ms"], 300))))
	_, err := d.sh(fmt.Sprintf("input swipe %d %d %d %d %d", x1, y1, x2, y2, ms), 20*time.Second)
	return map[string]any{}, err
}

// setText: into the focused field (PHONE-LINK set_text). Never into a password field (the agent's text; the user
// types those).
func (b *bridge) setText(d *phoneDev, text, mode string) (any, error) {
	t := &opTiming{Op: "set_text"}
	v := b.engage(d, nil)
	if err := v.awake(t); err != nil {
		return nil, err
	}
	if err := v.guardInput(t, true); err != nil {
		return nil, err
	}
	nodes, _, _ := v.fresh(t)
	field := focused(nodes)
	if field == nil {
		return nil, oerr("no_focused_field", "no text field has the focus")
	}
	if mode == "replace" {
		if err := v.selectAllDelete(t); err != nil {
			return nil, err
		}
	}
	if text != "" {
		if err := v.typeText(t, text); err != nil {
			return nil, err
		}
	}
	return map[string]any{"field": map[string]any{"label": firstNonEmpty(field.Hint, field.Desc), "b": field.B}}, nil
}

// ---------------------------------------------------------------- scrcpy: video and the control channel

// control: the running scrcpy session (any kind), else a control-only one that stops after a minute unused.
func (b *bridge) control(d *phoneDev) (*mirror, error) {
	b.mu.Lock()
	m := b.mir
	b.mu.Unlock()
	if m != nil && !m.isClosed() {
		b.touchIdle()
		return m, nil
	}
	m = &mirror{adb: b.adb, serial: d.serial, video: false}
	m.onEnd = func(error) { b.mirrorEnded(m) }
	if err := m.start(); err != nil {
		return nil, oerr("internal", "%v", err)
	}
	b.mu.Lock()
	b.mir = m
	b.mu.Unlock()
	b.touchIdle()
	return m, nil
}

func (b *bridge) touchIdle() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.mirIdle != nil {
		b.mirIdle.Stop()
	}
	m := b.mir
	if m == nil || m.video {
		return
	}
	b.mirIdle = time.AfterFunc(time.Minute, func() {
		b.mu.Lock()
		cur := b.mir
		b.mu.Unlock()
		if cur == m && !m.video {
			b.stopMirror()
		}
	})
}

func (b *bridge) mirrorEnded(m *mirror) {
	b.mu.Lock()
	was := b.mir == m
	if was {
		b.mir = nil
	}
	b.mu.Unlock()
	if was && m.video {
		b.sendStatus(map[string]any{"video": false})
	}
}

func (b *bridge) stopMirror() {
	b.mu.Lock()
	m := b.mir
	b.mir = nil
	b.mu.Unlock()
	if m != nil {
		m.stop(nil)
	}
}

// startVideo: pb_video.go.

// ---------------------------------------------------------------- take-control input (the user, from the live view)

func (b *bridge) input(events []any) {
	for _, e := range events {
		ev, _ := e.(map[string]any)
		if ev == nil {
			continue
		}
		if str(ev["t"]) == "bridge" {
			// the live view's pairing form / Connect / Disconnect: the outcome shows as the bridge line
			go b.bridgeEvent(ev)
			continue
		}
		d := b.device()
		if d == nil {
			continue
		}
		if err := b.inputOne(d, ev); err != nil {
			b.log.Printf("input %s: %v", str(ev["t"]), err)
		}
	}
}

func (b *bridge) bridgeEvent(ev map[string]any) {
	var err error
	switch str(ev["action"]) {
	case "pair":
		b.opMu.Lock()
		_, err = b.pair(str(ev["code"]), str(ev["host"]), str(ev["connect"]))
		b.opMu.Unlock()
	case "connect":
		b.opMu.Lock()
		_, err = b.connectVia(str(ev["host"]), str(ev["via"]))
		b.opMu.Unlock()
	case "disconnect":
		b.disconnectOp()
	}
	if err != nil {
		b.setState(b.state, err.Error())
	}
}

func (b *bridge) inputOne(d *phoneDev, ev map[string]any) error {
	b.mu.Lock()
	m := b.mir
	b.mu.Unlock()
	video := m != nil && m.video && !m.isClosed()
	c01 := func(v any) float64 { return max(0, min(1, num(v, 0))) }
	switch str(ev["t"]) {
	case "touch":
		x, y := c01(ev["x"]), c01(ev["y"])
		act := map[string]byte{"down": 0, "up": 1, "move": 2}
		a, ok := act[str(ev["a"])]
		if !ok {
			return nil
		}
		if video {
			if err := m.touch(a, x, y); err == nil {
				return nil
			}
		}
		// no video: rebuild the stroke and replay it with `input` on up
		b.mu.Lock()
		t := &b.touch
		switch a {
		case 0:
			t.down, t.t0, t.x0, t.y0, t.x, t.y = true, time.Now(), x, y, x, y
			b.mu.Unlock()
			return nil
		case 2:
			t.x, t.y = x, y
			b.mu.Unlock()
			return nil
		}
		if !t.down {
			b.mu.Unlock()
			return nil
		}
		t.down = false
		x0, y0, dur := t.x0, t.y0, time.Since(t.t0)
		b.mu.Unlock()
		s, err := d.screenInfo(false)
		if err != nil {
			return err
		}
		W, H := float64(s.W), float64(s.H)
		if dur < 300*time.Millisecond && abs(x-x0) < 0.02 && abs(y-y0) < 0.02 {
			_, err = d.sh(fmt.Sprintf("input tap %d %d", int(x*W), int(y*H)), 10*time.Second)
		} else {
			_, err = d.sh(fmt.Sprintf("input swipe %d %d %d %d %d", int(x0*W), int(y0*H), int(x*W), int(y*H), max(100, int(dur.Milliseconds()))), 10*time.Second)
		}
		return err
	case "scroll":
		x, y := c01(ev["x"]), c01(ev["y"])
		dx, dy := max(-10, min(10, num(ev["dx"], 0))), max(-10, min(10, num(ev["dy"], 0)))
		if video {
			return m.scroll(x, y, dx, dy)
		}
		s, err := d.screenInfo(false)
		if err != nil {
			return err
		}
		W, H := float64(s.W), float64(s.H)
		_, err = d.sh(fmt.Sprintf("input swipe %d %d %d %d 200", int(x*W), int(y*H), int((x+0.1*sign(dx))*W), int((y+0.1*sign(dy))*H)), 10*time.Second)
		return err
	case "key":
		cmd, code, ok := keyCommand(str(ev["key"]))
		if !ok {
			return nil
		}
		if video && code > 0 {
			return m.key(code)
		}
		_, err := d.sh(cmd, 10*time.Second)
		return err
	case "text":
		t := str(ev["text"])
		if t == "" || len(t) > 2000 {
			return nil
		}
		if arg, ok := inputTextArg(t); ok {
			if video {
				return m.text(t)
			}
			_, err := d.sh("input text "+arg, 20*time.Second)
			return err
		}
		c, err := b.control(d)
		if err != nil {
			return err
		}
		return c.paste(t)
	}
	return nil
}

func abs(f float64) float64 {
	if f < 0 {
		return -f
	}
	return f
}

func sign(f float64) float64 {
	switch {
	case f > 0:
		return 1
	case f < 0:
		return -1
	}
	return 0
}

// ---------------------------------------------------------------- run

func runBridge(cfgPath string) error {
	b, err := newBridge(cfgPath, os.Stderr)
	if err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	// Stopping the service stops its adb server too (the phone's connection goes with it).
	defer b.adbSrv.Stop()
	defer b.stopDrive("the bridge stopped") // u2 and the keep-alive end with the service
	defer b.awakeStop("the bridge stopped") // pb_awake.go
	b.writeState()
	go b.adbLoop(ctx)
	err = b.linkLoop(ctx)
	if ctx.Err() != nil {
		b.log.Printf("stopping")
		return nil
	}
	return err
}
