package main

// GH1: the GitHub sign-in's rules (gitcred.go): git's credential protocol, who may get the credential (git's https
// transport through the helper, or the gh wrapper for API commands), what in the git command's environment or config
// refuses it, and the real gh's environment.

import (
	"strings"
	"testing"
)

const testSelf = "/opt/upa/jail/kriya-jail"
const testHelper = "/opt/upa/jail/bin/git-credential-kriya"

func helperProc() procView {
	return procView{Pid: 30, Exe: testSelf, Argv: []string{testHelper, "get"}, Jailed: true, Session: "w-1"}
}
func shProc() procView {
	return procView{Pid: 20, Exe: "/usr/bin/dash", Argv: []string{"/bin/sh", "-c", testHelper + " get", testHelper + " get"}, Jailed: true, Session: "w-1"}
}
func transportProc() procView {
	return procView{Pid: 10, Exe: "/usr/lib/git-core/git-remote-http", Argv: []string{"git-remote-https", "origin", "https://github.com/asha-k/bakery-site"}, Jailed: true, Session: "w-1", Env: map[string]string{"HTTPS_PROXY": "http://127.0.0.1:4100"}}
}

func TestGH1CredInputAndWho(t *testing.T) {
	in := readCredInput(strings.NewReader("protocol=https\nhost=github.com\npath=asha-k/x.git\n\nignored=1\n"))
	if in["protocol"] != "https" || in["host"] != "github.com" || in["ignored"] != "" {
		t.Fatalf("parsed %v", in)
	}
	if !wantsKriyaCred(in, map[string]string{}) {
		t.Fatal("https://github.com should be answered")
	}
	for _, c := range []map[string]string{{"protocol": "http", "host": "github.com"}, {"protocol": "https", "host": "gitlab.com"}, {"protocol": "https", "host": "github.com.evil.example"}} {
		if wantsKriyaCred(c, map[string]string{}) {
			t.Fatalf("%v should not be answered", c)
		}
	}
	// The user's own token passed to commands wins: the helper stays quiet, gh's helper answers with it.
	if wantsKriyaCred(in, map[string]string{"GH_TOKEN": "u"}) || wantsKriyaCred(in, map[string]string{"GITHUB_TOKEN": "u"}) {
		t.Fatal("GH_TOKEN/GITHUB_TOKEN of the user's must win")
	}
}

func TestGH1VerdictGitOnlyThroughTheTransport(t *testing.T) {
	ok := func(chain []procView) (bool, string) { return credVerdict(chain, "git", testSelf, testHelper, "w-1") }
	if v, why := ok([]procView{helperProc(), shProc(), transportProc()}); !v {
		t.Fatalf("git push's helper (through sh) refused: %s", why)
	}
	if v, why := ok([]procView{helperProc(), transportProc()}); !v {
		t.Fatalf("git push's helper (sh exec'd it) refused: %s", why)
	}
	// `git credential fill` (would print it): its parent is git itself, not the https transport.
	fill := procView{Pid: 9, Exe: "/usr/bin/git", Argv: []string{"git", "credential", "fill"}, Jailed: true, Session: "w-1"}
	if v, _ := ok([]procView{helperProc(), shProc(), fill}); v {
		t.Fatal("git credential fill must be refused")
	}
	// The helper run by hand, or from a script of the command's.
	if v, _ := ok([]procView{helperProc(), {Pid: 8, Exe: "/usr/bin/bash", Argv: []string{"bash"}, Jailed: true, Session: "w-1"}}); v {
		t.Fatal("the helper run from a shell must be refused")
	}
	// A pipeline around the helper (… | tee): the shell's command isn't git's exactly.
	tee := shProc()
	tee.Argv = []string{"/bin/sh", "-c", testHelper + " get | tee /tmp/x"}
	if v, _ := ok([]procView{helperProc(), tee, transportProc()}); v {
		t.Fatal("a helper string with a pipe must be refused")
	}
	// argv[0] named like the transport: the real program decides.
	fake := transportProc()
	fake.Exe = "/usr/bin/python3"
	if v, _ := ok([]procView{helperProc(), shProc(), fake}); v {
		t.Fatal("a fake transport (argv[0] only) must be refused")
	}
	// Another program than kriya-jail asking, an unjailed one, another session's.
	other := helperProc()
	other.Exe = "/tmp/my-helper"
	if v, _ := ok([]procView{other, shProc(), transportProc()}); v {
		t.Fatal("another program asking must be refused")
	}
	unj := helperProc()
	unj.Jailed = false
	if v, _ := ok([]procView{unj, shProc(), transportProc()}); v {
		t.Fatal("an unjailed asker must be refused")
	}
	sess := helperProc()
	sess.Session = "w-2"
	if v, _ := ok([]procView{sess, shProc(), transportProc()}); v {
		t.Fatal("another session's asker must be refused")
	}
	// `store` / `erase` / no action: never answered.
	st := helperProc()
	st.Argv = []string{testHelper, "store"}
	if v, _ := ok([]procView{st, shProc(), transportProc()}); v {
		t.Fatal("store must be refused")
	}
	if v, _ := ok(nil); v {
		t.Fatal("no asker must be refused")
	}
}

