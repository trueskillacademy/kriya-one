package main

// End to end, with the real binary: a stub launchpad (join, the WebSocket, one-time file transfers) and kriya-host
// join + run against it, then the calls Kriya makes for both job kinds: a task job with its folder copied in and out,
// an interactive job (the test binary standing in for Claude Code) driven through the tmux commands, kept across a
// restart of kriya-host, stopped; on Windows also the logon task (install-service / uninstall) and, informational, GUI
// automation from a task job. Run with KRIYA_HOST_E2E=1 (KRIYA_E2E_SERVICE=1, KRIYA_E2E_GUI=1 for the extras).

import (
	"archive/tar"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

type stubLaunchpad struct {
	t       *testing.T
	srv     *httptest.Server
	key     string
	mu      sync.Mutex
	conn    *wsConn
	hello   chan map[string]any
	pending map[int64]chan msg
	seq     int64
	tickets map[string]string // ticket → "in:<folder>" | "out:<folder>"
}

func newStub(t *testing.T) *stubLaunchpad {
	s := &stubLaunchpad{t: t, key: "kh_e2e_test_key", hello: make(chan map[string]any, 4), pending: map[int64]chan msg{}, tickets: map[string]string{}}
	s.srv = httptest.NewServer(http.HandlerFunc(s.handle))
	t.Cleanup(s.srv.Close)
	return s
}

func (s *stubLaunchpad) handle(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == "/host/join" && r.Method == "POST":
		var b struct {
			Code string         `json:"code"`
			Info map[string]any `json:"info"`
		}
		_ = json.NewDecoder(r.Body).Decode(&b)
		if b.Code != "E2E1-E2E1-E2E1" {
			w.WriteHeader(403)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "unknown join code"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"key": s.key, "machine": map[string]any{"id": "e2e", "label": "E2E machine"}})
	case r.URL.Path == "/host/connect":
		if r.Header.Get("Authorization") != "Bearer "+s.key {
			w.WriteHeader(401)
			return
		}
		key := r.Header.Get("Sec-WebSocket-Key")
		sum := sha1.Sum([]byte(key + wsGUID))
		hj, _ := w.(http.Hijacker)
		c, brw, err := hj.Hijack()
		if err != nil {
			return
		}
		fmt.Fprintf(brw, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", base64.StdEncoding.EncodeToString(sum[:]))
		brw.Flush()
		ws := &wsConn{rwc: c, r: brw.Reader}
		s.mu.Lock()
		s.conn = ws
		s.mu.Unlock()
		go s.read(ws)
	case strings.HasPrefix(r.URL.Path, "/host/files/"):
		if r.Header.Get("Authorization") != "Bearer "+s.key {
			w.WriteHeader(401)
			return
		}
		s.mu.Lock()
		tk := s.tickets[strings.TrimPrefix(r.URL.Path, "/host/files/")]
		delete(s.tickets, strings.TrimPrefix(r.URL.Path, "/host/files/"))
		s.mu.Unlock()
		dir, folder, _ := strings.Cut(tk, ":")
		switch {
		case dir == "in" && r.Method == "GET":
			w.Header().Set("Content-Type", "application/x-tar")
			tw := tar.NewWriter(w)
			_ = filepath.Walk(folder, func(p string, fi os.FileInfo, err error) error {
				if err != nil || p == folder {
					return err
				}
				rel, _ := filepath.Rel(folder, p)
				h := &tar.Header{Name: filepath.ToSlash(rel), Mode: 0o644, ModTime: fi.ModTime()}
				if fi.IsDir() {
					h.Typeflag, h.Name, h.Mode = tar.TypeDir, h.Name+"/", 0o755
					return tw.WriteHeader(h)
				}
				h.Typeflag, h.Size = tar.TypeReg, fi.Size()
				if err := tw.WriteHeader(h); err != nil {
					return err
				}
				b, _ := os.ReadFile(p)
				_, err = tw.Write(b)
				return err
			})
			tw.Close()
		case dir == "out" && r.Method == "PUT":
			_ = os.MkdirAll(folder, 0o755)
			u, err := untarFor(r.Body, folder, 1<<30, false)
			if err != nil {
				w.WriteHeader(500)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error()})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "files": u.Files, "skipped": u.Skipped})
		default:
			w.WriteHeader(404)
		}
	default:
		w.WriteHeader(404)
	}
}

