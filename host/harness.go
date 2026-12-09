package main

// Harnesses installed on request (Kriya One EN1): Settings → Devices → Machines shows, per machine, which coding-agent
// harnesses are installed (engines.go) and an Install button for the missing ones; the button lands here (op
// `harness`). kriya-host installs the pinned version Kriya asks for, user-local, never with sudo, under
// <KRIYA_HOST_HOME>/harnesses (prefix/bin/<cli> is where findCLI looks first):
//
//   - npm, when Node.js and npm are on this machine: `npm install --prefix <prefix>/npm <package>@<version>`;
//   - native, when they are not: the harness's own platform package (each of them ships its CLI as a native binary in
//     an npm package per OS and CPU) straight from registry.npmjs.org, its sha512 checked against the registry's
//     `dist.integrity`, unpacked under <prefix>/<harness>/<version>.
//
// kriya-host knows the package names itself: Kriya sends only the harness and the version. The install runs in the
// background; its state (bytes so far, done, the error) is in the caps (`harnessSetup`), sent again as it changes.
// Uninstall removes only what this kriya-host installed (a user's own install is never touched).

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

type harnessPkg struct {
	Label string
	NPM   string // the package `npm install` takes
	Bin   string // the CLI's name
}

// The harnesses Kriya may install (the keys are the harness ids Kriya sends).
var harnessPkgs = map[string]harnessPkg{
	"claude":   {Label: "Claude Code", NPM: "@anthropic-ai/claude-code", Bin: "claude"},
	"codex":    {Label: "Codex", NPM: "@openai/codex", Bin: "codex"},
	// EN2: Antigravity CLI (harness_agy.go: Google's pinned native tar.gz + sha512, no npm package).
	"agy":      {Label: "Antigravity", NPM: "", Bin: "agy"},
	"opencode": {Label: "OpenCode", NPM: "opencode-ai", Bin: "opencode"},
	// EN1: Pi and Qwen Code (harness_piqwen.go: their native method is their GitHub release's standalone build).
	"pi":   {Label: "Pi", NPM: "@earendil-works/pi-coding-agent", Bin: "pi"},
	"qwen": {Label: "Qwen Code", NPM: "@qwen-code/qwen-code", Bin: "qwen"},
}

// harnessIDs: the harnesses in the order the caps list them.
var harnessIDs = []string{"claude", "codex", "agy", "opencode", "pi", "qwen"}

// OpenCode 2 moved to @opencode/cli (opencode-ai ended at 1.19.6): the package for the version Kriya asks for.
func harnessNPM(id, version string) string {
	if id == "opencode" && majorOf(version) >= 2 {
		return "@opencode/cli"
	}
	return harnessPkgs[id].NPM
}

func majorOf(v string) int {
	n := 0
	for _, r := range strings.TrimPrefix(v, "v") {
		if r < '0' || r > '9' {
			break
		}
		n = n*10 + int(r-'0')
	}
	return n
}

var reHarnessVersion = regexp.MustCompile(`^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.]{1,40})?$`)

// HarnessInstall: one install or uninstall, as the caps report it.
type HarnessInstall struct {
	Harness   string `json:"harness"`
	Version   string `json:"version,omitempty"`
	Action    string `json:"action"` // install, uninstall
	State     string `json:"state"`  // running, done, failed
	Method    string `json:"method,omitempty"`
	Bytes     int64  `json:"bytes,omitempty"`
	Total     int64  `json:"total,omitempty"`
	Error     string `json:"error,omitempty"`
	StartedAt string `json:"startedAt"`
	EndedAt   string `json:"endedAt,omitempty"`
}

// HarnessSetup: what Install can use on this machine, and the installs since this service started.
type HarnessSetup struct {
	Node   string `json:"node"` // `node --version`, "" when there is none
	NPM    bool   `json:"npm"`
	Prefix string `json:"prefix"`
	Native bool   `json:"native"` // this OS/CPU has native packages
	// gortex (a code graph as an MCP server) on this machine, its path: an OpenCode worker here gets it as a tool.
	Gortex string `json:"gortex,omitempty"`
	// gortex as Kriya installs and runs it here (gortex.go): the install, the daemon, the workers' MCP server.
	GortexSetup *GortexSetup     `json:"gortexSetup,omitempty"`
	Installs    []HarnessInstall `json:"installs"`
}

