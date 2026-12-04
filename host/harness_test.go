package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Install / uninstall (harness.go) against a fake npm registry, and OpenCode turns (engine.go) with the test binary
// standing in for opencode.

func tgz(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, body := range files {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o755, Size: int64(len(body)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		_, _ = tw.Write([]byte(body))
	}
	_ = tw.Close()
	_ = gz.Close()
	return buf.Bytes()
}

// fakeRegistry serves the platform package of `id` (its metadata and tarball); badSum breaks its integrity.
func fakeRegistry(t *testing.T, id, version string, files map[string]string, badSum bool) *int {
	t.Helper()
	name, ver, err := nativePkg(id, version)
	if err != nil {
		t.Skip(err)
	}
	body := tgz(t, files)
	sum := sha512.Sum512(body)
	if badSum {
		sum[0] ^= 1
	}
	hits := new(int)
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*hits++
		switch r.URL.Path {
		case "/" + name + "/" + ver:
			_ = json.NewEncoder(w).Encode(map[string]any{"name": name, "version": ver, "dist": map[string]any{"tarball": srv.URL + "/t/pkg.tgz", "integrity": "sha512-" + base64.StdEncoding.EncodeToString(sum[:])}})
		case "/t/pkg.tgz":
			w.Header().Set("Content-Length", fmt.Sprint(len(body)))
			_, _ = w.Write(body)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	t.Setenv("KRIYA_HOST_NPM_REGISTRY", srv.URL)
	return hits
}

func harnessHost(t *testing.T) *Config {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell scripts stand in for the CLIs")
	}
	c := testHost(t)
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(home(), ".kriya-host"))
	// No node, npm or opencode on PATH (the auto method is native then).
	t.Setenv("PATH", "/usr/bin:/bin")
	hState.Lock()
	hState.installs, hState.nodeAt = nil, time.Time{}
	hState.Unlock()
	return c
}

func waitInstall(t *testing.T, id string) HarnessInstall {
	t.Helper()
	var in HarnessInstall
	waitFor(t, "the install to end", 30*time.Second, func() bool {
		hState.Lock()
		defer hState.Unlock()
		if p := hState.installs[id]; p != nil && p.State != "running" {
			in = *p
			return true
		}
		return false
	})
	return in
}

func TestHarnessNativeInstallAndUninstall(t *testing.T) {
	c := harnessHost(t)
	fakeRegistry(t, "opencode", "1.19.6", map[string]string{"package/package.json": "{}", "package/bin/opencode": "#!/bin/sh\necho 1.19.6\n"}, false)
	if findCLI("opencode") != "" {
		t.Fatal("opencode before the install")
	}
	r := call(t, c, "harness", map[string]any{"harness": "opencode", "action": "install", "version": "1.19.6"})
	if r["ok"] != true || r["method"] != "native" {
		t.Fatal(r)
	}
	in := waitInstall(t, "opencode")
	if in.State != "done" || in.Method != "native" || in.Bytes == 0 {
		t.Fatalf("%+v", in)
	}
	p := findCLI("opencode")
	if p != filepath.Join(harnessBinDir(), "opencode") {
		t.Fatalf("found %q", p)
	}
	oc := probeOpenCode("now")
	if !oc.Found || oc.Version != "1.19.6" || oc.SignedIn != nil {
		t.Fatalf("%+v", oc)
	}
	if installedBy(oc.Path) != "kriya" {
		t.Fatal(installedBy(oc.Path))
	}
	hs := harnessSetupInfo()
	if hs.Node != "" || hs.NPM || !hs.Native || len(hs.Installs) != 1 || hs.Prefix != harnessPrefix() {
		t.Fatalf("%+v", hs)
	}
	if _, err := os.Stat(filepath.Join(harnessPrefix(), "opencode", "installed.json")); err != nil {
		t.Fatal(err)
	}
	// Uninstall: what Kriya put there is gone (and OpenCode's provider cache); a second one says it wasn't installed by Kriya.
	writeTok(t, filepath.Join(harnessPrefix(), "opencode-cache", "x"), "cached", 0o600)
	call(t, c, "harness", map[string]any{"harness": "opencode", "action": "uninstall"})
	if in := waitInstall(t, "opencode"); in.State != "done" || in.Action != "uninstall" {
		t.Fatalf("%+v", in)
	}
	if findCLI("opencode") != "" {
		t.Fatal("still there")
	}
	if _, err := os.Stat(filepath.Join(harnessPrefix(), "opencode-cache")); err == nil {
		t.Fatal("the provider cache is still there")
	}
	call(t, c, "harness", map[string]any{"harness": "opencode", "action": "uninstall"})
	if in := waitInstall(t, "opencode"); in.State != "failed" || !strings.Contains(in.Error, "not installed by Kriya") {
		t.Fatalf("%+v", in)
	}
}

