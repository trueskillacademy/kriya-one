package main

// GH2 · part 3: Kriya's GitHub sign-in (Settings → Accounts → GitHub, server/githubaccount.ts) for a host worker's git
// and gh, without the token ever being written on this machine, in the job's environment or in a file it can read.
//
//	git    the guard (`kriya-host guard`, outside the sandbox, the job's parent) gives the job git config through the
//	       environment (GIT_CONFIG_COUNT/KEY/VALUE): for https://github.com the helper list is reset, then
//	       `kriya-host git-credential`. Run by git's https transport inside the job, the helper asks the guard (a
//	       loopback port and a key, KRIYA_HOST_GITCRED); the guard checks WHO is asking (gitcred_linux.go: /proc, which
//	       the job can't fake: kriya-host's own program as `git-credential get`, started by git's helper shell from
//	       git's real https transport, a process of this job), that this git has no tracing, TLS or proxy overrides,
//	       and only then asks Kriya One (POST /host/git-credential, with this machine's key, which the job never has:
//	       ~/.kriya-host is a key file). Kriya checks it again (github.com only, a running host worker of this machine,
//	       not untrusted) and audits it. The answer goes to that one git process on a pipe.
//	gh     a `gh` link to kriya-host first on the job's PATH: for a gh command that talks to GitHub's API (not auth,
//	       extensions, aliases, or commands that run git with a repository's hooks) it gets the token the same way and
//	       runs the real gh with GH_TOKEN, its editor, browser and pager pinned to harmless programs.
//
// GH2b: no setting. The machine's own GitHub login (gh's hosts.yml, which the guard no longer hides; the other key
// files stay hidden) is used as it is when there is one: the helper hands git what `gh auth git-credential` gives, and
// the gh wrapper runs the real gh untouched. Only a machine without one falls back to Kriya's sign-in.
//
// Precedence: a GH_TOKEN / GITHUB_TOKEN in the job's environment wins (the helper and the wrapper say nothing); then
// the machine's own gh login; then Kriya's sign-in.
//
// This file: the plain rules and the client side (tested anywhere, gitcred_test.go). The guard's side: gitcred_linux.go.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	gitCredEnv  = "KRIYA_HOST_GITCRED"
	gitCredCmd  = "git-credential"
	ghWrapName  = "gh"
	githubHelpK = "credential.https://github.com.helper"
)

// GuardGithub: the "github" part of the guard policy (the server sends it with each start; an older server doesn't).
type GuardGithub struct {
	// Kriya's sign-in for git and gh (the helper and the wrapper). (An old server's "ownLogin" is ignored: GH2b.)
	Kriya bool `json:"kriya,omitempty"`
}

// readCredInput: git's credential protocol, key=value lines until a blank line or EOF.
func readCredInput(r io.Reader) map[string]string {
	out := map[string]string{}
	sc := bufio.NewScanner(io.LimitReader(r, 64*1024))
	for sc.Scan() {
		l := sc.Text()
		if l == "" {
			break
		}
		if k, v, ok := strings.Cut(l, "="); ok {
			out[k] = v
		}
	}
	return out
}

// wantsKriyaCred: https to github.com, and no token of the job's own (that one wins).
func wantsKriyaCred(in map[string]string, env map[string]string) bool {
	if env["GH_TOKEN"] != "" || env["GITHUB_TOKEN"] != "" {
		return false
	}
	return in["protocol"] == "https" && strings.EqualFold(in["host"], "github.com")
}

// helperValue: the helper as git config names it (git runs it as `sh -c "<value> get"`).
func helperValue(exe string) string {
	if strings.ContainsAny(exe, " \t\n'\"\\$`;&|<>()*?[]#~") {
		return "'" + strings.ReplaceAll(exe, "'", `'\''`) + "' " + gitCredCmd
	}
	return exe + " " + gitCredCmd
}

