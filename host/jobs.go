package main

// Where jobs run on this machine, and the calls for the two job kinds:
//   - "claude": Claude Code, driven by Kriya through the same tmux commands everywhere. With tmux (Linux, macOS) they
//     go to tmux; on Windows (no tmux) to the job's supervisor (jobd.go, ConPTY): has-session, capture-pane,
//     display-message, send-keys, load/set/paste-buffer, kill-session and set-option are emulated on it, so Kriya
//     drives a Windows job exactly like a tmux one.
//   - "codex", "agy": a Codex or Antigravity CLI session, one turn at a time in the supervisor (engine.go): engine
//     (start a turn), enginestate (follow it), jobkill.
//   - "task": a fixed script (PowerShell on Windows, sh elsewhere) in the job folder, no AI session, on every OS,
//     through the supervisor: task (start), jobstate (running, exit code, output), jobkill.

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ptyBackend: what interactive (claude) jobs run in here: "tmux", "conpty" (Windows), "jobd" (the supervisor with
// pipes, for tests elsewhere: KRIYA_HOST_PTY=jobd), or "" (none: no tmux).
func ptyBackend() string {
	if runtime.GOOS == "windows" {
		return "conpty"
	}
	if os.Getenv("KRIYA_HOST_PTY") == "jobd" {
		return "jobd"
	}
	if hasTmux() {
		return "tmux"
	}
	return ""
}

var hasTmux = func() bool {
	_, err := lookPath("tmux")
	return err == nil
}

func usesJobd() bool { b := ptyBackend(); return b == "conpty" || b == "jobd" }

// jobKinds: the job kinds this machine can run (each engine's own presence and login are reported apart): claude,
// codex and agy (engine.go, on Windows only when switched on), task.
func jobKinds() []string {
	// OpenCode engine jobs (EN1) need no symlinks, so Windows runs them too.
	k := []string{"opencode", "pi", "qwen", "task"}
	if engineJobs() {
		k = append([]string{"codex", "agy"}, k...)
	}
	if ptyBackend() != "" {
		k = append([]string{"claude"}, k...)
	}
	return k
}

func taskShellName() string {
	if runtime.GOOS == "windows" {
		return "powershell"
	}
	return "sh"
}

// ---------------------------------------------------------------- tmux, emulated on the supervisor

var buffers = struct {
	sync.Mutex
	m map[string]string
}{m: map[string]string{}}

// tmuxKeys: send-keys names as the bytes a terminal sends.
var tmuxKeys = map[string]string{"Enter": "\r", "Escape": "\x1b", "Down": "\x1b[B", "Up": "\x1b[A", "Right": "\x1b[C", "Left": "\x1b[D", "Tab": "\t", "BSpace": "\x7f", "C-c": "\x03"}

func targetJob(t string) string {
	return strings.TrimSuffix(strings.TrimPrefix(t, "=upa-hw-"), ":")
}

// emuTmux runs one checked tmux command (checkTmux) against the job supervisors, with tmux's exit codes.
func emuTmux(args []string, input string) res {
	sub := args[0]
	var job, buf string
	var lines int
	var flags = map[string]bool{}
	var pos []string
	for i := 1; i < len(args); i++ {
		switch a := args[i]; a {
		case "-t":
			i++
			job = targetJob(args[i])
		case "-b":
			i++
			buf = args[i]
		case "-S":
			i++
			n, _ := strconv.Atoi(args[i])
			if n < 0 {
				lines = -n
			}
		case "--":
			pos = append(pos, args[i+1:]...)
			i = len(args)
		default:
			if strings.HasPrefix(a, "-") && a != "-" {
				flags[a] = true
			} else {
				pos = append(pos, a)
			}
		}
	}
	gone := res{Code: 1, Stderr: "can't find session: upa-hw-" + job}
	switch sub {
	case "has-session":
		if jobAlive(job) {
			return res{}
		}
		return gone
	case "capture-pane":
		r, err := jobCall(job, jobReq{Op: "screen", Lines: max(lines, 50)})
		if err != nil {
			return gone
		}
		s, _ := r["text"].(string)
		return res{Stdout: s}
	case "display-message":
		r, err := jobCall(job, jobReq{Op: "status"})
		if err != nil {
			return gone
		}
		cmd := "exited"
		if r["running"] == true {
			cmd = "claude"
		}
		return res{Stdout: fmt.Sprintf("%v %s\n", r["pid"], cmd)}
	case "send-keys":
		var b strings.Builder
		for _, k := range pos {
			b.WriteString(tmuxKeys[k])
		}
		if _, err := jobCall(job, jobReq{Op: "input", Text: b.String()}); err != nil {
			return res{Code: 1, Stderr: err.Error()}
		}
		return res{}
	case "set-buffer":
		if len(pos) == 1 {
			buffers.Lock()
			buffers.m[buf] = pos[0]
			buffers.Unlock()
		}
		return res{}
	case "load-buffer":
		buffers.Lock()
		buffers.m[buf] = input
		buffers.Unlock()
		return res{}
	case "paste-buffer":
		buffers.Lock()
		text, ok := buffers.m[buf]
		if flags["-d"] {
			delete(buffers.m, buf)
		}
		buffers.Unlock()
		if !ok {
			return res{Code: 1, Stderr: "no buffer " + buf}
		}
		r, err := jobCall(job, jobReq{Op: "screen", Lines: 1})
		if err != nil {
			return gone
		}
		// Like tmux: newlines are pasted as carriage returns, and inside bracketed-paste markers when -p is given
		// and the program asked for them.
		text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\n", "\r")
		if flags["-p"] && r["bracketed"] == true {
			text = "\x1b[200~" + text + "\x1b[201~"
		}
		if _, err := jobCall(job, jobReq{Op: "input", Text: text}); err != nil {
			return res{Code: 1, Stderr: err.Error()}
		}
		return res{}
	case "kill-session":
		if _, err := jobCall(job, jobReq{Op: "kill"}); err != nil {
			reapJobScopes(job)
			return gone
		}
		// Like tmux: gone when this returns, so a new session of that name can start right after.
		for i := 0; i < 100 && jobAlive(job); i++ {
			time.Sleep(50 * time.Millisecond)
		}
		reapJobScopes(job)
		return res{}
	case "set-option":
		return res{}
	}
	return res{Code: 1, Stderr: "unsupported"}
}

func paneJobd(job string, lines int) (any, error) {
	r, err := jobCall(job, jobReq{Op: "screen", Lines: lines})
	if err != nil {
		return map[string]any{"exists": false, "running": false, "text": ""}, nil
	}
	return map[string]any{"exists": true, "running": r["running"] == true, "text": r["text"]}, nil
}

// startJobd: Claude Code (argv) in the job folder, in the supervisor, with the Claude token file's token (named in
// the spec, read by the supervisor as it starts the job: the token itself is never in spec.json).
func startJobd(job, folder string, argv []string, env []string, tokenFile string, lim *JobLimits) error {
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return err
	}
	return spawnJobd(job, jobSpec{Kind: "pty", Argv: argv, Dir: folder, Env: env, Cols: 200, Rows: 50, TokenFile: tokenFile, Limits: lim})
}

