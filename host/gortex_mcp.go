package main

// kriya-host gortex-mcp: the code graph's MCP server for host workers here (stdio, newline-delimited JSON-RPC 2.0):
// a small proxy in front of `gortex mcp --tools nav,+explain_change_impact` (gortex.go: kriya's gortex, its own HOME).
// The same behaviour and words as Kriya's own proxy (server/gortexproxy.mjs), and the same files in the gortex HOME:
// kriya-state.json (the supervisor's state), kriya-want (asks the supervisor for the daemon), kriya-tools.json (the
// last tool list gortex gave).
//
// Why: `gortex mcp` needs the daemon. When it is down or warming up, `gortex mcp` exits at start, and a call made
// after the daemon died waits 20 s before it says so. Here:
//   - initialize, tools/list and ping always answer at once (tools/list from the cached list);
//   - a tool call when the daemon's socket doesn't accept a connection within 500 ms answers at once with a clear
//     "warming up" / "unavailable" text from the supervisor's state, isError;
//   - a call gortex doesn't answer within KRIYA_GORTEX_CALL_TIMEOUT_MS (20 s) answers "slow"; the late answer is
//     dropped; a call in flight when gortex exits answers at once; the proxy itself never exits for that;
//   - when gortex comes (back), its `gortex mcp` starts and the client's initialize is replayed to it.
//
// gortex answers for the repo it runs in: its `gortex mcp` runs in this proxy's folder when that is inside a job repo
// listed in kriya-tracked.json, else in the most recently tracked one; when that file changes, the next tool call
// starts it again in the new folder. Stdout carries JSON-RPC only; logs go to stderr.

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

func cmdGortexMCP(args []string) {
	cwd, _ := os.Getwd()
	os.Exit(gortexProxy(os.Stdin, os.Stdout, cwd))
}

// gortexStateFile: kriya-state.json; since and nextTryAt are epoch milliseconds (RFC 3339 strings are read too).
type gortexStateFile struct {
	State     string          `json:"state"`
	Note      string          `json:"note,omitempty"`
	Since     json.RawMessage `json:"since,omitempty"`
	NextTryAt json.RawMessage `json:"nextTryAt,omitempty"`
}

func readGortexState() *gortexStateFile {
	b, err := os.ReadFile(filepath.Join(gortexHome(), "kriya-state.json"))
	if err != nil {
		return nil
	}
	var s gortexStateFile
	if json.Unmarshal(b, &s) != nil {
		return nil
	}
	return &s
}

// stateTime: a timestamp of the state file (zero when absent).
func stateTime(raw json.RawMessage) time.Time {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" || s == "0" {
		return time.Time{}
	}
	if strings.HasPrefix(s, `"`) {
		var str string
		_ = json.Unmarshal(raw, &str)
		t, _ := time.Parse(time.RFC3339Nano, str)
		return t
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || f <= 0 {
		return time.Time{}
	}
	return time.UnixMilli(int64(f))
}

// statusTextOf: what to tell the model when gortex can't answer: the supervisor's state, in plain words.
func statusTextOf(s *gortexStateFile, now time.Time) string {
	if s == nil {
		s = &gortexStateFile{}
	}
	ago := func(t time.Time) string {
		if t.IsZero() {
			return ""
		}
		return fmt.Sprintf("%d s ago", int(math.Max(0, math.Round(now.Sub(t).Seconds()))))
	}
	at := func(t time.Time) string {
		if t.IsZero() {
			return "shortly"
		}
		return t.Local().Format("15:04")
	}
	const tail = " Use Read/Grep meanwhile."
	switch s.State {
	case "starting":
		return "The code graph (gortex) is warming up (started " + firstNonEmpty(ago(stateTime(s.Since)), "just now") + "); try again in a minute." + tail
	case "backoff":
		note := ""
		if s.Note != "" {
			note = ": " + s.Note
		}
		return "The code graph (gortex) is unavailable" + note + "; Kriya restarts it at " + at(stateTime(s.NextTryAt)) + "." + tail
	case "memory":
		note := ""
		if s.Note != "" {
			note = " (" + s.Note + ")"
		}
		return "The code graph (gortex) is waiting for free memory before it starts" + note + "; next try at " + at(stateTime(s.NextTryAt)) + "." + tail
	case "off":
		return "The code graph (gortex) is off (Settings → Code & files → Code tools)." + tail
	}
	return "The code graph (gortex) is warming up or unavailable; try again in a minute." + tail
}