// gitCredHelpers: the credential helpers for https://github.com the guard gives a job: Kriya Host's own, which answers
// with the machine's own gh login when there is one and with Kriya's sign-in when not. The broker refuses a git whose
// list has any other (credHelperRisk).
func gitCredHelpers(exe string) []string {
	return []string{helperValue(exe)}
}

// gitCredJobEnv: what the guard adds to the job's environment: the broker's address and key, git config (appended
// after any the environment already has), the gh wrapper's folder first on PATH.
func gitCredJobEnv(env []string, exe, addr, key, binDir string) []string {
	m := envMap(env)
	n, _ := strconv.Atoi(m["GIT_CONFIG_COUNT"])
	if n < 0 || n > 1000 {
		n = 0
	}
	vals := append([]string{""}, gitCredHelpers(exe)...)
	out := withoutEnv(withoutEnv(withoutEnv(env, gitCredEnv), "GIT_CONFIG_COUNT"), "PATH")
	for i, v := range vals {
		out = append(out, fmt.Sprintf("GIT_CONFIG_KEY_%d=%s", n+i, githubHelpK), fmt.Sprintf("GIT_CONFIG_VALUE_%d=%s", n+i, v))
	}
	path := m["PATH"]
	if path == "" {
		path = "/usr/local/bin:/usr/bin:/bin"
	}
	out = append(out, "GIT_CONFIG_COUNT="+strconv.Itoa(n+len(vals)), "PATH="+binDir+string(os.PathListSeparator)+path)
	if addr != "" {
		out = append(out, gitCredEnv+"="+addr+"/"+key)
	}
	return out
}

// procView: what the guard reads about one process in the asking chain (from /proc: the kernel's word).
type procView struct {
	Pid  int
	PPid int
	Exe  string // /proc/PID/exe, resolved
	Argv []string
	Env  map[string]string
}

// unsafeGitEnv: settings in the git transport's environment that would show the token (traces) or send it elsewhere
// than github.com (TLS checks off, another CA, a proxy, a preloaded library).
func unsafeGitEnv(env map[string]string) string {
	for _, k := range []string{"GIT_TRACE_CURL", "GIT_CURL_VERBOSE", "GIT_SSL_NO_VERIFY", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH", "GIT_SSL_CERT", "GIT_SSL_KEY", "GIT_PROXY_SSL_CAINFO", "GIT_PROXY_SSL_CERT", "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE", "GIT_SSL_VERSION", "GIT_SSL_CIPHER_LIST", "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "GIT_TRACE_PACKET", "SSLKEYLOGFILE", "GODEBUG"} {
		if v, ok := env[k]; ok && v != "" && !((k == "GIT_TRACE_CURL" || k == "GIT_CURL_VERBOSE" || k == "GIT_TRACE_PACKET") && falsy(v)) {
			return k + " is set"
		}
	}
	if v, ok := env["GIT_TRACE_REDACT"]; ok && falsy(v) {
		return "GIT_TRACE_REDACT is off"
	}
	for _, k := range []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"} {
		if env[k] != "" {
			return k + " is set"
		}
	}
	return ""
}

func falsy(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "", "0", "false", "no", "off":
		return true
	}
	return false
}

// credHelperRisk (GH2 review, dev.7): after a successful push git gives EVERY credential helper in its list for the
// URL the token ("store"), so one the command added after Kriya's (-c credential.helper=…, GIT_CONFIG_*, ~/.gitconfig
// or the repository's config after the system's) would get it. `lines`: `git config --get-regexp` lines (key value)
// in git's order. The list is what follows the last reset that surely applies to https://github.com (credential.helper
// or credential.https://github.com.helper set to ""); a helper for any other URL counts too (it may match). Kriya's
// own (allowed[0]) must be first, the others among allowed[1:].
func credHelperRisk(lines string, allowed []string) string {
	var list []string
	for _, l := range strings.Split(lines, "\n") {
		k, v, _ := strings.Cut(strings.TrimRight(l, "\r"), " ")
		kl := strings.ToLower(k)
		if !strings.HasPrefix(kl, "credential.") || !strings.HasSuffix(kl, ".helper") {
			continue
		}
		if v == "" {
			if kl == "credential.helper" || kl == "credential.https://github.com.helper" {
				list = list[:0]
			}
			continue
		}
		list = append(list, v)
	}
	if len(allowed) == 0 || len(list) == 0 || list[0] != allowed[0] {
		return "Kriya's credential helper isn't git's first for github.com"
	}
	for _, h := range list[1:] {
		ok := false
		for _, a := range allowed[1:] {
			ok = ok || h == a
		}
		if !ok {
			if len(h) > 60 {
				h = h[:60] + "…"
			}
			return "a credential helper of the command's own (" + h + ") would be given the token"
		}
	}
	return ""
}

