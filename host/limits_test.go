package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestLiberalDefaults(t *testing.T) {
	t.Setenv("KRIYA_HOST_TASKS_MAX", "")
	t.Setenv("KRIYA_HOST_MEMORY_MAX", "")
	eff := resolveJobLimits(&Config{}, nil)
	if eff.TasksMax != 4096 {
		t.Fatalf("expected liberal default TasksMax=4096, got %d", eff.TasksMax)
	}
	if eff.MemoryMax != "" {
		t.Fatalf("expected default MemoryMax unset/off, got %q", eff.MemoryMax)
	}
}

func TestLimitsValidationAndOverrides(t *testing.T) {
	// Valid memory values
	for _, tc := range []struct{ in, want string }{
		{"", ""},
		{"off", ""},
		{"OFF", ""},
		{"unlimited", ""},
		{"80%", "80%"},
		{"90%", "90%"},
		{"16g", "16G"},
		{"4096M", "4096M"},
		{"1T", "1T"},
	} {
		got, err := validateMemoryMax(tc.in)
		if err != nil {
			t.Errorf("validateMemoryMax(%q): unexpected error: %v", tc.in, err)
		}
		if got != tc.want {
			t.Errorf("validateMemoryMax(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	// Invalid memory values
	for _, bad := range []string{"5%", "99%", "100%", "128M", "0G", "abc", "-10G", "16G; rm -rf /"} {
		if _, err := validateMemoryMax(bad); err == nil {
			t.Errorf("validateMemoryMax(%q): expected error, got nil", bad)
		}
	}
	// Valid / invalid tasksMax
	if v, err := validateTasksMax(0); err != nil || v != 0 {
		t.Errorf("validateTasksMax(0) = %d, %v", v, err)
	}
	if v, err := validateTasksMax(512); err != nil || v != 512 {
		t.Errorf("validateTasksMax(512) = %d, %v", v, err)
	}
	for _, bad := range []int{-1, 1, 63, 65537, 999999} {
		if _, err := validateTasksMax(bad); err == nil {
			t.Errorf("validateTasksMax(%d): expected error, got nil", bad)
		}
	}

	// Precedence: per-call override > config.json > env > defaults
	t.Setenv("KRIYA_HOST_TASKS_MAX", "2048")
	t.Setenv("KRIYA_HOST_MEMORY_MAX", "85%")
	eff := resolveJobLimits(&Config{}, nil)
	if eff.TasksMax != 2048 || eff.MemoryMax != "85%" {
		t.Fatalf("env override failed: %+v", eff)
	}
	cfg := &Config{Limits: &JobLimits{TasksMax: 1024, MemoryMax: "32G"}}
	eff = resolveJobLimits(cfg, nil)
	if eff.TasksMax != 1024 || eff.MemoryMax != "32G" {
		t.Fatalf("config override failed: %+v", eff)
	}
	eff = resolveJobLimits(cfg, &JobLimits{TasksMax: 512, MemoryMax: "16G"})
	if eff.TasksMax != 512 || eff.MemoryMax != "16G" {
		t.Fatalf("call override failed: %+v", eff)
	}
}

func TestOpLimitsPersistsConfig(t *testing.T) {
	c := testHost(t)
	if err := saveConfig(c); err != nil {
		t.Fatal(err)
	}
	res, err := opLimits(c, map[string]any{"tasksMax": float64(1024), "memoryMax": "24g"})
	if err != nil {
		t.Fatalf("opLimits set: %v", err)
	}
	m := res.(map[string]any)
	if m["tasksMax"] != 1024 || m["memoryMax"] != "24G" {
		t.Fatalf("unexpected opLimits response: %+v", m)
	}
	loaded, err := loadConfig()
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Limits == nil || loaded.Limits.TasksMax != 1024 || loaded.Limits.MemoryMax != "24G" {
		t.Fatalf("config.json not persisted: %+v", loaded.Limits)
	}
	// Reset to liberal defaults
	res, err = opLimits(c, map[string]any{"tasksMax": float64(0), "memoryMax": ""})
	if err != nil {
		t.Fatalf("opLimits reset: %v", err)
	}
	m = res.(map[string]any)
	if m["tasksMax"] != defaultTasksMax || m["memoryMax"] != "" {
		t.Fatalf("unexpected reset response: %+v", m)
	}
	loaded, err = loadConfig()
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Limits != nil {
		t.Fatalf("expected Limits cleared on reset, got %+v", loaded.Limits)
	}
}

func TestScopeCommandArgs(t *testing.T) {
	// Liberal defaults: TasksMax=4096, no MemoryMax property
	args := scopeCommandArgs("kriya-hw-hwabc-123.scope", JobLimits{TasksMax: 4096}, []string{"/bin/sh", "task.sh"})
	want := []string{
		"--user", "--scope", "--quiet", "--collect",
		"--unit=kriya-hw-hwabc-123.scope",
		"-p", "TasksMax=4096",
		"--", "/bin/sh", "task.sh",
	}
	if !reflect.DeepEqual(args, want) {
		t.Fatalf("default scopeCommandArgs:\n got: %v\nwant: %v", args, want)
	}

	// Power-user override: custom TasksMax + MemoryMax
	args2 := scopeCommandArgs("kriya-hw-hwabc-456.scope", JobLimits{TasksMax: 512, MemoryMax: "32G"}, []string{"claude", "--print"})
	want2 := []string{
		"--user", "--scope", "--quiet", "--collect",
		"--unit=kriya-hw-hwabc-456.scope",
		"-p", "TasksMax=512",
		"-p", "MemoryMax=32G",
		"--", "claude", "--print",
	}
	if !reflect.DeepEqual(args2, want2) {
		t.Fatalf("override scopeCommandArgs:\n got: %v\nwant: %v", args2, want2)
	}
}

func TestWrapScopeFallbackWhenUnavailable(t *testing.T) {
	t.Setenv("KRIYA_HOST_SYSTEMD_RUN", filepath.Join(t.TempDir(), "missing-systemd-run"))
	argv := []string{"/bin/sh", "-c", "echo hi"}
	wrapped, unit, ok := wrapScopeArgv("hwtest1", JobLimits{TasksMax: 4096}, argv)
	if ok || unit != "" {
		t.Fatalf("expected fallback when systemd-run is unavailable, got ok=%v unit=%q", ok, unit)
	}
	if !reflect.DeepEqual(wrapped, argv) {
		t.Fatalf("expected original argv unchanged, got %v", wrapped)
	}

	// Also verify KRIYA_HOST_NO_SCOPE=1 forces fallback
	t.Setenv("KRIYA_HOST_NO_SCOPE", "1")
	if probeScopeAvailable() {
		t.Fatal("expected probeScopeAvailable() == false when KRIYA_HOST_NO_SCOPE=1")
	}
}

func TestReapJobScopesAndStaleScopes(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("linux only")
	}
	c := testHost(t)
	_ = c
	dir := t.TempDir()
	logFile := filepath.Join(dir, "systemctl.log")
	fakeCtl := filepath.Join(dir, "systemctl")
	script := "#!/bin/sh\necho \"$*\" >> " + logFile + "\nexit 0\n"
	if err := os.WriteFile(fakeCtl, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KRIYA_HOST_SYSTEMCTL", fakeCtl)

	fakeSlice := filepath.Join(dir, "app.slice")
	if err := os.MkdirAll(filepath.Join(fakeSlice, "kriya-hw-hwdead1-1000.scope"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(fakeSlice, "unrelated-app.scope"), 0o755); err != nil {
		t.Fatal(err)
	}
	oldSlice := cgroupAppSliceDir
	cgroupAppSliceDir = func() string { return fakeSlice }
	t.Cleanup(func() { cgroupAppSliceDir = oldSlice })

	reaped := reapStaleScopes()
	if reaped != 1 {
		t.Fatalf("expected 1 stale scope reaped, got %d", reaped)
	}
	b, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatalf("systemctl was not called: %v", err)
	}
	lines := string(b)
	if !strings.Contains(lines, "--user stop kriya-hw-hwdead1-1000.scope") {
		t.Fatalf("expected systemctl --user stop on stale scope, got:\n%s", lines)
	}
	if strings.Contains(lines, "unrelated-app.scope") {
		t.Fatalf("must not touch unrelated scopes, got:\n%s", lines)
	}
}

func TestTaskKillReapsProcessTree(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix process group test")
	}
	c := testHost(t)
	// Force fallback (no systemd-run in test container) so we test real process-tree reaping end-to-end.
	t.Setenv("KRIYA_HOST_NO_SCOPE", "1")
	folder := filepath.Join(c.Root, "reap-tree")
	pidFile := filepath.Join(folder, "child.pid")
	script := "sleep 60 &\necho $! > " + pidFile + "\nwait\n"

	_, err := opTask(c, map[string]any{"job": "hwreap1", "folder": folder, "script": script, "timeoutS": float64(30)})
	if err != nil {
		t.Fatalf("opTask: %v", err)
	}
	// Wait for child.pid to appear
	deadline := time.Now().Add(5 * time.Second)
	var childPID int
	for time.Now().Before(deadline) {
		if b, err := os.ReadFile(pidFile); err == nil {
			if p, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil && p > 0 {
				childPID = p
				break
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	if childPID == 0 {
		t.Fatal("background child pid never appeared")
	}
	// Verify child is alive before kill
	if err := syscall.Kill(childPID, 0); err != nil {
		t.Fatalf("child pid %d not alive before kill: %v", childPID, err)
	}
	// Kill job
	if _, err := opJobKill(map[string]any{"job": "hwreap1"}); err != nil {
		t.Fatalf("opJobKill: %v", err)
	}
	// Verify background child is reaped cleanly (gone, or zombie waiting for container PID 1)
	deadline = time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if err := syscall.Kill(childPID, 0); err != nil {
			return // gone!
		}
		if b, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(childPID), "status")); err == nil && strings.Contains(string(b), "State:\tZ") {
			return // dead (zombie in container without init reaper)
		}
		time.Sleep(50 * time.Millisecond)
	}
	_ = syscall.Kill(childPID, syscall.SIGKILL)
	t.Fatalf("background child pid %d survived opJobKill (orphaned process)", childPID)
}

func TestLimitsArgParsing(t *testing.T) {
	// Dispatch JSON roundtrip check
	raw := json.RawMessage(`{"limits":{"tasksMax":2048,"memoryMax":"75%"}}`)
	var a map[string]any
	if err := json.Unmarshal(raw, &a); err != nil {
		t.Fatal(err)
	}
	lim, err := limitsArg(a)
	if err != nil {
		t.Fatalf("limitsArg: %v", err)
	}
	if lim == nil || lim.TasksMax != 2048 || lim.MemoryMax != "75%" {
		t.Fatalf("unexpected limitsArg: %+v", lim)
	}
}
