package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// EN1: Pi and Qwen Code on a joined machine (harness_piqwen.go): Install's native method from their GitHub release
// (a fake one here) checked against SHA256SUMS, the CLI linked into prefix/bin, the inventory, Uninstall; and their
// turns (engine.go) with a shell script standing in for the CLI.

// fakeRelease serves a harness's release: SHA256SUMS and the archive (badSum: a wrong sum in SHA256SUMS).
func fakeRelease(t *testing.T, id, version string, files map[string]string, badSum bool) {
	t.Helper()
	srv := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(srv.Close)
	t.Setenv("KRIYA_HOST_GH_BASE", srv.URL)
	rel, err := ghReleaseOf(id, version)
	if err != nil {
		t.Skip(err)
	}
	body := tgz(t, files)
	sum := sha256.Sum256(body)
	if badSum {
		sum[0] ^= 1
	}
	sums := fmt.Sprintf("%s  other.tar.gz\n%s  %s\n", strings.Repeat("0", 64), hex.EncodeToString(sum[:]), rel.Asset)
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch srv.URL + r.URL.Path {
		case rel.Sums:
			_, _ = w.Write([]byte(sums))
		case rel.URL:
			w.Header().Set("Content-Length", fmt.Sprint(len(body)))
			_, _ = w.Write(body)
		default:
			http.NotFound(w, r)
		}
	})
}

func TestHarnessPiQwenNativeFromRelease(t *testing.T) {
	c := harnessHost(t)
	for _, tc := range []struct{ id, version, bin, body string }{
		{"pi", "1.8.0", "pi/pi", "#!/bin/sh\necho 1.8.0\n"},
		// Qwen Code's launcher finds its Node beside itself: run through prefix/bin/qwen, $0 must stay its own path.
		{"qwen", "0.29.4", "qwen-code/bin/qwen", "#!/bin/sh\n[ -f \"$(dirname \"$0\")/../package.json\" ] && echo 0.29.4\n"},
	} {
		fakeRelease(t, tc.id, tc.version, map[string]string{tc.bin: tc.body, filepath.Dir(filepath.Dir(tc.bin)) + "/package.json": "{}", "pi/package.json": "{}"}, false)
		r := call(t, c, "harness", map[string]any{"harness": tc.id, "action": "install", "version": tc.version})
		if r["ok"] != true || r["method"] != "native" {
			t.Fatal(tc.id, r)
		}
		in := waitInstall(t, tc.id)
		if in.State != "done" || in.Method != "native" || in.Bytes == 0 {
			t.Fatalf("%s: %+v", tc.id, in)
		}
		e := probeHeadless(tc.id, tc.id, "now")
		if !e.Found || e.Version != tc.version || e.SignedIn != nil || e.Path != filepath.Join(harnessBinDir(), tc.id) || installedBy(e.Path) != "kriya" {
			t.Fatalf("%s: %+v", tc.id, e)
		}
	}
	hs := harnessSetupInfo()
	if len(hs.Installs) != 2 || hs.Installs[0].Harness != "pi" || hs.Installs[1].Harness != "qwen" {
		t.Fatalf("%+v", hs.Installs)
	}
	call(t, c, "harness", map[string]any{"harness": "pi", "action": "uninstall"})
	if in := waitInstall(t, "pi"); in.State != "done" {
		t.Fatalf("%+v", in)
	}
	if probeHeadless("pi", "Pi", "now").Found {
		t.Fatal("pi still there")
	}
	if _, err := os.Stat(filepath.Join(harnessPrefix(), "pi")); err == nil {
		t.Fatal("its folder is still there")
	}
}

