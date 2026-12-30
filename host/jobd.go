package main

// Job sessions without tmux: `kriya-host jobd <job>` is a small supervisor, started detached from the service (so a
// restart of kriya-host leaves the job running), that owns one job's process and its screen:
//   - kind "pty": an interactive program (Claude Code) in a pseudo-console (Windows ConPTY; elsewhere plain pipes, used
//     by the tests), its output fed through a terminal emulator (vt.go) so the last lines can be read like a tmux pane;
//     input typed into it. When the program exits the supervisor stays, like tmux's `exec bash -l`, until it is killed.
//   - kind "task": a fixed script (PowerShell on Windows, sh elsewhere) with its output captured to output.log, an exit
//     code, a timeout; the supervisor exits with it.
//   - kind "engine": one turn of Codex or agy (engine.go), stdin, stdout and stderr files; the supervisor exits with
//     it, after writing turn.exit. Its spec.json (which holds the worker's token) is removed once read.
// The supervisor listens on 127.0.0.1 (a random port) and answers one JSON request per connection, only with the
// random token it wrote to ctl.json in the job's state folder (~/.kriya-host/jobs/<id>, 0700): status, screen, input,
// kill. State files there: spec.json (what to run), ctl.json, exit.json (when it ended), output.log, screen.txt.

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type jobSpec struct {
	Kind     string   `json:"kind"` // pty | task
	Argv     []string `json:"argv"`
	Dir      string   `json:"dir"`
	Env      []string `json:"env"`
	Cols     int      `json:"cols"`
	Rows     int      `json:"rows"`
	TimeoutS int      `json:"timeoutS,omitempty"`
	// The Claude token file (claudetoken.go): its token is added to Env when the job starts.
	TokenFile string `json:"tokenFile,omitempty"`
	// Kind "engine" (engine.go): stdin, stdout and stderr are files; ExitFile gets the exit code once it ended (after
	// a refreshed Codex sign-in at AuthLink went back to AuthFile).
	Stdin    string `json:"stdin,omitempty"`
	Stdout   string `json:"stdout,omitempty"`
	Stderr   string `json:"stderr,omitempty"`
	ExitFile string `json:"exitFile,omitempty"`
	AuthFile string `json:"authFile,omitempty"`
	AuthLink string `json:"authLink,omitempty"`
	// NAT-HOST4 (Windows): files copied into the job instead of linked; a newer copy goes back after the turn.
	Copies []fileCopy `json:"copies,omitempty"`
	// EndAfter: the final event's marker in Stdout (Qwen Code's `"type":"result"`). A CLI still up LingerS seconds after
	// it (Qwen Code 0.29.4 waits ~45 s for its HTTP MCP client to close) is ended, and the turn counts as that event says.
	EndAfter string `json:"endAfter,omitempty"`
	LingerS  int    `json:"lingerS,omitempty"`
	// HW-CAP: optional transient systemd --user scope name and effective limits (limits.go).
	ScopeUnit string     `json:"scopeUnit,omitempty"`
	Limits    *JobLimits `json:"limits,omitempty"`
}

type jobCtl struct {
	Pid   int    `json:"pid"`
	Port  int    `json:"port"`
	Token string `json:"token"`
}

type jobExit struct {
	Code     int    `json:"code"`
	TimedOut bool   `json:"timedOut,omitempty"`
	Killed   bool   `json:"killed,omitempty"`
	Error    string `json:"error,omitempty"`
	EndedAt  string `json:"endedAt"`
}

type jobReq struct {
	Token string `json:"token"`
	Op    string `json:"op"`
	Text  string `json:"text,omitempty"`
	Lines int    `json:"lines,omitempty"`
}

// child: the job's process, however it was started (proc_*.go).
type child interface {
	Input(b []byte) error
	Output() io.Reader
	Wait() (int, error)
	Kill()
	Pid() int
	Close()
}

func jobDir(job string) string { return filepath.Join(stateRoot(), job) }

