package main

import (
	"archive/tar"
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The test binary doubles as the job supervisor (exePath() is the test binary here) and as a stand-in for Claude
// Code ("fakeclaude": a prompt that echoes what is typed), so these tests run the real processes.
func TestMain(m *testing.M) {
	switch strings.ToLower(filepath.Base(os.Args[0])) { // engineHost on Windows: a copy of this binary
	case "codex.exe":
		os.Exit(fakeCodex(os.Args[1:]))
	case "agy.exe":
		os.Exit(fakeAgy(os.Args[1:]))
	}
	if len(os.Args) >= 2 {
		switch os.Args[1] {
		case "jobd":
			cmdJobd(os.Args[2:])
			os.Exit(0)
		case "fakeclaude":
			fakeClaude()
			os.Exit(3)
		case "claude-exec":
			cmdClaudeExec(os.Args[2:])
			os.Exit(1)
		case "fakecodex":
			os.Exit(fakeCodex(os.Args[2:]))
		case "fakeagy":
			os.Exit(fakeAgy(os.Args[2:]))
		case "fakeopencode":
			os.Exit(fakeOpencode(os.Args[2:]))
		case "guard": // sandbox_test.go: the test binary as kriya-host guard / guard-inner
			cmdGuard(os.Args[2:])
		case "guard-inner":
			cmdGuardInner(os.Args[2:])
		case "fakefetch":
			os.Exit(fakeFetch(os.Args[2:]))
		case "fakemptcp": // sandbox_linux_test.go: a GET over an MPTCP socket
			os.Exit(fakeMPTCP(os.Args[2:]))
		case "khmain": // the test binary as kriya-host itself (serviceowner_test.go)
			os.Args = os.Args[1:]
			main()
			os.Exit(0)
		}
	}
	// Never the suite again from a child (reexec_guard_test.go: the fork storm of 9 Dec 2026).
	if why := reexecRefusal(os.Args[1:], os.Getenv(testSuiteEnv)); why != "" {
		fmt.Fprintln(os.Stderr, "kriya-host test binary: "+why)
		os.Exit(reexecRefused)
	}
	os.Setenv(testSuiteEnv, strconv.Itoa(os.Getpid()))
	os.Exit(m.Run())
}

// testSuiteEnv marks the processes the suite starts (they inherit it): one of them may run a test only when told
// which (-test.run, desk_test.go's helper process), never the whole suite.
const testSuiteEnv = "KRIYA_HOST_TEST_SUITE"

// reexecRefused: the exit code of a refused re-execution.
const reexecRefused = 97

// reexecRefusal: why this process must not run the suite ("" : it may). A first argument that is not a flag is a role
// TestMain doesn't know (kriya-host's "run", "phone-bridge", … started by the code under test): m.Run() would ignore
// it and run every test, which starts the same children again.
func reexecRefusal(args []string, marker string) string {
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		return fmt.Sprintf("started as %q, a role TestMain doesn't know: refusing to run the test suite (it would start this again)", args[0])
	}
	if marker == "" {
		return ""
	}
	for _, a := range args {
		if strings.HasPrefix(a, "-test.run") || strings.HasPrefix(a, "--test.run") {
			return ""
		}
	}
	return "started by the test suite (pid " + marker + ") without -test.run: refusing to run the test suite inside itself"
}

func fakeClaude() {
	fmt.Print("fake claude ready\r\n> ")
	s := bufio.NewScanner(os.Stdin)
	// A line ends with CR (a terminal in raw mode, or pipes) or LF (a console in line mode gives CRLF).
	s.Split(func(data []byte, atEOF bool) (int, []byte, error) {
		if i := bytes.IndexAny(data, "\r\n"); i >= 0 {
			return i + 1, data[:i], nil
		}
		if atEOF && len(data) > 0 {
			return len(data), data, nil
		}
		return 0, nil, nil
	})
	for s.Scan() {
		line := strings.TrimSpace(strings.Trim(s.Text(), "\r"))
		if line == "exit" {
			return
		}
		if line == "token?" {
			fmt.Printf("token: %s\r\n> ", firstNonEmpty(os.Getenv("CLAUDE_CODE_OAUTH_TOKEN"), "none"))
		} else if line != "" {
			fmt.Printf("got: %s\r\n> ", line)
		}
	}
	// stdin closed: wait to be killed, like an interactive program.
	time.Sleep(time.Hour)
}