var hState struct {
	sync.Mutex
	installs map[string]*HarnessInstall
	node     string
	nodeAt   time.Time
	sentAt   time.Time
}

func harnessPrefix() string { return filepath.Join(baseDir(), "harnesses") }
func harnessBinDir() string { return filepath.Join(harnessPrefix(), "bin") }

// npmRegistry: registry.npmjs.org (KRIYA_HOST_NPM_REGISTRY for tests).
func npmRegistry() string {
	if r := os.Getenv("KRIYA_HOST_NPM_REGISTRY"); r != "" {
		return strings.TrimRight(r, "/")
	}
	return "https://registry.npmjs.org"
}

// nodeVersion: `node --version` here ("" without Node), looked up once a minute.
func nodeVersion() string {
	hState.Lock()
	defer hState.Unlock()
	if time.Since(hState.nodeAt) < time.Minute {
		return hState.node
	}
	hState.node, hState.nodeAt = "", time.Now()
	if p := findCLI("node"); p != "" {
		r := run(10*time.Second, "", p, "--version")
		if v := strings.TrimSpace(r.Stdout); r.Code == 0 && strings.HasPrefix(v, "v") && len(v) < 32 {
			hState.node = v
		}
	}
	return hState.node
}

func harnessSetupInfo() *HarnessSetup {
	node := nodeVersion()
	hs := &HarnessSetup{Node: node, NPM: node != "" && findCLI("npm") != "", Prefix: harnessPrefix(), Installs: []HarnessInstall{}}
	_, _, err := nativePkg("opencode", "1.0.0")
	hs.Native = err == nil
	hs.Gortex = findCLI("gortex")
	hs.GortexSetup = gortexSetupInfo()
	hState.Lock()
	for _, id := range harnessIDs {
		if i := hState.installs[id]; i != nil {
			hs.Installs = append(hs.Installs, *i)
		}
	}
	hState.Unlock()
	return hs
}

// installedBy: "kriya" when the CLI at p is one this kriya-host installed, else "user".
func installedBy(p string) string {
	if p == "" {
		return ""
	}
	pre := harnessPrefix() + string(filepath.Separator)
	if strings.HasPrefix(p, pre) {
		return "kriya"
	}
	if r, err := filepath.EvalSymlinks(p); err == nil && strings.HasPrefix(r, pre) {
		return "kriya"
	}
	return "user"
}

// nativePkg: the harness's platform package for this OS and CPU (its name and version on the registry).
func nativePkg(id, version string) (string, string, error) {
	arch := map[string]string{"amd64": "x64", "arm64": "arm64"}[runtime.GOARCH]
	goos := runtime.GOOS
	if arch == "" || (goos != "linux" && goos != "darwin" && goos != "windows") {
		return "", "", fmt.Errorf("no native package for %s/%s", goos, runtime.GOARCH)
	}
	win := map[string]string{"linux": "linux", "darwin": "darwin", "windows": "win32"}[goos]
	switch id {
	case "opencode":
		if majorOf(version) >= 2 {
			return "@opencode/cli-" + goos + "-" + arch, version, nil
		}
		return "opencode-" + goos + "-" + arch, version, nil
	case "codex":
		return "@openai/codex", version + "-" + win + "-" + arch, nil
	case "claude":
		return "@anthropic-ai/claude-code-" + win + "-" + arch, version, nil
	case "agy":
		if _, err := agySpecFor(goos, runtime.GOARCH, version); err != nil {
			return "", "", err
		}
		return "agy", version, nil
	case "pi", "qwen":
		if _, err := ghReleaseOf(id, version); err != nil {
			return "", "", err
		}
		return id, version, nil
	}
	return "", "", fmt.Errorf("unknown harness %q", id)
}

