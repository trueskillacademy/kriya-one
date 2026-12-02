package main

// The phone bridge's adb: a client of the adb server's smart-socket protocol (127.0.0.1:<port>), and the adb server
// itself, a child process of the bridge (`adb -P <port> nodaemon server`) with its own port so it never touches
// another adb server on the machine. The adb server holds the ONE persistent (TLS) connection to the phone over
// Wireless debugging; every service below (exec:, sync:, localabstract:) is multiplexed over it. Pairing (SPAKE2 +
// TLS) is the adb server's job too: host:pair. Its keys stay in <adbHome>/.android, on this machine only.
// Protocol: https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/SERVICES.TXT

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// adbClient talks to one adb server.
type adbClient struct {
	Addr    string // 127.0.0.1:5047
	Timeout time.Duration
}

func (a *adbClient) dial() (net.Conn, error) {
	t := a.Timeout
	if t == 0 {
		t = 5 * time.Second
	}
	return net.DialTimeout("tcp", a.Addr, t)
}

func adbWrite(c net.Conn, req string) error {
	_, err := fmt.Fprintf(c, "%04x%s", len(req), req)
	return err
}

// adbStatus reads OKAY, or FAIL + its message as an error.
func adbStatus(r io.Reader) error {
	var st [4]byte
	if _, err := io.ReadFull(r, st[:]); err != nil {
		return fmt.Errorf("adb server: %w", err)
	}
	switch string(st[:]) {
	case "OKAY":
		return nil
	case "FAIL":
		msg, err := adbLenString(r)
		if err != nil {
			return errors.New("adb: failed")
		}
		return &adbError{msg}
	}
	return fmt.Errorf("adb server: unexpected %q", st[:])
}

type adbError struct{ Msg string }

func (e *adbError) Error() string { return "adb: " + e.Msg }

func adbLenString(r io.Reader) (string, error) {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return "", err
	}
	n, err := strconv.ParseUint(string(h[:]), 16, 32)
	if err != nil {
		return "", err
	}
	b := make([]byte, n)
	_, err = io.ReadFull(r, b)
	return string(b), err
}

// Host runs a host: request that answers OKAY + a length-prefixed string (version, devices-l, connect, pair, mdns…).
func (a *adbClient) Host(req string, timeout time.Duration) (string, error) {
	c, err := a.dial()
	if err != nil {
		return "", err
	}
	defer c.Close()
	if timeout > 0 {
		_ = c.SetDeadline(time.Now().Add(timeout))
	}
	if err := adbWrite(c, req); err != nil {
		return "", err
	}
	if err := adbStatus(c); err != nil {
		return "", err
	}
	return adbLenString(c)
}

// Open opens a device service on the transport `serial` ("exec:ls", "sync:", "localabstract:scrcpy_…"): a raw stream.
func (a *adbClient) Open(serial, service string) (net.Conn, error) {
	c, err := a.dial()
	if err != nil {
		return nil, err
	}
	_ = c.SetDeadline(time.Now().Add(10 * time.Second))
	if err := adbWrite(c, "host:transport:"+serial); err != nil {
		c.Close()
		return nil, err
	}
	if err := adbStatus(c); err != nil {
		c.Close()
		return nil, err
	}
	if err := adbWrite(c, service); err != nil {
		c.Close()
		return nil, err
	}
	if err := adbStatus(c); err != nil {
		c.Close()
		return nil, err
	}
	_ = c.SetDeadline(time.Time{})
	return c, nil
}

// Exec runs a command (exec: is binary safe: screencap -p) and returns its output.
func (a *adbClient) Exec(serial, cmd string, timeout time.Duration) ([]byte, error) {
	c, err := a.Open(serial, "exec:"+cmd)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	if timeout == 0 {
		timeout = 60 * time.Second
	}
	_ = c.SetDeadline(time.Now().Add(timeout))
	out, err := io.ReadAll(c)
	if err != nil && !errors.Is(err, io.EOF) {
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			return out, fmt.Errorf("adb: timed out: %.60s", cmd)
		}
		return out, err
	}
	return out, nil
}

// Push writes bytes to a file on the device (sync: SEND path,mode / DATA* / DONE mtime → OKAY|FAIL).
func (a *adbClient) Push(serial string, data []byte, remote string, mode os.FileMode) error {
	c, err := a.Open(serial, "sync:")
	if err != nil {
		return err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(60 * time.Second))
	req := func(id string, payload []byte) []byte {
		b := make([]byte, 8+len(payload))
		copy(b, id)
		binary.LittleEndian.PutUint32(b[4:], uint32(len(payload)))
		copy(b[8:], payload)
		return b
	}
	w := bufio.NewWriter(c)
	_, _ = w.Write(req("SEND", []byte(fmt.Sprintf("%s,%d", remote, 0o100000|int(mode)))))
	for i := 0; i < len(data); i += 64 * 1024 {
		_, _ = w.Write(req("DATA", data[i:min(i+64*1024, len(data))]))
	}
	done := make([]byte, 8)
	copy(done, "DONE")
	binary.LittleEndian.PutUint32(done[4:], uint32(time.Now().Unix()))
	_, _ = w.Write(done)
	if err := w.Flush(); err != nil {
		return err
	}
	var h [8]byte
	if _, err := io.ReadFull(c, h[:]); err != nil {
		return err
	}
	if string(h[:4]) == "FAIL" {
		msg := make([]byte, binary.LittleEndian.Uint32(h[4:]))
		_, _ = io.ReadFull(c, msg)
		return fmt.Errorf("adb push: %s", msg)
	}
	if string(h[:4]) != "OKAY" {
		return fmt.Errorf("adb push: unexpected %q", h[:4])
	}
	_, _ = c.Write(req("QUIT", nil))
	return nil
}

