package main

// HW-CAP: per-job systemd --user transient scope isolation, liberal default limits,
// power-user overrides, and deterministic cgroup/process-tree reaping on Linux.
//
// Design (founder guidance 10 Dec 2026):
//   - Isolation & clean reaping are always on where systemd --user scopes are available,
//     falling back cleanly to process groups where they are not (containers, WSL, macOS, Windows).
//   - Defaults are intentionally very high / liberal (TasksMax=4096, MemoryMax unset/off) so
//     heavy Go/Node/Rust builds, test suites, and GPU/ML workloads are never throttled, while
//     a 7,500+ process fork storm is stopped before taking down networking/conntrack.
//   - Power users can tighten/set per-machine TasksMax and MemoryMax via config.json,
//     KRIYA_HOST_TASKS_MAX / KRIYA_HOST_MEMORY_MAX env vars, or Settings → Devices → Machines.

import (
	"errors"
	"fmt"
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

const (
	defaultTasksMax  = 4096
	minTasksMax      = 64
	maxTasksMax      = 65536
	defaultMemoryMax = "" // unset / off by default
	minMemoryBytes   = 256 << 20
	scopeUnitPrefix  = "kriya-hw-"
)

// JobLimits holds optional per-machine resource limits applied to each worker's transient scope.
// Zero / empty values mean "use the liberal default" (TasksMax=4096, MemoryMax=off).
type JobLimits struct {
	TasksMax  int    `json:"tasksMax,omitempty"`
	MemoryMax string `json:"memoryMax,omitempty"`
}

var (
	reMemPct  = regexp.MustCompile(`^([1-9][0-9]?|100)%$`)
	reMemSize = regexp.MustCompile(`^([1-9][0-9]{0,5})([KMGT])$`)
	reScopeID = regexp.MustCompile(`^kriya-hw-(hw[a-z0-9]{1,16})(?:-(\d+))?(?:\.scope)?$`)
)

const staleScopeGraceMs = 15_000

func validateTasksMax(n int) (int, error) {
	if n == 0 {
		return 0, nil
	}
	if n < minTasksMax || n > maxTasksMax {
		return 0, fmt.Errorf("tasksMax must be between %d and %d (or 0 for default %d)", minTasksMax, maxTasksMax, defaultTasksMax)
	}
	return n, nil
}

func validateMemoryMax(s string) (string, error) {
	v := strings.TrimSpace(s)
	if v == "" {
		return "", nil
	}
	low := strings.ToLower(v)
	if low == "off" || low == "none" || low == "unlimited" || low == "infinity" {
		return "", nil
	}
	up := strings.ToUpper(v)
	if m := reMemPct.FindStringSubmatch(up); m != nil {
		pct, _ := strconv.Atoi(m[1])
		if pct < 10 || pct > 95 {
			return "", fmt.Errorf("memoryMax percentage must be between 10%% and 95%% (got %q)", v)
		}
		return fmt.Sprintf("%d%%", pct), nil
	}
	if m := reMemSize.FindStringSubmatch(up); m != nil {
		qty, _ := strconv.ParseInt(m[1], 10, 64)
		var mult int64
		switch m[2] {
		case "K":
			mult = 1 << 10
		case "M":
			mult = 1 << 20
		case "G":
			mult = 1 << 30
		case "T":
			mult = 1 << 40
		}
		if qty <= 0 || qty > (1<<62)/mult || qty*mult < minMemoryBytes {
			return "", fmt.Errorf("memoryMax size must be at least 256M (got %q)", v)
		}
		return m[1] + m[2], nil
	}
	return "", fmt.Errorf("memoryMax must be a percentage (10%%-95%%), a size (e.g. 16G, 4096M), or off (got %q)", v)
}

// parseLimitsEnv reads optional KRIYA_HOST_TASKS_MAX and KRIYA_HOST_MEMORY_MAX from the environment.
func parseLimitsEnv() (tasksMax int, memMax string, memSet bool) {
	if raw := strings.TrimSpace(os.Getenv("KRIYA_HOST_TASKS_MAX")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			if v, err := validateTasksMax(n); err == nil && v > 0 {
				tasksMax = v
			}
		}
	}
	if raw, ok := os.LookupEnv("KRIYA_HOST_MEMORY_MAX"); ok && strings.TrimSpace(raw) != "" {
		if v, err := validateMemoryMax(raw); err == nil {
			memMax = v
			memSet = true
		}
	}
	return tasksMax, memMax, memSet
}

