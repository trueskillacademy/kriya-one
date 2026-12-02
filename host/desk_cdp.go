package main

// Kriya's own Chrome on the desk (item 87): when the agent opens Chrome (or Chromium, Edge, Brave), Kriya Host
// starts it with its own profile (~/.kriya-host/desktop/chrome-profile; a snap's own folder for a snap browser),
// accessibility on, and remote debugging on 127.0.0.1 only (a port Chrome picks: DevToolsActivePort). Pages there
// are driven through CDP like the web-browser tool's: numbered DOM elements, exact clicks (desk_web.go). Only this
// instance: the user's own Chrome (their profile) is never debugged. A port reachable from anywhere but the loopback
// is refused. Opening it again while it runs starts nothing: a url opens in a new tab.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type kriyaChrome struct {
	Port    int    `json:"port"`
	Profile string `json:"profile"`
	App     string `json:"app"`
	Started int64  `json:"started"`
}

func chromeStatePath() string { return filepath.Join(deskDir(), "chrome.json") }

// chromeProfileFor: the profile folder for this browser (a snap reaches only its own folder under ~/snap).
func chromeProfileFor(argv0 string) string {
	if strings.HasPrefix(argv0, "/snap/bin/") {
		return filepath.Join(home(), "snap", filepath.Base(argv0), "common", "kriya-profile")
	}
	return filepath.Join(deskDir(), "chrome-profile")
}

