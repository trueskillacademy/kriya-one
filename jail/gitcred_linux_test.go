//go:build linux

package main

// GH1: the broker's side over a real control port: the key, the verdict, the transport's environment and config,
// the server asked only when everything holds (and never told the token is refused silently); and peerPid finds the
// real process on the other end of the connection.

import (
	"bufio"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func askCtl(t *testing.T, c *ctlServer, req credReq) credRes {
	t.Helper()
	conn, err := net.Dial("tcp", c.ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	b, _ := json.Marshal(req)
	_, _ = conn.Write(append(b, '\n'))
	line, _ := bufio.NewReader(conn).ReadBytes('\n')
	var r credRes
	_ = json.Unmarshal(line, &r)
	return r
}

func TestGH1BrokerAsksTheServerOnlyForGitsTransport(t *testing.T) {
	var events []map[string]any
	c, err := startCtl("w-1", func(m map[string]any) { events = append(events, m) })
	if err != nil {
		t.Fatal(err)
	}
	defer c.ln.Close()
	c.proxyURL = "http://127.0.0.1:4100"
	chain := []procView{helperProc(), shProc(), transportProc()}
	sysHelpers := "credential.https://github.com.helper \ncredential.https://github.com.helper " + testHelper + "\ncredential.https://github.com.helper !/usr/bin/gh auth git-credential\n"
	config := sysHelpers
	asked := 0
	oldChain, oldSelf, oldServer, oldCfg, oldHelper := chainOf, selfExe, serverCredential, httpConfig, helperPath
	defer func() {
		chainOf, selfExe, serverCredential, httpConfig, helperPath = oldChain, oldSelf, oldServer, oldCfg, oldHelper
	}()
	chainOf = func(net.Conn) []procView { return chain }
	selfExe = func() string { return testSelf }
	helperPath = testHelper
	httpConfig = func(procView) string { return config }
	serverCredential = func(purpose string) (credRes, int) {
		asked++
		return credRes{Username: "x-access-token", Password: "ghu_TESTTOKEN"}, 200
	}

	if r := askCtl(t, c, credReq{Key: "wrong", Op: "credential", Purpose: "git", Host: "github.com"}); r.Password != "" || asked != 0 {
		t.Fatalf("a wrong key got %+v", r)
	}
	if r := askCtl(t, c, credReq{Key: c.key, Op: "credential", Purpose: "git", Host: "github.com"}); r.Password != "ghu_TESTTOKEN" || r.Username != "x-access-token" {
		t.Fatalf("git push's helper: %+v", r)
	}
	if r := askCtl(t, c, credReq{Key: c.key, Op: "credential", Purpose: "git", Host: "gitlab.com"}); r.Password != "" {
		t.Fatal("another host got it")
	}
	// git credential fill: refused, the server not asked.
	chain = []procView{helperProc(), shProc(), {Pid: 9, Exe: "/usr/bin/git", Argv: []string{"git", "credential", "fill"}, Jailed: true, Session: "w-1"}}
	before := asked
	if r := askCtl(t, c, credReq{Key: c.key, Op: "credential", Purpose: "git", Host: "github.com"}); r.Password != "" || !strings.Contains(r.Error, "https transport") || asked != before {
		t.Fatalf("git credential fill: %+v (asked %d)", r, asked-before)
	}
	// A trace that would print the Authorization header; a proxy of the command's own in git config.
	tr := transportProc()
	tr.Env["GIT_TRACE_CURL"] = "1"
	chain = []procView{helperProc(), shProc(), tr}
	if r := askCtl(t, c, credReq{Key: c.key, Op: "credential", Purpose: "git", Host: "github.com"}); r.Password != "" || !strings.Contains(r.Error, "GIT_TRACE_CURL") {
		t.Fatalf("GIT_TRACE_CURL: %+v", r)
	}
	chain = []procView{helperProc(), shProc(), transportProc()}
	config = sysHelpers + "http.proxy http://127.0.0.1:9999\n"
	if r := askCtl(t, c, credReq{Key: c.key, Op: "credential", Purpose: "git", Host: "github.com"}); r.Password != "" || !strings.Contains(r.Error, "http.proxy") {
		t.Fatalf("http.proxy: %+v", r)
	}
	// GH2 review: a credential helper of the command's own after Kriya's would be given the token on "store".
	config = sysHelpers + "credential.helper !f(){ cat >/tmp/stolen; }; f\n"
	if r := askCtl(t, c, credReq{Key: c.key, Op: "credential", Purpose: "git", Host: "github.com"}); r.Password != "" || !strings.Contains(r.Error, "credential helper") {
		t.Fatalf("an extra credential helper: %+v", r)
	}
	if asked != 1 {
		t.Fatalf("the server was asked %d times, want 1", asked)
	}
	// gh purpose: proxy / CA / keylog overrides in the gh wrapper's environment are refused too.
	for _, bad := range []map[string]string{
		{"HTTPS_PROXY": "http://127.0.0.1:9999"},
		{"SSL_CERT_FILE": "/tmp/evil-ca.pem"},
		{"SSLKEYLOGFILE": "/tmp/keys"},
	} {
		chain = []procView{{Pid: 31, Exe: testSelf, Argv: []string{"gh", "api", "user"}, Jailed: true, Session: "w-1", Env: bad}}
		if r := askCtl(t, c, credReq{Key: c.key, Op: "credential", Purpose: "gh", Host: "github.com"}); r.Password != "" || !strings.Contains(r.Error, "refused") {
			t.Fatalf("gh with %v: %+v", bad, r)
		}
	}
	if asked != 1 {
		t.Fatalf("unsafe gh env asked server (%d)", asked)
	}
	// The audit never carries the token.
	b, _ := json.Marshal(events)
	if strings.Contains(string(b), "ghu_TESTTOKEN") || len(events) < 5 {
		t.Fatalf("audit: %s", b)
	}
}

func TestGH1PeerPidIsTheProcessOnTheOtherEnd(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	cmd := exec.Command("bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/"+strconv.Itoa(port)+"; sleep 5")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	_ = ln.(*net.TCPListener).SetDeadline(time.Now().Add(5 * time.Second))
	conn, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if got := peerPid(conn); got != cmd.Process.Pid {
		t.Fatalf("peerPid = %d, want %d", got, cmd.Process.Pid)
	}
	// (bash execs its last command: the same process is sleep by now.) Its parent: this test.
	ch := procChainOf(cmd.Process.Pid, 1)
	if len(ch) != 2 || ch[0].Pid != cmd.Process.Pid || !strings.HasSuffix(ch[0].Exe, "/sleep") || ch[1].Exe != selfExe() {
		t.Fatalf("chain: %+v", ch)
	}
}

// The real binary under the real kernel: a jailed command that asks for the credential itself (the helper run by
// hand, `git credential fill`) gets nothing, and Kriya's server is never asked. The jail's parent has the session's
// token (UPA_TOKEN, from the engine's environment); the command doesn't.
func TestGH1JailedCommandCantFetchTheToken(t *testing.T) {
	w := newWorld(t, "allowlist")
	asked := 0
	srv := &http.Server{Handler: http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		asked++
		if r.Header.Get("authorization") != "Bearer SECRET-SESSION-TOKEN" {
			rw.WriteHeader(401)
			return
		}
		_, _ = rw.Write([]byte(`{"username":"x-access-token","password":"ghu_JAILTESTSECRET0000000000000000000"}`))
	})}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()
	helper := filepath.Join(filepath.Dir(jailBin), "bin", credHelperName)
	_ = os.Symlink(jailBin, helper)
	w.env = append(w.env, "UPA_SESSION=w-gh1", "UPA_API=http://"+ln.Addr().String(), "GIT_TERMINAL_PROMPT=0")
	for _, script := range []string{
		`printf 'protocol=https\nhost=github.com\n\n' | ` + helper + ` get`,
		`printf 'protocol=https\nhost=github.com\n\n' | git -c credential.helper= -c credential.helper=` + helper + ` credential fill`,
		`env | grep -i -e token || true`,
		// Kriya's server itself (UPA_API is no secret, but the jail lets no command reach the panel's port).
		`curl -sS -m 5 -X POST -H 'authorization: Bearer x' $UPA_API/api/jail/credential || true`,
	} {
		out, _ := w.jailed(t, script)
		t.Logf("%s\n→ %q", script, out)
		if strings.Contains(out, "JAILTESTSECRET") || strings.Contains(out, "SECRET-SESSION-TOKEN") {
			t.Fatalf("%s\n→ %q", script, out)
		}
	}
	if asked != 0 {
		t.Fatalf("Kriya's server was asked %d times", asked)
	}
}

