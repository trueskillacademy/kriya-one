package main

// The calls Kriya may make on this machine, and nothing else: no general shell. Every job lives in tmux session
// upa-hw-<id> on this Kriya Host's own socket (tmuxSock: "kriya-host" for ~/.kriya-host), its folder inside the root chosen at join time, its state in
// ~/.kriya-host/jobs/<id>. Claude Code is this machine's own (`claude`, signed in by its owner).

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// The jobs' tmux socket when set (tests); else tmuxSock().
var tmuxSocket = ""

var reSockJunk = regexp.MustCompile(`[^a-z0-9_-]+`)

// tmuxSock: the jobs' tmux socket: $KRIYA_HOST_TMUX_SOCKET, else one per Kriya Host (NAT-HOST6: two Kriya Hosts on one
// machine shared "kriya-host", each other's jobs and token in one server): the machine's own (~/.kriya-host) keeps
// "kriya-host" (its running jobs are found after an update), ~/.kriya-host-<name> gets "kriya-host-<name>", any other
// folder "kriya-host-<hash of its path>".
func tmuxSock() string {
	if tmuxSocket != "" {
		return tmuxSocket
	}
	if s := os.Getenv("KRIYA_HOST_TMUX_SOCKET"); s != "" {
		return s
	}
	b := baseDir()
	if samePath(b, filepath.Join(home(), ".kriya-host")) {
		return "kriya-host"
	}
	if n := filepath.Base(b); strings.HasPrefix(n, ".kriya-host-") && samePath(filepath.Dir(b), home()) {
		if slug := strings.Trim(reSockJunk.ReplaceAllString(strings.ToLower(strings.TrimPrefix(n, ".kriya-host-")), "-"), "-"); slug != "" && len(slug) <= 28 {
			return "kriya-host-" + slug
		}
	}
	sum := sha256.Sum256([]byte(filepath.Clean(b)))
	return "kriya-host-" + hex.EncodeToString(sum[:])[:12]
}

var (
	reJob    = regexp.MustCompile(`^hw[a-z0-9]{1,16}$`)
	reTarget = regexp.MustCompile(`^=upa-hw-hw[a-z0-9]{1,16}:?$`)
	reBuffer = regexp.MustCompile(`^hw-upa-hw-hw[a-z0-9]{1,16}$`)
	reEnvKey = regexp.MustCompile(`^(HW_ID|HW_LABEL|CLAUDECODE|COLORTERM|CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN|CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT|CLAUDE_CODE_DISABLE_BUNDLED_SKILLS|CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS|CLAUDE_CODE_DISABLE_CLAUDE_MDS)$`)
	keys     = map[string]bool{"Enter": true, "Escape": true, "Down": true, "Up": true, "Left": true, "Right": true, "Tab": true, "BSpace": true, "C-c": true}
)

