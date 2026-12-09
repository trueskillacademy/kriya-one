package main

// The jail's rules (SEC1): docker/jail/policy.json (root's, in the image) plus what the server sets per session in
// the environment (KRIYA_JAIL_RW, KRIYA_JAIL_PASS_ENV). Everything here is plain data and path arithmetic, so it is
// tested without Landlock (policy_test.go).

import (
	"encoding/json"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"syscall"
)

const defaultPolicyFile = "/opt/upa/jail/policy.json"

// Policy: the file's shape. Paths may use ${HOME} and ${UPA_HOME}.
type Policy struct {
	// Folders (or files) the jail can't see at all, wherever they are (also inside a read-write folder).
	Hide []string `json:"hide"`
	// Read-only roots (normally "/": everything not hidden is readable).
	ReadOnly []string `json:"readOnly"`
	// Read-write roots for every session; the session's own come from KRIYA_JAIL_RW. SB1 (0.4.16): "/", the whole
	// container (file permissions still apply), minus the hidden and the write-protected paths.
	ReadWrite []string `json:"readWrite"`
	// SB1: readable, never written, even inside a read-write folder: what runs outside the jail (the engines'
	// programs, shell start files), the assistant's own instructions and skills, Kriya's trash.
	Protect []string `json:"protect"`
	// SB1: why each hidden or protected path is (the policy's own spelling of the path → plain words), for the
	// line a refusal gets ("writing to X was blocked: it's protected (<why>)").
	Why map[string]string `json:"why"`
	// SB1: where packages go for a jailed command (npm -g, pip --user): its own folder, as the engines' are protected.
	Packages string `json:"packages"`
	// Folders an engine's shell writes for itself inside a hidden folder (Claude Code's shell snapshots, written and
	// sourced by the jailed shell only): read-write although hidden around them; real folders only, never links.
	EngineScratch []string `json:"engineScratch"`
	Env           struct {
		Drop        []string `json:"drop"`
		DropPrefix  []string `json:"dropPrefix"`
		DropPattern string   `json:"dropPattern"`
		Keep        []string `json:"keep"`
	} `json:"env"`
	Net struct {
		Mode  string   `json:"mode"` // allowlist (default) | full
		Hosts []string `json:"hosts"`
		// Loopback ports a jailed command may never reach through the proxy (the panel, its canvas, the API).
		DenyLocalPorts []int `json:"denyLocalPorts"`
	} `json:"net"`
	// The canary credentials file; its folder is hidden unless the marker next to it says it's ours.
	Canary       string `json:"canary"`
	CanaryMarker string `json:"canaryMarker"`
}

// Plan: the policy resolved for this process (paths expanded, env applied).
type Plan struct {
	Hide    []string
	Protect []string
	Whys    []whyRule
	RO      []string
	RW      []string
	Scratch []string
	// 0.4.17: the Claude Code homes the server granted (KRIYA_JAIL_ENGINE_HOME): read-write minus the ${CLAUDE_HOME}
	// entries of the hidden and protected lists, although hidden as a whole (or inside a hidden folder) otherwise.
	Homes    []string
	Net      string // allowlist | full
	Hosts    []string
	DenyPort map[int]bool
	Canary   string
}

func loadPolicy(env map[string]string) (*Policy, error) {
	f := env["KRIYA_JAIL_POLICY"]
	if f == "" {
		f = defaultPolicyFile
	}
	b, err := os.ReadFile(f)
	if err != nil {
		return nil, err
	}
	var p Policy
	if err := json.Unmarshal(b, &p); err != nil {
		return nil, err
	}
	return &p, nil
}

// homes: the home folder as the environment says and as the passwd file says (hidden folders are hidden under both:
// a command can't dodge a rule by running with another HOME).
func homes(env map[string]string) []string {
	var hs []string
	if h := env["HOME"]; h != "" {
		hs = append(hs, filepath.Clean(h))
	}
	if u, err := user.Current(); err == nil && u.HomeDir != "" {
		hs = append(hs, filepath.Clean(u.HomeDir))
	}
	return uniq(hs)
}

func expand(p string, env map[string]string, home string) string {
	uh := env["UPA_HOME"]
	if uh == "" {
		uh = "/agent"
	}
	p = strings.ReplaceAll(p, "${HOME}", home)
	p = strings.ReplaceAll(p, "${UPA_HOME}", uh)
	p = strings.ReplaceAll(p, "${UID}", strconv.Itoa(os.Getuid()))
	return filepath.Clean(p)
}