func (s *stubLaunchpad) read(ws *wsConn) {
	for {
		b, err := ws.ReadText(16 << 20)
		if err != nil {
			return
		}
		var m map[string]any
		if json.Unmarshal(b, &m) != nil {
			continue
		}
		switch m["t"] {
		case "hello":
			s.hello <- m
		case "result":
			var r msg
			_ = json.Unmarshal(b, &r)
			s.mu.Lock()
			ch := s.pending[r.ID]
			delete(s.pending, r.ID)
			s.mu.Unlock()
			if ch != nil {
				ch <- r
			}
		}
	}
}

func (s *stubLaunchpad) waitHello(timeout time.Duration) map[string]any {
	s.t.Helper()
	select {
	case h := <-s.hello:
		return h
	case <-time.After(timeout):
		s.t.Fatal("no hello from kriya-host")
	}
	return nil
}

func (s *stubLaunchpad) call(op string, args map[string]any) (map[string]any, error) {
	s.mu.Lock()
	s.seq++
	id := s.seq
	ch := make(chan msg, 1)
	s.pending[id] = ch
	ws := s.conn
	s.mu.Unlock()
	a, _ := json.Marshal(args)
	b, _ := json.Marshal(msg{T: "call", ID: id, Op: op, Args: a})
	if err := ws.WriteText(b); err != nil {
		return nil, err
	}
	select {
	case r := <-ch:
		if !r.OK {
			return nil, fmt.Errorf("%s: %s", op, r.Error)
		}
		rb, _ := json.Marshal(r.Result)
		var out map[string]any
		_ = json.Unmarshal(rb, &out)
		return out, nil
	case <-time.After(2 * time.Minute):
		return nil, fmt.Errorf("%s: no answer", op)
	}
}

func (s *stubLaunchpad) must(op string, args map[string]any) map[string]any {
	s.t.Helper()
	r, err := s.call(op, args)
	if err != nil {
		s.t.Fatal(err)
	}
	return r
}

func (s *stubLaunchpad) ticket(dir, folder string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := fmt.Sprintf("tk%d%026d", len(s.tickets), time.Now().UnixNano())
	s.tickets[t] = dir + ":" + folder
	return "/host/files/" + t
}

func (s *stubLaunchpad) tmux(input string, args ...string) map[string]any {
	a := []any{}
	for _, x := range args {
		a = append(a, x)
	}
	return s.must("tmux", map[string]any{"args": a, "input": input})
}

type e2eEnv struct {
	s          *stubLaunchpad
	work, root string
	exe        string
	env        []string
	run        *exec.Cmd
}

func (e *e2eEnv) startRun(t *testing.T) {
	cmd := exec.Command(e.exe, "run")
	cmd.Env = e.env
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	e.run = cmd
}

func (e *e2eEnv) stopRun() {
	if e.run != nil {
		e.run.Process.Kill()
		e.run.Wait()
		e.run = nil
	}
}

// e2eStart: build kriya-host, join the stub, run it; the hello it sent.
func e2eStart(t *testing.T) (*e2eEnv, map[string]any) {
	if os.Getenv("KRIYA_HOST_E2E") != "1" {
		t.Skip("KRIYA_HOST_E2E=1 runs the end-to-end test (builds kriya-host)")
	}
	work := t.TempDir()
	homeDir := filepath.Join(work, "home")
	_ = os.MkdirAll(homeDir, 0o755)
	exe := filepath.Join(work, "kriya-host")
	if runtime.GOOS == "windows" {
		exe += ".exe"
	}
	if out, err := exec.Command("go", "build", "-o", exe, ".").CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, out)
	}
	fake, _ := os.Executable()
	// HT1: the real kriya-host joins here, never into the KRIYA_HOST_HOME the tests inherited (the live folder).
	hostHome := filepath.Join(homeDir, ".kriya-host")
	env := append(os.Environ(), "HOME="+homeDir, "USERPROFILE="+homeDir, "KRIYA_HOST_HOME="+hostHome)
	if runtime.GOOS != "windows" {
		env = append(env, "KRIYA_HOST_PTY=jobd")
	}
	t.Setenv("HOME", homeDir)
	t.Setenv("USERPROFILE", homeDir)
	t.Setenv("KRIYA_HOST_HOME", hostHome)
	e := &e2eEnv{s: newStub(t), work: work, root: filepath.Join(homeDir, "kriya-jobs"), exe: exe, env: env}
	join := exec.Command(exe, "join", "--url", e.s.srv.URL, "--code", "E2E1-E2E1-E2E1", "--name", "e2e", "--root", e.root, "--claude", fake, "--no-start")
	join.Env = env
	out, err := join.CombinedOutput()
	if err != nil {
		t.Fatalf("join: %v\n%s", err, out)
	}
	t.Logf("join: %s", strings.TrimSpace(string(out)))
	e.startRun(t)
	t.Cleanup(e.stopRun)
	return e, e.s.waitHello(30 * time.Second)
}

