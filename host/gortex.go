package main

// gortex on a joined machine (Kriya One 0.4.14 GX): gortex (github.com/zzet/gortex, Apache-2.0) is a code knowledge
// graph served as an MCP server; host workers here get it through `kriya-host gortex-mcp` (gortex_mcp.go).
//
//   - Install (op `gortex`, action install {version}): Kriya sends only the version; the release asset's sha256 for
//     each OS and CPU is pinned here (gortexPins). The tar.gz comes from the GitHub release (KRIYA_HOST_GORTEX_BASE
//     for tests), its sha256 must match the pin, and only its `gortex` binary is unpacked, user-local, never with
//     sudo: <prefix>/gortex/<version>/gortex, linked as <prefix>/bin/gortex (where findCLI looks first).
//   - gortex's own HOME is <KRIYA_HOST_HOME>/gortex-home, so the user's ~/.gortex is never touched; the XDG
//     variables are unset for it (gortex looks for its daemon there when they are set), telemetry off.
//   - The supervisor (a goroutine of the service) runs `gortex daemon start --detach` with a GOMEMLIMIT, watches its
//     memory every 5 s and kills it above a hard limit (it reached 6 GB elsewhere), restarting it with a backoff; it
//     waits while the machine has less memory free than that limit. Its state is in the caps and in
//     <gortex home>/kriya-state.json for the proxy.
//   - track {folder, repos}: the job's repo, only a git checkout whose origin is one of the repos the user selected
//     in Kriya; at most 3 job repos stay tracked (kriya-tracked.json, least recently used out).
//   - savings: what gortex saved, per repo from its ledger (sidecar.sqlite, read with python3 when there is one:
//     there's no sqlite in this build) and in total from `gortex savings --json`.

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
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

// gortexPinned: the version Kriya installs now; gortexPins: the sha256 of each release asset Kriya may install.
const gortexPinned = "0.64.11"

var gortexPins = map[string]map[string]string{
	"0.64.11": {
		"linux/amd64":  "dc137254d81fa1dca6a3db4239f2d3c045dbbca66b0b07870b4e512d256a2bc7",
		"linux/arm64":  "4a6d0ed502673c86451608ad625b52601054a630af627de911a7c6f9d01eeeb0",
		"darwin/amd64": "5e0b4abc06c315dd10a77766e23c603bf325868df47082af74de3d585a11722f",
		"darwin/arm64": "c53042ce268622299bdb2c36c354bb90caff0b0f1982774d13ed8e08f5e3b1c1",
	},
}

// The tools the daemon and `gortex mcp` serve.
const gortexTools = "nav,+explain_change_impact"

// Global excludes added before the first daemon start (gortex skips node_modules/, vendor/, .venv/, dist/,
// build/ and what .gitignore lists by itself). The same list as GORTEX_EXCLUDES in server/onecodetools.ts (a test
// compares them). The marker file lists what was added, so a machine updated from the v1 list adds only the new ones.
var gortexExcludes = []string{"_vendor/", "third_party/", "*.min.js", "*.min.css", "*.map", "**/package-lock.json",
	"**/yarn.lock", "**/pnpm-lock.yaml", "**/Cargo.lock", "**/go.sum", "**/poetry.lock", "**/Gemfile.lock",
	"**/composer.lock", "*.generated.*", "*_pb2.py", "*.pb.go",
	// v2 (0.4.15 GX3): libraries copied in unminified under any folder, bundles, vendor folders under other names.
	"**/three.core.js", "**/three.module.js", "**/three.cjs", "**/three.webgpu.js", "**/three.tsl.js", "**/jquery*.js",
	"**/*.bundle.js", "**/*.umd.js", "**/*.min.mjs", "**/*.min.cjs", "**/*-min.js", "**/vendor*/"}

const gortexMaxTracked = 3

func gortexHome() string        { return filepath.Join(baseDir(), "gortex-home") }
func gortexSock() string        { return filepath.Join(gortexHome(), ".gortex", "cache", "daemon.sock") }
func gortexTrackedPath() string { return filepath.Join(gortexHome(), "kriya-tracked.json") }

// gortexKriyaBin: the gortex this kriya-host installed ("" when there is none).
func gortexKriyaBin() string {
	p := filepath.Join(harnessBinDir(), "gortex")
	if st, err := os.Stat(p); err == nil && !st.IsDir() {
		return p
	}
	return ""
}

// gortexBase: where the releases are (KRIYA_HOST_GORTEX_BASE for tests).
func gortexBase() string {
	if b := os.Getenv("KRIYA_HOST_GORTEX_BASE"); b != "" {
		return strings.TrimRight(b, "/")
	}
	return "https://github.com/zzet/gortex/releases/download"
}

