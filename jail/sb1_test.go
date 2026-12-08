package main

// SB1 (0.4.16): inside the Kriya One container a command may write anywhere the container lets its user write,
// except a protected set (policy.json "hide": no access; "protect": readable, never written), and a refusal is said
// in plain words. Policy-level tests (no Landlock): sb1_linux_test.go runs the real jail.

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

var agentEnv = map[string]string{"HOME": "/home/agent", "UPA_HOME": "/agent"}

func TestSB1ShippedPolicyWritesTheWholeContainer(t *testing.T) {
	pl := resolvePlan(testPolicy(t), agentEnv)
	if !slices.Contains(pl.RW, "/") {
		t.Fatalf("readWrite should be the whole container (\"/\"), got %v", pl.RW)
	}
}

// The protected set, one path per entry, each with the reason the message gives.
var sb1Protected = map[string]string{
	"/home/agent/.claude/.credentials.json":                "Claude Code",
	"/home/agent/.claude.json":                             "Claude Code",
	"/home/agent/.codex/auth.json":                         "Codex",
	"/home/agent/.gemini/oauth_creds.json":                 "Antigravity",
	"/agent/state/state.json":                              "session tokens",
	"/agent/.one/secrets.json":                             "secrets",
	"/agent/.one/vault.json":                               "vault",
	"/vault-key/vault.key":                                 "vault",
	"/agent/tool-data/web-browser/profile/Default/Cookies": "browser",
	"/var/lib/kriya-browser/browserd.sock":                 "browser",
	"/home/agent/.ssh/id_ed25519":                          "keys",
	"/run/upa/secrets.json":                                "secrets",
	"/agent/master/memory/MEMORY.md":                       "memory",
}

// Readable, never written: what runs outside the jail or is the assistant's own instructions.
var sb1WriteProtected = map[string]string{
	"/home/agent/.bashrc":                    "shell",
	"/home/agent/.profile":                   "shell",
	"/home/agent/.npm-global/bin/claude":     "engine",
	"/home/agent/.local/bin/agy":             "engine",
	"/agent/master/CLAUDE.md":                "instructions",
	"/agent/skills/write-a-skill/SKILL.md":   "skills",
	"/agent/skills-plugin/skills/x/SKILL.md": "skills",
	"/agent/trash/x":                         "trash",
}

func TestSB1EveryProtectedPathHasAReason(t *testing.T) {
	pl := resolvePlan(testPolicy(t), agentEnv)
	for p, word := range sb1Protected {
		if !isHidden(p, pl.Hide) {
			t.Errorf("%s is not hidden", p)
		}
		why := pl.why(p)
		if why == "" || !strings.Contains(strings.ToLower(why), strings.ToLower(word)) {
			t.Errorf("%s: reason %q should mention %q", p, why, word)
		}
	}
	for p, word := range sb1WriteProtected {
		if isHidden(p, pl.Hide) {
			t.Errorf("%s is hidden (it should stay readable)", p)
		}
		if !isHidden(p, pl.Protect) {
			t.Errorf("%s is not write-protected", p)
		}
		why := pl.why(p)
		if why == "" || !strings.Contains(strings.ToLower(why), strings.ToLower(word)) {
			t.Errorf("%s: reason %q should mention %q", p, why, word)
		}
	}
	// Ordinary places stay unprotected.
	for _, p := range []string{"/agent/workspaces/job2/README", "/agent/canvas/c1/v1/data.json", "/agent/app-data/c1/expenses.json", "/home/agent/.packages/lib/python3.12/site-packages/x", "/shared/x", "/home/agent/notes.txt"} {
		if isHidden(p, pl.Hide) || isHidden(p, pl.Protect) {
			t.Errorf("%s is protected: %q", p, pl.why(p))
		}
	}
}

// The rules: read-write everywhere but the hidden and write-protected paths, the kernel's own file systems and
// what the protected ones contain; a session folder the server grants inside a protected one (master/drafts) stays.
func TestSB1RulesCarveAroundTheProtectedSet(t *testing.T) {
	d := t.TempDir()
	for _, p := range []string{"home/.claude", "home/.npm-global/bin", "home/.npm-global/lib", "home/.local/bin", "home/.local/lib", "home/work", "agent/master/drafts", "agent/master/memory", "agent/workspaces/job2", "agent/state"} {
		_ = os.MkdirAll(filepath.Join(d, p), 0o755)
	}
	_ = os.WriteFile(filepath.Join(d, "home/.bashrc"), []byte("# rc"), 0o644)
	_ = os.WriteFile(filepath.Join(d, "home/.npm-global/bin/claude"), []byte("#!"), 0o755)
	_ = os.WriteFile(filepath.Join(d, "home/.local/bin/agy"), []byte("#!"), 0o755)
	_ = os.WriteFile(filepath.Join(d, "agent/master/CLAUDE.md"), []byte("#"), 0o644)
	pl := &Plan{
		Hide:    []string{filepath.Join(d, "home/.claude"), filepath.Join(d, "agent/state"), filepath.Join(d, "agent/master/memory")},
		Protect: []string{filepath.Join(d, "home/.bashrc"), filepath.Join(d, "home/.npm-global"), filepath.Join(d, "home/.local/bin/agy"), filepath.Join(d, "agent/master")},
		RO:      []string{d},
		RW:      []string{d, filepath.Join(d, "agent/master/drafts")},
	}
	rw := map[string]bool{}
	for _, r := range rules(pl, 3) {
		if r.Rights == rwRights(3) {
			rw[strings.TrimPrefix(r.Path, d+"/")] = true
		}
	}
	for _, want := range []string{"home/work", "home/.local/lib", "agent/workspaces", "agent/master/drafts"} {
		if !rw[want] {
			t.Errorf("%s should be read-write; rw rules: %v", want, rw)
		}
	}
	for p := range rw {
		for _, bad := range []string{"home/.claude", "home/.bashrc", "home/.npm-global", "home/.local/bin/agy", "agent/master/CLAUDE.md", "agent/master/memory", "agent/state"} {
			if p == bad || strings.HasPrefix(p, bad+"/") || p == "home" || p == "agent" || p == "agent/master" || p == "home/.local/bin" {
				t.Errorf("read-write rule on %s", p)
			}
		}
	}
	// "/" as the read-write root never grants the kernel's own file systems as such (/proc, /sys, /dev keep their rules).
	pl2 := &Plan{RW: []string{"/"}, RO: []string{"/"}, Hide: []string{"/run", "/root"}}
	for _, r := range rules(pl2, 3) {
		if r.Rights == rwRights(3) && (within(r.Path, "/proc") || within(r.Path, "/sys") || within(r.Path, "/dev")) {
			t.Errorf("read-write rule on %s", r.Path)
		}
	}
}

