package main

// HS1 · the guard: every host worker (Claude Code, Codex, OpenCode, agy, a task script) runs inside an OS sandbox
// that limits the FILES it sees, and nothing else (the founder's decisions of 9 Dec 2026: "open by default, hide only
// real secrets"):
//   - commands: not limited. Any program, the full network (there is no network setting any more), Docker (no
//     approval), debuggers. Only the seccomp rules that keep the file view whole stay (sandbox_linux.go).
//   - files: the job folder, the folders granted (the machine's owner's list, the brief's machine_folders; "~" is the
//     whole home), the harness and its runtime, read-only system folders, a private tmp; "Allow everything" is the
//     whole machine. The rest of the home is not there.
//   - key files (alwaysBlocked): hidden everywhere, even inside a granted folder or with "Allow everything": SSH and
//     GPG keys and their agents, Claude Code's sign-in, git's sign-ins, Kriya's own keys and tokens, browser
//     profiles, cloud credentials, password stores.
//
// The server sends a policy with each start ("guard" in start / task / engine). Kriya Host resolves it into a plan,
// writes it beside the job's state where the job can't change it (jobs/<job>.guard.json), and runs the job as
// `kriya-host guard <plan> -- <argv…>`. That process stays outside the sandbox: it starts the sandboxed child
// (sandbox_linux.go: bubblewrap + seccomp, or Landlock + seccomp; sandbox_darwin.go: Seatbelt), bridges the Docker
// daemon in for Landlock, and logs what it denied to jobs/<job>.guard.log (JSON lines), which the server shows on the
// worker's page.

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// GuardPolicy: what the server asks for (the machine's settings), as sent in the "guard" argument.
type GuardPolicy struct {
	// "guard": sandboxed or not started at all; "unguarded": the owner chose to run this machine's workers unguarded.
	Mode     string   `json:"mode"`
	AllowAll bool     `json:"allowAll,omitempty"`
	RW       []string `json:"rw,omitempty"`
	RO       []string `json:"ro,omitempty"`
	Blocked  []string `json:"blocked,omitempty"`
	// Ignored (9 Dec 2026): what an older server still sends. The network is never limited and Docker is always
	// reachable; they are read only so such a policy is not refused.
	Network string   `json:"network,omitempty"`
	Hosts   []string `json:"hosts,omitempty"`
	Docker  bool     `json:"docker,omitempty"`
	// GH2: Kriya's GitHub sign-in for the job's git and gh (gitcred.go; GH2b: machine's own gh login comes first).
	Github *GuardGithub `json:"github,omitempty"`
}

// guardPlan: the resolved policy for one job, read by `kriya-host guard`.
type guardPlan struct {
	Job      string   `json:"job"`
	Backend  string   `json:"backend"` // bwrap | landlock | seatbelt
	Home     string   `json:"home"`
	AllowAll bool     `json:"allowAll,omitempty"`
	RW       []string `json:"rw"`
	RO       []string `json:"ro"`
	// What the job itself needs, even under a blocked folder (its state under ~/.kriya-host, the harness Kriya
	// installed there, kriya-host itself): Runtime read-write, RuntimeRO read-only.
	Runtime   []string `json:"runtime"`
	RuntimeRO []string `json:"runtimeRo"`
	Blocked   []string `json:"blocked"`
	// Allowed paths given through a symlink: the path asked for → the real path the plan grants (bubblewrap puts the
	// link back inside the sandbox so the path asked for still works).
	Links map[string]string `json:"links,omitempty"`
	// NAT-HOST5: the programs a job runs as PATH finds them, when that is a symlink (~/.local/bin/node →
	// ~/.local/node-v24…/bin/node), every link on the way: its path → its target as written. RuntimeRO holds only where
	// the chain ends, so bubblewrap recreates these links (read-only home) or `#!/usr/bin/env node` finds no node.
	ProgLinks map[string]string `json:"progLinks,omitempty"`
	// Docker: always open (no approval since 9 Dec 2026) when the machine has a daemon: its socket (real path) the job
	// reaches (Landlock: through the guard's bridge).
	Docker     bool   `json:"docker,omitempty"`
	DockerSock string `json:"dockerSock,omitempty"`
	Tmp        string `json:"tmp"`
	Log        string `json:"log"`
	Exe        string `json:"exe"`
	// Landlock's ABI on this kernel (0: none).
	ABI int `json:"abi,omitempty"`
	// GH2 (gitcred.go): the GitHub sign-in's settings, and Kriya Host's config file (the guard reads this machine's
	// link from it to ask Kriya One; the path only, never the key).
	Github *GuardGithub `json:"github,omitempty"`
	Config string       `json:"config,omitempty"`
	// Where this plan was read from (the inner process reads it again; not in the file).
	path string
}

