//go:build linux

package main

// GH1: the GitHub sign-in's moving parts (gitcred.go has the rules): the helper and the gh wrapper inside a jailed
// command, and the broker's side in the jail's parent: who is asking (the TCP peer's process and its parents, from
// /proc), the git transport's environment and config, then Kriya's server.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type credReq struct {
	Key     string `json:"key"`
	Op      string `json:"op"`
	Purpose string `json:"purpose"`
	Host    string `json:"host"`
}

type credRes struct {
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	Error    string `json:"error,omitempty"`
}

// askBroker: the jail's parent, for the credential (inside the command).
func askBroker(purpose string) (credRes, error) {
	ctl := os.Getenv("KRIYA_JAIL_CTL")
	if ctl == "" {
		return credRes{}, fmt.Errorf("not in a session's command")
	}
	addr, key, _ := strings.Cut(ctl, "/")
	conn, err := net.DialTimeout("tcp", addr, 5*time.Second)
	if err != nil {
		return credRes{}, err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(40 * time.Second))
	b, _ := json.Marshal(credReq{Key: key, Op: "credential", Purpose: purpose, Host: "github.com"})
	if _, err := conn.Write(append(b, '\n')); err != nil {
		return credRes{}, err
	}
	line, _ := bufio.NewReader(conn).ReadBytes('\n')
	var out credRes
	if json.Unmarshal(line, &out) != nil {
		return credRes{}, fmt.Errorf("no answer from the jail's parent")
	}
	return out, nil
}

// cmdGitCredential: `git-credential-kriya get` (git's credential helper protocol). Says nothing when it has nothing:
// git then asks the next helper (gh auth git-credential, with the user's own GH_TOKEN if they passed one).
func cmdGitCredential(args []string) {
	if len(args) != 1 || args[0] != "get" {
		os.Exit(0) // store / erase: the server keeps the sign-in, nothing to do here
	}
	in := readCredInput(os.Stdin)
	if !wantsKriyaCred(in, envMap(os.Environ())) {
		os.Exit(0)
	}
	r, err := askBroker("git")
	if err != nil {
		os.Exit(0)
	}
	if r.Error != "" {
		if !strings.Contains(r.Error, "not signed in") {
			fmt.Fprintf(os.Stderr, "Kriya’s GitHub sign-in: %s\n", r.Error)
		}
		os.Exit(0)
	}
	fmt.Printf("username=%s\npassword=%s\n", r.Username, r.Password)
}

// cmdGhWrapper: /usr/local/bin/gh. Outside a session's command: the real gh, as it is. In one (GH2b): the commands
// that show or change gh's own credentials are refused with a line; a command that talks to GitHub gets the token
// from the jail's parent for that one child (never on disk, never printed); not signed in: one line, exit 1.
func cmdGhWrapper(args []string) {
	env := os.Environ()
	m := envMap(env)
	argv := append([]string{"gh"}, args...)
	if m["KRIYA_JAIL_CTL"] == "" {
		execOrFail(realGh, argv, env)
	}
	if why := ghBlocked(args); why != "" {
		fmt.Fprintln(os.Stderr, "gh: "+why)
		os.Exit(1)
	}
	if m["GH_TOKEN"] != "" || m["GITHUB_TOKEN"] != "" {
		execOrFail(realGh, argv, env) // the user's own token, passed to commands, wins
	}
	ok, _ := ghInjects(args)
	if !ok {
		execOrFail(realGh, argv, env)
	}
	r, err := askBroker("gh")
	if err != nil {
		fmt.Fprintln(os.Stderr, "gh: Kriya's GitHub sign-in isn't reachable from here")
		os.Exit(1)
	}
	if r.Error != "" || r.Password == "" {
		if r.Error == "" || strings.Contains(r.Error, "not signed in") {
			fmt.Fprintln(os.Stderr, "GitHub isn't signed in: Settings → Accounts → GitHub")
		} else {
			fmt.Fprintf(os.Stderr, "gh: Kriya’s GitHub sign-in: %s\n", r.Error)
		}
		os.Exit(1)
	}
	if p := ghParse(args); p.cmd == "auth" && p.sub == "status" {
		os.Exit(ghAuthStatus(argv, ghSafeEnv(env, r.Password), r.Password))
	}
	execOrFail(realGh, argv, ghSafeEnv(env, r.Password))
}

