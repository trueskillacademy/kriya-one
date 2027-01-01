// kriya-host: joins this machine to a Kriya install and keeps an outward connection to it, so Kriya's agents can run
// host workers here: Claude Code in tmux (Linux, macOS) or in a pseudo-console (Windows), and task jobs (a fixed
// script, no AI session). No inbound port, no ssh. See docs/HOST.md in the Kriya repository.
//
//	kriya-host join [URL] CODE [--name desk] [--root ~/kriya-jobs] [--claude PATH] [--no-start]
//	                            (or --url URL --code CODE; URL also from $KRIYA_URL); then starts the service
//	kriya-host run              connect and serve (what the user service runs)
//	kriya-host start            install (or update) and start the login service (systemd --user, launchd, a Windows
//	                            logon task); install-service is the same
//	kriya-host stop             stop the service (it stays installed)
//	kriya-host status           this machine's settings, the service's state and what it reports
//	kriya-host uninstall        stop and remove the service and ~/.kriya-host (the machine key)
//	kriya-host hook stop|statusline   Claude Code hooks of a job (internal)
//	kriya-host jobd <job>       a job's supervisor, without tmux (internal; jobd.go)
//	kriya-host gortex-mcp       the code graph's MCP server for a host worker (stdio; gortex_mcp.go)
//	kriya-host phone-bridge install|run|status|uninstall   the user's Android phone over Wireless debugging (phonebridge.go)
//	kriya-host launchpad status|heal|on|off   the autoheal of a launchpad that runs on this machine (lpheal.go)
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"math/rand"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

var version = "dev"

// Config is ~/.kriya-host/config.json (0600): the machine key lives only here.
type Config struct {
	URL     string `json:"url"`
	Machine string `json:"machine"`
	Label   string `json:"label"`
	Key     string `json:"key"`
	Root    string `json:"root"`
	Claude  string `json:"claude,omitempty"`
	// The Claude token file for the jobs (claudetoken.go); empty: $KRIYA_HOST_CLAUDE_TOKEN_FILE or the default.
	ClaudeTokenFile string `json:"claudeTokenFile,omitempty"`
	Revoked         bool   `json:"revoked,omitempty"`
	// The launchpad autoheal on this machine (lpheal.go); on unless "off".
	LaunchpadHeal *HealConfig `json:"launchpadHeal,omitempty"`
	// The login service's name when not kriya-host ($KRIYA_HOST_UNIT at join; service.go).
	Unit string `json:"unit,omitempty"`
	// The presenter read by this machine (clicker.go; join --clicker / --clicker-only, kriya-host clicker learn).
	Clicker *ClickerConfig `json:"clicker,omitempty"`
	// HW-CAP: optional per-machine worker scope limits (limits.go); nil = liberal defaults (TasksMax=4096, MemoryMax=off).
	Limits *JobLimits `json:"limits,omitempty"`
	// REMOTENATIVE1: only apps made in Kriya are put here (macapp.go); no jobs, desktop or phone.
	AppsOnly bool `json:"appsOnly,omitempty"`
}

func home() string {
	h, err := os.UserHomeDir()
	if err != nil {
		return "."
	}
	return h
}

// baseDir: ~/.kriya-host, or $KRIYA_HOST_HOME (a second, isolated kriya-host beside the machine's own: tests).
func baseDir() string {
	if d := os.Getenv("KRIYA_HOST_HOME"); d != "" {
		if a, err := filepath.Abs(expand(d)); err == nil {
			return a
		}
		return d
	}
	return filepath.Join(home(), ".kriya-host")
}
func cfgPath() string   { return filepath.Join(baseDir(), "config.json") }
func stateRoot() string { return filepath.Join(baseDir(), "jobs") }

func loadConfig() (*Config, error) {
	b, err := os.ReadFile(cfgPath())
	if err != nil {
		return nil, fmt.Errorf("not joined yet (%s missing): run kriya-host join, or the install command from Kriya → Settings → Machines", cfgPath())
	}
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("%s: %v", cfgPath(), err)
	}
	return &c, nil
}