// gortexAsset: the release asset's URL and its pinned sha256 for this version, OS and CPU.
func gortexAsset(version, goos, goarch string) (string, string, error) {
	pins, ok := gortexPins[version]
	if !ok {
		return "", "", fmt.Errorf("gortex %s is not a version Kriya Host knows (it installs %s)", version, gortexPinned)
	}
	sum, ok := pins[goos+"/"+goarch]
	if !ok {
		return "", "", fmt.Errorf("gortex has no build for %s/%s (Linux and macOS on x86-64 or arm64 only)", goos, goarch)
	}
	return gortexBase() + "/v" + version + "/gortex_" + goos + "_" + goarch + ".tar.gz", sum, nil
}

// gortexEnv: gortex's environment: its own HOME, no XDG variables, no telemetry, its memory limit.
func gortexEnv() []string {
	env := withoutEnv(cleanEnv(), "HOME")
	for _, k := range []string{"XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CONFIG_HOME"} {
		env = withoutEnv(env, k)
	}
	return append(env, "HOME="+gortexHome(), "GORTEX_TELEMETRY=0", "DO_NOT_TRACK=1", "NO_COLOR=1",
		"GOMEMLIMIT="+firstNonEmpty(os.Getenv("KRIYA_HOST_GORTEX_GOMEMLIMIT"), "1536MiB"))
}

func gortexRun(timeout time.Duration, args ...string) res {
	bin := gortexKriyaBin()
	if bin == "" {
		return res{Code: 127, Stderr: "gortex is not installed by Kriya on this machine"}
	}
	return runEnv(timeout, gortexEnv(), "", bin, args...)
}

func envInt(k string, def int) int {
	if n, err := strconv.Atoi(os.Getenv(k)); err == nil && n > 0 {
		return n
	}
	return def
}

func gortexMaxMB() int { return envInt("KRIYA_HOST_GORTEX_MAX_MB", 3072) }

// ---------------------------------------------------------------- the caps

// GortexDaemon: the supervisor's view of the daemon.
type GortexDaemon struct {
	State     string `json:"state"` // off, starting, up, backoff, memory
	Pid       int    `json:"pid,omitempty"`
	RssMB     int    `json:"rssMB,omitempty"`
	PeakMB    int    `json:"peakMB,omitempty"`
	Restarts  int    `json:"restarts"`
	LastKill  string `json:"lastKill,omitempty"`
	NextTryAt string `json:"nextTryAt,omitempty"`
}

// GortexSetup: gortex on this machine, in the caps (harnessSetup.gortexSetup).
type GortexSetup struct {
	Path      string          `json:"path"`              // kriya's or the user's gortex, "" when none
	Version   string          `json:"version,omitempty"` // of that one
	By        string          `json:"by,omitempty"`      // kriya, user
	Pinned    string          `json:"pinned"`            // what Install installs
	Supported bool            `json:"supported"`         // this OS/CPU has a pinned build
	Install   *HarnessInstall `json:"install,omitempty"` // the last install or uninstall since the service started
	Home      string          `json:"home"`              // gortex's HOME
	MCP       []string        `json:"mcp,omitempty"`     // the argv of the workers' MCP server (with kriya's gortex)
	Daemon    GortexDaemon    `json:"daemon"`
}

var gState struct {
	sync.Mutex
	install   *HarnessInstall
	d         GortexDaemon
	wanted    bool
	note      string
	since     time.Time
	nextTry   time.Time
	backoff   time.Duration
	upSince   time.Time
	loopGen   int
	loopOn    bool
	loopDone  chan struct{}
	verOf     string
	ver       string
	installMu sync.Mutex
}

func gortexDaemonInfo() GortexDaemon {
	gState.Lock()
	defer gState.Unlock()
	return gState.d
}

func gortexSetupInfo() *GortexSetup {
	_, _, err := gortexAsset(gortexPinned, runtime.GOOS, runtime.GOARCH)
	g := &GortexSetup{Pinned: gortexPinned, Supported: err == nil, Home: gortexHome()}
	if p := gortexKriyaBin(); p != "" {
		g.Path, g.By = p, "kriya"
		var inst struct {
			Version string `json:"version"`
		}
		if b, err := os.ReadFile(filepath.Join(harnessPrefix(), "gortex", "installed.json")); err == nil && json.Unmarshal(b, &inst) == nil {
			g.Version = inst.Version
		}
		g.MCP = []string{exePath(), "gortex-mcp"}
	} else if p := findCLI("gortex"); p != "" {
		g.Path, g.By = p, "user"
		g.Version = gortexUserVersion(p)
	}
	gState.Lock()
	if gState.install != nil {
		in := *gState.install
		g.Install = &in
	}
	g.Daemon = gState.d
	if g.Daemon.State == "" {
		g.Daemon.State = "off"
	}
	gState.Unlock()
	return g
}