// unsafeGitConfig: `git config --get-regexp ^http\.` lines that would send the token elsewhere or show it.
func unsafeGitConfig(lines string) string {
	for _, l := range strings.Split(lines, "\n") {
		k, _, _ := strings.Cut(strings.TrimSpace(l), " ")
		k = strings.ToLower(k)
		if k == "" {
			continue
		}
		switch k[strings.LastIndexByte(k, '.')+1:] {
		case "proxy", "sslverify", "sslcainfo", "sslcapath", "sslcert", "sslkey", "sslbackend", "curloptresolve", "pinnedpubkey", "proxysslcainfo", "proxysslcert", "proxysslkey", "sslcertpasswordprotected", "proxyauthmethod", "emptyauth", "extraheader", "sslversion", "sslcipherlist":
			return k + " is set"
		}
	}
	return ""
}

// gitCoreDirs: where a system's git keeps its https transport (root's folders only: gitcred_linux.go checks owners).
var gitCoreDirs = []string{"/usr/lib/git-core", "/usr/libexec/git-core"}

// isGitHTTPTransport: git's https transport, by its real program (not argv[0], which a command picks).
func isGitHTTPTransport(p procView) bool {
	b, d := filepath.Base(p.Exe), filepath.Dir(p.Exe)
	if b != "git-remote-http" && b != "git-remote-https" {
		return false
	}
	for _, x := range gitCoreDirs {
		if d == x {
			return true
		}
	}
	return false
}

// helperShell: the shell git starts a credential helper through (`sh -c "<helper> get" "<helper> get"`), exactly.
func helperShell(p procView, helper string) bool {
	if b := filepath.Base(p.Exe); b != "dash" && b != "bash" && b != "sh" {
		return false
	}
	a := p.Argv
	if len(a) < 3 || a[1] != "-c" {
		return false
	}
	cmd := strings.TrimSpace(a[2])
	for _, op := range []string{" get", ` get "$@"`} {
		if cmd == helper+op {
			return len(a) == 3 || (len(a) == 4 && strings.HasPrefix(a[3], helper))
		}
	}
	return false
}

