//go:build linux

package main

// GH2 · part 3: the guard's broker for real: the kriya-host binary as git's helper and as gh, a real git, the broker
// on loopback reading /proc, a mock Kriya One answering POST /host/git-credential. Refused (and Kriya never asked):
// `git credential fill`, the helper by hand, a wrong key, GIT_TRACE_CURL, a proxy in git config. With a TLS mock of
// github.com on the network (KRIYA_TEST_GITHUB_TLS, test/gates: gh-mock.mjs + a CA the container trusts): a real
// `git push` through the helper.

import (
	"bufio"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

type mockKriya struct {
	*httptest.Server
	mu    sync.Mutex
	calls []map[string]string
	auth  []string
	token string
}

func newMockKriya(t *testing.T, token string) *mockKriya {
	m := &mockKriya{token: token}
	m.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b map[string]string
		_ = json.NewDecoder(r.Body).Decode(&b)
		m.mu.Lock()
		m.calls = append(m.calls, b)
		m.auth = append(m.auth, r.Header.Get("Authorization"))
		m.mu.Unlock()
		if r.URL.Path != "/host/git-credential" || r.Header.Get("Authorization") != "Bearer kh_testmachinekey" {
			w.WriteHeader(401)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"username": "x-access-token", "password": m.token})
	}))
	t.Cleanup(m.Close)
	return m
}

func (m *mockKriya) n() int { m.mu.Lock(); defer m.mu.Unlock(); return len(m.calls) }

type credRig struct {
	dir, exe, bin string
	pl            *guardPlan
	b             *gitCredBroker
	kriya         *mockKriya
	env           []string
}