func TestE2E(t *testing.T) {
	e, hello := e2eStart(t)
	s, work, root := e.s, e.work, e.root
	caps, _ := hello["caps"].(map[string]any)
	info, _ := hello["info"].(map[string]any)
	t.Logf("hello: os %v arch %v pty %v jobs %v shell %v claude %v", info["os"], info["arch"], caps["pty"], caps["jobs"], caps["shell"], caps["claude"])
	wantPTY := "jobd"
	if runtime.GOOS == "windows" {
		wantPTY = "conpty"
	}
	if caps["pty"] != wantPTY || fmt.Sprint(caps["jobs"]) != "[claude task]" {
		t.Fatalf("caps: %v", caps)
	}
	if cl, _ := caps["claude"].(map[string]any); cl["found"] != true || cl["login"] != "launcher" {
		t.Fatalf("claude: %v", cl)
	}
	if runtime.GOOS == "windows" && !strings.EqualFold(fmt.Sprint(info["root"]), root) {
		t.Fatalf("root %v", info["root"])
	}

	// ------------------------------------------------ a task job, folder in and out
	shared := filepath.Join(work, "shared", "task1")
	_ = os.MkdirAll(filepath.Join(shared, "sub"), 0o755)
	_ = os.WriteFile(filepath.Join(shared, "in.txt"), []byte("line one\r\nline two\r\n"), 0o644)
	_ = os.WriteFile(filepath.Join(shared, "sub", "data.csv"), []byte("a,b\n1,2\n"), 0o644)
	remote := filepath.Join(root, "host-jobs", "task1")
	r := s.must("syncin", map[string]any{"job": "hwtask01", "folder": remote, "path": s.ticket("in", shared)})
	if r["files"] != float64(2) {
		t.Fatalf("syncin: %v", r)
	}
	var script string
	if runtime.GOOS == "windows" {
		script = strings.Join([]string{
			`$in = Get-Content -Raw in.txt`,
			`Set-Content -NoNewline -Path out.txt -Value ($in.ToUpper())`,
			`New-Item -ItemType Directory -Force -Path results | Out-Null`,
			`Set-Content -Path results\from-task.txt -Value "job $env:HW_ID in $PWD"`,
			`Write-Output "task says hi from PowerShell $($PSVersionTable.PSVersion)"`,
			`exit 0`,
		}, "\r\n")
	} else {
		script = strings.Join([]string{`tr a-z A-Z < in.txt > out.txt`, `mkdir -p results`, `echo "job $HW_ID in $PWD" > results/from-task.txt`, `echo "task says hi from sh"`}, "\n")
	}
	s.must("task", map[string]any{"job": "hwtask01", "folder": remote, "script": script, "timeoutS": 120})
	var st map[string]any
	waitFor(t, "the task", 90*time.Second, func() bool {
		st = s.must("jobstate", map[string]any{"job": "hwtask01"})
		return st["running"] != true && st["exit"] != nil
	})
	t.Logf("task output: %v", st["output"])
	if e := st["exit"].(map[string]any); e["code"] != float64(0) || !strings.Contains(fmt.Sprint(st["output"]), "task says hi") {
		t.Fatalf("task: %v", st)
	}
	back := filepath.Join(work, "back")
	r = s.must("syncout", map[string]any{"job": "hwtask01", "folder": remote, "path": s.ticket("out", back)})
	t.Logf("syncout: %v", r)
	got, err := os.ReadFile(filepath.Join(back, "out.txt"))
	if err != nil || string(got) != "LINE ONE\r\nLINE TWO\r\n" {
		t.Fatalf("out.txt: %q %v", got, err)
	}
	if b, err := os.ReadFile(filepath.Join(back, "in.txt")); err != nil || string(b) != "line one\r\nline two\r\n" {
		t.Fatalf("in.txt (CRLF must stay): %q %v", b, err)
	}
	if b, err := os.ReadFile(filepath.Join(back, "results", "from-task.txt")); err != nil || !strings.Contains(string(b), "job hwtask01 in") {
		t.Fatalf("results/from-task.txt: %q %v", b, err)
	}
	if _, err := s.call("task", map[string]any{"job": "hwtask02", "folder": filepath.Join(work, "outside"), "script": "echo no"}); err == nil {
		t.Fatal("a task outside the job root started")
	}

	// ------------------------------------------------ an interactive job (Claude Code's stand-in)
	ifolder := filepath.Join(root, "host-jobs", "int1")
	p := s.must("prepare", map[string]any{"job": "hwint01", "folder": ifolder, "sessionId": "11111111-2222-3333-4444-555555555555"})
	if p["resume"] != false {
		t.Fatalf("prepare: %v", p)
	}
	s.must("start", map[string]any{"job": "hwint01", "folder": ifolder, "args": []any{"fakeclaude"}, "env": map[string]any{"HW_ID": "hwint01", "HW_LABEL": "e2e"}})
	tgt := "=upa-hw-hwint01:"
	pane := func() string {
		return fmt.Sprint(s.tmux("", "capture-pane", "-p", "-J", "-t", tgt, "-S", "-80")["stdout"])
	}
	waitFor(t, "the prompt", 30*time.Second, func() bool { return strings.Contains(pane(), "fake claude ready") })
	send := func(text string) {
		s.tmux(text, "load-buffer", "-b", "hw-upa-hw-hwint01", "-")
		s.tmux("", "paste-buffer", "-p", "-d", "-b", "hw-upa-hw-hwint01", "-t", tgt)
		s.tmux("", "send-keys", "-t", tgt, "Enter")
	}
	send("first message")
	waitFor(t, "the first echo", 30*time.Second, func() bool { return strings.Contains(pane(), "got: first message") })

	// kriya-host restarts: the job keeps running.
	e.stopRun()
	e.startRun(t)
	s.waitHello(30 * time.Second)
	if c := s.tmux("", "has-session", "-t", "=upa-hw-hwint01")["code"]; c != float64(0) {
		t.Fatalf("the job did not survive a restart of kriya-host (has-session %v)", c)
	}
	send("after the restart")
	waitFor(t, "the second echo", 30*time.Second, func() bool {
		x := pane()
		return strings.Contains(x, "got: after the restart") && strings.Contains(x, "got: first message")
	})
	pn := s.must("pane", map[string]any{"job": "hwint01", "lines": 40})
	if pn["exists"] != true || pn["running"] != true {
		t.Fatalf("pane: %v", pn)
	}
	t.Logf("screen:\n%s", pane())
	// stop
	if c := s.tmux("", "kill-session", "-t", "=upa-hw-hwint01")["code"]; c != float64(0) {
		t.Fatalf("kill-session %v", c)
	}
	waitFor(t, "the session to end", 20*time.Second, func() bool {
		return s.tmux("", "has-session", "-t", "=upa-hw-hwint01")["code"] != float64(0)
	})

	// ------------------------------------------------ stopping a long task
	long := "echo started; sleep 600"
	if runtime.GOOS == "windows" {
		long = "Write-Output started\r\nStart-Sleep -Seconds 600"
	}
	s.must("task", map[string]any{"job": "hwlong01", "folder": filepath.Join(root, "host-jobs", "long"), "script": long})
	waitFor(t, "the long task's output", 60*time.Second, func() bool {
		return strings.Contains(fmt.Sprint(s.must("jobstate", map[string]any{"job": "hwlong01"})["output"]), "started")
	})
	if k := s.must("jobkill", map[string]any{"job": "hwlong01"}); k["existed"] != true {
		t.Fatalf("jobkill: %v", k)
	}
	st = s.must("jobstate", map[string]any{"job": "hwlong01"})
	if st["running"] == true || st["exit"].(map[string]any)["killed"] != true {
		t.Fatalf("after jobkill: %v", st)
	}

	// ------------------------------------------------ the logon task (Windows)
	if runtime.GOOS == "windows" && os.Getenv("KRIYA_E2E_SERVICE") == "1" {
		e.stopRun()
		exe, env := e.exe, e.env
		inst := exec.Command(exe, "install-service")
		inst.Env = env
		out, err := inst.CombinedOutput()
		t.Logf("install-service: %s", out)
		if err != nil {
			t.Fatalf("install-service: %v", err)
		}
		q := exec.Command("schtasks", "/Query", "/TN", "KriyaHost", "/V", "/FO", "LIST")
		qo, err := q.CombinedOutput()
		// The path may come back long where ours is short (C:\Users\RUNNER~1\…): compared by its tail.
		tail := filepath.Base(filepath.Dir(filepath.Dir(exe))) + `\` + filepath.Base(filepath.Dir(exe)) + `\kriya-host.exe" run`
		if err != nil || !strings.Contains(string(qo), tail) {
			t.Fatalf("the logon task is not there: %v\n%s", err, qo)
		}
		st := exec.Command(exe, "status")
		st.Env = env
		so, _ := st.CombinedOutput()
		if !strings.Contains(string(so), `"service": "installed"`) || !strings.Contains(string(so), `"pty": "conpty"`) {
			t.Fatalf("status: %s", so)
		}
		un := exec.Command(exe, "uninstall", "--keep-config")
		un.Env = env
		if out, err := un.CombinedOutput(); err != nil {
			t.Fatalf("uninstall: %v %s", err, out)
		}
		if exec.Command("schtasks", "/Query", "/TN", "KriyaHost").Run() == nil {
			t.Fatal("the logon task is still there after uninstall")
		}
	}
}