// ghInjects: does this gh command get Kriya's token? Only commands that talk to GitHub's API and start nothing of
// the job's choosing (no auth, extensions, aliases, `gh api --verbose`; no git with hooks: clone, checkout, sync, fork).
// Only `-R` / `--repo` is skipped before a command word so Cobra's leaf-flag traversal (e.g. `gh -h api -h github.com
// auth token`) can never disguise an unsafe subcommand.
func ghInjects(args []string) (bool, string) {
	before := args
	for i, a := range args {
		if a == "--" {
			before = args[:i]
			break
		}
	}
	var cmd, sub string
	weirdFlag := false
	for i := 0; i < len(before); i++ {
		a := before[i]
		if a == "-R" || a == "--repo" {
			if i+1 < len(before) {
				i++
			}
			continue
		}
		if strings.HasPrefix(a, "--repo=") || (strings.HasPrefix(a, "-R") && len(a) > 2) {
			continue
		}
		if strings.HasPrefix(a, "-") {
			if cmd == "" || cmd == "auth" || cmd == "pr" || cmd == "repo" {
				weirdFlag = true
			}
			continue
		}
		if cmd == "" {
			cmd = a
		} else {
			sub = a
			break
		}
	}
	if cmd == "" {
		return false, "no gh command"
	}
	if weirdFlag {
		return false, "unexpected flag before gh command"
	}
	shortHas := func(a string, r rune) bool {
		return len(a) > 1 && a[0] == '-' && a[1] != '-' && strings.ContainsRune(a[1:], r)
	}
	for _, a := range before {
		if a == "--clone" || strings.HasPrefix(a, "--clone=") || (cmd == "repo" && shortHas(a, 'c')) || strings.HasPrefix(a, "--hostname") || (cmd == "api" && (a == "--verbose" || strings.HasPrefix(a, "--verbose="))) {
			return false, "gh " + cmd + " with " + a
		}
	}
	switch cmd {
	case "api", "issue", "label", "release", "run", "workflow", "search", "status", "cache", "gist", "project", "ruleset", "org", "variable", "attestation":
		return true, ""
	case "pr":
		if sub == "checkout" || sub == "co" {
			return false, "gh pr checkout runs git with the repository's hooks"
		}
		return true, ""
	case "repo":
		switch sub {
		case "clone", "sync", "fork":
			return false, "gh repo " + sub + " runs git with the repository's hooks: use git, which has the sign-in"
		}
		return true, ""
	}
	return false, "gh " + cmd + " doesn't get Kriya's GitHub sign-in"
}

// ghSafeEnv: the real gh's environment: the token, and nothing gh starts that the job picked.
func ghSafeEnv(env []string, token string) []string {
	drop := map[string]bool{"GH_TOKEN": true, "GITHUB_TOKEN": true, "GH_EDITOR": true, "VISUAL": true, "EDITOR": true, "GH_BROWSER": true, "BROWSER": true, "GH_PAGER": true, "PAGER": true, "GH_DEBUG": true, "DEBUG": true, "GH_HOST": true, "GH_ENTERPRISE_TOKEN": true, "GITHUB_ENTERPRISE_TOKEN": true, "GH_PATH": true, "LD_PRELOAD": true, "LD_LIBRARY_PATH": true, "LD_AUDIT": true, "GH_CONFIG_DIR": true, "SSL_CERT_FILE": true, "SSL_CERT_DIR": true, "CURL_CA_BUNDLE": true, "SSLKEYLOGFILE": true, "GODEBUG": true, "HTTPS_PROXY": true, "https_proxy": true, "HTTP_PROXY": true, "http_proxy": true, "ALL_PROXY": true, "all_proxy": true, gitCredEnv: true}
	var out []string
	for _, kv := range env {
		k, _, _ := strings.Cut(kv, "=")
		if !drop[k] {
			out = append(out, kv)
		}
	}
	return append(out, "GH_TOKEN="+token, "GH_EDITOR=/bin/false", "GH_BROWSER=/bin/false", "GH_PAGER=cat", "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1", "GH_CONFIG_DIR=/nonexistent-kriya-gh")
}

// credVerdict: may the process asking the guard (chain[0], then its parents) get the credential? self: kriya-host's
// own program; helper: the helper as git config names it; guard: the guard's pid (the job's processes descend from it).
func credVerdict(chain []procView, purpose, self, helper string, guard int) (bool, string) {
	if len(chain) == 0 {
		return false, "the asking process is gone"
	}
	p := chain[0]
	if p.Exe != self {
		return false, "not kriya-host asking"
	}
	if len(p.Argv) == 0 {
		return false, "no command line"
	}
	switch purpose {
	case "gh":
		if filepath.Base(p.Argv[0]) != ghWrapName {
			return false, "not the gh wrapper"
		}
		return ghInjects(p.Argv[1:])
	case "git":
		if len(p.Argv) != 3 || p.Argv[1] != gitCredCmd || p.Argv[2] != "get" {
			return false, "not git's credential helper"
		}
		up := chain[1:]
		if len(up) > 0 && helperShell(up[0], helper) {
			up = up[1:]
		}
		if len(up) == 0 || !isGitHTTPTransport(up[0]) {
			return false, "not asked by git's https transport (git push, fetch, clone)"
		}
		return true, ""
	}
	return false, "unknown purpose"
}

