//go:build !windows

package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// gortex on a joined machine (gortex.go): the pinned install from a fake release, the job repo's tracking, the
// savings, the supervisor's memory limit. The test binary stands in for gortex ("fakegortex", below): its daemon is a
// unix socket listener of its own, its state files in its HOME (the gortex home).

func init() {
	// Before TestMain (jobs_test.go): the test binary as gortex.
	if len(os.Args) >= 2 && os.Args[1] == "fakegortex" {
		os.Exit(fakeGortex(os.Args[2:]))
	}
}

func fakeGortex(args []string) int {
	h := os.Getenv("HOME")
	cache := filepath.Join(h, ".gortex", "cache")
	sock, pidf := filepath.Join(cache, "daemon.sock"), filepath.Join(cache, "daemon.pid")
	note := func(file, s string) {
		f, err := os.OpenFile(filepath.Join(h, file), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err == nil {
			fmt.Fprintln(f, s)
			f.Close()
		}
	}
	if len(args) == 0 {
		return 2
	}
	if args[0] != "daemon-serve" {
		note("calls.log", strings.Join(args, " "))
	}
	for _, k := range []string{"XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CONFIG_HOME"} {
		if os.Getenv(k) != "" {
			fmt.Fprintln(os.Stderr, "fakegortex: "+k+" is set")
			return 7
		}
	}
	if os.Getenv("GORTEX_TELEMETRY") != "0" || filepath.Base(h) != "gortex-home" {
		fmt.Fprintln(os.Stderr, "fakegortex: bad env")
		return 7
	}
	sub := strings.Join(args[:min(2, len(args))], " ")
	switch {
	case args[0] == "version":
		fmt.Println("gortex v" + firstNonEmpty(os.Getenv("FAKE_GORTEX_VERSION"), "0.0.1") + "+fake")
	case sub == "daemon start":
		_ = os.MkdirAll(cache, 0o755)
		exe, _ := os.Executable()
		cmd := exec.Command(exe, "fakegortex", "daemon-serve")
		cmd.Env = os.Environ()
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := cmd.Start(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		note("daemon-env", "GOMEMLIMIT="+os.Getenv("GOMEMLIMIT")+" args="+strings.Join(args, " "))
		for i := 0; i < 100; i++ {
			if c, err := net.Dial("unix", sock); err == nil {
				c.Close()
				fmt.Printf("[gortex daemon] detached (pid %d)\n", cmd.Process.Pid)
				return 0
			}
			time.Sleep(50 * time.Millisecond)
		}
		return 1
	case args[0] == "daemon-serve":
		_ = os.Remove(sock)
		me := strconv.Itoa(os.Getpid())
		_ = os.WriteFile(pidf, []byte(me+"\n"), 0o644)
		ln, err := net.Listen("unix", sock)
		if err != nil {
			return 1
		}
		go func() {
			for {
				c, err := ln.Accept()
				if err != nil {
					return
				}
				c.Close()
			}
		}()
		for end := time.Now().Add(3 * time.Minute); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
			if b, _ := os.ReadFile(pidf); strings.TrimSpace(string(b)) != me {
				break
			}
		}
		ln.Close()
	case sub == "daemon status":
		if c, err := net.Dial("unix", sock); err == nil {
			c.Close()
			fmt.Println(`{"pid":1}`)
			return 0
		}
		return 1
	case sub == "daemon stop":
		if b, err := os.ReadFile(pidf); err == nil {
			if pid, _ := strconv.Atoi(strings.TrimSpace(string(b))); pid > 0 {
				_ = syscall.Kill(pid, syscall.SIGKILL)
			}
		}
		_ = os.Remove(pidf)
		_ = os.Remove(sock)
	case args[0] == "track" && len(args) > 1:
		note("tracked.log", "track "+args[1])
		fmt.Println("[gortex] tracked " + args[1] + " (via daemon)")
	case args[0] == "untrack" && len(args) > 1:
		note("tracked.log", "untrack "+args[1])
	case args[0] == "repos":
		fmt.Println(`[{"name":"r","path":"/x/r","indexed":true,"stale":false,"last_indexed":"2026-12-06T10:00:00Z"}]`)
	case args[0] == "savings":
		fmt.Println(`{"tokens_saved":1000,"tokens_returned":200,"calls_counted":7,"cost_avoided_usd":{"claude-opus-5":0.25,"gpt-5.5":0.1}}`)
	case sub == "config exclude" && len(args) == 5:
		note("excludes.log", args[4])
	case args[0] == "mcp":
		return fakeGortexMCP(sock)
	default:
		return 2
	}
	return 0
}

// fakeGortexMCP: `gortex mcp` (it needs the daemon); tools/call "hang" never answers, "die" exits; the answer names
// the folder it runs in.
func fakeGortexMCP(sock string) int {
	if c, err := net.Dial("unix", sock); err != nil {
		fmt.Fprintln(os.Stderr, "gortex daemon is unavailable")
		return 1
	} else {
		c.Close()
	}
	cwd, _ := os.Getwd()
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 1<<20), 16<<20)
	for sc.Scan() {
		var m struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				Name            string `json:"name"`
				ProtocolVersion string `json:"protocolVersion"`
			} `json:"params"`
		}
		if json.Unmarshal(sc.Bytes(), &m) != nil || m.ID == nil {
			continue
		}
		var r any
		switch m.Method {
		case "initialize":
			r = map[string]any{"protocolVersion": m.Params.ProtocolVersion, "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]any{"name": "gortex", "version": "fake"}}
		case "tools/list":
			r = map[string]any{"tools": []any{map[string]any{"name": "explore", "inputSchema": map[string]any{"type": "object"}}, map[string]any{"name": "search_symbols", "inputSchema": map[string]any{"type": "object"}}}}
		case "tools/call":
			switch m.Params.Name {
			case "hang":
				continue
			case "die":
				os.Exit(3)
			}
			r = map[string]any{"content": []any{map[string]any{"type": "text", "text": "answer from gortex: " + m.Params.Name + " cwd=" + cwd}}}
		default:
			r = map[string]any{}
		}
		b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": r})
		os.Stdout.Write(append(b, '\n'))
	}
	return 0
}

