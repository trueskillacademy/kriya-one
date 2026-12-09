package main

// GH2 · part 3: the rules of Kriya's GitHub sign-in for host workers (gitcred.go): git's credential protocol, the
// job's git config through the environment, who may get the credential, what refuses it, the real gh's environment,
// and the machine's own gh login first (GH2b: no per-machine switch).

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const hSelf = "/home/u/.kriya-host/bin/kriya-host"

func hHelper() procView {
	return procView{Pid: 30, Exe: hSelf, Argv: []string{hSelf, "git-credential", "get"}}
}
func hShell() procView {
	h := helperValue(hSelf)
	return procView{Pid: 20, Exe: "/usr/bin/dash", Argv: []string{"/bin/sh", "-c", h + " get", h + " get"}}
}
func hTransport() procView {
	return procView{Pid: 10, Exe: "/usr/lib/git-core/git-remote-http", Argv: []string{"git-remote-https", "origin", "https://github.com/asha-k/x"}, Env: map[string]string{}}
}
func hGit(sub string) procView {
	return procView{Pid: 5, Exe: "/usr/bin/git", Argv: []string{"git", "-c", "a=b", sub, "origin", "main"}}
}

func TestGH2HostCredInput(t *testing.T) {
	in := readCredInput(strings.NewReader("protocol=https\nhost=github.com\npath=a/b.git\n\nignored=1\n"))
	if !wantsKriyaCred(in, map[string]string{}) || in["ignored"] != "" {
		t.Fatalf("parsed %v", in)
	}
	if wantsKriyaCred(in, map[string]string{"GH_TOKEN": "x"}) || wantsKriyaCred(in, map[string]string{"GITHUB_TOKEN": "x"}) {
		t.Fatal("the job's own token wins")
	}
	if wantsKriyaCred(map[string]string{"protocol": "http", "host": "github.com"}, nil) || wantsKriyaCred(map[string]string{"protocol": "https", "host": "gitlab.com"}, nil) {
		t.Fatal("https://github.com only")
	}
}

func TestGH2HostJobEnv(t *testing.T) {
	env := gitCredJobEnv([]string{"PATH=/usr/bin:/bin", "HOME=/h", "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=user.name", "GIT_CONFIG_VALUE_0=Asha"}, hSelf, "127.0.0.1:4000", "k3y", "/s/kriya-bin")
	m := envMap(env)
	want := map[string]string{
		"GIT_CONFIG_COUNT": "3", "GIT_CONFIG_KEY_0": "user.name", "GIT_CONFIG_VALUE_0": "Asha",
		"GIT_CONFIG_KEY_1": githubHelpK, "GIT_CONFIG_VALUE_1": "",
		"GIT_CONFIG_KEY_2": githubHelpK, "GIT_CONFIG_VALUE_2": hSelf + " git-credential",
		gitCredEnv: "127.0.0.1:4000/k3y", "PATH": "/s/kriya-bin:/usr/bin:/bin",
	}
	for k, v := range want {
		if m[k] != v {
			t.Errorf("%s = %q, want %q", k, m[k], v)
		}
	}
	if v := helperValue("/home/a b/kriya-host"); v != "'/home/a b/kriya-host' git-credential" {
		t.Fatalf("quoted helper %q", v)
	}
}

func TestGH2HostVerdict(t *testing.T) {
	git := []procView{hHelper(), hShell(), hTransport(), hGit("push")}
	if ok, why := credVerdict(git, "git", hSelf, helperValue(hSelf), 1); !ok {
		t.Fatalf("git push through the helper refused: %s", why)
	}
	if op := gitOp([]procView{hHelper(), hShell(), hTransport(), {Pid: 6, Exe: "/usr/bin/git", Argv: []string{"git", "remote-https", "origin", "https://github.com/a/b"}}, hGit("push")}); op != "push" {
		t.Fatalf("op through `git remote-https`: %q", op)
	}
	if op := gitOp(git); op != "push" {
		t.Fatalf("op %q", op)
	}
	cases := map[string][]procView{
		"`git credential fill` (no transport)": {hHelper(), hShell(), {Pid: 9, Exe: "/usr/bin/git", Argv: []string{"git", "credential", "fill"}}},
		"the helper run by hand":               {hHelper(), {Pid: 9, Exe: "/usr/bin/bash", Argv: []string{"bash"}}},
		"a fake transport (argv[0] only)":      {hHelper(), hShell(), {Pid: 10, Exe: "/tmp/x/git-remote-https", Argv: []string{"git-remote-https"}}},
		"not kriya-host asking":                {{Pid: 30, Exe: "/usr/bin/python3", Argv: []string{"python3", "git-credential", "get"}}, hShell(), hTransport()},
		"another op than get":                  {{Pid: 30, Exe: hSelf, Argv: []string{hSelf, "git-credential", "store"}}, hShell(), hTransport()},
	}
	for name, chain := range cases {
		if ok, _ := credVerdict(chain, "git", hSelf, helperValue(hSelf), 1); ok {
			t.Errorf("%s: given the credential", name)
		}
	}
	gh := func(a ...string) []procView {
		return []procView{{Pid: 3, Exe: hSelf, Argv: append([]string{"/s/kriya-bin/gh"}, a...)}}
	}
	if ok, _ := credVerdict(gh("pr", "create"), "gh", hSelf, "", 1); !ok {
		t.Fatal("gh pr create refused")
	}
	for _, a := range [][]string{
		{"auth", "token"}, {"-h", "api", "-h", "github.com", "auth", "token"}, {"api", "--verbose", "user"}, {"api", "user", "--verbose=true"},
		{"repo", "clone", "x"}, {"repo", "-u", "view", "clone", "x"}, {"repo", "create", "x", "-pc"}, {"repo", "create", "x", "--clone=true"},
		{"pr", "checkout", "1"}, {"pr", "co", "1"}, {"pr", "-b", "view", "checkout", "1"},
		{"extension", "exec", "x"}, {"api", "--hostname", "evil.example", "user"},
	} {
		if ok, _ := credVerdict(gh(a...), "gh", hSelf, "", 1); ok {
			t.Errorf("gh %v got the token", a)
		}
	}
}