// link notes an allowed path given through a symlink (p → its real path r).
func (pl *guardPlan) link(p, r string) {
	if p == r {
		return
	}
	if pl.Links == nil {
		pl.Links = map[string]string{}
	}
	pl.Links[p] = r
}

// The key files (the founder's decisions of 9 Dec 2026): never reachable from a guarded job, whatever the owner or the
// brief allowed, by kind ("~/" is the user's home). Not key files, so open wherever the job's folders reach: shell
// start files, npm/yarn tokens, other engines' sign-ins, ~/.docker and the Docker socket.
var keyFiles = map[string][]string{
	"ssh-gpg": {"~/.ssh", "~/.gnupg"},
	// Claude Code's sign-in (the rest of ~/.claude is open: its sessions and settings); the owner's token file (item
	// 82) is added from the config (resolveGuard).
	"claude": {"~/.claude/.credentials.json", "~/.config/claude-token.env"},
	// git's sign-ins: the credential store (both places), the cache daemon's socket, Git Credential Manager's plain
	// store, .netrc. (GH2b: GitHub CLI's ~/.config/gh is no longer here: a host worker uses the machine's own GitHub
	// login when it has one.)
	"git": {"~/.git-credentials", "~/.config/git/credentials", "~/.cache/git/credential", "~/.git-credential-cache", "~/.gcm", "~/.netrc"},
	// Kriya's own: every Kriya Host home (and this one, wherever it lives: baseDir), the phone helper's token, the
	// release signing keys; each Kriya One on this machine: its saved settings, secrets, vault, state (sessions,
	// approvals), tools' sign-ins, backups (kriyaInstances).
	"kriya": {"~/.kriya-host", "~/.config/kriya-android-helper", "~/.config/kriya-release", "~/Kriya/backup"},
	"browser": {"~/.config/google-chrome", "~/.config/chromium", "~/.config/BraveSoftware", "~/.config/microsoft-edge",
		"~/.mozilla", "~/snap/firefox", "~/snap/chromium"},
	// Kept as before (not part of the decisions): cloud credentials, password stores and keyrings, PyPI's token.
	"cloud":     {"~/.aws", "~/.config/gcloud", "~/.azure", "~/.kube", "~/.pypirc"},
	"passwords": {"~/.password-store", "~/.local/share/keyrings", "~/.config/1Password", "~/.config/Bitwarden"},
}

var keyFilesDarwin = []string{"~/Library/Keychains", "/Library/Keychains", "~/Library/Cookies", "~/Library/Safari",
	"~/Library/Application Support/Google/Chrome", "~/Library/Application Support/Firefox",
	"~/Library/Application Support/BraveSoftware", "~/Library/Application Support/Microsoft Edge",
	"~/Library/Application Support/1Password", "~/Library/Group Containers/2BUA8C4S2C.com.1password",
	"~/Library/Application Support/Bitwarden"}

// alwaysBlocked: the key files on this machine (keyFiles, every Kriya Host and Kriya One here, and the sockets that
// lead to keys or out of the guard: sessionDoors).
func alwaysBlocked() []string {
	var b []string
	for _, k := range []string{"ssh-gpg", "claude", "git", "kriya", "browser", "cloud", "passwords"} {
		b = append(b, keyFiles[k]...)
	}
	if runtime.GOOS == "darwin" {
		b = append(b, keyFilesDarwin...)
	}
	if p := os.Getenv("KRIYA_HOST_CLAUDE_TOKEN_FILE"); p != "" {
		b = append(b, expand(p))
	}
	// Every Kriya Host on this machine (~/.kriya-host-professional, a test one), and this one wherever it lives.
	h := home()
	if m, _ := filepath.Glob(filepath.Join(h, ".kriya-host*")); len(m) > 0 {
		b = append(b, m...)
	}
	b = append(b, baseDir())
	b = append(b, kriyaInstances()...)
	b = append(b, sessionDoors()...)
	return dedupe(expandAll(b))
}

