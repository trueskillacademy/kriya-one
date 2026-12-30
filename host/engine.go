package main

// Engine jobs (Kriya One 0.4.7, N10): a host worker on Codex CLI or on the Antigravity CLI (agy) on this machine, run
// the way the launchpad runs them on its own host (launchpad/server/codexhost.ts, agyhost.ts): one turn at a time, each
// one `codex exec --json` (then `exec resume <thread>`) or one `agy … --output-format stream-json --print=`, the prompt
// on stdin, its JSONL events to turn.jsonl, its stderr to turn.err, and turn.exit written last (present = the turn is
// over). Kriya writes the files the session reads (Codex: config.toml and AGENTS.md in the job's own CODEX_HOME; agy:
// mcp_config.json and the rule files in the job's own HOME) and follows the turn with enginestate. The turn runs in
// the job supervisor (jobd.go, kind "engine"), so it outlives a restart of this service; jobkill stops it.
//
// The engine is this machine's own, signed in by its owner. Its sign-in is never read: Codex's auth.json is linked
// into the job's CODEX_HOME (a login Codex refreshed is moved back after the turn); agy's HOME links every entry of
// the real home but its own .gemini/config and rule files, as agyproto.ts turnScript does.

import (
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

var (
	reThread     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)
	rePiTools    = regexp.MustCompile(`^[A-Za-z0-9_,]{1,256}$`)
	reEngModel   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._:/()+\[\]-]{0,79}$`)
	reHWToken    = regexp.MustCompile(`^[A-Za-z0-9_-]{20,128}$`)
	reAgyRule    = regexp.MustCompile(`^agy/\.gemini/config/rules/kriya-\d{1,2}\.md$`)
	engineEffort = map[string]bool{"low": true, "medium": true, "high": true, "xhigh": true, "max": true}
)

// engineFiles: the files Kriya may write for an engine job, relative to its state folder.
var engineFiles = map[string]map[string]bool{
	"codex": {"codex/config.toml": true, "codex/AGENTS.md": true},
	"agy":   {"agy/.gemini/config/mcp_config.json": true, "agy/.gemini/GEMINI.md": true},
	// OpenCode (EN1): its config (the model endpoint as provider "kriya", the MCP servers) and the worker's rules.
	"opencode": {"opencode/opencode.json": true, "opencode/AGENTS.md": true},
	// Pi and Qwen Code (EN1, harness_piqwen.go): Pi's agent dir (the endpoint as provider "kriya", the MCP servers,
	// the worker's rules); Qwen Code's home (its settings with the MCP servers, the rules as QWEN.md).
	"pi":   {"pi/models.json": true, "pi/mcp.json": true, "pi/settings.json": true, "pi/AGENTS.md": true},
	"qwen": {"qwen/settings.json": true, "qwen/QWEN.md": true},
}

// headless: the harnesses with no account of their own, on a model endpoint only (EN1).
func headless(id string) bool { return id == "opencode" || id == "pi" || id == "qwen" }

// engineEndpoint: the model endpoint an engine runs on (EN1: harness × model endpoint) instead of its own account.
// The key goes in the turn's env (KRIYA_ENGINE_KEY), never in a file or on a command line.
type engineEndpoint struct{ URL, API, Model, Key string }

var reEndpointURL = regexp.MustCompile(`^https?://[A-Za-z0-9.\-:\[\]]+(/[A-Za-z0-9._~/%-]*)?$`)

func endpointArg(a map[string]any) (*engineEndpoint, error) {
	m, ok := a["endpoint"].(map[string]any)
	if !ok || m == nil {
		return nil, nil
	}
	e := &engineEndpoint{URL: sArg(m, "url"), API: sArg(m, "api"), Model: sArg(m, "model"), Key: sArg(m, "key")}
	if !reEndpointURL.MatchString(e.URL) || len(e.URL) > 300 {
		return nil, fmt.Errorf("%q isn't a model endpoint URL", e.URL)
	}
	if e.API != "openai" && e.API != "anthropic" {
		return nil, errors.New("the endpoint's api is openai or anthropic")
	}
	if !reEngModel.MatchString(e.Model) {
		return nil, fmt.Errorf("%q isn't a model name", e.Model)
	}
	if len(e.Key) > 4096 || strings.ContainsAny(e.Key, "\r\n\x00") {
		return nil, errors.New("bad endpoint key")
	}
	return e, nil
}

