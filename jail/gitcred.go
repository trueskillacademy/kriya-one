package main

// GH1 (0.4.17): Settings → Accounts → GitHub ("Sign in to GitHub" with a link and a code) for git and gh in a jailed
// command, without the token ever being in the command's environment, a file it can read, or the chat.
//
//	git    the image's git config (docker/one.Dockerfile) asks `git-credential-kriya` (a link to kriya-jail) first for
//	       https://github.com, then `gh auth git-credential` as before. Run by git's https transport inside a jailed
//	       command, it asks the jail's parent (the broker on KRIYA_JAIL_CTL, outside the jail, proc_linux.go) for the
//	       credential; the parent checks WHO is asking (gitcred_linux.go: /proc, which the command can't fake) and only
//	       then asks Kriya's server (POST $UPA_API/api/jail/credential with the session's token, which the command
//	       never has). The answer goes back to git on a pipe.
//	gh     /usr/local/bin/gh is a link to kriya-jail: for a gh command that talks to GitHub's API (pr, issue, api, …,
//	       not auth, extensions or aliases) it gets the token the same way and runs the real gh with GH_TOKEN, its
//	       editor, browser and pager pinned to harmless programs.
//
// Precedence (docs/kriya-one/GITHUB.md): a GH_TOKEN or GITHUB_TOKEN the user passed to commands (Settings → Secrets →
// "Commands may use this") wins; then Kriya's sign-in; a manual `gh auth login` is the developer terminal's own (the
// jail hides ~/.config/gh from commands). Not signed in, or refused: the helper says nothing and git asks the next one.
//
// This file: the parts that are plain data (tested anywhere, gitcred_test.go).

import (
	"bufio"
	"io"
	"path/filepath"
	"strings"
)

// The program names kriya-jail answers to for GH1 (links to it in the image).
const (
	credHelperName = "git-credential-kriya"
	ghWrapperName  = "gh"
)

// realGh: the image's gh (a variable only so the tests can point it at a fake).
var realGh = "/usr/bin/gh"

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

// wantsKriyaCred: is this a request the Kriya sign-in answers? https to github.com, no user token of the user's own in
// the environment (that one wins: the gh helper after this one uses it).
func wantsKriyaCred(in map[string]string, env map[string]string) bool {
	if env["GH_TOKEN"] != "" || env["GITHUB_TOKEN"] != "" {
		return false
	}
	return in["protocol"] == "https" && strings.EqualFold(in["host"], "github.com")
}

// procView: what the broker reads about one process in the asking chain (from /proc: the kernel's word).
type procView struct {
	Pid     int
	Exe     string // /proc/PID/exe, resolved
	Argv    []string
	Env     map[string]string
	Jailed  bool
	Session string
}