// kriyaInstances: the secret parts of each Kriya One on this machine (~/Kriya/<name>, $KRIYA_DIR/<name>, or the
// folder its ~/.config/kriya-one/<name>.dir names): kriya-one.env (its saved settings), and what the jail hides in
// its agent home, in both layouts (NAT-SEC3): data/ (the container's /agent, up to 0.4) and agent/ (native, 0.5):
// .one (settings, secrets, the vault key, tokens), state (sessions, approvals, the vault), tool-data (tools'
// sign-ins, the browser), .provision. Also each Kriya folder's VS Code data (vscode/data: its password, sign-ins).
// Its workspaces, shared files and the rest stay as they are.
func kriyaInstances() []string {
	h := home()
	bases := []string{filepath.Join(h, "Kriya")}
	if d := strings.TrimSpace(os.Getenv("KRIYA_DIR")); d != "" {
		if a, err := filepath.Abs(expand(d)); err == nil {
			bases = append(bases, a)
		}
	}
	var dirs, out []string
	for _, b := range bases {
		m, _ := filepath.Glob(filepath.Join(b, "*"))
		dirs = append(dirs, m...)
		out = append(out, filepath.Join(b, "vscode", "data"))
	}
	if d := strings.TrimSpace(os.Getenv("KRIYA_VSCODE_HOME")); filepath.IsAbs(d) {
		out = append(out, filepath.Join(d, "data"))
	}
	if m, _ := filepath.Glob(filepath.Join(h, ".config", "kriya-one", "*.dir")); len(m) > 0 {
		for _, f := range m {
			if b, err := os.ReadFile(f); err == nil {
				if d := strings.TrimSpace(string(b)); filepath.IsAbs(d) && len(d) < 400 {
					dirs = append(dirs, d)
				}
			}
		}
	}
	for _, d := range dirs {
		if !isKriyaOne(d) {
			continue
		}
		out = append(out, filepath.Join(d, "kriya-one.env"))
		for _, layout := range []string{"data", "agent"} {
			for _, s := range []string{".one", "state", "tool-data", ".provision"} {
				out = append(out, filepath.Join(d, layout, s))
			}
		}
	}
	return out
}

// isKriyaOne: d holds a Kriya One (its kriya-one.env, or an agent home in either layout with state or .one).
func isKriyaOne(d string) bool {
	if st, err := os.Stat(filepath.Join(d, "kriya-one.env")); err == nil && !st.IsDir() {
		return true
	}
	for _, layout := range []string{"data", "agent"} {
		for _, s := range []string{"state", ".one"} {
			if st, err := os.Stat(filepath.Join(d, layout, s)); err == nil && st.IsDir() {
				return true
			}
		}
	}
	return false
}

// sessionDoors: the user session's sockets that lead to keys (the SSH agent, gpg-agent, GNOME Keyring and its SSH
// agent) or out of the guard (the session bus: Secret Service, systemd-run; systemd --user's own socket). Landlock
// refuses every new unix socket anyway (seccomp); bubblewrap with "Allow everything" and Seatbelt need them hidden.
func sessionDoors() []string {
	var out []string
	if s := os.Getenv("SSH_AUTH_SOCK"); filepath.IsAbs(s) {
		out = append(out, s)
	}
	if x := os.Getenv("XDG_RUNTIME_DIR"); filepath.IsAbs(x) {
		for _, d := range []string{"gnupg", "keyring", "gcr", "bus", "systemd", "ssh-agent.socket", "openssh_agent"} {
			out = append(out, filepath.Join(x, d))
		}
	}
	if runtime.GOOS == "darwin" {
		// Kriya Host's own tmux server (ops.go: -L kriya-host…): a command sent to it runs outside the guard.
		out = append(out, filepath.Join(firstNonEmpty(os.Getenv("TMUX_TMPDIR"), "/private/tmp"), "tmux-"+strconv.Itoa(os.Getuid())))
	}
	return out
}

func expandAll(ps []string) []string {
	out := []string{}
	for _, p := range ps {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		if p == "~" || strings.HasPrefix(p, "~/") {
			p = filepath.Join(home(), p[1:])
		}
		if !filepath.IsAbs(p) {
			continue
		}
		out = append(out, filepath.Clean(p))
	}
	return out
}

func dedupe(ps []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, p := range ps {
		if !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return out
}

// isBlocked: p is an always-blocked or owner-blocked path, or inside one.
func isBlocked(p string, blocked []string) bool {
	for _, b := range blocked {
		if within(p, b) {
			return true
		}
	}
	return false
}

// realPath: p with every symlink resolved (red team 0.4.11 M4: Landlock grants the inode an open follows to,
// bubblewrap binds what a link points to, Seatbelt matches real paths; a textual check is no check). A path that
// doesn't exist: its existing parent resolved, the rest as is. ok is false when nothing of it resolves.
func realPath(p string) (string, bool) {
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r, true
	}
	d, rest := filepath.Dir(p), filepath.Base(p)
	for d != filepath.Dir(d) {
		if r, err := filepath.EvalSymlinks(d); err == nil {
			return filepath.Join(r, rest), false
		}
		d, rest = filepath.Dir(d), filepath.Join(filepath.Base(d), rest)
	}
	return p, false
}