var reGortexVersion = regexp.MustCompile(`\bv?(\d+\.\d+\.\d+)`)

// gortexUserVersion: `gortex version` of the user's own gortex, once per path and change.
func gortexUserVersion(p string) string {
	key := p
	if st, err := os.Stat(p); err == nil {
		key += "@" + st.ModTime().String()
	}
	gState.Lock()
	if gState.verOf == key {
		v := gState.ver
		gState.Unlock()
		return v
	}
	gState.Unlock()
	v := ""
	r := run(15*time.Second, "", p, "version")
	if m := reGortexVersion.FindStringSubmatch(r.Stdout); r.Code == 0 && m != nil {
		v = m[1]
	}
	gState.Lock()
	gState.verOf, gState.ver = key, v
	gState.Unlock()
	return v
}

// ---------------------------------------------------------------- the op

func opGortex(c *Config, a map[string]any) (any, error) {
	switch action := sArg(a, "action"); action {
	case "install", "uninstall":
		version := sArg(a, "version")
		if action == "install" {
			if !reHarnessVersion.MatchString(version) {
				return nil, fmt.Errorf("%q isn't a version", version)
			}
			if _, _, err := gortexAsset(version, runtime.GOOS, runtime.GOARCH); err != nil {
				return nil, err
			}
		}
		purge, _ := a["purge"].(bool)
		gState.Lock()
		if cur := gState.install; cur != nil && cur.State == "running" {
			gState.Unlock()
			return nil, fmt.Errorf("gortex is being %sed already", strings.TrimSuffix(cur.Action, "e"))
		}
		in := &HarnessInstall{Harness: "gortex", Version: version, Action: action, State: "running", Method: "native", StartedAt: time.Now().UTC().Format(time.RFC3339)}
		gState.install = in
		gState.Unlock()
		go func() {
			var err error
			if action == "install" {
				err = gortexInstall(version, in)
			} else {
				err = gortexUninstall(purge)
			}
			gState.Lock()
			in.EndedAt = time.Now().UTC().Format(time.RFC3339)
			if err != nil {
				in.State, in.Error = "failed", hLine(err.Error(), 400)
			} else {
				in.State = "done"
			}
			gState.Unlock()
			capsNow()
		}()
		capsNow()
		return map[string]any{"ok": true, "state": "running"}, nil
	case "status":
		b, _ := json.Marshal(gortexSetupInfo())
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		m["repos"] = []any{}
		if gortexKriyaBin() != "" {
			r := gortexRun(5*time.Second, "repos", "--json")
			var repos []any
			if r.Code == 0 && json.Unmarshal([]byte(r.Stdout), &repos) == nil && repos != nil {
				m["repos"] = repos
			}
		}
		return m, nil
	case "track":
		return gortexTrack(c, a), nil
	case "savings":
		return gortexSavings()
	default:
		return nil, errors.New("action is install, uninstall, status, track or savings")
	}
}