func writeFileAtomic(p string, b []byte) error {
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

func writeJSONFile(p string, v any) error {
	b, _ := json.MarshalIndent(v, "", "  ")
	return writeFileAtomic(p, b)
}

// ---------------------------------------------------------------- the supervisor

func cmdJobd(args []string) {
	if len(args) != 1 || !reJob.MatchString(args[0]) {
		fail("jobd <job>")
	}
	if err := jobd(args[0]); err != nil {
		fmt.Fprintln(os.Stderr, "kriya-host jobd:", err)
		os.Exit(1)
	}
}

func jobd(job string) error {
	dir := jobDir(job)
	b, err := os.ReadFile(filepath.Join(dir, "spec.json"))
	if err != nil {
		return err
	}
	var sp jobSpec
	if err := json.Unmarshal(b, &sp); err != nil {
		return err
	}
	if sp.Cols <= 0 {
		sp.Cols = 200
	}
	if sp.Rows <= 0 {
		sp.Rows = 50
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	tb := make([]byte, 24)
	_, _ = rand.Read(tb)
	token := hex.EncodeToString(tb)
	exitPath := filepath.Join(dir, "exit.json")
	_ = os.Remove(exitPath)

	var ch child
	if sp.Kind == "task" {
		ch, err = startTask(sp)
	} else if sp.Kind == "engine" {
		_ = os.Remove(filepath.Join(dir, "spec.json"))
		ch, err = startEngine(sp)
	} else {
		if sp.TokenFile != "" {
			sp.Env = withClaudeToken(sp.TokenFile, sp.Env)
		}
		ch, err = startPTY(sp)
	}
	if err != nil {
		_ = writeJSONFile(exitPath, jobExit{Code: -1, Error: err.Error(), EndedAt: time.Now().UTC().Format(time.RFC3339)})
		if sp.Kind == "engine" {
			endEngine(sp, -1, err.Error())
		}
		ln.Close()
		return err
	}
	vt := newVterm(sp.Cols, sp.Rows, 20000)
	var mu sync.Mutex
	var ended *jobExit
	killed, timedOut, afterEnd := false, false, false
	outDone := make(chan struct{})
	go func() {
		defer close(outDone)
		var w io.Writer = vt
		if sp.Kind == "task" {
			if f, err := os.OpenFile(filepath.Join(dir, "output.log"), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600); err == nil {
				defer f.Close()
				w = io.MultiWriter(vt, &capWriter{w: f, left: 64 << 20})
			}
		}
		_, _ = io.Copy(w, ch.Output())
	}()
	if err := writeJSONFile(filepath.Join(dir, "ctl.json"), jobCtl{Pid: os.Getpid(), Port: ln.Addr().(*net.TCPAddr).Port, Token: token}); err != nil {
		ch.Kill()
		return err
	}
	if sp.TimeoutS > 0 {
		time.AfterFunc(time.Duration(sp.TimeoutS)*time.Second, func() {
			mu.Lock()
			done := ended != nil
			if !done {
				timedOut = true
			}
			mu.Unlock()
			if !done {
				ch.Kill()
			}
		})
	}
	if sp.Kind == "engine" && sp.EndAfter != "" && sp.Stdout != "" {
		go func() {
			for {
				time.Sleep(time.Second)
				mu.Lock()
				done := ended != nil
				mu.Unlock()
				if done {
					return
				}
				if b, err := os.ReadFile(sp.Stdout); err == nil && strings.Contains(string(b), sp.EndAfter) {
					break
				}
			}
			linger := sp.LingerS
			if linger <= 0 {
				linger = 5
			}
			time.Sleep(time.Duration(linger) * time.Second)
			mu.Lock()
			done := ended != nil
			if !done {
				afterEnd = true
			}
			mu.Unlock()
			if !done {
				ch.Kill()
			}
		}()
	}
	quit := make(chan struct{})
	var quitOnce sync.Once
	stop := func() { quitOnce.Do(func() { close(quit); ln.Close() }) }
	go func() {
		code, werr := ch.Wait()
		// The rest of the output (a pseudo-console flushes it when closed).
		ch.Close()
		select {
		case <-outDone:
		case <-time.After(3 * time.Second):
		}
		mu.Lock()
		if afterEnd {
			code = 0 // its final event was written: the turn is what that says
		}
		e := jobExit{Code: code, TimedOut: timedOut, Killed: killed, EndedAt: time.Now().UTC().Format(time.RFC3339)}
		if werr != nil {
			e.Error = werr.Error()
		}
		ended = &e
		mu.Unlock()
		if sp.Kind == "engine" {
			endEngine(sp, code, "")
		} else if sp.Kind != "task" {
			_, _ = vt.Write([]byte(fmt.Sprintf("\r\n[the program exited (code %d); Kriya restarts it before the next turn]\r\n", code)))
		}
		_ = writeFileAtomic(filepath.Join(dir, "screen.txt"), []byte(vt.Lines(2000)))
		_ = writeJSONFile(exitPath, e)
		if sp.Kind == "task" || sp.Kind == "engine" || killed {
			stop()
		}
	}()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_ = c.SetDeadline(time.Now().Add(20 * time.Second))
				line, err := bufio.NewReader(io.LimitReader(c, 8<<20)).ReadBytes('\n')
				if err != nil && len(line) == 0 {
					return
				}
				var r jobReq
				if json.Unmarshal(line, &r) != nil || r.Token != token {
					_ = json.NewEncoder(c).Encode(map[string]any{"error": "refused"})
					return
				}
				mu.Lock()
				running := ended == nil
				code := -1
				if ended != nil {
					code = ended.Code
				}
				mu.Unlock()
				out := map[string]any{"ok": true, "running": running, "pid": ch.Pid(), "kind": sp.Kind}
				if !running {
					out["exitCode"] = code
				}
				switch r.Op {
				case "status":
				case "screen":
					out["text"] = vt.Lines(r.Lines)
					out["bracketed"] = vt.Bracketed()
				case "input":
					if !running {
						out = map[string]any{"error": "the program has exited"}
					} else if err := ch.Input([]byte(r.Text)); err != nil {
						out = map[string]any{"error": err.Error()}
					}
				case "kill":
					mu.Lock()
					killed = true
					mu.Unlock()
					ch.Kill()
					if !running {
						stop()
					}
				default:
					out = map[string]any{"error": "unknown op"}
				}
				_ = json.NewEncoder(c).Encode(out)
			}(c)
		}
	}()
	<-quit
	// Let the last answer go out.
	time.Sleep(200 * time.Millisecond)
	return nil
}