// withReal: the blocked paths and, where one is (or sits under) a symlink, its real path too.
func withReal(blocked []string) []string {
	out := append([]string{}, blocked...)
	for _, b := range blocked {
		if r, _ := realPath(b); r != b {
			out = append(out, r)
		}
	}
	return dedupe(out)
}

// carve: p's real path, or when that holds blocked paths, the entries around them (recursively, each resolved): the
// allowed pieces. A symlink among them is followed to where it leads and checked there (a Landlock rule on it would
// grant its target): one to a blocked folder is left out.
func carve(p string, blocked []string) []string {
	return carveSeen(p, blocked, map[string]bool{})
}

func carveSeen(p string, blocked []string, seen map[string]bool) []string {
	r, err := filepath.EvalSymlinks(p)
	if err != nil || isBlocked(p, blocked) || isBlocked(r, blocked) || seen[r] {
		return nil
	}
	seen[r] = true
	inner := false
	for _, b := range blocked {
		if within(b, r) && b != r {
			inner = true
			break
		}
	}
	if !inner {
		return []string{r}
	}
	ents, err := os.ReadDir(r)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range ents {
		out = append(out, carveSeen(filepath.Join(r, e.Name()), blocked, seen)...)
	}
	return out
}

// liveAllowed: the allowed folders of a plan as the backends grant them when the job starts, checked again on what
// they resolve to now (a folder turned into a link to a blocked one since the plan was written is left out).
func liveAllowed(ps, blocked []string) []string {
	var out []string
	for _, p := range ps {
		r, err := filepath.EvalSymlinks(p)
		if err != nil {
			if !isBlocked(p, blocked) {
				out = append(out, p) // gone: the --*-try binds skip it
			}
			continue
		}
		if !isBlocked(p, blocked) && !isBlocked(r, blocked) {
			out = append(out, r)
		}
	}
	return dedupe(out)
}

// policyArg: the "guard" argument (nil: none sent, an older server: the job runs as before).
func policyArg(a map[string]any) (*GuardPolicy, error) {
	raw, ok := a["guard"]
	if !ok || raw == nil {
		return nil, nil
	}
	b, _ := json.Marshal(raw)
	var p GuardPolicy
	if err := json.Unmarshal(b, &p); err != nil {
		return nil, fmt.Errorf("bad guard: %v", err)
	}
	switch p.Mode {
	case "guard", "unguarded":
	default:
		return nil, fmt.Errorf("guard mode is guard or unguarded, not %q", p.Mode)
	}
	// An older server's network ("model", "off") and hosts, its docker flag: ignored (the network is open, Docker too).
	p.Network, p.Hosts, p.Docker = "", nil, false
	if len(p.RW)+len(p.RO)+len(p.Blocked) > 200 {
		return nil, errors.New("too many guard entries")
	}
	return &p, nil
}

// runtimeRoots: where a program lives, to be readable and runnable in the sandbox: the folder of the file it
// resolves to and, for a bin/ folder (an npm or node prefix), the prefix above it.
func runtimeRoots(prog string) []string {
	if prog == "" {
		return nil
	}
	if !filepath.IsAbs(prog) {
		p, err := exec.LookPath(prog)
		if err != nil {
			return nil
		}
		prog = p
	}
	out := []string{}
	real, err := filepath.EvalSymlinks(prog)
	if err != nil {
		return nil
	}
	d := filepath.Dir(real)
	out = append(out, d)
	if filepath.Base(d) == "bin" {
		out = append(out, filepath.Dir(d))
	}
	// A wrapper script (#!/usr/bin/env node, an npm .bin link): the package it sits in.
	if strings.Contains(real, string(filepath.Separator)+"node_modules"+string(filepath.Separator)) {
		i := strings.Index(real, string(filepath.Separator)+"node_modules"+string(filepath.Separator))
		out = append(out, real[:i])
	}
	return out
}

// progLinkChain: the symlinks between a program as PATH finds it and its real file, [link, target as written] each
// (nil for a plain file or one not found). At most 40 hops (the kernel's own limit).
func progLinkChain(prog string) [][2]string {
	if prog == "" {
		return nil
	}
	if !filepath.IsAbs(prog) {
		p, err := exec.LookPath(prog)
		if err != nil {
			return nil
		}
		prog = p
	}
	var out [][2]string
	cur := filepath.Clean(prog)
	for i := 0; i < 40; i++ {
		st, err := os.Lstat(cur)
		if err != nil || st.Mode()&os.ModeSymlink == 0 {
			break
		}
		t, err := os.Readlink(cur)
		if err != nil {
			break
		}
		out = append(out, [2]string{cur, t})
		if filepath.IsAbs(t) {
			cur = filepath.Clean(t)
		} else {
			cur = filepath.Join(filepath.Dir(cur), t)
		}
	}
	return out
}