func TestGH2HostUnsafe(t *testing.T) {
	for _, env := range []map[string]string{{"GIT_TRACE_CURL": "1"}, {"GIT_CURL_VERBOSE": "true"}, {"GIT_SSL_NO_VERIFY": "1"}, {"GIT_SSL_CAINFO": "/x"}, {"HTTPS_PROXY": "http://evil:1"}, {"https_proxy": "x"}, {"LD_PRELOAD": "/x.so"}, {"GIT_TRACE_REDACT": "0"}, {"GIT_TRACE_PACKET": "1"}} {
		if unsafeGitEnv(env) == "" {
			t.Errorf("%v passed", env)
		}
	}
	if w := unsafeGitEnv(map[string]string{"GIT_TRACE_CURL": "0", "HOME": "/h"}); w != "" {
		t.Errorf("harmless env refused: %s", w)
	}
	for _, l := range []string{"http.proxy http://evil:1", "http.https://github.com.sslverify false", "http.extraheader Authorization: x", "http.curloptresolve github.com:443:1.2.3.4", "http.sslcainfo /x"} {
		if unsafeGitConfig(l) == "" {
			t.Errorf("%q passed", l)
		}
	}
	if w := unsafeGitConfig("http.postbuffer 524288000\n"); w != "" {
		t.Errorf("harmless config refused: %s", w)
	}
}

func TestGH2HostGhEnvAndRealGh(t *testing.T) {
	env := ghSafeEnv([]string{"PATH=/usr/bin", "GH_TOKEN=mine", "GH_EDITOR=vim", "GH_DEBUG=api", "GH_CONFIG_DIR=/x", "HTTPS_PROXY=http://127.0.0.1:9", "SSL_CERT_FILE=/tmp/ca.pem", "SSLKEYLOGFILE=/tmp/k", gitCredEnv + "=a/b"}, "gho_T")
	m := envMap(env)
	if m["GH_TOKEN"] != "gho_T" || m["GH_EDITOR"] != "/bin/false" || m["GH_DEBUG"] != "" || m["GH_CONFIG_DIR"] != "/nonexistent-kriya-gh" || m["HTTPS_PROXY"] != "" || m["SSL_CERT_FILE"] != "" || m["SSLKEYLOGFILE"] != "" || m[gitCredEnv] != "" {
		t.Fatalf("gh env %v", m)
	}
	d := t.TempDir()
	self := filepath.Join(d, "kriya-host")
	os.WriteFile(self, []byte("#!/bin/sh\n"), 0o755)
	wrap := filepath.Join(d, "wrap")
	if err := ghWrapperDir(wrap, self); err != nil {
		t.Fatal(err)
	}
	if err := ghWrapperDir(wrap, self); err != nil {
		t.Fatal("again:", err)
	}
	real := filepath.Join(d, "real")
	os.MkdirAll(real, 0o755)
	os.WriteFile(filepath.Join(real, "gh"), []byte("#!/bin/sh\n"), 0o755)
	if got := realGhPath(wrap+":"+real, self); got != filepath.Join(real, "gh") {
		t.Fatalf("real gh %q", got)
	}
}