// gortexHost: an isolated kriya-host (harnessHost) with the supervisor's timing shortened; its daemon stopped after.
func gortexHost(t *testing.T) *Config {
	t.Helper()
	c := harnessHost(t)
	oldTick, oldBase := gortexTick, gortexBackoffBase
	gortexTick, gortexBackoffBase = 100*time.Millisecond, 300*time.Millisecond
	gortexResetForTest()
	t.Cleanup(func() {
		gortexResetForTest()
		if p := gortexPid(); p > 0 {
			_ = syscall.Kill(p, syscall.SIGKILL)
		}
		gortexTick, gortexBackoffBase = oldTick, oldBase
	})
	return c
}

// installFakeGortex: kriya's gortex as if installed (the test binary behind a script).
func installFakeGortex(t *testing.T) string {
	t.Helper()
	exe, _ := os.Executable()
	dir := filepath.Join(harnessPrefix(), "gortex", "0.0.1")
	writeTok(t, filepath.Join(dir, "gortex"), fmt.Sprintf("#!/bin/sh\nexec %s fakegortex \"$@\"\n", shq(exe)), 0o755)
	if err := os.MkdirAll(harnessBinDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.Symlink(filepath.Join(dir, "gortex"), filepath.Join(harnessBinDir(), "gortex"))
	writeTok(t, filepath.Join(harnessPrefix(), "gortex", "installed.json"), `{"version":"0.0.1"}`, 0o644)
	return filepath.Join(harnessBinDir(), "gortex")
}

// fakeGortexRelease serves gortex_<os>_<arch>.tar.gz of version 0.0.1 and pins its sha256 (or a wrong one).
func fakeGortexRelease(t *testing.T, badSum bool) {
	t.Helper()
	exe, _ := os.Executable()
	body := tgz(t, map[string]string{"gortex": fmt.Sprintf("#!/bin/sh\nexec %s fakegortex \"$@\"\n", shq(exe)), "README.md": "hi"})
	sum := sha256.Sum256(body)
	if badSum {
		sum[0] ^= 1
	}
	asset := "gortex_" + runtime.GOOS + "_" + runtime.GOARCH + ".tar.gz"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v0.0.1/"+asset {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Length", fmt.Sprint(len(body)))
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	t.Setenv("KRIYA_HOST_GORTEX_BASE", srv.URL)
	old := gortexPins["0.0.1"]
	gortexPins["0.0.1"] = map[string]string{runtime.GOOS + "/" + runtime.GOARCH: hex.EncodeToString(sum[:])}
	t.Cleanup(func() {
		if old == nil {
			delete(gortexPins, "0.0.1")
		} else {
			gortexPins["0.0.1"] = old
		}
	})
}