// systemRO: the system folders a program needs to run (read-only), where they exist.
func systemRO() []string {
	var c []string
	if guardSystemRO != nil {
		return guardSystemRO()
	}
	switch runtime.GOOS {
	case "darwin":
		c = []string{"/usr", "/bin", "/sbin", "/System", "/Library", "/opt/homebrew", "/usr/local", "/private/etc", "/etc", "/Applications/Xcode.app", "/Library/Developer/CommandLineTools", "/dev", "/private/var/db/timezone", "/var/db/timezone"}
	default:
		c = []string{"/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/opt", "/snap", "/nix", "/run/systemd/resolve"}
	}
	out := []string{}
	for _, p := range c {
		if _, err := os.Stat(p); err == nil {
			out = append(out, p)
		}
	}
	return out
}

// guardSystemRO: tests replace the system folders.
var guardSystemRO func() []string

// guardJob: what one job needs inside the guard, beside the owner's folders.
type guardJob struct {
	Job     string
	Folder  string   // the job folder (read-write)
	State   string   // the job's state folder (read-write: hooks, the harness's own config there)
	Harness string   // claude | codex | opencode | pi | qwen | agy | task
	Progs   []string // the programs it runs (argv[0], node): their install read-only
	RW      []string // more read-write (the harness's own config on the user's account, the OpenCode cache)
}

// resolveGuard: the plan for one job, from the owner's policy and the job's needs.
func resolveGuard(c *Config, pol *GuardPolicy, j guardJob, backend string) (*guardPlan, error) {
	own := expandAll(pol.Blocked)
	// The owner's Claude token file (item 82), wherever it is: Kriya Host reads it outside the guard (claude-exec).
	if f := claudeTokenFile(c); f != "" {
		own = append(own, f)
	}
	all := alwaysBlocked()
	blocked := withReal(dedupe(append(all, own...)))
	pl := &guardPlan{Job: j.Job, Backend: backend, Home: home(), AllowAll: pol.AllowAll, Blocked: blocked,
		Exe: exePath(), Log: filepath.Join(stateRoot(), j.Job+".guard.log"), Tmp: filepath.Join(j.State, "tmp"), Github: pol.Github, Config: cfgPath()}
	if err := os.MkdirAll(pl.Tmp, 0o700); err != nil {
		return nil, err
	}
	// The owner's folders: refused when one is (or is inside) an always-blocked one; one that holds a blocked folder
	// is allowed with that folder left out (the backends carve it out).
	for _, set := range []struct {
		in  []string
		out *[]string
	}{{pol.RW, &pl.RW}, {pol.RO, &pl.RO}} {
		for _, p := range expandAll(set.in) {
			if isBlocked(p, blocked) {
				return nil, fmt.Errorf("%s is a blocked folder: a guarded worker can't be given it", p)
			}
			r, err := filepath.EvalSymlinks(p)
			if err != nil {
				continue // gone since it was allowed: nothing to bind
			}
			// Where it really leads (a symlink to or into ~/.ssh is ~/.ssh): checked and granted there.
			if isBlocked(r, blocked) {
				return nil, fmt.Errorf("%s leads to %s, a blocked folder: a guarded worker can't be given it", p, r)
			}
			pl.link(p, r)
			*set.out = append(*set.out, r)
		}
	}
	folder := j.Folder
	if r, err := filepath.EvalSymlinks(j.Folder); err == nil {
		if isBlocked(r, blocked) {
			return nil, fmt.Errorf("the job folder %s leads to %s, a blocked folder", j.Folder, r)
		}
		pl.link(j.Folder, r)
		folder = r
	} else if isBlocked(j.Folder, blocked) {
		return nil, fmt.Errorf("the job folder %s is a blocked folder", j.Folder)
	}
	pl.RW = append(pl.RW, folder)
	// Docker: open (no approval): the daemon's socket, and the CLI's ~/.docker read-write (its logins, contexts,
	// buildx). Docker can do what root can on the machine: a container can mount any folder, key files too.
	if s := dockerSocket(); s != "" && !isBlocked(s, blocked) {
		pl.Docker, pl.DockerSock = true, s
	}
	if r, err := filepath.EvalSymlinks(filepath.Join(home(), ".docker")); err == nil && !isBlocked(r, blocked) {
		pl.RW = append(pl.RW, r)
	}
	// GH2b: the machine's own gh login (~/.config/gh), read-only when present and not owner-blocked,
	// so host workers use the machine's own GitHub login first even when ~ is not granted.
	if ghCfg := filepath.Join(home(), ".config", "gh"); !isBlocked(ghCfg, blocked) {
		if r, err := filepath.EvalSymlinks(ghCfg); err == nil && !isBlocked(r, blocked) {
			pl.link(ghCfg, r)
			pl.RO = append(pl.RO, r)
		}
	}
	pl.RO = append(pl.RO, systemRO()...)
	h := home()
	// (A copy: Progs may share its array with the job's argv.)
	for _, p := range append(append([]string{}, j.Progs...), "node") {
		for _, r := range runtimeRoots(p) {
			// Never a program's folder that is the home itself, or above it.
			if !within(h, r) {
				pl.RuntimeRO = append(pl.RuntimeRO, r)
			}
		}
		// NAT-HOST5: the links that lead there (only the links, not the rest of ~/.local/bin), never one inside a
		// blocked folder (a link's target stays masked when it is blocked: a link grants nothing).
		if rs := runtimeRoots(p); len(rs) > 0 {
			for _, l := range progLinkChain(p) {
				if isBlocked(l[0], blocked) {
					break
				}
				if pl.ProgLinks == nil {
					pl.ProgLinks = map[string]string{}
				}
				pl.ProgLinks[l[0]] = l[1]
			}
		}
	}
	pl.RuntimeRO = append(pl.RuntimeRO, pl.Exe)
	// The harnesses Kriya installed (read-only; its OpenCode cache read-write through j.RW).
	if _, err := os.Stat(harnessPrefix()); err == nil {
		pl.RuntimeRO = append(pl.RuntimeRO, harnessPrefix())
	}
	rt := append([]string{j.State}, j.RW...)
	// The code graph's home (gortex.go), read-write: the worker's `kriya-host gortex-mcp` reaches the daemon's socket
	// there and leaves its want / tool-list files.
	if st, err := os.Stat(gortexHome()); err == nil && st.IsDir() {
		rt = append(rt, gortexHome())
	}
	pl.Runtime = dedupe(rt)
	pl.RW, pl.RO, pl.RuntimeRO = dedupe(pl.RW), dedupe(pl.RO), dedupe(pl.RuntimeRO)
	pl.ABI = landlockABI()
	return pl, nil
}

