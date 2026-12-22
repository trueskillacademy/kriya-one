package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const answer354 = `{"type":"system","subtype":"status"}
{"type":"control_response","response":{"subtype":"success","request_id":"models","response":{"commands":[],"models":[` +
	`{"value":"default","resolvedModel":"claude-opus-5-6","displayName":"Default (recommended)","description":"Opus 5.6 · For complex work"},` +
	`{"value":"opus","resolvedModel":"claude-opus-5-6","displayName":"Opus 5.6","description":"For complex work"},` +
	`{"value":"sonnet","resolvedModel":"claude-sonnet-5-6","displayName":"Sonnet 5.6"},` +
	`{"value":"claude-nova-1","resolvedModel":"claude-nova-1","displayName":"Nova 1"},` +
	`{"value":"claude-opus-5-5","resolvedModel":"claude-opus-5-5","displayName":"Opus 5.5","overflow":true},` +
	`{"value":"--evil","displayName":"x"},{"value":"a b","displayName":"x"}]}}}
`

// A fake claude on this machine: it answers the initialize request with the file `answer` (none: exit 1), and writes
// down its arguments and what it was asked.
func fakeClaudeModels(t *testing.T, c *Config, answer string) (dir string) {
	t.Helper()
	dir = filepath.Join(home(), "fakebin")
	if answer != "" {
		writeTok(t, filepath.Join(dir, "answer"), answer, 0o644)
	}
	writeTok(t, filepath.Join(dir, "claude"), "#!/bin/sh\nif [ \"$1\" = --version ]; then echo '2.1.354 (Claude Code)'; exit 0; fi\ncd '"+dir+"'\necho \"$@\" > args\ncat > asked\ncat answer 2>/dev/null\n", 0o755)
	c.Claude = filepath.Join(dir, "claude")
	resetClaudeModels(t)
	return dir
}

func resetClaudeModels(t *testing.T) {
	clear := func() {
		claudeModelsGood.Lock()
		claudeModelsGood.of, claudeModelsGood.list = "", nil
		claudeModelsGood.Unlock()
	}
	clear()
	t.Cleanup(clear)
}

func TestClaudeModelsFromItsOwnPicker(t *testing.T) {
	c := fakeEngines(t, "", 1)
	dir := fakeClaudeModels(t, c, answer354)
	cl := byID(probeEngines(c), "claude")
	if got := strings.Join(cl.Models, ","); got != "opus,sonnet,claude-nova-1,claude-opus-5-5" {
		t.Fatalf("models %q", got)
	}
	if len(cl.ModelInfo) != 4 || cl.ModelInfo[0] != (EngineModel{"opus", "claude-opus-5-6", "Opus 5.6", false}) || cl.ModelInfo[3] != (EngineModel{"claude-opus-5-5", "claude-opus-5-5", "Opus 5.5", true}) {
		t.Fatalf("modelInfo %+v", cl.ModelInfo)
	}
	// What was asked: the initialize request, no prompt, hooks off.
	asked, _ := os.ReadFile(filepath.Join(dir, "asked"))
	var req struct {
		Type    string `json:"type"`
		Request struct {
			Subtype string `json:"subtype"`
		} `json:"request"`
	}
	if json.Unmarshal(asked, &req) != nil || req.Type != "control_request" || req.Request.Subtype != "initialize" {
		t.Fatalf("asked %q", asked)
	}
	args, _ := os.ReadFile(filepath.Join(dir, "args"))
	if !strings.Contains(string(args), "stream-json") || !strings.Contains(string(args), `{"disableAllHooks":true}`) {
		t.Fatalf("args %q", args)
	}
	// Later no answer: the last list of the same CLI stays.
	_ = os.Remove(filepath.Join(dir, "answer"))
	if cl := byID(probeEngines(c), "claude"); len(cl.Models) != 4 || len(cl.ModelInfo) != 4 {
		t.Fatalf("after a failure: %+v", cl)
	}
}

func TestClaudeModelsFallBackToAliases(t *testing.T) {
	c := fakeEngines(t, "", 1)
	fakeClaudeModels(t, c, "")
	for _, what := range []string{"no answer", "not installed"} {
		cl := byID(probeEngines(c), "claude")
		if strings.Join(cl.Models, ",") != "opus,sonnet,haiku,fable" || cl.ModelInfo != nil {
			t.Fatalf("%s: %+v", what, cl)
		}
		// An older Kriya sees the caps it always saw.
		if b, _ := json.Marshal(cl); strings.Contains(string(b), "modelInfo") {
			t.Fatalf("%s: %s", what, b)
		}
		c.Claude = filepath.Join(home(), "nowhere", "claude")
	}
}

func TestClaudeModelsHungCLI(t *testing.T) {
	c := fakeEngines(t, "", 1)
	fakeClaudeModels(t, c, "")
	was := claudeModelsWait
	claudeModelsWait = 300 * time.Millisecond
	t.Cleanup(func() { claudeModelsWait = was })
	writeTok(t, c.Claude, "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 2.1.354; exit 0; fi\nsleep 30\n", 0o755)
	start := time.Now()
	m, info := claudeModels(claude(c))
	if len(m) != 4 || info != nil || time.Since(start) > 10*time.Second {
		t.Fatalf("%v %v after %s", m, info, time.Since(start))
	}
}

func TestParseClaudeModelsOlderCLI(t *testing.T) {
	l := parseClaudeModels(`{"type":"control_response","response":{"response":{"models":[{"value":"opus","displayName":"Opus","description":"Opus 5.5 · Most capable"}]}}}`)
	if len(l) != 1 || l[0] != (EngineModel{"opus", "opus", "Opus 5.5", false}) {
		t.Fatalf("%+v", l)
	}
	for _, bad := range []string{"", "Not logged in", `{"type":"control_response"}`, `{"type":"control_response","response":{"response":{"models":"x"}}}`} {
		if l := parseClaudeModels(bad); l != nil {
			t.Fatalf("%q: %+v", bad, l)
		}
	}
}