// ghAuthStatus: the real `gh auth status` with the token, its output kept free of the token (gh masks it; this makes
// sure), and a line saying where the sign-in comes from. Returns gh's exit code.
func ghAuthStatus(argv, env []string, token string) int {
	var stdout, stderr bytes.Buffer
	cmd := exec.Command(realGh, argv[1:]...)
	cmd.Args = argv
	cmd.Env = env
	cmd.Stdin = nil
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	scrub := func(b []byte) []byte { return bytes.ReplaceAll(b, []byte(token), []byte("***")) }
	os.Stdout.Write(scrub(stdout.Bytes()))
	os.Stderr.Write(scrub(stderr.Bytes()))
	if err == nil {
		fmt.Println("  - via Kriya: the sign-in from Settings → Accounts → GitHub; the assistant never sees the token")
		return 0
	}
	if ee, ok := err.(*exec.ExitError); ok {
		return ee.ExitCode()
	}
	fmt.Fprintf(os.Stderr, "gh: %v\n", err)
	return 127
}

// ---------------------------------------------------------------- the broker's side (the jail's parent)

// peerPid: the process holding the other end of conn (a loopback TCP connection to this broker).
func peerPid(conn net.Conn) int {
	ra, ok1 := conn.RemoteAddr().(*net.TCPAddr)
	la, ok2 := conn.LocalAddr().(*net.TCPAddr)
	if !ok1 || !ok2 {
		return 0
	}
	// /proc/net/tcp: the peer's socket has local = its port, remote = ours.
	want := fmt.Sprintf(":%04X", ra.Port)
	rem := fmt.Sprintf(":%04X", la.Port)
	inode := ""
	if b, err := os.ReadFile("/proc/net/tcp"); err == nil {
		for _, line := range strings.Split(string(b), "\n")[1:] {
			x := strings.Fields(line)
			if len(x) > 9 && strings.HasSuffix(x[1], want) && strings.HasSuffix(x[2], rem) && x[9] != "0" {
				inode = "socket:[" + x[9] + "]"
				break
			}
		}
	}
	if inode == "" {
		return 0
	}
	procs, _ := os.ReadDir("/proc")
	for _, d := range procs {
		pid, err := strconv.Atoi(d.Name())
		if err != nil || pid == os.Getpid() {
			continue
		}
		fds, err := os.ReadDir("/proc/" + d.Name() + "/fd")
		if err != nil {
			continue
		}
		for _, fd := range fds {
			if l, _ := os.Readlink("/proc/" + d.Name() + "/fd/" + fd.Name()); l == inode {
				return pid
			}
		}
	}
	return 0
}

func viewProc(pid int) (procView, int, bool) {
	p, ok := readProc(pid)
	if !ok {
		return procView{}, 0, false
	}
	v := procView{Pid: pid, Jailed: p.Jailed, Session: p.Session, Env: map[string]string{}}
	v.Exe, _ = os.Readlink(fmt.Sprintf("/proc/%d/exe", pid))
	if b, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid)); err == nil {
		v.Argv = strings.Split(strings.TrimSuffix(string(b), "\x00"), "\x00")
	}
	if b, err := os.ReadFile(fmt.Sprintf("/proc/%d/environ", pid)); err == nil {
		for _, kv := range strings.Split(string(b), "\x00") {
			if k, val, ok := strings.Cut(kv, "="); ok {
				v.Env[k] = val
			}
		}
	}
	return v, p.PPid, true
}

// procChainOf: the process and up to n of its parents.
func procChainOf(pid, n int) []procView {
	var out []procView
	for i := 0; i <= n && pid > 1; i++ {
		v, pp, ok := viewProc(pid)
		if !ok {
			break
		}
		out = append(out, v)
		pid = pp
	}
	return out
}

