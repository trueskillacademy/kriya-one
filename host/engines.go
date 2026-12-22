package main

// The coding-agent engines installed on this machine (Kriya One 0.4.5, N2d): Claude Code, Codex, Antigravity (agy)
// and Gemini CLI, each with its version, whether it is signed in and, where that is cheap, its models. Reported in the
// caps (`engines`), so Kriya lists them per machine and the assistant can pick a machine by engine.
//
// Checked again on every connect (first time and reconnect) and every 10 minutes, in the background: a probe never
// holds up the hello or the 30 s caps. The sign-in check only looks whether a login exists (a file, an env variable,
// or `agy models` answering); it never reads a credential. Codex's models come from its own models_cache.json (only
// the model slugs and effort levels are read from it).

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

type EngineInfo struct {
	ID    string `json:"id"` // claude, codex, agy, gemini, opencode
	Label string `json:"label"`
	Found bool   `json:"found"`
	Path  string `json:"path,omitempty"`
	// kriya: installed by this kriya-host (harness.go, under its own folder); user: the machine's own install.
	By string `json:"by,omitempty"`
	// `<cli> --version`, the version number only; empty when it didn't answer.
	Version string `json:"version,omitempty"`
	// nil: unknown (the check didn't answer).
	SignedIn *bool `json:"signedIn"`
	// How it is signed in: credentials (its login file), env (a key in this service's env), probe (it answered), …
	Login   string   `json:"login,omitempty"`
	Models  []string `json:"models,omitempty"`
	Efforts []string `json:"efforts,omitempty"`
	// What each of Claude Code's models means now (claudemodels.go); absent: only its aliases are known.
	ModelInfo []EngineModel `json:"modelInfo,omitempty"`
	// When this machine checked it (RFC 3339).
	CheckedAt string `json:"checkedAt,omitempty"`
	// Codex on Linux: whether its sandbox (workspace-write: bubblewrap, which needs unprivileged user namespaces) can
	// start here, and if not the line it said (nil: unknown). A Codex host worker that keeps its sandbox needs it.
	Sandbox    *bool  `json:"sandbox,omitempty"`
	SandboxWhy string `json:"sandboxWhy,omitempty"`
}

const enginesEvery = 10 * time.Minute

// A model id or effort as a CLI names it (nothing else from a file or an output goes into the caps).
var reSignedOut = regexp.MustCompile(`(?i)sign in|not signed in|not logged in|log in`)

// A CLI's version, also as "v2.4.4" (OpenCode 2 prints "opencode v2.4.4").
var reCLIVersion = regexp.MustCompile(`(?:\b|\bv)(\d+\.\d+\.\d+)\b`)