func TestHarnessUserInstallIsTheirs(t *testing.T) {
	harnessHost(t)
	bin := filepath.Join(home(), ".local", "bin")
	writeTok(t, filepath.Join(bin, "opencode"), "#!/bin/sh\necho 1.2.3\n", 0o755)
	oc := probeOpenCode("now")
	if !oc.Found || oc.Version != "1.2.3" || installedBy(oc.Path) != "user" {
		t.Fatalf("%+v %s", oc, installedBy(oc.Path))
	}
}

func TestHarnessCodexNativeLayout(t *testing.T) {
	c := harnessHost(t)
	fakeRegistry(t, "codex", "0.174.0", map[string]string{"package/vendor/aarch64-unknown-linux-musl/bin/codex": "#!/bin/sh\necho codex-cli 0.174.0\n"}, false)
	call(t, c, "harness", map[string]any{"harness": "codex", "action": "install", "version": "0.174.0"})
	if in := waitInstall(t, "codex"); in.State != "done" {
		t.Fatalf("%+v", in)
	}
	if v := cliVersion(findCLI("codex")); v != "0.174.0" {
		t.Fatal(v)
	}
}

func TestHarnessIntegrityAndPathsRefused(t *testing.T) {
	c := harnessHost(t)
	fakeRegistry(t, "opencode", "1.19.6", map[string]string{"package/bin/opencode": "#!/bin/sh\necho 1.19.6\n"}, true)
	call(t, c, "harness", map[string]any{"harness": "opencode", "action": "install", "version": "1.19.6"})
	if in := waitInstall(t, "opencode"); in.State != "failed" || !strings.Contains(in.Error, "integrity") {
		t.Fatalf("%+v", in)
	}
	fakeRegistry(t, "opencode", "1.19.6", map[string]string{"package/../../evil": "x"}, false)
	call(t, c, "harness", map[string]any{"harness": "opencode", "action": "install", "version": "1.19.6"})
	if in := waitInstall(t, "opencode"); in.State != "failed" || !strings.Contains(in.Error, "bad path") {
		t.Fatalf("%+v", in)
	}
	if findCLI("opencode") != "" {
		t.Fatal("installed anyway")
	}
	for _, a := range []map[string]any{
		{"harness": "rm -rf", "action": "install", "version": "1.0.0"},
		{"harness": "opencode", "action": "install", "version": "latest; rm"},
		{"harness": "opencode", "action": "explode"},
		{"harness": "opencode", "action": "install", "version": "1.0.0", "method": "curl"},
	} {
		b, _ := json.Marshal(a)
		if _, err := dispatch(c, "harness", b); err == nil {
			t.Fatalf("%v accepted", a)
		}
	}
}

func TestHarnessNpmWhenNodeIsThere(t *testing.T) {
	c := harnessHost(t)
	bin := filepath.Join(home(), "nodebin")
	writeTok(t, filepath.Join(bin, "node"), "#!/bin/sh\necho v22.12.0\n", 0o755)
	// npm install --prefix DIR … pkg@ver: a bin that prints the version, and the arguments it got.
	npm := `#!/bin/sh
echo "$@" > "$HOME/npm-args"
while [ $# -gt 0 ]; do [ "$1" = --prefix ] && { shift; dir=$1; }; last=$1; shift; done
mkdir -p "$dir/node_modules/.bin"
printf '#!/bin/sh\necho %s\n' "${last##*@}" > "$dir/node_modules/.bin/opencode"
chmod +x "$dir/node_modules/.bin/opencode"
`
	writeTok(t, filepath.Join(bin, "npm"), npm, 0o755)
	t.Setenv("PATH", bin+":/usr/bin:/bin")
	if hs := harnessSetupInfo(); hs.Node != "v22.12.0" || !hs.NPM {
		t.Fatalf("%+v", hs)
	}
	r := call(t, c, "harness", map[string]any{"harness": "opencode", "action": "install", "version": "1.19.6"})
	if r["method"] != "npm" {
		t.Fatal(r)
	}
	if in := waitInstall(t, "opencode"); in.State != "done" {
		t.Fatalf("%+v", in)
	}
	args, _ := os.ReadFile(filepath.Join(home(), "npm-args"))
	if !strings.Contains(string(args), "install --prefix "+filepath.Join(harnessPrefix(), "npm")) || !strings.HasSuffix(strings.TrimSpace(string(args)), "opencode-ai@1.19.6") {
		t.Fatalf("npm %s", args)
	}
	if v := probeOpenCode("now"); v.Version != "1.19.6" || installedBy(v.Path) != "kriya" {
		t.Fatalf("%+v", v)
	}
}

