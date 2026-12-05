package main

import (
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
	for _, rw := range pl.RW {
		if rw == "/home/agent/.npm-global" || within("/home/agent/.local/bin", rw) {
			t.Errorf("an engine binary folder is writable: %s", rw)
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
	p, err := startProxy(pl, nil)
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
