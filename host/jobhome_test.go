package main

// NAT-SEC5 (incident 14 Dec 2026): a job's shell had KRIYA_HOST_HOME (the Kriya Host running it, for the Stop hook),
// so a `kriya-host join` run in the job for a test Kriya rewrote the machine's real Kriya Host. Jobs now get only
// KRIYA_HOST_JOB_HOME (read by `kriya-host hook` alone), and join / uninstall run inside a job refuse the Kriya Host
// that runs the job unless KRIYA_HOST_HOME_EXPLICIT=1.

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestClaudeJobEnvHasNoHostHome(t *testing.T) {
	t.Setenv("KRIYA_HOST_HOME", t.TempDir())
	t.Setenv("KRIYA_HOST_UNIT", "kriya-host-x")
	env := claudeJobEnv("/state/hw1")
	j := strings.Join(env, "\n")
	for _, bad := range []string{"KRIYA_HOST_HOME=", "KRIYA_HOST_UNIT="} {
		for _, kv := range env {
			if strings.HasPrefix(kv, bad) {
				t.Fatalf("job env has %s:\n%s", bad, j)
			}
		}
	}
	if !strings.Contains(j, "HW_STATE=/state/hw1") || !strings.Contains(j, jobHomeVar+"="+baseDir()) {
		t.Fatalf("job env:\n%s", j)
	}
	// Every other job (task, engine) starts from jobEnv: no Kriya Host home either.
	for _, kv := range jobEnv() {
		if strings.HasPrefix(kv, "KRIYA_HOST_") {
			t.Fatalf("jobEnv has %s", kv)
		}
	}
}

func TestHookFindsItsHostWithoutKriyaHostHome(t *testing.T) {
	kh := t.TempDir()
	t.Setenv("KRIYA_HOST_HOME", "")
	os.Unsetenv("KRIYA_HOST_HOME")
	t.Setenv(jobHomeVar, kh)
	dir := filepath.Join(kh, "jobs", "hw1")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HW_STATE", dir)
	r, w, _ := os.Pipe()
	_, _ = w.WriteString(`{"done":true}`)
	w.Close()
	old := os.Stdin
	os.Stdin = r
	defer func() { os.Stdin = old }()
	cmdHook([]string{"stop"})
	if b, err := os.ReadFile(filepath.Join(dir, "stop.json")); err != nil || string(b) != `{"done":true}` {
		t.Fatalf("stop.json: %q %v", b, err)
	}
}

func TestJoinRefusesTheHostRunningThisJob(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	own := filepath.Join(h, ".kriya-host")
	other := filepath.Join(h, "test-kh")
	for _, tc := range []struct {
		name               string
		home, state, jhome string
		explicit           bool
		refused            bool
	}{
		{"inherited home, in its job", own, filepath.Join(own, "jobs", "hw1"), "", false, true},
		{"default home, in its job", "", filepath.Join(own, "jobs", "hw1"), "", false, true},
		{"default home, job home var only", "", "", own, false, true},
		{"explicit opt-in", own, filepath.Join(own, "jobs", "hw1"), "", true, false},
		{"another folder (a test Kriya Host)", other, filepath.Join(own, "jobs", "hw1"), own, false, false},
		{"not in a job", own, "", "", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("KRIYA_HOST_HOME", tc.home)
			t.Setenv("HW_STATE", tc.state)
			t.Setenv(jobHomeVar, tc.jhome)
			t.Setenv("KRIYA_HOST_HOME_EXPLICIT", map[bool]string{true: "1"}[tc.explicit])
			err := refuseOwnJobHost("join")
			if (err != nil) != tc.refused {
				t.Fatalf("refused=%v want %v (%v)", err != nil, tc.refused, err)
			}
			if err != nil && !strings.Contains(err.Error(), "KRIYA_HOST_HOME") {
				t.Fatalf("message lacks the fix: %v", err)
			}
		})
	}
}

// The CLI end to end: `kriya-host join` in a job of the Kriya Host it would replace fails before the join code is
// spent, and the config stays as it was.
func TestJoinCLIInsideAJobLeavesTheHostAlone(t *testing.T) {
	s := newKHSandbox(t)
	own := filepath.Join(s.home, ".kriya-host")
	s.joined(own)
	before := s.read(filepath.Join(own, "config.json"))
	out, code := s.kh([]string{"KRIYA_HOST_HOME=" + own, "HW_STATE=" + filepath.Join(own, "jobs", "hw1")}, "join", "http://127.0.0.1:9/", "ABCD-EFGH-JKLM")
	if code == 0 || !strings.Contains(out, "runs inside a job") {
		t.Fatalf("join in its own job: code %d\n%s", code, out)
	}
	if s.read(filepath.Join(own, "config.json")) != before {
		t.Fatal("config.json changed")
	}
	out, code = s.kh([]string{"KRIYA_HOST_HOME=" + own, "HW_STATE=" + filepath.Join(own, "jobs", "hw1")}, "uninstall")
	if code == 0 || !strings.Contains(out, "runs inside a job") {
		t.Fatalf("uninstall in its own job: code %d\n%s", code, out)
	}
	if s.read(filepath.Join(own, "config.json")) != before {
		t.Fatal("config.json changed by uninstall")
	}
}

// HOST-UPD2: a join by any process (not in a job) into the folder of a Kriya Host joined to another address is refused
// before the join code is spent; the owner's re-joins still work.
func TestJoinOverAnotherKriyasHostNeedsExplicit(t *testing.T) {
	s := newKHSandbox(t)
	own := filepath.Join(s.home, ".kriya-host")
	s.joined(own) // to http://k:8810
	before := s.read(filepath.Join(own, "config.json"))
	url, joins := stubJoin(t)
	for _, env := range [][]string{{"KRIYA_HOST_HOME=" + own}, {"KRIYA_HOST_UNIT=t2-x"}} {
		out, code := s.kh(env, "join", url, "ABCD-EFGH-JKLM", "--no-start")
		if code == 0 || !strings.Contains(out, "is joined to http://k:8810") || !strings.Contains(out, "KRIYA_HOST_HOME_EXPLICIT=1") {
			t.Fatalf("%v: code %d\n%s", env, code, out)
		}
		if *joins != 0 || s.read(filepath.Join(own, "config.json")) != before {
			t.Fatalf("%v: the code was spent or config.json changed", env)
		}
	}
	// On purpose, and then again to the same address.
	for _, env := range [][]string{{"KRIYA_HOST_HOME=" + own, "KRIYA_HOST_HOME_EXPLICIT=1"}, {"KRIYA_HOST_HOME=" + own}} {
		if out, code := s.kh(env, "join", url, "ABCD-EFGH-JKLM", "--no-start"); code != 0 {
			t.Fatalf("%v: code %d\n%s", env, code, out)
		}
	}
	// Without either variable another Kriya gets a folder of its own, as before.
	url2, _ := stubJoin(t)
	if out, code := s.kh(nil, "join", url2, "ABCD-EFGH-JKLM", "--no-start"); code != 0 || !strings.Contains(out, "a Kriya Host of its own") {
		t.Fatalf("a second Kriya: code %d\n%s", code, out)
	}
}
