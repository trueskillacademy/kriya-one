package main

// The founder's host worker decisions (9 Dec 2026, "open by default, hide only real secrets"), unit tests on every OS:
//   - commands and the network are not limited: no network setting (an old server's "model" / "off" / hosts are
//     accepted and ignored), Docker always reachable (no approval);
//   - files: the job folder, the folders granted (by the brief or the machine's owner; the home folder "~" is a
//     simple grant: the home minus the key files), read-only system folders; "Allow everything" = all but key files;
//   - key files hidden everywhere, even inside a granted folder: SSH and GPG keys (and their agents), Claude Code's
//     sign-in, git's sign-ins, Kriya's own keys and tokens, browser profiles, cloud credentials, password stores;
//   - open (not key files): shell start files, npm/yarn tokens, other engines' sign-ins, ~/.docker.
// sandbox_open_linux_test.go runs the same under real Landlock.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// openFixture: the guard fixture with the key files and the open files the decisions name.
func openFixture(t *testing.T) *guardFixture {
	t.Helper()
	f := newGuardFixture(t)
	t.Setenv("KRIYA_HOST_CLAUDE_TOKEN_FILE", "")
	run := filepath.Join(filepath.Dir(f.home), "run")
	t.Setenv("XDG_RUNTIME_DIR", run)
	t.Setenv("SSH_AUTH_SOCK", filepath.Join(run, "ssh-agent.sock"))
	files := map[string]string{
		// Key files.
		".claude/.credentials.json":             `{"claudeAiOauth":{"accessToken":"AT-SECRET","refreshToken":"RT-SECRET"}}`,
		".git-credentials":                      "https://u:GIT-SECRET@example.com",
		".config/git/credentials":               "https://u:GIT-SECRET@example.com",
		".gnupg/private-keys-v1.d/k.key":        "GPG-SECRET",
		".mozilla/firefox/p/cookies.sqlite":     "COOKIE-SECRET",
		".config/google-chrome/Default/Cookies": "COOKIE-SECRET",
		".aws/credentials":                      "AWS-SECRET",
		".password-store/x.gpg":                 "PASS-SECRET",
		"Kriya/inst/kriya-one.env":              "KRIYA-SECRET",
		"Kriya/inst/data/state/sessions.json":   "KRIYA-SECRET",
		"Kriya/inst/data/.one/secrets.json":     "KRIYA-SECRET",
		".config/kriya-android-helper/token":    "KRIYA-SECRET",
		".config/kriya-release/cosign.key":      "KRIYA-SECRET",
		// Open: not key files.
		".bashrc":                          "# bashrc\n",
		".profile":                         "# profile\n",
		".npmrc":                           "//registry.npmjs.org/:_authToken=NPM-OPEN",
		".yarnrc.yml":                      "npmAuthToken: YARN-OPEN",
		".codex/auth.json":                 `{"OPENAI_API_KEY":"CODEX-OPEN"}`,
		".gemini/oauth_creds.json":         `{"t":"GEMINI-OPEN"}`,
		".claude/settings.json":            `{"OPEN":"CLAUDE-SETTINGS-OPEN"}`,
		".claude/projects/p.jsonl":         "{}\n",
		".docker/config.json":              `{"auths":{}}`,
		".config/gh/hosts.yml":             "oauth_token: GH-OPEN",
		"Kriya/inst/data/workspaces/w.txt": "WORKSPACE-OPEN",
		".local/bin/mytool":                "#!/bin/sh\necho MYTOOL-OPEN\n",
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
	_ = os.Chmod(filepath.Join(f.home, ".local/bin/mytool"), 0o700)
	for _, d := range []string{"gnupg", "keyring", "gcr", "systemd"} {
		if err := os.MkdirAll(filepath.Join(run, d), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for _, s := range []string{"bus", "ssh-agent.sock"} {
		if err := os.WriteFile(filepath.Join(run, s), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

// keyPaths: what must be blocked (relative to the home, or absolute).
func keyPaths(f *guardFixture) []string {
	run := filepath.Join(filepath.Dir(f.home), "run")
	h := func(p string) string { return filepath.Join(f.home, p) }
	return []string{
		h(".ssh"), h(".gnupg"), filepath.Join(run, "gnupg"), filepath.Join(run, "keyring"), filepath.Join(run, "gcr"), filepath.Join(run, "ssh-agent.sock"),
		h(".claude/.credentials.json"), h(".config/claude-token.env"),
		h(".git-credentials"), h(".config/git/credentials"), h(".cache/git/credential"),
		h(".kriya-host"), h("Kriya/inst/kriya-one.env"), h("Kriya/inst/data/state"), h("Kriya/inst/data/.one"), h(".config/kriya-android-helper"), h(".config/kriya-release"),
		h(".mozilla"), h(".config/google-chrome"),
		h(".aws"), h(".config/gcloud"), h(".password-store"), h(".local/share/keyrings"),
		// Doors out of the guard to the user's session (Secret Service, systemd --user): password stores / commands
		// run outside the guard.
		filepath.Join(run, "bus"), filepath.Join(run, "systemd"),
	}
}

func TestOpenKeyFilesBlocked(t *testing.T) {
	f := openFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard"}, f.job(), "landlock")
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range keyPaths(f) {
		if !contains(pl.Blocked, k) {
			t.Errorf("key file %s is not blocked", k)
		}
	}
	for _, open := range []string{".docker", ".config/gh", ".npmrc", ".yarnrc.yml", ".codex", ".gemini", ".bashrc", ".profile", ".claude", ".claude/settings.json", "Kriya/inst/data/workspaces", ".local/bin"} {
		if isBlocked(filepath.Join(f.home, open), pl.Blocked) {
			t.Errorf("%s is blocked: it is open by the founder's decision", open)
		}
	}
	if !contains(pl.RO, filepath.Join(f.home, ".config/gh")) {
		t.Errorf("~/.config/gh not readable by default: ro %v", pl.RO)
	}
	// Owner-blocked ~/.config/gh stays blocked and is not granted.
	plBlocked, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", Blocked: []string{"~/.config/gh"}}, f.job(), "landlock")
	if err != nil {
		t.Fatal(err)
	}
	if !isBlocked(filepath.Join(f.home, ".config/gh"), plBlocked.Blocked) || contains(plBlocked.RO, filepath.Join(f.home, ".config/gh")) {
		t.Errorf("owner-blocked ~/.config/gh was not kept hidden: ro %v", plBlocked.RO)
	}
	for _, s := range []string{"/var/run/docker.sock", "/run/docker.sock"} {
		if contains(pl.Blocked, s) {
			t.Errorf("the Docker socket %s is blocked: Docker is open", s)
		}
	}
	// The owner's own token file (item 82) wherever it is, also blocked.
	own := filepath.Join(f.home, "secrets", "my-claude.env")
	c := *f.c
	c.ClaudeTokenFile = own
	pl, _ = resolveGuard(&c, &GuardPolicy{Mode: "guard"}, f.job(), "landlock")
	if !contains(pl.Blocked, own) {
		t.Errorf("the owner's Claude token file %s is not blocked", own)
	}
}

func TestOpenNetworkIgnored(t *testing.T) {
	f := openFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	// An older server still sends network "model" / "off" and hosts: accepted, ignored.
	for _, old := range []map[string]any{{"mode": "guard", "network": "model", "hosts": []any{"a.example:443"}}, {"mode": "guard", "network": "off"}, {"mode": "guard", "network": "lan"}, {"mode": "guard", "hosts": []any{"evil.com"}}} {
		if _, err := policyArg(map[string]any{"guard": old}); err != nil {
			t.Errorf("%v refused: %v", old, err)
		}
	}
	if _, err := policyArg(map[string]any{"guard": map[string]any{"mode": "maybe"}}); err == nil {
		t.Error("a bad mode accepted")
	}
	for _, net := range []string{"model", "off", ""} {
		pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", Network: net, Hosts: []string{"a.example:443"}}, f.job(), "bwrap")
		if err != nil {
			t.Fatal(err)
		}
		if b, _ := json.Marshal(pl); strings.Contains(string(b), `"hosts"`) || strings.Contains(string(b), `"sock"`) || strings.Contains(string(b), `"network"`) {
			t.Errorf("network %q: an allow-list in the plan: %s", net, b)
		}
		a := strings.Join(bwrapArgs(pl, []string{"sh"}, 3), " ")
		if strings.Contains(a, "--unshare-net") || strings.Contains(a, "guard-bridge") {
			t.Errorf("network %q: bubblewrap limits the network:\n%s", net, a)
		}
		pl.Backend = "seatbelt"
		if p := seatbeltProfile(pl); !strings.Contains(p, "(allow network*)") {
			t.Errorf("network %q: Seatbelt limits the network:\n%s", net, p)
		}
	}
}

func TestOpenDockerAlways(t *testing.T) {
	f := openFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	sock := filepath.Join(f.home, "fake-docker.sock")
	if err := os.WriteFile(sock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DOCKER_HOST", "unix://"+sock)
	// No docker in the policy (no approval): Docker all the same.
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard"}, f.job(), "bwrap")
	if err != nil {
		t.Fatal(err)
	}
	if !pl.Docker || pl.DockerSock != sock {
		t.Fatalf("docker not open by default: %v %q", pl.Docker, pl.DockerSock)
	}
	if !contains(pl.RW, filepath.Join(f.home, ".docker")) {
		t.Errorf("~/.docker not read-write: rw %v ro %v", pl.RW, pl.RO)
	}
	if a := strings.Join(bwrapArgs(pl, []string{"sh"}, 3), " "); !strings.Contains(a, "--bind "+sock+" "+sock) {
		t.Errorf("bwrap: no docker socket:\n%s", a)
	}
}

func TestOpenHomeGrantBwrap(t *testing.T) {
	f := openFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	// "~" read-write (a brief's machine_folders, or the owner's list): the home minus the key files.
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", RW: []string{"~"}}, f.job(), "bwrap")
	if err != nil {
		t.Fatal(err)
	}
	a := strings.Join(bwrapArgs(pl, []string{"sh"}, 3), " ")
	if !strings.Contains(a, "--bind-try "+f.home+" "+f.home) {
		t.Errorf("home not bound read-write:\n%s", a)
	}
	if strings.Contains(a, "--remount-ro "+f.home) || strings.Contains(a, "--tmpfs "+f.home+" ") {
		t.Errorf("home granted read-write, still emptied or read-only:\n%s", a)
	}
	for _, k := range []string{".ssh", ".gnupg", ".kriya-host"} {
		if !strings.Contains(a, "--tmpfs "+filepath.Join(f.home, k)) {
			t.Errorf("%s not hidden in the granted home:\n%s", k, a)
		}
	}
	if !strings.Contains(a, "--ro-bind /dev/null "+filepath.Join(f.home, ".claude/.credentials.json")) {
		t.Errorf("Claude Code's credentials not hidden in the granted home:\n%s", a)
	}
}

// Claude Code's own harness: ~/.claude read-write (its sessions, settings), its credentials file never.
func TestOpenClaudeCredentialsHidden(t *testing.T) {
	f := openFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	j := f.job()
	j.Harness = "claude"
	j.RW = []string{filepath.Join(f.home, ".claude"), filepath.Join(f.home, ".claude.json")}
	creds := filepath.Join(f.home, ".claude/.credentials.json")
	for _, backend := range []string{"bwrap", "seatbelt"} {
		pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard"}, j, backend)
		if err != nil {
			t.Fatal(err)
		}
		switch backend {
		case "bwrap":
			if a := strings.Join(bwrapArgs(pl, []string{"claude"}, 3), " "); !strings.Contains(a, "--ro-bind /dev/null "+creds) {
				t.Errorf("bwrap: credentials not hidden:\n%s", a)
			}
		case "seatbelt":
			p := seatbeltProfile(pl)
			deny := `(deny file-read* file-write* (subpath "` + creds + `"))`
			allow := `(allow file-read* file-write* (subpath "` + filepath.Join(f.home, ".claude") + `"))`
			if !strings.Contains(p, deny) || strings.LastIndex(p, deny) < strings.LastIndex(p, allow) {
				t.Errorf("seatbelt: credentials not denied after ~/.claude is allowed:\n%s", p)
			}
		}
	}
}

// Claude Code's sign-in on Linux, guarded: Kriya Host reads ~/.claude/.credentials.json outside the guard and hands the
// job only its access token (as on a Mac from the Keychain); the file itself stays hidden.
func TestOpenClaudeLinuxToken(t *testing.T) {
	f := openFixture(t)
	exp := time.Now().Add(6 * time.Hour).UnixMilli()
	creds := filepath.Join(f.home, ".claude/.credentials.json")
	if err := os.WriteFile(creds, []byte(fmt.Sprintf(`{"claudeAiOauth":{"accessToken":"%s","refreshToken":"RT-SECRET","expiresAt":%d}}`, fakeTok, exp)), 0o600); err != nil {
		t.Fatal(err)
	}
	guarded := &GuardPolicy{Mode: "guard"}
	tf, err := claudeJobTokenFile(f.c, "hwg1", guarded, false, "linux")
	if err != nil || tf == "" {
		t.Fatalf("linux guarded: %q %v", tf, err)
	}
	if tok, err := readClaudeToken(tf); err != nil || tok != fakeTok {
		t.Fatalf("token %q %v", tok, err)
	}
	if b, _ := os.ReadFile(tf); strings.Contains(string(b), "RT-SECRET") {
		t.Error("the refresh token left the credentials file")
	}
	// Unguarded, or on an endpoint: nothing to do.
	for name, pol := range map[string]*GuardPolicy{"unguarded": {Mode: "unguarded"}, "none": nil} {
		if tf, err := claudeJobTokenFile(f.c, "hwg1", pol, false, "linux"); err != nil || tf != "" {
			t.Errorf("%s: %q %v", name, tf, err)
		}
	}
	if tf, err := claudeJobTokenFile(f.c, "hwg1", guarded, true, "linux"); err != nil || tf != "" {
		t.Errorf("endpoint: %q %v", tf, err)
	}
}

// Seatbelt: the key files' sockets (agents) and Kriya Host's own tmux server can't be connected to with the network
// open (a unix socket is a door out of the guard).
func TestOpenSeatbeltSockets(t *testing.T) {
	f := openFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", AllowAll: true}, f.job(), "seatbelt")
	if err != nil {
		t.Fatal(err)
	}
	p := seatbeltProfile(pl)
	sock := filepath.Join(filepath.Dir(f.home), "run", "ssh-agent.sock")
	deny := `(deny network-outbound (subpath "` + sock + `"))`
	if !strings.Contains(p, deny) || strings.LastIndex(p, deny) < strings.Index(p, "(allow network*)") {
		t.Errorf("ssh agent socket reachable:\n%s", p)
	}
	if !strings.Contains(p, `(deny network-outbound (subpath "`+filepath.Join(f.home, ".gnupg")+`"))`) {
		t.Errorf("gpg agent socket reachable:\n%s", p)
	}
}