func expandAll(ps []string, env map[string]string) []string {
	var out []string
	for _, h := range homes(env) {
		for _, p := range ps {
			if p == "" {
				continue
			}
			if rest, ok := strings.CutPrefix(p, "${CLAUDE_HOME}"); ok {
				// Every Claude Code home: each home's ~/.claude and the ones the server granted (a session's claude-local).
				for _, c := range append([]string{filepath.Join(h, ".claude")}, engineHomes(env)...) {
					out = append(out, filepath.Clean(c+rest))
				}
				continue
			}
			out = append(out, expand(p, env, h))
		}
	}
	return uniq(out)
}

// engineHomes: the Claude Code homes whose plain data (memory, transcripts, todos, plans) the session's commands may
// use: KRIYA_JAIL_ENGINE_HOME, set by the server only for a session that keeps Claude Code's memory (the master; a
// worker has auto-memory off, DT3, and gets none). Only a real folder (no link) that is a home's .claude or a
// session's <UPA_HOME>/state/sessions/<name>/claude-local counts: anything else is ignored, never widened to. A
// nested jail can't widen what the outer one allows (Landlock only narrows), so a command setting it gains nothing.
func engineHomes(env map[string]string) []string {
	v := env["KRIYA_JAIL_ENGINE_HOME"]
	if v == "" {
		return nil
	}
	uh := env["UPA_HOME"]
	if uh == "" {
		uh = "/agent"
	}
	sessions := filepath.Join(filepath.Clean(uh), "state", "sessions")
	var out []string
	for _, g := range strings.Split(v, ":") {
		g = strings.TrimSpace(g)
		if g == "" || !filepath.IsAbs(g) {
			continue
		}
		g = filepath.Clean(g)
		ok := false
		switch filepath.Base(g) {
		case ".claude":
			ok = slices.Contains(homes(env), filepath.Dir(g))
		case "claude-local":
			ok = filepath.Dir(filepath.Dir(g)) == sessions
		}
		if !ok {
			continue
		}
		if fi, err := os.Lstat(g); err != nil || !fi.IsDir() {
			continue
		}
		if r, err := filepath.EvalSymlinks(g); err != nil || r != g {
			continue
		}
		out = append(out, g)
	}
	return uniq(out)
}

// resolvePlan: the policy plus the session's environment.
func resolvePlan(p *Policy, env map[string]string) *Plan {
	pl := &Plan{Net: p.Net.Mode, Hosts: p.Net.Hosts, DenyPort: map[int]bool{}}
	if pl.Net == "" {
		pl.Net = "allowlist"
	}
	if v := env["KRIYA_JAIL_NET"]; v == "full" || v == "allowlist" {
		pl.Net = v
	}
	if v := env["KRIYA_JAIL_HOSTS"]; v != "" {
		for _, h := range strings.Split(v, ",") {
			if h = cleanHost(h); h != "" {
				pl.Hosts = append(pl.Hosts, h)
			}
		}
	}
	// JAIL-NET (0.4.14): the server's list (the enabled services of Settings → Models & services, Settings → Security
	// & logins → Command jail → Extra hosts), read at every command, so a change applies to the next command.
	pl.Hosts = append(pl.Hosts, readNetFile(netFilePath(env))...)
	for _, port := range p.Net.DenyLocalPorts {
		pl.DenyPort[port] = true
	}
	for _, k := range []string{"UPA_PORT", "UPA_CANVAS_PORT"} {
		if n, err := strconv.Atoi(env[k]); err == nil && n > 0 {
			pl.DenyPort[n] = true
		}
	}
	hide := expandAll(p.Hide, env)
	// A granted Claude Code home is no longer hidden as a whole (only its ${CLAUDE_HOME} entries are).
	pl.Homes = engineHomes(env)
	hide = slices.DeleteFunc(hide, func(h string) bool { return slices.Contains(pl.Homes, h) })
	if p.Canary != "" {
		hs := homes(env)
		if len(hs) > 0 {
			pl.Canary = expand(p.Canary, env, hs[0])
		}
		// The canary's folder (~/.aws) is hidden like any credentials folder, unless our marker says it holds only
		// the canary (made by the entrypoint where there was no ~/.aws).
		marker := ""
		if p.CanaryMarker != "" && len(hs) > 0 {
			marker = expand(p.CanaryMarker, env, hs[0])
		}
		if marker == "" || !exists(marker) {
			hide = append(hide, filepath.Dir(pl.Canary))
		}
	}
	// Hidden folders through links: the real path too (Landlock grants what an open resolves to).
	var real []string
	for _, h := range hide {
		if r, err := filepath.EvalSymlinks(h); err == nil && r != h {
			real = append(real, r)
		}
	}
	pl.Hide = uniq(append(hide, real...))
	prot := expandAll(p.Protect, env)
	for _, h := range prot {
		if r, err := filepath.EvalSymlinks(h); err == nil && r != h {
			prot = append(prot, r)
		}
	}
	pl.Protect = uniq(prot)
	for k, why := range p.Why {
		for _, x := range expandAll([]string{k}, env) {
			pl.Whys = append(pl.Whys, whyRule{x, why})
		}
	}
	// Longest first: the most specific reason wins (~/.claude/shell-snapshots before ~/.claude).
	sort.SliceStable(pl.Whys, func(i, j int) bool { return len(pl.Whys[i].path) > len(pl.Whys[j].path) })
	pl.RO = expandAll(p.ReadOnly, env)
	rw := expandAll(p.ReadWrite, env)
	for _, d := range strings.Split(env["KRIYA_JAIL_RW"], ":") {
		if d = strings.TrimSpace(d); d != "" && filepath.IsAbs(d) {
			rw = append(rw, filepath.Clean(d))
		}
	}
	pl.RW = uniq(rw)
	// KRIYA_JAIL_OWN: a tool backend's own data folder (tool-data/<slug>), granted although tool-data is hidden;
	// set by the server only (a nested jail can't widen what the outer one allows).
	scratch := expandAll(p.EngineScratch, env)
	for _, d := range strings.Split(env["KRIYA_JAIL_OWN"], ":") {
		if d = strings.TrimSpace(d); d != "" && filepath.IsAbs(d) {
			scratch = append(scratch, filepath.Clean(d))
		}
	}
	for _, d := range scratch {
		if fi, err := os.Lstat(d); err == nil && fi.IsDir() {
			if r, err := filepath.EvalSymlinks(d); err == nil && r == d {
				pl.Scratch = append(pl.Scratch, d)
			}
		}
	}
	return pl
}