func gortexInstall(version string, in *HarnessInstall) error {
	u, want, err := gortexAsset(version, runtime.GOOS, runtime.GOARCH)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(harnessBinDir(), 0o755); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(harnessPrefix(), ".dl-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	asset := filepath.Base(u)
	tgzPath := filepath.Join(tmp, asset)
	if err := download(u, tgzPath, in); err != nil {
		return err
	}
	f, err := os.Open(tgzPath)
	if err != nil {
		return err
	}
	h := sha256.New()
	_, err = io.Copy(h, f)
	f.Close()
	if err != nil {
		return err
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != want {
		_ = os.Remove(tgzPath)
		return fmt.Errorf("%s failed its integrity check (its sha256 differs from Kriya's pin): refused and deleted, not installed", asset)
	}
	out := filepath.Join(tmp, "out")
	if err := os.MkdirAll(out, 0o755); err != nil {
		return err
	}
	if err := untgzOne(tgzPath, "gortex", filepath.Join(out, "gortex")); err != nil {
		return fmt.Errorf("unpacking %s: %v", asset, err)
	}
	dest := filepath.Join(harnessPrefix(), "gortex", version)
	_ = os.RemoveAll(dest)
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	if err := os.Rename(out, dest); err != nil {
		return err
	}
	target := filepath.Join(dest, "gortex")
	if err := linkBin("gortex", target); err != nil {
		return err
	}
	r := runEnv(30*time.Second, gortexEnv(), "", target, "version")
	if m := reGortexVersion.FindStringSubmatch(r.Stdout); r.Code != 0 || m == nil || m[1] != version {
		_ = os.Remove(filepath.Join(harnessBinDir(), "gortex"))
		_ = os.RemoveAll(dest)
		return fmt.Errorf("gortex was unpacked but `gortex version` didn't answer %s: %s", version, hLast(r.Stderr+"\n"+r.Stdout))
	}
	b, _ := json.Marshal(map[string]any{"version": version, "target": target, "at": time.Now().UTC().Format(time.RFC3339)})
	return writeFileAtomic(filepath.Join(harnessPrefix(), "gortex", "installed.json"), b)
}

// untgzOne unpacks the regular file `name` at the archive's top (nothing else) to `to`, mode 0755.
func untgzOne(src, name, to string) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	for {
		hd, err := tr.Next()
		if err == io.EOF {
			return fmt.Errorf("the archive has no %s", name)
		}
		if err != nil {
			return err
		}
		if strings.TrimPrefix(hd.Name, "./") != name || hd.Typeflag != tar.TypeReg {
			continue
		}
		w, err := os.OpenFile(to, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
		if err != nil {
			return err
		}
		if _, err := io.Copy(w, io.LimitReader(tr, 2<<30)); err != nil {
			w.Close()
			return err
		}
		if err := w.Close(); err != nil {
			return err
		}
		return os.Chmod(to, 0o755)
	}
}

func gortexUninstall(purge bool) error {
	link := filepath.Join(harnessBinDir(), "gortex")
	_, err1 := os.Lstat(link)
	_, err2 := os.Stat(filepath.Join(harnessPrefix(), "gortex"))
	if err1 != nil && err2 != nil {
		if purge {
			_ = os.RemoveAll(gortexHome())
		}
		return errors.New("gortex was not installed by Kriya on this machine (an install of its own is left alone)")
	}
	gortexStopDaemon()
	_ = os.Remove(link)
	if err := os.RemoveAll(filepath.Join(harnessPrefix(), "gortex")); err != nil {
		return err
	}
	if purge {
		return os.RemoveAll(gortexHome())
	}
	return nil
}

// gortexStopDaemon: no longer wanted; `gortex daemon stop`, then a kill when it is still there.
func gortexStopDaemon() {
	gState.Lock()
	gState.wanted = false
	gState.Unlock()
	pid := gortexPid()
	if gortexKriyaBin() != "" {
		gortexRun(15*time.Second, "daemon", "stop")
	}
	if pid > 0 && gortexAlive(pid) {
		gortexKill(pid)
	}
	gortexSetState("off", "", time.Time{})
}

// ---------------------------------------------------------------- track

type gortexTracked struct {
	Folder string `json:"folder"`
	Repo   string `json:"repo,omitempty"`
	At     string `json:"at,omitempty"`
}

var gTrackMu sync.Mutex

func gortexTrackedRead() []gortexTracked {
	var f struct {
		Folders []gortexTracked `json:"folders"`
	}
	b, err := os.ReadFile(gortexTrackedPath())
	if err != nil || json.Unmarshal(b, &f) != nil {
		return nil
	}
	return f.Folders
}

// gortexTrackedWrite: the job repos tracked, most recently used first.
func gortexTrackedWrite(l []gortexTracked) error {
	if err := os.MkdirAll(gortexHome(), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(map[string]any{"folders": l}, "", "  ")
	return writeFileAtomic(gortexTrackedPath(), b)
}

func gortexTrackedFolders() []string {
	var out []string
	for _, t := range gortexTrackedRead() {
		out = append(out, t.Folder)
	}
	return out
}

// normalizeRemote: a git remote as host/path: no scheme or user, `git@host:` → host/, no trailing .git or /, the
// host in lower case.
func normalizeRemote(u string) string {
	u = strings.TrimSpace(u)
	for {
		v := strings.TrimSuffix(strings.TrimSuffix(u, "/"), ".git")
		if v == u {
			break
		}
		u = v
	}
	var host, rest string
	if i := strings.Index(u, "://"); i >= 0 {
		u = u[i+3:]
		host, rest, _ = strings.Cut(u, "/")
		if j := strings.LastIndex(host, "@"); j >= 0 {
			host = host[j+1:]
		}
	} else if h, r, ok := strings.Cut(u, ":"); ok && !strings.Contains(h, "/") {
		host, rest = h, r
		if j := strings.LastIndex(host, "@"); j >= 0 {
			host = host[j+1:]
		}
	} else {
		host, rest, _ = strings.Cut(u, "/")
	}
	if rest == "" {
		return strings.ToLower(host)
	}
	return strings.ToLower(host) + "/" + strings.TrimPrefix(rest, "/")
}

// gortexFolder: the top of the job's checkout. In the job root, or anywhere in the user's home: a host worker often
// works in a repo there (~/src/<repo>, a worktree of it), not in its job folder. Never the home itself or anything
// outside it. The real gate is the origin, which must be one of the repos the user selected in Kriya.
func gortexFolder(c *Config, folder string) (string, error) {
	p := filepath.Clean(filepath.FromSlash(folder))
	if _, err := inRoot(c, p); err != nil {
		home, herr := os.UserHomeDir()
		if herr != nil || home == "" {
			return "", err
		}
		if rh, e := filepath.EvalSymlinks(home); e == nil {
			home = rh
		}
		real, rerr := filepath.EvalSymlinks(p)
		if rerr != nil || real == home || !within(real, home) {
			return "", err
		}
		p = real
	}
	top := runEnv(10*time.Second, gitEnv(), "", "git", "-C", p, "rev-parse", "--show-toplevel")
	t := filepath.Clean(strings.TrimSpace(top.Stdout))
	if top.Code != 0 || t == "" || !filepath.IsAbs(t) {
		return "", fmt.Errorf("%s is not in a git checkout", p)
	}
	if _, err := os.Lstat(filepath.Join(t, ".git")); err != nil {
		return "", fmt.Errorf("%s is not in a git checkout", p) // a .git folder, or a .git file in a worktree
	}
	return t, nil
}

func gitEnv() []string { return append(cleanEnv(), "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0") }

// gortexTrack: the job's repo into the graph, when it is one the user selected. It answers at once; the daemon's
// start and the indexing go on in the background.
func gortexTrack(c *Config, a map[string]any) map[string]any {
	folder := sArg(a, "folder")
	no := func(why string) map[string]any { return map[string]any{"ok": false, "tracked": false, "why": why} }
	notSelected := no(folder + " is not one of the repos selected for the code graph")
	if gortexKriyaBin() == "" {
		return no("gortex is not installed by Kriya on this machine")
	}
	if folder == "" || !filepath.IsAbs(folder) {
		return notSelected
	}
	clean, err := gortexFolder(c, folder)
	if err != nil {
		return notSelected
	}
	var selected []string
	if l, ok := a["repos"].([]any); ok {
		for _, r := range l {
			if s, ok := r.(string); ok && s != "" {
				selected = append(selected, normalizeRemote(s))
			}
		}
	}
	r := runEnv(10*time.Second, gitEnv(), "", "git", "-C", clean, "remote", "get-url", "origin")
	origin := normalizeRemote(r.Stdout)
	repo := ""
	for _, s := range selected {
		if r.Code == 0 && origin != "" && strings.EqualFold(s, origin) {
			repo = s
		}
	}
	if repo == "" {
		return notSelected
	}
	max := envInt("KRIYA_HOST_GORTEX_MAX_FILES", 25000)
	ls := runEnv(30*time.Second, gitEnv(), "", "git", "-C", clean, "ls-files")
	if ls.Code != 0 {
		return no(fmt.Sprintf("%s: git ls-files failed: %s", clean, hLast(ls.Stderr)))
	}
	if n := strings.Count(ls.Stdout, "\n"); n > max {
		return no(fmt.Sprintf("%s has %d files, more than the code graph takes (%d): not indexed, so that gortex doesn't run this machine out of memory", clean, n, max))
	}
	// The LRU: this folder first; the ones beyond the 3 most recent are untracked.
	gTrackMu.Lock()
	l := []gortexTracked{{Folder: clean, Repo: repo, At: time.Now().UTC().Format(time.RFC3339)}}
	for _, t := range gortexTrackedRead() {
		if t.Folder != clean {
			l = append(l, t)
		}
	}
	var evict []gortexTracked
	if len(l) > gortexMaxTracked {
		l, evict = l[:gortexMaxTracked], l[gortexMaxTracked:]
	}
	err = gortexTrackedWrite(l)
	gTrackMu.Unlock()
	if err != nil {
		return no(err.Error())
	}
	gortexWant()
	go func() {
		// The daemon first: `gortex track` without one would index in its own process.
		until := time.Now().Add(3 * time.Minute)
		for gortexDaemonInfo().State != "up" {
			if time.Now().After(until) {
				fmt.Fprintf(os.Stderr, "kriya-host: gortex: the daemon isn't up; %s not tracked\n", clean)
				return
			}
			time.Sleep(200 * time.Millisecond)
		}
		for _, e := range evict {
			gortexRun(20*time.Second, "untrack", e.Folder, "--confirm")
		}
		if r := gortexRun(20*time.Second, "track", clean); r.Code != 0 {
			fmt.Fprintf(os.Stderr, "kriya-host: gortex track %s: %s\n", clean, hLast(r.Stderr+"\n"+r.Stdout))
		}
	}()
	return map[string]any{"ok": true, "tracked": true, "note": "indexing in the background"}
}

// ---------------------------------------------------------------- savings

const gortexSavingsModel = "claude-opus-5"

// The ledger per repo, read-only (python3 -I: no site, no user paths).
const gortexSavingsPy = `import json,sqlite3,sys,urllib.request
c=sqlite3.connect('file:'+urllib.request.pathname2url(sys.argv[1])+'?mode=ro',uri=True)
rows=c.execute('SELECT repo,COALESCE(SUM(saved),0),COALESCE(SUM(returned),0),COUNT(*) FROM savings_events GROUP BY repo ORDER BY 2 DESC').fetchall()
print(json.dumps([{'repo':r,'saved':s,'returned':t,'calls':n} for r,s,t,n in rows]))`

type gortexRepoSavings struct {
	Repo     string `json:"repo"`
	Saved    int64  `json:"saved"`
	Returned int64  `json:"returned"`
	Calls    int64  `json:"calls"`
}

func gortexSavings() (any, error) {
	if gortexKriyaBin() == "" {
		return nil, errors.New("gortex is not installed by Kriya on this machine")
	}
	r := gortexRun(10*time.Second, "savings", "--json")
	var s struct {
		Saved    int64              `json:"tokens_saved"`
		Returned int64              `json:"tokens_returned"`
		Calls    int64              `json:"calls_counted"`
		USD      map[string]float64 `json:"cost_avoided_usd"`
	}
	if r.Code != 0 || json.Unmarshal([]byte(r.Stdout), &s) != nil {
		return nil, fmt.Errorf("gortex savings: %s", hLast(r.Stderr+"\n"+r.Stdout))
	}
	out := map[string]any{
		"total":  map[string]any{"saved": s.Saved, "returned": s.Returned, "calls": s.Calls, "usd": s.USD[gortexSavingsModel]},
		"byRepo": []gortexRepoSavings{},
		"model":  gortexSavingsModel,
		"source": "cli",
	}
	db := filepath.Join(gortexHome(), ".gortex", "sidecar.sqlite")
	if py := findCLI("python3"); py != "" {
		if _, err := os.Stat(db); err == nil {
			pr := runEnv(10*time.Second, cleanEnv(), "", py, "-I", "-c", gortexSavingsPy, db)
			var by []gortexRepoSavings
			if pr.Code == 0 && json.Unmarshal([]byte(pr.Stdout), &by) == nil {
				if by == nil {
					by = []gortexRepoSavings{}
				}
				sort.SliceStable(by, func(i, j int) bool { return by[i].Saved > by[j].Saved })
				out["byRepo"], out["source"] = by, "sqlite"
			}
		} else {
			out["source"] = "sqlite" // no ledger yet: nothing saved per repo
		}
	}
	return out, nil
}

// ---------------------------------------------------------------- the supervisor

var (
	gortexTick        = 5 * time.Second
	gortexBackoffBase = 5 * time.Second
	gortexBackoffMax  = 5 * time.Minute
	gortexHealthy     = 10 * time.Minute
)

// For tests: the daemon's memory (MB) and the machine's available memory (MB, -1 unknown).
var (
	gortexRSS      = gortexRSSOS
	gortexMemAvail = gortexMemAvailOS
)

// gortexWant: something needs the daemon (a track, a proxy through kriya-want): the supervisor runs.
func gortexWant() {
	gState.Lock()
	gState.wanted = true
	gState.Unlock()
	gortexEnsureLoop()
}

func gortexEnsureLoop() {
	gState.Lock()
	defer gState.Unlock()
	if gState.loopOn {
		return
	}
	gState.loopOn = true
	gen, done := gState.loopGen, make(chan struct{})
	gState.loopDone = done
	go func() {
		defer close(done)
		for {
			gortexStep()
			time.Sleep(gortexTick)
			gState.Lock()
			stop := gState.loopGen != gen
			gState.Unlock()
			if stop {
				return
			}
		}
	}()
}

// gortexWatch (the service): the supervisor starts when kriya's gortex is installed and something wants the daemon
// (a proxy's kriya-want) or one is running already (a daemon this service started before a restart).
func gortexWatch() {
	for {
		if gortexKriyaBin() != "" {
			_, err := os.Stat(filepath.Join(gortexHome(), "kriya-want"))
			if err == nil || gortexAlive(gortexPid()) {
				gortexWant()
				return
			}
		}
		time.Sleep(gortexTick)
	}
}

// gortexResetForTest: the loop stops (waited for), the state starts over.
func gortexResetForTest() {
	gState.Lock()
	gState.loopGen++
	gState.loopOn = false
	if done := gState.loopDone; done != nil {
		gState.loopDone = nil
		gState.Unlock()
		select {
		case <-done:
		case <-time.After(90 * time.Second):
		}
		gState.Lock()
	}
	gState.install, gState.wanted, gState.d, gState.note = nil, false, GortexDaemon{}, ""
	gState.since, gState.nextTry, gState.upSince, gState.backoff = time.Time{}, time.Time{}, time.Time{}, 0
	gState.Unlock()
}

func gortexPid() int {
	b, err := os.ReadFile(filepath.Join(gortexHome(), ".gortex", "cache", "daemon.pid"))
	if err != nil {
		return 0
	}
	f := strings.Fields(string(b))
	if len(f) == 0 {
		return 0
	}
	n, _ := strconv.Atoi(f[0])
	return n
}

func gortexDial(timeout time.Duration) bool {
	c, err := net.DialTimeout("unix", gortexSock(), timeout)
	if err != nil {
		return false
	}
	c.Close()
	return true
}

// gortexSetState: the daemon's state, in the caps and in kriya-state.json for the proxy.
func gortexSetState(state, note string, next time.Time) {
	gState.Lock()
	changed := gState.d.State != state || gState.note != note || !gState.nextTry.Equal(next)
	if gState.d.State != state || gState.since.IsZero() {
		gState.since = time.Now()
	}
	gState.d.State, gState.note, gState.nextTry = state, note, next
	gState.d.NextTryAt = ""
	if !next.IsZero() {
		gState.d.NextTryAt = next.UTC().Format(time.RFC3339Nano)
	}
	if state == "off" || state == "backoff" || state == "memory" {
		gState.d.Pid, gState.d.RssMB = 0, 0
	}
	st := map[string]any{"state": state, "note": note, "since": gState.since.UnixMilli()}
	if !next.IsZero() {
		st["nextTryAt"] = next.UnixMilli()
	}
	gState.Unlock()
	if changed {
		if b, err := json.Marshal(st); err == nil && os.MkdirAll(gortexHome(), 0o700) == nil {
			_ = writeFileAtomic(filepath.Join(gortexHome(), "kriya-state.json"), b)
		}
		capsNow()
	}
}

// gortexFailed: the daemon was killed or died (or didn't start): the next try after the backoff (5 s, 10 s, … 5 min).
func gortexFailed(note string) {
	gState.Lock()
	d := gState.backoff
	if d <= 0 {
		d = gortexBackoffBase
	}
	gState.backoff = min(d*2, gortexBackoffMax)
	gState.upSince = time.Time{}
	gState.Unlock()
	gortexSetState("backoff", note, time.Now().Add(d))
}

// gortexStep: one look at the daemon (every 5 s): its memory, up or not, and a start when it is due.
func gortexStep() {
	home := gortexHome()
	want := filepath.Join(home, "kriya-want")
	gState.Lock()
	wanted := gState.wanted
	gState.Unlock()
	if _, err := os.Stat(want); err == nil {
		_ = os.Remove(want)
		wanted = true
	}
	if !wanted {
		return
	}
	gState.Lock()
	gState.wanted = true
	prev := gState.d.State
	gState.Unlock()
	if gortexKriyaBin() == "" {
		gortexSetState("off", "gortex is not installed by Kriya on this machine", time.Time{})
		return
	}
	limit := gortexMaxMB()
	if pid := gortexPid(); pid > 0 && gortexAlive(pid) {
		mb := gortexRSS(pid)
		gState.Lock()
		gState.d.Pid, gState.d.RssMB = pid, mb
		gState.d.PeakMB = max(gState.d.PeakMB, mb)
		gState.Unlock()
		if mb > limit {
			gortexKill(pid)
			gState.Lock()
			gState.d.LastKill = fmt.Sprintf("used %d MB (limit %d MB)", mb, limit)
			gState.d.Restarts++
			gState.Unlock()
			fmt.Fprintf(os.Stderr, "kriya-host: gortex daemon killed: it used %d MB (limit %d MB)\n", mb, limit)
			gortexFailed(fmt.Sprintf("it was stopped after it used %d MB (limit %d MB)", mb, limit))
			return
		}
		if gortexDial(500 * time.Millisecond) {
			gState.Lock()
			if prev != "up" || gState.upSince.IsZero() {
				gState.upSince = time.Now()
			} else if time.Since(gState.upSince) > gortexHealthy {
				gState.backoff = 0
			}
			gState.Unlock()
			gortexSetState("up", "", time.Time{})
		} else {
			gortexSetState("starting", "", time.Time{})
		}
		return
	}
	// No daemon.
	if prev == "up" || prev == "starting" {
		gState.Lock()
		gState.d.Restarts++
		gState.Unlock()
		gortexFailed("it stopped")
		return
	}
	gState.Lock()
	next := gState.nextTry
	gState.Unlock()
	if prev == "backoff" && time.Now().Before(next) {
		return
	}
	if avail := gortexMemAvail(); avail >= 0 && avail < limit {
		gortexSetState("memory", fmt.Sprintf("%d MB free, it needs %d MB", avail, limit), time.Now().Add(gortexTick))
		return
	}
	gortexSetState("starting", "", time.Time{})
	if err := gortexStart(); err != nil {
		fmt.Fprintf(os.Stderr, "kriya-host: gortex daemon: %v\n", err)
		gortexFailed("it didn't start: " + hLine(err.Error(), 200))
		return
	}
	pid := gortexPid()
	gState.Lock()
	gState.d.Pid = pid
	gState.Unlock()
	if runtime.GOOS == "linux" && pid > 0 {
		// The kernel's OOM killer picks gortex before kriya-host (best effort).
		_ = os.WriteFile(fmt.Sprintf("/proc/%d/oom_score_adj", pid), []byte("900"), 0o644)
	}
	capsNow()
}

// gortexEnsureExcludes: the patterns of gortexExcludes not yet in the marker file (all of them the first time, the
// v2 ones on a machine that had the v1 list) go into gortex's global config; the marker then lists them all.
func gortexEnsureExcludes(home string) error {
	marker := filepath.Join(home, "kriya-excludes")
	have := map[string]bool{}
	if b, err := os.ReadFile(marker); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			have[strings.TrimSpace(l)] = true
		}
	}
	added := false
	for _, p := range gortexExcludes {
		if have[p] {
			continue
		}
		if r := gortexRun(20*time.Second, "config", "exclude", "add", "--global", p); r.Code != 0 && !strings.Contains(strings.ToLower(r.Stderr+r.Stdout), "already") {
			return fmt.Errorf("gortex config exclude add %s: %s", p, hLast(r.Stderr+"\n"+r.Stdout))
		}
		added = true
	}
	if !added {
		return nil
	}
	return os.WriteFile(marker, []byte(strings.Join(gortexExcludes, "\n")+"\n"), 0o600)
}

// gortexStart: the excludes (once), then `gortex daemon start --detach`; its output to a log file (no pipe that the
// detached daemon would keep open).
func gortexStart() error {
	home := gortexHome()
	if err := os.MkdirAll(filepath.Join(home, ".gortex", "cache"), 0o700); err != nil {
		return err
	}
	if err := gortexEnsureExcludes(home); err != nil {
		return err
	}
	logf, err := os.OpenFile(filepath.Join(home, "kriya-daemon-start.log"), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer logf.Close()
	cmd := exec.Command(gortexKriyaBin(), "daemon", "start", "--detach", "--tools", gortexTools)
	cmd.Env, cmd.Dir, cmd.Stdout, cmd.Stderr = gortexEnv(), home, logf, logf
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		if err != nil {
			b, _ := os.ReadFile(logf.Name())
			return fmt.Errorf("gortex daemon start: %v: %s", err, hLast(string(b)))
		}
	case <-time.After(60 * time.Second):
		_ = cmd.Process.Kill()
		return errors.New("gortex daemon start didn't return in 60 s")
	}
	return nil
}

func gortexAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	if runtime.GOOS == "linux" {
		b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
		if err != nil {
			return false
		}
		// A zombie is gone (its parent didn't reap it yet).
		if i := strings.LastIndexByte(string(b), ')'); i > 0 && i+2 < len(b) && b[i+2] == 'Z' {
			return false
		}
		return true
	}
	p, err := os.FindProcess(pid)
	return err == nil && p.Signal(syscall.Signal(0)) == nil
}

