package main

// NAT-LNX3 F4: `kriya-host stop` stops a Kriya Host that start ran in the background because there was no
// systemd --user (fallbackStart: a container, WSL, a minimal server). Before, stop only asked systemctl, which failed,
// and the host kept running. It finds it by the pid file in the config folder and stops only a `kriya-host run`.

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A process whose arguments look like fallbackStart's `<exe> run` (sh -c '…' run: "run" is its $0).
func startLookalike(t *testing.T, arg string) *exec.Cmd {
	t.Helper()
	cmd := exec.Command("/bin/sh", "-c", "/bin/sleep 60; :", arg) // the sandbox's PATH has only the fakes
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() { _ = cmd.Wait() }() // reaped as it ends, as init reaps a detached host
	t.Cleanup(func() { _ = cmd.Process.Kill() })
	return cmd
}

func alive(pid int) bool {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return false
	}
	f := strings.Fields(string(b))
	return len(f) > 2 && f[2] != "Z"
}

// noSystemd: systemctl --user answers as it does with no user bus.
func noSystemd(t *testing.T, s *khSandbox) {
	t.Helper()
	fake := "#!/bin/sh\necho \"$(basename \"$0\") $*\" >> '" + s.log + "'\n[ \"$(basename \"$0\")\" = loginctl ] && exit 0\necho 'Failed to connect to bus: No medium found' >&2\nexit 1\n"
	for _, d := range filepath.SplitList(os.Getenv("PATH")) {
		_ = os.WriteFile(filepath.Join(d, "systemctl"), []byte(fake), 0o755)
	}
	_ = os.WriteFile(filepath.Join(s.home, ".local", "bin", "systemctl"), []byte(fake), 0o755)
}

func TestStopEndsABackgroundHostWithoutSystemd(t *testing.T) {
	s := newKHSandbox(t)
	cfg := filepath.Join(s.home, ".kriya-host")
	s.joined(cfg)
	noSystemd(t, s)

	host := startLookalike(t, "run")
	if err := os.WriteFile(filepath.Join(cfg, "kriya-host.pid"), []byte(strconv.Itoa(host.Process.Pid)), 0o600); err != nil {
		t.Fatal(err)
	}
	out, code := s.kh(nil, "stop")
	if code != 0 || !strings.Contains(out, "Stopped the kriya-host that ran in the background (pid "+strconv.Itoa(host.Process.Pid)) {
		t.Fatalf("stop: %d\n%s", code, out)
	}
	deadline := time.Now().Add(3 * time.Second)
	for alive(host.Process.Pid) && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if alive(host.Process.Pid) {
		t.Fatal("the background host still runs")
	}
	if _, err := os.Stat(filepath.Join(cfg, "kriya-host.pid")); !os.IsNotExist(err) {
		t.Fatalf("the pid file is left: %v", err)
	}

	// Nothing in the background and no systemd: stop says so (an error), as before.
	out, code = s.kh(nil, "stop")
	if code == 0 || !strings.Contains(out, "systemctl --user stop") {
		t.Fatalf("no host to stop: %d\n%s", code, out)
	}
}

func TestStopLeavesAReusedPidAlone(t *testing.T) {
	s := newKHSandbox(t)
	cfg := filepath.Join(s.home, ".kriya-host")
	s.joined(cfg)
	noSystemd(t, s)
	other := startLookalike(t, "something-else") // the pid file's number now belongs to another program
	if err := os.WriteFile(filepath.Join(cfg, "kriya-host.pid"), []byte(strconv.Itoa(other.Process.Pid)), 0o600); err != nil {
		t.Fatal(err)
	}
	if out, code := s.kh(nil, "stop"); code == 0 {
		t.Fatalf("stop claimed success:\n%s", out)
	}
	time.Sleep(200 * time.Millisecond)
	if !alive(other.Process.Pid) || other.Process.Signal(syscall.Signal(0)) != nil {
		t.Fatal("stop killed a process that is not kriya-host run")
	}
}
