package main

// NAT-SEC3: the guard hides the secret parts of every Kriya One on this machine in both layouts: the container
// layout (~/Kriya/<name>/data/…) and the native one (0.5: ~/Kriya/<name>/agent/…), the VS Code on the canvas's data,
// and instances under another Kriya folder (KRIYA_DIR, ~/.config/kriya-one/<name>.dir).

import (
	"os"
	"path/filepath"
	"testing"
)

// nativeFixture: a guard fixture with a native Kriya One (agent/), a container-layout one (data/), a native one with
// only agent/.one (fresh, no state yet), the VS Code data folder, one elsewhere named by a .dir file, and a plain
// folder under ~/Kriya that is not a Kriya One.
func nativeFixture(t *testing.T) (*guardFixture, map[string]string) {
	t.Helper()
	f := newGuardFixture(t)
	other := filepath.Join(f.home, "elsewhere", "work")
	files := map[string]string{
		"Kriya/one/kriya-one.env":            "NATIVE-ENV",
		"Kriya/one/agent/.one/one.json":      "NATIVE-ONE",
		"Kriya/one/agent/state/vault/key":    "NATIVE-VAULT",
		"Kriya/one/agent/tool-data/gh.json":  "NATIVE-TOOL",
		"Kriya/one/agent/.provision/p":       "NATIVE-PROV",
		"Kriya/one/agent/workspaces/w/a.txt": "workspace",
		"Kriya/one/shared/s.txt":             "shared",
		"Kriya/old/kriya-one.env":            "OLD-ENV",
		"Kriya/old/data/.one/one.json":       "OLD-ONE",
		"Kriya/old/data/state/s.json":        "OLD-STATE",
		"Kriya/fresh/agent/.one/one.json":    "FRESH-ONE",
		"Kriya/vscode/data/coder.json":       "VSCODE-PASS",
		"Kriya/projects/notes.txt":           "projects",
		"elsewhere/work/agent/.one/one.json": "ELSEWHERE-ONE",
		"elsewhere/work/agent/state/x":       "ELSEWHERE-STATE",
		".config/kriya-one/work.dir":         other + "\n",
	}
	for p, s := range files {
		fp := filepath.Join(f.home, p)
		if err := os.MkdirAll(filepath.Dir(fp), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(fp, []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return f, files
}

func TestGuardBlocksNativeKriyaOne(t *testing.T) {
	f, _ := nativeFixture(t)
	blocked := alwaysBlocked()
	for _, p := range []string{
		"Kriya/one/kriya-one.env", "Kriya/one/agent/.one", "Kriya/one/agent/state", "Kriya/one/agent/tool-data", "Kriya/one/agent/.provision",
		"Kriya/old/kriya-one.env", "Kriya/old/data/.one", "Kriya/old/data/state",
		"Kriya/fresh/agent/.one",
		"Kriya/vscode/data",
		"elsewhere/work/agent/.one", "elsewhere/work/agent/state",
	} {
		if !isBlocked(filepath.Join(f.home, p), blocked) {
			t.Errorf("%s is not hidden", p)
		}
	}
	for _, p := range []string{"Kriya/one/agent/workspaces", "Kriya/one/shared", "Kriya/projects", "Kriya/one/agent"} {
		if isBlocked(filepath.Join(f.home, p), blocked) {
			t.Errorf("%s is hidden but holds no secrets", p)
		}
	}
	// Allowing a folder inside a native instance's secrets is refused, even with allow-all.
	if _, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", AllowAll: true, RO: []string{"~/Kriya/one/agent/.one"}}, f.job(), "landlock"); err == nil {
		t.Fatal("allowed a native instance's .one")
	}
}

// A Kriya folder named by KRIYA_DIR (native-start.mjs --data) in the host's environment.
func TestGuardBlocksKriyaDir(t *testing.T) {
	f := newGuardFixture(t)
	base := filepath.Join(f.home, "KriyaData")
	for _, p := range []string{"inst/agent/.one", "inst/agent/state", "vscode/data"} {
		if err := os.MkdirAll(filepath.Join(base, p), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("KRIYA_DIR", base)
	blocked := alwaysBlocked()
	for _, p := range []string{"inst/agent/.one", "inst/agent/state", "vscode/data"} {
		if !isBlocked(filepath.Join(base, p), blocked) {
			t.Errorf("%s under KRIYA_DIR is not hidden", p)
		}
	}
}
