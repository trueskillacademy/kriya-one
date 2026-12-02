package main

// The fast UI hierarchy: the openatx uiautomator2 server (u2.jar, MIT, host/u2/README.md), rebuilt to bind
// 127.0.0.1 only. The bridge pushes it over the user-paired adb, runs it with app_process (no APK installed), and
// calls its JSON-RPC (POST /jsonrpc/0) through adb's tcp:<port> service: nothing is forwarded and nothing listens on
// this machine. The port is random per session. The server waits for idle 0 ms (upstream sets waitForIdleTimeout 0),
// so animated screens (Blinkit, Zepto) are dumped at once, with visible nodes only and bounds clipped to the screen.
// Before a session is used, the bind address is checked on the phone (/proc/net/tcp*, ss, netstat): if the
// listening socket is not loopback-only, the server is killed and the bridge falls back to `uiautomator dump`.
// Only one UiAutomation connection can exist: while u2 runs, `uiautomator dump` is never called.

import (
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed assets/u2-0.4.1-loopback.jar
var u2Jar []byte

const (
	u2Version = "0.4.1-loopback"
	u2Remote  = "/data/local/tmp/kriya-u2.jar"
	u2Main    = "com.wetest.uia2.Main"
)

// u2Server is one running u2 session on the phone.
type u2Server struct {
	adb    *adbClient
	serial string
	port   int
	jar    []byte // tests give a small stand-in

	proc   net.Conn // the app_process shell stream
	pid    int
	client *http.Client
	id     atomic.Int64

	mu     sync.Mutex
	closed bool
}

var reListen = regexp.MustCompile(`(?m)^\s*\d+:\s+([0-9A-Fa-f]+):([0-9A-Fa-f]{4})\s+[0-9A-Fa-f]+:[0-9A-Fa-f]{4}\s+0A\b`)

// u2BindCheck: does something listen on `port`, and only on loopback? `out` is `cat /proc/net/tcp /proc/net/tcp6;
// ss -ltn; netstat -ltn` from the phone. Unverifiable (no listener seen) counts as not loopback.
func u2BindCheck(out string, port int) (listening, loopbackOnly bool) {
	loopbackOnly = true
	// /proc/net/tcp*: "  1: 0100007F:2328 00000000:0000 0A …" (0A = LISTEN); addresses are little-endian hex
	for _, m := range reListen.FindAllStringSubmatch(out, -1) {
		p, _ := strconv.ParseUint(m[2], 16, 16)
		if int(p) != port {
			continue
		}
		listening = true
		a := strings.ToUpper(m[1])
		switch a {
		case "0100007F", "00000000000000000000000001000000", "0000000000000000FFFF00000100007F":
		default:
			loopbackOnly = false
		}
	}
	// ss / netstat: "LISTEN 0 50 127.0.0.1:27042 0.0.0.0:*" or "tcp 0 0 127.0.0.1:27042 0.0.0.0:* LISTEN"
	suf := ":" + strconv.Itoa(port)
	for _, l := range strings.Split(out, "\n") {
		if !strings.Contains(l, "LISTEN") {
			continue
		}
		for _, f := range strings.Fields(l) {
			if !strings.HasSuffix(f, suf) || strings.HasSuffix(f, "*") {
				continue
			}
			host := strings.TrimSuffix(f, suf)
			listening = true
			switch strings.Trim(host, "[]") {
			case "127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost":
			default:
				loopbackOnly = false
			}
			break
		}
	}
	return listening, listening && loopbackOnly
}

func (u *u2Server) sh(cmd string, t time.Duration) (string, error) {
	b, err := u.adb.Exec(u.serial, cmd, t)
	return string(b), err
}

// start pushes the jar when needed, runs the server on a random port, waits for ping, then checks its bind address.
var reSha256 = regexp.MustCompile(`\b[0-9a-f]{64}\b`)

// u2Same: is the phone's jar (`sha256sum; stat -c %s` output) this one?
func u2Same(out string, jar []byte) bool {
	if m := reSha256.FindString(out); m != "" {
		sum := sha256.Sum256(jar)
		return m == hex.EncodeToString(sum[:])
	}
	for _, l := range strings.Split(out, "\n") {
		if strings.TrimSpace(l) == strconv.Itoa(len(jar)) {
			return true
		}
	}
	return false
}

func (u *u2Server) start() error {
	jar := u.jar
	if jar == nil {
		jar = u2Jar
	}
	// the phone's copy is replaced when its sha256 differs (a rebuilt jar may keep the size); without sha256sum, by size
	have, _ := u.sh("sha256sum "+u2Remote+" 2>/dev/null; stat -c %s "+u2Remote+" 2>/dev/null", 10*time.Second)
	if !u2Same(have, jar) {
		_, _ = u.sh("rm -f "+u2Remote, 10*time.Second)
		if err := u.adb.Push(u.serial, jar, u2Remote, 0o644); err != nil {
			return fmt.Errorf("u2: push: %v", err)
		}
	}
	// Android 14+ refuses to load code from a writable file.
	_, _ = u.sh("chmod 0444 "+u2Remote, 10*time.Second)
	if u.port == 0 {
		u.port = 20000 + rand.Intn(40000)
	}
	proc, err := u.adb.Open(u.serial, fmt.Sprintf("shell:echo pid=$$; CLASSPATH=%s exec app_process / %s -p %d", u2Remote, u2Main, u.port))
	if err != nil {
		return fmt.Errorf("u2: %v", err)
	}
	u.proc = proc
	pidc := make(chan int, 1)
	go func() {
		// the shell's first line is its pid (exec keeps it for app_process); the rest is the server's log
		buf := make([]byte, 4096)
		var acc []byte
		sent := false
		for {
			n, err := proc.Read(buf)
			if !sent {
				acc = append(acc, buf[:n]...)
				if m := regexp.MustCompile(`pid=(\d+)`).FindSubmatch(acc); m != nil {
					p, _ := strconv.Atoi(string(m[1]))
					pidc <- p
					sent = true
				}
			}
			if err != nil {
				if !sent {
					pidc <- 0
				}
				u.mu.Lock()
				u.closed = true
				u.mu.Unlock()
				return
			}
		}
	}()
	select {
	case u.pid = <-pidc:
	case <-time.After(5 * time.Second):
	}
	u.client = &http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return u.adb.Open(u.serial, "tcp:"+strconv.Itoa(u.port))
		},
		MaxIdleConnsPerHost: 2, IdleConnTimeout: 30 * time.Second, DisableCompression: true,
	}}
	var last error = errors.New("no answer")
	for i := 0; i < 60; i++ {
		if u.isClosed() {
			return errors.New("u2: the server ended at start")
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		var pong string
		last = u.callCtx(ctx, "ping", &pong)
		cancel()
		if last == nil && pong == "pong" {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if last != nil {
		u.stop()
		return fmt.Errorf("u2 did not start: %v", last)
	}
	out, _ := u.sh("cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; ss -ltn 2>/dev/null; netstat -ltn 2>/dev/null", 10*time.Second)
	if _, ok := u2BindCheck(out, u.port); !ok {
		u.stop()
		return errors.New("u2: refused: its port is not bound to loopback only (or that can't be checked)")
	}
	return nil
}

func (u *u2Server) isClosed() bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.closed
}

type rpcErr struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data"`
}