// fakeOpencode answers like `opencode run --format json` and says what it saw.
func fakeOpencode(args []string) int {
	if len(args) > 0 && args[0] == "--version" {
		fmt.Println("1.19.6")
		return 0
	}
	if os.Getenv("OPENCODE_DISABLE_CLAUDE_CODE") != "1" || os.Getenv("OPENCODE_DISABLE_PROJECT_CONFIG") != "1" {
		fmt.Fprintln(os.Stderr, "the user's own config would be read")
		return 9
	}
	in, _ := io.ReadAll(os.Stdin)
	cfg, cerr := os.ReadFile(os.Getenv("OPENCODE_CONFIG"))
	enc := json.NewEncoder(os.Stdout)
	text := fmt.Sprintf("prompt=%s args=%s config=%v key=%s token=%v data=%v", strings.TrimSpace(string(in)), strings.Join(args, ","), cerr == nil && len(cfg) > 0, os.Getenv("KRIYA_ENGINE_KEY"), os.Getenv("HW_TOKEN") != "", strings.HasPrefix(os.Getenv("XDG_DATA_HOME"), os.Getenv("HW_STATE")))
	_ = enc.Encode(map[string]any{"type": "step_start", "sessionID": "ses_abc123"})
	_ = enc.Encode(map[string]any{"type": "text", "sessionID": "ses_abc123", "part": map[string]any{"type": "text", "text": text}})
	_ = enc.Encode(map[string]any{"type": "step_finish", "sessionID": "ses_abc123", "part": map[string]any{"reason": "stop", "tokens": map[string]any{"input": 10, "output": 2}}})
	return 0
}

func TestEngineOpencodeTurn(t *testing.T) {
	c := engineHost(t)
	bin := filepath.Join(home(), "fakebin")
	exe, _ := os.Executable()
	writeTok(t, filepath.Join(bin, "opencode"), fmt.Sprintf("#!/bin/sh\nexec %s fakeopencode \"$@\"\n", shq(exe)), 0o755)
	setEngines(t, []EngineInfo{{ID: "opencode", Found: true, Path: filepath.Join(bin, "opencode")}})
	folder := filepath.Join(c.Root, "host-jobs", "oc")
	files := []any{map[string]any{"name": "opencode/opencode.json", "content": `{"model":"kriya/Inkling-2-Mini"}`}, map[string]any{"name": "opencode/AGENTS.md", "content": "rules"}}
	ep := map[string]any{"url": "http://192.0.2.20:8888/v1", "api": "openai", "model": "Inkling-2-Mini", "key": "sk-test"}
	ev, code, _ := turn(t, c, map[string]any{"job": "hwoc1", "engine": "opencode", "folder": folder, "prompt": "hello", "token": testToken, "files": files, "endpoint": ep})
	if code != "0" || !strings.Contains(ev, "prompt=hello args=run,--format,json config=true key=sk-test token=true data=true") || !strings.Contains(ev, "ses_abc123") {
		t.Fatalf("exit %q events %s", code, ev)
	}
	// The key never lands in the job's files.
	_ = filepath.Walk(jobDir("hwoc1"), func(p string, info os.FileInfo, err error) error {
		if err == nil && info.Mode().IsRegular() {
			if b, _ := os.ReadFile(p); bytes.Contains(b, []byte("sk-test")) && !strings.HasSuffix(p, "turn.jsonl") {
				t.Errorf("key in %s", p)
			}
		}
		return nil
	})
	ev, code, _ = turn(t, c, map[string]any{"job": "hwoc1", "engine": "opencode", "folder": folder, "prompt": "again", "threadId": "ses_abc123", "token": testToken, "endpoint": ep})
	if code != "0" || !strings.Contains(ev, "args=run,--format,json,--session,ses_abc123") {
		t.Fatalf("exit %q events %s", code, ev)
	}
	// Without an endpoint, or with a bad one: refused.
	for _, e := range []any{nil, map[string]any{"url": "file:///etc", "api": "openai", "model": "m"}, map[string]any{"url": "http://x:1/v1", "api": "grpc", "model": "m"}} {
		a := map[string]any{"job": "hwoc2", "engine": "opencode", "folder": folder, "prompt": "x", "token": testToken}
		if e != nil {
			a["endpoint"] = e
		}
		b, _ := json.Marshal(a)
		if _, err := dispatch(c, "engine", b); err == nil {
			t.Fatalf("endpoint %v accepted", e)
		}
	}
}