// unsafeGitEnv: settings in the git transport's environment that would show the token (traces) or send it somewhere
// else than github.com through the jail's proxy (TLS checks off, another CA, another proxy). proxy: the jail's own
// proxy URL ("" when the network isn't limited).
func unsafeGitEnv(env map[string]string, proxy string) string {
	for _, k := range []string{"GIT_TRACE_CURL", "GIT_CURL_VERBOSE", "GIT_SSL_NO_VERIFY", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH", "GIT_SSL_CERT", "GIT_SSL_KEY", "GIT_PROXY_SSL_CAINFO", "GIT_PROXY_SSL_CERT", "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE", "GIT_SSL_VERSION", "GIT_SSL_CIPHER_LIST", "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "SSLKEYLOGFILE", "GODEBUG"} {
		if v, ok := env[k]; ok && v != "" && !(k == "GIT_TRACE_CURL" && falsy(v)) && !(k == "GIT_CURL_VERBOSE" && falsy(v)) {
			return k + " is set"
		}
	}
	if v, ok := env["GIT_TRACE_REDACT"]; ok && falsy(v) {
		return "GIT_TRACE_REDACT is off"
	}
	for _, k := range []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"} {
		if v := env[k]; v != "" && v != proxy {
			return k + " is not the jail's proxy"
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

// systemGhHelper: gh's helper after Kriya's in the image's /etc/gitconfig (docker/one.Dockerfile).
const systemGhHelper = "!/usr/bin/gh auth git-credential"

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

// unsafeGitConfig: `git config --get-regexp ^http\.` lines (key value) that would send the token elsewhere or show
// it: a proxy of the command's own (with its own CA), TLS checks off, a client certificate, pinned keys, resolves.
func unsafeGitConfig(lines string) string {
	for _, l := range strings.Split(lines, "\n") {
		k, _, _ := strings.Cut(strings.TrimSpace(l), " ")
		k = strings.ToLower(k)
		if k == "" {
			continue
		}
		last := k[strings.LastIndexByte(k, '.')+1:]
		switch last {
		case "proxy", "sslverify", "sslcainfo", "sslcapath", "sslcert", "sslkey", "sslbackend", "curloptresolve", "pinnedpubkey", "proxysslcainfo", "proxysslcert", "proxysslkey", "sslcertpasswordprotected", "proxyauthmethod", "emptyauth", "extraheader", "sslversion", "sslcipherlist":
			return k + " is set"
		}
	}
	return ""
}

// isGitHTTPTransport: git's https transport, by its real program (not argv[0], which a command picks).
func isGitHTTPTransport(p procView) bool {
	b := filepath.Base(p.Exe)
	d := filepath.Dir(p.Exe)
	return (b == "git-remote-http" || b == "git-remote-https") && (d == "/usr/lib/git-core" || d == "/usr/libexec/git-core")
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
	for _, op := range []string{" get", " get \"$@\""} {
		if cmd == helper+op {
			return len(a) == 3 || (len(a) == 4 && strings.HasPrefix(a[3], helper))
		}
	}
	return false
}

// ghInjects: does this gh command get Kriya's token? Only commands that talk to GitHub's API and start nothing of
// the command's choosing (no auth except status, no extensions, no aliases; no git runs with hooks: clone, checkout,
// sync, fork). The rest run the real gh as it is (no token from Kriya).
func ghInjects(args []string) (bool, string) {
	if why := ghBlocked(args); why != "" {
		return false, why
	}
	p := ghParse(args)
	if p.cmd == "" {
		return false, "no gh command"
	}
	if p.weirdFlag {
		return false, "unexpected flag before gh command"
	}
	return ghInjects1(p)
}

type ghParsed struct {
	cmd, sub   string
	weirdFlag  bool // a flag other than -R/--repo appeared before cmd (or between cmd and sub for auth/pr/repo)
	beforeDash []string
}

// ghParse: the command and subcommand words of a gh command line (before `--`). Only `-R` / `--repo` is skipped
// before a command word; any other flag before `cmd` (or between `cmd` and `sub` for auth/pr/repo) sets weirdFlag so
// Cobra's leaf-flag traversal (e.g. `gh -h api -h github.com auth token` or `gh auth -h status -h github.com token`)
// can never disguise a blocked or unsafe subcommand.
func ghParse(args []string) ghParsed {
	before := args
	for i, a := range args {
		if a == "--" {
			before = args[:i]
			break
		}
	}
	p := ghParsed{beforeDash: before}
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
			if p.cmd == "" || p.cmd == "auth" || p.cmd == "pr" || p.cmd == "repo" {
				p.weirdFlag = true
			}
			continue
		}
		if p.cmd == "" {
			p.cmd = a
		} else {
			p.sub = a
			break
		}
	}
	return p
}

// ghShortHas: whether flag `a` is a short-flag cluster (`-t`, `-at`, etc.) containing rune r.
func ghShortHas(a string, r rune) bool {
	return len(a) > 1 && a[0] == '-' && a[1] != '-' && strings.ContainsRune(a[1:], r)
}

// ghBlocked (GH2b): commands the gh wrapper refuses in a session's command with a one-line reason ("" = allowed to
// go on): the ones that print or change gh's own credentials, and the ones that echo the request's headers.
func ghBlocked(args []string) string {
	p := ghParse(args)
	if p.weirdFlag {
		for _, a := range p.beforeDash {
			if a == "auth" {
				return "gh auth is not available here: GitHub works through Kriya (Settings → Accounts → GitHub), and the assistant never sees the token"
			}
		}
	}
	if p.cmd == "" {
		return ""
	}
	if p.cmd == "auth" {
		if p.sub != "status" || p.weirdFlag {
			name := "gh auth"
			if p.sub != "" && !p.weirdFlag {
				name = "gh auth " + p.sub
			}
			return name + " is not available here: GitHub works through Kriya (Settings → Accounts → GitHub), and the assistant never sees the token"
		}
		for _, a := range p.beforeDash {
			if a == "--show-token" || strings.HasPrefix(a, "--show-token=") || ghShortHas(a, 't') {
				return "gh auth status --show-token is not available here: the assistant never sees the token"
			}
		}
	}
	if p.cmd == "api" {
		for _, a := range p.beforeDash {
			if a == "--verbose" || strings.HasPrefix(a, "--verbose=") {
				return "gh api --verbose is not available here: it prints the request headers, which carry the token"
			}
		}
	}
	return ""
}