var gortexStatusTool = map[string]any{
	"name":        "code_graph_status",
	"description": "Whether the code graph (gortex) is ready. Its tools (explore, search_symbols, get_callers, find_usages, …) appear when it is.",
	"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
}

const gortexInitWait = 5 * time.Second

type rpcMsg struct {
	ID     json.RawMessage `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params json.RawMessage `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  json.RawMessage `json:"error,omitempty"`
}

func (m *rpcMsg) isRequest() bool {
	id := strings.TrimSpace(string(m.ID))
	return id != "" && id != "null"
}

type gxChild struct {
	cmd       *exec.Cmd
	in        io.WriteCloser
	dir       string
	initID    string // our replayed initialize, while it waits for its answer
	ready     chan struct{}
	ok        bool
	readyOnce sync.Once
	wmu       sync.Mutex
}

func (c *gxChild) resolve(ok bool) {
	c.readyOnce.Do(func() {
		c.ok = ok
		close(c.ready)
	})
}

type gxPending struct {
	timer  *time.Timer
	method string
}

type gxProxy struct {
	mu                sync.Mutex
	outMu             sync.Mutex
	out               io.Writer
	cwd, sock         string
	callTimeout       time.Duration
	probe             time.Duration
	child             *gxChild
	clientInit        json.RawMessage
	clientInitialized bool
	listedWithout     bool
	pending           map[string]*gxPending
	seq               int
	trackedMod        time.Time
}

func gxLog(f string, a ...any) { fmt.Fprintf(os.Stderr, "code-graph proxy: "+f+"\n", a...) }

func gortexProxy(in io.Reader, out io.Writer, cwd string) int {
	p := &gxProxy{out: out, cwd: cwd, sock: firstNonEmpty(os.Getenv("KRIYA_GORTEX_SOCK"), gortexSock()),
		callTimeout: time.Duration(envInt("KRIYA_GORTEX_CALL_TIMEOUT_MS", 20000)) * time.Millisecond,
		probe:       time.Duration(envInt("KRIYA_GORTEX_PROBE_MS", 500)) * time.Millisecond,
		pending:     map[string]*gxPending{}}
	// gortex at once when its daemon is there (the usual case), so the first call doesn't wait for it.
	if p.daemonUp() {
		p.startChild()
	} else {
		p.want()
	}
	r := bufio.NewReaderSize(in, 1<<20)
	for {
		line, err := r.ReadBytes('\n')
		if l := bytes.TrimSpace(line); len(l) > 0 {
			var m rpcMsg
			if json.Unmarshal(l, &m) == nil {
				p.handle(&m, l)
			}
		}
		if err != nil {
			break
		}
	}
	p.mu.Lock()
	c := p.child
	p.child = nil
	p.mu.Unlock()
	if c != nil && c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
	return 0
}

func (p *gxProxy) want() {
	_ = os.MkdirAll(gortexHome(), 0o700)
	_ = os.WriteFile(filepath.Join(gortexHome(), "kriya-want"), []byte(strconv.FormatInt(time.Now().UnixMilli(), 10)), 0o600)
}

// daemonUp: the daemon's socket accepts a connection within the probe time.
func (p *gxProxy) daemonUp() bool {
	c, err := net.DialTimeout("unix", p.sock, p.probe)
	if err != nil {
		return false
	}
	c.Close()
	return true
}

