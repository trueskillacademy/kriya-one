package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

const GuardVersion = "d13-phase3-s7"

// Plan describes the guard policy passed via --plan JSON (matching server/nativeguard.ts NativeGuardPlan)
// or assembled from CLI flags.
type Plan struct {
	ID      string   `json:"id"`
	Home    string   `json:"home"`
	Cwd     string   `json:"cwd"`
	TmpDir  string   `json:"tmpDir"`
	RW      []string `json:"rw"`
	RO      []string `json:"ro"`
	Blocked []string `json:"blocked"`
	// RuntimeRW (NAT-WIN3): the session's own folders inside the agent's state (its sessions/<name>, written by the
	// server), declared by the plan as Linux's bwrap and macOS's Seatbelt get them. A path inside one is not refused
	// for lying inside state; see openedByRuntime.
	RuntimeRW []string `json:"runtimeRw"`
	Limits    struct {
		TasksMax  int    `json:"tasksMax"`
		MemoryMax string `json:"memoryMax"`
	} `json:"limits"`
}

// LaunchConfig is the fully validated execution configuration passed to the OS launcher.
type LaunchConfig struct {
	Cwd                string
	TmpDir             string
	Argv               []string
	Env                []string
	Blocked            []string
	MemoryMaxBytes     uint64
	ActiveProcessLimit uint32
	// Isolation is the requested process isolation mode (appcontainer | lowil | restricted | none).
	Isolation IsolationMode
	// AllowUnguarded is the explicit opt-in (KRIYA_NATIVE_GUARD=unguarded or --allow-unguarded-fallback)
	// permitting a loud fallback to an unguarded process when an isolation step fails. Without it the
	// guard fails closed.
	AllowUnguarded bool
	OptInSource    string
	// Home, RW and RO feed the AppContainer / Low-IL ACL grant plan.
	Home string
	RW   []string
	RO   []string
}

// ProbeResult is emitted as JSON by `kriya-win-guard --probe`.
//
// ok / jobObject / killOnJobClose / jobMemoryLimit / restrictedToken / reason are read by the Node side
// (server/nativeguard.ts probeWinGuard) and keep their names. ok is true only when the Job Object works
// AND the requested isolation mode (default appcontainer) is usable, because a run in that mode would
// otherwise fail closed.
type ProbeResult struct {
	OK                 bool     `json:"ok"`
	Platform           string   `json:"platform"`
	Version            string   `json:"version"`
	JobObject          bool     `json:"jobObject"`
	KillOnJobClose     bool     `json:"killOnJobClose"`
	JobMemoryLimit     bool     `json:"jobMemoryLimit"`
	UIRestrictions     bool     `json:"uiRestrictions"`
	RestrictedToken    bool     `json:"restrictedToken"`
	LowIntegrity       bool     `json:"lowIntegrity"`
	AppContainer       bool     `json:"appContainer"`
	Isolation          string   `json:"isolation"`
	RequestedIsolation string   `json:"requestedIsolation"`
	FileIsolation      bool     `json:"fileIsolation"`
	WriteIsolation     bool     `json:"writeIsolation"`
	Failures           []string `json:"failures,omitempty"`
	Reason             string   `json:"reason,omitempty"`
}

const (
	MinMemoryBytes     = 256 * 1024 * 1024
	DefaultActiveProcs = 4096
	MinActiveProcs     = 64
	MaxActiveProcs     = 65536
)

var (
	reMemPct  = regexp.MustCompile(`^([1-9][0-9]?|100)%$`)
	reMemSize = regexp.MustCompile(`^([1-9][0-9]{0,5})([KMGT])$`)
)

// Sensitive environment variables scrubbed from guarded worker environments by default.
var scrubbedEnvNames = map[string]bool{
	"SSH_AUTH_SOCK":         true,
	"SSH_AGENT_PID":         true,
	"AWS_SECRET_ACCESS_KEY": true,
	"AWS_SESSION_TOKEN":     true,
	"GH_TOKEN":              true,
	"GITHUB_TOKEN":          true,
	"NPM_TOKEN":             true,
	"OPENAI_API_KEY":        true,
	"ANTHROPIC_API_KEY":     true,
	"UPA_PASSWORD":          true,
	"KRIYA_ONE_VAULT_KEY":   true,
	"KRIYA_HOST_KEY":        true,
}