// engineJobs: whether this machine runs engine jobs. On Windows the job's HOME has no link any more (NAT-HOST4,
// nolinks.go: copies + sync-back), but Codex and agy jobs there wait for the real-device check: until then only with
// KRIYA_HOST_WINDOWS_ENGINE_JOBS=1 in Kriya Host's environment. Kriya One follows what the machine reports (jobKinds).
func engineJobs() bool {
	return runtime.GOOS != "windows" || os.Getenv("KRIYA_HOST_WINDOWS_ENGINE_JOBS") == "1"
}

const engineWindows = "Codex and Antigravity host workers don't run on Windows machines yet; use Claude Code (harness claude) or a task job there"

// codexAuthDir: where this machine's Codex keeps its sign-in.
func codexAuthDir() string {
	if d := os.Getenv("CODEX_HOME"); d != "" {
		return d
	}
	return filepath.Join(home(), ".codex")
}

// engineBin: the engine's CLI here (the last check's path, else a fresh look), and why it can't run a turn now.
func engineBin(c *Config, id string, ep *engineEndpoint) (string, error) {
	label := map[string]string{"codex": "Codex", "agy": "Antigravity", "opencode": "OpenCode", "pi": "Pi", "qwen": "Qwen Code"}[id]
	var known *EngineInfo
	for _, e := range enginesInfo(c) {
		if e.ID == id {
			e := e
			known = &e
		}
	}
	p := ""
	if known != nil && known.Found {
		p = known.Path
	}
	if p == "" {
		if id == "codex" || headless(id) {
			p = findCLI(id)
		} else {
			p = findCLI("agy", "antigravity")
		}
	}
	if p == "" {
		if headless(id) {
			return "", fmt.Errorf("%s is not installed on this machine: install it from Settings → Devices → Machines (Install), then try again", label)
		}
		return "", fmt.Errorf("%s is not installed on this machine: its owner installs the %s CLI there (and signs in), then tries again", label, label)
	}
	switch id {
	case "opencode", "pi", "qwen":
		if ep == nil {
			return "", fmt.Errorf("%s runs on a model endpoint: the engine names none", label)
		}
	case "codex":
		if ep != nil {
			break // the endpoint's own key, not this machine's Codex sign-in
		}
		// The file's presence only, as codexproto.ts turnScript checks it.
		if !nonEmptyFile(filepath.Join(codexAuthDir(), "auth.json")) {
			return "", errors.New("Codex is not signed in on this machine: its owner runs `codex login` there, then tries again")
		}
	case "agy":
		if known != nil && known.SignedIn != nil && !*known.SignedIn {
			return "", errors.New("Antigravity is not signed in on this machine: its owner runs `agy` there and signs in, then tries again")
		}
	}
	return p, nil
}