// opHarness starts an install or an uninstall in the background and answers at once.
func opHarness(c *Config, a map[string]any) (any, error) {
	id, action, version := sArg(a, "harness"), sArg(a, "action"), sArg(a, "version")
	pkg, ok := harnessPkgs[id]
	if !ok {
		return nil, fmt.Errorf("harness is claude, codex, agy, opencode, pi or qwen, not %q", id)
	}
	if action != "install" && action != "uninstall" {
		return nil, errors.New("action is install or uninstall")
	}
	if action == "install" && !reHarnessVersion.MatchString(version) {
		return nil, fmt.Errorf("%q isn't a version", version)
	}
	method := sArg(a, "method")
	if method != "" && method != "npm" && method != "native" {
		return nil, errors.New("method is npm or native")
	}
	if action == "install" && pkg.NPM == "" && method == "npm" {
		return nil, fmt.Errorf("%s is installed from its native download, not npm", pkg.Label)
	}
	hState.Lock()
	if hState.installs == nil {
		hState.installs = map[string]*HarnessInstall{}
	}
	if cur := hState.installs[id]; cur != nil && cur.State == "running" {
		hState.Unlock()
		return nil, fmt.Errorf("%s is being %sed already", pkg.Label, strings.TrimSuffix(cur.Action, "e"))
	}
	in := &HarnessInstall{Harness: id, Version: version, Action: action, State: "running", StartedAt: time.Now().UTC().Format(time.RFC3339)}
	hState.installs[id] = in
	hState.Unlock()
	if action == "install" {
		if method == "" {
			method = "native"
			if pkg.NPM != "" && nodeVersion() != "" && findCLI("npm") != "" {
				method = "npm"
			}
		}
		if method == "native" {
			if _, _, err := nativePkg(id, version); err != nil {
				if pkg.NPM == "" {
					harnessEnd(c, in, err)
				} else {
					harnessEnd(c, in, fmt.Errorf("Node.js is not installed on this machine and %s has no native package for it (%v): install Node.js (with npm) there, then Install again", pkg.Label, err))
				}
				return map[string]any{"ok": false, "state": "failed", "error": in.Error}, nil
			}
		}
		in.Method = method
	}
	go func() {
		var err error
		if action == "install" {
			err = harnessInstall(c, id, version, method, in)
		} else {
			err = harnessUninstall(id)
		}
		harnessEnd(c, in, err)
	}()
	capsNow()
	return map[string]any{"ok": true, "state": "running", "method": in.Method}, nil
}

func harnessEnd(c *Config, in *HarnessInstall, err error) {
	hState.Lock()
	in.EndedAt = time.Now().UTC().Format(time.RFC3339)
	if err != nil {
		in.State, in.Error = "failed", hLine(err.Error(), 400)
	} else {
		in.State = "done"
	}
	hState.Unlock()
	// The engines again (the new CLI and its version), then the caps.
	engState.Lock()
	engState.at = time.Time{}
	engState.Unlock()
	enginesRefresh(c, capsNow)
	capsNow()
}

func hLine(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return ' '
		}
		return r
	}, strings.TrimSpace(s))
	if len(s) > n {
		s = s[:n]
	}
	return s
}

// harnessProgress records the bytes so far; the caps go out at most every 2 s for it.
func harnessProgress(in *HarnessInstall, n, total int64) {
	hState.Lock()
	in.Bytes, in.Total = n, total
	send := time.Since(hState.sentAt) > 2*time.Second
	if send {
		hState.sentAt = time.Now()
	}
	hState.Unlock()
	if send {
		capsNow()
	}
}