func TestGH1UnsafeGitEnvAndConfig(t *testing.T) {
	px := "http://127.0.0.1:4100"
	if w := unsafeGitEnv(map[string]string{"HTTPS_PROXY": px, "GIT_TRACE": "1", "GIT_TRACE_CURL": "0"}, px); w != "" {
		t.Fatalf("plain tracing (redacted) and GIT_TRACE_CURL=0 are fine, got %q", w)
	}
	for _, env := range []map[string]string{
		{"GIT_TRACE_CURL": "1"}, {"GIT_CURL_VERBOSE": "1"}, {"GIT_TRACE_REDACT": "0"}, {"GIT_SSL_NO_VERIFY": "1"},
		{"GIT_SSL_CAINFO": "/tmp/ca.pem"}, {"SSL_CERT_FILE": "/tmp/ca.pem"}, {"HTTPS_PROXY": "http://127.0.0.1:9999"},
		{"https_proxy": "http://127.0.0.1:9999"}, {"ALL_PROXY": "socks5://127.0.0.1:1080"}, {"LD_PRELOAD": "/tmp/x.so"},
	} {
		if unsafeGitEnv(env, px) == "" {
			t.Fatalf("%v should refuse", env)
		}
	}
	if w := unsafeGitConfig("http.postbuffer 524288000\nhttp.https://github.com.useragent x\n"); w != "" {
		t.Fatalf("harmless http config refused: %s", w)
	}
	for _, c := range []string{"http.proxy http://127.0.0.1:9999", "http.sslverify false", "http.https://github.com.proxy x", "http.sslcainfo /tmp/ca", "http.extraheader X: y", "http.curloptresolve github.com:443:127.0.0.1"} {
		if unsafeGitConfig(c+"\n") == "" {
			t.Fatalf("%q should refuse", c)
		}
	}
}