func TestEngineCodexOnEndpointNeedsNoSignIn(t *testing.T) {
	c := engineHost(t)
	_ = os.Remove(filepath.Join(home(), ".codex", "auth.json"))
	setEngines(t, []EngineInfo{{ID: "codex", Found: true, Path: filepath.Join(home(), "fakebin", "codex"), SignedIn: boolp(false)}})
	folder := filepath.Join(c.Root, "host-jobs", "cxe")
	files := []any{map[string]any{"name": "codex/config.toml", "content": "model_provider = \"kriya\"\n"}}
	ep := map[string]any{"url": "http://192.0.2.20:8888/v1", "api": "openai", "model": "Inkling-2-Mini"}
	ev, code, _ := turn(t, c, map[string]any{"job": "hwcxe", "engine": "codex", "folder": folder, "prompt": "hello", "token": testToken, "files": files, "endpoint": ep})
	if code != "0" || !strings.Contains(ev, "auth=false config=true") {
		t.Fatalf("exit %q events %s", code, ev)
	}
	// Without the endpoint the sign-in is still required.
	b, _ := json.Marshal(map[string]any{"job": "hwcxe", "engine": "codex", "folder": folder, "prompt": "hello", "token": testToken})
	if _, err := dispatch(c, "engine", b); err == nil || !strings.Contains(err.Error(), "not signed in") {
		t.Fatal(err)
	}
}

func TestEndpointClaudeEnv(t *testing.T) {
	testHost(t)
	dir := filepath.Join(stateRoot(), "hwcl1")
	env, err := endpointClaude(dir, "/w/f", &engineEndpoint{URL: "http://192.0.2.20:8888/", API: "anthropic", Model: "Inkling-2-Mini"})
	if err != nil {
		t.Fatal(err)
	}
	j := strings.Join(env, "\n")
	for _, want := range []string{"ANTHROPIC_BASE_URL=http://192.0.2.20:8888\n", "ANTHROPIC_AUTH_TOKEN=local-no-key", "ANTHROPIC_MODEL=Inkling-2-Mini", "CLAUDE_CODE_OAUTH_TOKEN=\n", "CLAUDE_CONFIG_DIR=" + filepath.Join(dir, "claude-local")} {
		if !strings.Contains(j, want) {
			t.Fatalf("missing %q in %s", want, j)
		}
	}
	b, _ := os.ReadFile(filepath.Join(dir, "claude-local", ".claude.json"))
	if !strings.Contains(string(b), `"/w/f":{"hasTrustDialogAccepted":true}`) {
		t.Fatal(string(b))
	}
}

func TestEngineOpencode2Flags(t *testing.T) {
	c := engineHost(t)
	bin := filepath.Join(home(), "fakebin")
	exe, _ := os.Executable()
	writeTok(t, filepath.Join(bin, "opencode"), fmt.Sprintf("#!/bin/sh\nexec %s fakeopencode \"$@\"\n", shq(exe)), 0o755)
	// OpenCode 2 (the engines' last check says 2.4.4): a server of its own for the run, no permission prompts.
	setEngines(t, []EngineInfo{{ID: "opencode", Found: true, Path: filepath.Join(bin, "opencode"), Version: "2.4.4"}})
	folder := filepath.Join(c.Root, "host-jobs", "oc2")
	files := []any{map[string]any{"name": "opencode/opencode.json", "content": `{}`}}
	ep := map[string]any{"url": "http://192.0.2.20:8888/v1", "api": "openai", "model": "Inkling-2-Mini"}
	ev, code, _ := turn(t, c, map[string]any{"job": "hwoc2v", "engine": "opencode", "folder": folder, "prompt": "hi", "token": testToken, "files": files, "endpoint": ep})
	if code != "0" || !strings.Contains(ev, "args=run,--format,json,--standalone,--auto ") {
		t.Fatalf("exit %q events %s", code, ev)
	}
}

func TestHarnessOpencode2Package(t *testing.T) {
	c := harnessHost(t)
	if n, v, err := nativePkg("opencode", "2.4.4"); err != nil || !strings.HasPrefix(n, "@opencode/cli-") || v != "2.4.4" {
		t.Fatal(n, v, err)
	}
	if n, _, _ := nativePkg("opencode", "1.19.6"); !strings.HasPrefix(n, "opencode-") {
		t.Fatal(n)
	}
	if harnessNPM("opencode", "2.4.4") != "@opencode/cli" || harnessNPM("opencode", "1.19.6") != "opencode-ai" || harnessNPM("codex", "0.166.0") != "@openai/codex" {
		t.Fatal("npm names")
	}
	fakeRegistry(t, "opencode", "2.4.4", map[string]string{"package/bin/opencode": "#!/bin/sh\necho opencode v2.4.4\n"}, false)
	call(t, c, "harness", map[string]any{"harness": "opencode", "action": "install", "version": "2.4.4"})
	if in := waitInstall(t, "opencode"); in.State != "done" {
		t.Fatalf("%+v", in)
	}
	if v := probeOpenCode("now"); v.Version != "2.4.4" {
		t.Fatalf("%+v", v)
	}
}