func (p *gxProxy) write(m any) {
	b, err := json.Marshal(m)
	if err != nil {
		return
	}
	p.writeRaw(b)
}

func (p *gxProxy) writeRaw(b []byte) {
	p.outMu.Lock()
	defer p.outMu.Unlock()
	_, _ = p.out.Write(append(append([]byte{}, b...), '\n'))
}

func (p *gxProxy) reply(id json.RawMessage, result any) {
	p.write(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
}

func (p *gxProxy) fail(id json.RawMessage, code int, msg string) {
	p.write(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": msg}})
}

func gxText(text string, isErr bool) map[string]any {
	return map[string]any{"content": []any{map[string]any{"type": "text", "text": text}}, "isError": isErr}
}

func unavailableResult() map[string]any {
	return gxText(statusTextOf(readGortexState(), time.Now()), true)
}

func (p *gxProxy) localInit() map[string]any {
	var ci struct {
		ProtocolVersion string `json:"protocolVersion"`
	}
	_ = json.Unmarshal(p.clientInit, &ci)
	return map[string]any{
		"protocolVersion": firstNonEmpty(ci.ProtocolVersion, "2025-06-18"),
		"capabilities":    map[string]any{"tools": map[string]any{"listChanged": true}},
		"serverInfo":      map[string]any{"name": "code-graph", "version": "kriya-proxy"},
		"instructions":    "The code graph (gortex) is warming up; its tools answer when it is ready.",
	}
}

func cachedTools() map[string]any {
	var c struct {
		Tools []map[string]any `json:"tools"`
	}
	if b, err := os.ReadFile(filepath.Join(gortexHome(), "kriya-tools.json")); err == nil && json.Unmarshal(b, &c) == nil && len(c.Tools) > 0 {
		tools := []any{}
		for _, t := range c.Tools {
			if t["name"] != gortexStatusTool["name"] {
				tools = append(tools, t)
			}
		}
		return map[string]any{"tools": append(tools, gortexStatusTool)}
	}
	return map[string]any{"tools": []any{gortexStatusTool}}
}

// childDir: this proxy's folder when it is inside a tracked job repo, else the most recently tracked one.
func (p *gxProxy) childDir() string {
	fs := gortexTrackedFolders()
	for _, f := range fs {
		if within(p.cwd, f) {
			return p.cwd
		}
	}
	for _, f := range fs {
		if st, err := os.Stat(f); err == nil && st.IsDir() {
			return f
		}
	}
	return p.cwd
}

func trackedMod() time.Time {
	if st, err := os.Stat(gortexTrackedPath()); err == nil {
		return st.ModTime()
	}
	return time.Time{}
}

// startChild starts `gortex mcp` when there is none (replaying the client's initialize), and waits until it is
// ready (≤ 5 s); false when it isn't.
func (p *gxProxy) startChild() bool {
	p.mu.Lock()
	c := p.child
	if c == nil {
		p.want()
		dir := p.childDir()
		cmd := exec.Command(gortexKriyaBin(), "mcp", "--tools", gortexTools)
		cmd.Dir, cmd.Env, cmd.Stderr = dir, gortexEnv(), os.Stderr
		stdin, err1 := cmd.StdinPipe()
		stdout, err2 := cmd.StdoutPipe()
		if err1 != nil || err2 != nil || gortexKriyaBin() == "" {
			p.mu.Unlock()
			gxLog("gortex is not installed by Kriya on this machine")
			return false
		}
		if err := cmd.Start(); err != nil {
			p.mu.Unlock()
			gxLog("gortex mcp didn't start: %v", err)
			return false
		}
		c = &gxChild{cmd: cmd, in: stdin, dir: dir, ready: make(chan struct{})}
		p.child, p.trackedMod = c, trackedMod()
		go p.readChild(c, stdout)
		if p.clientInit != nil {
			p.seq++
			c.initID = fmt.Sprintf("kriya-init-%d", p.seq)
			b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": c.initID, "method": "initialize", "params": p.clientInit})
			p.mu.Unlock()
			c.send(b)
			time.AfterFunc(gortexInitWait, func() { c.resolve(false) })
			p.mu.Lock()
		} else {
			c.resolve(true)
		}
	}
	p.mu.Unlock()
	<-c.ready
	p.mu.Lock()
	defer p.mu.Unlock()
	return c.ok && p.child == c
}

// waitReady: there is a child and it is ready.
func (p *gxProxy) waitReady() bool {
	p.mu.Lock()
	c := p.child
	p.mu.Unlock()
	if c == nil {
		return false
	}
	<-c.ready
	p.mu.Lock()
	defer p.mu.Unlock()
	return c.ok && p.child == c
}

// send writes a line to the child (never with p.mu held: a child blocked on its stdout would hold the proxy).
func (c *gxChild) send(b []byte) {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	_, _ = c.in.Write(append(append([]byte{}, b...), '\n'))
}

// dropChild: the child is gone (or replaced): every call in flight gets its answer now, not after a timeout.
func (p *gxProxy) dropChild(c *gxChild, why string) {
	p.mu.Lock()
	if p.child != c {
		p.mu.Unlock()
		return
	}
	p.child = nil
	ids := []string{}
	for k, v := range p.pending {
		v.timer.Stop()
		ids = append(ids, k)
	}
	p.pending = map[string]*gxPending{}
	p.mu.Unlock()
	c.resolve(false)
	if c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
	for _, k := range ids {
		p.reply(json.RawMessage(k), unavailableResult())
	}
	gxLog("gortex mcp %s", why)
}

func (p *gxProxy) readChild(c *gxChild, stdout io.Reader) {
	r := bufio.NewReaderSize(stdout, 1<<20)
	for {
		line, err := r.ReadBytes('\n')
		if l := bytes.TrimSpace(line); len(l) > 0 {
			p.fromChild(c, l)
		}
		if err != nil {
			break
		}
	}
	werr := c.cmd.Wait()
	p.dropChild(c, fmt.Sprintf("exited (%v)", firstNonEmpty(fmt.Sprint(werr), "code 0")))
}

func (p *gxProxy) fromChild(c *gxChild, line []byte) {
	var m rpcMsg
	if json.Unmarshal(line, &m) != nil {
		return
	}
	id := string(bytes.TrimSpace(m.ID))
	p.mu.Lock()
	if c.initID != "" && id == strconv.Quote(c.initID) {
		// Our replayed initialize: swallowed; then the client's initialized, and the tools it may not have seen.
		c.initID = ""
		initialized := p.clientInitialized
		listed := p.listedWithout
		p.listedWithout = false
		p.mu.Unlock()
		if initialized {
			c.send([]byte(`{"jsonrpc":"2.0","method":"notifications/initialized"}`))
		}
		c.resolve(len(m.Error) == 0)
		if listed {
			p.write(map[string]any{"jsonrpc": "2.0", "method": "notifications/tools/list_changed"})
		}
		return
	}
	if m.isRequest() && m.Method == "" && (m.Result != nil || m.Error != nil) {
		pd := p.pending[id]
		if pd == nil {
			p.mu.Unlock()
			return // answered already (timed out): dropped
		}
		pd.timer.Stop()
		delete(p.pending, id)
		p.mu.Unlock()
		if pd.method == "tools/list" {
			var r struct {
				Tools []any `json:"tools"`
			}
			if json.Unmarshal(m.Result, &r) == nil && r.Tools != nil {
				_ = writeFileAtomic(filepath.Join(gortexHome(), "kriya-tools.json"), m.Result)
			}
		}
		p.writeRaw(line)
		return
	}
	p.mu.Unlock()
	p.writeRaw(line) // a notification or a request of gortex's own
}

// forward sends a request to the child; onTimeout answers it when the child takes longer than d.
func (p *gxProxy) forward(m *rpcMsg, line []byte, d time.Duration, onTimeout func()) {
	k := string(bytes.TrimSpace(m.ID))
	p.mu.Lock()
	c := p.child
	if c == nil {
		p.mu.Unlock()
		p.reply(m.ID, unavailableResult())
		return
	}
	pd := &gxPending{method: m.Method}
	pd.timer = time.AfterFunc(d, func() {
		p.mu.Lock()
		cur, ok := p.pending[k]
		if ok && cur == pd {
			delete(p.pending, k)
		}
		p.mu.Unlock()
		if ok && cur == pd {
			onTimeout()
		}
	})
	p.pending[k] = pd
	p.mu.Unlock()
	c.send(line)
}

func (p *gxProxy) handle(m *rpcMsg, line []byte) {
	switch m.Method {
	case "initialize":
		p.mu.Lock()
		p.clientInit = m.Params
		if len(p.clientInit) == 0 {
			p.clientInit = json.RawMessage(`{}`)
		}
		p.mu.Unlock()
		if p.waitReady() {
			p.forward(m, line, gortexInitWait, func() { p.reply(m.ID, p.localInit()) })
			return
		}
		p.reply(m.ID, p.localInit())
		return
	case "notifications/initialized":
		p.mu.Lock()
		p.clientInitialized = true
		c := p.child
		send := c != nil && c.initID == ""
		p.mu.Unlock()
		if send {
			c.send(line)
		}
		return
	}
	if !m.isRequest() {
		p.mu.Lock()
		c := p.child
		p.mu.Unlock()
		if c != nil {
			c.send(line)
		}
		return
	}
	p.mu.Lock()
	hasChild := p.child != nil
	p.mu.Unlock()
	switch m.Method {
	case "ping":
		if !hasChild {
			p.reply(m.ID, map[string]any{})
			return
		}
	case "tools/list":
		if p.waitReady() {
			p.forward(m, line, p.callTimeout, func() { p.reply(m.ID, cachedTools()) })
			return
		}
		p.mu.Lock()
		p.listedWithout = true
		p.mu.Unlock()
		p.reply(m.ID, cachedTools())
		return
	case "tools/call":
		var params struct {
			Name string `json:"name"`
		}
		_ = json.Unmarshal(m.Params, &params)
		if params.Name == gortexStatusTool["name"] {
			if p.daemonUp() {
				p.reply(m.ID, gxText("The code graph (gortex) is ready.", false))
			} else {
				p.reply(m.ID, unavailableResult())
			}
			return
		}
		if !p.daemonUp() {
			p.want()
			p.reply(m.ID, unavailableResult())
			return
		}
		// A new job repo tracked since gortex mcp started: started again there.
		p.mu.Lock()
		c := p.child
		moved := c != nil && !trackedMod().Equal(p.trackedMod)
		p.mu.Unlock()
		if moved {
			if dir := p.childDir(); dir != c.dir {
				p.dropChild(c, "restarted in "+dir)
			} else {
				p.mu.Lock()
				p.trackedMod = trackedMod()
				p.mu.Unlock()
			}
		}
		if !p.startChild() {
			p.reply(m.ID, unavailableResult())
			return
		}
		secs := int(math.Round(p.callTimeout.Seconds()))
		p.forward(m, line, p.callTimeout, func() {
			p.reply(m.ID, gxText(fmt.Sprintf("The code graph (gortex) is slow (no answer in %d s): it may still be indexing; try again shortly. Use Read/Grep meanwhile.", secs), true))
		})
		return
	}
	if p.waitReady() {
		p.forward(m, line, p.callTimeout, func() { p.fail(m.ID, -32001, "the code graph (gortex) did not answer in time") })
		return
	}
	switch m.Method {
	case "resources/list":
		p.reply(m.ID, map[string]any{"resources": []any{}})
	case "prompts/list":
		p.reply(m.ID, map[string]any{"prompts": []any{}})
	default:
		p.fail(m.ID, -32601, m.Method+": the code graph (gortex) is not ready")
	}
}