// gitOp: what the git command above the transport does (push, fetch, clone, pull, ls-remote…), for the audit.
func gitOp(chain []procView) string {
	for _, p := range chain {
		if filepath.Base(p.Exe) == "git" && len(p.Argv) > 1 {
			for _, a := range p.Argv[1:] {
				if !strings.HasPrefix(a, "-") && !strings.Contains(a, "=") {
					if strings.HasPrefix(a, "remote-") {
						break // `git remote-https`, between the transport and the command: look further up
					}
					switch a {
					case "push", "fetch", "clone", "pull", "ls-remote", "remote", "submodule":
						return a
					}
					return "other"
				}
			}
		}
	}
	return "other"
}

// ghWrapperDir: a folder whose `gh` is kriya-host (the wrapper), first on the job's PATH.
func ghWrapperDir(dir, exe string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	l := filepath.Join(dir, ghWrapName)
	if r, err := os.Readlink(l); err == nil && r == exe {
		return nil
	}
	_ = os.Remove(l)
	return os.Symlink(exe, l)
}

// without: ps minus the drop ones.
func without(ps []string, drop ...string) []string {
	var out []string
	for _, p := range ps {
		keep := true
		for _, d := range drop {
			if p == d {
				keep = false
			}
		}
		if keep {
			out = append(out, p)
		}
	}
	return out
}

// ---------------------------------------------------------------- the client side (inside the job)

type credReq struct {
	Key     string `json:"key"`
	Purpose string `json:"purpose"`
	Host    string `json:"host"`
}

type credRes struct {
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	Error    string `json:"error,omitempty"`
}

// askGuard: the guard (outside the sandbox), for the credential.
func askGuard(purpose string) (credRes, error) {
	v := os.Getenv(gitCredEnv)
	if v == "" {
		return credRes{}, fmt.Errorf("not in a host worker")
	}
	addr, key, _ := strings.Cut(v, "/")
	conn, err := net.DialTimeout("tcp", addr, 5*time.Second)
	if err != nil {
		return credRes{}, err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(40 * time.Second))
	b, _ := json.Marshal(credReq{Key: key, Purpose: purpose, Host: "github.com"})
	if _, err := conn.Write(append(b, '\n')); err != nil {
		return credRes{}, err
	}
	line, _ := bufio.NewReader(conn).ReadBytes('\n')
	var out credRes
	if json.Unmarshal(line, &out) != nil {
		return credRes{}, fmt.Errorf("no answer from the guard")
	}
	return out, nil
}

// cmdGitCredential: `kriya-host git-credential get`. Says nothing when it has nothing: git asks the next helper.
func cmdGitCredential(args []string) {
	if len(args) != 1 || args[0] != "get" {
		os.Exit(0) // store / erase: Kriya keeps the sign-in, nothing to do here
	}
	in := readCredInput(os.Stdin)
	if !wantsKriyaCred(in, envMap(os.Environ())) {
		os.Exit(0)
	}
	// GH2b: the machine's own login first.
	if sys := trustedGh(exePath()); sys != "" && hasOwnGhLogin(sys) {
		if out := ownGhCredential(sys, in); out != "" {
			fmt.Print(out)
			os.Exit(0)
		}
	}
	r, err := askGuard("git")
	if err != nil {
		os.Exit(0)
	}
	if r.Error != "" || r.Password == "" {
		if r.Error != "" && !strings.Contains(r.Error, "not signed in") {
			fmt.Fprintf(os.Stderr, "Kriya’s GitHub sign-in: %s\n", r.Error)
		}
		os.Exit(0)
	}
	fmt.Printf("username=%s\npassword=%s\n", r.Username, r.Password)
}