// opEngine starts one turn of an engine job: its files, the prompt, then the engine in the supervisor.
func opEngine(c *Config, a map[string]any) (any, error) {
	eng := sArg(a, "engine")
	if !engineJobs() && !headless(eng) {
		return nil, errors.New(engineWindows)
	}
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	if engineFiles[eng] == nil {
		return nil, fmt.Errorf("engine is codex, agy, opencode, pi or qwen, not %q", eng)
	}
	ep, err := endpointArg(a)
	if err != nil {
		return nil, err
	}
	if ep != nil && eng == "agy" {
		return nil, errors.New("Antigravity runs on its own account, not on a model endpoint")
	}
	folder, err := inRoot(c, sArg(a, "folder"))
	if err != nil {
		return nil, err
	}
	prompt := sArg(a, "prompt")
	if strings.TrimSpace(prompt) == "" || len(prompt) > 1<<20 {
		return nil, errors.New("the prompt is required (at most 1 MB)")
	}
	thread := sArg(a, "threadId")
	if thread != "" && !reThread.MatchString(thread) {
		return nil, errors.New("bad thread id")
	}
	model, effort := sArg(a, "model"), sArg(a, "effort")
	if model != "" && !reEngModel.MatchString(model) {
		return nil, fmt.Errorf("%q isn't a model name", model)
	}
	if effort != "" && !engineEffort[effort] {
		return nil, fmt.Errorf("bad effort %q", effort)
	}
	piTools := sArg(a, "tools")
	if piTools != "" && (eng != "pi" || !rePiTools.MatchString(piTools)) {
		return nil, errors.New("bad tools list")
	}
	token := sArg(a, "token")
	if !reHWToken.MatchString(token) {
		return nil, errors.New("bad worker token")
	}
	bin, err := engineBin(c, eng, ep)
	if err != nil {
		return nil, err
	}
	dir := jobDir(job)
	if engineNoLinks && (eng == "agy" || eng == "codex" && ep == nil) {
		if err := signInFolderOK(dir); err != nil {
			return nil, err
		}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	_ = os.Chmod(dir, 0o700)
	// A turn still running (Kriya restarted it): ended first, as a new tmux session replaces the old one.
	if jobAlive(job) {
		_, _ = jobCall(job, jobReq{Op: "kill"})
		for i := 0; i < 100 && jobAlive(job); i++ {
			time.Sleep(50 * time.Millisecond)
		}
	}
	reapJobScopes(job)
	if eng == "agy" {
		_ = os.RemoveAll(filepath.Join(dir, "agy", ".gemini", "config", "rules"))
	}
	files, _ := a["files"].([]any)
	for _, f := range files {
		m, _ := f.(map[string]any)
		name := sArg(m, "name")
		if !engineFiles[eng][name] && !(eng == "agy" && reAgyRule.MatchString(name)) {
			return nil, fmt.Errorf("file %q is not allowed", name)
		}
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			return nil, err
		}
		if err := writeFileAtomic(p, []byte(sArg(m, "content"))); err != nil {
			return nil, err
		}
	}
	for _, n := range []string{"turn.exit", "turn.jsonl", "turn.err"} {
		_ = os.Remove(filepath.Join(dir, n))
	}
	if err := makeJobFolder(c, job, folder); err != nil {
		return nil, fmt.Errorf("can't create %s: %v", folder, err)
	}
	if _, err := inRoot(c, folder); err != nil {
		return nil, err
	}
	sp := jobSpec{Kind: "engine", Dir: folder, Stdout: filepath.Join(dir, "turn.jsonl"), Stderr: filepath.Join(dir, "turn.err"), ExitFile: filepath.Join(dir, "turn.exit")}
	env := append(jobEnv(), "HW_STATE="+dir, "HW_ID="+job)
	switch eng {
	case "codex":
		ch := filepath.Join(dir, "codex")
		if err := os.MkdirAll(ch, 0o700); err != nil {
			return nil, err
		}
		sp.Stdin = filepath.Join(dir, "prompt.txt")
		if err := writeFileAtomic(sp.Stdin, []byte(prompt)); err != nil {
			return nil, err
		}
		sp.Argv = []string{bin, "exec", "--json", "--skip-git-repo-check"}
		if thread != "" {
			sp.Argv = append(sp.Argv, "resume", thread)
		}
		sp.Argv = append(sp.Argv, "-")
		env = append(env, "CODEX_HOME="+ch, "HW_TOKEN="+token)
		if ep != nil {
			// An isolated CODEX_HOME on the endpoint (config.toml's model_providers.kriya): no sign-in linked in.
			_ = os.Remove(filepath.Join(ch, "auth.json"))
			env = append(env, "KRIYA_ENGINE_KEY="+ep.Key)
			break
		}
		auth := filepath.Join(codexAuthDir(), "auth.json")
		link := filepath.Join(ch, "auth.json")
		if engineNoLinks {
			syncFileBack(link, auth) // refreshed in a turn that was cut off
		}
		_ = os.Remove(link)
		if engineNoLinks {
			// NAT-HOST4: a copy, and a refreshed sign-in back after the turn (only while the real one is there).
			if !copyFileIn(auth, link) && !nonEmptyFile(link) {
				return nil, errors.New("can't copy Codex's sign-in into the job")
			}
			sp.Copies = append(sp.Copies, fileCopy{Real: auth, Copy: link})
			break
		}
		if err := os.Symlink(auth, link); err != nil {
			return nil, fmt.Errorf("can't link Codex's sign-in into the job: %v", err)
		}
		sp.AuthFile, sp.AuthLink = auth, link
	case "opencode":
		// `opencode run --format json` (one turn; --session continues it), the prompt on stdin, its config from
		// OPENCODE_CONFIG, its data and state in the job's own folder (sessions stay with the job); the providers it
		// downloads are cached once for every job, beside the harnesses.
		oc := filepath.Join(dir, "opencode")
		for _, d := range []string{"data", "config", "state"} {
			if err := os.MkdirAll(filepath.Join(oc, d), 0o700); err != nil {
				return nil, err
			}
		}
		cache := filepath.Join(harnessPrefix(), "opencode-cache")
		_ = os.MkdirAll(cache, 0o700)
		sp.Stdin = filepath.Join(dir, "prompt.txt")
		if err := writeFileAtomic(sp.Stdin, []byte(prompt)); err != nil {
			return nil, err
		}
		sp.Argv = []string{bin, "run", "--format", "json"}
		// OpenCode 2: --standalone (a server of its own for the run, not its background service that would outlive
		// the turn) and --auto (no permission prompts; opencode.json allows everything too).
		if openCodeMajor(c, bin) >= 2 {
			sp.Argv = append(sp.Argv, "--standalone", "--auto")
		}
		if thread != "" {
			sp.Argv = append(sp.Argv, "--session", thread)
		}
		env = append(env, "OPENCODE_CONFIG="+filepath.Join(oc, "opencode.json"), "XDG_DATA_HOME="+filepath.Join(oc, "data"),
			"XDG_CONFIG_HOME="+filepath.Join(oc, "config"), "XDG_STATE_HOME="+filepath.Join(oc, "state"), "XDG_CACHE_HOME="+cache,
			"OPENCODE_DISABLE_AUTOUPDATE=1", "OPENCODE_DISABLE_LSP_DOWNLOAD=1", "OPENCODE_DISABLE_MODELS_FETCH=1", "OPENCODE_DISABLE_DEFAULT_PLUGINS=1",
			// Not the machine user's own ~/.claude or the project's opencode.json: the worker's config and rules only.
			"OPENCODE_DISABLE_CLAUDE_CODE=1", "OPENCODE_DISABLE_PROJECT_CONFIG=1", "HW_TOKEN="+token, "KRIYA_ENGINE_KEY="+ep.Key)
	case "pi", "qwen":
		argv, extra, err := headlessTurn(eng, dir, thread, token, ep, piTools)
		if err != nil {
			return nil, err
		}
		sp.Stdin = filepath.Join(dir, "prompt.txt")
		if err := writeFileAtomic(sp.Stdin, []byte(prompt)); err != nil {
			return nil, err
		}
		sp.Argv = append([]string{bin}, argv...)
		env = append(env, extra...)
		if eng == "qwen" {
			sp.EndAfter = `"type":"result"`
		}
	case "agy":
		h := filepath.Join(dir, "agy")
		if err := os.MkdirAll(filepath.Join(h, ".gemini", "config"), 0o700); err != nil {
			return nil, err
		}
		_ = os.Chmod(h, 0o700)
		real := home()
		_ = os.MkdirAll(filepath.Join(real, ".gemini", "antigravity-cli"), 0o700)
		if engineNoLinks {
			// NAT-HOST4: copies of what agy needs, never a link (the guarded agy can't cross one on Windows).
			sp.Copies = append(sp.Copies, copyAgyHome(real, h)...)
		} else {
			if err := linkEntries(real, h, map[string]bool{".gemini": true}); err != nil {
				return nil, err
			}
			if err := linkEntries(filepath.Join(real, ".gemini"), filepath.Join(h, ".gemini"), map[string]bool{"config": true, "GEMINI.md": true, "AGENTS.md": true}); err != nil {
				return nil, err
			}
		}
		sp.Stdin = filepath.Join(dir, "prompt.jsonl")
		if err := writeFileAtomic(sp.Stdin, []byte(prompt)); err != nil {
			return nil, err
		}
		sp.Argv = []string{bin, "--output-format", "stream-json", "--input-format", "stream-json", "--dangerously-skip-permissions"}
		if model != "" {
			sp.Argv = append(sp.Argv, "--model", model)
		}
		if effort != "" {
			sp.Argv = append(sp.Argv, "--effort", effort)
		}
		if a["sandbox"] == true {
			sp.Argv = append(sp.Argv, "--sandbox")
		}
		if thread != "" {
			sp.Argv = append(sp.Argv, "--conversation", thread)
		}
		sp.Argv = append(sp.Argv, "--print=")
		env = append(withoutEnv(env, "HOME"), "HOME="+h, "AGY_CLI_DISABLE_AUTO_UPDATE=true")
		if engineNoLinks {
			env = append(withoutEnv(env, "USERPROFILE"), "USERPROFILE="+h) // agy looks for its home there (agyproto.ts agyHomeEnv)
		}
	}
	pol, err := policyArg(a)
	if err != nil {
		return nil, err
	}
	limOverride, err := limitsArg(a)
	if err != nil {
		return nil, err
	}
	effLim := resolveJobLimits(c, limOverride)
	sp.Limits = &effLim
	// Every engine's turn runs inside the guard: Pi and Qwen Code too (their agent dir / QWEN_HOME is in the job's
	// state, read-write; their install read-only).
	gj := guardJob{Job: job, Folder: folder, State: dir, Harness: eng, Progs: []string{bin}}
	switch {
	case eng == "opencode":
		gj.RW = append(gj.RW, filepath.Join(harnessPrefix(), "opencode-cache"))
	case engineNoLinks: // the job has its own copies: the real sign-in folders stay out of it
	case eng == "codex" && ep == nil:
		gj.RW = append(gj.RW, codexAuthDir())
	case eng == "agy":
		gj.RW = append(gj.RW, filepath.Join(home(), ".gemini", "antigravity-cli"))
	}
	if sp.Argv, env, err = guardWrap(c, pol, gj, sp.Argv, env); err != nil {
		return nil, err
	}
	sp.Env = env
	if err := spawnJobd(job, sp); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "stateDir": dir, "startedAt": time.Now().UTC().Format(time.RFC3339)}, nil
}