// endEngine: an engine turn ended: the sign-in back where it lives, the prompt gone, turn.exit written last.
func endEngine(sp jobSpec, code int, why string) {
	if sp.AuthFile != "" && sp.AuthLink != "" {
		codexAuthBack(sp.AuthFile, sp.AuthLink)
	}
	syncCopiesBack(sp.Copies)
	dropCopies(sp.Copies)
	if sp.Stdin != "" {
		_ = os.Remove(sp.Stdin)
	}
	if why != "" && sp.Stderr != "" {
		if f, err := os.OpenFile(sp.Stderr, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			fmt.Fprintln(f, why)
			f.Close()
		}
	}
	if sp.ExitFile != "" {
		_ = writeFileAtomic(sp.ExitFile, []byte(fmt.Sprintf("%d\n", code)))
	}
}

// capWriter writes up to `left` bytes, then drops the rest (output.log stays bounded).
type capWriter struct {
	w    io.Writer
	left int64
}

func (c *capWriter) Write(p []byte) (int, error) {
	if c.left > 0 {
		n := int64(len(p))
		if n > c.left {
			n = c.left
		}
		_, _ = c.w.Write(p[:n])
		c.left -= n
	}
	return len(p), nil
}

// ---------------------------------------------------------------- the service's side

func readCtl(job string) (*jobCtl, error) {
	b, err := os.ReadFile(filepath.Join(jobDir(job), "ctl.json"))
	if err != nil {
		return nil, err
	}
	var c jobCtl
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, err
	}
	return &c, nil
}

