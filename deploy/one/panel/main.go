// kriya-one-panel: the control app of a Kriya One server ("Kriya One Server" on the desktop; kriya-one panel). A page
// on 127.0.0.1 only, on a free port, with a random token in its address, that shows the instance's status and runs
// Open, Start, Stop, Restart, Update, Logs, Settings, Rollback and Uninstall. It never talks to the container: every
// action runs the kriya-one command next to it (kriya-one on macOS and Linux, kriya-one.ps1 on Windows), the same
// code path as typing it, so it works when Kriya One is stopped and says so when Docker isn't running. It exits a few
// minutes after its page was closed. One per instance: a second launch opens the page of the one running.
//
//	kriya-one-panel [--name NAME] [--cli PATH] [--no-open] [--idle 3m]
//
// No dependencies beyond Go's standard library; built for linux, darwin, windows × amd64, arm64 (build.sh).
package main

import (
	"bufio"
	"crypto/rand"
	"crypto/subtle"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed page.html
var page []byte

var version = "dev"

// The actions the page may run, as kriya-one arguments (the name is added). Nothing else reaches the command.
var actions = map[string][]string{
	"open":      {"open"},
	"start":     {"start", "--no-open"},
	"stop":      {"stop"},
	"restart":   {"restart"},
	"update":    {"update", "--yes"},
	"check":     {"update", "--check"},
	"rollback":  {"rollback"},
	"uninstall": {"uninstall", "--yes"},
	"logs":      {"logs", "--tail", "200"},
	"config":    {"config"},
	"services":  {"services", "list"},
	"voice":     {"voice"},
	"phone-on":  {"https", "on"},
	"phone-off": {"https", "off"},
}

var (
	namePat  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,30}$`)
	imagePat = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$`)
	codePat  = regexp.MustCompile(`^[A-Z0-9]{4}-[A-Z0-9]{4}$`)
)

// Panel is one instance's control app.
type Panel struct {
	Name, CLI, Token string
	run              func(args ...string) *exec.Cmd

	mu   sync.Mutex
	last time.Time // the page's last request
	jobs map[int]*Job
	next int
	busy *Job
}

// Job is an action running (or run): its output so far, and how it ended.
type Job struct {
	ID     int      `json:"id"`
	Action string   `json:"action"`
	Lines  []string `json:"lines"`
	Done   bool     `json:"done"`
	Code   int      `json:"code"`
	mu     sync.Mutex
}

func (j *Job) add(s string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.Lines = append(j.Lines, s)
	if len(j.Lines) > 2000 {
		j.Lines = j.Lines[len(j.Lines)-2000:]
	}
}

// cliCommand: how the kriya-one command at path runs here.
func cliCommand(path string) func(args ...string) *exec.Cmd {
	return func(args ...string) *exec.Cmd {
		var c *exec.Cmd
		if runtime.GOOS == "windows" {
			c = exec.Command("powershell.exe", append([]string{"-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path}, args...)...)
		} else {
			c = exec.Command("sh", append([]string{path}, args...)...)
		}
		// No questions: the page asked already (the typed confirmation of Uninstall). No terminal to ask on anyway.
		c.Env = append(os.Environ(), "KRIYA_ONE_YES=1", "KRIYA_ONE_PANEL=1", "NO_COLOR=1")
		c.Stdin = nil
		hideWindow(c)
		return c
	}
}

// defaultCLI: the kriya-one command next to this program, else in its usual folder.
func defaultCLI() string {
	n := "kriya-one"
	if runtime.GOOS == "windows" {
		n = "kriya-one.ps1"
	}
	if exe, err := os.Executable(); err == nil {
		if p := filepath.Join(filepath.Dir(exe), n); fileExists(p) {
			return p
		}
	}
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("LOCALAPPDATA"), "Kriya", "bin", n)
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "bin", n)
}

func fileExists(p string) bool { st, err := os.Stat(p); return err == nil && !st.IsDir() }

var ansi = regexp.MustCompile(`\x1b\[[0-9;?]*[A-Za-z]`)

// clean: a line of the command's output for the page (no colours; a progress bar's last state).
func clean(s string) string {
	s = ansi.ReplaceAllString(s, "")
	if i := strings.LastIndex(strings.TrimRight(s, "\r"), "\r"); i >= 0 {
		s = s[i+1:]
	}
	return strings.TrimRight(s, "\r")
}

// output runs a quick command and returns its output (stdout and stderr together).
func (p *Panel) output(args ...string) (string, int) {
	c := p.run(append(args, "--name", p.Name)...)
	out, err := c.CombinedOutput()
	code := 0
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		code = ee.ExitCode()
	} else if err != nil {
		return err.Error(), -1
	}
	lines := strings.Split(string(out), "\n")
	for i, l := range lines {
		lines[i] = clean(l)
	}
	return strings.TrimRight(strings.Join(lines, "\n"), "\n"), code
}