// ---------------------------------------------------------------- tasks

func opTask(c *Config, a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	folder, err := inRoot(c, sArg(a, "folder"))
	if err != nil {
		return nil, err
	}
	script := sArg(a, "script")
	if strings.TrimSpace(script) == "" || len(script) > 256<<10 {
		return nil, errors.New("the script is required (at most 256 KB)")
	}
	timeout := 3600
	if n, ok := a["timeoutS"].(float64); ok && n > 0 {
		timeout = int(min(n, 7*24*3600))
	}
	dir := jobDir(job)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if jobAlive(job) {
		return nil, fmt.Errorf("job %s is already running", job)
	}
	if err := makeJobFolder(c, job, folder); err != nil {
		return nil, fmt.Errorf("can't create %s: %v", folder, err)
	}
	if _, err := inRoot(c, folder); err != nil {
		return nil, err
	}
	sp := filepath.Join(dir, taskScriptName)
	if err := writeFileAtomic(sp, taskScriptBytes(script)); err != nil {
		return nil, err
	}
	env := append(jobEnv(), "HW_STATE="+dir, "HW_ID="+job, "KRIYA_JOB_FOLDER="+folder)
	pol, err := policyArg(a)
	if err != nil {
		return nil, err
	}
	limOverride, err := limitsArg(a)
	if err != nil {
		return nil, err
	}
	effLim := resolveJobLimits(c, limOverride)
	argv := taskShell(sp)
	if argv, env, err = guardWrap(c, pol, guardJob{Job: job, Folder: folder, State: dir, Harness: "task", Progs: []string{argv[0]}}, argv, env); err != nil {
		return nil, err
	}
	if err := spawnJobd(job, jobSpec{Kind: "task", Argv: argv, Dir: folder, Env: env, TimeoutS: timeout, Limits: &effLim}); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "shell": taskShellName(), "timeoutS": timeout, "startedAt": time.Now().UTC().Format(time.RFC3339)}, nil
}

