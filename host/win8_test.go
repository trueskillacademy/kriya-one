package main

import (
	"bytes"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// captureStdout captures os.Stdout during fn.
func captureStdout(t *testing.T, fn func()) string {
	t.Helper()
	old := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = w
	fn()
	_ = w.Close()
	os.Stdout = old
	var buf bytes.Buffer
	_, _ = io.Copy(&buf, r)
	_ = r.Close()
	return buf.String()
}

// writeFakeSchtasks installs a fake schtasks script on PATH (Linux/macOS tests) that logs calls to logPath
// and runs body.
func writeFakeSchtasks(t *testing.T, dir, logPath, body string) {
	t.Helper()
	script := "#!/bin/sh\necho \"$*\" >> '" + logPath + "'\n" + body + "\n"
	p := filepath.Join(dir, "schtasks")
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestWindowsStartupVBSAndParser(t *testing.T) {
	for _, k := range serviceEnvKeys {
		t.Setenv(k, "")
	}
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("USERPROFILE", h)
	t.Setenv("KRIYA_HOST_HOME", "")
	_ = os.Unsetenv("KRIYA_HOST_HOME")

	exe := `C:\Users\alice\My Apps\kriya-host.exe`
	vbs := windowsStartupVBS(exe)
	if !strings.Contains(vbs, `CreateObject("WScript.Shell").Run `) || !strings.Contains(vbs, `, 0, False`) {
		t.Fatalf("unexpected vbs:\n%s", vbs)
	}
	o := parseStartupOwner(vbs)
	if !o.Kriya || o.Home != "" || o.Exec != exe {
		t.Fatalf("default vbs parse: %+v\n%s", o, vbs)
	}

	custom := filepath.Join(h, "custom home & co")
	t.Setenv("KRIYA_HOST_HOME", custom)
	vbs2 := windowsStartupVBS(exe)
	o2 := parseStartupOwner(vbs2)
	if !o2.Kriya || o2.Home != custom || o2.Exec != exe {
		t.Fatalf("custom vbs parse: %+v\n%s", o2, vbs2)
	}

	if o3 := parseStartupOwner(`CreateObject("WScript.Shell").Run "notepad.exe", 0, False`); o3.Kriya {
		t.Fatalf("non-kriya vbs matched: %+v", o3)
	}
}

func TestWindowsStartupVBSSafeAgainstInjection(t *testing.T) {
	for _, k := range serviceEnvKeys {
		t.Setenv(k, "")
	}
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("USERPROFILE", h)
	t.Setenv("KRIYA_HOST_HOME", h+"\r\nCreateObject(\"WScript.Shell\").Run \"calc.exe\"")

	// Malicious exe path with embedded quotes, CRLF, and trailing backslash
	vbs := windowsStartupVBS(`C:\Users\alice\kriya-host.exe"` + "\r\nMsgBox 1")
	lines := strings.Split(strings.TrimSuffix(vbs, "\r\n"), "\r\n")
	if len(lines) != 2 {
		t.Fatalf("expected exactly 2 lines (comment + Run), got %d:\n%s", len(lines), vbs)
	}
	if !strings.HasPrefix(lines[0], "' ") || !strings.HasPrefix(lines[1], `CreateObject("WScript.Shell").Run "`) || !strings.HasSuffix(lines[1], `", 0, False`) {
		t.Fatalf("unexpected VBS structure:\n%s", vbs)
	}
	// Verify every quote inside the VBScript string argument is doubled (no unescaped quote breakout).
	inner := strings.TrimSuffix(strings.TrimPrefix(lines[1], `CreateObject("WScript.Shell").Run "`), `", 0, False`)
	stripped := strings.ReplaceAll(inner, `""`, "")
	if strings.Contains(stripped, `"`) {
		t.Fatalf("unescaped quote found inside VBS string literal: %q", inner)
	}
}

func TestWindowsInstallFallbackOnSchtasksAccessDenied(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses POSIX fake schtasks script")
	}
	w := t.TempDir()
	h := filepath.Join(w, "home")
	appdata := filepath.Join(w, "appdata")
	fakeBin := filepath.Join(w, "bin")
	for _, d := range []string{h, appdata, fakeBin} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	logPath := filepath.Join(w, "schtasks.log")
	writeFakeSchtasks(t, fakeBin, logPath, `echo "ERROR: Access is denied." >&2; exit 1`)

	t.Setenv("HOME", h)
	t.Setenv("USERPROFILE", h)
	t.Setenv("APPDATA", appdata)
	t.Setenv("PATH", fakeBin+":/usr/bin:/bin")
	t.Setenv("KRIYA_HOST_HOME", "")
	t.Setenv("KRIYA_HOST_UNIT", "")
	_ = os.Unsetenv("KRIYA_HOST_HOME")
	_ = os.Unsetenv("KRIYA_HOST_UNIT")

	if err := saveConfig(&Config{URL: "https://kriya.example", Machine: "oldwindows", Key: "kh_test", Root: filepath.Join(h, "kriya-jobs")}); err != nil {
		t.Fatal(err)
	}

	var startedExe string
	origStart := startWindowsBg
	startWindowsBg = func(exe string) (int, error) {
		startedExe = exe
		return 4242, nil
	}
	t.Cleanup(func() { startWindowsBg = origStart })

	fakeExe := `C:\Users\alice\.kriya-host\bin\kriya-host.exe`
	var installErr error
	out := captureStdout(t, func() {
		installErr = installWindowsService(fakeExe)
	})
	if installErr != nil {
		t.Fatalf("installWindowsService failed: %v\noutput:\n%s", installErr, out)
	}

	calls, _ := os.ReadFile(logPath)
	if !strings.Contains(string(calls), "/Create /TN KriyaHost") {
		t.Fatalf("expected schtasks /Create attempt, got:\n%s", calls)
	}
	if startedExe != fakeExe {
		t.Fatalf("expected background start of %q, got %q", fakeExe, startedExe)
	}

	vbsPath := windowsStartupPathFor("kriya-host")
	b, err := os.ReadFile(vbsPath)
	if err != nil {
		t.Fatalf("expected startup vbs at %s: %v", vbsPath, err)
	}
	if !strings.Contains(string(b), `kriya-host.exe"" run`) || !strings.Contains(string(b), ", 0, False") {
		t.Fatalf("unexpected vbs content:\n%s", b)
	}
	if !strings.Contains(out, "Startup") || !strings.Contains(out, vbsPath) || !strings.Contains(out, "4242") {
		t.Fatalf("output should clearly state fallback mechanism and pid:\n%s", out)
	}

	o := ownerOfWindows("kriya-host")
	if !o.Exists || !o.Kriya || !sameDir(o.Home, defaultHome()) || o.Exec != fakeExe || o.Where != vbsPath {
		t.Fatalf("ownerOfWindows: %+v", o)
	}
	if st := serviceStatusWindows(); st != "installed" {
		t.Fatalf("serviceStatusWindows = %q, want installed", st)
	}

	// Uninstall removes the Startup launcher.
	uninstallWindowsService()
	if _, err := os.Stat(vbsPath); !os.IsNotExist(err) {
		t.Fatalf("startup vbs still exists after uninstall: %v", err)
	}
	if st := serviceStatusWindows(); st != "not installed" {
		t.Fatalf("serviceStatusWindows after uninstall = %q, want not installed", st)
	}
}

func TestWindowsInstallPrefersSchtasksWhenItWorks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses POSIX fake schtasks script")
	}
	w := t.TempDir()
	h := filepath.Join(w, "home")
	appdata := filepath.Join(w, "appdata")
	fakeBin := filepath.Join(w, "bin")
	for _, d := range []string{h, appdata, fakeBin} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	logPath := filepath.Join(w, "schtasks.log")
	writeFakeSchtasks(t, fakeBin, logPath, `
case "$1" in
  /Query)
    echo '<Task><Actions><Exec><Command>"C:\Users\alice\.kriya-host\bin\kriya-host.exe"</Command><Arguments>run</Arguments></Exec></Actions></Task>'
    exit 0 ;;
  *) exit 0 ;;
esac`)

	t.Setenv("HOME", h)
	t.Setenv("USERPROFILE", h)
	t.Setenv("APPDATA", appdata)
	t.Setenv("PATH", fakeBin+":/usr/bin:/bin")
	t.Setenv("KRIYA_HOST_HOME", "")
	t.Setenv("KRIYA_HOST_UNIT", "")
	_ = os.Unsetenv("KRIYA_HOST_HOME")
	_ = os.Unsetenv("KRIYA_HOST_UNIT")

	if err := saveConfig(&Config{URL: "https://kriya.example", Machine: "winbox", Key: "kh_test", Root: filepath.Join(h, "kriya-jobs")}); err != nil {
		t.Fatal(err)
	}

	// Plant a stale Startup .vbs to verify schtasks success cleans it up.
	staleVBS := windowsStartupPathFor("kriya-host")
	if err := os.MkdirAll(filepath.Dir(staleVBS), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(staleVBS, []byte("stale"), 0o644); err != nil {
		t.Fatal(err)
	}

	bgCalled := false
	origStart := startWindowsBg
	startWindowsBg = func(exe string) (int, error) {
		bgCalled = true
		return 0, nil
	}
	t.Cleanup(func() { startWindowsBg = origStart })

	fakeExe := `C:\Users\alice\.kriya-host\bin\kriya-host.exe`
	var installErr error
	out := captureStdout(t, func() {
		installErr = installWindowsService(fakeExe)
	})
	if installErr != nil {
		t.Fatalf("installWindowsService failed: %v", installErr)
	}
	if bgCalled {
		t.Fatal("background starter should not be called when schtasks succeeds")
	}
	if _, err := os.Stat(staleVBS); !os.IsNotExist(err) {
		t.Fatalf("stale vbs should be removed when schtasks succeeds: %v", err)
	}
	calls, _ := os.ReadFile(logPath)
	if !strings.Contains(string(calls), "/Create /TN KriyaHost") || !strings.Contains(string(calls), "/Run /TN KriyaHost") {
		t.Fatalf("expected schtasks /Create and /Run, got:\n%s", calls)
	}
	if !strings.Contains(out, "logon task KriyaHost") {
		t.Fatalf("expected logon task message, got:\n%s", out)
	}
	o := ownerOfWindows("kriya-host")
	if !o.Exists || !o.Kriya || o.Where != "the logon task KriyaHost" {
		t.Fatalf("ownerOfWindows: %+v", o)
	}
}

