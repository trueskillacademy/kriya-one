package main

// HOST-UPD1: what Kriya Host does with an update whose install.sh is gone (killed, computer restarted), step by step,
// and the LaunchAgent's restart with a launchctl that fails.

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type guardWorld struct {
	g        *updateGuard
	exe      string
	posts    []string
	restarts int
	reach    bool
}

func newGuardWorld(t *testing.T, ver string, j updateJournal, alive bool) *guardWorld {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("KRIYA_HOST_HOME", dir)
	w := &guardWorld{exe: filepath.Join(dir, "bin", "kriya-host"), reach: true}
	_ = os.MkdirAll(filepath.Dir(w.exe), 0o755)
	for f, v := range map[string]string{w.exe: "2.0.0", w.exe + ".prev": "1.0.0"} {
		if err := os.WriteFile(f, []byte("#!/bin/sh\necho "+v+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeUpdateJournal(&j)
	was := updaterAlive
	updaterAlive = func(int) bool { return alive }
	t.Cleanup(func() { updaterAlive = was })
	w.g = &updateGuard{exe: w.exe, ver: ver, answers: func() bool { return w.reach },
		post: func(tok, why string) bool {
			if w.reach {
				w.posts = append(w.posts, tok+" "+why)
			}
			return w.reach
		},
		restart: func() { w.restarts++ }, say: func(string) {}}
	return w
}

func (w *guardWorld) inPlace() string {
	b, _ := os.ReadFile(w.exe)
	return strings.Fields(string(b))[2]
}

func waitingJournal() updateJournal {
	return updateJournal{State: "waiting", From: "1.0.0", To: "2.0.0", Token: "tok", Pid: 1}
}

func TestGuardConnectedMeansFinished(t *testing.T) {
	for _, st := range []string{"swapping", "waiting"} {
		j := waitingJournal()
		j.State = st
		w := newGuardWorld(t, "2.0.0", j, false)
		w.g.begin()
		if w.g.look(true, time.Second) || readUpdateJournal() != nil || w.inPlace() != "2.0.0" || w.restarts != 0 {
			t.Fatalf("%s: not finished: %+v", st, readUpdateJournal())
		}
	}
}

func TestGuardLeavesARunningInstallerAlone(t *testing.T) {
	w := newGuardWorld(t, "2.0.0", waitingJournal(), true)
	for i := 0; i < 10; i++ {
		w.g.begin()
	}
	if !w.g.look(false, time.Hour) || w.restarts != 0 || readUpdateJournal().Attempts != 0 {
		t.Fatal("it interfered with a running install.sh")
	}
}

func TestGuardOfflineWaitsThenGoesBackOnlyWhenKriyaAnswers(t *testing.T) {
	w := newGuardWorld(t, "2.0.0", waitingJournal(), false)
	w.reach = false
	for i := 0; i < 100; i++ {
		w.g.look(false, time.Minute)
	}
	if w.restarts != 0 || w.inPlace() != "2.0.0" {
		t.Fatal("went back only because there was no network")
	}
	w.reach = true
	for i := 0; i < 3; i++ {
		w.g.look(false, time.Minute)
	}
	if w.restarts != 1 || w.inPlace() != "1.0.0" || len(w.posts) != 1 || !strings.Contains(w.posts[0], "rolled back") || readUpdateJournal() != nil {
		t.Fatalf("not rolled back and reported: %+v %v", w, readUpdateJournal())
	}
}

func TestGuardStartedAgainAndAgainGoesBackAndReportsLater(t *testing.T) {
	w := newGuardWorld(t, "2.0.0", waitingJournal(), false)
	w.reach = false
	for i := 0; i <= guardMaxStarts; i++ {
		w.g.begin()
	}
	if w.restarts != 1 || w.inPlace() != "1.0.0" {
		t.Fatal("not rolled back")
	}
	if b, _ := os.ReadFile(updateJournalPath()); !strings.Contains(string(b), `"state":"failed"`) {
		t.Fatalf("install.sh can't read this: %s", b)
	}
	// The old one runs now; the report waits for the network.
	w.g.ver = "1.0.0"
	if !w.g.look(false, time.Second) || len(w.posts) != 0 {
		t.Fatal("dropped the report")
	}
	w.reach = true
	if w.g.look(true, time.Second) || len(w.posts) != 1 || readUpdateJournal() != nil {
		t.Fatal("the report was not delivered once")
	}
}

func TestGuardOldVersionRunsSaysTheUpdateWasCutOff(t *testing.T) {
	w := newGuardWorld(t, "1.0.0", updateJournal{State: "swapping", To: "2.0.0", Token: "tok"}, false)
	w.g.look(true, time.Second)
	w.g.look(true, time.Second)
	if len(w.posts) != 1 || !strings.Contains(w.posts[0], "cut off; kriya-host 1.0.0 runs") || readUpdateJournal() != nil {
		t.Fatalf("%v", w.posts)
	}
}

func TestGuardFinishesARollBackThatWasCutOff(t *testing.T) {
	j := waitingJournal()
	j.State, j.Reason = "rolling-back", "why"
	w := newGuardWorld(t, "2.0.0", j, false) // before the old one was put back
	w.g.look(false, time.Second)
	if w.restarts != 1 || w.inPlace() != "1.0.0" || len(w.posts) != 1 {
		t.Fatal("not gone back")
	}
	w = newGuardWorld(t, "2.0.0", j, false) // after it, before its service was started
	_ = os.Rename(w.exe+".prev", w.exe)
	w.g.look(true, time.Second)
	if w.restarts != 1 || w.inPlace() != "1.0.0" || len(w.posts) != 1 || !strings.Contains(w.posts[0], "why; rolled back") {
		t.Fatalf("the new one stayed: %+v", w)
	}
}

func TestGuardKeepsTheNewOneWithoutAWorkingPrevious(t *testing.T) {
	w := newGuardWorld(t, "2.0.0", waitingJournal(), false)
	_ = os.WriteFile(w.exe+".prev", []byte("half"), 0o755)
	w.g.look(false, time.Hour)
	if w.restarts != 0 || w.inPlace() != "2.0.0" {
		t.Fatal("replaced a program that runs by one that doesn't")
	}
}

func TestLaunchdRestart(t *testing.T) {
	for name, c := range map[string]struct {
		gone, fails int // print answers "loaded" this often after bootout; bootstrap fails this often
		ok          bool
	}{"plain": {0, 0, true}, "old one stops slowly": {5, 0, true}, "bootstrap fails first": {0, 3, true}, "never": {0, 99, false}} {
		loaded, slow, boots := true, c.gone, 0
		out := false
		err := launchdRestart("gui/1", "l", "p", func(a ...string) res {
			switch a[0] {
			case "bootout":
				out = true
			case "print":
				if out && loaded {
					if slow--; slow < 0 {
						loaded = false
					}
				}
				if !loaded {
					return res{113, "", "not found"}
				}
			case "bootstrap":
				if loaded {
					t.Errorf("%s: bootstrap before the old one was gone", name)
				}
				if boots++; boots <= c.fails {
					return res{5, "", "Bootstrap failed: 5: Input/output error"}
				}
			}
			return res{0, "", ""}
		}, func(time.Duration) {})
		if (err == nil) != c.ok {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// The real `kriya-host run`: started once too often after an update whose install.sh is gone, it becomes the previous
// program (in place, so this works without a service manager too) and leaves the report for it.
func TestGuardRunHandsOverToThePreviousProgram(t *testing.T) {
	s := newKHSandbox(t)
	cfg := filepath.Join(s.home, ".kriya-host")
	s.joined(cfg)
	_ = os.MkdirAll(filepath.Join(cfg, "bin"), 0o755)
	exe := filepath.Join(cfg, "bin", "kriya-host")
	_ = os.WriteFile(exe, []byte("#!/bin/sh\necho new\n"), 0o755)
	_ = os.WriteFile(exe+".prev", []byte("#!/bin/sh\necho previous $1\n"), 0o755)
	_ = os.WriteFile(filepath.Join(cfg, "update.json"), []byte(`{"state":"waiting","from":"1","to":"`+version+`","token":"`+strings.Repeat("c", 32)+`","pid":999999999,"reason":"","attempts":5}`+"\n"), 0o600)
	out, code := s.kh(nil, "run")
	if code != 0 || !strings.Contains(out, "previous run") {
		t.Fatalf("exit %d: %s", code, out)
	}
	if j := s.read(filepath.Join(cfg, "update.json")); !strings.Contains(j, `"state":"failed"`) || !strings.Contains(j, "rolled back") {
		t.Fatalf("no report left: %s", j)
	}
}