func waitGortexInstall(t *testing.T) HarnessInstall {
	t.Helper()
	var in HarnessInstall
	waitFor(t, "the gortex install to end", 30*time.Second, func() bool {
		gState.Lock()
		defer gState.Unlock()
		if p := gState.install; p != nil && p.State != "running" {
			in = *p
			return true
		}
		return false
	})
	return in
}

func TestGortexInstallAndUninstall(t *testing.T) {
	c := gortexHost(t)
	fakeGortexRelease(t, false)
	if findCLI("gortex") != "" {
		t.Fatal("gortex before the install")
	}
	r := call(t, c, "gortex", map[string]any{"action": "install", "version": "0.0.1"})
	if r["ok"] != true || r["state"] != "running" {
		t.Fatal(r)
	}
	in := waitGortexInstall(t)
	if in.State != "done" || in.Bytes == 0 || in.Harness != "gortex" {
		t.Fatalf("%+v", in)
	}
	if p := findCLI("gortex"); p != filepath.Join(harnessBinDir(), "gortex") {
		t.Fatalf("found %q", p)
	}
	// Only the binary is unpacked.
	if ents, _ := os.ReadDir(filepath.Join(harnessPrefix(), "gortex", "0.0.1")); len(ents) != 1 || ents[0].Name() != "gortex" {
		t.Fatalf("unpacked %v", ents)
	}
	if st, err := os.Stat(filepath.Join(harnessPrefix(), "gortex", "0.0.1", "gortex")); err != nil || st.Mode().Perm() != 0o755 {
		t.Fatal(st, err)
	}
	if _, err := os.Stat(filepath.Join(harnessPrefix(), "gortex", "installed.json")); err != nil {
		t.Fatal(err)
	}
	hs := harnessSetupInfo()
	g := hs.GortexSetup
	if g == nil || g.By != "kriya" || g.Version != "0.0.1" || g.Pinned != gortexPinned || g.Home != gortexHome() || len(g.MCP) != 2 || g.MCP[1] != "gortex-mcp" || g.Daemon.State != "off" || g.Install == nil || g.Install.State != "done" {
		t.Fatalf("%+v", g)
	}
	if hs.Gortex != filepath.Join(harnessBinDir(), "gortex") {
		t.Fatal(hs.Gortex)
	}
	// The caps' JSON names.
	b, _ := json.Marshal(hs)
	for _, k := range []string{`"gortexSetup":{`, `"by":"kriya"`, `"pinned":"0.64.11"`, `"supported":`, `"home":`, `"mcp":[`, `"daemon":{"state":"off"`} {
		if !strings.Contains(string(b), k) {
			t.Fatalf("no %s in %s", k, b)
		}
	}
	// Uninstall keeps gortex's data; purge removes it.
	writeTok(t, filepath.Join(gortexHome(), ".gortex", "sidecar.sqlite"), "db", 0o600)
	call(t, c, "gortex", map[string]any{"action": "uninstall"})
	if in := waitGortexInstall(t); in.State != "done" || in.Action != "uninstall" {
		t.Fatalf("%+v", in)
	}
	if findCLI("gortex") != "" {
		t.Fatal("still there")
	}
	if _, err := os.Stat(filepath.Join(gortexHome(), ".gortex", "sidecar.sqlite")); err != nil {
		t.Fatal("the data went too", err)
	}
	installFakeGortex(t)
	call(t, c, "gortex", map[string]any{"action": "uninstall", "purge": true})
	waitGortexInstall(t)
	if _, err := os.Stat(gortexHome()); err == nil {
		t.Fatal("purge left the gortex home")
	}
	call(t, c, "gortex", map[string]any{"action": "uninstall"})
	if in := waitGortexInstall(t); in.State != "failed" || !strings.Contains(in.Error, "not installed by Kriya") {
		t.Fatalf("%+v", in)
	}
}