func dispatch(c *Config, op string, raw json.RawMessage) (any, error) {
	var a map[string]any
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &a); err != nil {
			return nil, err
		}
	}
	if clickerOnly(c) && !clickerOnlyAllows(op) {
		return nil, errClickerOnly
	}
	if appsOnly(c) && !appsOnlyAllows(op) {
		return nil, errAppsOnly
	}
	switch op {
	case "app": // macapp.go: an app made in Kriya, for this Mac
		return opMacApp(c, a)
	case "health":
		return capabilities(c), nil
	case "clicker": // clicker.go: the presenter's status
		return opClicker(c, a)
	case "ping":
		return map[string]any{"ok": true}, nil
	case "tmux":
		return opTmux(a)
	case "pane":
		return opPane(a)
	case "prepare":
		return opPrepare(c, a)
	case "start":
		return opStart(c, a)
	case "stopfile":
		return opStopFile(a)
	case "clearstop":
		job, err := jobArg(a)
		if err != nil {
			return nil, err
		}
		_ = os.Remove(filepath.Join(stateRoot(), job, "stop.json"))
		return map[string]any{"ok": true}, nil
	case "syncin":
		return opSyncIn(c, a)
	case "syncout":
		return opSyncOut(c, a)
	case "tsserve":
		return opTsServe(a)
	case "task":
		return opTask(c, a)
	case "jobstate":
		return opJobState(a)
	case "jobkill":
		return opJobKill(a)
	case "engine": // engine.go: a turn of Codex or agy
		return opEngine(c, a)
	case "harness": // harness.go: install or uninstall a harness (EN1, EN2)
		return opHarness(c, a)
	case "signin": // signin.go: headless engine sign-in on this machine (EN3)
		return opSignin(c, a)
	case "gortex": // gortex.go: the code graph: install, uninstall, status, track, savings (GX)
		return opGortex(c, a)
	case "engineusage": // engineusage.go: how much of Codex's or Antigravity's limits is used
		return opEngineUsage(a)
	case "enginestate":
		return opEngineState(a)
	case "worker.transcript": // transcript.go: a host worker's Claude Code session, paged (0.4.15, proto 2)
		return opWorkerTranscript(c, a)
	case "guardlog": // sandbox.go: what the guard did for a job (HS1)
		return opGuardLog(a)
	case "phonebridge":
		return opPhoneBridge(a)
	case "desktop": // desk.go: the agent drives this machine's desktop (off unless its user enabled it)
		return opDesktop(a)
	case "desktop_setup": // desk_remote.go: Kriya One's Computer control switch (off always; on unless off locally)
		return opDesktopSetup(a)
	case "leftovers": // leftovers.go: what old workers left on the disk; removed only as the owner approved it (HY1)
		return opLeftovers(c, a)
	case "limits": // limits.go: HW-CAP per-machine TasksMax / MemoryMax overrides
		return opLimits(c, a)
	}
	return nil, fmt.Errorf("unknown call %q", op)
}

func sArg(a map[string]any, k string) string {
	s, _ := a[k].(string)
	return s
}

func jobArg(a map[string]any) (string, error) {
	j := sArg(a, "job")
	if !reJob.MatchString(j) {
		return "", fmt.Errorf("bad job id %q", j)
	}
	return j, nil
}

// within: p is dir or inside it (case-insensitively on Windows, where C:\Users\A and c:\users\a are one folder).
func within(p, dir string) bool {
	if runtime.GOOS == "windows" {
		p, dir = strings.ToLower(p), strings.ToLower(dir)
	}
	return p == dir || strings.HasPrefix(p, strings.TrimSuffix(dir, string(filepath.Separator))+string(filepath.Separator))
}

// inRoot: an absolute folder inside the root (also after resolving symlinks, and on Windows junctions, of the part
// that exists). No `..` survives Clean; on Windows a path on another drive or a UNC path is outside the root.
func inRoot(c *Config, p string) (string, error) {
	if p == "" || !filepath.IsAbs(filepath.FromSlash(p)) {
		return "", fmt.Errorf("the folder must be an absolute path")
	}
	clean := filepath.Clean(filepath.FromSlash(p))
	root := filepath.Clean(c.Root)
	if within(root, clean) || !within(clean, root) {
		return "", fmt.Errorf("%s is outside this machine's job root %s", clean, root)
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", fmt.Errorf("the job root %s: %v", root, err)
	}
	// The deepest part that exists must still be inside the root once its symlinks are resolved.
	probe := clean
	for {
		if _, err := os.Lstat(probe); err == nil {
			break
		}
		probe = filepath.Dir(probe)
	}
	// A junction (or another reparse point Go doesn't resolve) on the way is refused outright.
	for q := probe; within(q, root) && q != root; q = filepath.Dir(q) {
		if st, err := os.Lstat(q); err == nil && st.Mode()&os.ModeIrregular != 0 {
			return "", fmt.Errorf("%s leads through %s, which is not a plain folder", clean, q)
		}
	}
	rp, err := filepath.EvalSymlinks(probe)
	if err != nil {
		return "", err
	}
	if !within(rp, realRoot) {
		return "", fmt.Errorf("%s leads outside the job root (symlink)", clean)
	}
	return clean, nil
}

