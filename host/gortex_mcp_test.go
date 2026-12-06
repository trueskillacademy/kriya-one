//go:build !windows

package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// kriya-host gortex-mcp (gortex_mcp.go) in front of the fake `gortex mcp` (gortex_test.go): with the daemon down or
// slow the client gets a clear answer at once; with it up every call goes through.

type mcpClient struct {
	t     *testing.T
	w     *io.PipeWriter
	mu    sync.Mutex
	got   []map[string]any
	notes []map[string]any
	done  chan int
}

// startProxy runs the proxy in this process (its stdin and stdout pipes), in the folder cwd.
func startProxy(t *testing.T, cwd string) *mcpClient {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	c := &mcpClient{t: t, w: inW, done: make(chan int, 1)}
	go func() { c.done <- gortexProxy(inR, outW, cwd); outW.Close() }()
	go func() {
		sc := bufio.NewScanner(outR)
		sc.Buffer(make([]byte, 1<<20), 16<<20)
		for sc.Scan() {
			var m map[string]any
			if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
				t.Errorf("not JSON on stdout: %q", sc.Text())
				continue
			}
			c.mu.Lock()
			if _, ok := m["id"]; ok {
				c.got = append(c.got, m)
			} else {
				c.notes = append(c.notes, m)
			}
			c.mu.Unlock()
		}
	}()
	t.Cleanup(func() {
		inW.Close()
		select {
		case <-c.done:
		case <-time.After(5 * time.Second):
			t.Error("the proxy didn't end with its stdin")
		}
	})
	return c
}

func (c *mcpClient) send(m map[string]any) {
	m["jsonrpc"] = "2.0"
	b, _ := json.Marshal(m)
	if _, err := c.w.Write(append(b, '\n')); err != nil {
		c.t.Fatal(err)
	}
}

func (c *mcpClient) next(id float64, within time.Duration) map[string]any {
	c.t.Helper()
	until := time.Now().Add(within)
	for time.Now().Before(until) {
		c.mu.Lock()
		for i, m := range c.got {
			if m["id"] == id {
				c.got = append(c.got[:i], c.got[i+1:]...)
				c.mu.Unlock()
				return m
			}
		}
		c.mu.Unlock()
		time.Sleep(10 * time.Millisecond)
	}
	c.t.Fatalf("no answer to %v in %s", id, within)
	return nil
}

// timedCall sends a request and returns its answer and how long it took.
func (c *mcpClient) timedCall(id float64, method string, params any, within time.Duration) (map[string]any, time.Duration) {
	c.t.Helper()
	start := time.Now()
	m := map[string]any{"id": id, "method": method}
	if params != nil {
		m["params"] = params
	}
	c.send(m)
	r := c.next(id, within)
	return r, time.Since(start)
}

func callText(t *testing.T, r map[string]any) (string, bool) {
	t.Helper()
	res, ok := r["result"].(map[string]any)
	if !ok {
		t.Fatalf("no result: %v", r)
	}
	content := res["content"].([]any)
	return content[0].(map[string]any)["text"].(string), res["isError"] == true
}

var mcpInit = map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "test", "version": "1"}}

// fakeDaemon: the daemon's socket, accepting (up) or gone (down).
type fakeDaemon struct{ ln net.Listener }

func (d *fakeDaemon) up(t *testing.T) {
	t.Helper()
	sock := gortexSock()
	_ = os.MkdirAll(filepath.Dir(sock), 0o755)
	_ = os.Remove(sock)
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	d.ln = ln
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()
	t.Cleanup(d.down)
}

func (d *fakeDaemon) down() {
	if d.ln != nil {
		d.ln.Close()
		d.ln = nil
	}
}

func mcpHost(t *testing.T) (*Config, string) {
	t.Helper()
	c := gortexHost(t)
	installFakeGortex(t)
	if err := os.MkdirAll(filepath.Join(gortexHome(), ".gortex", "cache"), 0o755); err != nil {
		t.Fatal(err)
	}
	job := filepath.Join(c.Root, "job")
	_ = os.MkdirAll(job, 0o755)
	return c, job
}