// testConfigWriteOK (HT1): under `go test`, a config.json is written only inside os.TempDir(). A host worker's
// tests inherit its KRIYA_HOST_HOME, the machine's live folder; a test that forgets to set its own must fail, not
// overwrite the live config (11 Dec 2026: url and key emptied, root=/tmp/TestOpLimitsPersistsConfig…).
func testConfigWriteOK(path string) error {
	if !testing.Testing() {
		return nil
	}
	inside := func(dir, p string) bool {
		r, err := filepath.Rel(dir, p)
		return err == nil && r != ".." && !strings.HasPrefix(r, ".."+string(filepath.Separator)) && !filepath.IsAbs(r)
	}
	tmp, _ := filepath.Abs(os.TempDir())
	p, _ := filepath.Abs(path)
	if inside(tmp, p) {
		return nil
	}
	// /tmp → /private/tmp on macOS and the like: compare the resolved folders too.
	rt, err1 := filepath.EvalSymlinks(tmp)
	rp, err2 := filepath.EvalSymlinks(filepath.Dir(p))
	if err1 == nil && err2 == nil && inside(rt, filepath.Join(rp, filepath.Base(p))) {
		return nil
	}
	return fmt.Errorf("go test: refusing to write %s outside the temp dir %s (set KRIYA_HOST_HOME to a t.TempDir())", p, tmp)
}

func saveConfig(c *Config) error {
	if err := testConfigWriteOK(cfgPath()); err != nil {
		return err
	}
	if err := os.MkdirAll(baseDir(), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	tmp := cfgPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, cfgPath())
}