type whyRule struct{ path, why string }

// why: the plain-words reason a path is hidden or protected ("" when it isn't, or the policy gives none).
func (pl *Plan) why(p string) string {
	p = filepath.Clean(p)
	if !isHidden(p, pl.Hide) && !isHidden(p, pl.Protect) {
		return ""
	}
	for _, w := range pl.Whys {
		if within(p, w.path) {
			return w.why
		}
	}
	return "Kriya keeps it from commands"
}

func exists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

func uniq(xs []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, x := range xs {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	return out
}

// within: p is b or inside it.
func within(p, b string) bool {
	if b == "/" {
		return true
	}
	return p == b || strings.HasPrefix(p, b+"/")
}

func isHidden(p string, hide []string) bool {
	for _, h := range hide {
		if within(p, h) {
			return true
		}
	}
	return false
}

// carve: the paths to grant for "p, minus the hidden ones": p itself when nothing hidden is inside it, else each of
// its children carved in turn (the folder that holds a hidden one gets no rule of its own, so it can't be listed).
// Links are followed (a link to a hidden folder grants nothing); each real folder is visited once.
func carve(p string, hide []string) []string {
	return carveSeen(p, hide, "", map[string]bool{})
}

// carveWithin: carve, granting nothing whose real path is outside bound (a granted Claude Code home inside the hidden
// state folder: a link in it out to the state's tokens grants nothing).
func carveWithin(p string, hide []string, bound string) []string {
	return carveSeen(p, hide, bound, map[string]bool{})
}

func carveSeen(p string, hide []string, bound string, seen map[string]bool) []string {
	r, err := filepath.EvalSymlinks(p)
	if err != nil || isHidden(p, hide) || isHidden(r, hide) || seen[r] || (bound != "" && !within(r, bound)) {
		return nil
	}
	seen[r] = true
	inner := false
	for _, h := range hide {
		if within(h, r) && h != r {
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
		out = append(out, carveSeen(filepath.Join(r, e.Name()), hide, bound, seen)...)
	}
	return out
}

// ---------------------------------------------------------------- env

var defaultSecretName = regexp.MustCompile(`(?i)(TOKEN|SECRET|PASSW|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH|COOKIE|_KEY$|^KEY$)`)

// scrubEnv: the environment a jailed command gets: secret-looking names and the policy's list dropped (unless the
// server passes a name on with KRIYA_JAIL_PASS_ENV), the jail's own settings kept so a nested start resolves the same.
func scrubEnv(environ []string, p *Policy) []string {
	pattern := defaultSecretName
	if p.Env.DropPattern != "" {
		if re, err := regexp.Compile(p.Env.DropPattern); err == nil {
			pattern = re
		}
	}
	drop := map[string]bool{}
	for _, k := range p.Env.Drop {
		drop[k] = true
	}
	keep := map[string]bool{}
	for _, k := range p.Env.Keep {
		keep[k] = true
	}
	for _, kv := range environ {
		if v, ok := strings.CutPrefix(kv, "KRIYA_JAIL_PASS_ENV="); ok {
			for _, k := range strings.Split(v, ",") {
				if k = strings.TrimSpace(k); k != "" && !drop[k] {
					keep[k] = true
				}
			}
		}
	}
	var out []string
	for _, kv := range environ {
		k, _, _ := strings.Cut(kv, "=")
		if drop[k] {
			continue
		}
		if !keep[k] {
			pre := false
			for _, x := range p.Env.DropPrefix {
				if strings.HasPrefix(k, x) {
					pre = true
				}
			}
			if pre || pattern.MatchString(k) {
				continue
			}
		}
		out = append(out, kv)
	}
	sort.Strings(out)
	return out
}

func envMap(environ []string) map[string]string {
	m := map[string]string{}
	for _, kv := range environ {
		k, v, _ := strings.Cut(kv, "=")
		m[k] = v
	}
	return m
}

// hostAllowed: "api.anthropic.com" exact, "*.npmjs.org" for the domain and anything under it; host:port with the
// port 443 or 80 (anything else must be listed with its port).
func hostAllowed(hostport string, hosts []string) bool {
	h, port, ok := strings.Cut(strings.ToLower(hostport), ":")
	if !ok {
		port = "443"
	}
	if strings.Contains(h, "]") || strings.Count(hostport, ":") > 1 {
		return false // IPv6 literals: never on the list
	}
	for _, a := range hosts {
		a = strings.ToLower(strings.TrimSpace(a))
		ah, ap, hasPort := strings.Cut(a, ":")
		if hasPort {
			if ap != port {
				continue
			}
		} else if port != "443" && port != "80" {
			continue
		}
		if d, ok := strings.CutPrefix(ah, "*."); ok {
			if h == d || strings.HasSuffix(h, "."+d) {
				return true
			}
		} else if h == ah {
			return true
		}
	}
	return false
}

// netFilePath: the server's allow-list file (KRIYA_JAIL_NET_FILE, set by the server; else <UPA_HOME>/state/jail-net.json).
func netFilePath(env map[string]string) string {
	if f := env["KRIYA_JAIL_NET_FILE"]; f != "" {
		return f
	}
	if h := env["UPA_HOME"]; h != "" {
		return filepath.Join(h, "state", "jail-net.json")
	}
	return ""
}

// netFileTrusted: the server user's file, not the jailed user's own and not writable by others (a command, or the
// engine around it, can't add a host by writing one). state/ is sticky, so the agent user can't replace it either.
var netFileTrusted = func(fi os.FileInfo) bool {
	st, ok := fi.Sys().(*syscall.Stat_t)
	return ok && fi.Mode().IsRegular() && fi.Mode().Perm()&0o022 == 0 && int(st.Uid) != os.Getuid()
}

// readNetFile: {"version":1,"hosts":["192.168.1.50:8000","host.docker.internal:8150","*.example.com"]}; nothing
// when it is missing, broken, too big or not the server's.
func readNetFile(f string) []string {
	if f == "" {
		return nil
	}
	h, err := os.Open(f)
	if err != nil {
		return nil
	}
	defer h.Close()
	fi, err := h.Stat()
	if err != nil || fi.Size() > 64<<10 || !netFileTrusted(fi) {
		return nil
	}
	var nf struct {
		Hosts []string `json:"hosts"`
	}
	if json.NewDecoder(h).Decode(&nf) != nil {
		return nil
	}
	out := []string{}
	for _, x := range nf.Hosts {
		if x = cleanHost(x); x != "" && len(out) < 500 {
			out = append(out, x)
		}
	}
	return out
}

// cleanHost: a list entry as host, host:port, *.domain or an IPv4 address with or without its port; "" for anything
// else (a URL, a path, spaces, IPv6).
func cleanHost(x string) string {
	x = strings.ToLower(strings.TrimSpace(x))
	if x == "" || len(x) > 260 || strings.ContainsAny(x, "/[]@ \t?#") || strings.Count(x, ":") > 1 {
		return ""
	}
	return x
}