func TestGortexMCPNoDaemon(t *testing.T) {
	_, job := mcpHost(t)
	writeTok(t, filepath.Join(gortexHome(), "kriya-state.json"), fmt.Sprintf(`{"state":"starting","since":%d}`, time.Now().Add(-5*time.Second).UnixMilli()), 0o600)
	x := startProxy(t, job)
	r, took := x.timedCall(1, "initialize", mcpInit, 2*time.Second)
	res := r["result"].(map[string]any)
	if res["serverInfo"].(map[string]any)["name"] != "code-graph" || res["protocolVersion"] != "2025-06-18" || took > 2*time.Second {
		t.Fatal(r, took)
	}
	x.send(map[string]any{"method": "notifications/initialized"})
	r, _ = x.timedCall(2, "tools/list", nil, 2*time.Second)
	if b, _ := json.Marshal(r["result"]); !strings.Contains(string(b), `"name":"code_graph_status"`) {
		t.Fatal(string(b))
	}
	r, took = x.timedCall(3, "tools/call", map[string]any{"name": "explore", "arguments": map[string]any{}}, 2*time.Second)
	if txt, isErr := callText(t, r); !isErr || !strings.Contains(txt, "warming up (started 5 s ago)") || !strings.Contains(txt, "Read/Grep") {
		t.Fatal(txt, isErr)
	}
	if took > 2*time.Second {
		t.Fatalf("the call took %s", took)
	}
	if _, err := os.Stat(filepath.Join(gortexHome(), "kriya-want")); err != nil {
		t.Fatal("it didn't ask the supervisor to start gortex")
	}
	r, _ = x.timedCall(4, "tools/call", map[string]any{"name": "code_graph_status"}, 2*time.Second)
	if txt, isErr := callText(t, r); !isErr || !strings.Contains(txt, "warming up") {
		t.Fatal(txt)
	}
	if r, _ = x.timedCall(5, "ping", nil, time.Second); fmt.Sprint(r["result"]) != "map[]" {
		t.Fatal(r)
	}
	if r, _ = x.timedCall(6, "sampling/whatever", nil, time.Second); r["error"].(map[string]any)["code"] != -32601.0 {
		t.Fatal(r)
	}
	if r, _ = x.timedCall(7, "resources/list", nil, time.Second); fmt.Sprint(r["result"]) != "map[resources:[]]" {
		t.Fatal(r)
	}
}

func TestGortexMCPComesUp(t *testing.T) {
	_, job := mcpHost(t)
	var d fakeDaemon
	x := startProxy(t, job)
	x.timedCall(1, "initialize", mcpInit, 2*time.Second)
	x.send(map[string]any{"method": "notifications/initialized"})
	x.timedCall(2, "tools/list", nil, 2*time.Second)
	d.up(t)
	r, _ := x.timedCall(3, "tools/call", map[string]any{"name": "explore", "arguments": map[string]any{}}, 10*time.Second)
	if txt, isErr := callText(t, r); isErr || !strings.HasPrefix(txt, "answer from gortex: explore") {
		t.Fatal(txt)
	}
	x.mu.Lock()
	notes := fmt.Sprint(x.notes)
	x.mu.Unlock()
	if !strings.Contains(notes, "notifications/tools/list_changed") {
		t.Fatal("the client wasn't told its tools changed:", notes)
	}
	r, _ = x.timedCall(4, "tools/list", nil, 5*time.Second)
	if b, _ := json.Marshal(r["result"]); !strings.Contains(string(b), `"explore"`) || strings.Contains(string(b), "code_graph_status") {
		t.Fatal(string(b))
	}
	if _, err := os.Stat(filepath.Join(gortexHome(), "kriya-tools.json")); err != nil {
		t.Fatal("the list isn't cached")
	}
	// The next session that starts with gortex down gets the cached list (and the status tool).
	d.down()
	y := startProxy(t, job)
	y.timedCall(1, "initialize", mcpInit, 2*time.Second)
	r, _ = y.timedCall(2, "tools/list", nil, 2*time.Second)
	if b, _ := json.Marshal(r["result"]); !strings.Contains(string(b), `"search_symbols"`) || !strings.Contains(string(b), "code_graph_status") {
		t.Fatal(string(b))
	}
}