// opJobState: a supervised job (task or interactive): whether it runs, how it ended, the end of its output.
func opJobState(a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	lines := 200
	if n, ok := a["lines"].(float64); ok && n > 0 && n <= 5000 {
		lines = int(n)
	}
	dir := jobDir(job)
	out := map[string]any{"exists": false, "running": false}
	if r, err := jobCall(job, jobReq{Op: "status"}); err == nil {
		out["exists"], out["running"], out["kind"] = true, r["running"], r["kind"]
	} else if c, cerr := readCtl(job); cerr == nil {
		// NAT-HOST2 (oldwindows 13 Dec: a task job reported "no trace of it (its state folder is gone)" right after Kriya
		// Host reconnected): a supervisor that did not answer is not a job that never was. Still running (a busy PC):
		// running. Gone without an exit code (killed with Kriya Host, a tree kill): ended, with what it printed.
		if _, ok := readJSON(filepath.Join(dir, "exit.json")); !ok {
			if pidRunning(c.Pid) {
				out["exists"], out["running"], out["unanswered"] = true, true, true
			} else {
				_ = writeJSONFile(filepath.Join(dir, "exit.json"), jobExit{Code: -1, Error: fmt.Sprintf("its supervisor (kriya-host jobd, pid %d) ended without an exit code: it was killed (with Kriya Host, or by a tree kill on this computer)", c.Pid), EndedAt: time.Now().UTC().Format(time.RFC3339)})
			}
		}
	}
	if e, ok := readJSON(filepath.Join(dir, "exit.json")); ok {
		out["exists"] = true
		out["exit"] = e
	}
	if _, err := os.Stat(filepath.Join(dir, "output.log")); err == nil {
		out["output"] = tailLines(filepath.Join(dir, "output.log"), lines)
	} else if r, err := jobCall(job, jobReq{Op: "screen", Lines: lines}); err == nil {
		out["output"] = r["text"]
	} else if b, err := os.ReadFile(filepath.Join(dir, "screen.txt")); err == nil {
		out["output"] = string(b)
	}
	return out, nil
}

func opJobKill(a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	_, err = jobCall(job, jobReq{Op: "kill"})
	if err == nil {
		// Wait (a little) for it to be gone, so a state read right after sees the end.
		for i := 0; i < 50 && jobAlive(job); i++ {
			time.Sleep(100 * time.Millisecond)
		}
	}
	reapJobScopes(job)
	return map[string]any{"ok": true, "existed": err == nil}, nil
}