// normWinPath canonicalizes a Windows (or cross-platform) path for case-insensitive containment checks.
// Strips \\?\ and \\?\UNC\ prefixes, converts slashes to backslashes, cleans dot segments, and lowercases.
func normWinPath(p string) string {
	s := strings.TrimSpace(p)
	if s == "" {
		return ""
	}
	s = strings.ReplaceAll(s, "/", `\`)
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, `\\?\unc\`) {
		s = `\\` + s[8:]
	} else if strings.HasPrefix(lower, `\\?\`) {
		s = s[4:]
	} else if strings.HasPrefix(lower, `\\.\`) && !strings.HasPrefix(lower, `\\.\pipe\`) {
		s = s[4:]
	}
	// Resolve dot segments cleanly across any OS (even when unit testing Windows paths on Linux).
	unc := strings.HasPrefix(s, `\\`)
	drive := ""
	rest := s
	if unc {
		rest = strings.TrimLeft(s, `\`)
	} else if len(s) >= 2 && s[1] == ':' && isASCIIAlpha(s[0]) {
		drive = strings.ToLower(s[:2])
		rest = s[2:]
	}
	parts := strings.Split(rest, `\`)
	var stack []string
	rooted := strings.HasPrefix(rest, `\`)
	for _, seg := range parts {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			if len(stack) > 0 && stack[len(stack)-1] != ".." {
				stack = stack[:len(stack)-1]
			} else if !rooted && !unc && drive == "" {
				stack = append(stack, "..")
			}
			continue
		}
		stack = append(stack, strings.ToLower(seg))
	}
	joined := strings.Join(stack, `\`)
	if unc {
		return `\\` + joined
	}
	if drive != "" {
		if joined == "" {
			return drive + `\`
		}
		return drive + `\` + joined
	}
	if rooted {
		return `\` + joined
	}
	return joined
}

func isASCIIAlpha(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

func isWinAbs(p string) bool {
	s := strings.ReplaceAll(strings.TrimSpace(p), "/", `\`)
	if strings.HasPrefix(s, `\\`) {
		return true
	}
	if len(s) >= 3 && isASCIIAlpha(s[0]) && s[1] == ':' && s[2] == '\\' {
		return true
	}
	return strings.HasPrefix(s, `\`)
}

// resolveRealPath attempts to resolve symlinks/junctions while preserving non-existent trailing segments.
func resolveRealPath(p string) string {
	if p == "" {
		return ""
	}
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	dir := filepath.Dir(p)
	rest := filepath.Base(p)
	for dir != filepath.Dir(dir) {
		if r, err := filepath.EvalSymlinks(dir); err == nil {
			return filepath.Join(r, rest)
		}
		rest = filepath.Join(filepath.Base(dir), rest)
		dir = filepath.Dir(dir)
	}
	return p
}

// withinWinPath reports whether target is equal to or strictly inside base (Windows case-insensitive semantics).
func withinWinPath(target, base string) bool {
	t := normWinPath(target)
	b := normWinPath(base)
	if t == "" || b == "" {
		return false
	}
	if t == b {
		return true
	}
	if strings.HasSuffix(b, `\`) {
		return strings.HasPrefix(t, b)
	}
	return strings.HasPrefix(t, b+`\`)
}

// joinWin joins a base path and relative segments with backslashes without OS-dependent filepath behavior.
func joinWin(base string, elems ...string) string {
	b := strings.TrimRight(strings.ReplaceAll(base, "/", `\`), `\`)
	parts := []string{b}
	for _, e := range elems {
		e = strings.Trim(strings.ReplaceAll(e, "/", `\`), `\`)
		if e != "" {
			parts = append(parts, e)
		}
	}
	return strings.Join(parts, `\`)
}

// defaultBlockedWinPaths returns the mandatory Windows key-file and secret paths denied to guarded workers.
func defaultBlockedWinPaths(home, localAppData, appData, agentHome string) []string {
	var raw []string
	if home != "" {
		homeRel := []string{
			`.ssh`,
			`.gnupg`,
			`.aws`,
			`.kube`,
			`.netrc`,
			`.git-credentials`,
			`.config\git\credentials`,
			`.cache\git\credential`,
			`.git-credential-cache`,
			`.gcm`,
			`.claude\.credentials.json`,
			`.config\claude-token.env`,
			`.config\gcloud`,
			`.azure`,
			`.pypirc`,
			`.kriya-host`,
			`Kriya\backup`,
			`AppData\Local\Google\Chrome`,
			`AppData\Local\Microsoft\Edge`,
			`AppData\Roaming\Mozilla\Firefox`,
			`AppData\Local\BraveSoftware`,
			`AppData\Local\1Password`,
			`AppData\Roaming\Bitwarden`,
		}
		for _, r := range homeRel {
			raw = append(raw, joinWin(home, r))
		}
		// Discover any ~/.kriya-host* folders on disk.
		if entries, err := os.ReadDir(home); err == nil {
			for _, e := range entries {
				if strings.HasPrefix(strings.ToLower(e.Name()), ".kriya-host") {
					raw = append(raw, joinWin(home, e.Name()))
				}
			}
		}
	}
	if localAppData != "" {
		raw = append(raw,
			joinWin(localAppData, `Google\Chrome`),
			joinWin(localAppData, `Microsoft\Edge`),
			joinWin(localAppData, `BraveSoftware`),
			joinWin(localAppData, `1Password`),
		)
	}
	if appData != "" {
		raw = append(raw,
			joinWin(appData, `Mozilla\Firefox`),
			joinWin(appData, `Bitwarden`),
		)
	}
	if agentHome != "" {
		raw = append(raw,
			joinWin(agentHome, `state\vault`),
			joinWin(agentHome, `state\secrets.env`),
			joinWin(agentHome, `state\auth.json`),
			joinWin(agentHome, `state`),
			joinWin(agentHome, `.one`),
			joinWin(agentHome, `tool-data`),
			joinWin(agentHome, `.provision`),
		)
		// Instance kriya-one.env in parent of agent/
		parent := winParent(agentHome)
		if parent != "" {
			raw = append(raw, joinWin(parent, `kriya-one.env`))
		}
	}
	return dedupeNormPaths(raw)
}

func winParent(p string) string {
	n := strings.TrimRight(strings.ReplaceAll(strings.TrimSpace(p), "/", `\`), `\`)
	idx := strings.LastIndex(n, `\`)
	if idx <= 0 {
		return ""
	}
	return n[:idx]
}

func dedupeNormPaths(paths []string) []string {
	seen := make(map[string]bool, len(paths))
	var out []string
	for _, p := range paths {
		if strings.TrimSpace(p) == "" {
			continue
		}
		candidates := []string{p}
		if r := resolveRealPath(p); r != "" && normWinPath(r) != normWinPath(p) {
			candidates = append(candidates, r)
		}
		for _, c := range candidates {
			k := normWinPath(c)
			if k == "" || seen[k] {
				continue
			}
			seen[k] = true
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out
}

func isPathBlocked(p string, blocked []string) (string, bool) {
	candidates := []string{p}
	if r := resolveRealPath(p); r != "" && normWinPath(r) != normWinPath(p) {
		candidates = append(candidates, r)
	}
	for _, c := range candidates {
		for _, b := range blocked {
			if withinWinPath(c, b) {
				return b, true
			}
		}
	}
	return "", false
}

// runtimeOpening: paths inside Grant are not refused for lying inside Parent.
type runtimeOpening struct{ Grant, Parent string }

// openedByRuntime (NAT-WIN3): which runtime grants may open the agent's state folder for the paths inside them. Only
// <agentHome>\state is ever opened (the server keeps each session's folder there, with its token-bearing config), and
// only by a grant strictly inside it that lies in no other blocked path (state\vault, state\secrets.env …): a grant
// of state itself, or of the vault, opens nothing.
func openedByRuntime(runtimeRW, blocked []string, agentHome string) []runtimeOpening {
	if agentHome == "" {
		return nil
	}
	state := joinWin(agentHome, `state`)
	var out []runtimeOpening
	for _, g := range runtimeRW {
		if g == "" || !withinWinPath(g, state) || normWinPath(g) == normWinPath(state) {
			continue
		}
		ok := true
		for _, b := range blocked {
			if normWinPath(b) != normWinPath(state) && withinWinPath(g, b) {
				ok = false
				break
			}
		}
		if ok {
			out = append(out, runtimeOpening{Grant: g, Parent: state})
		}
	}
	return out
}

// isPathBlockedExcept is isPathBlocked, less what a runtime grant opens.
func isPathBlockedExcept(p string, blocked []string, opened []runtimeOpening) (string, bool) {
	candidates := []string{p}
	if r := resolveRealPath(p); r != "" && normWinPath(r) != normWinPath(p) {
		candidates = append(candidates, r)
	}
	for _, c := range candidates {
		for _, b := range blocked {
			if !withinWinPath(c, b) {
				continue
			}
			open := false
			for _, o := range opened {
				if normWinPath(o.Parent) == normWinPath(b) && withinWinPath(c, o.Grant) {
					open = true
					break
				}
			}
			if !open {
				return b, true
			}
		}
	}
	return "", false
}

// expandEnvVars expands Windows %VAR% references using lookup so argv inspection catches %USERPROFILE%\.ssh.
func expandWinVars(s string, lookup func(string) string) string {
	var b strings.Builder
	for i := 0; i < len(s); {
		if s[i] == '%' {
			end := strings.IndexByte(s[i+1:], '%')
			if end > 0 {
				name := s[i+1 : i+1+end]
				if v := lookup(name); v != "" {
					b.WriteString(v)
					i += end + 2
					continue
				}
			}
		}
		b.WriteByte(s[i])
		i++
	}
	return b.String()
}

// extractPathCandidates splits a CLI argument into possible path references (handling --flag=PATH, quotes, and home ~).
func extractPathCandidates(arg, cwd, home string, envLookup func(string) string) []string {
	s := strings.TrimSpace(arg)
	if s == "" {
		return nil
	}
	var raw []string
	raw = append(raw, s)
	if eq := strings.IndexByte(s, '='); eq > 0 && eq < len(s)-1 {
		raw = append(raw, s[eq+1:])
	}
	// Also inspect whitespace/quote-delimited tokens inside shell scripts (e.g., `cmd /c type C:\Users\x\.ssh\id_rsa`).
	if strings.ContainsAny(s, " \t;\"'|&<>") {
		fields := strings.FieldsFunc(s, func(r rune) bool {
			return r == ' ' || r == '\t' || r == ';' || r == '"' || r == '\'' || r == '|' || r == '&' || r == '<' || r == '>'
		})
		raw = append(raw, fields...)
	}

	var out []string
	seen := make(map[string]bool)
	add := func(cand string) {
		cand = strings.Trim(cand, "\"'")
		if cand == "" {
			return
		}
		cand = expandWinVars(cand, envLookup)
		if home != "" {
			if cand == "~" {
				cand = home
			} else if strings.HasPrefix(cand, "~/") || strings.HasPrefix(cand, `~\`) {
				cand = joinWin(home, cand[2:])
			}
		}
		if !isWinAbs(cand) && cwd != "" && (strings.Contains(cand, `\`) || strings.Contains(cand, "/") || strings.HasPrefix(cand, ".")) {
			cand = joinWin(cwd, cand)
		}
		if !isWinAbs(cand) {
			return
		}
		k := normWinPath(cand)
		if k != "" && !seen[k] {
			seen[k] = true
			out = append(out, cand)
		}
	}
	for _, r := range raw {
		add(r)
	}
	return out
}

// validateLaunch enforces strict path policy on cwd, grants, and argv before spawning the child process.
//
// NOTE (audit S7): the argv key-file scan below is DEFENCE IN DEPTH ONLY. It is a string scan and is
// trivially bypassed by indirection (`cd %USERPROFILE%\.ssh && type id_rsa`, scripts, env expansion at
// runtime, etc.). The file-isolation boundary is the AppContainer (LowBox) token selected by
// --isolation appcontainer (see isolation.go); restricted / lowil tokens do not stop same-user reads.
func validateLaunch(plan Plan, argv []string, envMap map[string]string) ([]string, error) {
	if len(argv) == 0 {
		return nil, errors.New("missing command to execute (pass -- <cmd> [args...])")
	}
	lookup := func(k string) string {
		for ek, ev := range envMap {
			if strings.EqualFold(ek, k) {
				return ev
			}
		}
		return ""
	}
	home := firstNonEmpty(plan.Home, lookup("USERPROFILE"), lookup("HOME"))
	localAppData := lookup("LOCALAPPDATA")
	appData := lookup("APPDATA")
	agentHome := firstNonEmpty(lookup("UPA_HOME"), lookup("KRIYA_AGENT_ROOT"))

	allBlocked := append([]string{}, defaultBlockedWinPaths(home, localAppData, appData, agentHome)...)
	allBlocked = append(allBlocked, plan.Blocked...)
	blocked := dedupeNormPaths(allBlocked)

	opened := openedByRuntime(plan.RuntimeRW, blocked, agentHome)
	isPathBlocked := func(p string, blocked []string) (string, bool) { return isPathBlockedExcept(p, blocked, opened) }

	if plan.Cwd != "" {
		if matched, bad := isPathBlocked(plan.Cwd, blocked); bad {
			return nil, fmt.Errorf("blocked secret path: cwd %q is inside %q", plan.Cwd, matched)
		}
	}
	for _, g := range append(append([]string{}, plan.RW...), plan.RO...) {
		if matched, bad := isPathBlocked(g, blocked); bad {
			return nil, fmt.Errorf("blocked secret path: grant %q is inside %q", g, matched)
		}
	}
	for _, a := range argv {
		for _, cand := range extractPathCandidates(a, plan.Cwd, home, lookup) {
			if matched, bad := isPathBlocked(cand, blocked); bad {
				return nil, fmt.Errorf("blocked secret path: argument %q references %q", a, matched)
			}
		}
	}
	return blocked, nil
}

// parseMemoryLimit parses sizes like "4G", "512M", "50%", or "off" into bytes.
func parseMemoryLimit(s string, totalPhys uint64) (uint64, error) {
	v := strings.TrimSpace(s)
	if v == "" {
		return 0, nil
	}
	low := strings.ToLower(v)
	if low == "off" || low == "none" || low == "unlimited" || low == "infinity" {
		return 0, nil
	}
	up := strings.ToUpper(v)
	if m := reMemPct.FindStringSubmatch(up); m != nil {
		pct, _ := strconv.Atoi(m[1])
		if pct < 10 || pct > 95 {
			return 0, fmt.Errorf("memory percentage must be between 10%% and 95%% (got %s)", v)
		}
		if totalPhys == 0 {
			return 0, nil
		}
		bytes := (totalPhys/100)*uint64(pct) + ((totalPhys%100)*uint64(pct))/100
		if bytes < MinMemoryBytes {
			bytes = MinMemoryBytes
		}
		return bytes, nil
	}
	if m := reMemSize.FindStringSubmatch(up); m != nil {
		qty, _ := strconv.ParseUint(m[1], 10, 64)
		var mult uint64
		switch m[2] {
		case "K":
			mult = 1024
		case "M":
			mult = 1024 * 1024
		case "G":
			mult = 1024 * 1024 * 1024
		case "T":
			mult = 1024 * 1024 * 1024 * 1024
		}
		bytes := qty * mult
		if bytes < MinMemoryBytes {
			return 0, fmt.Errorf("memory size must be at least 256M (got %s)", v)
		}
		return bytes, nil
	}
	return 0, fmt.Errorf("invalid memory limit %q (use e.g. 4G, 512M, 50%%, or off)", v)
}

func clampActiveProcesses(n int) (uint32, error) {
	if n == 0 {
		return DefaultActiveProcs, nil
	}
	if n < MinActiveProcs || n > MaxActiveProcs {
		return 0, fmt.Errorf("max-procs must be between %d and %d (got %d)", MinActiveProcs, MaxActiveProcs, n)
	}
	return uint32(n), nil
}

// scrubEnv returns a child environment with credential secrets stripped, TMP/TEMP scoped to tmpDir and
// KRIYA_NATIVE_GUARD set to the honest label of the isolation actually in force.
func scrubEnv(base []string, tmpDir string, label string) []string {
	out := make([]string, 0, len(base)+4)
	for _, kv := range base {
		i := strings.IndexByte(kv, '=')
		if i <= 0 {
			continue
		}
		k := kv[:i]
		up := strings.ToUpper(k)
		if scrubbedEnvNames[up] {
			continue
		}
		if tmpDir != "" && (up == "TMP" || up == "TEMP" || up == "TMPDIR") {
			continue
		}
		if up == UnguardedEnvName {
			continue
		}
		out = append(out, kv)
	}
	if tmpDir != "" {
		out = append(out, "TMP="+tmpDir, "TEMP="+tmpDir, "TMPDIR="+tmpDir)
	}
	return withGuardLabel(out, label)
}

// withGuardLabel replaces KRIYA_NATIVE_GUARD in env with label. The opt-in value "unguarded" is never
// propagated to the worker (nested launches must not inherit the opt-in).
func withGuardLabel(env []string, label string) []string {
	if strings.EqualFold(label, UnguardedEnvValue) || strings.TrimSpace(label) == "" {
		label = guardLabel(IsolationNone)
	}
	out := make([]string, 0, len(env)+1)
	for _, kv := range env {
		if i := strings.IndexByte(kv, '='); i > 0 && strings.EqualFold(kv[:i], UnguardedEnvName) {
			continue
		}
		out = append(out, kv)
	}
	return append(out, UnguardedEnvName+"="+label)
}

func envSliceToMap(env []string) map[string]string {
	m := make(map[string]string, len(env))
	for _, kv := range env {
		if i := strings.IndexByte(kv, '='); i > 0 {
			m[kv[:i]] = kv[i+1:]
		}
	}
	return m
}

func loadPlanFile(p string) (Plan, error) {
	var plan Plan
	b, err := os.ReadFile(p)
	if err != nil {
		return plan, err
	}
	if err := json.Unmarshal(b, &plan); err != nil {
		return plan, fmt.Errorf("parse plan %s: %w", p, err)
	}
	return plan, nil
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