func harnessInstall(c *Config, id, version, method string, in *HarnessInstall) error {
	pkg := harnessPkgs[id]
	if err := os.MkdirAll(harnessBinDir(), 0o755); err != nil {
		return err
	}
	var target string
	if method == "npm" {
		dir := filepath.Join(harnessPrefix(), "npm")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		npm := findCLI("npm")
		env := cleanEnv()
		if nd := filepath.Dir(findCLI("node")); nd != "." {
			env = append(withoutEnv(env, "PATH"), "PATH="+nd+string(os.PathListSeparator)+os.Getenv("PATH"))
		}
		args := []string{"install", "--prefix", dir, "--no-fund", "--no-audit", "--loglevel=error"}
		if id == "qwen" {
			args = append(args, "--omit=optional") // its Bun, sharp, node-pty and clipboard packages serve only its TUI
		}
		r := runEnv(15*time.Minute, env, "", npm, append(args, harnessNPM(id, version)+"@"+version)...)
		if r.Code != 0 {
			return fmt.Errorf("npm install %s@%s failed: %s", harnessNPM(id, version), version, hLast(r.Stderr+"\n"+r.Stdout))
		}
		target = filepath.Join(dir, "node_modules", ".bin", pkg.Bin)
		if runtime.GOOS == "windows" {
			target += ".cmd"
		}
	} else if id == "agy" {
		t, err := agyInstall(version, filepath.Join(harnessPrefix(), id, version), in)
		if err != nil {
			return err
		}
		target = t
	} else if id == "pi" || id == "qwen" {
		t, err := ghInstall(id, version, filepath.Join(harnessPrefix(), id, version), in)
		if err != nil {
			return err
		}
		target = t
	} else {
		dest := filepath.Join(harnessPrefix(), id, version)
		if err := nativeInstall(id, version, dest, in); err != nil {
			return err
		}
		t, err := findBin(dest, pkg.Bin)
		if err != nil {
			return err
		}
		target = t
	}
	if _, err := os.Stat(target); err != nil {
		return fmt.Errorf("the install has no %s CLI (%s)", pkg.Label, target)
	}
	link := linkBin
	if id == "qwen" && method == "native" {
		link = linkScript
	}
	if err := link(pkg.Bin, target); err != nil {
		return err
	}
	v := cliVersion(filepath.Join(harnessBinDir(), binName(pkg.Bin)))
	if v == "" {
		return fmt.Errorf("%s was installed but `%s --version` didn't answer", pkg.Label, pkg.Bin)
	}
	b, _ := json.Marshal(map[string]any{"harness": id, "version": v, "method": method, "target": target, "at": time.Now().UTC().Format(time.RFC3339)})
	_ = os.MkdirAll(filepath.Join(harnessPrefix(), id), 0o755)
	return writeFileAtomic(filepath.Join(harnessPrefix(), id, "installed.json"), b)
}

func hLast(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	return hLine(lines[len(lines)-1], 300)
}

func binName(b string) string {
	if runtime.GOOS == "windows" {
		return b + ".cmd"
	}
	return b
}

// findBin: the CLI inside an unpacked package (claude: ./claude; opencode: bin/opencode; codex: vendor/*/bin/codex).
func findBin(dir, bin string) (string, error) {
	names := []string{bin}
	if runtime.GOOS == "windows" {
		names = []string{bin + ".exe"}
	}
	for _, n := range names {
		for _, pat := range []string{n, filepath.Join("bin", n), filepath.Join("vendor", "*", "bin", n)} {
			m, _ := filepath.Glob(filepath.Join(dir, "package", pat))
			for _, p := range m {
				if st, err := os.Stat(p); err == nil && st.Mode().IsRegular() {
					return p, nil
				}
			}
		}
	}
	return "", fmt.Errorf("the package has no %s", bin)
}

// linkBin puts the CLI at prefix/bin/<bin> (a symlink; Windows: a .cmd that runs it).
func linkBin(bin, target string) error {
	p := filepath.Join(harnessBinDir(), binName(bin))
	_ = os.Remove(p)
	if runtime.GOOS == "windows" {
		return os.WriteFile(p, []byte("@echo off\r\n\""+target+"\" %*\r\n"), 0o755)
	}
	return os.Symlink(target, p)
}

func harnessUninstall(id string) error {
	pkg := harnessPkgs[id]
	link := filepath.Join(harnessBinDir(), binName(pkg.Bin))
	_, err1 := os.Lstat(link)
	_, err2 := os.Stat(filepath.Join(harnessPrefix(), id))
	if err1 != nil && err2 != nil {
		return fmt.Errorf("%s was not installed by Kriya on this machine (an install of its own is left alone)", pkg.Label)
	}
	if id == "agy" {
		agyUninstallLocal()
	}
	_ = os.Remove(link)
	if err := os.RemoveAll(filepath.Join(harnessPrefix(), id)); err != nil {
		return err
	}
	if id == "opencode" {
		_ = os.RemoveAll(filepath.Join(harnessPrefix(), "opencode-cache")) // the providers it downloaded (engine.go)
	}
	if pkg.NPM != "" {
		_ = os.RemoveAll(filepath.Join(harnessPrefix(), "npm", "node_modules", filepath.FromSlash(pkg.NPM)))
	}
	if id == "opencode" {
		_ = os.RemoveAll(filepath.Join(harnessPrefix(), "npm", "node_modules", "@opencode"))
	}
	for _, b := range []string{pkg.Bin, pkg.Bin + ".cmd", pkg.Bin + ".ps1"} {
		_ = os.Remove(filepath.Join(harnessPrefix(), "npm", "node_modules", ".bin", b))
	}
	return nil
}