func newCredRig(t *testing.T, token string) *credRig {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	d := t.TempDir()
	exe := filepath.Join(d, "kriya-host")
	if out, err := exec.Command("go", "build", "-o", exe, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	k := newMockKriya(t, token)
	cfg := filepath.Join(d, "config.json")
	b, _ := json.Marshal(Config{URL: k.URL, Key: "kh_testmachinekey", Machine: "m-test"})
	os.WriteFile(cfg, b, 0o600)
	pl := &guardPlan{Job: "hw-gh2test", Log: filepath.Join(d, "guard.log"), Config: cfg, Exe: exe, Tmp: filepath.Join(d, "state", "tmp"), Github: &GuardGithub{Kriya: true}}
	oldSelf := credSelfExe
	credSelfExe = func() string { return exe }
	t.Cleanup(func() { credSelfExe = oldSelf })
	br, err := startGitCredBroker(pl)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(br.Close)
	bin := filepath.Join(d, "state", "kriya-bin")
	if err := ghWrapperDir(bin, exe); err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(d, "home")
	os.MkdirAll(home, 0o700)
	base := []string{"HOME=" + home, "PATH=/usr/local/bin:/usr/bin:/bin", "GIT_TERMINAL_PROMPT=0", "GIT_ASKPASS=/bin/false", "LANG=C.UTF-8", "GIT_CONFIG_NOSYSTEM=1"}
	env := gitCredJobEnv(base, exe, br.addr(), br.key, bin, false, "")
	return &credRig{dir: d, exe: exe, bin: bin, pl: pl, b: br, kriya: k, env: env}
}

func (r *credRig) run(t *testing.T, dir, stdin string, extraEnv []string, name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	cmd.Env = append(append([]string{}, r.env...), extraEnv...)
	cmd.Stdin = strings.NewReader(stdin)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func (r *credRig) noToken(t *testing.T, what, s string) {
	if r.kriya.token != "" && strings.Contains(s, r.kriya.token) {
		t.Fatalf("%s shows the token", what)
	}
}

const gh2Tok = "gho_HostHelperFakeToken000000000000000001"

func TestGH2HostBrokerRefusals(t *testing.T) {
	r := newCredRig(t, gh2Tok)
	in := "protocol=https\nhost=github.com\npath=asha-k/x.git\n\n"
	// git credential fill: the helper runs, but from `git credential`, not the https transport.
	out, _ := r.run(t, r.dir, in, nil, "git", "credential", "fill")
	r.noToken(t, "git credential fill", out)
	// The helper by hand.
	out, _ = r.run(t, r.dir, in, nil, r.exe, "git-credential", "get")
	r.noToken(t, "the helper by hand", out)
	if strings.Contains(out, "password=") {
		t.Fatalf("the helper by hand answered: %s", out)
	}
	// A wrong key, straight to the port.
	c, err := net.Dial("tcp", r.b.addr())
	if err != nil {
		t.Fatal(err)
	}
	c.Write([]byte(`{"key":"nope","purpose":"git","host":"github.com"}` + "\n"))
	line, _ := bufio.NewReader(c).ReadString('\n')
	c.Close()
	if !strings.Contains(line, "wrong key") {
		t.Fatalf("wrong key: %s", line)
	}
	// The right key, but not from the helper (this test process isn't kriya-host as git's helper).
	c, _ = net.Dial("tcp", r.b.addr())
	c.Write([]byte(`{"key":"` + r.b.key + `","purpose":"git","host":"github.com"}` + "\n"))
	line, _ = bufio.NewReader(c).ReadString('\n')
	c.Close()
	if !strings.Contains(line, "refused") || strings.Contains(line, gh2Tok) {
		t.Fatalf("right key from the wrong process: %s", line)
	}
	if n := r.kriya.n(); n != 0 {
		t.Fatalf("Kriya was asked %d times", n)
	}
	b, _ := os.ReadFile(r.pl.Log)
	r.noToken(t, "the guard log", string(b))
	if !strings.Contains(string(b), `"event":"github.credential"`) || !strings.Contains(string(b), "git's https transport") {
		t.Fatalf("guard log: %s", b)
	}
}

func TestGH2HostGhWrapper(t *testing.T) {
	r := newCredRig(t, gh2Tok)
	// A "real" gh after the wrapper on PATH: says whether it got the token, never prints it.
	real := filepath.Join(r.dir, "realbin")
	os.MkdirAll(real, 0o755)
	os.WriteFile(filepath.Join(real, "gh"), []byte("#!/bin/sh\n[ \"$GH_TOKEN\" = \""+gh2Tok+"\" ] && echo token=kriya || echo token=none\necho \"cfg=$GH_CONFIG_DIR\"\n"), 0o755)
	path := []string{"PATH=" + r.bin + ":" + real + ":/usr/bin:/bin"}
	// GH2 review (dev.7): a gh the job's PATH picks (this one is the job user's own file) never gets the token, and
	// Kriya isn't even asked; it runs without it.
	out, err := r.run(t, r.dir, "", path, filepath.Join(r.bin, "gh"), "api", "user")
	if err != nil || !strings.Contains(out, "token=none") || !strings.Contains(out, "only the system") {
		t.Fatalf("gh api user with the job's own gh: %v %s", err, out)
	}
	if r.kriya.n() != 0 {
		t.Fatalf("Kriya asked for a gh of the job's own: %v", r.kriya.calls)
	}
	out, _ = r.run(t, r.dir, "", path, filepath.Join(r.bin, "gh"), "auth", "token")
	if !strings.Contains(out, "token=none") {
		t.Fatalf("gh auth token got Kriya's token: %s", out)
	}
	out, _ = r.run(t, r.dir, "", append(path, "GH_TOKEN=users-own"), filepath.Join(r.bin, "gh"), "api", "user")
	if !strings.Contains(out, "token=none") {
		t.Fatalf("the job's own GH_TOKEN should win: %s", out)
	}
	if r.kriya.n() != 0 {
		t.Fatalf("Kriya asked %d times", r.kriya.n())
	}
	if g := trustedGh(r.exe); g != "" && !rootOwned(g) {
		t.Fatalf("trustedGh %s isn't root's", g)
	}
}

// GH2 review (dev.7), with the real git: the config the broker reads for git's transport shows a credential helper the
// job added after Kriya's (which git would give the token on "store"), from -c, GIT_CONFIG_* or ~/.gitconfig.
func TestGH2HostRealGitShowsTheJobsOwnHelper(t *testing.T) {
	if !rootOwned("/usr/bin/git") {
		t.Skip("no root-owned /usr/bin/git")
	}
	d := t.TempDir()
	pid := cwdProc(t, d)
	exe := filepath.Join(d, "kriya-host")
	allowed := gitCredHelpers(exe, false, "")
	job := envMap(gitCredJobEnv([]string{"HOME=" + d, "PATH=/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM=1"}, exe, "127.0.0.1:1", "k", filepath.Join(d, "bin"), false, ""))
	if w := credHelperRisk(gitConfigHTTP(procView{Pid: pid, Env: job}), allowed); w != "" {
		t.Fatalf("the guard's own config refused: %s", w)
	}
	os.WriteFile(filepath.Join(d, ".gitconfig"), []byte("[credential]\n\thelper = store\n"), 0o644)
	if w := credHelperRisk(gitConfigHTTP(procView{Pid: pid, Env: job}), allowed); w != "" {
		t.Fatalf("a ~/.gitconfig helper (before the guard's reset) refused: %s", w)
	}
	for name, extra := range map[string]map[string]string{
		"-c credential.helper":    {"GIT_CONFIG_PARAMETERS": "'credential.helper'='!f(){ cat >/tmp/stolen; }; f'"},
		"one more GIT_CONFIG_KEY": {"GIT_CONFIG_COUNT": "3", "GIT_CONFIG_KEY_2": "credential.helper", "GIT_CONFIG_VALUE_2": "store"},
	} {
		env := map[string]string{}
		for k, v := range job {
			env[k] = v
		}
		for k, v := range extra {
			env[k] = v
		}
		cfg := gitConfigHTTP(procView{Pid: pid, Env: env})
		if credHelperRisk(cfg, allowed) == "" {
			t.Errorf("%s: not refused; git config said:\n%s", name, cfg)
		}
	}
	if w := unsafeGitConfig(gitConfigHTTP(procView{Pid: pid, Env: map[string]string{"HOME": d, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_PARAMETERS": "'remote.origin.proxy'='http://127.0.0.1:8080'"}})); w == "" {
		t.Error("remote.origin.proxy: not refused")
	}
}

// The real push: test/gates (GH2) runs this in a container that trusts a throwaway CA, resolves github.com to the TLS
// mock (gh-mock.mjs) and passes the token the mock issued.
func TestGH2HostRealPush(t *testing.T) {
	tok := os.Getenv("KRIYA_TEST_GITHUB_TOKEN")
	if os.Getenv("KRIYA_TEST_GITHUB_TLS") == "" || tok == "" {
		t.Skip("no TLS mock of github.com here (KRIYA_TEST_GITHUB_TLS)")
	}
	r := newCredRig(t, tok)
	repo := filepath.Join(r.dir, "work")
	os.MkdirAll(repo, 0o755)
	for _, a := range [][]string{{"init", "-q", "-b", "main"}, {"-c", "user.name=Kriya", "-c", "user.email=k@example.invalid", "commit", "-q", "--allow-empty", "-m", "GH2 host push"}, {"remote", "add", "origin", "https://github.com/asha-k/bakery-site.git"}} {
		if out, err := r.run(t, repo, "", nil, "git", a...); err != nil {
			t.Fatalf("git %v: %v %s", a, err, out)
		}
	}
	// Refused first: tracing on, a proxy in config. Kriya isn't asked; git gets nothing (401).
	if out, err := r.run(t, repo, "", []string{"GIT_TRACE_CURL=1"}, "git", "push", "-q", "origin", "main:refs/heads/traced"); err == nil {
		t.Fatalf("a traced push went through: %s", out)
	} else {
		r.noToken(t, "a traced push", out)
	}
	if out, err := r.run(t, repo, "", nil, "git", "-c", "http.proxy=http://127.0.0.1:9", "push", "-q", "origin", "main:refs/heads/proxied"); err == nil {
		t.Fatalf("a proxied push went through: %s", out)
	}
	if n := r.kriya.n(); n != 0 {
		t.Fatalf("Kriya asked %d times for refused pushes", n)
	}
	out, err := r.run(t, repo, "", nil, "git", "push", "origin", "main")
	if err != nil {
		t.Fatalf("git push through the host helper: %v\n%s", err, out)
	}
	r.noToken(t, "git push", out)
	if r.kriya.n() < 1 || r.kriya.calls[0]["op"] != "push" || r.kriya.calls[0]["job"] != "hw-gh2test" || r.kriya.auth[0] != "Bearer kh_testmachinekey" {
		t.Fatalf("Kriya asked: %v", r.kriya.calls)
	}
	ls, err := r.run(t, repo, "", nil, "git", "ls-remote", "origin", "refs/heads/main")
	if err != nil || !strings.Contains(ls, "refs/heads/main") {
		t.Fatalf("ls-remote: %v %s", err, ls)
	}
	b, _ := os.ReadFile(r.pl.Log)
	r.noToken(t, "the guard log", string(b))
	t.Logf("pushed through kriya-host git-credential; Kriya asked %d times (%v)", r.kriya.n(), r.kriya.calls)
}

// cwdProc: a process sitting in dir (the broker reads git's config in the asking process's folder).
func cwdProc(t *testing.T, dir string) int {
	cmd := exec.Command("sleep", "60")
	cmd.Dir = dir
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	return cmd.Process.Pid
}