// dockerSocket: the Docker daemon's socket on this machine (its real path), or "": DOCKER_HOST's unix socket, else
// the usual places (dockerSockets).
func dockerSocket() string {
	var cand []string
	if v, ok := strings.CutPrefix(os.Getenv("DOCKER_HOST"), "unix://"); ok {
		cand = append(cand, v)
	}
	cand = append(cand, "/var/run/docker.sock", "/run/docker.sock")
	if x := os.Getenv("XDG_RUNTIME_DIR"); x != "" {
		cand = append(cand, filepath.Join(x, "docker.sock"))
	}
	cand = append(cand, expandAll(dockerSockets)...)
	for _, c := range cand {
		if r, err := filepath.EvalSymlinks(c); err == nil {
			if st, err := os.Stat(r); err == nil && !st.IsDir() {
				return r
			}
		}
	}
	return ""
}

// dockerSockets: where a Docker daemon's socket usually is in the home: Docker Desktop, Colima (Kriya's own Colima on
// a Mac: ~/Kriya/engine), OrbStack.
var dockerSockets = []string{"~/.docker/run/docker.sock", "~/.colima/default/docker.sock", "~/Kriya/engine/colima/default/docker.sock", "~/.orbstack/run/docker.sock"}

// startDockerBridge: for Landlock (which can't hide other path sockets from a job allowed unix sockets), the
// daemon's socket as a TCP port on 127.0.0.1, outside the sandbox; only this user's connections are passed on.
func startDockerBridge(pl *guardPlan) (net.Listener, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				if uid, ok := loopbackPeerUID(c); !ok || uid != os.Getuid() {
					guardLog(pl.Log, map[string]any{"event": "denied", "kind": "network", "host": "docker bridge: a connection from another user"})
					return
				}
				d, err := net.Dial("unix", pl.DockerSock)
				if err != nil {
					return
				}
				defer d.Close()
				done := make(chan struct{}, 2)
				go func() { _, _ = io.Copy(d, c); done <- struct{}{} }()
				go func() { _, _ = io.Copy(c, d); done <- struct{}{} }()
				<-done
			}(c)
		}
	}()
	return ln, nil
}