// resolveJobLimits computes the effective limits for a job.
// Priority: per-call override > config.json > env > liberal defaults (TasksMax=4096, MemoryMax="").
func resolveJobLimits(c *Config, override *JobLimits) JobLimits {
	eff := JobLimits{
		TasksMax:  defaultTasksMax,
		MemoryMax: defaultMemoryMax,
	}
	if envTasks, envMem, envMemSet := parseLimitsEnv(); envTasks > 0 || envMemSet {
		if envTasks > 0 {
			eff.TasksMax = envTasks
		}
		if envMemSet {
			eff.MemoryMax = envMem
		}
	}
	if c != nil && c.Limits != nil {
		if v, err := validateTasksMax(c.Limits.TasksMax); err == nil && v > 0 {
			eff.TasksMax = v
		}
		if strings.TrimSpace(c.Limits.MemoryMax) != "" {
			if v, err := validateMemoryMax(c.Limits.MemoryMax); err == nil {
				eff.MemoryMax = v
			}
		}
	}
	if override != nil {
		if v, err := validateTasksMax(override.TasksMax); err == nil && v > 0 {
			eff.TasksMax = v
		}
		if strings.TrimSpace(override.MemoryMax) != "" {
			if v, err := validateMemoryMax(override.MemoryMax); err == nil {
				eff.MemoryMax = v
			}
		}
	}
	return eff
}

// limitsArg parses an optional "limits" object from a dispatch call (start, task, engine, limits).
func limitsArg(a map[string]any) (*JobLimits, error) {
	raw, ok := a["limits"]
	if !ok || raw == nil {
		return nil, nil
	}
	m, ok := raw.(map[string]any)
	if !ok {
		return nil, errors.New("limits must be an object")
	}
	return parseLimitsMap(m)
}

func parseLimitsMap(m map[string]any) (*JobLimits, error) {
	out := &JobLimits{}
	if v, ok := m["tasksMax"]; ok && v != nil {
		var n int
		switch x := v.(type) {
		case float64:
			if x != float64(int(x)) {
				return nil, errors.New("tasksMax must be a whole number")
			}
			n = int(x)
		case int:
			n = x
		default:
			return nil, errors.New("tasksMax must be a number")
		}
		valid, err := validateTasksMax(n)
		if err != nil {
			return nil, err
		}
		out.TasksMax = valid
	}
	if v, ok := m["memoryMax"]; ok && v != nil {
		s, ok := v.(string)
		if !ok {
			return nil, errors.New("memoryMax must be a string")
		}
		valid, err := validateMemoryMax(s)
		if err != nil {
			return nil, err
		}
		out.MemoryMax = valid
	}
	return out, nil
}

// opLimits updates this machine's persisted per-machine limits in config.json (Settings → Devices → Machines).
func opLimits(c *Config, a map[string]any) (any, error) {
	if a == nil {
		a = map[string]any{}
	}
	lim, err := parseLimitsMap(a)
	if err != nil {
		return nil, err
	}
	if lim.TasksMax == 0 && lim.MemoryMax == "" {
		c.Limits = nil
	} else {
		c.Limits = lim
	}
	if err := saveConfig(c); err != nil {
		return nil, err
	}
	eff := resolveJobLimits(c, nil)
	return map[string]any{
		"ok":             true,
		"tasksMax":       eff.TasksMax,
		"memoryMax":      eff.MemoryMax,
		"scopeAvailable": scopeAvailable(),
	}, nil
}

// ---------------------------------------------------------------- systemd --user scope helpers

