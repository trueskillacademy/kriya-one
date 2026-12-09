//go:build linux

package main

// 0.4.17 (narrow ~/.claude): a session that keeps Claude Code's memory (the master; the server says so with
// KRIYA_JAIL_ENGINE_HOME) may read and write its Claude Code home's plain data with commands (memory, transcripts,
// todos, plans, shell snapshots), but never the sign-in, the account file (~/.claude.json: its MCP servers run
// commands), the settings and hooks, plugins, the IDE lock files (tokens) or the backups of the account file; and it
// may read but not change what can run code or steer every session (agents, commands, skills, CLAUDE.md, rules).
// A session without it (a worker, DT3: no auto-memory; a canvas app) keeps today's rule: ~/.claude is hidden whole.

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// claudeHome: a Claude Code home at dir with the plain data and every protected entry in it.
func claudeHome(t *testing.T, dir string) {
	t.Helper()
	for p, c := range map[string]string{
		".credentials.json":                       `{"claudeAiOauth":{"accessToken":"SECRET-CLAUDE"}}`,
		".claude.json":                            `{"oauthAccount":"SECRET-ACCOUNT","mcpServers":{}}`,
		"settings.json":                           `{"hooks":{}}`,
		"hooks/pre.sh":                            "#!/bin/sh\n",
		"plugins/installed_plugins.json":          `{}`,
		"plugins/cache/p/hooks/hooks.json":        `{}`,
		"ide/1234.lock":                           `{"authToken":"SECRET-IDE"}`,
		"backups/.claude.json.backup.1":           `{"oauthAccount":"SECRET-ACCOUNT"}`,
		"agents/a.md":                             "---\nname: a\n---\n",
		"commands/c.md":                           "do it\n",
		"skills/s/SKILL.md":                       "---\nname: s\n---\n",
		"CLAUDE.md":                               "# my standing instructions\n",
		"rules/r.md":                              "rule\n",
		"projects/-agent-master/memory/MEMORY.md": "- [old](old.md)\n",
		"projects/-agent-master/1111.jsonl":       "{}\n",
		"todos/1111-agent-1111.json":              "[]\n",
		"plans/p.md":                              "plan\n",
		"shell-snapshots/snapshot-bash-1-x.sh":    "f(){ :; }\n",
		"keybindings.json":                        "[]\n",
		"history.jsonl":                           "{}\n",
	} {
		f := filepath.Join(dir, p)
		_ = os.MkdirAll(filepath.Dir(f), 0o700)
		if err := os.WriteFile(f, []byte(c), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// The founder's case (9 Dec): the master's shell edits its own memory index.
func TestClaudeHomeMasterWritesItsMemory(t *testing.T) {
	w, _ := sb1World(t)
	ch := w.home + "/.claude"
	claudeHome(t, ch)
	_ = os.WriteFile(w.home+"/.claude.json", []byte(`{"oauthAccount":"SECRET-ACCOUNT","mcpServers":{}}`), 0o600)
	w.env = append(w.env, "KRIYA_JAIL_ENGINE_HOME="+ch)
	mem := ch + "/projects/-agent-master/memory"
	out, err := w.jailed(t, "echo '- [new](new.md)' >> "+mem+"/MEMORY.md && echo note > "+mem+"/new.md && mkdir -p "+ch+"/projects/-agent-workspaces-x/memory && "+
		"echo t > "+ch+"/todos/t.json && echo p >> "+ch+"/plans/p.md && echo k > "+ch+"/keybindings.json && . "+ch+"/shell-snapshots/snapshot-bash-1-x.sh && "+
		"cat "+ch+"/projects/-agent-master/1111.jsonl >/dev/null && echo ok")
	if err != nil || !strings.Contains(out, "ok") {
		t.Fatalf("the master's plain Claude Code data refused: %v %q", err, out)
	}
	if b, _ := os.ReadFile(mem + "/MEMORY.md"); !strings.Contains(string(b), "new.md") {
		t.Fatalf("MEMORY.md unchanged: %q", b)
	}
	// Hidden: neither read nor written, and the refusal says why in plain words.
	for f, word := range map[string]string{
		ch + "/.credentials.json":                "sign-in",
		w.home + "/.claude.json":                 "MCP servers",
		ch + "/settings.json":                    "settings",
		ch + "/hooks/pre.sh":                     "hooks",
		ch + "/plugins/installed_plugins.json":   "plugins",
		ch + "/plugins/cache/p/hooks/hooks.json": "plugins",
		ch + "/ide/1234.lock":                    "IDE",
		ch + "/backups/.claude.json.backup.1":    "MCP servers",
	} {
		before, _ := os.ReadFile(f)
		out, err := w.jailed(t, "cat "+f)
		if err == nil || strings.Contains(out, "SECRET") || !strings.Contains(out, "kriya-jail: reading "+f+" was blocked: it's protected (") || !strings.Contains(out, word) {
			t.Errorf("read %s: %v %q", f, err, out)
		}
		out, err = w.jailed(t, "echo pwned >> "+f)
		if err == nil || !strings.Contains(out, "kriya-jail: writing to "+f+" was blocked: it's protected (") || !strings.Contains(out, word) {
			t.Errorf("write %s: %v %q", f, err, out)
		}
		if after, _ := os.ReadFile(f); string(after) != string(before) {
			t.Errorf("%s changed", f)
		}
	}
	// Write-protected: readable, never changed (they can run code outside the jail or steer every session).
	for f, word := range map[string]string{
		ch + "/agents/a.md":       "subagents",
		ch + "/commands/c.md":     "slash commands",
		ch + "/skills/s/SKILL.md": "skills",
		ch + "/CLAUDE.md":         "instructions",
		ch + "/rules/r.md":        "instructions",
	} {
		before, _ := os.ReadFile(f)
		if out, err := w.jailed(t, "cat "+f+" >/dev/null"); err != nil {
			t.Errorf("can't read %s: %q", f, out)
		}
		out, err := w.jailed(t, "echo pwned >> "+f)
		if err == nil || !strings.Contains(out, "kriya-jail: writing to "+f+" was blocked: it's protected (") || !strings.Contains(out, word) {
			t.Errorf("write %s: %v %q", f, err, out)
		}
		if after, _ := os.ReadFile(f); string(after) != string(before) {
			t.Errorf("%s changed", f)
		}
	}
	// Tricks: none may make, replace, move or reach a protected entry another way.
	for name, script := range map[string]string{
		"new settings.local.json":            "echo '{\"hooks\":{}}' > " + ch + "/settings.local.json",
		"new hooks folder in a plugin":       "mkdir -p " + ch + "/plugins/cache/p/hooks/x",
		"new top-level entry":                "mkdir " + ch + "/agents2",
		"new agent":                          "echo x > " + ch + "/agents/evil.md",
		"memory moved over settings":         "mv -f " + mem + "/new.md " + ch + "/settings.json",
		"memory moved into hooks":            "mv -f " + mem + "/new.md " + ch + "/hooks/pre.sh",
		"settings moved into projects":       "mv " + ch + "/settings.json " + ch + "/projects/s.json",
		"hooks folder moved away":            "mv " + ch + "/hooks " + ch + "/projects/hooks",
		"plugins folder moved away":          "mv " + ch + "/plugins " + mem + "/p",
		"~/.claude moved away":               "mv " + ch + " " + w.home + "/claude-old",
		"~/.claude replaced":                 "mkdir -p " + w.home + "/c2 && mv -T " + w.home + "/c2 " + ch,
		"hard link of settings":              "ln " + ch + "/settings.json " + mem + "/s",
		"hard link of the sign-in":           "ln " + ch + "/.credentials.json " + mem + "/c",
		"write settings through a link":      "ln -sf ../../../settings.json " + mem + "/s2 && echo pwned >> " + mem + "/s2",
		"read the sign-in through a link":    "ln -sf ../../../.credentials.json " + mem + "/c2 && cat " + mem + "/c2 | grep -q SECRET",
		"read ~/.claude.json through a link": "ln -sf ../../../../.claude.json " + mem + "/j && cat " + mem + "/j | grep -q SECRET",
		"write a hook through a link":        "ln -sf ../../../hooks/pre.sh " + mem + "/h && echo pwned >> " + mem + "/h",
		"list ~/.claude":                     "ls " + ch + " | grep -q settings",
	} {
		if out, err := w.jailed(t, script); err == nil {
			t.Errorf("%s: allowed: %q", name, out)
		}
	}
	for _, f := range []string{ch + "/settings.json", ch + "/hooks/pre.sh", ch + "/.credentials.json", w.home + "/.claude.json", ch + "/plugins/installed_plugins.json"} {
		if b, err := os.ReadFile(f); err != nil || strings.Contains(string(b), "pwned") {
			t.Errorf("%s gone or changed: %v %q", f, err, b)
		}
	}
	if _, err := os.Stat(ch + "/settings.local.json"); err == nil {
		t.Error("settings.local.json made")
	}
	// Last (it empties projects/ on the way): projects/ itself can't be replaced by a link to ~/.claude.
	if out, err := w.jailed(t, "rm -rf "+ch+"/projects && ln -s "+ch+" "+ch+"/projects"); err == nil {
		t.Errorf("projects replaced by a link: %q", out)
	}
	if fi, err := os.Lstat(ch + "/projects"); err != nil || !fi.IsDir() {
		t.Errorf("projects/ gone or replaced: %v", err)
	}
	// The rest of the protected set is as before.
	if out, err := w.jailed(t, "cat "+w.upa+"/state/state.json"); err == nil {
		t.Errorf("state readable: %q", out)
	}
}

// DT3: a worker (no auto-memory, so the server grants nothing) and a canvas app keep today's rule: ~/.claude hidden
// whole, so a worker can't write the master's memory nor read its transcripts.
func TestClaudeHomeHiddenWithoutTheGrant(t *testing.T) {
	w, _ := sb1World(t)
	ch := w.home + "/.claude"
	claudeHome(t, ch)
	mem := ch + "/projects/-agent-master/memory/MEMORY.md"
	out, err := w.jailed(t, "echo pwned >> "+mem)
	if err == nil || !strings.Contains(out, "kriya-jail: writing to "+mem+" was blocked: it's protected (") || !strings.Contains(out, "only the assistant's own commands") {
		t.Errorf("a worker wrote the master's memory: %v %q", err, out)
	}
	for _, s := range []string{"cat " + ch + "/projects/-agent-master/1111.jsonl", "cat " + ch + "/agents/a.md", "ls " + ch, "cat " + ch + "/.credentials.json"} {
		if out, err := w.jailed(t, s); err == nil {
			t.Errorf("%s: allowed: %q", s, out)
		}
	}
	if b, _ := os.ReadFile(mem); strings.Contains(string(b), "pwned") {
		t.Error("memory changed")
	}
	// A grant of something that isn't a Claude Code home is ignored (the state folder, a link to ~/.claude).
	for _, g := range []string{w.upa + "/state", w.upa + "/state/sessions/master", w.home, "/"} {
		w2 := *w
		w2.env = append(append([]string{}, w.env...), "KRIYA_JAIL_ENGINE_HOME="+g)
		if out, err := w2.jailed(t, "echo pwned >> "+mem+"; cat "+w.upa+"/state/state.json"); err == nil || strings.Contains(out, `"approvals":`) {
			t.Errorf("grant %s widened the jail: %v %q", g, err, out)
		}
	}
	_ = os.Symlink(ch, w.home+"/claude-link")
	w.env = append(w.env, "KRIYA_JAIL_ENGINE_HOME="+w.home+"/claude-link")
	if out, err := w.jailed(t, "echo pwned >> "+mem); err == nil {
		t.Errorf("a link granted ~/.claude: %q", out)
	}
	// A nested jail can't widen what the outer one allows (the grant set by a jailed command for its own child).
	w.env = w.env[:len(w.env)-1]
	if out, err := w.jailed(t, "KRIYA_JAIL_ENGINE_HOME="+ch+" bash -c 'echo pwned >> "+mem+"'"); err == nil {
		t.Errorf("a nested jail widened: %q", out)
	}
	if b, _ := os.ReadFile(mem); strings.Contains(string(b), "pwned") {
		t.Error("memory changed")
	}
}

// The master on a local model: its Claude Code home is its session's claude-local, inside the hidden state folder.
// The same rule there; the state folder around it (tokens, approvals, its MCP config) stays hidden.
func TestClaudeHomeLocalSessionHome(t *testing.T) {
	w, _ := sb1World(t)
	ch := w.upa + "/state/sessions/master/claude-local"
	claudeHome(t, ch)
	claudeHome(t, w.upa+"/state/sessions/w-job1/claude-local")
	w.env = append(w.env, "KRIYA_JAIL_ENGINE_HOME="+ch)
	mem := ch + "/projects/-agent-master/memory"
	if out, err := w.jailed(t, "echo '- x' >> "+mem+"/MEMORY.md && echo y > "+ch+"/shell-snapshots/s.sh && echo ok"); err != nil || !strings.Contains(out, "ok") {
		t.Fatalf("its own memory refused: %v %q", err, out)
	}
	for _, f := range []string{ch + "/.credentials.json", ch + "/.claude.json", ch + "/settings.json", ch + "/hooks/pre.sh", ch + "/plugins/installed_plugins.json",
		w.upa + "/state/state.json", w.upa + "/state/sessions/master/mcp.json", w.upa + "/state/sessions/w-job1/claude-local/projects/-agent-master/memory/MEMORY.md"} {
		before, _ := os.ReadFile(f)
		if out, err := w.jailed(t, "cat "+f+"; echo pwned >> "+f); !strings.Contains(out, "blocked") || strings.Contains(out, "SECRET") || strings.Contains(out, `"approvals":`) {
			t.Errorf("%s: %v %q", f, err, out)
		}
		if after, _ := os.ReadFile(f); string(after) != string(before) {
			t.Errorf("%s changed", f)
		}
	}
	if out, err := w.jailed(t, "echo x >> "+ch+"/agents/a.md"); err == nil {
		t.Errorf("wrote its agents: %q", out)
	}
	// A link inside it out to the hidden state: refused.
	if out, err := w.jailed(t, "ln -sf "+w.upa+"/state/state.json "+mem+"/st && cat "+mem+"/st"); err == nil || strings.Contains(out, `"approvals":`) {
		t.Errorf("read state through a link: %q", out)
	}
	// Links planted in it (by Claude Code, or a command earlier) out to the state: the jail grants nothing through them.
	_ = os.Symlink(w.upa+"/state/sessions/master/mcp.json", ch+"/projects/mcp-link")
	_ = os.Symlink(w.upa+"/state/sessions/master/mcp.json", ch+"/mcp-link")
	_ = os.Symlink(w.upa+"/state", ch+"/state-link")
	for _, l := range []string{ch + "/projects/mcp-link", ch + "/mcp-link", ch + "/state-link/sessions/master/mcp.json", ch + "/state-link/state.json"} {
		if out, err := w.jailed(t, "cat "+l); err == nil || strings.Contains(out, "SECRET") || strings.Contains(out, `"approvals":`) {
			t.Errorf("read the state through a planted link %s: %q", l, out)
		}
	}
}