// testHost: a home, a job root and a config for one test; interactive jobs through the supervisor everywhere.
func testHost(t *testing.T) *Config {
	t.Helper()
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("USERPROFILE", h)
	// HT1: never the KRIYA_HOST_HOME the tests inherited (a host worker's is the machine's live folder).
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(h, ".kriya-host"))
	t.Setenv("KRIYA_HOST_PTY", "jobd")
	root := filepath.Join(h, "kriya-jobs")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(stateRoot(), 0o700); err != nil {
		t.Fatal(err)
	}
	exe, _ := os.Executable()
	return &Config{Root: root, Claude: exe}
}

func call(t *testing.T, c *Config, op string, args map[string]any) map[string]any {
	t.Helper()
	b, _ := json.Marshal(args)
	r, err := dispatch(c, op, b)
	if err != nil {
		t.Fatalf("%s: %v", op, err)
	}
	b, _ = json.Marshal(r)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	return m
}

func tmuxCall(t *testing.T, c *Config, input string, args ...string) map[string]any {
	t.Helper()
	a := []any{}
	for _, s := range args {
		a = append(a, s)
	}
	return call(t, c, "tmux", map[string]any{"args": a, "input": input})
}

func waitFor(t *testing.T, what string, timeout time.Duration, f func() bool) {
	t.Helper()
	until := time.Now().Add(timeout)
	for time.Now().Before(until) {
		if f() {
			return
		}
		time.Sleep(150 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestVterm(t *testing.T) {
	v := newVterm(20, 5, 100)
	v.Write([]byte("hello\r\nworld\r\n"))
	if got := v.Lines(10); got != "hello\nworld\n" {
		t.Fatalf("%q", got)
	}
	// Cursor moves and erases, the way a redraw (ConPTY, Ink) writes.
	v.Write([]byte("\x1b[2J\x1b[H\x1b[1;1Hab\x1b[2;3Hcd\x1b[1;2H\x1b[K"))
	if got := v.Lines(10); got != "a\n  cd\n" {
		t.Fatalf("%q", got)
	}
	// Scrolling keeps what scrolls off as scrollback; colours and titles are dropped.
	v.Write([]byte("\x1b[H\x1b[2J\x1b]0;title\x07"))
	for i := 0; i < 8; i++ {
		v.Write([]byte(fmt.Sprintf("\x1b[32mline %d\x1b[0m\r\n", i)))
	}
	if got := v.Lines(3); got != "line 5\nline 6\nline 7\n" {
		t.Fatalf("%q", got)
	}
	if got := v.Lines(100); !strings.HasPrefix(got, "line 0\n") {
		t.Fatalf("scrollback lost: %q", got)
	}
	// A long line wraps; UTF-8 split across writes survives.
	v2 := newVterm(4, 3, 10)
	v2.Write([]byte("abcdef\xe2\x9d"))
	v2.Write([]byte("\xaf"))
	if got := v2.Lines(5); got != "abcd\nef❯\n" {
		t.Fatalf("%q", got)
	}
	// The alternate screen comes and goes; bracketed paste is noted.
	v3 := newVterm(10, 3, 10)
	v3.Write([]byte("main\x1b[?1049h\x1b[?2004halt\x1b[?1049l"))
	if got := v3.Lines(5); got != "main\n" || !v3.Bracketed() {
		t.Fatalf("%q %v", got, v3.Bracketed())
	}
}

func TestSafeRelWindows(t *testing.T) {
	for _, in := range []string{"a:b", "dir/file.txt:stream", "CON", "nul.txt", "Com1", "a/LPT3.log", "trailing.", "trailing ", "a<b", "q?", "C:x"} {
		if _, ok := safeRelFor(in, true); ok {
			t.Errorf("%q: allowed on Windows", in)
		}
	}
	for _, in := range []string{"console.txt", "a/b.c", "nulls/x", "Ünïcode ✓.txt"} {
		if _, ok := safeRelFor(in, true); !ok {
			t.Errorf("%q: refused on Windows", in)
		}
	}
	// Unchanged elsewhere.
	if _, ok := safeRelFor("CON", false); !ok {
		t.Error("CON refused off Windows")
	}
}

func tarOf(t *testing.T, files map[string]string, order []string) *bytes.Buffer {
	t.Helper()
	var b bytes.Buffer
	tw := tar.NewWriter(&b)
	for _, n := range order {
		c := files[n]
		if strings.HasSuffix(n, "/") {
			tw.WriteHeader(&tar.Header{Name: n, Typeflag: tar.TypeDir, Mode: 0o755})
			continue
		}
		tw.WriteHeader(&tar.Header{Name: n, Typeflag: tar.TypeReg, Mode: 0o644, Size: int64(len(c))})
		tw.Write([]byte(c))
	}
	tw.Close()
	return &b
}

func TestUntarCaseAndCRLF(t *testing.T) {
	dest := t.TempDir()
	files := map[string]string{"Report.TXT": "one\r\ntwo\r\n", "report.txt": "other", "sub/": "", "sub/x.bin": "\x00\r\n\n\r"}
	r, err := untarFor(tarOf(t, files, []string{"Report.TXT", "report.txt", "sub/", "sub/x.bin"}), dest, 1<<20, true)
	if err != nil {
		t.Fatal(err)
	}
	if r.Files != 2 || len(r.Skipped) != 1 || !strings.Contains(r.Skipped[0], "differs only in case") {
		t.Fatalf("%+v", r)
	}
	for n, want := range map[string]string{"Report.TXT": "one\r\ntwo\r\n", "sub/x.bin": "\x00\r\n\n\r"} {
		b, err := os.ReadFile(filepath.Join(dest, filepath.FromSlash(n)))
		if err != nil || string(b) != want {
			t.Errorf("%s: %q %v", n, b, err)
		}
	}
}

func TestLongPathUntar(t *testing.T) {
	dest := t.TempDir()
	parts := []string{}
	for i := 0; i < 12; i++ {
		parts = append(parts, strings.Repeat(string(rune('a'+i)), 30))
	}
	name := strings.Join(parts, "/") + "/deep.txt" // well over Windows' old 260-character limit
	r, err := untarFor(tarOf(t, map[string]string{name: "deep"}, []string{name}), dest, 1<<20, false)
	if err != nil || r.Files != 1 {
		t.Fatalf("%+v %v", r, err)
	}
	b, err := os.ReadFile(filepath.Join(dest, filepath.FromSlash(name)))
	if err != nil || string(b) != "deep" {
		t.Fatalf("%q %v", b, err)
	}
}

func TestCapsReportJobs(t *testing.T) {
	c := testHost(t)
	caps := capabilities(c)
	want := "claude codex agy opencode pi qwen task"
	if runtime.GOOS == "windows" {
		want = "claude opencode pi qwen task"
	}
	if caps.PTY == "" || strings.Join(caps.Jobs, " ") != want {
		t.Fatalf("pty %q jobs %v", caps.PTY, caps.Jobs)
	}
	if caps.Claude.Login != "launcher" || !caps.Claude.Found {
		t.Fatalf("%+v", caps.Claude)
	}
}

func taskScript(lines ...string) string {
	if runtime.GOOS == "windows" {
		return strings.Join(lines, "\r\n")
	}
	return strings.Join(lines, "\n")
}

func TestTaskJob(t *testing.T) {
	c := testHost(t)
	folder := filepath.Join(c.Root, "jobs", "t1")
	var script string
	if runtime.GOOS == "windows" {
		script = taskScript(`Set-Content -NoNewline -Path out.txt -Value "made by $env:HW_ID"`, `Write-Output "hello from the task ✓"`, `exit 7`)
	} else {
		script = taskScript(`printf 'made by %s' "$HW_ID" > out.txt`, `echo "hello from the task ✓"`, `exit 7`)
	}
	r := call(t, c, "task", map[string]any{"job": "hwtask1", "folder": folder, "script": script, "timeoutS": 60})
	if r["ok"] != true {
		t.Fatal(r)
	}
	var st map[string]any
	waitFor(t, "the task to end", 60*time.Second, func() bool {
		st = call(t, c, "jobstate", map[string]any{"job": "hwtask1"})
		return st["running"] != true && st["exit"] != nil
	})
	e := st["exit"].(map[string]any)
	if e["code"] != float64(7) {
		t.Fatalf("exit %v", st)
	}
	if !strings.Contains(st["output"].(string), "hello from the task ✓") {
		t.Fatalf("output %q", st["output"])
	}
	b, err := os.ReadFile(filepath.Join(folder, "out.txt"))
	if err != nil || string(b) != "made by hwtask1" {
		t.Fatalf("%q %v", b, err)
	}
}

func TestTaskStopAndTimeout(t *testing.T) {
	c := testHost(t)
	folder := filepath.Join(c.Root, "t2")
	long := taskScript("echo started", "sleep 300")
	if runtime.GOOS == "windows" {
		long = taskScript("Write-Output started", "Start-Sleep -Seconds 300")
	}
	call(t, c, "task", map[string]any{"job": "hwlong", "folder": folder, "script": long})
	waitFor(t, "output", 30*time.Second, func() bool {
		s, _ := call(t, c, "jobstate", map[string]any{"job": "hwlong"})["output"].(string)
		return strings.Contains(s, "started")
	})
	if r := call(t, c, "jobkill", map[string]any{"job": "hwlong"}); r["existed"] != true {
		t.Fatal(r)
	}
	st := call(t, c, "jobstate", map[string]any{"job": "hwlong"})
	if st["running"] == true || st["exit"].(map[string]any)["killed"] != true {
		t.Fatalf("%v", st)
	}
	// A timeout ends it as well.
	call(t, c, "task", map[string]any{"job": "hwtime", "folder": folder, "script": long, "timeoutS": 2})
	waitFor(t, "the timeout", 30*time.Second, func() bool {
		st = call(t, c, "jobstate", map[string]any{"job": "hwtime"})
		return st["exit"] != nil
	})
	if st["exit"].(map[string]any)["timedOut"] != true {
		t.Fatalf("%v", st)
	}
	// The folder must be inside the root.
	if _, err := dispatch(c, "task", []byte(`{"job":"hwx","folder":"/etc","script":"id"}`)); err == nil {
		t.Error("a task outside the root was started")
	}
}

// The tmux commands Kriya drives a Claude Code job with, on the supervisor (what Windows does with ConPTY).
func TestInteractiveJobThroughTmuxEmulation(t *testing.T) {
	c := testHost(t)
	folder := filepath.Join(c.Root, "i1")
	call(t, c, "prepare", map[string]any{"job": "hwint1", "folder": folder, "sessionId": "00000000-0000-0000-0000-000000000001"})
	call(t, c, "start", map[string]any{"job": "hwint1", "folder": folder, "args": []any{"fakeclaude"}, "env": map[string]any{"HW_ID": "hwint1", "BAD": "x"}})
	t.Cleanup(func() { tmuxCall(t, c, "", "kill-session", "-t", "=upa-hw-hwint1") })
	if r := tmuxCall(t, c, "", "has-session", "-t", "=upa-hw-hwint1"); r["code"] != float64(0) {
		t.Fatal(r)
	}
	pane := func() string {
		return tmuxCall(t, c, "", "capture-pane", "-p", "-J", "-t", "=upa-hw-hwint1:", "-S", "-60")["stdout"].(string)
	}
	waitFor(t, "the prompt", 20*time.Second, func() bool { return strings.Contains(pane(), "fake claude ready") })
	// A message: load-buffer (stdin), paste-buffer, Enter.
	tmuxCall(t, c, "hello from kriya", "load-buffer", "-b", "hw-upa-hw-hwint1", "-")
	tmuxCall(t, c, "", "paste-buffer", "-p", "-d", "-b", "hw-upa-hw-hwint1", "-t", "=upa-hw-hwint1:")
	tmuxCall(t, c, "", "send-keys", "-t", "=upa-hw-hwint1:", "Enter")
	waitFor(t, "the echo", 20*time.Second, func() bool { return strings.Contains(pane(), "got: hello from kriya") })
	p := call(t, c, "pane", map[string]any{"job": "hwint1", "lines": 20})
	if p["exists"] != true || p["running"] != true || !strings.Contains(p["text"].(string), "got: hello from kriya") {
		t.Fatalf("%v", p)
	}
	if d := tmuxCall(t, c, "", "display-message", "-p", "-t", "=upa-hw-hwint1:", "#{pane_pid} #{pane_current_command}")["stdout"].(string); !strings.Contains(d, "claude") {
		t.Fatalf("%q", d)
	}
	// The program exits: the session stays (like tmux's `exec bash -l`), not running.
	tmuxCall(t, c, "exit", "load-buffer", "-b", "hw-upa-hw-hwint1", "-")
	tmuxCall(t, c, "", "paste-buffer", "-p", "-d", "-b", "hw-upa-hw-hwint1", "-t", "=upa-hw-hwint1:")
	tmuxCall(t, c, "", "send-keys", "-t", "=upa-hw-hwint1:", "Enter")
	waitFor(t, "the exit", 20*time.Second, func() bool {
		p := call(t, c, "pane", map[string]any{"job": "hwint1"})
		return p["exists"] == true && p["running"] == false
	})
	if !strings.Contains(pane(), "the program exited (code 3)") {
		t.Fatal(pane())
	}
	// Started again in the same session name only after kill-session.
	if _, err := dispatch(c, "start", []byte(`{"job":"hwint1","folder":`+jsonStr(folder)+`,"args":["fakeclaude"]}`)); err == nil {
		t.Fatal("a second session with the same name started")
	}
	if r := tmuxCall(t, c, "", "kill-session", "-t", "=upa-hw-hwint1"); r["code"] != float64(0) {
		t.Fatal(r)
	}
	// Gone at once (the launchpad starts a new session of that name right after kill-session).
	if r := tmuxCall(t, c, "", "has-session", "-t", "=upa-hw-hwint1"); r["code"] == float64(0) {
		t.Fatal("still there right after kill-session")
	}
	call(t, c, "start", map[string]any{"job": "hwint1", "folder": folder, "args": []any{"fakeclaude"}, "env": map[string]any{"HW_ID": "hwint1", "BAD": "x"}})
	waitFor(t, "the restarted prompt", 20*time.Second, func() bool { return strings.Contains(pane(), "fake claude ready") })
	tmuxCall(t, c, "", "kill-session", "-t", "=upa-hw-hwint1")
	// Only the allowed env reached it, the job's state folder is named, and its Kriya Host (R14: the Stop hook runs as
	// this one, also a second one beside ~/.kriya-host), as KRIYA_HOST_JOB_HOME, never KRIYA_HOST_HOME (NAT-SEC5).
	b, _ := os.ReadFile(filepath.Join(jobDir("hwint1"), "spec.json"))
	if strings.Contains(string(b), "BAD=") || !strings.Contains(string(b), "HW_ID=hwint1") || !strings.Contains(string(b), "HW_STATE=") || !strings.Contains(string(b), jobHomeVar+"="+strings.Trim(jsonStr(baseDir()), `"`)) || strings.Contains(string(b), "KRIYA_HOST_HOME=") {
		t.Fatalf("%s", b)
	}
}

// The supervisor answers only with the token from ctl.json.
func TestSupervisorTokenRequired(t *testing.T) {
	c := testHost(t)
	folder := filepath.Join(c.Root, "i2")
	call(t, c, "start", map[string]any{"job": "hwint2", "folder": folder, "args": []any{"fakeclaude"}})
	ctlPath := filepath.Join(jobDir("hwint2"), "ctl.json")
	orig, err := os.ReadFile(ctlPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = os.WriteFile(ctlPath, orig, 0o600)
		jobCall("hwint2", jobReq{Op: "kill"})
	})
	ctl, _ := readCtl("hwint2")
	ctl.Token = "wrong"
	b, _ := json.Marshal(ctl)
	_ = os.WriteFile(filepath.Join(jobDir("hwint2"), "ctl.json"), b, 0o600)
	if jobAlive("hwint2") {
		t.Fatal("answered a wrong token")
	}
}

func jsonStr(s string) string { b, _ := json.Marshal(s); return string(b) }