const guiScript = `import subprocess, sys, time
from pywinauto import Desktop
from pywinauto.application import Application
TEXT = "Kriya GUI smoke"
# notepad.exe may hand over to another process or window while it starts (Windows 11's Notepad): find the window,
# set and read its text, and try again from the top when the window went away meanwhile.
subprocess.Popen(["notepad.exe"])

def attempt():
    app = Application(backend="uia").connect(title_re=".*Notepad.*", timeout=20)
    win = app.top_window()
    win.wait("visible", timeout=20)
    pid = app.process
    print("window:", win.window_text(), "class", win.element_info.class_name, "pid", pid)
    try:
        e = Application(backend="win32").connect(process=pid, timeout=5).top_window().child_window(class_name="Edit")
        e.set_edit_text(TEXT)
        got = e.window_text()
        print("win32 read back:", repr(got))
        if TEXT in got:
            return pid
    except Exception as ex:
        print("win32:", type(ex).__name__, ex)
    for c in win.descendants():
        if c.element_info.control_type not in ("Document", "Edit"):
            continue
        try:
            c.iface_value.SetValue(TEXT)
            got = c.iface_value.CurrentValue or ""
        except Exception as ex:
            print("uia:", type(ex).__name__)
            continue
        print("uia read back:", repr(got))
        if TEXT in got:
            return pid
    return None

pid = None
for i in range(4):
    try:
        pid = attempt()
    except Exception as ex:
        print("attempt", i, type(ex).__name__, ex)
    if pid:
        break
    time.sleep(2)
subprocess.run(["taskkill", "/F", "/IM", "notepad.exe"], capture_output=True)
sys.exit(0 if pid else 5)
`

