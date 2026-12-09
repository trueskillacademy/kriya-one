package main

// EN3: Headless engine sign-in on a joined machine (Claude Code, Codex, Antigravity).
// Starts the engine's own supported headless login flow on this machine:
//   - claude: `claude auth login` (--console optional), BROWSER=/bin/false -> URL, then code pasted back on stdin/PTY
//   - codex:  `codex login --device-auth`, BROWSER=/bin/false -> device URL + one-time code, completes automatically
//   - agy:    `agy` (1.5.x TUI), BROWSER=/bin/false -> selects 1. Google OAuth -> URL, then auth code pasted back
//
// Credentials stay solely in the engine's own local store (~/.claude / macOS Keychain, ~/.codex/auth.json,
// ~/.gemini/antigravity-cli). Kriya Host never reads, stores or returns tokens or submitted codes.
// One sign-in at a time per engine; clean timeout (15 minutes by default); works on Linux, macOS and Windows.

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

var (
	signinTimeout    = 15 * time.Minute
	signinStartWait  = 6 * time.Second
	signinSubmitWait = 8 * time.Second
)

var (
	reClaudeURL  = regexp.MustCompile(`https://\S+/oauth/authorize\?\S+`)
	reClaudeCode = regexp.MustCompile(`^[A-Za-z0-9_\-#.~]{8,1000}$`)
	reURLCont    = regexp.MustCompile(`^[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+$`)
	reCodexURL   = regexp.MustCompile(`https://auth\.openai\.com/\S+`)
	reCodexCode  = regexp.MustCompile(`\b[A-Z0-9]{4,5}-[A-Z0-9]{4,6}\b`)
	reAgyURL     = regexp.MustCompile(`^https://accounts\.google\.com/o/oauth2/\S+$`)
	reAgyCode    = regexp.MustCompile(`^[A-Za-z0-9/_.~-]{8,512}$`)
	reAgyPick    = regexp.MustCompile(`(?i)Select login method`)
	reAgyFail    = regexp.MustCompile(`(?i)invalid|expired|error`)
	reSecretLine = regexp.MustCompile(`(?i)(sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|bearer\s+[A-Za-z0-9._~+/-]{12,})`)
	reANSI       = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`)
)

// signinFlow: what opSignin returns (never holds tokens or pasted codes).
type signinFlow struct {
	Engine    string `json:"engine"`
	Status    string `json:"status"` // signed-in | idle | starting | waiting-code | waiting-user | checking | timed-out | finished
	URL       string `json:"url"`
	Code      string `json:"code"`
	SignedIn  bool   `json:"signedIn"`
	ExpiresAt string `json:"expiresAt,omitempty"`
	Error     string `json:"error,omitempty"`
	Screen    string `json:"screen"`
}

// signinProc abstracts a running headless login process (tmux on Unix, ConPTY+vterm on Windows, or pipe+vterm fallback).
type signinProc interface {
	Screen() string
	Alive() bool
	SendText(s string) error
	SendEnter() error
	Kill()
}

type signinSession struct {
	mu        sync.Mutex
	engine    string
	proc      signinProc
	startedAt time.Time
	expiresAt time.Time
	timer     *time.Timer
	agyPicked bool
	codeSent  bool
	timedOut  bool
	ended     bool
	lastErr   string
	// starting: reserved under signinState before the process starts, so two starts at once can't both pass the
	// "already running" check (dev.5 review L2).
	starting bool
	// pasted: the codes the user pasted in this session, kept only to blank them out of the screen (an engine may
	// print what it was given); dropped with the session (dev.5 review L1).
	pasted []string
}

var signinState struct {
	sync.Mutex
	sessions map[string]*signinSession
}

func signinLabel(engine string) string {
	switch engine {
	case "claude":
		return "Claude Code"
	case "codex":
		return "Codex"
	case "agy":
		return "Antigravity"
	}
	return engine
}

func signinTmuxSocket() string { return tmuxSocket + "-signin" }

func resetSigninForTest() {
	signinState.Lock()
	defer signinState.Unlock()
	for _, s := range signinState.sessions {
		s.stop()
	}
	signinState.sessions = nil
}

func (s *signinSession) stop() {
	s.mu.Lock()
	t, p := s.timer, s.proc
	s.timer, s.proc, s.ended = nil, nil, true
	s.mu.Unlock()
	if t != nil {
		t.Stop()
	}
	if p != nil {
		p.Kill()
	}
}

func (s *signinSession) active() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.starting {
		return !s.ended
	}
	return !s.ended && !s.timedOut && s.proc != nil && s.proc.Alive()
}

// ---------------------------------------------------------------- process backends

type tmuxSigninProc struct {
	socket  string
	session string
	mu      sync.Mutex
	killed  bool
}

func startTmuxSignin(engine string, env []string, argv []string) (signinProc, error) {
	sock := signinTmuxSocket()
	sess := "signin-" + engine
	_ = runEnv(10*time.Second, env, "", "tmux", "-L", sock, "kill-session", "-t", "="+sess)
	cmdLine := shellJoin(argv) + `; echo; echo "[sign-in finished: exit $?]"; sleep 30`
	args := []string{"-L", sock, "new-session", "-d", "-s", sess, "-x", "400", "-y", "60"}
	for _, kv := range env {
		if strings.HasPrefix(kv, "BROWSER=") || strings.HasPrefix(kv, "NO_BROWSER=") ||
			strings.HasPrefix(kv, "AGY_CLI_DISABLE_AUTO_UPDATE=") || strings.HasPrefix(kv, "CODEX_HOME=") ||
			strings.HasPrefix(kv, "CLAUDE_CONFIG_DIR=") || strings.HasPrefix(kv, "HOME=") {
			args = append(args, "-e", kv)
		}
	}
	args = append(args, "sh", "-c", cmdLine)
	r := runEnv(15*time.Second, env, "", "tmux", args...)
	if r.Code != 0 {
		return nil, fmt.Errorf("couldn't start %s sign-in in tmux: %s", signinLabel(engine), hLine(r.Stderr+" "+r.Stdout, 240))
	}
	return &tmuxSigninProc{socket: sock, session: sess}, nil
}

func shellJoin(argv []string) string {
	out := make([]string, len(argv))
	for i, a := range argv {
		out[i] = "'" + strings.ReplaceAll(a, "'", `'\''`) + "'"
	}
	return strings.Join(out, " ")
}

func (p *tmuxSigninProc) Alive() bool {
	p.mu.Lock()
	k := p.killed
	p.mu.Unlock()
	if k {
		return false
	}
	return run(5*time.Second, "", "tmux", "-L", p.socket, "has-session", "-t", "="+p.session).Code == 0
}

func (p *tmuxSigninProc) Screen() string {
	r := run(5*time.Second, "", "tmux", "-L", p.socket, "capture-pane", "-p", "-J", "-t", "="+p.session+":", "-S", "-80")
	return r.Stdout
}

func (p *tmuxSigninProc) SendText(s string) error {
	buf := "kriya-signin-" + p.session
	// Passed on stdin to tmux load-buffer: never in argv or logs.
	r := run(10*time.Second, s, "tmux", "-L", p.socket, "load-buffer", "-b", buf, "-")
	if r.Code != 0 {
		return errors.New("the sign-in session is no longer running: start sign-in again")
	}
	_ = run(10*time.Second, "", "tmux", "-L", p.socket, "paste-buffer", "-d", "-b", buf, "-t", "="+p.session+":")
	_ = run(10*time.Second, "", "tmux", "-L", p.socket, "send-keys", "-t", "="+p.session+":", "Enter")
	return nil
}

func (p *tmuxSigninProc) SendEnter() error {
	r := run(5*time.Second, "", "tmux", "-L", p.socket, "send-keys", "-t", "="+p.session+":", "Enter")
	if r.Code != 0 {
		return errors.New("the sign-in session is no longer running")
	}
	return nil
}

func (p *tmuxSigninProc) Kill() {
	p.mu.Lock()
	if p.killed {
		p.mu.Unlock()
		return
	}
	p.killed = true
	p.mu.Unlock()
	_ = run(5*time.Second, "", "tmux", "-L", p.socket, "kill-session", "-t", "="+p.session)
}

type directSigninProc struct {
	ch     child
	vt     *vterm
	mu     sync.Mutex
	alive  bool
	killed bool
}

func startDirectSignin(env []string, argv []string) (signinProc, error) {
	dir := home()
	if _, err := os.Stat(dir); err != nil {
		dir = "."
	}
	ch, err := startPTY(jobSpec{Kind: "pty", Argv: argv, Dir: dir, Env: env, Cols: 400, Rows: 60})
	if err != nil {
		return nil, err
	}
	p := &directSigninProc{ch: ch, vt: newVterm(400, 60, 200), alive: true}
	go func() {
		buf := make([]byte, 8192)
		for {
			n, rerr := ch.Output().Read(buf)
			if n > 0 {
				p.vt.Write(buf[:n])
			}
			if rerr != nil {
				break
			}
		}
		_, _ = ch.Wait()
		p.mu.Lock()
		p.alive = false
		p.mu.Unlock()
		ch.Close()
	}()
	return p, nil
}

func (p *directSigninProc) Alive() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.alive && !p.killed
}

func (p *directSigninProc) Screen() string {
	return p.vt.Lines(80)
}

func (p *directSigninProc) SendText(s string) error {
	if !p.Alive() {
		return errors.New("the sign-in session is no longer running: start sign-in again")
	}
	nl := "\n"
	if runtime.GOOS == "windows" {
		nl = "\r"
	}
	return p.ch.Input([]byte(s + nl))
}

func (p *directSigninProc) SendEnter() error {
	if !p.Alive() {
		return errors.New("the sign-in session is no longer running")
	}
	nl := "\n"
	if runtime.GOOS == "windows" {
		nl = "\r"
	}
	return p.ch.Input([]byte(nl))
}

func (p *directSigninProc) Kill() {
	p.mu.Lock()
	if p.killed {
		p.mu.Unlock()
		return
	}
	p.killed = true
	p.mu.Unlock()
	p.ch.Kill()
	p.ch.Close()
}

func useTmuxForSignin() bool {
	if runtime.GOOS == "windows" || os.Getenv("KRIYA_HOST_SIGNIN_PIPES") == "1" {
		return false
	}
	_, err := exec.LookPath("tmux")
	return err == nil
}

// ---------------------------------------------------------------- screen parsing & probes

func stripANSI(s string) string {
	return reANSI.ReplaceAllString(strings.ReplaceAll(s, "\r\n", "\n"), "")
}

func sanitizeScreen(s string, pasted ...string) string {
	s = stripANSI(s)
	s = reSecretLine.ReplaceAllString(s, "[redacted]")
	lines := strings.Split(strings.TrimRight(s, "\n "), "\n")
	for i, l := range lines {
		if holdsPasted(l, pasted) {
			lines[i] = "[the pasted code is not shown]"
		}
	}
	if len(lines) > 20 {
		lines = lines[len(lines)-20:]
	}
	out := strings.Join(lines, "\n")
	if len(out) > 2000 {
		out = out[len(out)-2000:]
	}
	return out
}

// holdsPasted: does the line show a pasted code, or 8+ characters of one (a long code wraps over several lines)?
func holdsPasted(line string, pasted []string) bool {
	for _, p := range pasted {
		if len(p) < 8 {
			if p != "" && strings.Contains(line, p) {
				return true
			}
			continue
		}
		for i := 0; i+8 <= len(p); i++ {
			if strings.Contains(line, p[i:i+8]) {
				return true
			}
		}
	}
	return false
}

func extractClaudeURL(screen string) string {
	lines := strings.Split(stripANSI(screen), "\n")
	for i, l := range lines {
		m := reClaudeURL.FindString(l)
		if m == "" {
			continue
		}
		url := m
		atEnd := strings.HasSuffix(strings.TrimRight(l, " \t\r"), url)
		for j := i + 1; atEnd && j < len(lines); j++ {
			next := strings.TrimSpace(lines[j])
			if next == "" || !reURLCont.MatchString(next) || strings.HasPrefix(next, "http") {
				break
			}
			url += next
		}
		return url
	}
	return ""
}

func extractCodexDevice(screen string) (string, string) {
	clean := stripANSI(screen)
	flat := regexp.MustCompile(`\n\s*`).ReplaceAllString(clean, " ")
	url := reCodexURL.FindString(flat)
	if url == "" {
		return "", ""
	}
	code := ""
	parts := regexp.MustCompile(`(?i)one-time code`).Split(clean, 2)
	if len(parts) == 2 {
		code = reCodexCode.FindString(parts[1])
	}
	if code == "" {
		code = reCodexCode.FindString(clean)
	}
	return url, code
}

func extractAgyURL(screen string) string {
	lines := strings.Split(stripANSI(screen), "\n")
	for i, l := range lines {
		idx := strings.Index(l, "https://accounts.google.com/")
		if idx < 0 {
			continue
		}
		url := strings.TrimSpace(l[idx:])
		for j := i + 1; j < len(lines); j++ {
			next := strings.TrimSpace(lines[j])
			if next == "" || strings.ContainsAny(next, " \t") || strings.HasPrefix(next, "http:") || strings.HasPrefix(next, "https:") {
				break
			}
			url += next
		}
		if reAgyURL.MatchString(url) {
			return url
		}
	}
	return ""
}

func isEngineSignedIn(c *Config, engine string) bool {
	now := time.Now().UTC().Format(time.RFC3339)
	switch engine {
	case "claude":
		ci := claude(c)
		return ci.Found && ci.Login != "none"
	case "codex":
		if findCLI("codex") == "" {
			return false
		}
		dir := os.Getenv("CODEX_HOME")
		if dir == "" {
			dir = filepath.Join(home(), ".codex")
		}
		return nonEmptyFile(filepath.Join(dir, "auth.json")) || os.Getenv("OPENAI_API_KEY") != "" || os.Getenv("CODEX_API_KEY") != ""
	case "agy":
		e := probeAgy(now)
		return e.Found && e.SignedIn != nil && *e.SignedIn
	}
	return false
}

func engineCLIBin(c *Config, engine string) string {
	switch engine {
	case "claude":
		ci := claude(c)
		if ci.Found {
			return ci.Path
		}
	case "codex":
		return findCLI("codex")
	case "agy":
		return findCLI("agy", "antigravity")
	}
	return ""
}

func refreshEnginesAfterSignin(c *Config) {
	engState.Lock()
	engState.at = time.Time{}
	engState.Unlock()
	enginesRefresh(c, capsNow)
	capsNow()
}

// ---------------------------------------------------------------- opSignin

func opSignin(c *Config, a map[string]any) (any, error) {
	engine := sArg(a, "engine")
	if engine != "claude" && engine != "codex" && engine != "agy" {
		return nil, fmt.Errorf("engine is claude, codex or agy, not %q", engine)
	}
	action := sArg(a, "action")
	if action == "" {
		action = "status"
	}
	switch action {
	case "status":
		return signinStatus(c, engine, true), nil
	case "start":
		return signinStart(c, engine, sArg(a, "method"))
	case "code":
		return signinSubmitCode(c, engine, sArg(a, "code"))
	case "cancel":
		return signinCancel(c, engine), nil
	default:
		return nil, fmt.Errorf("action is status, start, code or cancel, not %q", action)
	}
}

func signinSessionOf(engine string) *signinSession {
	signinState.Lock()
	defer signinState.Unlock()
	return signinState.sessions[engine]
}

func signinStatus(c *Config, engine string, probe bool) signinFlow {
	s := signinSessionOf(engine)
	// If there is an active agy session showing "Select login method", press Enter once to select Google OAuth.
	if s != nil && engine == "agy" && s.active() {
		s.mu.Lock()
		picked := s.agyPicked
		proc := s.proc
		s.mu.Unlock()
		if !picked && proc != nil && reAgyPick.MatchString(proc.Screen()) {
			s.mu.Lock()
			s.agyPicked = true
			s.mu.Unlock()
			_ = proc.SendEnter()
		}
	}

	// Probe whether the engine is now signed in (avoid running expensive `agy models` while waiting for initial URL unless requested).
	signed := false
	if probe || engine != "agy" {
		signed = isEngineSignedIn(c, engine)
	}
	if signed {
		if s != nil {
			wasActive := s.active()
			s.stop()
			signinState.Lock()
			if signinState.sessions[engine] == s {
				delete(signinState.sessions, engine)
			}
			signinState.Unlock()
			if wasActive {
				refreshEnginesAfterSignin(c)
			}
		}
		return signinFlow{Engine: engine, Status: "signed-in", SignedIn: true}
	}

	if s == nil {
		return signinFlow{Engine: engine, Status: "idle", SignedIn: false}
	}

	s.mu.Lock()
	timedOut := s.timedOut
	codeSent := s.codeSent
	lastErr := s.lastErr
	exp := s.expiresAt
	proc := s.proc
	pasted := append([]string(nil), s.pasted...)
	starting := s.starting && !s.ended
	s.mu.Unlock()
	if starting {
		return signinFlow{Engine: engine, Status: "starting", ExpiresAt: time.Now().Add(signinTimeout).UTC().Format(time.RFC3339)}
	}

	if timedOut {
		return signinFlow{
			Engine:   engine,
			Status:   "timed-out",
			SignedIn: false,
			Error:    fmt.Sprintf("%s sign-in timed out. Start sign-in again.", signinLabel(engine)),
		}
	}

	alive := proc != nil && proc.Alive()
	rawScreen := ""
	if proc != nil {
		rawScreen = proc.Screen()
	}
	finishedMarker := strings.Contains(rawScreen, "[sign-in finished")

	var url, code, status string
	switch engine {
	case "claude":
		url = extractClaudeURL(rawScreen)
		switch {
		case !alive || finishedMarker:
			status = "finished"
		case codeSent:
			status = "checking"
		case url != "":
			status = "waiting-code"
		default:
			status = "starting"
		}
	case "codex":
		url, code = extractCodexDevice(rawScreen)
		switch {
		case !alive || finishedMarker:
			status = "finished"
		case url != "" && code != "":
			status = "waiting-user"
		default:
			status = "starting"
		}
	case "agy":
		url = extractAgyURL(rawScreen)
		switch {
		case !alive || finishedMarker:
			status = "finished"
		case codeSent:
			status = "checking"
		case url != "":
			status = "waiting-code"
		default:
			status = "starting"
		}
	}

	out := signinFlow{
		Engine:    engine,
		Status:    status,
		SignedIn:  false,
		ExpiresAt: exp.UTC().Format(time.RFC3339),
		Error:     lastErr,
		Screen:    sanitizeScreen(rawScreen, pasted...),
	}
	if status == "waiting-code" || status == "waiting-user" || status == "checking" {
		out.URL = url
		out.Code = code
	}
	return out
}

func signinStart(c *Config, engine, method string) (signinFlow, error) {
	if method != "" && method != "claudeai" && method != "console" {
		return signinFlow{}, fmt.Errorf("method is claudeai or console, not %q", method)
	}
	bin := engineCLIBin(c, engine)
	if bin == "" {
		return signinFlow{}, fmt.Errorf("%s is not installed on this machine: install it first", signinLabel(engine))
	}
	if isEngineSignedIn(c, engine) {
		refreshEnginesAfterSignin(c)
		return signinFlow{Engine: engine, Status: "signed-in", SignedIn: true}, nil
	}

	signinState.Lock()
	if signinState.sessions == nil {
		signinState.sessions = map[string]*signinSession{}
	}
	if cur := signinState.sessions[engine]; cur != nil && cur.active() {
		signinState.Unlock()
		return signinFlow{}, fmt.Errorf("a sign-in for %s is already running: finish or cancel it first", signinLabel(engine))
	} else if cur != nil {
		cur.stop()
		delete(signinState.sessions, engine)
	}
	sess := &signinSession{engine: engine, starting: true}
	signinState.sessions[engine] = sess
	signinState.Unlock()
	started := false
	defer func() {
		if started {
			return
		}
		sess.stop()
		signinState.Lock()
		if signinState.sessions[engine] == sess {
			delete(signinState.sessions, engine)
		}
		signinState.Unlock()
	}()

	env := append(cleanEnv(), "NO_BROWSER=1", "AGY_CLI_DISABLE_AUTO_UPDATE=true")
	if runtime.GOOS == "windows" {
		env = append(env, "BROWSER=")
	} else {
		env = append(env, "BROWSER=/bin/false")
	}

	var argv []string
	switch engine {
	case "claude":
		argv = []string{bin, "auth", "login"}
		if method == "console" {
			argv = append(argv, "--console")
		}
	case "codex":
		argv = []string{bin, "login", "--device-auth"}
	case "agy":
		argv = []string{bin}
	}

	var (
		proc signinProc
		err  error
	)
	if useTmuxForSignin() {
		proc, err = startTmuxSignin(engine, env, argv)
	} else {
		proc, err = startDirectSignin(env, argv)
	}
	if err != nil {
		return signinFlow{}, err
	}

	now := time.Now()
	timeout := signinTimeout
	sess.mu.Lock()
	if sess.ended { // cancelled while the process was starting
		sess.mu.Unlock()
		proc.Kill()
		return signinFlow{Engine: engine, Status: "idle"}, nil
	}
	sess.proc, sess.startedAt, sess.expiresAt, sess.starting = proc, now, now.Add(timeout), false
	started = true
	sess.timer = time.AfterFunc(timeout, func() {
		sess.mu.Lock()
		if sess.ended {
			sess.mu.Unlock()
			return
		}
		sess.timedOut = true
		p := sess.proc
		sess.proc = nil
		sess.mu.Unlock()
		if p != nil {
			p.Kill()
		}
	})

	sess.mu.Unlock()

	deadline := time.Now().Add(signinStartWait)
	flow := signinStatus(c, engine, false)
	for flow.Status == "starting" && time.Now().Before(deadline) {
		time.Sleep(150 * time.Millisecond)
		flow = signinStatus(c, engine, false)
	}
	return flow, nil
}

func signinSubmitCode(c *Config, engine, rawCode string) (signinFlow, error) {
	if engine != "claude" && engine != "agy" {
		return signinFlow{}, fmt.Errorf("%s uses a device code in your browser and does not take a pasted code", signinLabel(engine))
	}
	code := strings.TrimSpace(rawCode)
	if engine == "claude" && !reClaudeCode.MatchString(code) {
		return signinFlow{}, errors.New("that doesn't look like the code Claude showed (copy all of it)")
	}
	if engine == "agy" && !reAgyCode.MatchString(code) {
		return signinFlow{}, errors.New("that doesn't look like the code Google showed (copy all of it)")
	}
	s := signinSessionOf(engine)
	if s == nil || !s.active() {
		return signinFlow{}, errors.New("the sign-in is not running any more: start sign-in again")
	}
	s.mu.Lock()
	proc := s.proc
	s.codeSent = true
	s.lastErr = ""
	s.pasted = append(s.pasted, code)
	s.mu.Unlock()
	if proc == nil {
		return signinFlow{}, errors.New("the sign-in is still starting: try again in a moment")
	}
	if err := proc.SendText(code); err != nil {
		return signinFlow{}, err
	}
	// Never keep code in memory longer than this call; wait briefly for the CLI to finish exchanging it.
	deadline := time.Now().Add(signinSubmitWait)
	for time.Now().Before(deadline) {
		f := signinStatus(c, engine, true)
		if f.SignedIn {
			return f, nil
		}
		if f.Status == "finished" || f.Status == "timed-out" {
			break
		}
		if engine == "agy" {
			tail := strings.Split(f.Screen, "authorization code")
			if len(tail) > 1 && reAgyFail.MatchString(tail[len(tail)-1]) {
				break
			}
		}
		time.Sleep(250 * time.Millisecond)
	}
	s.mu.Lock()
	s.codeSent = false
	s.mu.Unlock()
	f := signinStatus(c, engine, true)
	if !f.SignedIn && f.Error == "" {
		f.Error = fmt.Sprintf("%s did not accept that code yet: check it or cancel and start sign-in again", signinLabel(engine))
	}
	return f, nil
}

func signinCancel(c *Config, engine string) signinFlow {
	signinState.Lock()
	s := signinState.sessions[engine]
	delete(signinState.sessions, engine)
	signinState.Unlock()
	if s != nil {
		s.stop()
	}
	return signinStatus(c, engine, false)
}

// Keep unused io import out of trouble if needed.
var _ = io.EOF