var reModelID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/()+-]{0,79}$`)

var engState struct {
	sync.Mutex
	at       time.Time
	list     []EngineInfo
	probing  bool
	onChange func() // the connection's "send the caps now" (session in main.go)
}

// enginesInfo: the last check (empty until the first one ends); a check older than 10 minutes starts a new one.
func enginesInfo(c *Config) []EngineInfo {
	engState.Lock()
	stale := time.Since(engState.at) > enginesEvery
	out := append([]EngineInfo(nil), engState.list...)
	engState.Unlock()
	if stale {
		enginesRefresh(c, nil)
	}
	return out
}

// enginesRefresh checks every engine again in the background (one check at a time); done runs when it ends, and so
// does the connection's onChange when the list changed.
func enginesRefresh(c *Config, done func()) {
	engState.Lock()
	if engState.probing {
		engState.Unlock()
		return
	}
	engState.probing = true
	engState.Unlock()
	go func() {
		list := probeEngines(c)
		engState.Lock()
		changed := !sameEngines(engState.list, list)
		engState.list, engState.at, engState.probing = list, time.Now(), false
		notify := engState.onChange
		engState.Unlock()
		if done != nil {
			done()
		}
		if changed && notify != nil {
			notify()
		}
	}()
}

func sameEngines(a, b []EngineInfo) bool {
	strip := func(l []EngineInfo) string {
		cp := append([]EngineInfo(nil), l...)
		for i := range cp {
			cp[i].CheckedAt = ""
		}
		j, _ := json.Marshal(cp)
		return string(j)
	}
	return strip(a) == strip(b)
}

// probeEngines checks each engine now (seconds: agy models answers over the network).
func probeEngines(c *Config) []EngineInfo {
	now := time.Now().UTC().Format(time.RFC3339)
	ci := claude(c)
	cl := EngineInfo{ID: "claude", Label: "Claude Code", Found: ci.Found, Path: ci.Path, Version: ci.Version, Login: ci.Login, CheckedAt: now}
	cl.SignedIn = boolp(ci.Login != "none")
	if ci.Login == "none" {
		cl.Login = ""
	}
	cl.Models, cl.ModelInfo = claudeModels(ci)
	cl.Efforts = []string{"low", "medium", "high", "xhigh", "max"}
	list := []EngineInfo{cl, probeCodex(now), probeAgy(now), probeGemini(now), probeOpenCode(now), probeHeadless("pi", "Pi", now), probeHeadless("qwen", "Qwen Code", now)}
	for i := range list {
		if list[i].Found {
			list[i].By = installedBy(list[i].Path)
		}
	}
	return list
}

func boolp(b bool) *bool { return &b }

// findCLI: the CLI on the service's PATH, else in the places installers put it (the service's PATH is often short).
func findCLI(names ...string) string {
	for _, n := range names {
		if p, err := exec.LookPath(n); err == nil {
			return p
		}
	}
	h := home()
	for _, n := range names {
		if runtime.GOOS == "windows" {
			n += ".cmd"
		}
		for _, d := range []string{harnessBinDir(), filepath.Join(h, ".local", "bin"), filepath.Join(h, ".npm-global", "bin"), filepath.Join(h, "bin"), "/usr/local/bin", "/opt/homebrew/bin", filepath.Join(h, "AppData", "Roaming", "npm")} {
			p := filepath.Join(d, n)
			if st, err := os.Stat(p); err == nil && !st.IsDir() && (runtime.GOOS == "windows" || st.Mode()&0o111 != 0) {
				return p
			}
		}
	}
	return ""
}

func cliVersion(p string) string {
	if p == "" {
		return ""
	}
	r := run(15*time.Second, "", p, "--version")
	if m := reCLIVersion.FindStringSubmatch(r.Stdout + " " + r.Stderr); r.Code == 0 && m != nil {
		return m[1]
	}
	return ""
}

func nonEmptyFile(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir() && st.Size() > 0
}

func probeCodex(now string) EngineInfo {
	e := EngineInfo{ID: "codex", Label: "Codex", CheckedAt: now}
	e.Path = findCLI("codex")
	e.Found = e.Path != ""
	if !e.Found {
		return e
	}
	e.Version = cliVersion(e.Path)
	dir := os.Getenv("CODEX_HOME")
	if dir == "" {
		dir = filepath.Join(home(), ".codex")
	}
	switch {
	case nonEmptyFile(filepath.Join(dir, "auth.json")):
		e.SignedIn, e.Login = boolp(true), "credentials"
	case os.Getenv("OPENAI_API_KEY") != "" || os.Getenv("CODEX_API_KEY") != "":
		e.SignedIn, e.Login = boolp(true), "env"
	default:
		e.SignedIn = boolp(false)
	}
	e.Models, e.Efforts = codexModels(filepath.Join(dir, "models_cache.json"))
	if runtime.GOOS == "linux" {
		e.Sandbox, e.SandboxWhy = codexSandbox(e.Path)
	}
	return e
}

// A sandbox that can't start (as opposed to a Codex without the `sandbox` command: unknown).
var reSandboxFail = regexp.MustCompile(`(?i)bwrap|landlock|seccomp|namespace|uid map|RTM_NEWADDR|operation not permitted`)

// codexSandbox runs `true` in Codex's own workspace-write sandbox: Ubuntu 24.04 and later block the unprivileged user
// namespaces it needs (kernel.apparmor_restrict_unprivileged_userns), and then every command of a sandboxed Codex
// fails. Nothing else runs; no model, no network.
func codexSandbox(p string) (*bool, string) {
	r := run(20*time.Second, "", p, "sandbox", "-c", `sandbox_mode="workspace-write"`, "--", "true")
	if r.Code == 0 {
		return boolp(true), ""
	}
	out := strings.TrimSpace(r.Stderr + "\n" + r.Stdout)
	if !reSandboxFail.MatchString(out) {
		return nil, ""
	}
	why := ""
	for _, l := range strings.Split(out, "\n") {
		if reSandboxFail.MatchString(l) {
			why = strings.TrimSpace(l)
			break
		}
	}
	why = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return ' '
		}
		return r
	}, why)
	if len(why) > 160 {
		why = why[:160]
	}
	return boolp(false), why
}

// codexModels: the listed model slugs and the effort levels of Codex's own models cache (nothing else of it).
func codexModels(p string) ([]string, []string) {
	b, err := os.ReadFile(p)
	if err != nil || len(b) > 4<<20 {
		return nil, nil
	}
	var doc struct {
		Models []struct {
			Slug       string `json:"slug"`
			Visibility string `json:"visibility"`
			Levels     []struct {
				Effort string `json:"effort"`
			} `json:"supported_reasoning_levels"`
		} `json:"models"`
	}
	if json.Unmarshal(b, &doc) != nil {
		return nil, nil
	}
	var models, efforts []string
	seen := map[string]bool{}
	for _, m := range doc.Models {
		if m.Slug == "" || (m.Visibility != "" && m.Visibility != "list") || !reModelID.MatchString(m.Slug) || len(models) >= 40 {
			continue
		}
		models = append(models, m.Slug)
		for _, l := range m.Levels {
			if l.Effort != "" && !seen[l.Effort] && reModelID.MatchString(l.Effort) {
				seen[l.Effort] = true
				efforts = append(efforts, l.Effort)
			}
		}
	}
	return models, efforts
}

func probeAgy(now string) EngineInfo {
	e := EngineInfo{ID: "agy", Label: "Antigravity", CheckedAt: now}
	e.Path = findCLI("agy", "antigravity")
	e.Found = e.Path != ""
	if !e.Found {
		return e
	}
	e.Version = cliVersion(e.Path)
	// `agy models`: exit 0 is signed in (and lists the models); "sign in" is not; anything else is unknown.
	env := append(cleanEnv(), "AGY_CLI_DISABLE_AUTO_UPDATE=true")
	r := runEnv(30*time.Second, env, "", e.Path, "models")
	out := r.Stdout + "\n" + r.Stderr
	switch {
	case r.Code == 0:
		e.SignedIn, e.Login = boolp(true), "probe"
		e.Models = agyModels(r.Stdout)
	case reSignedOut.MatchString(out):
		e.SignedIn = boolp(false)
	}
	e.Efforts = []string{"low", "medium", "high", "xhigh", "max"}
	return e
}

// agyModels: `agy models` prints "Fetching available models..." then `id<TAB>Display name` (or the name only).
func agyModels(out string) []string {
	var models []string
	seen := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		id := strings.TrimSpace(strings.SplitN(line, "\t", 2)[0])
		if id == "" || strings.HasSuffix(id, "...") || strings.HasPrefix(strings.ToLower(id), "fetching") || !reModelID.MatchString(id) || seen[id] || len(models) >= 40 {
			continue
		}
		seen[id] = true
		models = append(models, id)
	}
	return models
}

func probeGemini(now string) EngineInfo {
	e := EngineInfo{ID: "gemini", Label: "Gemini CLI", CheckedAt: now}
	e.Path = findCLI("gemini")
	e.Found = e.Path != ""
	if !e.Found {
		return e
	}
	e.Version = cliVersion(e.Path)
	switch {
	case nonEmptyFile(filepath.Join(home(), ".gemini", "oauth_creds.json")):
		e.SignedIn, e.Login = boolp(true), "credentials"
	case os.Getenv("GEMINI_API_KEY") != "" || os.Getenv("GOOGLE_API_KEY") != "":
		e.SignedIn, e.Login = boolp(true), "env"
	default:
		e.SignedIn = boolp(false)
	}
	return e
}

// probeOpenCode: OpenCode (EN1) has no account of its own: it runs on the model endpoint Kriya gives it, so signedIn
// stays unknown (nil).
func probeOpenCode(now string) EngineInfo {
	e := EngineInfo{ID: "opencode", Label: "OpenCode", CheckedAt: now}
	e.Path = findCLI("opencode")
	e.Found = e.Path != ""
	if e.Found {
		e.Version = cliVersion(e.Path)
	}
	return e
}
