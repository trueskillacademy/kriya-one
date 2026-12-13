package main

// NAT-HOST4: Kriya Host on Windows (engine.go) linked Codex's auth.json and every entry of the real HOME into a job's
// state folder, the class of NAT-WIN4 (the guarded engine can't cross a link it did not make: "untrusted mount point",
// 448). With engineNoLinks (Windows) a job's state folder holds no link at all; the tests run the Windows way here.

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func noLinksHost(t *testing.T) *Config {
	t.Helper()
	c := engineHost(t)
	old := engineNoLinks
	engineNoLinks = true
	t.Cleanup(func() { engineNoLinks = old })
	return c
}

// The invariant: nothing in any job's state folder is a link (symlink or junction).
func assertNoLinks(t *testing.T) {
	t.Helper()
	if l := findLinks(stateRoot(), 8); len(l) > 0 {
		t.Fatalf("links in the jobs' state folders (the guarded engine can't cross them on Windows): %v", l)
	}
}

func TestHost4CodexTurnHasNoLinkAndARefreshedSignInGoesBack(t *testing.T) {
	c := noLinksHost(t)
	folder := filepath.Join(c.Root, "host-jobs", "cx4")
	ev, code, _ := turn(t, c, map[string]any{"job": "hwcx4", "engine": "codex", "folder": folder, "prompt": "hello", "token": testToken})
	if code != "0" || !strings.Contains(ev, "auth=true") {
		t.Fatalf("exit %q events %s", code, ev)
	}
	assertNoLinks(t)
	if st, err := os.Lstat(filepath.Join(jobDir("hwcx4"), "codex", "auth.json")); err != nil || !st.Mode().IsRegular() {
		t.Fatalf("auth.json is a copy: %v %v", st, err)
	}
	// Codex refreshes its sign-in in the copy: it goes back to the owner's Codex home after the turn.
	time.Sleep(20 * time.Millisecond)
	_, code, _ = turn(t, c, map[string]any{"job": "hwcx4", "engine": "codex", "folder": folder, "prompt": "refresh", "token": testToken})
	if code != "0" {
		t.Fatal(code)
	}
	if b, _ := os.ReadFile(filepath.Join(home(), ".codex", "auth.json")); string(b) != `{"refreshed":true}` {
		t.Fatalf("the refreshed sign-in did not go back: %q", b)
	}
	assertNoLinks(t)
}