// cleanEnv: the basics of a login for tmux and the jobs, nothing of this service's own environment.
func cleanEnv() []string {
	if runtime.GOOS == "windows" {
		return windowsEnv()
	}
	env := []string{"HOME=" + home(), "PATH=" + os.Getenv("PATH"), "LANG=" + firstNonEmpty(os.Getenv("LANG"), "C.UTF-8"), "TERM=xterm-256color", "SHELL=/bin/bash"}
	user := firstNonEmpty(os.Getenv("USER"), os.Getenv("LOGNAME"))
	if user != "" {
		env = append(env, "USER="+user, "LOGNAME="+user)
	}
	for _, k := range []string{"XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "TZ", "TMPDIR"} {
		if v := os.Getenv(k); v != "" {
			env = append(env, k+"="+v)
		}
	}
	return env
}

// The Windows variables programs need to work at all (a process without SystemRoot can't even use the network), and
// those of the user's profile; nothing else of the service's environment.
var windowsKeep = []string{"SystemRoot", "SystemDrive", "windir", "ComSpec", "PATH", "PATHEXT", "TEMP", "TMP", "USERPROFILE",
	"USERNAME", "USERDOMAIN", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles",
	"ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "PUBLIC",
	"ALLUSERSPROFILE", "OS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER", "NUMBER_OF_PROCESSORS", "PSModulePath",
	"COMPUTERNAME", "LOGONSERVER", "SESSIONNAME", "TZ", "CLAUDE_CODE_GIT_BASH_PATH"}

func windowsEnv() []string {
	env := []string{}
	for _, k := range windowsKeep {
		if v, ok := os.LookupEnv(k); ok {
			env = append(env, k+"="+v)
		}
	}
	return append(env, "HOME="+home(), "TERM=xterm-256color")
}

// jobEnv: the environment a job starts with.
func jobEnv() []string { return cleanEnv() }

var lookPath = exec.LookPath

type res struct {
	Code   int    `json:"code"`
	Stdout string `json:"stdout"`
	Stderr string `json:"stderr"`
}

func run(timeout time.Duration, stdin string, name string, args ...string) res {
	return runEnv(timeout, cleanEnv(), stdin, name, args...)
}

func runEnv(timeout time.Duration, env []string, stdin string, name string, args ...string) res {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = env
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	err := cmd.Run()
	code := 0
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		} else {
			code = 127
			errb.WriteString(err.Error())
		}
	}
	return res{code, out.String(), errb.String()}
}

func tmux(stdin string, args ...string) res {
	return run(15*time.Second, stdin, tmuxBin, append([]string{"-L", tmuxSock()}, args...)...)
}

// The tmux commands Kriya drives a job with, each on the job's own session or buffer only.
var tmuxFlags = map[string]map[string]bool{
	"has-session":     {"-t": true},
	"capture-pane":    {"-p": true, "-J": true, "-t": true, "-S": true},
	"display-message": {"-p": true, "-t": true},
	"send-keys":       {"-t": true},
	"set-buffer":      {"-b": true, "--": true},
	"load-buffer":     {"-b": true},
	"paste-buffer":    {"-p": true, "-d": true, "-b": true, "-t": true},
	"kill-session":    {"-t": true},
	"set-option":      {"-t": true},
}

