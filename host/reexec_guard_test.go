//go:build !windows

package main

// The test binary re-executes itself in many roles (TestMain: jobd, fakeclaude, guard, khmain, …). On 9 Dec 2026 one
// such child ran the whole suite again: serviceowner_test.go's `khmain start` found the real /usr/bin/systemctl
// before the fake one (setPath puts the system folders first), the real one had no bus, so installService fell back
// to `<exe> run` started detached (fallbackStart), and TestMain did not know "run", so it called m.Run(): every
// orphan ran the full suite, which started four more. 7,500+ processes, the conntrack table full, a power cycle.
//
// These tests hold the two guards: a child named with a role TestMain doesn't know never runs the suite, and a child
// of the suite (testSuiteEnv set) runs tests only when it is told which (-test.run). Every child here is bounded: a
// 10 s deadline, its own process group killed after.

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"
)

// runSelfBounded: this test binary with args and env, at most 10 s, its process group killed after; output, exit code
// (-1: it had to be killed).
func runSelfBounded(t *testing.T, env []string, args ...string) (string, int) {
	t.Helper()
	exe, _ := os.Executable()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	err := cmd.Run()
	if cmd.Process != nil {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	if ctx.Err() != nil {
		return out.String(), -1
	}
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return out.String(), ee.ExitCode()
	}
	if err != nil {
		t.Fatal(err)
	}
	return out.String(), 0
}

func envWithout(env []string, k string) []string {
	out := []string{}
	for _, kv := range env {
		if !strings.HasPrefix(kv, k+"=") {
			out = append(out, kv)
		}
	}
	return out
}

func TestReexecUnknownRoleNeverRunsTheSuite(t *testing.T) {
	// Without the suite's marker too: fallbackStart and others hand a child a fresh environment.
	clean := envWithout(os.Environ(), testSuiteEnv)
	for _, role := range []string{"run", "phone-bridge", "no-such-role"} {
		out, code := runSelfBounded(t, clean, role)
		if code != reexecRefused || !strings.Contains(out, "refusing to run the test suite") {
			t.Fatalf("%s: exit %d (want %d), output:\n%.600s", role, code, reexecRefused, out)
		}
	}
}

func TestReexecSuiteInsideTheSuiteRefused(t *testing.T) {
	env := append(envWithout(os.Environ(), testSuiteEnv), testSuiteEnv+"=12345")
	for _, args := range [][]string{nil, {"-test.v"}, {"-test.count=1"}} {
		out, code := runSelfBounded(t, env, args...)
		if code != reexecRefused || !strings.Contains(out, "refusing to run the test suite") {
			t.Fatalf("%v: exit %d (want %d), output:\n%.600s", args, code, reexecRefused, out)
		}
	}
}

// The helper-process pattern (desk_test.go: KRIYA_HOST_DESK_HELPER is the test binary with -test.run) still works.
func TestReexecNamedTestStillRuns(t *testing.T) {
	if os.Getenv("KRIYA_REEXEC_PROBE") == "1" {
		return
	}
	env := append(envWithout(os.Environ(), testSuiteEnv), testSuiteEnv+"=12345", "KRIYA_REEXEC_PROBE=1")
	out, code := runSelfBounded(t, env, "-test.run=^TestReexecNamedTestStillRuns$")
	if code != 0 || !strings.Contains(out, "PASS") {
		t.Fatalf("exit %d, output:\n%.600s", code, out)
	}
}