var errNoJob = errors.New("no such job session")

// jobCallTimeout: how long one request to a job's supervisor may take (the tests shorten it).
var jobCallTimeout = 20 * time.Second

// jobCall: one request to the job's supervisor; errNoJob when there is none (never started, ended, or gone).
func jobCall(job string, r jobReq) (map[string]any, error) {
	c, err := readCtl(job)
	if err != nil {
		return nil, errNoJob
	}
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", c.Port), 3*time.Second)
	if err != nil {
		return nil, errNoJob
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(jobCallTimeout))
	r.Token = c.Token
	b, _ := json.Marshal(r)
	if _, err := conn.Write(append(b, '\n')); err != nil {
		return nil, errNoJob
	}
	var out map[string]any
	if err := json.NewDecoder(conn).Decode(&out); err != nil {
		return nil, errNoJob
	}
	if e, ok := out["error"].(string); ok {
		if e == "refused" {
			return nil, errNoJob
		}
		return out, errors.New(e)
	}
	return out, nil
}

func jobAlive(job string) bool {
	_, err := jobCall(job, jobReq{Op: "status"})
	return err == nil
}

// spawnJobd writes the spec and starts the supervisor detached; it returns once the supervisor answers.
func spawnJobd(job string, sp jobSpec) error {
	dir := jobDir(job)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if jobAlive(job) {
		return fmt.Errorf("duplicate session: upa-hw-%s", job)
	}
	for _, f := range []string{"ctl.json", "exit.json", "screen.txt", "output.log"} {
		_ = os.Remove(filepath.Join(dir, f))
	}
	// HW-CAP: assign a transient systemd --user scope when available on Linux.
	if sp.ScopeUnit == "" && scopeAvailable() {
		reapJobScopes(job)
		sp.ScopeUnit = scopeUnitName(job)
		recordJobScope(job, sp.ScopeUnit)
	}
	if err := writeJSONFile(filepath.Join(dir, "spec.json"), sp); err != nil {
		return err
	}
	logf, err := os.OpenFile(filepath.Join(dir, "jobd.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer logf.Close()
	cmd, err := startDetached(func() *exec.Cmd {
		c := exec.Command(exePath(), "jobd", job)
		c.Dir = dir
		c.Stdout, c.Stderr = logf, logf
		c.Env = os.Environ()
		return c
	})
	if err != nil {
		return err
	}
	pid := cmd.Process.Pid
	done := make(chan struct{})
	go func() { _ = cmd.Wait(); close(done) }()
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		if jobAlive(job) {
			return nil
		}
		select {
		case <-done:
			if e, ok := readJSON(filepath.Join(dir, "exit.json")); ok {
				if m, _ := e.(map[string]any); m != nil && m["error"] != nil {
					return fmt.Errorf("could not start the job: %v", m["error"])
				}
				// A task that ended at once is fine.
				return nil
			}
			b, _ := os.ReadFile(filepath.Join(dir, "jobd.log"))
			return fmt.Errorf("the job supervisor exited: %s", strings.TrimSpace(lastLine(string(b))))
		case <-time.After(100 * time.Millisecond):
		}
	}
	return fmt.Errorf("the job supervisor (pid %d) did not come up", pid)
}

func lastLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.LastIndex(s, "\n"); i >= 0 {
		return s[i+1:]
	}
	return s
}

// tailLines: the last n lines of a file (at most its last 256 KB), CRLF read as LF.
func tailLines(p string, n int) string {
	f, err := os.Open(p)
	if err != nil {
		return ""
	}
	defer f.Close()
	st, _ := f.Stat()
	off := int64(0)
	if st != nil && st.Size() > 256<<10 {
		off = st.Size() - 256<<10
	}
	_, _ = f.Seek(off, io.SeekStart)
	b, _ := io.ReadAll(f)
	s := strings.ReplaceAll(string(b), "\r\n", "\n")
	lines := strings.Split(strings.TrimRight(s, "\n"), "\n")
	if n > 0 && len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}