func checkTmux(args []string) error {
	if len(args) == 0 {
		return errors.New("no tmux command")
	}
	sub := args[0]
	flags, ok := tmuxFlags[sub]
	if !ok {
		return fmt.Errorf("tmux %s is not allowed", sub)
	}
	rest := args[1:]
	var positional []string
	for i := 0; i < len(rest); i++ {
		a := rest[i]
		if sub == "set-buffer" && a == "--" {
			if i != len(rest)-2 {
				return errors.New("set-buffer takes one text")
			}
			return nil
		}
		if strings.HasPrefix(a, "-") && a != "-" {
			if !flags[a] {
				return fmt.Errorf("tmux %s %s is not allowed", sub, a)
			}
			switch a {
			case "-t":
				i++
				if i >= len(rest) || !reTarget.MatchString(rest[i]) {
					return errors.New("tmux target must be a job session")
				}
			case "-b":
				i++
				if i >= len(rest) || !reBuffer.MatchString(rest[i]) {
					return errors.New("tmux buffer must be a job buffer")
				}
			case "-S":
				i++
				if i >= len(rest) || !regexp.MustCompile(`^-?\d{1,6}$`).MatchString(rest[i]) {
					return errors.New("bad -S")
				}
			}
			continue
		}
		positional = append(positional, a)
	}
	switch sub {
	case "send-keys":
		for _, k := range positional {
			if !keys[k] {
				return fmt.Errorf("send-keys %q is not allowed", k)
			}
		}
	case "load-buffer":
		if len(positional) != 1 || positional[0] != "-" {
			return errors.New("load-buffer reads stdin only")
		}
	case "display-message":
		if len(positional) != 1 || positional[0] != "#{pane_pid} #{pane_current_command}" {
			return errors.New("display-message: not that format")
		}
	case "set-option":
		if len(positional) != 2 || positional[0] != "history-limit" {
			return errors.New("set-option: history-limit only")
		}
		if _, err := strconv.Atoi(positional[1]); err != nil {
			return errors.New("set-option: a number")
		}
	default:
		if len(positional) > 0 {
			return fmt.Errorf("tmux %s takes no arguments", sub)
		}
	}
	return nil
}

func opTmux(a map[string]any) (any, error) {
	raw, _ := a["args"].([]any)
	args := make([]string, 0, len(raw))
	for _, x := range raw {
		s, ok := x.(string)
		if !ok {
			return nil, errors.New("tmux args are strings")
		}
		args = append(args, s)
	}
	if err := checkTmux(args); err != nil {
		return nil, err
	}
	if usesJobd() {
		return emuTmux(args, sArg(a, "input")), nil
	}
	r := tmux(sArg(a, "input"), args...)
	if len(args) >= 3 && args[0] == "kill-session" {
		for i := 1; i+1 < len(args); i++ {
			if args[i] == "-t" {
				reapJobScopes(targetJob(args[i+1]))
				break
			}
		}
	}
	return r, nil
}

var reClaude = regexp.MustCompile(`claude|node`)

// running: the pane's process is Claude Code (or has it as a child).
func running(pid, cmd string) bool {
	if reClaude.MatchString(cmd) {
		return true
	}
	if pid == "" {
		return false
	}
	r := run(5*time.Second, "", "ps", "-A", "-o", "ppid=,command=")
	for _, line := range strings.Split(r.Stdout, "\n") {
		f := strings.Fields(line)
		if len(f) >= 2 && f[0] == pid && reClaude.MatchString(strings.Join(f[1:], " ")) {
			return true
		}
	}
	return false
}

func opPane(a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	lines := 120
	if n, ok := a["lines"].(float64); ok && n > 0 && n <= 2000 {
		lines = int(n)
	}
	if usesJobd() {
		return paneJobd(job, lines)
	}
	t := "=upa-hw-" + job
	if tmux("", "has-session", "-t", t).Code != 0 {
		return map[string]any{"exists": false, "running": false, "text": ""}, nil
	}
	d := strings.Fields(tmux("", "display-message", "-p", "-t", t+":", "#{pane_pid} #{pane_current_command}").Stdout)
	pid, cmd := "", ""
	if len(d) > 0 {
		pid = d[0]
		cmd = strings.Join(d[1:], " ")
	}
	text := tmux("", "capture-pane", "-p", "-J", "-t", t+":", "-S", "-"+strconv.Itoa(lines)).Stdout
	return map[string]any{"exists": true, "running": running(pid, cmd), "text": text}, nil
}

func transcriptPath(cwd, sid string) string {
	return transcriptIn(filepath.Join(home(), ".claude"), cwd, sid)
}

func transcriptIn(configDir, cwd, sid string) string {
	return filepath.Join(configDir, "projects", regexp.MustCompile(`[^a-zA-Z0-9]`).ReplaceAllString(filepath.Clean(cwd), "-"), sid+".jsonl")
}

