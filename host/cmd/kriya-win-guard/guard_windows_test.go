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
	"unsafe"
)

func TestWindowsStructSizes(t *testing.T) {
	if unsafe.Sizeof(uintptr(0)) != 8 {
		t.Skip("64-bit Windows ABI layout test")
	}
	if got := unsafe.Sizeof(syscall.StartupInfo{}); got != 104 {
		t.Errorf("sizeof(syscall.StartupInfo) = %d, want 104", got)
	}
	if got := unsafe.Sizeof(startupInfoEx{}); got != 112 {
		t.Errorf("sizeof(startupInfoEx) = %d, want 112", got)
	}
	if got := unsafe.Offsetof(startupInfoEx{}.AttributeList); got != 104 {
		t.Errorf("offsetof(startupInfoEx.AttributeList) = %d, want 104", got)
	}
	if got := unsafe.Sizeof(jobExtLimit{}); got != 144 {
		t.Errorf("sizeof(jobExtLimit) = %d, want 144", got)
	}
}

func TestWindowsProbe(t *testing.T) {
	res := finalizeProbe(probeOS(), IsolationRestricted)
	if !res.OK || !res.JobObject || !res.KillOnJobClose {
		t.Fatalf("expected Windows Job Object probe ok, got: %+v", res)
	}
	if res.FileIsolation {
		t.Fatalf("restricted mode must never report fileIsolation: %+v", res)
	}
}

func TestWindowsAppContainerDeniesUserProfileRead(t *testing.T) {
	probe := finalizeProbe(probeOS(), IsolationAppContainer)
	if !probe.AppContainer {
		t.Skipf("AppContainer unavailable: %s", probe.Reason)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		t.Skip("no home dir")
	}
	// A secret in the user profile (outside any grant) must be unreadable from the AppContainer.
	secretDir, err := os.MkdirTemp(home, ".kriya-s7-secret-")
	if err != nil {
		t.Skipf("cannot create secret dir in home: %v", err)
	}
	defer os.RemoveAll(secretDir)
	secret := filepath.Join(secretDir, "id_rsa")
	if err := os.WriteFile(secret, []byte("TOPSECRET"), 0o600); err != nil {
		t.Fatal(err)
	}
	work := t.TempDir()
	out := filepath.Join(work, "out.txt")
	cfg := LaunchConfig{
		Cwd:                work,
		TmpDir:             filepath.Join(work, "tmp"),
		Argv:               []string{"cmd.exe", "/d", "/c", "type " + secret + " > " + out + " 2>&1"},
		Env:                scrubEnv(os.Environ(), filepath.Join(work, "tmp"), guardLabel(IsolationAppContainer)),
		MemoryMaxBytes:     1 << 30,
		ActiveProcessLimit: 64,
		Isolation:          IsolationAppContainer,
		Home:               home,
	}
	_, err = runGuarded(cfg)
	if err != nil {
		t.Fatalf("runGuarded: %v", err)
	}
	b, _ := os.ReadFile(out)
	if strings.Contains(string(b), "TOPSECRET") {
		t.Fatalf("AppContainer worker read a same-user secret outside its grants: %q", string(b))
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
		Env:                scrubEnv(os.Environ(), tmp, guardLabel(IsolationRestricted)),
		MemoryMaxBytes:     2 << 30,
		ActiveProcessLimit: 256,
		Isolation:          IsolationRestricted,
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

// GitHub's machines run this as administrator: there the list had only Administrators and SYSTEM, and Claude Code in the
// guard could start neither its hooks nor its commands (EPERM), so each answer took two minutes.
func TestWindowsRestrictedTokenOwnsWhatItStarts(t *testing.T) {
	tok, err := createRestrictedUserToken()
	if err != nil {
		t.Fatal(err)
	}
	defer tok.Close()
	dacl, err := tokenDefaultDacl(tok)
	if err != nil {
		t.Fatal(err)
	}
	user, err := tokenUserSID(tok)
	if err != nil {
		t.Fatal(err)
	}
	if !aclHasAce(dacl, aceTypeAccessAllowed, user, genericAll, 0) {
		t.Fatalf("the user may not open the processes the guarded program starts: %x", dacl)
	}
}
