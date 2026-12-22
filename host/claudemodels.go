package main

// The models this machine's own Claude Code offers (0.5.8): `claude -p` answers a stream-json `initialize` request
// with the list of its /model picker, as server/claudemodels.ts asks it on Kriya's own computer: no model turn, no
// tokens, about half a second. Hooks are off for the ask, and no sign-in is read or passed on.
//
// In the caps: `models` stays a list of names to pass as --model (what every Kriya reads), and `modelInfo` adds what
// each means now (an older Kriya ignores it). No answer: the last good list of this same CLI, else its aliases.

import (
	"bytes"
	"context"
	"encoding/json"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"
)

type EngineModel struct {
	ID    string `json:"id"`              // what --model takes: opus, or a full id
	Means string `json:"means"`           // the model id it runs now
	Label string `json:"label"`           // "Opus 5.6"
	Older bool   `json:"older,omitempty"` // an earlier model
}

var claudeAliases = []string{"opus", "sonnet", "haiku", "fable"}

const claudeModelsAsk = `{"type":"control_request","request_id":"models","request":{"subtype":"initialize"}}` + "\n"

var claudeModelsWait = 15 * time.Second

// "Opus 5.5 · Most capable": an older Claude Code names the version only in the description.
var reModelVersion = regexp.MustCompile(`^([A-Z][\w-]*(?: [A-Z][\w-]*)* \d+(?:\.\d+)?)(?: · |$)`)
var reModelLabel = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,59}$`)

var claudeModelsGood struct {
	sync.Mutex
	of   string // the CLI (path and version) that gave the list
	list []EngineModel
}

// claudeModels: the names for --model, and what each means (nil when Claude Code gave no list).
func claudeModels(ci ClaudeInfo) ([]string, []EngineModel) {
	if !ci.Found {
		return claudeAliases, nil
	}
	of := ci.Path + "\n" + ci.Version
	list := parseClaudeModels(askClaudeModels(ci.Path))
	g := &claudeModelsGood
	g.Lock()
	defer g.Unlock()
	if len(list) > 0 {
		g.of, g.list = of, list
	} else if g.of == of {
		list = g.list
	}
	if len(list) == 0 {
		return claudeAliases, nil
	}
	names := make([]string, 0, len(list))
	for _, m := range list {
		names = append(names, m.ID)
	}
	return names, list
}

func askClaudeModels(p string) string {
	ctx, cancel := context.WithTimeout(context.Background(), claudeModelsWait)
	defer cancel()
	cmd := exec.CommandContext(ctx, p, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
		"--no-session-persistence", "--strict-mcp-config", "--setting-sources", "user", "--settings", `{"disableAllHooks":true}`)
	cmd.Env = cleanEnv()
	cmd.Stdin = strings.NewReader(claudeModelsAsk)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.WaitDelay = time.Second // a wrapper's child that keeps the pipe open doesn't hold the check up
	_ = cmd.Run()               // the answer counts, not the exit code
	return out.String()
}

func parseClaudeModels(out string) []EngineModel {
	for _, line := range strings.Split(out, "\n") {
		if !strings.Contains(line, `"control_response"`) {
			continue
		}
		var doc struct {
			Response struct {
				Response struct {
					Models []struct {
						Value       string `json:"value"`
						Resolved    string `json:"resolvedModel"`
						Name        string `json:"displayName"`
						Description string `json:"description"`
						Overflow    bool   `json:"overflow"`
					} `json:"models"`
				} `json:"response"`
			} `json:"response"`
		}
		if json.Unmarshal([]byte(line), &doc) != nil {
			continue
		}
		var list []EngineModel
		seen := map[string]bool{}
		for _, m := range doc.Response.Response.Models {
			// "default" is that CLI's own choice, not a model.
			if m.Value == "default" || !reModelID.MatchString(m.Value) || seen[m.Value] || len(list) >= 40 {
				continue
			}
			seen[m.Value] = true
			e := EngineModel{ID: m.Value, Means: m.Value, Label: m.Name, Older: m.Overflow}
			if reModelID.MatchString(m.Resolved) {
				e.Means = m.Resolved
			}
			if !strings.ContainsAny(e.Label, "0123456789") {
				if v := reModelVersion.FindStringSubmatch(m.Description); v != nil {
					e.Label = v[1]
				}
			}
			if !reModelLabel.MatchString(e.Label) {
				e.Label = m.Value
			}
			list = append(list, e)
		}
		if len(list) > 0 {
			return list
		}
	}
	return nil
}