// start runs an action in the background (one at a time); the page follows its output.
func (p *Panel) start(action string, args []string) (*Job, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.busy != nil && !p.busy.Done {
		return nil, fmt.Errorf("%s is still running", p.busy.Action)
	}
	p.next++
	j := &Job{ID: p.next, Action: action, Lines: []string{}}
	p.jobs[j.ID] = j
	p.busy = j
	c := p.run(append(args, "--name", p.Name)...)
	r, w := io.Pipe()
	c.Stdout, c.Stderr = w, w
	if err := c.Start(); err != nil {
		j.add(err.Error())
		j.Done, j.Code = true, -1
		return j, nil
	}
	go func() {
		sc := bufio.NewScanner(r)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		sc.Split(scanLinesCR)
		for sc.Scan() {
			if l := clean(sc.Text()); l != "" {
				j.add(l)
			}
		}
	}()
	go func() {
		err := c.Wait()
		_ = w.Close()
		code := 0
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		} else if err != nil {
			code = -1
		}
		time.Sleep(100 * time.Millisecond) // the last lines
		j.mu.Lock()
		j.Done, j.Code = true, code
		j.mu.Unlock()
	}()
	return j, nil
}

// scanLinesCR: lines ended by \n, or by \r (docker pull's progress), so the page sees progress as it happens.
func scanLinesCR(data []byte, atEOF bool) (int, []byte, error) {
	for i, b := range data {
		if b == '\n' || b == '\r' {
			return i + 1, data[:i], nil
		}
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

// ServeHTTP: everything under /<token>/; only a Host of 127.0.0.1 or localhost (no DNS rebinding); a POST only from
// the page itself (its header, its origin).
func (p *Panel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	host, _, _ := net.SplitHostPort(r.Host)
	if host != "127.0.0.1" && host != "localhost" {
		http.Error(w, "not here", http.StatusForbidden)
		return
	}
	rest, ok := strings.CutPrefix(r.URL.Path, "/")
	tok, rest, _ := strings.Cut(rest, "/")
	if !ok || subtle.ConstantTimeCompare([]byte(tok), []byte(p.Token)) != 1 {
		http.Error(w, "This address is old: open Kriya One Server again.", http.StatusNotFound)
		return
	}
	if r.Method == http.MethodPost {
		if r.Header.Get("X-Kriya-Panel") != "1" || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != "http://"+r.Host) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
	}
	p.mu.Lock()
	p.last = time.Now()
	p.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	switch {
	case rest == "" && r.Method == http.MethodGet:
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'")
		_, _ = w.Write(page)
	case rest == "api/status":
		out, code := p.output("status", "--json")
		w.Header().Set("Content-Type", "application/json")
		var probe map[string]any
		if code != 0 || json.Unmarshal([]byte(out), &probe) != nil {
			writeJSON(w, map[string]any{"name": p.Name, "error": lastLine(out)})
			return
		}
		probe["panel"] = version
		// The setup code (0.4.9 R6): shown on this page only while setup isn't finished, and only as a code.
		if c, _ := probe["setupCode"].(string); probe["pending"] != true || !codePat.MatchString(c) {
			delete(probe, "setupCode")
		}
		p.mu.Lock()
		if p.busy != nil && !p.busy.Done {
			probe["busy"] = map[string]any{"id": p.busy.ID, "action": p.busy.Action}
		}
		p.mu.Unlock()
		writeJSON(w, probe)
	case rest == "api/text" && r.Method == http.MethodGet:
		a := r.URL.Query().Get("what")
		switch a {
		case "logs", "config", "services", "voice":
		default:
			http.Error(w, "unknown", http.StatusBadRequest)
			return
		}
		out, code := p.output(actions[a]...)
		writeJSON(w, map[string]any{"text": out, "code": code})
	case rest == "api/run" && r.Method == http.MethodPost:
		var in struct {
			Action string `json:"action"`
			Port   string `json:"port"`
			Image  string `json:"image"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in); err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		args, err := argsFor(in.Action, in.Port, in.Image)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		j, err := p.start(in.Action, args)
		if err != nil {
			w.WriteHeader(http.StatusConflict)
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, map[string]any{"id": j.ID})
	case strings.HasPrefix(rest, "api/job/"):
		id, _ := strconv.Atoi(strings.TrimPrefix(rest, "api/job/"))
		from, _ := strconv.Atoi(r.URL.Query().Get("from"))
		p.mu.Lock()
		j := p.jobs[id]
		p.mu.Unlock()
		if j == nil {
			http.Error(w, "no such job", http.StatusNotFound)
			return
		}
		j.mu.Lock()
		if from < 0 || from > len(j.Lines) {
			from = len(j.Lines)
		}
		res := map[string]any{"id": j.ID, "action": j.Action, "lines": append([]string{}, j.Lines[from:]...), "next": len(j.Lines), "done": j.Done, "code": j.Code}
		j.mu.Unlock()
		writeJSON(w, res)
	default:
		http.NotFound(w, r)
	}
}

// argsFor: the kriya-one arguments of an action from the page, checked.
func argsFor(action, port, image string) ([]string, error) {
	switch action {
	case "port":
		n, err := strconv.Atoi(port)
		if err != nil || n < 1024 || n > 65000 {
			return nil, errors.New("the port is a number from 1024 to 65000")
		}
		return []string{"config", "--port", strconv.Itoa(n)}, nil
	case "image":
		if !imagePat.MatchString(image) {
			return nil, errors.New("the image is a name like ghcr.io/trueskillacademy/kriya-one:latest")
		}
		return []string{"config", "--image", image}, nil
	case "logs", "config", "services", "voice":
		return nil, errors.New("not an action")
	}
	a, ok := actions[action]
	if !ok {
		return nil, fmt.Errorf("unknown action %q", action)
	}
	return a, nil
}

func lastLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.LastIndex(s, "\n"); i >= 0 {
		return s[i+1:]
	}
	return s
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func newToken() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// stateFile: where the running panel of NAME leaves its address, so a second launch opens that one.
func stateFile(name string) string {
	d, err := os.UserConfigDir()
	if err != nil {
		d = os.TempDir()
	}
	return filepath.Join(d, "kriya-one", "panel-"+name+".url")
}

// running: the address of a panel of NAME that answers, else "".
func running(name string) string {
	b, err := os.ReadFile(stateFile(name))
	if err != nil {
		return ""
	}
	u := strings.TrimSpace(string(b))
	if !strings.HasPrefix(u, "http://127.0.0.1:") {
		return ""
	}
	c := http.Client{Timeout: 2 * time.Second}
	res, err := c.Get(u)
	if err != nil {
		return ""
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		return ""
	}
	return u
}

func openBrowser(u string) error {
	var c *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		c = exec.Command("open", u)
	case "windows":
		c = exec.Command("rundll32", "url.dll,FileProtocolHandler", u)
	default:
		c = exec.Command("xdg-open", u)
	}
	return c.Start()
}

// pickName: --name, else KRIYA_ONE_INSTANCE, else the kriya-one command's own choice (the default or the only one).
func pickName(flagName string) string {
	if flagName != "" {
		return flagName
	}
	return os.Getenv("KRIYA_ONE_INSTANCE")
}

func main() {
	name := flag.String("name", "", "the Kriya One (its --name); default: the only one here")
	cli := flag.String("cli", "", "the kriya-one command (default: next to this program)")
	noOpen := flag.Bool("no-open", false, "print the address, don't open the browser")
	idle := flag.Duration("idle", 3*time.Minute, "exit this long after the page was last seen")
	showVersion := flag.Bool("version", false, "print the version")
	flag.Parse()
	if *showVersion {
		fmt.Println("kriya-one-panel", version)
		return
	}
	if *cli == "" {
		*cli = defaultCLI()
	}
	if !fileExists(*cli) {
		fmt.Fprintf(os.Stderr, "kriya-one-panel: no kriya-one command at %s (run the Kriya One install command again)\n", *cli)
		os.Exit(1)
	}
	p := &Panel{Name: pickName(*name), CLI: *cli, Token: newToken(), run: cliCommand(*cli), jobs: map[int]*Job{}, last: time.Now()}
	if p.Name == "" {
		// The kriya-one command picks (kriya-one use NAME, or the only one): ask it.
		out, _ := cliCommand(*cli)("status", "--json").Output()
		var s struct{ Name string }
		if json.Unmarshal(out, &s) == nil {
			p.Name = s.Name
		}
		if p.Name == "" {
			p.Name = "assistant"
		}
	}
	if !namePat.MatchString(p.Name) {
		fmt.Fprintln(os.Stderr, "kriya-one-panel: --name: a-z, 0-9 and -, up to 31 characters")
		os.Exit(2)
	}
	if u := running(p.Name); u != "" {
		fmt.Println(u)
		if !*noOpen {
			_ = openBrowser(u)
		}
		return
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Fprintln(os.Stderr, "kriya-one-panel:", err)
		os.Exit(1)
	}
	u := fmt.Sprintf("http://127.0.0.1:%d/%s/", ln.Addr().(*net.TCPAddr).Port, p.Token)
	sf := stateFile(p.Name)
	_ = os.MkdirAll(filepath.Dir(sf), 0o700)
	_ = os.WriteFile(sf, []byte(u+"\n"), 0o600)
	defer os.Remove(sf)
	fmt.Println(u)
	if !*noOpen {
		if err := openBrowser(u); err != nil {
			fmt.Fprintln(os.Stderr, "kriya-one-panel: open this address in your browser:", u)
		}
	}
	srv := &http.Server{Handler: p, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		for range time.Tick(5 * time.Second) {
			p.mu.Lock()
			quiet := time.Since(p.last) > *idle && (p.busy == nil || p.busy.Done)
			p.mu.Unlock()
			if quiet {
				_ = srv.Close()
				return
			}
		}
	}()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintln(os.Stderr, "kriya-one-panel:", err)
	}
}