func gortexKill(pid int) {
	if p, err := os.FindProcess(pid); err == nil {
		_ = p.Kill() // SIGKILL
	}
	for i := 0; i < 20 && gortexAlive(pid); i++ {
		time.Sleep(100 * time.Millisecond)
	}
}

// gortexRSSOS: the process's resident memory in MB (Linux: VmRSS; macOS: ps).
func gortexRSSOS(pid int) int {
	if runtime.GOOS == "linux" {
		b, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
		if err != nil {
			return 0
		}
		return meminfoMB(string(b), "VmRSS:")
	}
	r := run(5*time.Second, "", "ps", "-o", "rss=", "-p", strconv.Itoa(pid))
	kb, _ := strconv.Atoi(strings.TrimSpace(r.Stdout))
	return kb / 1024
}

// gortexMemAvailOS: MemAvailable in MB (Linux), else -1 (unknown: no wait).
func gortexMemAvailOS() int {
	if runtime.GOOS != "linux" {
		return -1
	}
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return -1
	}
	if n := meminfoMB(string(b), "MemAvailable:"); n > 0 {
		return n
	}
	return -1
}

// meminfoMB: a "Key:   123 kB" line in MB.
func meminfoMB(s, key string) int {
	for _, l := range strings.Split(s, "\n") {
		if rest, ok := strings.CutPrefix(l, key); ok {
			f := strings.Fields(rest)
			if len(f) > 0 {
				kb, _ := strconv.Atoi(f[0])
				return kb / 1024
			}
		}
	}
	return 0
}