func TestHarnessPiReleaseIntegrity(t *testing.T) {
	c := harnessHost(t)
	fakeRelease(t, "pi", "1.8.0", map[string]string{"pi/pi": "#!/bin/sh\necho 1.8.0\n"}, true)
	call(t, c, "harness", map[string]any{"harness": "pi", "action": "install", "version": "1.8.0"})
	in := waitInstall(t, "pi")
	if in.State != "failed" || !strings.Contains(in.Error, "integrity check") {
		t.Fatalf("%+v", in)
	}
	if probeHeadless("pi", "Pi", "now").Found {
		t.Fatal("installed anyway")
	}
	// An archive without the CLI where it should be: refused too.
	fakeRelease(t, "pi", "1.8.0", map[string]string{"other/pi": "x"}, false)
	call(t, c, "harness", map[string]any{"harness": "pi", "action": "install", "version": "1.8.0"})
	if in := waitInstall(t, "pi"); in.State != "failed" || !strings.Contains(in.Error, "has no pi/pi") {
		t.Fatalf("%+v", in)
	}
	if _, err := sumOf(strings.NewReader("abc  pi.tgz\n"), "pi.tgz"); err == nil {
		t.Fatal("a short sum accepted")
	}
}

// A stand-in CLI: prints its argv, the env Kriya set and its stdin, one line each.
const fakeHeadless = `#!/bin/sh
[ "$1" = "--version" ] && { echo 9.9.9; exit 0; }
echo "args=$*"
echo "key=$KRIYA_ENGINE_KEY openai=$OPENAI_API_KEY token=${HW_TOKEN:+set} qwenhome=$QWEN_HOME pidir=$PI_CODING_AGENT_DIR offline=$PI_OFFLINE"
echo "prompt=$(cat)"
`