func TestGortexInstallRefusesBadSumAndUnknowns(t *testing.T) {
	c := gortexHost(t)
	fakeGortexRelease(t, true)
	call(t, c, "gortex", map[string]any{"action": "install", "version": "0.0.1"})
	in := waitGortexInstall(t)
	if in.State != "failed" || !strings.Contains(in.Error, "sha256") || !strings.Contains(in.Error, "deleted") {
		t.Fatalf("%+v", in)
	}
	if findCLI("gortex") != "" {
		t.Fatal("installed anyway")
	}
	if ents, _ := os.ReadDir(filepath.Join(harnessPrefix())); len(ents) > 0 {
		for _, e := range ents {
			if strings.HasPrefix(e.Name(), ".dl-") || e.Name() == "gortex" {
				t.Fatalf("left %s", e.Name())
			}
		}
	}
	for _, a := range []map[string]any{{"action": "install", "version": "9.9.9"}, {"action": "install", "version": "x; rm"}, {"action": "explode"}} {
		b, _ := json.Marshal(a)
		if _, err := dispatch(c, "gortex", b); err == nil {
			t.Fatalf("%v accepted", a)
		}
	}
	if _, _, err := gortexAsset(gortexPinned, "windows", "amd64"); err == nil || !strings.Contains(err.Error(), "windows/amd64") {
		t.Fatal(err)
	}
	if u, sum, err := gortexAsset(gortexPinned, "linux", "arm64"); err != nil || sum != "4a6d0ed502673c86451608ad625b52601054a630af627de911a7c6f9d01eeeb0" || !strings.HasSuffix(u, "/v0.64.11/gortex_linux_arm64.tar.gz") {
		t.Fatal(u, sum, err)
	}
	t.Setenv("KRIYA_HOST_GORTEX_BASE", "")
	if u, _, _ := gortexAsset(gortexPinned, "darwin", "amd64"); u != "https://github.com/zzet/gortex/releases/download/v0.64.11/gortex_darwin_amd64.tar.gz" {
		t.Fatal(u)
	}
}