func TestHost4AgyTurnHasNoLinkAndCopiesWhatAgyNeeds(t *testing.T) {
	c := noLinksHost(t)
	h := home()
	realAuth := filepath.Join(h, ".gemini", "antigravity-cli")
	_ = os.MkdirAll(realAuth, 0o700)
	for n, v := range map[string]string{"antigravity-oauth-token": "tok", "installation_id": "inst-1", "csrf-token": "run-only"} {
		if err := os.WriteFile(filepath.Join(realAuth, n), []byte(v), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// Folders in the real HOME that the link version linked in: never copied, never linked.
	_ = os.MkdirAll(filepath.Join(h, "Documents"), 0o700)
	folder := filepath.Join(c.Root, "host-jobs", "ag4")
	prompt := `{"event":"user","message":{"content":"hi agy"}}` + "\n"
	ev, code, _ := turn(t, c, map[string]any{"job": "hwag4", "engine": "agy", "folder": folder, "prompt": prompt, "token": testToken, "files": []any{map[string]any{"name": "agy/.gemini/GEMINI.md", "content": "the rules"}}})
	if code != "0" || !strings.Contains(ev, "linked=true gemlinked=true") {
		t.Fatalf("exit %q events %s", code, ev)
	}
	assertNoLinks(t)
	jh := filepath.Join(jobDir("hwag4"), "agy")
	for n, want := range map[string]string{".gemini/antigravity-cli/antigravity-oauth-token": "tok", ".gemini/antigravity-cli/installation_id": "inst-1", ".gitconfig": "[user]\n", ".gemini/settings.json": "{}"} {
		if b, err := os.ReadFile(filepath.Join(jh, filepath.FromSlash(n))); err != nil || string(b) != want {
			t.Fatalf("%s: %q %v", n, b, err)
		}
	}
	if _, err := os.Lstat(filepath.Join(jh, ".gemini", "antigravity-cli", "csrf-token")); err == nil {
		t.Fatal("a run's csrf token is not copied")
	}
	if _, err := os.Lstat(filepath.Join(jh, "Documents")); err == nil {
		t.Fatal("the real HOME's folders are not brought in")
	}
	// A sign-out: the next turn's HOME has no sign-in copy left.
	_ = os.Remove(filepath.Join(realAuth, "antigravity-oauth-token"))
	if _, code, _ = turn(t, c, map[string]any{"job": "hwag4", "engine": "agy", "folder": folder, "prompt": prompt, "token": testToken}); code != "0" {
		t.Fatal(code)
	}
	if _, err := os.Lstat(filepath.Join(jh, ".gemini", "antigravity-cli", "antigravity-oauth-token")); err == nil {
		t.Fatal("signed out: the copy must go")
	}
	assertNoLinks(t)
}

func TestHost4LinksAnEarlierBuildLeftAreRemovedNotFollowed(t *testing.T) {
	d := t.TempDir()
	target := filepath.Join(d, "real")
	_ = os.MkdirAll(target, 0o700)
	_ = os.WriteFile(filepath.Join(target, "keep"), []byte("x"), 0o600)
	h := filepath.Join(d, "home")
	_ = os.MkdirAll(filepath.Join(h, ".gemini"), 0o700)
	l := filepath.Join(h, ".gemini", "antigravity-cli")
	if runtime.GOOS == "windows" {
		// What an earlier build (or NAT-WIN4's class) left on Windows: a junction (Go: ModeIrregular, not ModeSymlink).
		if out, err := exec.Command("cmd", "/c", "mklink", "/J", l, target).CombinedOutput(); err != nil {
			t.Fatalf("mklink /J: %v %s", err, out)
		}
	} else if err := os.Symlink(target, l); err != nil {
		t.Skip("no symlinks here")
	}
	if f := findLinks(h, 4); len(f) != 1 {
		t.Fatalf("findLinks must see the link: %v", f)
	}
	copyAgyHome(filepath.Join(d, "realhome"), h)
	if l := findLinks(h, 4); len(l) > 0 {
		t.Fatalf("links left: %v", l)
	}
	if _, err := os.Stat(filepath.Join(target, "keep")); err != nil {
		t.Fatal("what the link pointed at must stay")
	}
}

func TestHost4SyncBackNeverUndoesASignOut(t *testing.T) {
	d := t.TempDir()
	real, cp := filepath.Join(d, "real.json"), filepath.Join(d, "copy.json")
	_ = os.WriteFile(real, []byte("old"), 0o600)
	copyFileIn(real, cp)
	if syncFileBack(cp, real) {
		t.Fatal("an unchanged copy goes nowhere")
	}
	future := time.Now().Add(time.Minute)
	_ = os.WriteFile(cp, []byte("refreshed"), 0o600)
	_ = os.Chtimes(cp, future, future)
	_ = os.Remove(real) // signed out meanwhile
	if syncFileBack(cp, real) {
		t.Fatal("a sign-out must not be undone")
	}
	_ = os.WriteFile(real, []byte("old"), 0o600)
	if !syncFileBack(cp, real) {
		t.Fatal("a refreshed copy goes back")
	}
	if b, _ := os.ReadFile(real); string(b) != "refreshed" {
		t.Fatalf("%q", b)
	}
	// installation_id: back only while there is none.
	id := fileCopy{Real: filepath.Join(d, "installation_id"), Copy: filepath.Join(d, "id-copy"), New: true}
	_ = os.WriteFile(id.Copy, []byte("made-in-job"), 0o600)
	syncCopiesBack([]fileCopy{id})
	if b, _ := os.ReadFile(id.Real); string(b) != "made-in-job" {
		t.Fatalf("%q", b)
	}
	_ = os.WriteFile(id.Copy, []byte("another"), 0o600)
	syncCopiesBack([]fileCopy{id})
	if b, _ := os.ReadFile(id.Real); string(b) != "made-in-job" {
		t.Fatal("the shared installation_id stays")
	}
}

// The no-link invariant over the source: on the Windows path engine.go makes no link (os.Symlink only behind
// !engineNoLinks), so a new link can't slip in unnoticed.
func TestHost4EngineGoLinksOnlyOffWindows(t *testing.T) {
	b, err := os.ReadFile("engine.go")
	if os.IsNotExist(err) {
		t.Skip("no source here (the test binary runs on a test PC)")
	} else if err != nil {
		t.Fatal(err)
	}
	src := string(b)
	for _, fn := range []string{"func opEngine(", "func codexAuthBack(", "func linkEntries("} {
		if !strings.Contains(src, fn) {
			t.Fatalf("%s moved: update this test", fn)
		}
	}
	op := src[strings.Index(src, "func opEngine("):strings.Index(src, "func withoutEnv(")]
	if n := strings.Count(op, "os.Symlink(") + strings.Count(op, "linkEntries("); n != 3 {
		t.Fatalf("opEngine makes %d links: each must sit behind engineNoLinks (update this test with the new one)", n)
	}
	if strings.Count(op, "if engineNoLinks {") != 2 {
		t.Fatal("opEngine: Codex and agy each branch on engineNoLinks")
	}
}
