package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Engine jobs (engine.go) with the test binary as Codex and agy: `codex` and `agy` on PATH are scripts that run it as
// fakecodex / fakeagy, which answer like the real CLIs (JSONL on stdout) and say what they saw.

func fakeCodex(args []string) int {
	if len(args) > 0 && args[0] == "--version" {
		fmt.Println("codex-cli 0.154.0")
		return 0
	}
	// `codex sandbox … -- true`: broken as on a machine that blocks unprivileged user namespaces, when told so.
	if len(args) > 0 && args[0] == "sandbox" {
		if _, err := os.Stat(filepath.Join(os.Getenv("HOME"), "sandbox-broken")); err == nil {
			fmt.Fprintln(os.Stderr, "bwrap: setting up uid map: Permission denied")
			return 1
		}
		if _, err := os.Stat(filepath.Join(os.Getenv("HOME"), "sandbox-unknown")); err == nil {
			fmt.Fprintln(os.Stderr, "error: unrecognized subcommand 'sandbox'")
			return 2
		}
		return 0
	}
	in, _ := io.ReadAll(os.Stdin)
	prompt := strings.TrimSpace(string(in))
	ch := os.Getenv("CODEX_HOME")
	auth, aerr := os.ReadFile(filepath.Join(ch, "auth.json"))
	_, cerr := os.Stat(filepath.Join(ch, "config.toml"))
	if prompt == "sleep" {
		time.Sleep(time.Hour)
	}
	if prompt == "refresh" {
		// Codex refreshes a login by writing auth.json anew (the link becomes a file).
		_ = os.Remove(filepath.Join(ch, "auth.json"))
		_ = os.WriteFile(filepath.Join(ch, "auth.json"), []byte(`{"refreshed":true}`), 0o600)
	}
	if prompt == "fail" {
		fmt.Fprintln(os.Stderr, "boom: something broke")
		return 1
	}
	enc := json.NewEncoder(os.Stdout)
	_ = enc.Encode(map[string]any{"type": "thread.started", "thread_id": "th-123"})
	text := fmt.Sprintf("prompt=%s args=%s auth=%v config=%v token=%v state=%v", prompt, strings.Join(args, ","), aerr == nil && len(auth) > 0, cerr == nil, os.Getenv("HW_TOKEN") != "", os.Getenv("HW_STATE") != "")
	_ = enc.Encode(map[string]any{"type": "item.completed", "item": map[string]any{"id": "i1", "type": "agent_message", "text": text}})
	_ = enc.Encode(map[string]any{"type": "turn.completed", "usage": map[string]any{"input_tokens": 10, "output_tokens": 5}})
	return 0
}

func fakeAgy(args []string) int {
	in, _ := io.ReadAll(os.Stdin)
	var msg struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	}
	_ = json.Unmarshal(in, &msg)
	h := os.Getenv("HOME")
	_, mcpErr := os.Stat(filepath.Join(h, ".gemini", "config", "mcp_config.json"))
	rules, _ := os.ReadFile(filepath.Join(h, ".gemini", "GEMINI.md"))
	_, linkErr := os.Stat(filepath.Join(h, ".gitconfig"))
	_, gemErr := os.Stat(filepath.Join(h, ".gemini", "settings.json"))
	enc := json.NewEncoder(os.Stdout)
	text := fmt.Sprintf("prompt=%s args=%s mcp=%v rules=%q linked=%v gemlinked=%v profile=%v", msg.Message.Content, strings.Join(args, ","), mcpErr == nil, strings.TrimSpace(string(rules)), linkErr == nil, gemErr == nil, h != "" && os.Getenv("USERPROFILE") == h)
	_ = enc.Encode(map[string]any{"event": "step_update", "step_update": map[string]any{"step_index": 0, "step_type": "agent_response", "text_delta": text, "state": "DONE"}})
	_ = enc.Encode(map[string]any{"event": "result", "conversation_id": "conv-9", "result": map[string]any{"status": "SUCCESS", "response": text, "usage": map[string]any{"input_tokens": 3, "output_tokens": 2}}})
	return 0
}