func systemdRunBin() string {
	if p := os.Getenv("KRIYA_HOST_SYSTEMD_RUN"); p != "" {
		return p
	}
	p, err := exec.LookPath("systemd-run")
	if err != nil {
		return ""
	}
	return p
}

func systemctlBin() string {
	if p := os.Getenv("KRIYA_HOST_SYSTEMCTL"); p != "" {
		return p
	}
	p, err := exec.LookPath("systemctl")
	if err != nil {
		return ""
	}
	return p
}

var scopeProbeCache struct {
	sync.Mutex
	bin string
	at  time.Time
	ok  bool
}

// scopeAvailableFn can be overridden in tests.
var scopeAvailableFn = probeScopeAvailable

func scopeAvailable() bool {
	return scopeAvailableFn()
}

func probeScopeAvailable() bool {
	if runtime.GOOS != "linux" {
		return false
	}
	if os.Getenv("KRIYA_HOST_NO_SCOPE") == "1" {
		return false
	}
	bin := systemdRunBin()
	if bin == "" {
		return false
	}
	if _, err := os.Stat(bin); err != nil {
		return false
	}
	scopeProbeCache.Lock()
	if scopeProbeCache.bin == bin && time.Since(scopeProbeCache.at) < 60*time.Second {
		ok := scopeProbeCache.ok
		scopeProbeCache.Unlock()
		return ok
	}
	scopeProbeCache.Unlock()

	r := runEnv(5*time.Second, os.Environ(), "", bin, "--user", "--scope", "--quiet", "--collect", "--", "true")
	ok := r.Code == 0

	scopeProbeCache.Lock()
	scopeProbeCache.bin = bin
	scopeProbeCache.at = time.Now()
	scopeProbeCache.ok = ok
	scopeProbeCache.Unlock()
	return ok
}

// scopeUnitName returns a unique systemd transient scope name for a job.
func scopeUnitName(job string) string {
	return fmt.Sprintf("%s%s-%d.scope", scopeUnitPrefix, job, time.Now().UnixMilli())
}

// scopeCommandArgs builds the systemd-run argument list for running argv inside a transient user scope.
// Re-validates limits at the boundary so invalid/untrusted values can never inject systemd properties.
func scopeCommandArgs(unit string, lim JobLimits, argv []string) []string {
	tasks, err := validateTasksMax(lim.TasksMax)
	if err != nil || tasks <= 0 {
		tasks = defaultTasksMax
	}
	mem, err := validateMemoryMax(lim.MemoryMax)
	if err != nil {
		mem = ""
	}
	args := []string{
		"--user",
		"--scope",
		"--quiet",
		"--collect",
		"--unit=" + unit,
		"-p", fmt.Sprintf("TasksMax=%d", tasks),
	}
	if mem != "" {
		args = append(args, "-p", "MemoryMax="+mem)
	}
	args = append(args, "--")
	args = append(args, argv...)
	return args
}

// wrapScopeArgv wraps argv in `systemd-run --user --scope ...` when available on Linux.
// Returns (wrappedArgv, unitName, usedScope).
func wrapScopeArgv(job string, lim JobLimits, argv []string) ([]string, string, bool) {
	if len(argv) == 0 || !scopeAvailable() {
		return argv, "", false
	}
	bin := systemdRunBin()
	if bin == "" {
		return argv, "", false
	}
	unit := scopeUnitName(job)
	args := scopeCommandArgs(unit, lim, argv)
	return append([]string{bin}, args...), unit, true
}

func recordJobScope(job, unit string) {
	if job == "" || unit == "" {
		return
	}
	dir := jobDir(job)
	_ = os.MkdirAll(dir, 0o700)
	_ = writeFileAtomic(filepath.Join(dir, "scope.unit"), []byte(unit+"\n"))
}