func TestEnginePiAndQwenTurns(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell scripts stand in for the CLIs")
	}
	c := engineHost(t)
	bin := filepath.Join(home(), "fakebin")
	writeTok(t, filepath.Join(bin, "pi"), fakeHeadless, 0o755)
	writeTok(t, filepath.Join(bin, "qwen"), fakeHeadless, 0o755)
	setEngines(t, []EngineInfo{{ID: "pi", Found: true, Path: filepath.Join(bin, "pi")}, {ID: "qwen", Found: true, Path: filepath.Join(bin, "qwen")}})
	folder := filepath.Join(c.Root, "host-jobs", "pq")
	ep := map[string]any{"url": "http://192.0.2.20:8888/v1", "api": "openai", "model": "Inkling-2-Mini", "key": "sk-test"}

	piFiles := []any{map[string]any{"name": "pi/models.json", "content": `{"providers":{}}`}, map[string]any{"name": "pi/mcp.json", "content": `{"mcpServers":{}}`}, map[string]any{"name": "pi/AGENTS.md", "content": "rules"}}
	ev, code, _ := turn(t, c, map[string]any{"job": "hwpi1", "engine": "pi", "folder": folder, "prompt": "hello pi", "token": testToken, "files": piFiles, "endpoint": ep})
	ad := filepath.Join(jobDir("hwpi1"), "pi")
	if code != "0" || !strings.Contains(ev, "args=--agent-dir "+ad+" --mode json --model kriya/Inkling-2-Mini -na --append-system-prompt "+ad+"/AGENTS.md") || !strings.Contains(ev, "key=sk-test") || !strings.Contains(ev, "token=set") || !strings.Contains(ev, "pidir="+ad+" offline=1") || !strings.Contains(ev, "prompt=hello pi") {
		t.Fatalf("exit %q events %s", code, ev)
	}
	ev, code, _ = turn(t, c, map[string]any{"job": "hwpi1", "engine": "pi", "folder": folder, "prompt": "again", "threadId": "019a-uuid-1", "token": testToken, "endpoint": ep})
	if code != "0" || !strings.Contains(ev, "-na --session-id 019a-uuid-1") {
		t.Fatalf("exit %q events %s", code, ev)
	}
	// NAT-SHELL1: Pi shell-only toolset passes --tools <list> -ns -nc; bad chars rejected.
	ev, code, _ = turn(t, c, map[string]any{"job": "hwpi1", "engine": "pi", "folder": folder, "prompt": "slim", "token": testToken, "endpoint": ep, "tools": "bash,mcp__upa__progress,mcp__upa__finish,mcp__upa__ask_master"})
	if code != "0" || !strings.Contains(ev, "-na --tools bash,mcp__upa__progress,mcp__upa__finish,mcp__upa__ask_master -ns -nc") {
		t.Fatalf("slim pi exit %q events %s", code, ev)
	}
	bBad, _ := json.Marshal(map[string]any{"job": "hwpi1", "engine": "pi", "folder": folder, "prompt": "x", "token": testToken, "endpoint": ep, "tools": "bash;rm -rf /"})
	if _, err := dispatch(c, "engine", bBad); err == nil {
		t.Fatal("bad tools accepted")
	}
	// NAT-SHELL1: Claude slim env vars allowed through opStart envArg.
	for _, k := range []string{"CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT", "CLAUDE_CODE_DISABLE_BUNDLED_SKILLS", "CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS", "CLAUDE_CODE_DISABLE_CLAUDE_MDS"} {
		if !reEnvKey.MatchString(k) {
			t.Errorf("reEnvKey rejected %s", k)
		}
	}

	qFiles := []any{map[string]any{"name": "qwen/settings.json", "content": `{"mcpServers":{}}`}, map[string]any{"name": "qwen/QWEN.md", "content": "rules"}}
	ev, code, _ = turn(t, c, map[string]any{"job": "hwqw1", "engine": "qwen", "folder": folder, "prompt": "hello qwen", "threadId": "5cc25f42-d471", "token": testToken, "files": qFiles, "endpoint": ep})
	if code != "0" || !strings.Contains(ev, "args=--auth-type openai --openai-base-url http://192.0.2.20:8888/v1 -m Inkling-2-Mini -o stream-json --approval-mode yolo --resume 5cc25f42-d471") || !strings.Contains(ev, "openai=sk-test") || !strings.Contains(ev, "qwenhome="+filepath.Join(jobDir("hwqw1"), "qwen")) {
		t.Fatalf("exit %q events %s", code, ev)
	}
	// The key never lands in the jobs' files; a file Kriya may not write, or no endpoint: refused.
	for _, j := range []string{"hwpi1", "hwqw1"} {
		_ = filepath.Walk(jobDir(j), func(p string, info os.FileInfo, err error) error {
			if err == nil && info.Mode().IsRegular() && !strings.HasSuffix(p, "turn.jsonl") {
				if b, _ := os.ReadFile(p); bytes.Contains(b, []byte("sk-test")) {
					t.Errorf("key in %s", p)
				}
			}
			return nil
		})
	}
	for _, a := range []map[string]any{
		{"job": "hwpi2", "engine": "pi", "folder": folder, "prompt": "x", "token": testToken, "endpoint": ep, "files": []any{map[string]any{"name": "pi/auth.json", "content": "{}"}}},
		{"job": "hwqw2", "engine": "qwen", "folder": folder, "prompt": "x", "token": testToken},
	} {
		b, _ := json.Marshal(a)
		if _, err := dispatch(c, "engine", b); err == nil {
			t.Fatalf("%v accepted", a)
		}
	}
}

// Qwen Code can stay up long after its result line (its HTTP MCP client closing): the turn ends a few seconds after
// that line, with exit 0, instead of waiting for it.
func TestEngineQwenEndsAfterItsResult(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a shell script stands in for the CLI")
	}
	c := engineHost(t)
	bin := filepath.Join(home(), "fakebin", "qwen")
	writeTok(t, bin, "#!/bin/sh\n[ \"$1\" = \"--version\" ] && { echo 0.29.4; exit 0; }\necho '{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false}'\nexec sleep 120\n", 0o755)
	setEngines(t, []EngineInfo{{ID: "qwen", Found: true, Path: bin}})
	ep := map[string]any{"url": "http://192.0.2.20:8888/v1", "api": "openai", "model": "Inkling-2-Mini", "key": "sk-test"}
	t0 := time.Now()
	ev, code, _ := turn(t, c, map[string]any{"job": "hwqw9", "engine": "qwen", "folder": filepath.Join(c.Root, "host-jobs", "q9"), "prompt": "x", "token": testToken, "endpoint": ep})
	if code != "0" || !strings.Contains(ev, `"type":"result"`) || time.Since(t0) > 20*time.Second {
		t.Fatalf("exit %q after %s: %s", code, time.Since(t0), ev)
	}
}