// adbDevice is one row of host:devices-l.
type adbDevice struct {
	Serial string
	State  string // device, offline, unauthorized, …
	Model  string
}

func parseDevices(s string) []adbDevice {
	var out []adbDevice
	for _, l := range strings.Split(s, "\n") {
		f := strings.Fields(l)
		if len(f) < 2 {
			continue
		}
		d := adbDevice{Serial: f[0], State: f[1]}
		for _, kv := range f[2:] {
			if strings.HasPrefix(kv, "model:") {
				d.Model = strings.TrimPrefix(kv, "model:")
			}
		}
		out = append(out, d)
	}
	return out
}

// mdnsService is one row of host:mdns:services: "adb-<guid>\t_adb-tls-connect._tcp\t10.0.0.20:37123".
type mdnsService struct {
	Name, Type, Addr string
}

func parseMdns(s string) []mdnsService {
	var out []mdnsService
	for _, l := range strings.Split(s, "\n") {
		f := strings.Split(strings.TrimSpace(l), "\t")
		if len(f) < 3 {
			f = strings.Fields(l)
		}
		// a row without a usable address (0.0.0.0, ::, none: Android announces that while the phone has no route to
		// this network, e.g. right after Tailscale is turned off) is not a place to connect to
		if len(f) >= 3 && usableAddr(f[2]) {
			out = append(out, mdnsService{Name: f[0], Type: strings.TrimSuffix(f[1], "."), Addr: f[2]})
		}
	}
	return out
}

// usableAddr: an ip:port (or ip) whose IP is set and not unspecified (0.0.0.0, ::).
func usableAddr(a string) bool {
	h := a
	if i := strings.LastIndex(a, ":"); i >= 0 && (strings.HasPrefix(a, "[") || strings.Count(a, ":") == 1) {
		h = a[:i]
	}
	h = strings.Trim(h, "[]")
	if h == "" {
		return false
	}
	if ip := net.ParseIP(h); ip != nil {
		return !ip.IsUnspecified()
	}
	return true // a host name
}

// ---------------------------------------------------------------- the adb server process

// adbServer keeps `adb -P <port> nodaemon server` running as a child of the bridge.
type adbServer struct {
	Bin  string // the adb binary
	Port int
	Home string // HOME for adb: its keys are in <Home>/.android
	Log  io.Writer

	mu   sync.Mutex
	cmd  *exec.Cmd
	quit bool
}

func (s *adbServer) client() *adbClient {
	return &adbClient{Addr: "127.0.0.1:" + strconv.Itoa(s.Port)}
}

// Ensure starts the server unless one answers on the port; it returns when host:version answers.
func (s *adbServer) Ensure() error {
	c := s.client()
	if _, err := c.Host("host:version", 2*time.Second); err == nil {
		return nil
	}
	s.mu.Lock()
	if s.cmd == nil || s.cmd.ProcessState != nil {
		if s.Bin == "" {
			s.mu.Unlock()
			return errors.New("no adb binary (kriya-host phone-bridge install fetches it; or set \"adb\" in the bridge config)")
		}
		cmd := exec.Command(s.Bin, "-P", strconv.Itoa(s.Port), "nodaemon", "server")
		env := []string{}
		for _, e := range os.Environ() {
			if !strings.HasPrefix(e, "HOME=") && !strings.HasPrefix(e, "ANDROID_ADB_SERVER_PORT=") && !strings.HasPrefix(e, "ADB_MDNS_AUTO_CONNECT=") {
				env = append(env, e)
			}
		}
		if s.Home != "" {
			_ = os.MkdirAll(filepath.Join(s.Home, ".android"), 0o700)
			env = append(env, "HOME="+s.Home)
		} else {
			env = append(env, "HOME="+home())
		}
		// mDNS discovery stays on (the bridge reads host:mdns:services), but adb never connects by itself: "0" turns its
		// auto-connect off. Reconnecting is the bridge's job (adbTick → tryConnect), so a disconnect by the user (Hold) or
		// agent mode off (Paused) sticks; with auto-connect on, adb brought the phone back within seconds.
		cmd.Env = append(env, "ADB_MDNS_AUTO_CONNECT=0")
		if s.Log != nil {
			cmd.Stdout, cmd.Stderr = s.Log, s.Log
		}
		if err := cmd.Start(); err != nil {
			s.mu.Unlock()
			return fmt.Errorf("can't start adb: %v", err)
		}
		s.cmd = cmd
		go func() { _ = cmd.Wait() }()
	}
	s.mu.Unlock()
	for i := 0; i < 50; i++ {
		if _, err := c.Host("host:version", time.Second); err == nil {
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return errors.New("the adb server did not start")
}

func (s *adbServer) Stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.quit = true
	if s.cmd != nil && s.cmd.Process != nil && s.cmd.ProcessState == nil {
		_, _ = s.client().Host("host:kill", time.Second)
		time.Sleep(100 * time.Millisecond)
		_ = s.cmd.Process.Kill()
	}
}

// shq quotes for the device's sh (also used by ops.go for the local shell).
func devQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