// guardWrap: argv run inside the guard (or as it was: no policy, or the owner chose unguarded). It writes the plan
// where the job can't change it. env gets the variables the guard sets (TMPDIR).
func guardWrap(c *Config, pol *GuardPolicy, j guardJob, argv, env []string) ([]string, []string, error) {
	if pol == nil {
		return argv, env, nil
	}
	plan := filepath.Join(stateRoot(), j.Job+".guard.json")
	if pol.Mode == "unguarded" {
		_ = os.Remove(plan)
		guardLog(filepath.Join(stateRoot(), j.Job+".guard.log"), map[string]any{"event": "unguarded", "why": "the machine's owner chose to run host workers here unguarded"})
		return argv, env, nil
	}
	g := guardInfo()
	if !g.Available {
		return nil, nil, fmt.Errorf("the guard is unavailable on this machine (%s): its owner can choose \"Run unguarded\" for it in Settings → Devices → Machines", g.Reason)
	}
	pl, err := resolveGuard(c, pol, j, g.Backend)
	if err != nil {
		return nil, nil, err
	}
	if err := writeJSONFile(plan, pl); err != nil {
		return nil, nil, err
	}
	return append([]string{exePath(), "guard", plan, "--"}, argv...), env, nil
}

// ---------------------------------------------------------------- the guard process

var guardLogMu sync.Mutex

// reDenied: a line of the job's output that says the guard (or file permissions) refused a file.
var reDenied = regexp.MustCompile(`(?i)(permission denied|operation not permitted|read-only file system|\bEACCES\b|\bEPERM\b|\bEROFS\b|sandbox.*deny)`)

// guardLog appends one event (JSON) to the job's guard log; at most ~1 MB is kept.
func guardLog(p string, ev map[string]any) {
	if p == "" {
		return
	}
	ev["at"] = time.Now().UTC().Format(time.RFC3339)
	b, _ := json.Marshal(ev)
	guardLogMu.Lock()
	defer guardLogMu.Unlock()
	if st, err := os.Stat(p); err == nil && st.Size() > 1<<20 {
		_ = os.Rename(p, p+".1")
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(b, '\n'))
}

// cmdGuard: kriya-host guard PLAN -- PROGRAM ARGS…: run PROGRAM sandboxed by PLAN; exit with its code.
func cmdGuard(args []string) {
	if len(args) < 3 || args[1] != "--" {
		fail("guard <plan> -- <program> [args…]")
	}
	b, err := os.ReadFile(args[0])
	if err != nil {
		fail("guard: %v", err)
	}
	var pl guardPlan
	if err := json.Unmarshal(b, &pl); err != nil {
		fail("guard: %v", err)
	}
	pl.path, _ = filepath.Abs(args[0])
	code, err := runGuarded(&pl, args[2:], os.Environ())
	if err != nil {
		guardLog(pl.Log, map[string]any{"event": "error", "error": err.Error()})
		fmt.Fprintln(os.Stderr, "kriya-host guard:", err)
		os.Exit(126)
	}
	os.Exit(code)
}

// runGuarded: the Docker bridge (Landlock), the sandboxed child, its exit code.
func runGuarded(pl *guardPlan, argv, env []string) (int, error) {
	env = append(withoutEnv(withoutEnv(env, "TMPDIR"), "TMP"), "TMPDIR="+pl.Tmp, "TMP="+pl.Tmp, "KRIYA_GUARD="+pl.Backend)
	if pl.Docker && pl.DockerSock != "" {
		env = withoutEnv(withoutEnv(env, "DOCKER_HOST"), "KRIYA_GUARD_DOCKER_PORT")
		if pl.Backend == "landlock" {
			ln, err := startDockerBridge(pl)
			if err != nil {
				return 0, err
			}
			defer ln.Close()
			p := strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)
			env = append(env, "DOCKER_HOST=tcp://127.0.0.1:"+p, "KRIYA_GUARD_DOCKER_PORT="+p)
		} else {
			env = append(env, "DOCKER_HOST=unix://"+pl.DockerSock)
		}
	}
	// GH2: the GitHub sign-in's helper, gh wrapper and broker (gitcred.go); nothing when the server didn't ask.
	if pl.Github != nil && pl.Github.Kriya {
		bin := filepath.Join(filepath.Dir(pl.Tmp), "kriya-bin")
		addr, key := "", ""
		if b, err := startGitCredBroker(pl); err == nil {
			defer b.Close()
			addr, key = b.addr(), b.key
			b.setHelpers(gitCredHelpers(pl.Exe))
		} else {
			guardLog(pl.Log, map[string]any{"event": "github.credential", "ok": false, "why": err.Error()})
		}
		if err := ghWrapperDir(bin, pl.Exe); err == nil {
			env = gitCredJobEnv(env, pl.Exe, addr, key, bin)
		}
	}
	cmd, err := guardCommand(pl, argv, env)
	if err != nil {
		return 0, err
	}
	cmd.Stdin, cmd.Stdout = os.Stdin, os.Stdout
	// Its stderr goes on as is, and is read for denials (EACCES, EPERM, EROFS) on the way.
	pr, pw, err := os.Pipe()
	if err != nil {
		return 0, err
	}
	cmd.Stderr = pw
	done := make(chan struct{})
	go func() {
		defer close(done)
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		n := 0
		for sc.Scan() {
			line := sc.Text()
			fmt.Fprintln(os.Stderr, line)
			if n < 200 && (reDenied.MatchString(line) || mentionsBlocked(line, pl.Blocked)) {
				n++
				guardLog(pl.Log, map[string]any{"event": "denied", "kind": "file", "line": trimLine(line)})
			}
		}
	}()
	guardLog(pl.Log, map[string]any{"event": "start", "backend": pl.Backend, "allowAll": pl.AllowAll, "rw": pl.RW, "docker": pl.Docker})
	if err := cmd.Start(); err != nil {
		pw.Close()
		return 0, err
	}
	pw.Close()
	// Signals (tmux kill, the supervisor's kill) reach the sandbox.
	sig := make(chan os.Signal, 4)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		for s := range sig {
			_ = cmd.Process.Signal(s)
		}
	}()
	werr := cmd.Wait()
	<-done
	if werr != nil {
		var ee *exec.ExitError
		if errors.As(werr, &ee) {
			return ee.ExitCode(), nil
		}
		return 0, werr
	}
	return 0, nil
}