func TestGortexMCPForwardSlowAndDying(t *testing.T) {
	_, job := mcpHost(t)
	var d fakeDaemon
	d.up(t)
	t.Setenv("KRIYA_GORTEX_CALL_TIMEOUT_MS", "700")
	x := startProxy(t, job)
	r, _ := x.timedCall(1, "initialize", mcpInit, 10*time.Second)
	if r["result"].(map[string]any)["serverInfo"].(map[string]any)["name"] != "gortex" {
		t.Fatal(r)
	}
	x.send(map[string]any{"method": "notifications/initialized"})
	r, _ = x.timedCall(2, "tools/call", map[string]any{"name": "search_symbols", "arguments": map[string]any{}}, 5*time.Second)
	if txt, _ := callText(t, r); !strings.HasPrefix(txt, "answer from gortex: search_symbols") {
		t.Fatal(txt)
	}
	r, took := x.timedCall(3, "tools/call", map[string]any{"name": "hang"}, 5*time.Second)
	if txt, isErr := callText(t, r); !isErr || !strings.Contains(txt, "slow (no answer in 1 s)") {
		t.Fatal(txt)
	}
	if took < 600*time.Millisecond || took > 3*time.Second {
		t.Fatal(took)
	}
	// A call in flight when gortex dies: answered at once.
	t.Setenv("KRIYA_GORTEX_CALL_TIMEOUT_MS", "30000")
	y := startProxy(t, job)
	y.timedCall(1, "initialize", mcpInit, 10*time.Second)
	r, took = y.timedCall(2, "tools/call", map[string]any{"name": "die"}, 5*time.Second)
	if _, isErr := callText(t, r); !isErr || took > 2*time.Second {
		t.Fatal(r, took)
	}
	// The daemon gone too: the next call says why within a few seconds, and the proxy lives on.
	d.down()
	writeTok(t, filepath.Join(gortexHome(), "kriya-state.json"), fmt.Sprintf(`{"state":"backoff","note":"it stopped (exit 137)","nextTryAt":%d}`, time.Now().Add(30*time.Second).UnixMilli()), 0o600)
	r, took = y.timedCall(3, "tools/call", map[string]any{"name": "explore"}, 3*time.Second)
	if txt, isErr := callText(t, r); !isErr || !strings.Contains(txt, "unavailable: it stopped (exit 137); Kriya restarts it at") || took > 2*time.Second {
		t.Fatal(txt, took)
	}
	select {
	case <-y.done:
		t.Fatal("the proxy ended")
	default:
	}
	// Back up: the next call starts gortex again.
	d.up(t)
	r, _ = y.timedCall(4, "tools/call", map[string]any{"name": "explore"}, 10*time.Second)
	if txt, isErr := callText(t, r); isErr || !strings.HasPrefix(txt, "answer from gortex: explore") {
		t.Fatal(txt)
	}
}

// gortex answers for the repo it runs in: the job's tracked repo, and the newest one after a track.
func TestGortexMCPRunsInTheTrackedRepo(t *testing.T) {
	c, job := mcpHost(t)
	var d fakeDaemon
	d.up(t)
	mk := func(n string) string {
		p := filepath.Join(c.Root, n)
		_ = os.MkdirAll(filepath.Join(p, "sub"), 0o755)
		r, _ := filepath.EvalSymlinks(p)
		return r
	}
	a, b, cc := mk("a"), mk("b"), mk("c")
	if err := gortexTrackedWrite([]gortexTracked{{Folder: a}, {Folder: b}}); err != nil {
		t.Fatal(err)
	}
	cwdOf := func(x *mcpClient, id float64) string {
		r, _ := x.timedCall(id, "tools/call", map[string]any{"name": "explore"}, 10*time.Second)
		txt, isErr := callText(t, r)
		if isErr {
			t.Fatal(txt)
		}
		_, cwd, _ := strings.Cut(txt, " cwd=")
		return cwd
	}
	// In a tracked repo (a folder inside it): there.
	x := startProxy(t, filepath.Join(b, "sub"))
	x.timedCall(1, "initialize", mcpInit, 10*time.Second)
	if got := cwdOf(x, 2); got != filepath.Join(b, "sub") {
		t.Fatal(got)
	}
	// Elsewhere (the job folder): the most recently tracked repo.
	y := startProxy(t, job)
	y.timedCall(1, "initialize", mcpInit, 10*time.Second)
	y.send(map[string]any{"method": "notifications/initialized"})
	if got := cwdOf(y, 2); got != a {
		t.Fatal(got)
	}
	// A new track: the next call restarts gortex mcp there (initialize replayed).
	if err := gortexTrackedWrite([]gortexTracked{{Folder: cc}, {Folder: a}, {Folder: b}}); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(gortexTrackedPath(), future, future)
	if got := cwdOf(y, 3); got != cc {
		t.Fatal(got)
	}
	if got := cwdOf(y, 4); got != cc {
		t.Fatal(got)
	}
}