func readJobScope(job string) string {
	if job == "" {
		return ""
	}
	b, err := os.ReadFile(filepath.Join(jobDir(job), "scope.unit"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// reapScope stops a transient systemd --user scope unit, deterministically terminating
// every process remaining in its cgroup (including detached/setsid background children).
func reapScope(unit string) {
	if runtime.GOOS != "linux" || unit == "" {
		return
	}
	if !strings.HasSuffix(unit, ".scope") {
		unit += ".scope"
	}
	if !reScopeID.MatchString(unit) {
		return
	}
	bin := systemctlBin()
	if bin == "" {
		return
	}
	_ = runEnv(5*time.Second, os.Environ(), "", bin, "--user", "stop", unit)
	_ = runEnv(3*time.Second, os.Environ(), "", bin, "--user", "reset-failed", unit)
}

// reapJobScopes tears down any transient scopes associated with a job.
func reapJobScopes(job string) {
	if runtime.GOOS != "linux" || job == "" {
		return
	}
	seen := map[string]bool{}
	if u := readJobScope(job); u != "" {
		seen[u] = true
		reapScope(u)
		_ = os.Remove(filepath.Join(jobDir(job), "scope.unit"))
	}
	for _, u := range activeJobScopeUnits(job) {
		if !seen[u] {
			seen[u] = true
			reapScope(u)
		}
	}
}

// userCgroupAppSlice returns the user's cgroup v2 app.slice path on Linux.
var cgroupAppSliceDir = func() string {
	return filepath.Join("/sys/fs/cgroup", "user.slice", fmt.Sprintf("user-%d.slice", os.Getuid()), fmt.Sprintf("user@%d.service", os.Getuid()), "app.slice")
}

// activeJobScopeUnits returns all kriya-hw-*.scope directory names in the user's app.slice
// matching job (or all jobs when job == "").
func activeJobScopeUnits(job string) []string {
	if runtime.GOOS != "linux" {
		return nil
	}
	entries, err := os.ReadDir(cgroupAppSliceDir())
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		name := e.Name()
		m := reScopeID.FindStringSubmatch(name)
		if m == nil {
			continue
		}
		if job == "" || m[1] == job {
			out = append(out, name)
		}
	}
	return out
}

// reapStaleScopes stops any kriya-hw-*.scope units whose job is no longer running
// (neither a live jobd supervisor nor a live tmux session).
func reapStaleScopes() int {
	if runtime.GOOS != "linux" {
		return 0
	}
	reaped := 0
	units := activeJobScopeUnits("")
	if len(units) == 0 {
		return 0
	}
	tmuxLive := map[string]bool{}
	if !usesJobd() && ptyBackend() == "tmux" {
		r := tmux("", "list-sessions", "-F", "#{session_name}")
		if r.Code == 0 {
			for _, line := range strings.Split(r.Stdout, "\n") {
				line = strings.TrimSpace(line)
				if strings.HasPrefix(line, "upa-hw-") {
					tmuxLive[strings.TrimPrefix(line, "upa-hw-")] = true
				}
			}
		}
	}
	nowMs := time.Now().UnixMilli()
	for _, unit := range units {
		m := reScopeID.FindStringSubmatch(unit)
		if m == nil {
			continue
		}
		job := m[1]
		// Only reap scopes owned by THIS kriya-host instance (whose stateRoot has jobDir(job)):
		// multiple kriya-host homes (e.g. ~/.kriya-host and ~/.kriya-host-professional) share the same
		// user systemd app.slice and must never reap each other's live workers.
		if _, err := os.Stat(jobDir(job)); err != nil {
			continue
		}
		// Grace window so a freshly spawned scope isn't reaped before jobd writes ctl.json.
		if m[2] != "" {
			if ts, err := strconv.ParseInt(m[2], 10, 64); err == nil && nowMs-ts >= 0 && nowMs-ts < staleScopeGraceMs {
				continue
			}
		}
		if jobAlive(job) || tmuxLive[job] {
			continue
		}
		reapScope(unit)
		_ = os.Remove(filepath.Join(jobDir(job), "scope.unit"))
		reaped++
	}
	return reaped
}

// reapLoop runs periodically in the background while kriya-host is running.
func reapLoop() {
	reapStaleScopes()
	t := time.NewTicker(5 * time.Minute)
	defer t.Stop()
	for range t.C {
		reapStaleScopes()
	}
}