// gitConfigHTTP: the http.* settings git would use in that process's folder, read by a plain git outside the jail
// with only the variables that pick config files (never the command's LD_*, PATH or anything that runs code).
func gitConfigHTTP(p procView) string {
	cwd, err := os.Readlink(fmt.Sprintf("/proc/%d/cwd", p.Pid))
	if err != nil {
		return ""
	}
	env := []string{"PATH=/usr/bin:/bin"}
	for k, v := range p.Env {
		if k == "HOME" || k == "XDG_CONFIG_HOME" || k == "GIT_DIR" || k == "GIT_COMMON_DIR" || k == "GIT_WORK_TREE" || k == "GIT_CONFIG_GLOBAL" || k == "GIT_CONFIG_SYSTEM" || k == "GIT_CONFIG_NOSYSTEM" || k == "GIT_CONFIG_PARAMETERS" || k == "GIT_CONFIG_COUNT" || strings.HasPrefix(k, "GIT_CONFIG_KEY_") || strings.HasPrefix(k, "GIT_CONFIG_VALUE_") {
			env = append(env, k+"="+v)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// http.*, a remote's own proxy, and (GH2 review) the credential helpers: NUL-separated, so a value's newline
	// can't pass for another line (it is shown as \n).
	cmd := exec.CommandContext(ctx, "/usr/bin/git", "-c", "safe.directory=*", "config", "-z", "--get-regexp", `^(http\.|remote\..*\.proxy$|credential\..*helper$)`)
	cmd.Dir = cwd
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	out, _ := cmd.Output()
	return configLines(out)
}

// configLines: `git config -z` records (key, newline, value, NUL) as "key value" lines, a value's newlines as \n.
func configLines(z []byte) string {
	var b strings.Builder
	for _, rec := range strings.Split(string(z), "\x00") {
		if rec == "" {
			continue
		}
		k, v, _ := strings.Cut(rec, "\n")
		b.WriteString(k + " " + strings.ReplaceAll(v, "\n", `\n`) + "\n")
	}
	return b.String()
}

// serverCredential: Kriya's server, with the session's token (this process's own environment: the engine's).
var serverCredential = func(purpose string) (credRes, int) {
	api, tok := os.Getenv("UPA_API"), os.Getenv("UPA_TOKEN")
	if api == "" || tok == "" {
		return credRes{Error: "not signed in (no Kriya session here)"}, 404
	}
	body, _ := json.Marshal(map[string]string{"host": "github.com", "purpose": purpose})
	req, _ := http.NewRequest("POST", strings.TrimRight(api, "/")+"/api/jail/credential", bytes.NewReader(body))
	req.Header.Set("authorization", "Bearer "+tok)
	req.Header.Set("content-type", "application/json")
	r, err := (&http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{Proxy: nil}}).Do(req)
	if err != nil {
		return credRes{Error: "Kriya isn't reachable"}, 502
	}
	defer r.Body.Close()
	var out struct {
		Username, Password, Error string
	}
	_ = json.NewDecoder(r.Body).Decode(&out)
	if r.StatusCode != 200 {
		return credRes{Error: out.Error}, r.StatusCode
	}
	return credRes{Username: out.Username, Password: out.Password}, 200
}

// selfExe and helperPath: kriya-jail's own program, and the helper as git config names it (tests replace them).
var (
	selfExe = func() string {
		s, _ := os.Executable()
		if r, err := filepath.EvalSymlinks(s); err == nil {
			return r
		}
		return s
	}
	helperPath = "/opt/upa/jail/bin/" + credHelperName
	chainOf    = func(conn net.Conn) []procView { return procChainOf(peerPid(conn), 4) }
	httpConfig = gitConfigHTTP
)

// credential: the broker's answer to op "credential".
func (c *ctlServer) credential(conn net.Conn, line []byte) credRes {
	var req credReq
	_ = json.Unmarshal(line, &req)
	purpose := req.Purpose
	refuse := func(why string) credRes {
		if c.audit != nil {
			c.audit(map[string]any{"event": "credential", "session": c.session, "purpose": purpose, "ok": false, "why": why})
		}
		return credRes{Error: "refused: " + why}
	}
	if !strings.EqualFold(req.Host, "github.com") {
		return refuse("github.com only")
	}
	chain := chainOf(conn)
	ok, why := credVerdict(chain, purpose, selfExe(), helperPath, c.session)
	if !ok {
		return refuse(why)
	}
	if purpose == "gh" {
		if w := unsafeGitEnv(chain[0].Env, c.proxyURL); w != "" {
			return refuse(w + " for this gh command")
		}
	}
	if purpose == "git" {
		var transport procView
		for _, p := range chain[1:] {
			if isGitHTTPTransport(p) {
				transport = p
				break
			}
		}
		if w := unsafeGitEnv(transport.Env, c.proxyURL); w != "" {
			return refuse(w + " for this git command")
		}
		cfg := httpConfig(transport)
		if w := unsafeGitConfig(cfg); w != "" {
			return refuse("git config " + w + " here")
		}
		if w := credHelperRisk(cfg, []string{helperPath, systemGhHelper}); w != "" {
			return refuse(w)
		}
	}
	r, status := serverCredential(purpose)
	if c.audit != nil {
		c.audit(map[string]any{"event": "credential", "session": c.session, "purpose": purpose, "ok": status == 200, "status": status})
	}
	return r
}
