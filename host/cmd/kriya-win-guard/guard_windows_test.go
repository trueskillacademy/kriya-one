//go:build windows

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestWindowsProbe(t *testing.T) {
	res := probeOS()
	if !res.OK || !res.JobObject || !res.KillOnJobClose {
		t.Fatalf("expected Windows Job Object probe ok, got: %+v", res)
	}
}

func TestWindowsJobObjectKillsOrphanGrandchild(t *testing.T) {
	tmp := t.TempDir()
	pidFile := filepath.Join(tmp, "grandchild.pid")
	// PowerShell spawns a detached sleep process and writes its PID, then exits immediately.
	// kriya-win-guard's Job Object (KILL_ON_JOB_CLOSE + TerminateJobObject) must reap the grandchild.
	psScript := fmt.Sprintf(
		`$p = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 60' -WindowStyle Hidden -PassThru; Set-Content -Path '%s' -Value $p.Id; exit 0`,
		strings.ReplaceAll(pidFile, `'`, `''`),
	)
	cfg := LaunchConfig{
		Cwd:                tmp,
		TmpDir:             tmp,
		Argv:               []string{"powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", psScript},
		Env:                scrubEnv(os.Environ(), tmp),
		MemoryMaxBytes:     2 << 30,
		ActiveProcessLimit: 256,
		UseRestrictedToken: true,
	}
	code, err := runGuarded(cfg)
	if err != nil || code != 0 {
		t.Fatalf("runGuarded failed: code=%d err=%v", code, err)
	}
	b, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("grandchild pid file missing: %v", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil || pid <= 0 {
		t.Fatalf("invalid grandchild pid %q: %v", string(b), err)
	}
	// Give Windows a brief moment to complete job termination, then verify grandchild is dead.
	time.Sleep(300 * time.Millisecond)
	const processQueryLimitedInfo = 0x1000
	h, err := syscall.OpenProcess(processQueryLimitedInfo, false, uint32(pid))
	if err == nil {
		defer syscall.CloseHandle(h)
		var ec uint32
		if syscall.GetExitCodeProcess(h, &ec) == nil && ec == 259 /* STILL_ACTIVE */ {
			t.Fatalf("orphan grandchild pid %d is still alive after Job Object close!", pid)
		}
	}
}