func ghInjects1(p ghParsed) (bool, string) {
	for _, a := range p.beforeDash {
		if a == "--clone" || strings.HasPrefix(a, "--clone=") || (p.cmd == "repo" && ghShortHas(a, 'c')) || strings.HasPrefix(a, "--hostname") || (p.cmd == "auth" && ghShortHas(a, 'h')) {
			return false, "gh " + p.cmd + " with " + a
		}
	}
	switch p.cmd {
	case "auth":
		if p.sub == "status" { // GH2b: "logged in as … via Kriya" (the wrapper keeps the token out of the output)
			return true, ""
		}
		return false, "gh auth " + p.sub + " doesn't get Kriya's GitHub sign-in"
	case "api", "issue", "label", "release", "run", "workflow", "search", "status", "cache", "gist", "project", "ruleset", "org", "variable", "attestation":
		return true, ""
	case "pr":
		if p.sub == "checkout" || p.sub == "co" {
			return false, "gh pr checkout runs git with the repository's hooks"
		}
		return true, ""
	case "repo":
		switch p.sub {
		case "clone", "sync", "fork":
			return false, "gh repo " + p.sub + " runs git with the repository's hooks: use git, which has the sign-in"
		}
		return true, ""
	}
	return false, "gh " + p.cmd + " doesn't get Kriya's GitHub sign-in"
}

// ghSafeEnv: the real gh's environment: the token, and nothing gh starts that the command picked.
func ghSafeEnv(env []string, token string) []string {
	drop := map[string]bool{"GH_TOKEN": true, "GITHUB_TOKEN": true, "GH_EDITOR": true, "VISUAL": true, "EDITOR": true, "GH_BROWSER": true, "BROWSER": true, "GH_PAGER": true, "PAGER": true, "GH_DEBUG": true, "DEBUG": true, "GH_HOST": true, "GH_ENTERPRISE_TOKEN": true, "GITHUB_ENTERPRISE_TOKEN": true, "GH_PATH": true, "LD_PRELOAD": true, "LD_LIBRARY_PATH": true, "LD_AUDIT": true, "GH_CONFIG_DIR": true, "SSL_CERT_FILE": true, "SSL_CERT_DIR": true, "CURL_CA_BUNDLE": true, "SSLKEYLOGFILE": true, "GODEBUG": true}
	var out []string
	for _, kv := range env {
		k, _, _ := strings.Cut(kv, "=")
		if !drop[k] {
			out = append(out, kv)
		}
	}
	return append(out, "GH_TOKEN="+token, "GH_EDITOR=/bin/false", "GH_BROWSER=/bin/false", "GH_PAGER=cat", "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1", "GH_CONFIG_DIR=/nonexistent-kriya-gh")
}

// credVerdict: may the process asking the broker (chain[0], then its parents) get the credential? self: kriya-jail's
// own program; helper: the credential helper's path as git config names it.
func credVerdict(chain []procView, purpose, self, helper, session string) (bool, string) {
	if len(chain) == 0 {
		return false, "the asking process is gone"
	}
	p := chain[0]
	if p.Exe != self {
		return false, "not kriya-jail asking"
	}
	if !p.Jailed || p.Session != session {
		return false, "not a jailed process of this session"
	}
	if len(p.Argv) == 0 {
		return false, "no command line"
	}
	switch purpose {
	case "gh":
		if filepath.Base(p.Argv[0]) != ghWrapperName {
			return false, "not the gh wrapper"
		}
		return ghInjects(p.Argv[1:])
	case "git":
		if filepath.Base(p.Argv[0]) != credHelperName || len(p.Argv) != 2 || p.Argv[1] != "get" {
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