func TestGortexNormalizeRemote(t *testing.T) {
	for in, want := range map[string]string{
		"git@github.com:Owner/Name.git":                "github.com/Owner/Name",
		"https://github.com/owner/name":                "github.com/owner/name",
		"https://user:tok@GitHub.com/owner/name.git/":  "github.com/owner/name",
		"ssh://git@github.com/owner/name.git":          "github.com/owner/name",
		"github.com/owner/name":                        "github.com/owner/name",
		"http://gitlab.example.com:8080/g/sub/r.git\n": "gitlab.example.com:8080/g/sub/r",
	} {
		if got := normalizeRemote(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

// gitRepo: a checkout in the job root with origin set and n files added.
func gitRepo(t *testing.T, c *Config, name, origin string, n int) string {
	t.Helper()
	dir := filepath.Join(c.Root, name)
	for i := 0; i < n; i++ {
		writeTok(t, filepath.Join(dir, fmt.Sprintf("f%d.go", i)), "package x\n", 0o644)
	}
	for _, args := range [][]string{{"init", "-q"}, {"remote", "add", "origin", origin}, {"add", "."}} {
		if r := run(20*time.Second, "", "git", append([]string{"-C", dir}, args...)...); r.Code != 0 {
			t.Skip("git: " + r.Stderr)
		}
	}
	return dir
}

func trackedLog(t *testing.T) string {
	b, _ := os.ReadFile(filepath.Join(gortexHome(), "tracked.log"))
	return string(b)
}

func TestGortexTrack(t *testing.T) {
	c := gortexHost(t)
	installFakeGortex(t)
	repos := []any{"github.com/owner/a", "github.com/owner/b", "github.com/owner/c", "github.com/owner/d"}
	a := gitRepo(t, c, "a", "git@github.com:Owner/A.git", 2)
	// Not one of the selected repos: refused, not an error.
	r := call(t, c, "gortex", map[string]any{"action": "track", "folder": a, "repos": []any{"github.com/owner/zzz"}})
	if r["ok"] != false || r["tracked"] != false || r["why"] != a+" is not one of the repos selected for the code graph" {
		t.Fatal(r)
	}
	for _, f := range []string{"relative/path", c.Root, "/etc"} {
		if r := call(t, c, "gortex", map[string]any{"action": "track", "folder": f, "repos": repos}); r["tracked"] != false {
			t.Fatal(f, r)
		}
	}
	start := time.Now()
	r = call(t, c, "gortex", map[string]any{"action": "track", "folder": a, "repos": repos})
	if r["ok"] != true || r["tracked"] != true || r["note"] != "indexing in the background" || time.Since(start) > 3*time.Second {
		t.Fatal(r, time.Since(start))
	}
	waitFor(t, "the track", 20*time.Second, func() bool { return strings.Contains(trackedLog(t), "track "+a+"\n") })
	g := gortexSetupInfo()
	if g.Daemon.State != "up" || g.Daemon.Pid == 0 {
		t.Fatalf("%+v", g.Daemon)
	}
	// The daemon got its memory limit, the tools, and the excludes came first (once).
	env, _ := os.ReadFile(filepath.Join(gortexHome(), "daemon-env"))
	if !strings.Contains(string(env), "GOMEMLIMIT=1536MiB args=daemon start --detach --tools nav,+explain_change_impact") {
		t.Fatal(string(env))
	}
	ex, _ := os.ReadFile(filepath.Join(gortexHome(), "excludes.log"))
	if strings.Count(string(ex), "\n") != len(gortexExcludes) || !strings.Contains(string(ex), "**/go.sum\n") {
		t.Fatal(string(ex))
	}
	if runtime.GOOS == "linux" {
		if b, _ := os.ReadFile(fmt.Sprintf("/proc/%d/oom_score_adj", g.Daemon.Pid)); strings.TrimSpace(string(b)) != "900" {
			t.Errorf("oom_score_adj %q", b)
		}
	}
	// At most 3 job repos: the 4th untracks the least recently used one (b, since a was tracked again).
	b := gitRepo(t, c, "b", "https://github.com/owner/b", 1)
	cc := gitRepo(t, c, "c", "https://github.com/owner/c.git", 1)
	d := gitRepo(t, c, "d", "https://github.com/owner/d", 1)
	for _, f := range []string{b, cc, a, d} {
		if r := call(t, c, "gortex", map[string]any{"action": "track", "folder": f, "repos": repos}); r["tracked"] != true {
			t.Fatal(f, r)
		}
		waitFor(t, "the track of "+f, 20*time.Second, func() bool { return strings.HasSuffix(trackedLog(t), "track "+f+"\n") })
	}
	if !strings.Contains(trackedLog(t), "untrack "+b+"\n") || strings.Contains(trackedLog(t), "untrack "+a) {
		t.Fatal(trackedLog(t))
	}
	if fs := gortexTrackedFolders(); strings.Join(fs, ",") != strings.Join([]string{d, a, cc}, ",") {
		t.Fatal(fs)
	}
	// Too many files: refused, with the reason.
	t.Setenv("KRIYA_HOST_GORTEX_MAX_FILES", "1")
	r = call(t, c, "gortex", map[string]any{"action": "track", "folder": a, "repos": repos})
	if r["tracked"] != false || !strings.Contains(fmt.Sprint(r["why"]), "2 files") {
		t.Fatal(r)
	}
	// status: the block and the repos.
	s := call(t, c, "gortex", map[string]any{"action": "status"})
	if s["by"] != "kriya" || s["repos"] == nil || len(s["repos"].([]any)) != 1 {
		t.Fatal(s)
	}
}

func TestGortexTrackWithoutKriyaGortex(t *testing.T) {
	c := gortexHost(t)
	a := gitRepo(t, c, "a", "git@github.com:owner/a.git", 1)
	r := call(t, c, "gortex", map[string]any{"action": "track", "folder": a, "repos": []any{"github.com/owner/a"}})
	if r["tracked"] != false || !strings.Contains(fmt.Sprint(r["why"]), "not installed") {
		t.Fatal(r)
	}
}

func TestGortexSupervisorMemoryKill(t *testing.T) {
	gortexHost(t)
	installFakeGortex(t)
	oldRSS, oldAvail := gortexRSS, gortexMemAvail
	t.Cleanup(func() { gortexRSS, gortexMemAvail = oldRSS, oldAvail })
	rss := 500
	gortexRSS = func(int) int { return rss }
	// Not enough memory free: it waits.
	gortexMemAvail = func() int { return 1000 }
	gState.Lock()
	gState.wanted = true
	gState.Unlock()
	gortexStep()
	if d := gortexDaemonInfo(); d.State != "memory" || d.Pid != 0 {
		t.Fatalf("%+v", d)
	}
	st := readGortexState()
	if st.State != "memory" || !strings.Contains(statusTextOf(st, time.Now()), "waiting for free memory") {
		t.Fatalf("%+v", st)
	}
	gortexMemAvail = func() int { return 64000 }
	gortexStep()
	if d := gortexDaemonInfo(); d.State != "starting" || d.Pid == 0 {
		t.Fatalf("%+v", d)
	}
	gortexStep()
	d := gortexDaemonInfo()
	if d.State != "up" || d.RssMB != 500 || d.PeakMB != 500 {
		t.Fatalf("%+v", d)
	}
	pid := d.Pid
	// Above the hard limit: killed, and restarted after the backoff.
	rss = 4000
	gortexStep()
	d = gortexDaemonInfo()
	if d.State != "backoff" || d.LastKill != "used 4000 MB (limit 3072 MB)" || d.Restarts != 1 || d.NextTryAt == "" || d.PeakMB != 4000 {
		t.Fatalf("%+v", d)
	}
	waitFor(t, "the kill", 5*time.Second, func() bool { return !gortexAlive(pid) })
	st = readGortexState()
	if txt := statusTextOf(st, time.Now()); !strings.Contains(txt, "unavailable: it was stopped after it used 4000 MB (limit 3072 MB); Kriya restarts it at ") {
		t.Fatal(txt)
	}
	rss = 300
	gortexStep() // still in the backoff
	if d := gortexDaemonInfo(); d.State != "backoff" {
		t.Fatalf("%+v", d)
	}
	time.Sleep(gortexBackoffBase + 50*time.Millisecond)
	gortexStep()
	if d := gortexDaemonInfo(); d.State != "starting" || d.Pid == pid {
		t.Fatalf("%+v", d)
	}
	// Died on its own: restarted with the next (doubled) backoff.
	_ = syscall.Kill(gortexDaemonInfo().Pid, syscall.SIGKILL)
	waitFor(t, "the death", 5*time.Second, func() bool { return !gortexAlive(gortexPid()) })
	gortexStep()
	d = gortexDaemonInfo()
	if d.State != "backoff" || d.Restarts != 2 {
		t.Fatalf("%+v", d)
	}
	next, _ := time.Parse(time.RFC3339Nano, d.NextTryAt)
	if w := time.Until(next); w < gortexBackoffBase || w > 2*gortexBackoffBase+100*time.Millisecond {
		t.Fatalf("backoff %s", w)
	}
}

func TestGortexStatusText(t *testing.T) {
	now := time.Date(2026, 12, 6, 10, 0, 0, 0, time.Local)
	ms := func(t time.Time) json.RawMessage { return json.RawMessage(strconv.FormatInt(t.UnixMilli(), 10)) }
	for _, c := range []struct {
		st   *gortexStateFile
		want string
	}{
		{&gortexStateFile{State: "starting", Since: ms(now.Add(-12 * time.Second))}, "The code graph (gortex) is warming up (started 12 s ago); try again in a minute. Use Read/Grep meanwhile."},
		{&gortexStateFile{State: "backoff", Note: "it was stopped after it used 3400 MB (limit 3072 MB)", NextTryAt: ms(now.Add(5 * time.Minute))}, "The code graph (gortex) is unavailable: it was stopped after it used 3400 MB (limit 3072 MB); Kriya restarts it at 10:05. Use Read/Grep meanwhile."},
		{&gortexStateFile{State: "memory", NextTryAt: ms(now)}, "The code graph (gortex) is waiting for free memory before it starts; next try at 10:00. Use Read/Grep meanwhile."},
		{&gortexStateFile{State: "off"}, "The code graph (gortex) is off (Settings → Code & files → Code tools). Use Read/Grep meanwhile."},
		{nil, "The code graph (gortex) is warming up or unavailable; try again in a minute. Use Read/Grep meanwhile."},
		// The Node supervisor's timestamps are numbers; RFC 3339 strings are read too.
		{&gortexStateFile{State: "starting", Since: json.RawMessage(`"` + now.Add(-3*time.Second).Format(time.RFC3339) + `"`)}, "The code graph (gortex) is warming up (started 3 s ago); try again in a minute. Use Read/Grep meanwhile."},
	} {
		if got := statusTextOf(c.st, now); got != c.want {
			t.Errorf("got  %s\nwant %s", got, c.want)
		}
	}
}

func TestGortexSavings(t *testing.T) {
	c := gortexHost(t)
	installFakeGortex(t)
	py := findCLI("python3")
	if py != "" {
		db := filepath.Join(gortexHome(), ".gortex", "sidecar.sqlite")
		_ = os.MkdirAll(filepath.Dir(db), 0o755)
		mk := `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
c.execute("CREATE TABLE savings_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL DEFAULT 0, session_id TEXT NOT NULL DEFAULT '', tool TEXT NOT NULL DEFAULT '', repo TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', client TEXT NOT NULL DEFAULT '', returned INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0)")
c.executemany("INSERT INTO savings_events(repo,returned,saved) VALUES (?,?,?)",[("a",10,100),("a",20,300),("b",5,50)])
c.commit()`
		if r := run(20*time.Second, "", py, "-I", "-c", mk, db); r.Code != 0 {
			t.Fatal(r.Stderr)
		}
	}
	r := call(t, c, "gortex", map[string]any{"action": "savings"})
	tot := r["total"].(map[string]any)
	if tot["saved"] != 1000.0 || tot["returned"] != 200.0 || tot["calls"] != 7.0 || tot["usd"] != 0.25 || r["model"] != "claude-opus-5" {
		t.Fatal(r)
	}
	by := r["byRepo"].([]any)
	if py == "" {
		if r["source"] != "cli" || len(by) != 0 {
			t.Fatal(r)
		}
		t.Log("no python3 here: byRepo from the CLI only")
		return
	}
	if r["source"] != "sqlite" || len(by) != 2 || fmt.Sprint(by[0]) != "map[calls:2 repo:a returned:30 saved:400]" {
		t.Fatal(r)
	}
	// Without python3: the CLI's totals only.
	t.Setenv("PATH", "/nonexistent")
	r = call(t, c, "gortex", map[string]any{"action": "savings"})
	if r["source"] != "cli" || len(r["byRepo"].([]any)) != 0 {
		t.Fatal(r)
	}
}

func TestGortexGuardHome(t *testing.T) {
	f := newGuardFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", Network: "model"}, f.job(), "landlock")
	if err != nil {
		t.Fatal(err)
	}
	if contains(pl.Runtime, gortexHome()) {
		t.Fatal("no gortex home yet, granted anyway")
	}
	if err := os.MkdirAll(filepath.Join(gortexHome(), ".gortex", "cache"), 0o700); err != nil {
		t.Fatal(err)
	}
	pl, _ = resolveGuard(f.c, &GuardPolicy{Mode: "guard", Network: "model"}, f.job(), "landlock")
	if !contains(pl.Runtime, gortexHome()) || !contains(pl.Blocked, baseDir()) {
		t.Fatalf("runtime %v", pl.Runtime)
	}
}

// A host worker usually works in a repo in the user's home (~/src/<repo>, a worktree of it), not in its job folder:
// that is tracked when its origin is a selected repo (a subfolder or a worktree gives the checkout's top); the home
// itself and folders outside it never are.
func TestGortexTrackRepoInHome(t *testing.T) {
	c := gortexHost(t)
	installFakeGortex(t)
	home := t.TempDir()
	t.Setenv("HOME", home)
	repo := filepath.Join(home, "src", "kriya")
	writeTok(t, filepath.Join(repo, "server", "a.ts"), "export const a = 1;\n", 0o644)
	for _, args := range [][]string{{"init", "-q"}, {"remote", "add", "origin", "git@github.com:owner/kriya.git"}, {"add", "."}, {"-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "i"}} {
		if r := run(20*time.Second, "", "git", append([]string{"-C", repo}, args...)...); r.Code != 0 {
			t.Skip("git: " + r.Stderr)
		}
	}
	wt := filepath.Join(home, "worktrees", "kriya-x")
	if r := run(20*time.Second, "", "git", "-C", repo, "worktree", "add", "-q", wt); r.Code != 0 {
		t.Skip("git worktree: " + r.Stderr)
	}
	repos := []any{"github.com/owner/kriya"}
	real := func(p string) string { r, _ := filepath.EvalSymlinks(p); return r }
	for _, f := range []string{repo, filepath.Join(repo, "server"), wt} {
		r := call(t, c, "gortex", map[string]any{"action": "track", "folder": f, "repos": repos})
		if r["tracked"] != true {
			t.Fatal(f, r)
		}
	}
	got := gortexTrackedFolders()
	if len(got) != 2 || got[0] != real(wt) || got[1] != real(repo) {
		t.Fatal(got)
	}
	for _, f := range []string{home, "/etc", filepath.Dir(home)} {
		if r := call(t, c, "gortex", map[string]any{"action": "track", "folder": f, "repos": repos}); r["tracked"] != false {
			t.Fatal(f, r)
		}
	}
}
