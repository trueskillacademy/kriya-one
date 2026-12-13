//go:build !windows

package main

// NAT-HOST2: oldwindows 13 Dec 11:19, a task job stalled with "no trace of it (its state folder is gone)" right after
// Kriya Host reconnected. jobstate said exists:false whenever the job's supervisor did not answer and no exit.json
// was there, which is three different things: a supervisor that is busy (a slow PC under an installer, a reconnect
// storm), a supervisor that was killed without writing its exit (with Kriya Host, a tree kill), and a job that never
// was. Only the last one is "no trace". The real supervisor runs here (the test binary doubles as `kriya-host jobd`).

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func startLongTask(t *testing.T, c *Config, job string) int {
	t.Helper()
	folder := filepath.Join(c.Root, job)
	call(t, c, "task", map[string]any{"job": job, "folder": folder, "script": taskScript("echo started", "sleep 300")})
	waitFor(t, "output", 30*time.Second, func() bool {
		s, _ := call(t, c, "jobstate", map[string]any{"job": job})["output"].(string)
		return strings.Contains(s, "started")
	})
	ctl, err := readCtl(job)
	if err != nil || ctl.Pid <= 0 {
		t.Fatalf("ctl.json: %v %v", ctl, err)
	}
	return ctl.Pid
}

func TestJobStateSupervisorKilledIsAnEndNotNoTrace(t *testing.T) {
	c := testHost(t)
	pid := startLongTask(t, c, "hwhost2a")
	// The supervisor dies without writing exit.json (what a kill of Kriya Host's process tree did).
	_ = syscall.Kill(pid, syscall.SIGKILL)
	waitFor(t, "the supervisor gone", 10*time.Second, func() bool { return !pidRunning(pid) })
	st := call(t, c, "jobstate", map[string]any{"job": "hwhost2a"})
	if st["exists"] != true || st["running"] == true {
		t.Fatalf("a job whose supervisor was killed must exist and have ended, got %v", st)
	}
	e, _ := st["exit"].(map[string]any)
	if e == nil || e["code"] != float64(-1) || !strings.Contains(e["error"].(string), "ended without an exit code") {
		t.Fatalf("exit %v", st["exit"])
	}
	if !strings.Contains(st["output"].(string), "started") {
		t.Fatalf("its output is kept: %q", st["output"])
	}
	// It is written once: the next read says the same.
	if st2 := call(t, c, "jobstate", map[string]any{"job": "hwhost2a"}); st2["exists"] != true || st2["exit"] == nil {
		t.Fatalf("%v", st2)
	}
}

func TestJobStateBusySupervisorIsStillRunning(t *testing.T) {
	c := testHost(t)
	old := jobCallTimeout
	jobCallTimeout = time.Second
	defer func() { jobCallTimeout = old }()
	pid := startLongTask(t, c, "hwhost2b")
	// A supervisor that does not answer in time (stopped here; a PC thrashing under an installer there).
	_ = syscall.Kill(pid, syscall.SIGSTOP)
	// SIGSTOP lands asynchronously: a jobstate sent at once could still be answered (2 in 8 runs after the test above).
	waitFor(t, "the supervisor stopped", 10*time.Second, func() bool { return pidStopped(pid) })
	defer func() {
		_ = syscall.Kill(pid, syscall.SIGCONT)
		call(t, c, "jobkill", map[string]any{"job": "hwhost2b"})
	}()
	st := call(t, c, "jobstate", map[string]any{"job": "hwhost2b"})
	if st["exists"] != true || st["running"] != true || st["unanswered"] != true {
		t.Fatalf("a busy supervisor is a running job, got %v", st)
	}
	if _, err := os.Stat(filepath.Join(jobDir("hwhost2b"), "exit.json")); err == nil {
		t.Fatal("no exit.json for a job that still runs")
	}
}

func TestJobStateNeverStartedIsNoTrace(t *testing.T) {
	c := testHost(t)
	if st := call(t, c, "jobstate", map[string]any{"job": "hwnever"}); st["exists"] != false {
		t.Fatalf("%v", st)
	}
}

// pidStopped: is the process in the stopped state (T)? /proc on Linux, ps elsewhere.
func pidStopped(pid int) bool {
	if b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid)); err == nil {
		// pid (comm) S …: the state follows the last ')'.
		f := strings.Fields(string(b[strings.LastIndexByte(string(b), ')')+1:]))
		return len(f) > 0 && (f[0] == "T" || f[0] == "t")
	}
	out, err := exec.Command("ps", "-o", "stat=", "-p", fmt.Sprint(pid)).Output()
	return err == nil && strings.HasPrefix(strings.TrimSpace(string(out)), "T")
}
