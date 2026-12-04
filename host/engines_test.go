package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Fake CLIs on PATH stand in for codex, agy and gemini (shell scripts: not on Windows).
func fakeEngines(t *testing.T, agyModels string, agyCode int) *Config {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell scripts stand in for the CLIs")
	}
	c := testHost(t)
	bin := filepath.Join(home(), "fakebin")
	t.Setenv("PATH", bin+":/usr/bin:/bin")
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("CODEX_API_KEY", "")
	t.Setenv("GEMINI_API_KEY", "")
	t.Setenv("GOOGLE_API_KEY", "")
	t.Setenv("CODEX_HOME", "")
	writeTok(t, filepath.Join(bin, "codex"), "#!/bin/sh\necho 'codex-cli 0.130.0'\n", 0o755)
	writeTok(t, filepath.Join(bin, "gemini"), "#!/bin/sh\necho '0.42.1'\n", 0o755)
	// agy's answer is in the script itself (kriya-host runs CLIs with a clean env).
	out := filepath.Join(home(), "agy-models.txt")
	writeTok(t, out, agyModels, 0o644)
	script := fmt.Sprintf("#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'agy 1.5.16'; exit 0; fi\ncat '%s'\nexit %d\n", out, agyCode)
	writeTok(t, filepath.Join(bin, "agy"), script, 0o755)
	return c
}

func byID(l []EngineInfo, id string) EngineInfo {
	for _, e := range l {
		if e.ID == id {
			return e
		}
	}
	return EngineInfo{}
}

func TestEnginesSignedInFromFilesAndProbe(t *testing.T) {
	c := fakeEngines(t, "Fetching available models...\ngemini-3.8-pro\tGemini 3.8 Pro\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\n", 0)
	// Codex: auth.json (never read) and its models cache (only slugs and efforts are taken).
	writeTok(t, filepath.Join(home(), ".codex", "auth.json"), `{"tokens":{"access_token":"SECRET-codex"}}`, 0o600)
	cache := `{"identity":{"email":"someone@example.com"},"models":[{"slug":"gpt-6.1-sol","visibility":"list","supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]},{"slug":"hidden-one","visibility":"hide"},{"slug":"bad slug; rm -rf /","visibility":"list"}]}`
	writeTok(t, filepath.Join(home(), ".codex", "models_cache.json"), cache, 0o600)
	writeTok(t, filepath.Join(home(), ".gemini", "oauth_creds.json"), `{"refresh_token":"SECRET-gemini"}`, 0o600)
	l := probeEngines(c)
	if len(l) != 7 {
		t.Fatalf("engines %+v", l)
	}
	cx := byID(l, "codex")
	if !cx.Found || cx.Version != "0.130.0" || cx.SignedIn == nil || !*cx.SignedIn || cx.Login != "credentials" {
		t.Fatalf("codex %+v", cx)
	}
	if strings.Join(cx.Models, ",") != "gpt-6.1-sol" || strings.Join(cx.Efforts, ",") != "low,high" {
		t.Fatalf("codex models %v efforts %v", cx.Models, cx.Efforts)
	}
	ag := byID(l, "agy")
	if !ag.Found || ag.Version != "1.5.16" || ag.SignedIn == nil || !*ag.SignedIn || strings.Join(ag.Models, ",") != "gemini-3.8-pro,gemini-3.8-flash-high" {
		t.Fatalf("agy %+v", ag)
	}
	gm := byID(l, "gemini")
	if !gm.Found || gm.Version != "0.42.1" || gm.SignedIn == nil || !*gm.SignedIn {
		t.Fatalf("gemini %+v", gm)
	}
	cl := byID(l, "claude")
	if cl.Label != "Claude Code" || cl.SignedIn == nil {
		t.Fatalf("claude %+v", cl)
	}
	// No secret and nothing but the slugs reaches the caps.
	b, _ := json.Marshal(l)
	for _, bad := range []string{"SECRET", "someone@example.com", "hidden-one", "rm -rf"} {
		if strings.Contains(string(b), bad) {
			t.Fatalf("%q in the caps: %s", bad, b)
		}
	}
}

func TestEnginesSignedOutAndMissing(t *testing.T) {
	c := fakeEngines(t, "Please sign in to use Antigravity\n", 1)
	_ = os.Remove(filepath.Join(home(), "fakebin", "gemini"))
	l := probeEngines(c)
	if cx := byID(l, "codex"); !cx.Found || cx.SignedIn == nil || *cx.SignedIn || len(cx.Models) != 0 {
		t.Fatalf("codex %+v", cx)
	}
	if ag := byID(l, "agy"); ag.SignedIn == nil || *ag.SignedIn {
		t.Fatalf("agy %+v", ag)
	}
	if gm := byID(l, "gemini"); gm.Found || gm.SignedIn != nil {
		t.Fatalf("gemini %+v", gm)
	}
	// An API key in the service's env counts as signed in.
	t.Setenv("OPENAI_API_KEY", "sk-x")
	if cx := byID(probeEngines(c), "codex"); cx.SignedIn == nil || !*cx.SignedIn || cx.Login != "env" {
		t.Fatalf("codex env %+v", cx)
	}
}

func TestEnginesUnknownWhenAgyBreaks(t *testing.T) {
	c := fakeEngines(t, "panic: something else\n", 2)
	if ag := byID(probeEngines(c), "agy"); !ag.Found || ag.SignedIn != nil {
		t.Fatalf("agy %+v", ag)
	}
}

// The caps carry the engines once the background check ends; the connection is told (it sends the caps then).
func TestEnginesInCapsAfterRefresh(t *testing.T) {
	c := fakeEngines(t, "gemini-3.8-pro\tGemini 3.8 Pro\n", 0)
	// A check another test's capabilities() started ends first.
	for i := 0; i < 400; i++ {
		engState.Lock()
		busy := engState.probing
		engState.Unlock()
		if !busy {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	engState.Lock()
	engState.list, engState.at = nil, time.Now()
	told := make(chan struct{}, 1)
	engState.onChange = func() { told <- struct{}{} }
	engState.Unlock()
	t.Cleanup(func() {
		engState.Lock()
		engState.onChange, engState.list, engState.at = nil, nil, time.Time{}
		engState.Unlock()
	})
	done := make(chan struct{})
	enginesRefresh(c, func() { close(done) })
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("the check did not end")
	}
	select {
	case <-told:
	case <-time.After(5 * time.Second):
		t.Fatal("the connection was not told")
	}
	caps := capabilities(c)
	if len(caps.Engines) != 7 || byID(caps.Engines, "agy").Version != "1.5.16" {
		t.Fatalf("caps engines %+v", caps.Engines)
	}
	b, _ := json.Marshal(caps)
	if !strings.Contains(string(b), `"engines":[`) {
		t.Fatalf("no engines in %s", b)
	}
	// The same result again: nobody is told.
	done2 := make(chan struct{})
	enginesRefresh(c, func() { close(done2) })
	<-done2
	select {
	case <-told:
		t.Fatal("told without a change")
	case <-time.After(200 * time.Millisecond):
	}
}
