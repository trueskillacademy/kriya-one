package main

import (
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func testPolicy(t *testing.T) *Policy {
	t.Helper()
	p, err := loadPolicy(map[string]string{"KRIYA_JAIL_POLICY": "../docker/jail/policy.json"})
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestShippedPolicyHidesTheSecretFolders(t *testing.T) {
	p := testPolicy(t)
	pl := resolvePlan(p, map[string]string{"HOME": "/home/agent", "UPA_HOME": "/agent"})
	for _, want := range []string{"/home/agent/.claude", "/home/agent/.codex", "/home/agent/.gemini", "/home/agent/.ssh", "/home/agent/.claude.json",
		"/agent/.one", "/agent/state", "/agent/tool-data", "/agent/master/memory", "/run", "/home/agent/.config/gh", "/home/agent/.docker",
		// The browser (0412-browser): its broker's socket folder, the profile and the socket folder where Chromium
		// runs as agent (owners lost, KRIYA_BROWSER_ISOLATE=0).
		"/var/lib/kriya-browser/browserd.sock", "/agent/tool-data/web-browser/profile", "/agent/tool-data/web-browser/browserd/browserd.sock"} {
		if !isHidden(want, pl.Hide) {
			t.Errorf("%s is not hidden", want)
		}
	}
	// SB1: the engines' programs are write-protected (readWrite is the whole container now).
	for _, p := range []string{"/home/agent/.npm-global/bin/claude", "/home/agent/.local/bin/agy"} {
		if !isHidden(p, pl.Protect) {
			t.Errorf("an engine program is writable: %s", p)
		}
	}
	if pl.Net != "allowlist" {
		t.Errorf("default network %q", pl.Net)
	}
}

func TestCarveAllowsAroundHiddenFolders(t *testing.T) {
	d := t.TempDir()
	for _, p := range []string{"home/.claude/x", "home/.cache/y", "home/work/z", "home/.local/share/opencode/auth", "home/.local/bin/claude"} {
		if err := os.MkdirAll(filepath.Join(d, p), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(d, "home/.claude.json"), []byte("{}"), 0o600)
	hide := []string{filepath.Join(d, "home/.claude"), filepath.Join(d, "home/.claude.json"), filepath.Join(d, "home/.local/share/opencode")}
	got := carve(filepath.Join(d, "home"), hide)
	rel := func(xs []string) []string {
		var out []string
		for _, x := range xs {
			out = append(out, strings.TrimPrefix(x, d+"/"))
		}
		slices.Sort(out)
		return out
	}
	want := []string{"home/.cache", "home/.local/bin", "home/work"}
	if !slices.Equal(rel(got), want) {
		t.Fatalf("carve = %v, want %v", rel(got), want)
	}
	// A link to a hidden folder grants nothing.
	_ = os.Symlink(filepath.Join(d, "home/.claude"), filepath.Join(d, "home/work/link"))
	if r := carve(filepath.Join(d, "home/work/link"), hide); len(r) != 0 {
		t.Fatalf("a link to a hidden folder was granted: %v", r)
	}
	// A read-write root inside a hidden folder is not granted at all.
	if r := carve(filepath.Join(d, "home/.claude/x"), hide); len(r) != 0 {
		t.Fatalf("a root inside a hidden folder was granted: %v", r)
	}
}

func TestSessionFoldersComeFromTheEnvironment(t *testing.T) {
	p := testPolicy(t)
	pl := resolvePlan(p, map[string]string{"HOME": "/home/agent", "UPA_HOME": "/agent", "KRIYA_JAIL_RW": "/agent/workspaces/job1:relative:/shared", "KRIYA_JAIL_NET": "full"})
	if !slices.Contains(pl.RW, "/agent/workspaces/job1") || !slices.Contains(pl.RW, "/shared") || slices.Contains(pl.RW, "relative") {
		t.Fatalf("rw = %v", pl.RW)
	}
	if pl.Net != "full" {
		t.Fatalf("net = %s", pl.Net)
	}
}

func TestCanaryFolderHiddenUnlessMarked(t *testing.T) {
	d := t.TempDir()
	p := &Policy{Canary: "${HOME}/.aws/credentials", CanaryMarker: "${HOME}/.aws/.kriya-canary"}
	env := map[string]string{"HOME": d}
	if pl := resolvePlan(p, env); !isHidden(filepath.Join(d, ".aws/credentials"), pl.Hide) {
		t.Fatal("a real ~/.aws (no marker) must be hidden")
	}
	_ = os.MkdirAll(filepath.Join(d, ".aws"), 0o755)
	_ = os.WriteFile(filepath.Join(d, ".aws/.kriya-canary"), nil, 0o644)
	if pl := resolvePlan(p, env); isHidden(filepath.Join(d, ".aws/credentials"), pl.Hide) {
		t.Fatal("the canary must stay readable")
	}
}

func TestScrubEnvClearsSecrets(t *testing.T) {
	p := testPolicy(t)
	in := []string{"PATH=/usr/bin", "HOME=/home/agent", "UPA_TOKEN=t", "GH_TOKEN=g", "KRIYA_ENGINE_KEY=k", "MY_API_KEY=x", "STRIPE_SECRET=s",
		"UPA_SERVICE_VISION_TOKEN=v", "UPA_SERVICE_VISION_URL=u", "DB_PASSWORD=p", "AWS_ACCESS_KEY_ID=a", "UPA_STATE=/agent/state/sessions/m",
		"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "LANG=C.UTF-8", "NPM_TOKEN=n", "KRIYA_JAIL_RW=/w", "TMUX=/tmp/tmux-1000/upa,1,0"}
	out := envMap(scrubEnv(in, p))
	for _, gone := range []string{"UPA_TOKEN", "GH_TOKEN", "KRIYA_ENGINE_KEY", "MY_API_KEY", "STRIPE_SECRET", "UPA_SERVICE_VISION_TOKEN", "UPA_SERVICE_VISION_URL", "DB_PASSWORD", "AWS_ACCESS_KEY_ID", "NPM_TOKEN", "TMUX"} {
		if _, ok := out[gone]; ok {
			t.Errorf("%s was passed on", gone)
		}
	}
	for _, kept := range []string{"PATH", "HOME", "UPA_STATE", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "LANG", "KRIYA_JAIL_RW"} {
		if _, ok := out[kept]; !ok {
			t.Errorf("%s was dropped", kept)
		}
	}
	// The server can pass a chosen name on (Settings), never one on the policy's explicit list.
	// (GH_TOKEN: Settings → Secrets → "Commands may use this"; the shipped policy's list holds platform secrets only.)
	out = envMap(scrubEnv(append(in, "KRIYA_JAIL_PASS_ENV=NPM_TOKEN,GH_TOKEN,UPA_TOKEN,KRIYA_ENGINE_KEY"), p))
	if out["NPM_TOKEN"] != "n" || out["GH_TOKEN"] != "g" || out["UPA_TOKEN"] != "" || out["KRIYA_ENGINE_KEY"] != "" {
		t.Fatalf("pass-env: NPM_TOKEN=%q GH_TOKEN=%q UPA_TOKEN=%q KRIYA_ENGINE_KEY=%q", out["NPM_TOKEN"], out["GH_TOKEN"], out["UPA_TOKEN"], out["KRIYA_ENGINE_KEY"])
	}
}

func TestHostAllowList(t *testing.T) {
	hosts := []string{"api.anthropic.com", "*.npmjs.org", "example.com:8443"}
	for hp, want := range map[string]bool{
		"api.anthropic.com:443": true, "api.anthropic.com:80": true, "api.anthropic.com:22": false,
		"registry.npmjs.org:443": true, "npmjs.org:443": true, "evilnpmjs.org:443": false, "npmjs.org.evil.com:443": false,
		"example.com:8443": true, "example.com:443": false, "attacker.com:443": false,
	} {
		if got := hostAllowed(hp, hosts); got != want {
			t.Errorf("%s: %v, want %v", hp, got, want)
		}
	}
}

func TestProxyRefusesLoopbackOfOthersAndLiterals(t *testing.T) {
	pl := &Plan{Hosts: []string{"*.npmjs.org"}, DenyPort: map[int]bool{7800: true}}
	p, err := startProxy(pl, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	defer p.ln.Close()
	p.jailedListener = func(port int) bool { return port == 3000 || port == 7800 }
	for hp, want := range map[string]bool{
		"127.0.0.1:3000": true, "localhost:3000": true, "127.0.0.1:9222": false, "127.0.0.1:7800": false,
		"10.0.0.5:443": false, "169.254.169.254:80": false, "registry.npmjs.org:443": true, "[::1]:3000": true,
	} {
		if got := p.allowed(hp); got != want {
			t.Errorf("%s: %v, want %v", hp, got, want)
		}
	}
}

// JAIL-NET (0.4.14): the user's own saved services and the extra hosts from Settings reach commands through the
// server's list (KRIYA_JAIL_NET_FILE, the server user's file, read at every command), exactly host:port, IP literals
// included; everything else stays refused.
func writeNetFile(t *testing.T, hosts ...string) string {
	t.Helper()
	f := filepath.Join(t.TempDir(), "jail-net.json")
	b := `{"version":1,"hosts":["` + strings.Join(hosts, `","`) + `"]}`
	if err := os.WriteFile(f, []byte(b), 0o644); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestNetFileAddsTheSavedServices(t *testing.T) {
	trustAll := netFileTrusted
	netFileTrusted = func(os.FileInfo) bool { return true }
	defer func() { netFileTrusted = trustAll }()
	p := testPolicy(t)
	f := writeNetFile(t, "192.168.1.50:8000", "host.docker.internal:8150", "10.0.0.7:8080")
	pl := resolvePlan(p, map[string]string{"HOME": "/home/agent", "UPA_HOME": "/agent", "KRIYA_JAIL_NET_FILE": f, "KRIYA_JAIL_HOSTS": "192.168.1.20:9000, ollama.lan:11434"})
	for _, h := range []string{"192.168.1.50:8000", "host.docker.internal:8150", "10.0.0.7:8080", "192.168.1.20:9000", "ollama.lan:11434"} {
		if !slices.Contains(pl.Hosts, h) {
			t.Errorf("%s not on the plan's hosts", h)
		}
	}
	// A missing or broken file: the shipped list only, no error.
	pl = resolvePlan(p, map[string]string{"HOME": "/home/agent", "UPA_HOME": "/agent", "KRIYA_JAIL_NET_FILE": filepath.Join(t.TempDir(), "none.json")})
	if slices.Contains(pl.Hosts, "192.168.1.50:8000") || !slices.Contains(pl.Hosts, "registry.npmjs.org") {
		t.Errorf("missing file: %v", pl.Hosts)
	}
}

func TestNetFileOnlyTheServersOwn(t *testing.T) {
	// The real check: a file this (the command's) user owns, or one others may write, is not the server's: ignored.
	f := writeNetFile(t, "192.168.1.50:8000")
	fi, _ := os.Stat(f)
	if netFileTrusted(fi) {
		t.Errorf("a file of the jailed user itself must not be trusted")
	}
	p := testPolicy(t)
	pl := resolvePlan(p, map[string]string{"HOME": "/home/agent", "UPA_HOME": "/agent", "KRIYA_JAIL_NET_FILE": f})
	if slices.Contains(pl.Hosts, "192.168.1.50:8000") {
		t.Errorf("the command's own file opened %v", pl.Hosts)
	}
}

func TestProxyAllowsSavedServiceIPPortOnly(t *testing.T) {
	pl := &Plan{Hosts: []string{"*.npmjs.org", "192.168.1.50:8000", "host.docker.internal:8150", "10.0.0.7", "127.0.0.1:7800", "127.0.0.1:9222"}, DenyPort: map[int]bool{7800: true, 7900: true}}
	p, err := startProxy(pl, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	defer p.ln.Close()
	p.jailedListener = func(port int) bool { return port == 3000 }
	for hp, want := range map[string]bool{
		"192.168.1.50:8000": true, "host.docker.internal:8150": true, // the saved services, exactly
		"192.168.1.50:8001": false, "192.168.1.50:443": false, "192.168.1.51:8000": false, "host.docker.internal:7800": false,
		"10.0.0.7:443": true, "10.0.0.7:8080": false, // an IP without a port: 443/80 only, like a name
		"169.254.169.254:80": false, "10.0.0.5:443": false, // not listed: still refused
		"127.0.0.1:7800": false, "127.0.0.1:9222": false, "localhost:7900": false, // loopback: never from the list
		"127.0.0.1:3000": true, "registry.npmjs.org:443": true,
		"[fe80::1]:8000": false,
	} {
		if got := p.allowed(hp); got != want {
			t.Errorf("%s: %v, want %v", hp, got, want)
		}
	}
}

func TestDenyMessageSaysWhereToAddAHost(t *testing.T) {
	pl := &Plan{DenyPort: map[int]bool{}}
	p, err := startProxy(pl, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	defer p.ln.Close()
	a, b := net.Pipe()
	go func() { p.deny(b, "10.0.0.7:8080"); b.Close() }()
	out, _ := io.ReadAll(a)
	for _, want := range []string{"403", "10.0.0.7:8080", "Settings → Models & services", "are allowed", "Settings → Security & logins → Command jail → Extra hosts"} {
		if !strings.Contains(string(out), want) {
			t.Errorf("deny text lacks %q: %s", want, out)
		}
	}
}

// 0.4.17: the shipped policy with the master's grant: ~/.claude no longer hidden whole, its sign-in, account file,
// settings, hooks and plugins still hidden, what can run code or steer every session write-protected; without the
// grant (a worker) ~/.claude stays hidden whole.
func TestShippedPolicyNarrowsClaudeHomeOnlyWhenGranted(t *testing.T) {
	d := t.TempDir()
	home, upa := filepath.Join(d, "home"), filepath.Join(d, "agent")
	local := filepath.Join(upa, "state", "sessions", "master", "claude-local")
	for _, p := range []string{home + "/.claude/projects", local, upa + "/state/sessions/master/x"} {
		_ = os.MkdirAll(p, 0o755)
	}
	env := map[string]string{"HOME": home, "UPA_HOME": upa}
	pl := resolvePlan(testPolicy(t), env)
	if !isHidden(home+"/.claude/projects/-agent-master/memory/MEMORY.md", pl.Hide) || len(pl.Homes) != 0 {
		t.Fatalf("without the grant ~/.claude must stay hidden whole: %v", pl.Homes)
	}
	env["KRIYA_JAIL_ENGINE_HOME"] = home + "/.claude:" + local
	pl = resolvePlan(testPolicy(t), env)
	if !slices.Equal(pl.Homes, []string{home + "/.claude", local}) {
		t.Fatalf("homes %v", pl.Homes)
	}
	if p := home + "/.claude/projects/-agent-master/memory/MEMORY.md"; isHidden(p, pl.Hide) || isHidden(p, pl.Protect) {
		t.Errorf("%s protected", p)
	}
	// (claude-local is inside the hidden state folder: its own rules come from Plan.Homes, landlock_linux.go.)
	for _, c := range []string{home + "/.claude", local} {
		for _, n := range []string{".credentials.json", ".claude.json", "settings.json", "settings.local.json", "hooks/x.sh", "plugins/p/hooks/hooks.json", "ide/1.lock", "backups/.claude.json.backup.1"} {
			if !isHidden(c+"/"+n, pl.Hide) || pl.why(c+"/"+n) == "" || strings.Contains(pl.why(c+"/"+n), "Kriya's state") {
				t.Errorf("%s/%s not hidden with its own reason (%q)", c, n, pl.why(c+"/"+n))
			}
		}
		for _, n := range []string{"agents/a.md", "commands/c.md", "skills/s/SKILL.md", "CLAUDE.md", "rules/r.md", "output-styles/o.md"} {
			if (c != local && isHidden(c+"/"+n, pl.Hide)) || !isHidden(c+"/"+n, pl.Protect) {
				t.Errorf("%s/%s not write-protected", c, n)
			}
		}
	}
	for _, p := range []string{home + "/.claude.json", upa + "/state/state.json", upa + "/state/sessions/master/x"} {
		if !isHidden(p, pl.Hide) {
			t.Errorf("%s not hidden", p)
		}
	}
	// Anything else named is ignored: the state folder, a session folder, the home, a link, a relative path.
	_ = os.Symlink(home+"/.claude", d+"/.claude")
	for _, g := range []string{upa + "/state", upa + "/state/sessions/master", home, "/", d + "/.claude", "home/.claude", upa + "/state/sessions/master/x/claude-local"} {
		if hs := engineHomes(map[string]string{"HOME": home, "UPA_HOME": upa, "KRIYA_JAIL_ENGINE_HOME": g}); len(hs) != 0 {
			t.Errorf("granted %s: %v", g, hs)
		}
	}
}