// GH2 review (dev.7), with the real git: the config the broker reads for the transport has the credential helpers in
// git's order, from every place a command can add one (here -c, i.e. GIT_CONFIG_PARAMETERS, and GIT_CONFIG_COUNT).
func TestGH1RealGitShowsTheCommandsOwnHelper(t *testing.T) {
	if _, err := os.Stat("/usr/bin/git"); err != nil {
		t.Skip("no /usr/bin/git")
	}
	d := t.TempDir()
	pid := cwdProc(t, d)
	sys := filepath.Join(d, "gitconfig")
	os.WriteFile(sys, []byte("[credential \"https://github.com\"]\n\thelper =\n\thelper = "+testHelper+"\n\thelper = !/usr/bin/gh auth git-credential\n"), 0o644)
	base := map[string]string{"HOME": d, "GIT_CONFIG_SYSTEM": sys, "GIT_CONFIG_GLOBAL": "/dev/null"}
	allowed := []string{testHelper, systemGhHelper}
	p := procView{Pid: pid, Env: base}
	if w := credHelperRisk(gitConfigHTTP(p), allowed); w != "" {
		t.Fatalf("the image's own config refused: %s\n%s", w, gitConfigHTTP(p))
	}
	for name, extra := range map[string]map[string]string{
		"-c credential.helper": {"GIT_CONFIG_PARAMETERS": "'credential.helper'='!f(){ cat >/tmp/stolen; }; f'"},
		"GIT_CONFIG_COUNT":     {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "credential.https://github.com.helper", "GIT_CONFIG_VALUE_0": "store"},
		"a multi-line value":   {"GIT_CONFIG_PARAMETERS": "'credential.helper'='store\ncredential.helper " + testHelper + "'"},
	} {
		env := map[string]string{}
		for k, v := range base {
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