func opPrepare(c *Config, a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	folder, err := inRoot(c, sArg(a, "folder"))
	if err != nil {
		return nil, err
	}
	sid := sArg(a, "sessionId")
	if !regexp.MustCompile(`^[0-9a-f-]{36}$`).MatchString(sid) {
		return nil, errors.New("bad session id")
	}
	dir := filepath.Join(stateRoot(), job)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	_ = os.Chmod(dir, 0o700)
	_ = os.Remove(filepath.Join(dir, "stop.json"))
	files, _ := a["files"].([]any)
	for _, f := range files {
		m, _ := f.(map[string]any)
		name := sArg(m, "name")
		if name != "mcp.json" && name != "settings.json" {
			return nil, fmt.Errorf("file %q is not allowed", name)
		}
		tmp := filepath.Join(dir, "."+name+".tmp")
		if err := os.WriteFile(tmp, []byte(sArg(m, "content")), 0o600); err != nil {
			return nil, err
		}
		if err := os.Rename(tmp, filepath.Join(dir, name)); err != nil {
			return nil, err
		}
	}
	if err := makeJobFolder(c, job, folder); err != nil {
		return nil, fmt.Errorf("can't create %s: %v", folder, err)
	}
	if _, err := inRoot(c, folder); err != nil {
		return nil, err
	}
	tp := transcriptPath(folder, sid)
	if a["endpoint"] == true {
		// Claude Code on a model endpoint (EN1): its own config folder in the job's state (opStart).
		tp = transcriptIn(filepath.Join(dir, "claude-local"), folder, sid)
	}
	// 0.4.15: the session worker.transcript may read (transcript.go), recorded before it exists.
	recordSession(job, folder, sid, a["endpoint"] == true)
	_, terr := os.Stat(tp)
	return map[string]any{"resume": terr == nil, "folder": folder, "stateDir": dir}, nil
}