func chromeArgs(profile string) []string {
	return []string{"--user-data-dir=" + profile, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--force-renderer-accessibility", "--no-first-run", "--no-default-browser-check"}
}

var cdpHTTP = &http.Client{Timeout: 3 * time.Second}

func (c *kriyaChrome) base() string { return "http://127.0.0.1:" + strconv.Itoa(c.Port) }

func (c *kriyaChrome) getJSON(method, path string, out any) error {
	req, err := http.NewRequest(method, c.base()+path, nil)
	if err != nil {
		return err
	}
	resp, err := cdpHTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode != 200 {
		return fmt.Errorf("CDP %s: HTTP %d", path, resp.StatusCode)
	}
	return json.Unmarshal(b, out)
}

// chromeAlive: Kriya's Chrome when it runs (its debugging port answers), else nil.
func (d *deskCtl) chromeAlive() *kriyaChrome {
	b, err := os.ReadFile(chromeStatePath())
	if err != nil {
		return nil
	}
	var c kriyaChrome
	if json.Unmarshal(b, &c) != nil || c.Port <= 0 {
		return nil
	}
	var v map[string]any
	if c.getJSON("GET", "/json/version", &v) != nil || v["Browser"] == nil {
		return nil
	}
	return &c
}

// readDevToolsPort: the port Chrome wrote in its profile (first line of DevToolsActivePort).
func readDevToolsPort(profile string) int {
	b, err := os.ReadFile(filepath.Join(profile, "DevToolsActivePort"))
	if err != nil {
		return 0
	}
	n, _ := strconv.Atoi(strings.TrimSpace(strings.SplitN(string(b), "\n", 2)[0]))
	return n
}

// loopbackOnly: the port must not answer on any of this machine's other addresses.
func loopbackOnly(port int) error {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	for _, a := range addrs {
		ipn, ok := a.(*net.IPNet)
		if !ok || ipn.IP.IsLoopback() || ipn.IP.IsLinkLocalUnicast() {
			continue
		}
		c, err := net.DialTimeout("tcp", net.JoinHostPort(ipn.IP.String(), strconv.Itoa(port)), 300*time.Millisecond)
		if err == nil {
			c.Close()
			return fmt.Errorf("Chrome's debugging port %d answers on %s, not only on 127.0.0.1", port, ipn.IP)
		}
	}
	return nil
}

func (d *deskCtl) openKriyaChrome(e appEntry, link string) (map[string]any, error) {
	if c := d.chromeAlive(); c != nil {
		if link != "" {
			if err := d.preflight("opening " + link); err != nil {
				return nil, err
			}
			var t map[string]any
			if err := c.getJSON("PUT", "/json/new?"+url.QueryEscape(link), &t); err != nil {
				return nil, fmt.Errorf("a new tab in Kriya's Chrome: %v", err)
			}
		}
		return map[string]any{"opened": e.Name, "id": e.ID, "already": true, "web": true}, nil
	}
	if err := d.preflight("opening " + e.Name); err != nil {
		return nil, err
	}
	argv, err := execArgv(e, "", nil)
	if err != nil {
		return nil, &codedErr{"no_app", err.Error()}
	}
	profile := chromeProfileFor(argv[0])
	if err := os.MkdirAll(profile, 0o700); err != nil {
		return nil, err
	}
	_ = os.Remove(filepath.Join(profile, "DevToolsActivePort"))
	argv, _ = execArgv(e, link, chromeArgs(profile))
	before, _ := d.windowList()
	l, err := d.launcher.launch(e.ID, argv, a11yEnv, d.now())
	if err != nil {
		return nil, err
	}
	d.mark("launch")
	deadline := time.Now().Add(d.openWait)
	c := &kriyaChrome{Profile: profile, App: e.ID, Started: d.now().UnixMilli()}
	for {
		if c.Port = readDevToolsPort(profile); c.Port > 0 {
			var v map[string]any
			if c.getJSON("GET", "/json/version", &v) == nil {
				break
			}
		}
		if st := d.launcher.state(l); strings.HasPrefix(st, "failed") {
			d.launcher.forget(l)
			return nil, &codedErr{"not_started", fmt.Sprintf("%s did not start (%s)", e.Name, st)}
		}
		if time.Now().After(deadline) {
			return nil, &codedErr{"no_window", fmt.Sprintf("%s was started but did not come up in %ds: don't open it again, check with desktop_windows in a moment", e.Name, int(d.openWait.Seconds()))}
		}
		time.Sleep(d.pollEvery)
	}
	d.mark("cdp")
	if err := loopbackOnly(c.Port); err != nil {
		return nil, &codedErr{"cdp_exposed", err.Error() + ": not used. Close that Chrome window"}
	}
	b, _ := json.Marshal(c)
	if err := os.WriteFile(chromeStatePath(), b, 0o600); err != nil {
		return nil, err
	}
	out := map[string]any{"opened": e.Name, "id": e.ID, "web": true, "how": l.How}
	// its window, briefly (CDP answering is what counts)
	short := d.openWait / 4
	if short > 5*time.Second {
		short = 5 * time.Second
	}
	if w, _ := d.waitWindow(e, before, l, short); w != nil {
		out["window"] = w.Title
	}
	return out, nil
}

// ---------------------------------------------------------------- CDP

type cdpTarget struct {
	ID    string `json:"id"`
	Type  string `json:"type"`
	Title string `json:"title"`
	URL   string `json:"url"`
	WS    string `json:"webSocketDebuggerUrl"`
}

// pages: the tabs, the most recently used first (Chrome's order).
func (c *kriyaChrome) pages() ([]cdpTarget, error) {
	var ts []cdpTarget
	if err := c.getJSON("GET", "/json/list", &ts); err != nil {
		return nil, err
	}
	var out []cdpTarget
	for _, t := range ts {
		if t.Type == "page" && !strings.HasPrefix(t.URL, "devtools://") {
			out = append(out, t)
		}
	}
	return out, nil
}

type cdpSession struct {
	ws  *wsConn
	seq int
}

func (c *kriyaChrome) attach(t cdpTarget) (*cdpSession, error) {
	u := t.WS
	if u == "" {
		u = "ws://127.0.0.1:" + strconv.Itoa(c.Port) + "/devtools/page/" + t.ID
	}
	pu, err := url.Parse(u)
	if err != nil || (pu.Hostname() != "127.0.0.1" && pu.Hostname() != "localhost") {
		return nil, fmt.Errorf("CDP: not a loopback address")
	}
	pu.Scheme = "http"
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, err := wsDial(ctx, pu.String(), nil)
	if err != nil {
		return nil, fmt.Errorf("CDP: %v", err)
	}
	return &cdpSession{ws: ws}, nil
}

func (s *cdpSession) close() { _ = s.ws.Close() }

// call: one CDP method; events in between are skipped.
func (s *cdpSession) call(method string, params map[string]any, timeout time.Duration) (map[string]any, error) {
	s.seq++
	id := s.seq
	b, _ := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
	if err := s.ws.WriteText(b); err != nil {
		return nil, err
	}
	type reply struct {
		res map[string]any
		err error
	}
	ch := make(chan reply, 1)
	go func() {
		for {
			m, err := s.ws.ReadText(32 << 20)
			if err != nil {
				ch <- reply{nil, err}
				return
			}
			var r struct {
				ID     int            `json:"id"`
				Result map[string]any `json:"result"`
				Error  *struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(m, &r) != nil || r.ID != id {
				continue
			}
			if r.Error != nil {
				ch <- reply{nil, fmt.Errorf("CDP %s: %s", method, r.Error.Message)}
				return
			}
			ch <- reply{r.Result, nil}
			return
		}
	}()
	select {
	case r := <-ch:
		return r.res, r.err
	case <-time.After(timeout):
		s.close()
		return nil, fmt.Errorf("CDP %s: no answer within %s", method, timeout)
	}
}

// eval: a fixed script of desk_web.json applied to o; its value.
func (s *cdpSession) eval(fn string, o map[string]any) (map[string]any, error) {
	arg, _ := json.Marshal(o)
	r, err := s.call("Runtime.evaluate", map[string]any{"expression": fn + "(" + string(arg) + ")", "returnByValue": true, "awaitPromise": true}, 15*time.Second)
	if err != nil {
		return nil, err
	}
	if ex, ok := r["exceptionDetails"].(map[string]any); ok {
		return nil, fmt.Errorf("the page's script failed: %v", trunc(fmt.Sprint(ex["text"]), 120))
	}
	res, _ := r["result"].(map[string]any)
	v, _ := res["value"].(map[string]any)
	if v == nil {
		return nil, fmt.Errorf("the page's script gave nothing")
	}
	return v, nil
}