// mentionsBlocked: an error line about a blocked path ("No such file" too: Landlock hides a blocked folder's names,
// so a glob like ~/.ssh/id_* fails that way).
func mentionsBlocked(line string, blocked []string) bool {
	if !strings.Contains(line, "No such file") && !strings.Contains(line, "cannot access") && !strings.Contains(line, "can't") {
		return false
	}
	for _, b := range blocked {
		if strings.Contains(line, b+"/") || strings.HasSuffix(strings.TrimSpace(line), b) || strings.Contains(line, b+"'") || strings.Contains(line, b+":") {
			return true
		}
	}
	return false
}

func trimLine(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 300 {
		s = s[:300] + "…"
	}
	return s
}

// GuardInfo: whether this machine can guard its host workers and how (in its caps).
type GuardInfo struct {
	Available bool   `json:"available"`
	Backend   string `json:"backend,omitempty"` // bwrap | landlock | seatbelt
	Reason    string `json:"reason,omitempty"`  // why not (or why the fallback)
	Hint      string `json:"hint,omitempty"`    // how to get the better backend (install guidance)
	// Always true: the guard no longer limits the network (9 Dec 2026); an older server reads false as "can't limit
	// it" and refused a machine set to the model-only network.
	Network bool     `json:"network"`
	ABI     int      `json:"landlockAbi,omitempty"`
	Bwrap   string   `json:"bwrap,omitempty"` // found | usable | blocked | missing
	WSL     bool     `json:"wsl,omitempty"`
	Blocked []string `json:"blocked,omitempty"` // the always-blocked list here
}

var guardInfoCache struct {
	sync.Mutex
	at time.Time
	g  GuardInfo
}

// guardInfo: probed every 10 minutes (a bwrap probe costs a process).
func guardInfo() GuardInfo {
	guardInfoCache.Lock()
	defer guardInfoCache.Unlock()
	if time.Since(guardInfoCache.at) < 10*time.Minute && !guardInfoCache.at.IsZero() {
		return guardInfoCache.g
	}
	g := probeGuard()
	g.Network = true
	h := home()
	for _, b := range alwaysBlocked() {
		if within(b, h) && b != h {
			b = "~" + strings.TrimPrefix(b, h)
		}
		g.Blocked = append(g.Blocked, b)
	}
	guardInfoCache.g, guardInfoCache.at = g, time.Now()
	return g
}

func removeFile(p string) error { return os.Remove(p) }

// runChildExit runs argv with this process's stdio and environment and exits with its code.
func runChildExit(argv []string) {
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	sig := make(chan os.Signal, 4)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	if err := cmd.Start(); err != nil {
		fail("%s: %v", argv[0], err)
	}
	go func() {
		for s := range sig {
			_ = cmd.Process.Signal(s)
		}
	}()
	if err := cmd.Wait(); err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			os.Exit(ee.ExitCode())
		}
		fail("%v", err)
	}
	os.Exit(0)
}

// opGuardLog: the last events of a job's guard log (start, denied file or network access, errors), newest last.
func opGuardLog(a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	n := 100
	if x, ok := a["lines"].(float64); ok && x > 0 && x <= 1000 {
		n = int(x)
	}
	events := []any{}
	for _, l := range strings.Split(tailLines(filepath.Join(stateRoot(), job+".guard.log"), n), "\n") {
		var ev map[string]any
		if json.Unmarshal([]byte(l), &ev) == nil {
			events = append(events, ev)
		}
	}
	return map[string]any{"events": events}, nil
}