// engineHost: a test host with fake codex and agy on PATH, Codex signed in, and the engines' last check set.
func engineHost(t *testing.T) *Config {
	t.Helper()
	if !engineJobs() {
		t.Skip("engine jobs don't run on Windows")
	}
	c := testHost(t)
	h := home()
	bin := filepath.Join(h, "fakebin")
	_ = os.MkdirAll(bin, 0o755)
	exe, _ := os.Executable()
	for _, n := range []string{"codex", "agy"} {
		if runtime.GOOS == "windows" {
			// No shell script there: the test binary under the engine's name (TestMain looks at it).
			b, err := os.ReadFile(exe)
			if err == nil {
				err = os.WriteFile(filepath.Join(bin, n+".exe"), b, 0o755)
			}
			if err != nil {
				t.Fatal(err)
			}
			continue
		}
		if err := os.WriteFile(filepath.Join(bin, n), []byte(fmt.Sprintf("#!/bin/sh\nexec %s fake%s \"$@\"\n", shq(exe), n)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("CODEX_HOME", "")
	_ = os.MkdirAll(filepath.Join(h, ".codex"), 0o700)
	if err := os.WriteFile(filepath.Join(h, ".codex", "auth.json"), []byte(`{"tokens":"x"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(h, ".gitconfig"), []byte("[user]\n"), 0o644)
	_ = os.MkdirAll(filepath.Join(h, ".gemini"), 0o700)
	_ = os.WriteFile(filepath.Join(h, ".gemini", "settings.json"), []byte("{}"), 0o600)
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	setEngines(t, []EngineInfo{
		{ID: "codex", Found: true, Path: filepath.Join(bin, "codex"+ext), SignedIn: boolp(true)},
		{ID: "agy", Found: true, Path: filepath.Join(bin, "agy"+ext), SignedIn: boolp(true)},
	})
	return c
}

func setEngines(t *testing.T, l []EngineInfo) {
	t.Helper()
	engState.Lock()
	prev, prevAt := engState.list, engState.at
	engState.list, engState.at = l, time.Now()
	engState.Unlock()
	t.Cleanup(func() {
		engState.Lock()
		engState.list, engState.at = prev, prevAt
		engState.Unlock()
	})
}

const testToken = "tok_abcdefghijklmnopqrstuvwxyz012345"

// turn runs one turn and follows it with enginestate until turn.exit: the events, the exit code, stderr.
func turn(t *testing.T, c *Config, args map[string]any) (string, string, string) {
	t.Helper()
	if r := call(t, c, "engine", args); r["ok"] != true {
		t.Fatal(r)
	}
	var events strings.Builder
	off := 0.0
	var st map[string]any
	waitFor(t, "the turn to end", 30*time.Second, func() bool {
		st = call(t, c, "enginestate", map[string]any{"job": args["job"], "offset": off})
		b, _ := base64.StdEncoding.DecodeString(st["chunk"].(string))
		events.Write(b)
		off = st["offset"].(float64) + float64(len(b))
		return st["exit"] != nil
	})
	// The rest after turn.exit.
	st2 := call(t, c, "enginestate", map[string]any{"job": args["job"], "offset": off})
	b, _ := base64.StdEncoding.DecodeString(st2["chunk"].(string))
	events.Write(b)
	return events.String(), st["exit"].(string), st["stderr"].(string)
}

func TestEngineCodexTurns(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the links of the other systems; Windows: TestHost4, TestWin9")
	}
	c := engineHost(t)
	folder := filepath.Join(c.Root, "host-jobs", "cx")
	files := []any{map[string]any{"name": "codex/config.toml", "content": "model = \"x\"\n"}, map[string]any{"name": "codex/AGENTS.md", "content": "rules"}}
	ev, code, _ := turn(t, c, map[string]any{"job": "hwcx1", "engine": "codex", "folder": folder, "prompt": "hello", "token": testToken, "files": files})
	if code != "0" || !strings.Contains(ev, `"thread_id":"th-123"`) || !strings.Contains(ev, "prompt=hello args=exec,--json,--skip-git-repo-check,- auth=true config=true token=true state=true") {
		t.Fatalf("exit %q events %s", code, ev)
	}
	dir := jobDir("hwcx1")
	for _, n := range []string{"prompt.txt", "spec.json"} {
		if _, err := os.Stat(filepath.Join(dir, n)); err == nil {
			t.Fatalf("%s is still there", n)
		}
	}
	if st, err := os.Stat(filepath.Join(dir, "codex", "config.toml")); err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("config.toml %v %v", st, err)
	}
	// The next turn resumes the thread; a refreshed login goes back to the owner's Codex home.
	ev, code, _ = turn(t, c, map[string]any{"job": "hwcx1", "engine": "codex", "folder": folder, "prompt": "refresh", "threadId": "th-123", "token": testToken})
	if code != "0" || !strings.Contains(ev, "args=exec,--json,--skip-git-repo-check,resume,th-123,-") {
		t.Fatalf("exit %q events %s", code, ev)
	}
	if b, _ := os.ReadFile(filepath.Join(home(), ".codex", "auth.json")); string(b) != `{"refreshed":true}` {
		t.Fatalf("auth.json %q", b)
	}
	if st, err := os.Lstat(filepath.Join(dir, "codex", "auth.json")); err != nil || st.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("auth.json link %v %v", st, err)
	}
	// A failed turn: its exit code and stderr.
	_, code, stderr := turn(t, c, map[string]any{"job": "hwcx1", "engine": "codex", "folder": folder, "prompt": "fail", "token": testToken})
	if code != "1" || !strings.Contains(stderr, "boom") {
		t.Fatalf("exit %q stderr %q", code, stderr)
	}
	// tail: the last bytes of turn.jsonl.
	st := call(t, c, "enginestate", map[string]any{"job": "hwcx1", "tail": 10})
	if st["exists"] != true || st["running"] != false {
		t.Fatal(st)
	}
}

func TestEngineAgyTurn(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the links of the other systems; Windows: TestHost4, TestWin9")
	}
	c := engineHost(t)
	folder := filepath.Join(c.Root, "host-jobs", "ag")
	files := []any{
		map[string]any{"name": "agy/.gemini/config/mcp_config.json", "content": "{}"},
		map[string]any{"name": "agy/.gemini/GEMINI.md", "content": "the rules"},
		map[string]any{"name": "agy/.gemini/config/rules/kriya-2.md", "content": "more"},
	}
	prompt := `{"event":"user","message":{"content":"hi agy"}}` + "\n"
	ev, code, _ := turn(t, c, map[string]any{"job": "hwag1", "engine": "agy", "folder": folder, "prompt": prompt, "token": testToken, "model": "Gemini 4 (High)", "effort": "", "sandbox": true, "threadId": "conv-9", "files": files})
	want := `prompt=hi agy args=--output-format,stream-json,--input-format,stream-json,--dangerously-skip-permissions,--model,Gemini 4 (High),--sandbox,--conversation,conv-9,--print= mcp=true rules=\"the rules\" linked=true gemlinked=true`
	if code != "0" || !strings.Contains(ev, want) || !strings.Contains(ev, `"conversation_id":"conv-9"`) {
		t.Fatalf("exit %q events %s", code, ev)
	}
	// The session's HOME: its own config, links to the rest.
	h := filepath.Join(jobDir("hwag1"), "agy")
	if st, err := os.Lstat(filepath.Join(h, ".gemini", "config")); err != nil || st.Mode()&os.ModeSymlink != 0 {
		t.Fatalf("config %v %v", st, err)
	}
	if st, err := os.Lstat(filepath.Join(h, ".gitconfig")); err != nil || st.Mode()&os.ModeSymlink == 0 {
		t.Fatalf(".gitconfig %v %v", st, err)
	}
	// A second turn: the rules folder is written anew (an old rule file is gone), links already there are kept.
	_, code, _ = turn(t, c, map[string]any{"job": "hwag1", "engine": "agy", "folder": folder, "prompt": prompt, "token": testToken, "effort": "high", "files": files[:2]})
	if code != "0" {
		t.Fatal(code)
	}
	if _, err := os.Stat(filepath.Join(h, ".gemini", "config", "rules", "kriya-2.md")); err == nil {
		t.Fatal("the old rule file is still there")
	}
}

func TestEngineKill(t *testing.T) {
	c := engineHost(t)
	folder := filepath.Join(c.Root, "host-jobs", "k")
	if r := call(t, c, "engine", map[string]any{"job": "hwk1", "engine": "codex", "folder": folder, "prompt": "sleep", "token": testToken}); r["ok"] != true {
		t.Fatal(r)
	}
	if st := call(t, c, "enginestate", map[string]any{"job": "hwk1"}); st["running"] != true || st["exit"] != nil {
		t.Fatal(st)
	}
	// A new turn while one runs ends the old one first.
	if r := call(t, c, "engine", map[string]any{"job": "hwk1", "engine": "codex", "folder": folder, "prompt": "sleep", "token": testToken}); r["ok"] != true {
		t.Fatal(r)
	}
	call(t, c, "jobkill", map[string]any{"job": "hwk1"})
	waitFor(t, "the turn to end", 10*time.Second, func() bool {
		st := call(t, c, "enginestate", map[string]any{"job": "hwk1"})
		return st["running"] == false && st["exit"] != nil
	})
}

func TestEngineRefusals(t *testing.T) {
	c := engineHost(t)
	folder := filepath.Join(c.Root, "host-jobs", "r")
	base := func(extra map[string]any) map[string]any {
		a := map[string]any{"job": "hwr1", "engine": "codex", "folder": folder, "prompt": "x", "token": testToken}
		for k, v := range extra {
			a[k] = v
		}
		return a
	}
	refused := func(a map[string]any, want string) {
		t.Helper()
		b, _ := json.Marshal(a)
		_, err := dispatch(c, "engine", b)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("want %q, got %v", want, err)
		}
	}
	refused(base(map[string]any{"engine": "gemini"}), "engine is codex, agy, opencode, pi or qwen")
	refused(base(map[string]any{"job": "../x"}), "bad job id")
	refused(base(map[string]any{"folder": "/etc"}), "outside this machine's job root")
	refused(base(map[string]any{"prompt": " "}), "the prompt is required")
	refused(base(map[string]any{"threadId": "a b;c"}), "bad thread id")
	refused(base(map[string]any{"model": "x;rm -rf"}), "isn't a model name")
	refused(base(map[string]any{"effort": "huge"}), "bad effort")
	refused(base(map[string]any{"token": "short"}), "bad worker token")
	refused(base(map[string]any{"files": []any{map[string]any{"name": "../../.bashrc", "content": "x"}}}), "is not allowed")
	refused(base(map[string]any{"engine": "agy", "files": []any{map[string]any{"name": "codex/config.toml", "content": "x"}}}), "is not allowed")
	// Not signed in: Codex without its auth.json, agy as its last check said.
	_ = os.Remove(filepath.Join(home(), ".codex", "auth.json"))
	refused(base(nil), "Codex is not signed in on this machine")
	setEngines(t, []EngineInfo{{ID: "agy", Found: true, Path: filepath.Join(home(), "fakebin", "agy"), SignedIn: boolp(false)}})
	refused(base(map[string]any{"engine": "agy"}), "Antigravity is not signed in on this machine")
	// Not installed.
	setEngines(t, []EngineInfo{{ID: "codex", Found: false}, {ID: "agy", Found: false}})
	t.Setenv("PATH", filepath.Join(home(), "nothing"))
	refused(base(nil), "Codex is not installed on this machine")
	refused(base(map[string]any{"engine": "agy"}), "Antigravity is not installed on this machine")
	if _, err := os.Stat(jobDir("hwr1")); err == nil {
		if _, err := os.Stat(filepath.Join(jobDir("hwr1"), "spec.json")); err == nil {
			t.Fatal("a refused turn left a spec")
		}
	}
}

func TestEngineWindowsRefused(t *testing.T) {
	t.Setenv("KRIYA_HOST_WINDOWS_ENGINE_JOBS", "")
	if runtime.GOOS != "windows" {
		if !engineJobs() {
			t.Fatal("engine jobs are off off Windows")
		}
		return
	}
	c := testHost(t)
	b, _ := json.Marshal(map[string]any{"job": "hww1", "engine": "codex"})
	if _, err := dispatch(c, "engine", b); err == nil || !strings.Contains(err.Error(), "don't run on Windows") {
		t.Fatal(err)
	}
}

func TestCodexAuthBackKeepsALink(t *testing.T) {
	d := t.TempDir()
	auth, link := filepath.Join(d, "auth.json"), filepath.Join(d, "link.json")
	_ = os.WriteFile(auth, []byte("a"), 0o600)
	_ = os.Symlink(auth, link)
	codexAuthBack(auth, link)
	if b, _ := os.ReadFile(auth); string(b) != "a" {
		t.Fatal(string(b))
	}
	codexAuthBack(auth, filepath.Join(d, "missing"))
	if got := withoutEnv([]string{"HOME=/a", "PATH=/b", "HOMEX=1"}, "HOME"); strings.Join(got, " ") != "PATH=/b HOMEX=1" {
		t.Fatal(got)
	}
}

func TestProbeCodexSandbox(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("the Codex sandbox check is Linux's")
	}
	engineHost(t)
	e := probeCodex("now")
	if !e.Found || e.Version != "0.154.0" || e.SignedIn == nil || !*e.SignedIn || e.Sandbox == nil || !*e.Sandbox || e.SandboxWhy != "" {
		t.Fatalf("%+v", e)
	}
	_ = os.WriteFile(filepath.Join(home(), "sandbox-broken"), nil, 0o600)
	e = probeCodex("now")
	if e.Sandbox == nil || *e.Sandbox || e.SandboxWhy != "bwrap: setting up uid map: Permission denied" {
		t.Fatalf("%+v", e)
	}
	_ = os.Remove(filepath.Join(home(), "sandbox-broken"))
	_ = os.WriteFile(filepath.Join(home(), "sandbox-unknown"), nil, 0o600)
	if e = probeCodex("now"); e.Sandbox != nil {
		t.Fatalf("an older Codex without the command: unknown, %+v", e)
	}
	b, _ := json.Marshal(e)
	if strings.Contains(string(b), "sandbox") {
		t.Fatalf("unknown is left out: %s", b)
	}
}