func expand(p string) string {
	if p == "~" {
		return home()
	}
	if strings.HasPrefix(p, "~/") || (runtime.GOOS == "windows" && strings.HasPrefix(p, `~\`)) {
		return filepath.Join(home(), p[2:])
	}
	return p
}

// PATH for the service and the jobs: the user's usual tool folders first (a user service starts with a bare PATH).
func setPath() {
	h := home()
	extra := []string{filepath.Join(h, ".local", "bin"), filepath.Join(h, "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"}
	if runtime.GOOS == "windows" {
		return
	}
	cur := strings.Split(os.Getenv("PATH"), ":")
	seen := map[string]bool{}
	out := []string{}
	for _, p := range append(extra, cur...) {
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	os.Setenv("PATH", strings.Join(out, ":"))
}

func fail(f string, a ...any) {
	fmt.Fprintf(os.Stderr, "kriya-host: "+f+"\n", a...)
	os.Exit(1)
}

func main() {
	// GH2: the job's `gh` (a link to kriya-host, gitcred.go): GitHub CLI with Kriya's sign-in.
	if filepath.Base(os.Args[0]) == ghWrapName {
		cmdGhWrapper(os.Args[1:])
		return
	}
	setPath()
	if len(os.Args) < 2 {
		fmt.Println("usage: kriya-host join|start|stop|status|uninstall|run|phone-bridge|desktop|launchpad|version")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "join":
		cmdJoin(os.Args[2:])
	case "run":
		applyRunEnv(os.Args[2:])
		cmdRun()
	case "start", "install-service": // install (or update) the login service and (re)start it
		if err := installService(hasFlag(os.Args[2:], "--replace")); err != nil {
			fail("%v", err)
		}
	case "stop":
		if err := stopService(); err != nil {
			fail("%v", err)
		}
	case "uninstall":
		cmdUninstall(os.Args[2:])
	case "status":
		cmdStatus()
	case "here": // macapp.go: this is the computer Kriya's page is on
		cmdHere(os.Args[2:])
	case "hook":
		cmdHook(os.Args[2:])
	case "jobd":
		cmdJobd(os.Args[2:])
	case "gortex-mcp": // gortex_mcp.go: the code graph's MCP proxy (a worker's MCP server)
		cmdGortexMCP(os.Args[2:])
	case "claude-exec":
		cmdClaudeExec(os.Args[2:])
	case "git-credential": // gitcred.go: git's credential helper in a host worker (GH2)
		cmdGitCredential(os.Args[2:])
	case "guard": // sandbox.go: run a job inside the guard (HS1)
		cmdGuard(os.Args[2:])
	case "guard-inner": // sandbox_linux.go: Landlock + seccomp on itself, then the job
		cmdGuardInner(os.Args[2:])
	case "phone-bridge":
		cmdPhoneBridge(os.Args[2:])
	case "desktop":
		cmdDesktop(os.Args[2:])
	case "clicker": // clicker.go: the presenter, read here and streamed to Kriya
		cmdClicker(os.Args[2:])
	case "launchpad": // lpheal.go: the launchpad autoheal
		cmdLaunchpad(os.Args[2:])
	case "version", "--version":
		fmt.Println(version)
	default:
		fail("unknown command %q", os.Args[1])
	}
}

func cmdJoin(args []string) {
	fs := flag.NewFlagSet("join", flag.ExitOnError)
	url := fs.String("url", "", "Kriya's address (https://…)")
	code := fs.String("code", "", "the join code from Settings → Machines → Add machine")
	name := fs.String("name", "", "this machine's id in Kriya (default: from the hostname)")
	root := fs.String("root", "~/kriya-jobs", "the only folder jobs may use on this machine")
	claude := fs.String("claude", "", "the Claude Code command to run (default: claude on PATH)")
	tokenFile := fs.String("claude-token-file", "", "a file with CLAUDE_CODE_OAUTH_TOKEN=… (from `claude setup-token`) for the jobs' Claude Code (default: ~/.config/claude-token.env when it exists)")
	noStart := fs.Bool("no-start", false, "only join: don't install and start the login service (kriya-host start does)")
	replace := fs.Bool("replace", false, "take over a login service of this name that belongs to another Kriya Host folder")
	clicker := fs.Bool("clicker", false, "read the presenter here and send its buttons to Kriya (then: kriya-host clicker learn)")
	clickerOnlyF := fs.Bool("clicker-only", false, "this machine only does the clicker: no jobs, desktop or phone (install.sh --clicker-only, or the kriya-clicker.tgz launcher)")
	appsOnlyF := fs.Bool("apps-only", false, "this Mac only gets the apps made in Kriya: no jobs, desktop or phone (the setup in Kriya's Mac program)")
	pos := parseInterspersed(fs, args)
	u, c, err := joinTarget(pos, *url, *code, os.Getenv("KRIYA_URL"))
	if err != nil {
		fail("%v", err)
	}
	*code = c
	// This machine joined to another Kriya already (several Kriya Ones on one machine) and no KRIYA_HOST_HOME or
	// KRIYA_HOST_UNIT given: this join gets a Kriya Host of its own instead of replacing that one's key and service.
	rootSet := false
	fs.Visit(func(f *flag.Flag) { rootSet = rootSet || f.Name == "root" })
	if slug := joinInstance(u); slug != "" {
		h := filepath.Join(home(), ".kriya-host-"+slug)
		os.Setenv("KRIYA_HOST_HOME", h)
		os.Setenv("KRIYA_HOST_UNIT", "kriya-host-"+slug)
		if os.Getenv("KRIYA_HOST_LAUNCHPAD_HEAL") == "" {
			os.Setenv("KRIYA_HOST_LAUNCHPAD_HEAL", "off") // the first one heals the launchpad, if any
		}
		if !rootSet {
			*root = "~/kriya-jobs-" + slug // its jobs apart from the other Kriya's
		}
		fmt.Printf("This machine is joined to %s already: %s gets a Kriya Host of its own, in %s (service kriya-host-%s).\n", previousURL(), u, h, slug)
		fmt.Printf("Later commands for it need: KRIYA_HOST_HOME=%s KRIYA_HOST_UNIT=kriya-host-%s kriya-host status|stop|uninstall\n", h, slug)
	}
	// NAT-SEC5: not the Kriya Host this job runs under (an inherited KRIYA_HOST_HOME), before the join code is spent.
	if err := refuseOwnJobHost("joining"); err != nil {
		fail("not joining: %v", err)
	}
	// HOST-UPD2: nor over a Kriya Host joined to another Kriya, in a job or not, before the join code is spent.
	if err := refuseOtherJoin(u); err != nil {
		fail("not joining: %v", err)
	}
	// The service this join starts must be free or this folder's own: checked before the join code is spent.
	if !*noStart && !*replace {
		if err := foreignService("start"); err != nil {
			fail("not joining: %v", err)
		}
	}
	r := expand(*root)
	if !filepath.IsAbs(r) {
		fail("--root must be an absolute path (or ~/…)")
	}
	if err := os.MkdirAll(r, 0o755); err != nil {
		fail("can't create %s: %v", r, err)
	}
	cfg := &Config{URL: u, Root: r, Claude: expand(*claude), ClaudeTokenFile: expand(*tokenFile), AppsOnly: *appsOnlyF}
	if *clicker || *clickerOnlyF {
		cfg.Clicker = &ClickerConfig{Enabled: true, Only: *clickerOnlyF}
		if old, err := loadConfig(); err == nil && old.Clicker != nil {
			cfg.Clicker.Devices = old.Clicker.Devices // joining again keeps the learned presenter
		}
	}
	if _, err := readClaudeToken(cfg.ClaudeTokenFile); err != nil {
		fail("--claude-token-file: %v", err)
	}
	body, _ := json.Marshal(map[string]any{"code": *code, "name": *name, "info": info(cfg)})
	resp, err := httpClient(30*time.Second).Post(u+"/host/join", "application/json", strings.NewReader(string(body)))
	if err != nil {
		fail("can't reach %s: %v", u, err)
	}
	defer resp.Body.Close()
	var out struct {
		Error   string `json:"error"`
		Key     string `json:"key"`
		Machine struct {
			ID    string `json:"id"`
			Label string `json:"label"`
		} `json:"machine"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if resp.StatusCode != 200 || out.Key == "" {
		fail("joining failed: %s", firstNonEmpty(out.Error, resp.Status))
	}
	cfg.Machine, cfg.Label, cfg.Key = out.Machine.ID, out.Machine.Label, out.Key
	if n := serviceName(); os.Getenv("KRIYA_HOST_UNIT") != "" || n != defaultService {
		cfg.Unit = n // later commands find the same service without the env
	}
	if err := saveConfig(cfg); err != nil {
		fail("can't save %s: %v", cfgPath(), err)
	}
	fmt.Printf("Joined %s as %q (%s). Jobs may use %s only.\n", u, cfg.Machine, cfg.Label, r)
	if *noStart {
		fmt.Println("Start it with: kriya-host start")
		return
	}
	if err := installService(*replace); err != nil {
		fail("joined, but the service didn't start: %v (try again: kriya-host start)", err)
	}
}

// parseInterspersed: flags before, between and after the positional arguments (join URL CODE --name x).
func parseInterspersed(fs *flag.FlagSet, args []string) []string {
	var pos []string
	for {
		_ = fs.Parse(args)
		if fs.NArg() == 0 {
			return pos
		}
		pos = append(pos, fs.Arg(0))
		args = fs.Args()[1:]
	}
}

var joinCodeRe = regexp.MustCompile(`^[0-9A-Za-z]{4}(-[0-9A-Za-z]{4}){1,2}$`)

// joinTarget: Kriya's address and the join code from `join [URL] CODE` and/or --url/--code (the URL may also come from
// $KRIYA_URL). An address without a scheme gets https://.
func joinTarget(pos []string, urlFlag, codeFlag, envURL string) (string, string, error) {
	u, code := urlFlag, codeFlag
	for _, a := range pos {
		switch {
		case joinCodeRe.MatchString(a) && code == "":
			code = a
		case !joinCodeRe.MatchString(a) && u == "":
			u = a
		default:
			return "", "", fmt.Errorf("join: unexpected argument %q (usage: kriya-host join [URL] CODE [--name NAME])", a)
		}
	}
	if u == "" {
		u = envURL
	}
	if code == "" {
		return "", "", errors.New("join needs a join code (Settings → Machines → Add machine): kriya-host join URL CODE")
	}
	if u == "" {
		return "", "", errors.New("join needs Kriya's address: kriya-host join URL CODE (or --url, or $KRIYA_URL)")
	}
	if !strings.Contains(u, "://") {
		u = "https://" + u
	}
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		return "", "", fmt.Errorf("join: %q is not an http(s) address", u)
	}
	return strings.TrimRight(u, "/"), strings.ToUpper(strings.TrimSpace(code)), nil
}

// joinInstance: the name of a Kriya Host of its own for joining u ("localhost-8850", from u's host and port), when
// neither KRIYA_HOST_HOME nor KRIYA_HOST_UNIT is set and the default one (~/.kriya-host) is joined to another
// address, still valid; else "" (a first join, a re-join to the same address, or one the user placed).
func joinInstance(u string) string {
	if os.Getenv("KRIYA_HOST_HOME") != "" || os.Getenv("KRIYA_HOST_UNIT") != "" {
		return ""
	}
	old, err := loadConfig()
	if err != nil || old.URL == "" || old.Key == "" || old.Revoked || strings.TrimRight(old.URL, "/") == u {
		return ""
	}
	return urlSlug(u)
}

func previousURL() string {
	h := os.Getenv("KRIYA_HOST_HOME")
	os.Unsetenv("KRIYA_HOST_HOME")
	defer os.Setenv("KRIYA_HOST_HOME", h)
	if c, err := loadConfig(); err == nil {
		return c.URL
	}
	return "another Kriya"
}

var slugJunk = regexp.MustCompile(`[^a-z0-9]+`)

// urlSlug: "https://Big-Box.tail1.ts.net:18850/x" → "big-box-18850" (the first label and the port).
func urlSlug(u string) string {
	h := strings.ToLower(u)
	h = h[strings.Index(h, "://")+3:]
	if i := strings.IndexAny(h, "/?#"); i >= 0 {
		h = h[:i]
	}
	host, port := h, ""
	if i := strings.LastIndex(h, ":"); i >= 0 && !strings.HasSuffix(h, "]") {
		host, port = h[:i], h[i+1:]
	}
	host = strings.Trim(host, "[]")
	if i := strings.Index(host, "."); i > 0 && net.ParseIP(host) == nil {
		host = host[:i]
	}
	s := strings.Trim(slugJunk.ReplaceAllString(host+"-"+port, "-"), "-")
	if len(s) > 40 {
		s = s[:40]
	}
	if s == "" {
		s = "other"
	}
	return s
}

func hasFlag(args []string, f string) bool {
	for _, a := range args {
		if a == f {
			return true
		}
	}
	return false
}

func firstNonEmpty(s ...string) string {
	for _, x := range s {
		if x != "" {
			return x
		}
	}
	return ""
}

// exeConfigDir: if config.json exists next to exe, or in exe's parent when exe is in a "bin" folder, return that
// folder; else "". Used when KRIYA_HOST_HOME is unset so a custom-home kriya-host finds its own folder.
func exeConfigDir(exe string) string {
	check := func(p string) string {
		if p == "" {
			return ""
		}
		dir := filepath.Dir(p)
		if _, err := os.Stat(filepath.Join(dir, "config.json")); err == nil {
			return dir
		}
		if strings.EqualFold(filepath.Base(dir), "bin") {
			parent := filepath.Dir(dir)
			if _, err := os.Stat(filepath.Join(parent, "config.json")); err == nil {
				return parent
			}
		}
		return ""
	}
	if d := check(exe); d != "" {
		return d
	}
	if r, err := filepath.EvalSymlinks(exe); err == nil && r != exe {
		return check(r)
	}
	return ""
}

func cmdStatus() {
	if os.Getenv("KRIYA_HOST_HOME") == "" {
		if exe, err := os.Executable(); err == nil {
			if d := exeConfigDir(exe); d != "" {
				os.Setenv("KRIYA_HOST_HOME", d)
			}
		}
	}
	c, err := loadConfig()
	if err != nil {
		fail("%v", err)
	}
	caps := capabilities(c)
	si := serviceInfo()
	b, _ := json.MarshalIndent(map[string]any{"url": c.URL, "machine": c.Machine, "label": c.Label, "root": c.Root, "revoked": c.Revoked, "service": serviceStatus(), "unit": serviceName(), "home": baseDir(), "serviceInfo": si, "caps": caps}, "", "  ")
	fmt.Println(string(b))
	fmt.Printf("\nService %s, for the Kriya Host in %s.\n", si["name"], baseDir())
	if own, ok := si["own"].(bool); ok && !own {
		fmt.Printf("Warning: the installed %s belongs to %v, not to this folder: kriya-host start leaves it alone (set KRIYA_HOST_UNIT for a service of its own, or --replace).\n", si["name"], si["ownerHome"])
	}
	if caps.Claude.Login == "none" {
		fmt.Println("\nClaude Code is not signed in on this machine: run `claude`, then /login. Jobs are refused until then.")
	}
	if caps.PTY == "" {
		fmt.Println("\ntmux is not installed: Claude Code jobs need it (apt install tmux / brew install tmux). Task jobs run without it.")
	}
}

func cmdUninstall(args []string) {
	if err := refuseOwnJobHost("uninstalling"); err != nil {
		fail("not uninstalling: %v", err)
	}
	what := "service removed"
	if err := uninstallService(); err != nil {
		fmt.Fprintln(os.Stderr, "kriya-host: "+err.Error())
		what = "service left alone"
	}
	keep := len(args) > 0 && args[0] == "--keep-config"
	if !keep {
		_ = os.Remove(cfgPath())
		_ = os.RemoveAll(stateRoot())
	}
	fmt.Println("kriya-host: " + what + map[bool]string{true: "", false: "; the machine key is deleted (revoke the machine in Kriya too)"}[keep])
}

// ---------------------------------------------------------------- the connection

type msg struct {
	T      string          `json:"t"`
	ID     int64           `json:"id,omitempty"`
	Op     string          `json:"op,omitempty"`
	Args   json.RawMessage `json:"args,omitempty"`
	OK     bool            `json:"ok,omitempty"`
	Result any             `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
	Info   any             `json:"info,omitempty"`
	Caps   any             `json:"caps,omitempty"`
	Ev     any             `json:"ev,omitempty"` // t:"clicker": one presenter event (clicker.go)
}

var errRevoked = errors.New("this machine was revoked in Kriya")

func cmdRun() {
	c, err := loadConfig()
	if err != nil {
		fail("%v", err)
	}
	if c.Revoked {
		fmt.Fprintln(os.Stderr, "kriya-host: this machine was revoked in Kriya; join again with a new code (or kriya-host uninstall)")
		os.Exit(0)
	}
	_ = os.MkdirAll(stateRoot(), 0o700)
	if runtime.GOOS == "windows" {
		writeServicePid(os.Getpid())
	} else {
		syncTmuxToken(c) // a tmux server that outlived this service gets the token too
	}
	updateGuardStart(c) // updateguard.go: an update that was cut off is finished or undone
	go trashKeeper(c)   // leftovers.go: what the owner put in the trash is deleted for good after 7 days
	go macHealAll()     // macapp.go: an app whose build was cut off
	if !appsOnly(c) {
		go healLoop(c)
		go gortexWatch() // gortex.go: the code graph's daemon, when Kriya installed gortex and something wants it
	}
	go reapLoop() // HW-CAP (limits.go): reap stale finished worker scopes periodically
	backoff := time.Second
	for {
		start := time.Now()
		err := session(c)
		if errors.Is(err, errRevoked) {
			c.Revoked = true
			_ = saveConfig(c)
			fmt.Fprintln(os.Stderr, "kriya-host: "+errRevoked.Error()+"; stopping (join again with a new code to come back)")
			os.Exit(0)
		}
		if time.Since(start) > time.Minute {
			backoff = time.Second
		}
		wait := backoff + time.Duration(rand.Int63n(int64(backoff/2+1)))
		fmt.Fprintf(os.Stderr, "kriya-host: %v; reconnecting in %s\n", err, wait.Round(time.Second))
		noteError(err.Error())
		time.Sleep(wait)
		if backoff < time.Minute {
			backoff *= 2
		}
	}
}

func session(c *Config) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	wsURL := c.URL + "/host/connect"
	h := http.Header{}
	h.Set("Authorization", "Bearer "+c.Key)
	h.Set("User-Agent", "kriya-host/"+version)
	dctx, dcancel := context.WithTimeout(ctx, 30*time.Second)
	conn, err := wsDial(dctx, wsURL, h)
	dcancel()
	if err != nil {
		var he *HTTPError
		if errors.As(err, &he) && he.Status == 401 {
			return errRevoked
		}
		return fmt.Errorf("connect %s: %w", c.URL, err)
	}
	defer conn.Close()
	fmt.Fprintf(os.Stderr, "kriya-host: connected to %s as %s\n", c.URL, c.Machine)
	send := func(m msg) error {
		b, _ := json.Marshal(m)
		return conn.WriteText(b)
	}
	if err := send(msg{T: "hello", Info: info(c), Caps: capabilities(c)}); err != nil {
		return err
	}
	guard.connected.Store(true)
	defer guard.connected.Store(false)
	// The engines on this machine are checked again on every connect (engines.go); their caps go out when the check
	// ends, and whenever a later check finds a change.
	sendCaps := func() {
		if ctx.Err() == nil {
			_ = send(msg{T: "caps", Caps: capabilities(c)})
		}
	}
	engState.Lock()
	engState.onChange = sendCaps
	engState.Unlock()
	defer func() {
		engState.Lock()
		engState.onChange = nil
		engState.Unlock()
	}()
	if !appsOnly(c) {
		enginesRefresh(c, nil)
	}
	clickerStart(ctx, c, func(ev any) { _ = send(msg{T: "clicker", Ev: ev}) }) // clicker.go (when it is on)
	go func() {
		t := time.NewTicker(30 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if send(msg{T: "caps", Caps: capabilities(c)}) != nil {
					return
				}
			}
		}
	}()
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		b, err := conn.ReadText(16 << 20)
		if err != nil {
			var ce *CloseError
			if errors.As(err, &ce) && ce.Code == 4401 {
				return errRevoked
			}
			return err
		}
		var m msg
		if json.Unmarshal(b, &m) != nil {
			continue
		}
		switch m.T {
		case "revoked":
			return errRevoked
		case "call":
			wg.Add(1)
			go func(m msg) {
				defer wg.Done()
				res, err := dispatch(c, m.Op, m.Args)
				out := msg{T: "result", ID: m.ID, OK: err == nil, Result: res}
				if err != nil {
					out.Error = err.Error()
				}
				_ = send(out)
			}(m)
		}
	}
}

func info(c *Config) map[string]any {
	hn, _ := os.Hostname()
	exe, _ := os.Executable()
	if r, err := filepath.EvalSymlinks(exe); err == nil {
		exe = r
	}
	user := os.Getenv("USER")
	if user == "" {
		user = os.Getenv("USERNAME")
	}
	return map[string]any{"version": version, "hostname": hn, "os": runtime.GOOS, "arch": runtime.GOARCH, "user": user, "home": home(), "exe": exe, "root": c.Root, "stateRoot": stateRoot(), "url": c.URL, "proto": hostProto}
}
