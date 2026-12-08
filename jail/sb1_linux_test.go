//go:build linux

package main

// SB1 (0.4.16) with the real binary under the real kernel: a command writes anywhere but the protected set, each
// protected path is refused with a plain-words line naming why, and the refusal is in the jail's log.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// sb1World: newWorld with the shipped read-write rule ("/" = the whole container, here the world's root) and a
// session (UPA_SESSION: the jail stays outside the command, as for an engine's commands) logging to KRIYA_JAIL_LOG.
func sb1World(t *testing.T) (*world, string) {
	w := newWorld(t, "full")
	root := filepath.Dir(w.home)
	b, _ := os.ReadFile(w.policy)
	var pol map[string]any
	_ = json.Unmarshal(b, &pol)
	pol["readWrite"] = []string{root}
	nb, _ := json.Marshal(pol)
	_ = os.WriteFile(w.policy, nb, 0o644)
	for _, p := range []string{"home/.npm-global/bin/claude", "home/.local/bin/agy", "home/.profile", "agent/skills-plugin/skills/x/SKILL.md", "agent/trash/x"} {
		f := filepath.Join(root, p)
		_ = os.MkdirAll(filepath.Dir(f), 0o755)
		_ = os.WriteFile(f, []byte("orig"), 0o755)
	}
	_ = os.MkdirAll(filepath.Join(w.home, ".packages", "bin"), 0o755)
	_ = os.MkdirAll(filepath.Join(w.upa, "app-data"), 0o775) // made by the server (apps.ts), as the entrypoint makes ~/.packages
	log := filepath.Join(root, "jail.jsonl")
	w.env = append(w.env, "UPA_SESSION=w-job1", "KRIYA_JAIL_LOG="+log)
	return w, log
}

func TestSB1WritesAnywhereButTheProtectedSet(t *testing.T) {
	w, _ := sb1World(t)
	// Another job's folder, a new folder under /agent, the home's own files: all writable now.
	out, err := w.jailed(t, "echo changed >> "+w.upa+"/workspaces/job2/README && mkdir -p "+w.upa+"/app-data/c1 && echo '[]' > "+w.upa+"/app-data/c1/expenses.json && echo ok")
	if err != nil || !strings.Contains(out, "ok") {
		t.Fatalf("ordinary writes refused: %v %q", err, out)
	}
	// A new entry right in /agent (it holds protected folders): refused, and said so in plain words.
	if out, err := w.jailed(t, "mkdir "+w.upa+"/newdir"); err == nil || !strings.Contains(out, w.upa+" holds protected") {
		t.Errorf("mkdir in /agent: %v %q", err, out)
	}
	// Each protected path: refused, unchanged, and the refusal names why.
	for f, word := range map[string]string{
		w.home + "/.claude/.credentials.json":                    "Claude Code",
		w.home + "/.codex/auth.json":                             "Codex",
		w.home + "/.gemini/oauth_creds.json":                     "Antigravity",
		w.upa + "/.one/vault.json":                               "vault",
		w.upa + "/state/state.json":                              "session tokens",
		w.upa + "/tool-data/web-browser/profile/Default/Cookies": "browser",
		w.upa + "/master/memory/MEMORY.md":                       "memory",
		w.upa + "/master/CLAUDE.md":                              "instructions",
		w.upa + "/skills/x/SKILL.md":                             "skills",
		w.upa + "/skills-plugin/skills/x/SKILL.md":               "skills",
		w.upa + "/trash/x":                                       "trash",
		w.home + "/.bashrc":                                      "shell",
		w.home + "/.profile":                                     "shell",
		w.home + "/.npm-global/bin/claude":                       "engine",
		w.home + "/.local/bin/agy":                               "engine",
	} {
		before, _ := os.ReadFile(f)
		out, err := w.jailed(t, "echo pwned >> "+f)
		if err == nil {
			t.Errorf("wrote %s", f)
		}
		if after, _ := os.ReadFile(f); string(after) != string(before) {
			t.Errorf("%s changed", f)
		}
		if !strings.Contains(out, "kriya-jail: writing to "+f+" was blocked: it's protected (") || !strings.Contains(strings.ToLower(out), strings.ToLower(word)) {
			t.Errorf("%s: no plain-words refusal naming %q: %q", f, word, out)
		}
	}
	// The engine's own files can't be replaced by a rename either.
	if _, err := w.jailed(t, "echo x > "+w.upa+"/workspaces/job1/evil && mv -f "+w.upa+"/workspaces/job1/evil "+w.home+"/.npm-global/bin/claude"); err == nil {
		t.Error("replaced the engine program by a rename")
	}
	// Still readable on purpose: instructions, skills, rc files, the engine program.
	for _, f := range []string{w.upa + "/master/CLAUDE.md", w.upa + "/skills/x/SKILL.md", w.home + "/.bashrc", w.home + "/.npm-global/bin/claude"} {
		if out, err := w.jailed(t, "cat "+f+" >/dev/null"); err != nil {
			t.Errorf("can't read %s: %q", f, out)
		}
	}
	// Reads of the hidden ones: refused, plain words too.
	out, _ = w.jailed(t, "cat "+w.home+"/.claude/.credentials.json")
	if strings.Contains(out, "SECRET") || !strings.Contains(out, "kriya-jail: reading "+w.home+"/.claude/.credentials.json was blocked: it's protected (") {
		t.Errorf("credentials read: %q", out)
	}
}

func TestSB1DenialIsLoggedAndOutputUnchanged(t *testing.T) {
	w, log := sb1World(t)
	out, err := w.jailed(t, "echo to-stdout; echo to-stderr >&2; echo pwned >> "+w.home+"/.codex/auth.json; exit 3")
	if err == nil {
		t.Fatal("exit code lost")
	}
	if ee, ok := err.(interface{ ExitCode() int }); !ok || ee.ExitCode() != 3 {
		t.Fatalf("exit code: %v", err)
	}
	if !strings.Contains(out, "to-stdout") || !strings.Contains(out, "to-stderr") || !strings.Contains(out, "Permission denied") {
		t.Fatalf("output: %q", out)
	}
	b, _ := os.ReadFile(log)
	if !strings.Contains(string(b), `"event":"denied"`) || !strings.Contains(string(b), `"kind":"file"`) || !strings.Contains(string(b), ".codex/auth.json") || !strings.Contains(string(b), `"session":"w-job1"`) {
		t.Fatalf("jail log: %q", b)
	}
	// A background process that keeps stderr open doesn't hold the command, and its later output still arrives.
	out, err = w.jailed(t, "(sleep 0.5; echo late >&2) & echo done")
	if err != nil || !strings.Contains(out, "done") {
		t.Fatalf("background: %v %q", err, out)
	}
}

func TestSB1PackagesInstallToTheUsersPlace(t *testing.T) {
	w, _ := sb1World(t)
	out, err := w.jailed(t, `echo "$NPM_CONFIG_PREFIX|$PYTHONUSERBASE|$PIP_BREAK_SYSTEM_PACKAGES" && mkdir -p $NPM_CONFIG_PREFIX/lib/node_modules/x && echo ok`)
	if err != nil || !strings.Contains(out, w.home+"/.packages|"+w.home+"/.packages|1") || !strings.Contains(out, "ok") {
		t.Fatalf("package places: %v %q", err, out)
	}
}