// GUI automation (pywinauto on Notepad) from a task job: informational in CI (KRIYA_E2E_GUI=1, Windows).
func TestE2EGUI(t *testing.T) {
	if runtime.GOOS != "windows" || os.Getenv("KRIYA_E2E_GUI") != "1" {
		t.Skip("Windows with KRIYA_E2E_GUI=1 and pywinauto")
	}
	e, _ := e2eStart(t)
	s, work, root := e.s, e.work, e.root
	shared := filepath.Join(work, "shared", "gui")
	_ = os.MkdirAll(shared, 0o755)
	_ = os.WriteFile(filepath.Join(shared, "gui.py"), []byte(guiScript), 0o644)
	remote := filepath.Join(root, "host-jobs", "gui")
	s.must("syncin", map[string]any{"job": "hwgui01", "folder": remote, "path": s.ticket("in", shared)})
	py := firstNonEmpty(os.Getenv("KRIYA_E2E_PYTHON"), "python")
	s.must("task", map[string]any{"job": "hwgui01", "folder": remote, "script": "& '" + py + "' gui.py\r\nexit $LASTEXITCODE", "timeoutS": 120})
	var st map[string]any
	waitFor(t, "the GUI task", 150*time.Second, func() bool {
		st = s.must("jobstate", map[string]any{"job": "hwgui01"})
		return st["running"] != true && st["exit"] != nil
	})
	t.Logf("GUI task: %v", st)
	if st["exit"].(map[string]any)["code"] != float64(0) {
		t.Errorf("GUI automation from a task job failed: %v", st["output"])
	}
}
