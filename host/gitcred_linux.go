//go:build linux

package main

// GH2 · part 3, the guard's side (gitcred.go has the rules): who is asking (the loopback peer's process and its
// parents, from /proc), the git transport's environment and config, then Kriya One over this machine's link.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type gitCredBroker struct {
	ln    net.Listener
	key   string
	pl    *guardPlan
	guard int
	mu    sync.Mutex
	// helpers: the credential helpers the guard gave the job for github.com, Kriya's first (gitCredHelpers).
	helpers []string
}

// setHelpers: what gitCredJobEnv put in the job's git config (sandbox.go), before the job starts.
func (b *gitCredBroker) setHelpers(h []string) {
	b.mu.Lock()
	b.helpers = append([]string(nil), h...)
	b.mu.Unlock()
}

func (b *gitCredBroker) allowedHelpers() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.helpers) == 0 {
		return []string{helperValue(credSelfExe())}
	}
	return append([]string(nil), b.helpers...)
}

func (b *gitCredBroker) addr() string { return b.ln.Addr().String() }
func (b *gitCredBroker) Close()       { _ = b.ln.Close() }

// startGitCredBroker: the guard's loopback port for the job's helper and gh wrapper.
func startGitCredBroker(pl *guardPlan) (*gitCredBroker, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	k := make([]byte, 24)
	if _, err := rand.Read(k); err != nil {
		ln.Close()
		return nil, err
	}
	b := &gitCredBroker{ln: ln, key: hex.EncodeToString(k), pl: pl, guard: os.Getpid()}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go b.serve(c)
		}
	}()
	return b, nil
}

func (b *gitCredBroker) serve(c net.Conn) {
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(45 * time.Second))
	line, err := bufio.NewReader(c).ReadBytes('\n')
	if err != nil && len(line) == 0 {
		return
	}
	out, _ := json.Marshal(b.answer(c, line))
	_, _ = c.Write(append(out, '\n'))
}

// answer: the credential, or why not. Every answer is in the job's guard log (never the token).
func (b *gitCredBroker) answer(c net.Conn, line []byte) credRes {
	var req credReq
	_ = json.Unmarshal(line, &req)
	purpose := req.Purpose
	op := ""
	refuse := func(why string) credRes {
		guardLog(b.pl.Log, map[string]any{"event": "github.credential", "purpose": purpose, "op": op, "ok": false, "why": why})
		return credRes{Error: "refused: " + why}
	}
	if subtle.ConstantTimeCompare([]byte(req.Key), []byte(b.key)) != 1 {
		return refuse("wrong key")
	}
	if !strings.EqualFold(req.Host, "github.com") {
		return refuse("github.com only")
	}
	if uid, ok := loopbackPeerUID(c); !ok || uid != os.Getuid() {
		return refuse("another user asking")
	}
	chain := credChainOf(c)
	if len(chain) == 0 || !descendsFrom(chain[0].Pid, b.guard) {
		return refuse("not a process of this job")
	}
	self := credSelfExe()
	if ok, why := credVerdict(chain, purpose, self, helperValue(self), b.guard); !ok {
		return refuse(why)
	}
	if purpose == "gh" {
		if w := unsafeGitEnv(chain[0].Env); w != "" {
			return refuse(w + " for this gh command")
		}
	}
	if purpose == "git" {
		op = gitOp(chain)
		var t procView
		for _, p := range chain[1:] {
			if isGitHTTPTransport(p) {
				t = p
				break
			}
		}
		if !credRootOwned(t.Exe) {
			return refuse("git's https transport isn't the system's own")
		}
		// That git runs with this job's helper settings (the job's own environment, not another job's).
		if subtle.ConstantTimeCompare([]byte(t.Env[gitCredEnv]), []byte(b.addr()+"/"+b.key)) != 1 {
			return refuse("not this job's git")
		}
		if w := unsafeGitEnv(t.Env); w != "" {
			return refuse(w + " for this git command")
		}
		cfg := credHTTPConfig(t)
		if w := unsafeGitConfig(cfg); w != "" {
			return refuse("git config " + w + " here")
		}
		if w := credHelperRisk(cfg, b.allowedHelpers()); w != "" {
			return refuse(w)
		}
	}
	r, status := askKriya(b.pl, purpose, op)
	ev := map[string]any{"event": "github.credential", "purpose": purpose, "op": op, "ok": status == 200, "status": status}
	if r.Error != "" {
		ev["why"] = r.Error
	}
	guardLog(b.pl.Log, ev)
	return r
}