func withoutEnv(env []string, k string) []string {
	out := env[:0:0]
	for _, e := range env {
		if !strings.HasPrefix(e, k+"=") {
			out = append(out, e)
		}
	}
	return out
}

// linkEntries links every entry of from into to (but those in skip, and those already there), like agyproto.ts.
func linkEntries(from, to string, skip map[string]bool) error {
	ents, err := os.ReadDir(from)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	for _, e := range ents {
		n := e.Name()
		if skip[n] {
			continue
		}
		dst := filepath.Join(to, n)
		if _, err := os.Lstat(dst); err == nil {
			continue
		}
		if err := os.Symlink(filepath.Join(from, n), dst); err != nil {
			return fmt.Errorf("can't link %s into the job's home: %v", n, err)
		}
	}
	return nil
}

// codexAuthBack: Codex replaced the linked sign-in with a refreshed one: that is the login now (codexproto.ts).
func codexAuthBack(auth, link string) {
	st, err := os.Lstat(link)
	if err != nil || st.Mode()&os.ModeSymlink != 0 || !st.Mode().IsRegular() {
		return
	}
	if os.Rename(link, auth) == nil {
		_ = os.Symlink(auth, link)
	}
}

// opEngineState: a turn as Kriya follows it: turn.jsonl from `offset` (base64, at most 512 KB a call; `tail` > 0
// reads its last `tail` bytes instead), whether it still runs, turn.exit, and the end of turn.err.
func opEngineState(a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	dir := jobDir(job)
	out := map[string]any{"exists": false, "running": jobAlive(job), "size": 0, "offset": 0, "chunk": "", "exit": nil, "stderr": ""}
	if _, err := os.Stat(dir); err == nil {
		out["exists"] = true
	}
	off := int64(0)
	if n, ok := a["offset"].(float64); ok && n > 0 {
		off = int64(n)
	}
	if f, err := os.Open(filepath.Join(dir, "turn.jsonl")); err == nil {
		defer f.Close()
		st, _ := f.Stat()
		size := st.Size()
		if t, ok := a["tail"].(float64); ok && t > 0 {
			off = max(0, size-int64(min(t, 1<<20)))
		}
		if off > size {
			off = 0
		}
		_, _ = f.Seek(off, io.SeekStart)
		b, _ := io.ReadAll(io.LimitReader(f, 512<<10))
		out["size"], out["offset"], out["chunk"] = size, off, base64.StdEncoding.EncodeToString(b)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "turn.exit")); err == nil {
		out["exit"] = strings.TrimSpace(string(b))
	}
	if b, err := os.ReadFile(filepath.Join(dir, "turn.err")); err == nil {
		if len(b) > 8<<10 {
			b = b[len(b)-8<<10:]
		}
		out["stderr"] = string(b)
	}
	return out, nil
}

// openCodeMajor: the major version of the OpenCode at bin (the engines' last check, else `--version`).
func openCodeMajor(c *Config, bin string) int {
	for _, e := range enginesInfo(c) {
		if e.ID == "opencode" && e.Path == bin && e.Version != "" {
			return majorOf(e.Version)
		}
	}
	return majorOf(cliVersion(bin))
}