func (u *u2Server) call(method string, out any, params ...any) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return u.callCtx(ctx, method, out, params...)
}

// u2Request is the JSON-RPC body (golden-tested: the server's jsonrpc4j wants exactly this shape).
func u2Request(id int64, method string, params []any) []byte {
	if params == nil {
		params = []any{}
	}
	b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	return b
}

func (u *u2Server) callCtx(ctx context.Context, method string, out any, params ...any) error {
	body := u2Request(u.id.Add(1), method, params)
	req, _ := http.NewRequestWithContext(ctx, "POST", "http://127.0.0.1/jsonrpc/0", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept-Encoding", "") // nanohttpd's gzip leaks
	res, err := u.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		return err
	}
	var r struct {
		Result json.RawMessage `json:"result"`
		Error  *rpcErr         `json:"error"`
	}
	if err := json.Unmarshal(b, &r); err != nil {
		return fmt.Errorf("u2 %s: HTTP %d: %.80s", method, res.StatusCode, b)
	}
	if r.Error != nil {
		return fmt.Errorf("u2 %s: %s", method, firstLine(r.Error.Message))
	}
	if out != nil {
		return json.Unmarshal(r.Result, out)
	}
	return nil
}

// hierarchy: every window's visible nodes (compressed=false keeps unlabelled icons), no idle wait.
func (u *u2Server) hierarchy() ([]byte, error) {
	var x string
	if err := u.call("dumpWindowHierarchy", &x, false, 50, false); err != nil {
		return nil, err
	}
	if !strings.Contains(x, "<hierarchy") {
		return nil, errors.New("u2: no hierarchy")
	}
	return []byte(x), nil
}

// screenshot: a JPEG at `scale` of the screen.
func (u *u2Server) screenshot(scale float64, quality int) ([]byte, error) {
	var s string
	if err := u.call("takeScreenshot", &s, scale, quality); err != nil {
		return nil, err
	}
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil || len(b) < 3 || b[0] != 0xff || b[1] != 0xd8 {
		return nil, errors.New("u2: the screenshot is not a JPEG")
	}
	return b, nil
}

// stop kills the server (its pid, then the stream): nothing of it keeps running on the phone.
func (u *u2Server) stop() {
	u.mu.Lock()
	u.closed = true
	u.mu.Unlock()
	if u.pid > 0 {
		_, _ = u.sh(fmt.Sprintf("kill %d 2>/dev/null", u.pid), 5*time.Second)
	} else {
		_, _ = u.sh("pkill -f "+u2Main+" 2>/dev/null", 5*time.Second)
	}
	if u.proc != nil {
		u.proc.Close()
	}
	if u.client != nil {
		u.client.CloseIdleConnections()
	}
}
