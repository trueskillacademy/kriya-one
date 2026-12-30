package main

// WIN9: Codex and Antigravity turns the Windows way (engineNoLinks: copies, no link, no Developer Mode). They run here on
// any system, and on the Windows runner with KRIYA_HOST_WINDOWS_ENGINE_JOBS=1. A sign-in must stay as protected as it
// is in its own place: in the job only while a turn runs, back when it was refreshed, never where others may read it.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func win9Sign(t *testing.T) string {
	t.Helper()
	p := filepath.Join(home(), ".gemini", "antigravity-cli", "antigravity-oauth-token")
	_ = os.MkdirAll(filepath.Dir(p), 0o700)
	if err := os.WriteFile(p, []byte("tok"), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func win9There(p string) bool { _, err := os.Lstat(p); return err == nil }

const win9Prompt = `{"event":"user","message":{"content":"hi agy"}}` + "\n"

func TestWin9TheSignInIsInTheJobOnlyWhileATurnRuns(t *testing.T) {
	c := noLinksHost(t)
	win9Sign(t)
	ev, code, _ := turn(t, c, map[string]any{"job": "hwwa1", "engine": "codex", "folder": filepath.Join(c.Root, "a"), "prompt": "hello", "token": testToken})
	if code != "0" || !strings.Contains(ev, "auth=true") {
		t.Fatalf("%q %s", code, ev)
	}
	if win9There(filepath.Join(jobDir("hwwa1"), "codex", "auth.json")) {
		t.Fatal("Codex's sign-in stays in the job folder after the turn")
	}
	_, code, _ = turn(t, c, map[string]any{"job": "hwwa2", "engine": "agy", "folder": filepath.Join(c.Root, "b"), "prompt": win9Prompt, "token": testToken})
	if code != "0" {
		t.Fatal(code)
	}
	if win9There(filepath.Join(jobDir("hwwa2"), "agy", ".gemini", "antigravity-cli", "antigravity-oauth-token")) {
		t.Fatal("Antigravity's sign-in stays in the job folder after the turn")
	}
	// A turn that is stopped, too.
	call(t, c, "engine", map[string]any{"job": "hwwa3", "engine": "codex", "folder": filepath.Join(c.Root, "c"), "prompt": "sleep", "token": testToken})
	cp := filepath.Join(jobDir("hwwa3"), "codex", "auth.json")
	if !win9There(cp) {
		t.Fatal("no sign-in for the turn")
	}
	call(t, c, "jobkill", map[string]any{"job": "hwwa3"})
	waitFor(t, "the turn to end", 10*time.Second, func() bool {
		return call(t, c, "enginestate", map[string]any{"job": "hwwa3"})["exit"] != nil
	})
	if win9There(cp) {
		t.Fatal("a stopped turn leaves the sign-in")
	}
	assertNoLinks(t)
}

func TestWin9AgyFindsTheJobsHomeAsWindowsProgramsLookForIt(t *testing.T) {
	c := noLinksHost(t)
	ev, code, _ := turn(t, c, map[string]any{"job": "hwwb1", "engine": "agy", "folder": filepath.Join(c.Root, "a"), "prompt": win9Prompt, "token": testToken})
	// USERPROFILE too: with HOME alone agy would use the owner's real folder, without the worker's rules and tools.
	if code != "0" || !strings.Contains(ev, "profile=true") {
		t.Fatalf("%q %s", code, ev)
	}
}

// A turn that was cut off (the computer went down) after Codex refreshed its sign-in: the old one no longer works, so
// the refreshed one goes back before the next turn's copy is made.
func TestWin9ARefreshedSignInOfACutOffTurnIsNotLost(t *testing.T) {
	c := noLinksHost(t)
	later := time.Now().Add(time.Minute)
	left := func(p, s string, at time.Time) {
		_ = os.MkdirAll(filepath.Dir(p), 0o700)
		_ = os.WriteFile(p, []byte(s), 0o600)
		_ = os.Chtimes(p, at, at)
	}
	real := filepath.Join(home(), ".codex", "auth.json")
	left(filepath.Join(jobDir("hwwc1"), "codex", "auth.json"), "newer", later)
	turn(t, c, map[string]any{"job": "hwwc1", "engine": "codex", "folder": filepath.Join(c.Root, "a"), "prompt": "x", "token": testToken})
	if b, _ := os.ReadFile(real); string(b) != "newer" {
		t.Fatalf("Codex: %q", b)
	}
	tok := win9Sign(t)
	left(filepath.Join(jobDir("hwwc2"), "agy", ".gemini", "antigravity-cli", filepath.Base(tok)), "newer", later)
	turn(t, c, map[string]any{"job": "hwwc2", "engine": "agy", "folder": filepath.Join(c.Root, "b"), "prompt": win9Prompt, "token": testToken})
	if b, _ := os.ReadFile(tok); string(b) != "newer" {
		t.Fatalf("Antigravity: %q", b)
	}
	// An older copy never replaces a newer sign-in.
	left(filepath.Join(jobDir("hwwc1"), "codex", "auth.json"), "stale", later.Add(-time.Hour))
	turn(t, c, map[string]any{"job": "hwwc1", "engine": "codex", "folder": filepath.Join(c.Root, "a"), "prompt": "x", "token": testToken})
	if b, _ := os.ReadFile(real); string(b) != "newer" {
		t.Fatalf("a stale copy went back: %q", b)
	}
}

func TestWin9ACopyThatCouldNotGoBackIsKept(t *testing.T) {
	d := t.TempDir()
	real, cp := filepath.Join(d, "real"), filepath.Join(d, "copy")
	_ = os.WriteFile(real, []byte("old"), 0o600)
	copyFileIn(real, cp)
	dropCopies([]fileCopy{{Real: real, Copy: cp}})
	if win9There(cp) {
		t.Fatal("the same bytes: the copy goes")
	}
	_ = os.WriteFile(cp, []byte("refreshed"), 0o600)
	later := time.Now().Add(time.Minute)
	_ = os.Chtimes(cp, later, later)
	dropCopies([]fileCopy{{Real: real, Copy: cp}}) // not synced: as when the real file could not be written
	if !win9There(cp) {
		t.Fatal("the only good sign-in was deleted")
	}
	_ = os.Remove(real) // signed out
	dropCopies([]fileCopy{{Real: real, Copy: cp}})
	if win9There(cp) {
		t.Fatal("signed out: the copy goes")
	}
	id := filepath.Join(d, "id")
	_ = os.WriteFile(id, []byte("x"), 0o600)
	dropCopies([]fileCopy{{Real: filepath.Join(d, "none"), Copy: id, New: true}})
	if !win9There(id) {
		t.Fatal("no sign-in: stays")
	}
}

// Windows protects a file by the folder it is in: outside the user's own profile others on the PC may read it.
func TestWin9NoSignInOutsideTheUsersProfile(t *testing.T) {
	c := noLinksHost(t)
	win9Sign(t)
	out := filepath.Join(t.TempDir(), "kh")
	t.Setenv("KRIYA_HOST_HOME", out)
	for _, eng := range []string{"codex", "agy"} {
		b, _ := json.Marshal(map[string]any{"job": "hwwd1", "engine": eng, "folder": filepath.Join(c.Root, "a"), "prompt": win9Prompt, "token": testToken})
		if _, err := dispatch(c, "engine", b); err == nil || !strings.Contains(err.Error(), "outside your user folder") {
			t.Fatalf("%s: %v", eng, err)
		}
		if win9There(filepath.Join(out, "jobs", "hwwd1", "codex", "auth.json")) || win9There(filepath.Join(out, "jobs", "hwwd1", "agy", ".gemini", "antigravity-cli")) {
			t.Fatal("copied there all the same")
		}
	}
}

func TestWin9TheSwitch(t *testing.T) {
	t.Setenv("KRIYA_HOST_WINDOWS_ENGINE_JOBS", "")
	if engineJobs() != (runtime.GOOS != "windows") {
		t.Fatal("on Windows only when switched on, until it was tried on a real PC")
	}
	t.Setenv("KRIYA_HOST_WINDOWS_ENGINE_JOBS", "1")
	if k := strings.Join(jobKinds(), " "); !engineJobs() || !strings.Contains(k, "codex agy") {
		t.Fatal(k)
	}
}