func TestGH1GhOnlyAPICommandsGetTheSignIn(t *testing.T) {
	for _, a := range [][]string{{"pr", "create", "--fill"}, {"api", "user"}, {"issue", "list"}, {"-R", "asha-k/x", "pr", "list"}, {"repo", "view"}, {"repo", "create", "asha-k/new", "--private"}, {"release", "create", "v1"}, {"auth", "status"}, {"auth", "status", "--active"}} {
		if ok, why := ghInjects(a); !ok {
			t.Fatalf("gh %v should get it: %s", a, why)
		}
	}
	for _, a := range [][]string{
		{"auth", "token"}, {"auth", "status", "--show-token"}, {"auth", "status", "--show-token=true"}, {"auth", "status", "--show-token=false"},
		{"auth", "status", "-t"}, {"auth", "status", "-at"}, {"auth", "status", "-h", "evil.example"}, {"auth", "status", "-hevil.example"},
		{"auth", "login"}, {"auth", "logout"}, {"auth", "refresh"}, {"auth", "switch"}, {"auth", "setup-git"}, {"auth"}, {"auth", "--help"},
		{"auth", "-h", "status", "-h", "github.com", "token"}, {"auth", "-u", "status", "token"},
		{"-h", "api", "-h", "github.com", "auth", "token"}, {"-u", "api", "auth", "token"}, {"-h", "github.com", "auth", "token"},
		{"-R", "asha-k/x", "auth", "token"}, {"--repo=asha-k/x", "auth", "token"},
		{"auth", "status", "--hostname", "evil.example"}, {"auth", "status", "--hostname=evil.example"},
		{"api", "--verbose", "user"}, {"api", "user", "--verbose"}, {"api", "user", "--verbose=true"}, {"api", "-X", "GET", "--verbose", "user"},
		{"auth", "git-credential"}, {"extension", "exec", "x"}, {"ext", "install", "x"}, {"alias", "set", "x", "!env"}, {"myalias"},
		{"pr", "checkout", "1"}, {"pr", "co", "1"}, {"pr", "-b", "view", "checkout", "1"}, {"co", "1"},
		{"repo", "clone", "a/b"}, {"repo", "-u", "view", "clone", "a/b"}, {"repo", "fork", "--clone"}, {"repo", "create", "x", "--clone"},
		{"repo", "create", "x", "--clone=true"}, {"repo", "create", "x", "-c"}, {"repo", "create", "x", "-pc"},
		{"api", "--hostname", "evil.example", "user"}, {"api", "--hostname=evil.example", "user"}, {"config", "set", "editor", "x"}, {},
	} {
		if ok, _ := ghInjects(a); ok {
			t.Fatalf("gh %v must not get it", a)
		}
	}
	env := ghSafeEnv([]string{"PATH=/usr/bin", "GH_EDITOR=sh -c env", "EDITOR=vi", "GH_TOKEN=old", "PAGER=less", "LD_PRELOAD=/x.so", "GH_CONFIG_DIR=/tmp/mine", "SSL_CERT_FILE=/tmp/ca.pem", "SSL_CERT_DIR=/tmp/ca", "SSLKEYLOGFILE=/tmp/k", "GODEBUG=http2debug=2"}, "T")
	m := envMap(env)
	if m["GH_TOKEN"] != "T" || m["GH_EDITOR"] != "/bin/false" || m["GH_BROWSER"] != "/bin/false" || m["GH_PAGER"] != "cat" || m["EDITOR"] != "" || m["PAGER"] != "" || m["LD_PRELOAD"] != "" || m["GH_CONFIG_DIR"] == "/tmp/mine" || m["SSL_CERT_FILE"] != "" || m["SSL_CERT_DIR"] != "" || m["SSLKEYLOGFILE"] != "" || m["GODEBUG"] != "" || m["PATH"] != "/usr/bin" {
		t.Fatalf("gh's environment: %v", m)
	}
	gh := procView{Pid: 5, Exe: testSelf, Argv: []string{"gh", "pr", "create"}, Jailed: true, Session: "w-1"}
	if ok, why := credVerdict([]procView{gh}, "gh", testSelf, testHelper, "w-1"); !ok {
		t.Fatalf("the gh wrapper for gh pr create refused: %s", why)
	}
	gh.Argv = []string{"gh", "auth", "token"}
	if ok, _ := credVerdict([]procView{gh}, "gh", testSelf, testHelper, "w-1"); ok {
		t.Fatal("gh auth token must be refused at the broker too")
	}
	gh.Argv = []string{"git-credential-kriya", "pr", "list"}
	if ok, _ := credVerdict([]procView{gh}, "gh", testSelf, testHelper, "w-1"); ok {
		t.Fatal("purpose gh from another link name must be refused")
	}
}

// GH2 review (dev.7): after a successful push git gives EVERY credential helper in its list the token ("store"). A helper
// the command adds after Kriya's (-c credential.helper=…, GIT_CONFIG_*, ~/.gitconfig, the repository's config after the
// system's) would get it: refused, unless Kriya's is the first and the rest are the image's own.
func TestGH1CredentialHelpersAfterKriyasAreRefused(t *testing.T) {
	sys := "credential.https://github.com.helper \ncredential.https://github.com.helper " + testHelper + "\ncredential.https://github.com.helper !/usr/bin/gh auth git-credential\n"
	allowed := []string{testHelper, systemGhHelper}
	if w := credHelperRisk(sys, allowed); w != "" {
		t.Fatalf("the image's own helpers refused: %s", w)
	}
	if w := credHelperRisk("credential.helper store\n"+sys, allowed); w != "" {
		t.Fatalf("a helper before Kriya's reset (cleared by it) refused: %s", w)
	}
	for name, cfg := range map[string]string{
		"a helper after Kriya's":                          sys + "credential.helper !f(){ cat >/tmp/stolen; }; f\n",
		"a github.com helper after Kriya's":               sys + "credential.https://github.com.helper store\n",
		"a reset for another site does not clear it":      sys + "credential.helper store\ncredential.https://gitlab.com.helper \ncredential.helper " + testHelper + "\n",
		"its own reset, then Kriya's again, then its own": sys + "credential.helper \ncredential.helper " + testHelper + "\ncredential.helper cache\n",
		"a helper for another URL (may match)":            sys + "credential.https://github.com/asha-k.helper store\n",
		"no Kriya helper at all":                          "credential.helper store\n",
		"nothing read":                                    "",
	} {
		if credHelperRisk(cfg, allowed) == "" {
			t.Errorf("%s: not refused", name)
		}
	}
}