var harnessHTTP = &http.Client{Timeout: 30 * time.Minute}

// nativeInstall fetches the platform package from the registry, checks its sha512 and unpacks it at dest.
func nativeInstall(id, version, dest string, in *HarnessInstall) error {
	name, ver, err := nativePkg(id, version)
	if err != nil {
		return err
	}
	reg := npmRegistry()
	metaURL := reg + "/" + strings.Replace(url.PathEscape(name), "%40", "@", 1) + "/" + url.PathEscape(ver)
	resp, err := harnessHTTP.Get(metaURL)
	if err != nil {
		return fmt.Errorf("can't reach the npm registry: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("the npm registry has no %s@%s (HTTP %d)", name, ver, resp.StatusCode)
	}
	var meta struct {
		Dist struct {
			Tarball   string `json:"tarball"`
			Integrity string `json:"integrity"`
		} `json:"dist"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&meta); err != nil {
		return fmt.Errorf("the npm registry's answer for %s@%s: %v", name, ver, err)
	}
	want, ok := strings.CutPrefix(meta.Dist.Integrity, "sha512-")
	if !ok {
		return fmt.Errorf("%s@%s has no sha512 integrity on the registry", name, ver)
	}
	tu, err := url.Parse(meta.Dist.Tarball)
	ru, _ := url.Parse(reg)
	if err != nil || tu.Host != ru.Host || tu.Scheme != ru.Scheme {
		return fmt.Errorf("the tarball of %s@%s is not on %s", name, ver, ru.Host)
	}
	tmp, err := os.MkdirTemp(harnessPrefix(), ".dl-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	tgz := filepath.Join(tmp, "pkg.tgz")
	if err := download(meta.Dist.Tarball, tgz, in); err != nil {
		return err
	}
	f, err := os.Open(tgz)
	if err != nil {
		return err
	}
	h := sha512.New()
	_, err = io.Copy(h, f)
	f.Close()
	if err != nil {
		return err
	}
	if got := base64.StdEncoding.EncodeToString(h.Sum(nil)); got != want {
		return fmt.Errorf("%s@%s failed its integrity check (sha512 differs from the registry's): not installed", name, ver)
	}
	out := filepath.Join(tmp, "out")
	if err := untgz(tgz, out); err != nil {
		return fmt.Errorf("unpacking %s@%s: %v", name, ver, err)
	}
	_ = os.RemoveAll(dest)
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	return os.Rename(out, dest)
}

func download(u, to string, in *HarnessInstall) error {
	resp, err := harnessHTTP.Get(u)
	if err != nil {
		return fmt.Errorf("download: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("download: HTTP %d", resp.StatusCode)
	}
	f, err := os.Create(to)
	if err != nil {
		return err
	}
	defer f.Close()
	var n int64
	buf := make([]byte, 256<<10)
	for {
		k, rerr := resp.Body.Read(buf)
		if k > 0 {
			if _, err := f.Write(buf[:k]); err != nil {
				return err
			}
			n += int64(k)
			if n > 2<<30 {
				return errors.New("download: larger than 2 GB")
			}
			harnessProgress(in, n, resp.ContentLength)
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return fmt.Errorf("download: %v", rerr)
		}
	}
	return f.Close()
}

// untgz unpacks a package: regular files and folders only, every path inside dir.
func untgz(src, dir string) error {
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
			return nil
		}
		if err != nil {
			return err
		}
		name := filepath.FromSlash(strings.TrimPrefix(hd.Name, "./"))
		p := filepath.Join(dir, name)
		if filepath.IsAbs(name) || !strings.HasPrefix(p, filepath.Clean(dir)+string(filepath.Separator)) {
			return fmt.Errorf("bad path %q in the package", hd.Name)
		}
		switch hd.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(p, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				return err
			}
			mode := os.FileMode(0o644)
			if hd.Mode&0o111 != 0 {
				mode = 0o755
			}
			w, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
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
		default:
			// Links and devices are not unpacked (none of the harness packages has any).
		}
	}
}