func shq(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// ensureTmuxServer: the jobs' tmux server outlives this service (its own systemd scope where there is one), and has
// the Claude token file's token in its global environment (tmuxtoken.go).
func ensureTmuxServer(c *Config) {
	if tmux("", "list-sessions").Code == 0 {
		syncTmuxToken(c)
		return
	}
	env := tmuxServerEnv(c)
	start := []string{tmuxBin, "-L", tmuxSock(), "new-session", "-d", "-s", "kriya-host-keepalive", "tail -f /dev/null"}
	if runtime.GOOS == "linux" && tmuxScope {
		if _, err := exec.LookPath("systemd-run"); err == nil {
			r := runEnv(10*time.Second, env, "", "systemd-run", append([]string{"--user", "--scope", "--quiet", "--collect", "--unit=kriya-host-tmux-" + strconv.FormatInt(time.Now().UnixNano(), 10)}, start...)...)
			if r.Code == 0 {
				return
			}
		}
	}
	runEnv(10*time.Second, env, "", start[0], start[1:]...)
}

func opStart(c *Config, a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	folder, err := inRoot(c, sArg(a, "folder"))
	if err != nil {
		return nil, err
	}
	caps := capabilities(c)
	if caps.PTY == "" {
		return nil, errors.New("tmux is not installed on this machine")
	}
	if !caps.Claude.Found {
		return nil, fmt.Errorf("Claude Code is not installed here (%s)", caps.Claude.Path)
	}
	ep, err := endpointArg(a)
	if err != nil {
		return nil, err
	}
	if ep != nil && ep.API != "anthropic" {
		return nil, errors.New("Claude Code talks Anthropic's Messages API only: this endpoint speaks " + ep.API)
	}
	if ep == nil && caps.Claude.Login == "none" {
		return nil, errors.New("Claude Code is not signed in on this machine: its owner runs `claude` and /login")
	}
	raw, _ := a["args"].([]any)
	argv := []string{caps.Claude.Path}
	for _, x := range raw {
		s, ok := x.(string)
		if !ok {
			return nil, errors.New("args are strings")
		}
		argv = append(argv, s)
	}
	dir := filepath.Join(stateRoot(), job)
	var epEnv []string
	if ep != nil {
		if epEnv, err = endpointClaude(dir, folder, ep); err != nil {
			return nil, err
		}
	}
	// HS1: Claude Code inside the guard (its own config on the user's account read-write when it runs on its login).
	pol, err := policyArg(a)
	if err != nil {
		return nil, err
	}
	limOverride, err := limitsArg(a)
	if err != nil {
		return nil, err
	}
	effLim := resolveJobLimits(c, limOverride)
	gj := guardJob{Job: job, Folder: folder, State: dir, Harness: "claude", Progs: []string{caps.Claude.Path}}
	if ep == nil {
		// Its credentials file stays hidden inside (a key file): claudeJobTokenFile hands it the access token.
		gj.RW = append(gj.RW, filepath.Join(home(), ".claude"), filepath.Join(home(), ".claude.json"))
	}
	if argv, _, err = guardWrap(c, pol, gj, argv, nil); err != nil {
		return nil, err
	}
	// Its claude.ai login: the token file, or on a guarded Mac the Keychain's login read here (claudetoken.go).
	tf, err := claudeJobTokenFile(c, job, pol, ep != nil, runtime.GOOS)
	if err != nil {
		return nil, err
	}
	if usesJobd() {
		env := claudeJobEnv(dir) // NAT-SEC5: KRIYA_HOST_JOB_HOME for the hook, never KRIYA_HOST_HOME
		for k, v := range envArg(a) {
			env = append(env, k+"="+v)
		}
		if ep != nil {
			env, tf = append(env, epEnv...), ""
		}
		if err := startJobd(job, folder, argv, env, tf, &effLim); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	}
	// The Claude token file, read by kriya-host claude-exec as the job starts (never on tmux's command line).
	pre := ""
	if ep == nil {
		argv = tokenArgvFile(tf, argv)
	} else {
		// The endpoint's env (its key among it) from a 0600 file the session reads and removes: never on tmux's
		// command line, and it blanks the Claude token the tmux server holds.
		f := filepath.Join(dir, "endpoint.env")
		var b strings.Builder
		for _, kv := range epEnv {
			k, v, _ := strings.Cut(kv, "=")
			b.WriteString(k + "=" + shq(v) + "\n")
		}
		if err := os.WriteFile(f, []byte(b.String()), 0o600); err != nil {
			return nil, err
		}
		pre = "set -a; . " + shq(f) + "; set +a; rm -f " + shq(f) + "; "
	}
	// HW-CAP: isolate the Claude job inside its own systemd --user transient scope where available on Linux.
	reapJobScopes(job)
	if wrapped, unit, ok := wrapScopeArgv(job, effLim, argv); ok {
		argv = wrapped
		recordJobScope(job, unit)
	}
	quoted := make([]string, len(argv))
	for i, s := range argv {
		quoted[i] = shq(s)
	}
	cmd := pre + strings.Join(quoted, " ") + "; echo; echo '[claude exited; Kriya restarts it before the next turn]'; exec bash -l"
	targs := []string{"new-session", "-d", "-s", "upa-hw-" + job, "-x", "200", "-y", "50", "-c", folder, "-e", "HW_STATE=" + dir,
		// R14: the Stop hook (kriya-host hook stop) runs as this Kriya Host, also a second one: else it checks HW_STATE
		// against ~/.kriya-host/jobs, writes no stop.json, and the turn never ends for Kriya. NAT-SEC5: as
		// KRIYA_HOST_JOB_HOME (only the hook reads it), not KRIYA_HOST_HOME, which every command would inherit.
		"-e", jobHomeVar + "=" + baseDir()}
	for k, v := range envArg(a) {
		targs = append(targs, "-e", k+"="+v)
	}
	targs = append(targs, "bash", "-lc", cmd)
	ensureTmuxServer(c)
	if r := tmux("", targs...); r.Code != 0 {
		return nil, fmt.Errorf("tmux new-session: %s", strings.TrimSpace(r.Stderr))
	}
	tmux("", "set-option", "-t", "=upa-hw-"+job, "history-limit", "20000")
	return map[string]any{"ok": true}, nil
}

// envArg: the variables Kriya may set for a job (reEnvKey), nothing else.
func envArg(a map[string]any) map[string]string {
	out := map[string]string{}
	env, _ := a["env"].(map[string]any)
	for k, v := range env {
		s, ok := v.(string)
		if ok && reEnvKey.MatchString(k) {
			out[k] = s
		}
	}
	return out
}

func readJSON(p string) (any, bool) {
	b, err := os.ReadFile(p)
	if err != nil {
		return nil, false
	}
	var v any
	if json.Unmarshal(b, &v) != nil {
		return map[string]any{}, true
	}
	return v, true
}

func opStopFile(a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(stateRoot(), job)
	status, _ := readJSON(filepath.Join(dir, "status.json"))
	stop, present := readJSON(filepath.Join(dir, "stop.json"))
	return map[string]any{"status": status, "stop": stop, "present": present}, nil
}

// ---------------------------------------------------------------- hooks (Claude Code calls these in a job)

func cmdHook(args []string) {
	hookHome()
	in, _ := io.ReadAll(io.LimitReader(os.Stdin, 4<<20))
	kind := ""
	if len(args) > 0 {
		kind = args[0]
	}
	dir := os.Getenv("HW_STATE")
	name := map[string]string{"statusline": "status.json", "stop": "stop.json"}[kind]
	if dir != "" && name != "" && within(filepath.Clean(dir), stateRoot()) && filepath.Clean(dir) != stateRoot() {
		tmp := filepath.Join(dir, name+".tmp")
		if os.WriteFile(tmp, in, 0o600) == nil {
			_ = os.Rename(tmp, filepath.Join(dir, name))
		}
	}
	if kind == "statusline" {
		var s struct {
			Model struct {
				DisplayName string `json:"display_name"`
			} `json:"model"`
			Cost struct {
				Total float64 `json:"total_cost_usd"`
			} `json:"cost"`
			Ctx struct {
				Used float64 `json:"used_percentage"`
			} `json:"context_window"`
		}
		_ = json.Unmarshal(in, &s)
		fmt.Printf("%s · %s · $%.2f · context %.0f%%\n", firstNonEmpty(os.Getenv("HW_LABEL"), "host worker"), s.Model.DisplayName, s.Cost.Total, s.Ctx.Used)
	}
}

// endpointClaude: Claude Code on a model endpoint (EN1; launchpad/server/localproto.ts localEnv, the same variables):
// its own config folder in the job's state (no login in it; onboarding done, the folder trusted), every model alias
// the endpoint's model, the Claude credentials blanked so nothing reaches or bills the Claude plan.
func endpointClaude(dir, folder string, ep *engineEndpoint) ([]string, error) {
	cd := filepath.Join(dir, "claude-local")
	if err := os.MkdirAll(cd, 0o700); err != nil {
		return nil, err
	}
	if _, err := os.Stat(filepath.Join(cd, ".claude.json")); err != nil {
		seed, _ := json.Marshal(map[string]any{"hasCompletedOnboarding": true, "theme": "dark", "projects": map[string]any{folder: map[string]any{"hasTrustDialogAccepted": true}}})
		if err := os.WriteFile(filepath.Join(cd, ".claude.json"), seed, 0o600); err != nil {
			return nil, err
		}
	}
	key := ep.Key
	if key == "" {
		key = "local-no-key"
	}
	m := ep.Model
	return []string{"CLAUDE_CONFIG_DIR=" + cd, "ANTHROPIC_BASE_URL=" + strings.TrimRight(ep.URL, "/"), "ANTHROPIC_AUTH_TOKEN=" + key,
		"ANTHROPIC_MODEL=" + m, "ANTHROPIC_SMALL_FAST_MODEL=" + m, "ANTHROPIC_DEFAULT_OPUS_MODEL=" + m, "ANTHROPIC_DEFAULT_SONNET_MODEL=" + m,
		"ANTHROPIC_DEFAULT_HAIKU_MODEL=" + m, "ANTHROPIC_DEFAULT_FABLE_MODEL=" + m, "CLAUDE_CODE_SUBAGENT_MODEL=" + m,
		"ANTHROPIC_API_KEY=", "CLAUDE_CODE_OAUTH_TOKEN=", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1"}, nil
}
