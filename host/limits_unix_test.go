//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestTaskKillReapsProcessTree(t *testing.T) {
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