func TestExeConfigDirResolution(t *testing.T) {
	w := t.TempDir()

	// Case 1: config.json in parent when exe is in bin/
	customHome := filepath.Join(w, ".kriya-host-professional")
	customBin := filepath.Join(customHome, "bin")
	if err := os.MkdirAll(customBin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(customHome, "config.json"), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := exeConfigDir(filepath.Join(customBin, "kriya-host")); got != customHome {
		t.Fatalf("bin parent: got %q, want %q", got, customHome)
	}

	// Case 2: config.json directly next to exe
	flatHome := filepath.Join(w, "flat-host")
	if err := os.MkdirAll(flatHome, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(flatHome, "config.json"), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := exeConfigDir(filepath.Join(flatHome, "kriya-host")); got != flatHome {
		t.Fatalf("next to exe: got %q, want %q", got, flatHome)
	}

	// Case 3: no config.json anywhere near exe
	emptyBin := filepath.Join(w, "other", "bin")
	if err := os.MkdirAll(emptyBin, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := exeConfigDir(filepath.Join(emptyBin, "kriya-host")); got != "" {
		t.Fatalf("no config: got %q, want empty", got)
	}
}

func TestStatusFindsExeRelativeFolderWhenEnvUnset(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("subprocess status test uses khSandbox on Linux")
	}
	s := newKHSandbox(t)
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	selfBytes, err := os.ReadFile(self)
	if err != nil {
		t.Fatal(err)
	}

	// Put a copy of the test binary inside <custom>/bin/kriya-host with <custom>/config.json,
	// while ~/.kriya-host does NOT exist and KRIYA_HOST_HOME is unset.
	custom := filepath.Join(s.home, ".kriya-host-professional")
	customBin := filepath.Join(custom, "bin")
	if err := os.MkdirAll(customBin, 0o755); err != nil {
		t.Fatal(err)
	}
	s.joined(custom)
	exe := filepath.Join(customBin, "kriya-host")
	if err := os.WriteFile(exe, selfBytes, 0o755); err != nil {
		t.Fatal(err)
	}

	runStatus := func(bin string, extraEnv ...string) (string, int) {
		cmd := exec.Command(bin, "khmain", "status")
		cmd.Env = append([]string{"HOME=" + s.home, "XDG_CONFIG_HOME=" + s.xdg, "PATH=" + os.Getenv("PATH"), "USER=khtest", "KRIYA_HOST_PTY=jobd"}, extraEnv...)
		out, err := cmd.CombinedOutput()
		code := 0
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
		} else if err != nil {
			t.Fatal(err)
		}
		return string(out), code
	}

	// Unset KRIYA_HOST_HOME: finds custom folder from exe's parent of bin/.
	out, code := runStatus(exe)
	if code != 0 {
		t.Fatalf("exe-relative status failed (%d):\n%s", code, out)
	}
	if !strings.Contains(out, `"home": "`+custom+`"`) || !strings.Contains(out, `"machine": "m"`) {
		t.Fatalf("expected custom home in status output:\n%s", out)
	}

	// Next-to-exe layout: config.json in same folder as exe.
	flat := filepath.Join(s.home, "flat-host")
	s.joined(flat)
	flatExe := filepath.Join(flat, "kriya-host")
	if err := os.WriteFile(flatExe, selfBytes, 0o755); err != nil {
		t.Fatal(err)
	}
	out, code = runStatus(flatExe)
	if code != 0 || !strings.Contains(out, `"home": "`+flat+`"`) {
		t.Fatalf("flat exe-relative status (%d):\n%s", code, out)
	}

	// Explicit KRIYA_HOST_HOME still takes precedence over exe-relative config.json.
	override := filepath.Join(s.home, "explicit-home")
	s.joined(override)
	out, code = runStatus(exe, "KRIYA_HOST_HOME="+override)
	if code != 0 || !strings.Contains(out, `"home": "`+override+`"`) {
		t.Fatalf("explicit KRIYA_HOST_HOME should win (%d):\n%s", code, out)
	}
}