// descendsFrom: pid is guard or one of its descendants (its parents, from /proc).
func descendsFrom(pid, guard int) bool {
	for i := 0; i < 64 && pid > 1; i++ {
		if pid == guard {
			return true
		}
		_, pp, ok := readProcView(pid)
		if !ok {
			return false
		}
		pid = pp
	}
	return pid == guard
}

// loopbackPeerPid: the process holding the other end of conn (a loopback TCP connection to the guard).
func loopbackPeerPid(conn net.Conn) int {
	ra, ok1 := conn.RemoteAddr().(*net.TCPAddr)
	la, ok2 := conn.LocalAddr().(*net.TCPAddr)
	if !ok1 || !ok2 {
		return 0
	}
	want, rem := fmt.Sprintf(":%04X", ra.Port), fmt.Sprintf(":%04X", la.Port)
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

// readProcView: one process (exe, argv, environment) and its parent's pid.
func readProcView(pid int) (procView, int, bool) {
	st, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return procView{}, 0, false
	}
	// pid (comm) state ppid …: comm may hold spaces and parentheses, so from the last ')'.
	s := string(st)
	i := strings.LastIndexByte(s, ')')
	if i < 0 {
		return procView{}, 0, false
	}
	f := strings.Fields(s[i+1:])
	if len(f) < 2 {
		return procView{}, 0, false
	}
	ppid, _ := strconv.Atoi(f[1])
	v := procView{Pid: pid, PPid: ppid, Env: map[string]string{}}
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
	return v, ppid, true
}

// procChain: the process and up to n of its parents.
func procChain(pid, n int) []procView {
	var out []procView
	for i := 0; i <= n && pid > 1; i++ {
		v, pp, ok := readProcView(pid)
		if !ok {
			break
		}
		out = append(out, v)
		pid = pp
	}
	return out
}

// rootOwned: a file root owns that no one else can change (git's transport: a job can't plant its own).
// trustedGh (GH2 review, dev.7): the system's own gh (a root-owned program, not writable by others, in root's
// folders), never one the job's PATH names: only it is given Kriya's token. "" when there is none.
func trustedGh(self string) string {
	for _, f := range []string{"/usr/bin/gh", "/usr/local/bin/gh", "/bin/gh"} {
		r, err := filepath.EvalSymlinks(f)
		if err != nil || r == self || !rootOwned(r) || !rootOwned(filepath.Dir(r)) {
			continue
		}
		return f
	}
	return ""
}

func rootOwned(p string) bool {
	var st syscall.Stat_t
	if p == "" || syscall.Stat(p, &st) != nil {
		return false
	}
	return st.Uid == 0 && st.Mode&0o022 == 0
}

// gitConfigHTTP: the http.* settings git would use in that process's folder, read by the system's git outside the
// sandbox with only the variables that pick config files (never the job's LD_*, PATH or anything that runs code).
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
	git := "/usr/bin/git"
	if !rootOwned(git) {
		return "http.unknown git isn't the system's"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// http.*, a remote's own proxy, and (GH2 review) the credential helpers: NUL-separated, so a value's newline
	// can't pass for another line (it is shown as \n).
	cmd := exec.CommandContext(ctx, git, "-c", "safe.directory=*", "config", "-z", "--get-regexp", `^(http\.|remote\..*\.proxy$|credential\..*helper$)`)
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

// askKriya: Kriya One, over this machine's link (its URL and key, from Kriya Host's own config, which the job can't
// read): POST /host/git-credential {job, host, purpose, op}.
var askKriya = func(pl *guardPlan, purpose, op string) (credRes, int) {
	b, err := os.ReadFile(pl.Config)
	if err != nil {
		return credRes{Error: "not signed in (this machine's Kriya link isn't readable)"}, 404
	}
	var c Config
	if json.Unmarshal(b, &c) != nil || c.URL == "" || c.Key == "" {
		return credRes{Error: "not signed in (this machine isn't joined)"}, 404
	}
	body, _ := json.Marshal(map[string]string{"job": pl.Job, "host": "github.com", "purpose": purpose, "op": op})
	req, _ := http.NewRequest("POST", strings.TrimRight(c.URL, "/")+"/host/git-credential", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+c.Key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "kriya-host/"+version)
	r, err := httpClient(30 * time.Second).Do(req)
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

// What the broker reads (tests replace them).
var (
	credSelfExe    = exePath
	credChainOf    = func(c net.Conn) []procView { return procChain(loopbackPeerPid(c), 6) }
	credHTTPConfig = gitConfigHTTP
	credRootOwned  = rootOwned
)