func TestSB1DenialMessagesInPlainWords(t *testing.T) {
	pl := resolvePlan(testPolicy(t), agentEnv)
	cases := []struct{ line, want string }{
		{`bash: /home/agent/.claude/settings.json: Permission denied`, `kriya-jail: writing to /home/agent/.claude/settings.json was blocked: it's protected (Claude Code`},
		{`PermissionError: [Errno 13] Permission denied: '/home/agent/.codex/auth.json'`, `/home/agent/.codex/auth.json was blocked: it's protected (Codex`},
		{`cat: /agent/.one/vault.json: Permission denied`, `reading /agent/.one/vault.json was blocked: it's protected (`},
		{`touch: cannot touch '/agent/master/CLAUDE.md': Permission denied`, `writing to /agent/master/CLAUDE.md was blocked: it's protected (`},
		{`Error: EACCES: permission denied, open '/agent/tool-data/web-browser/profile/Default/Cookies'`, `it's protected (the browser`},
		{`bash: /home/agent/.npm-global/bin/claude: Permission denied`, `writing to /home/agent/.npm-global/bin/claude was blocked: it's protected (`},
	}
	for _, c := range cases {
		got := explainLine(c.line, pl)
		if !strings.Contains(got, c.want) {
			t.Errorf("%q\n  got  %q\n  want …%s…", c.line, got, c.want)
		}
	}
	// Not the jail: a root-owned file outside the protected set gets the file-permission wording; other lines nothing.
	if got := explainLine(`touch: cannot touch '/etc/hosts': Permission denied`, pl); !strings.Contains(got, "file permissions") || strings.Contains(got, "protected") {
		t.Errorf("/etc/hosts: %q", got)
	}
	// A new entry directly in a folder that holds protected ones (the home, /agent): said as such, not as permissions.
	if got := explainLine(`mkdir: cannot create directory '/agent/newdir': Permission denied`, pl); !strings.Contains(got, "/agent holds protected") {
		t.Errorf("/agent/newdir: %q", got)
	}
	// Claude Code's own shell snapshot (its bash writes it into the session's hidden folder; it carries on without it):
	// harmless, refused before 0.4.16 too, so no line and no audit event for it (live check, 8 Dec: a chat alert each session).
	snap := `/opt/upa/jail/bin/bash: line 6: /agent/state/sessions/master/claude-local/shell-snapshots/snapshot-bash-1796742425928-dxzlu9.sh: Permission denied`
	// A /proc or /dev path refused (another user's process, a device) is not the jail's file rules: nothing is said, and
	// never the program's own path (live check, 8 Dec: "writing to /opt/upa/jail/bin/bash was refused").
	for _, l := range []string{`/opt/upa/jail/bin/bash: line 1: /proc/3897/environ: Permission denied`, `bash: /dev/kmsg: Operation not permitted`} {
		if got := explainLine(l, pl); got != "" {
			t.Errorf("%q explained as %q", l, got)
		}
	}
	if got := explainLine(snap, pl); got != "" {
		t.Errorf("shell snapshot explained as %q", got)
	}
	for _, l := range []string{"all good", "Permission denied", "ls: cannot access '/nope': No such file or directory"} {
		if got := explainLine(l, pl); got != "" {
			t.Errorf("%q explained as %q", l, got)
		}
	}
}

// Packages go to the user's own places: npm -g and pip --user work inside the jail.
func TestSB1UserPackageLocations(t *testing.T) {
	p := testPolicy(t)
	env := scrubEnv([]string{"HOME=/home/agent", "NPM_CONFIG_PREFIX=/home/agent/.npm-global", "PATH=/usr/bin:/bin"}, p)
	env = packageEnv(env, p)
	m := envMap(env)
	if m["NPM_CONFIG_PREFIX"] != "/home/agent/.packages" || m["PYTHONUSERBASE"] != "/home/agent/.packages" {
		t.Errorf("NPM_CONFIG_PREFIX = %q, PYTHONUSERBASE = %q", m["NPM_CONFIG_PREFIX"], m["PYTHONUSERBASE"])
	}
	if m["PIP_BREAK_SYSTEM_PACKAGES"] != "1" {
		t.Errorf("PIP_BREAK_SYSTEM_PACKAGES = %q", m["PIP_BREAK_SYSTEM_PACKAGES"])
	}
	if !strings.HasPrefix(m["PATH"], "/home/agent/.packages/bin:") {
		t.Errorf("PATH = %q", m["PATH"])
	}
}