// ghOwnEnv: the environment for asking gh about the machine's own login: the job's, without the variables that would
// make it something else (a token of the job's own is handled before; a config folder the job picked would be its own).
func ghOwnEnv() []string {
	e := os.Environ()
	for _, k := range []string{"GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_CONFIG_DIR", "GH_HOST", "GH_DEBUG", "DEBUG", gitCredEnv} {
		e = withoutEnv(e, k)
	}
	return e
}

// hasOwnGhLogin (GH2b): does this machine have its own gh login for github.com (hosts.yml or its keyring)? `gh auth
// token` answers locally; its output is dropped here.
func hasOwnGhLogin(gh string) bool {
	cmd := exec.Command(gh, "auth", "token", "--hostname", "github.com")
	cmd.Env = ghOwnEnv()
	return cmd.Run() == nil
}

// ownGhCredential: what the machine's own `gh auth git-credential get` answers for this request ("" when nothing).
func ownGhCredential(gh string, in map[string]string) string {
	cmd := exec.Command(gh, "auth", "git-credential", "get")
	cmd.Env = ghOwnEnv()
	cmd.Stdin = strings.NewReader("protocol=https\nhost=github.com\n\n")
	out, err := cmd.Output()
	if err != nil || !strings.Contains(string(out), "password=") {
		return ""
	}
	return string(out)
}

// realGhPath: the real gh on PATH, never this wrapper (a `gh` that is kriya-host itself).
func realGhPath(path, self string) string {
	for _, d := range filepath.SplitList(path) {
		if d == "" {
			continue
		}
		f := filepath.Join(d, "gh")
		st, err := os.Stat(f)
		if err != nil || st.IsDir() || st.Mode()&0o111 == 0 {
			continue
		}
		if r, err := filepath.EvalSymlinks(f); err == nil && r == self {
			continue
		}
		return f
	}
	return ""
}

// cmdGhWrapper: the job's `gh`. Without Kriya's guard, with the job's own token, or for a command that doesn't get the
// sign-in: the real gh, as it is.
func cmdGhWrapper(args []string) {
	env := os.Environ()
	m := envMap(env)
	real := realGhPath(m["PATH"], exePath())
	if real == "" {
		fmt.Fprintln(os.Stderr, "gh: GitHub CLI isn't installed on this machine")
		os.Exit(127)
	}
	argv := append([]string{"gh"}, args...)
	if m["GH_TOKEN"] == "" && m["GITHUB_TOKEN"] == "" && m[gitCredEnv] != "" {
		// GH2 review (dev.7): the token goes only to the system's own gh, never to one the job's PATH picks.
		// GH2b: the machine's own login, when it has one, is used as it is.
		if ok, _ := ghInjects(args); ok {
			if sys := trustedGh(exePath()); sys != "" && hasOwnGhLogin(sys) {
				// nothing to add: the real gh below
			} else if sys == "" {
				fmt.Fprintln(os.Stderr, "Kriya’s GitHub sign-in: only the system’s own gh (/usr/bin/gh, installed as root) gets it; running gh without it")
			} else {
				r, err := askGuard("gh")
				if err == nil && r.Password != "" {
					execGh(sys, argv, ghSafeEnv(env, r.Password))
				}
				if err == nil && r.Error != "" && !strings.Contains(r.Error, "not signed in") {
					fmt.Fprintf(os.Stderr, "Kriya’s GitHub sign-in: %s\n", r.Error)
				}
			}
		}
	}
	execGh(real, argv, withoutEnv(env, gitCredEnv))
}

func execGh(bin string, argv, env []string) {
	if err := syscall.Exec(bin, argv, env); err != nil {
		// Windows (no exec): run it and pass its exit code on.
		cmd := exec.Command(bin, argv[1:]...)
		cmd.Env, cmd.Stdin, cmd.Stdout, cmd.Stderr = env, os.Stdin, os.Stdout, os.Stderr
		if err := cmd.Run(); err != nil {
			if ee, ok := err.(*exec.ExitError); ok {
				os.Exit(ee.ExitCode())
			}
			os.Exit(127)
		}
		os.Exit(0)
	}
}