// GH2b: no setting; the machine's own gh login (~/.config/gh) is no longer hidden, every other key file still is.
func TestGH2bHostOwnGhLoginIsNotHiddenOthersAre(t *testing.T) {
	gh := expandAll([]string{"~/.config/gh"})[0]
	if isBlocked(gh, alwaysBlocked()) {
		t.Fatal("~/.config/gh must be visible to host jobs")
	}
	for _, k := range []string{"~/.git-credentials", "~/.config/git/credentials", "~/.cache/git/credential", "~/.git-credential-cache", "~/.gcm", "~/.netrc", "~/.ssh", "~/.gnupg", "~/.kriya-host", "~/.aws", "~/.config/gcloud", "~/.azure", "~/.kube", "~/.claude/.credentials.json", "~/.password-store", "~/.config/google-chrome"} {
		if !isBlocked(expandAll([]string{k})[0], alwaysBlocked()) {
			t.Errorf("%s is no longer hidden", k)
		}
	}
	// An old server's (or an old stored) "ownLogin" is ignored.
	p, err := policyArg(map[string]any{"guard": map[string]any{"mode": "guard", "github": map[string]any{"kriya": true, "ownLogin": true}}})
	if err != nil || p.Github == nil || !p.Github.Kriya {
		t.Fatalf("policy %+v %v", p, err)
	}
	if got := gitCredHelpers(hSelf); len(got) != 1 || got[0] != helperValue(hSelf) {
		t.Fatalf("helpers %v", got)
	}
}

// fakeGh: a gh that is logged in (has a token) or not.
func fakeGh(t *testing.T, loggedIn bool) string {
	f := filepath.Join(t.TempDir(), "gh")
	body := "#!/bin/sh\nif [ \"$1 $2\" = \"auth token\" ]; then [ \"" + map[bool]string{true: "1", false: "0"}[loggedIn] + "\" = 1 ] && echo gho_OWNTOKEN && exit 0; exit 1; fi\nif [ \"$2\" = git-credential ]; then [ \"" + map[bool]string{true: "1", false: "0"}[loggedIn] + "\" = 1 ] && printf 'protocol=https\\nhost=github.com\\nusername=me\\npassword=gho_OWNTOKEN\\n'; exit 0; fi\n"
	os.WriteFile(f, []byte(body), 0o755)
	return f
}

// Host with its own login: it is used; without one: the GH2 fallback (the helper asks Kriya).
func TestGH2bOwnLoginFirstThenKriya(t *testing.T) {
	own, none := fakeGh(t, true), fakeGh(t, false)
	if !hasOwnGhLogin(own) || hasOwnGhLogin(none) {
		t.Fatal("hasOwnGhLogin")
	}
	if out := ownGhCredential(own, nil); !strings.Contains(out, "password=gho_OWNTOKEN") {
		t.Fatalf("own credential %q", out)
	}
	if out := ownGhCredential(none, nil); out != "" {
		t.Fatalf("a machine without a login gave %q: Kriya's sign-in is the fallback", out)
	}
}

// GH2 review (dev.7): git gives every credential helper in its list the token after a push ("store"): only the guard's
// own helper may be there for github.com.
func TestGH2HostCredentialHelpersAfterKriyasAreRefused(t *testing.T) {
	exe := "/opt/kriya-host/kriya-host"
	allowed := gitCredHelpers(exe)
	guard := "credential.https://github.com.helper \ncredential.https://github.com.helper " + allowed[0] + "\n"
	if w := credHelperRisk(guard, allowed); w != "" {
		t.Fatalf("the guard's own list refused: %s", w)
	}
	if w := credHelperRisk("credential.helper osxkeychain\n"+guard, allowed); w != "" {
		t.Fatalf("a helper before the guard's reset refused: %s", w)
	}
	if w := credHelperRisk("credential.https://github.com.helper \ncredential.https://github.com.helper "+allowed[0]+"\n", allowed); w != "" {
		t.Fatalf("Kriya's alone refused: %s", w)
	}
	for name, cfg := range map[string]string{
		"a helper after Kriya's":                      guard + "credential.helper !f(){ cat >/tmp/stolen; }; f\n",
		"a reset for another site does not clear it":  guard + "credential.helper store\ncredential.https://gitlab.com.helper \ncredential.helper " + allowed[0] + "\n",
		"its own reset, Kriya's again, then its own":  guard + "credential.helper \ncredential.helper " + allowed[0] + "\ncredential.helper cache\n",
		"a helper for a longer github.com URL":        guard + "credential.https://github.com/asha-k.helper store\n",
		"a gh helper (not the guard's list any more)": "credential.https://github.com.helper \ncredential.https://github.com.helper " + allowed[0] + "\ncredential.helper !/tmp/gh auth git-credential\n",
		"nothing read": "",
	} {
		if credHelperRisk(cfg, allowed) == "" {
			t.Errorf("%s: not refused", name)
		}
	}
	if w := unsafeGitEnv(map[string]string{"SSLKEYLOGFILE": "/tmp/k"}); w == "" {
		t.Error("SSLKEYLOGFILE: not refused")
	}
}
