package main

// What Codex and Antigravity say of their plan's limits on this machine (Kriya's widgets "Codex usage" and "Gemini usage"):
// how much is used and when each limit is new again. Asked by Kriya, at most about once an hour or after a worker's turn.
// The CLIs answer it themselves: no model turn. Only those numbers leave this machine, nothing of the account.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

type UsageLimit struct {
	Minutes *int64  `json:"minutes"` // how long the limit runs; nil: not said
	UsedPct float64 `json:"usedPct"`
	// Epoch seconds; nil: not said, or nothing of it is used.
	ResetsAt *int64 `json:"resetsAt"`
}

const usageTimeout = 30 * time.Second

// opEngineUsage: { engine: codex | agy } → { limits: [...] }, the short one first.
func opEngineUsage(a map[string]any) (any, error) {
	var l []UsageLimit
	var err error
	switch e, _ := a["engine"].(string); e {
	case "codex":
		l, err = codexUsage(findCLI("codex"))
	case "agy":
		l, err = agyUsage(findCLI("agy", "antigravity"))
	default:
		return nil, fmt.Errorf("engine is codex or agy, not %q", e)
	}
	if err != nil {
		return nil, err
	}
	sort.SliceStable(l, func(i, j int) bool { return minutesOf(l[i]) < minutesOf(l[j]) })
	return map[string]any{"limits": l}, nil
}

func minutesOf(l UsageLimit) int64 {
	if l.Minutes == nil {
		return math.MaxInt64
	}
	return *l.Minutes
}

func positive(n int64) *int64 {
	if n <= 0 {
		return nil
	}
	return &n
}

// Codex's app-server over stdio, in one go (server/codexproto.ts RATE_LIMITS_ASK): no thread, no turn.
const codexUsageAsk = `{"id":1,"method":"initialize","params":{"clientInfo":{"name":"kriya","title":null,"version":"1"}}}
{"method":"initialized"}
{"id":2,"method":"account/rateLimits/read"}
`

func codexUsage(bin string) ([]UsageLimit, error) {
	if bin == "" {
		return nil, errors.New("Codex is not installed on this machine")
	}
	env := cleanEnv()
	if d := os.Getenv("CODEX_HOME"); d != "" {
		env = append(env, "CODEX_HOME="+d)
	}
	out, err := askUntil(usageTimeout, env, codexUsageAsk, func(line []byte) bool {
		var m struct {
			ID int `json:"id"`
		}
		return json.Unmarshal(line, &m) == nil && m.ID == 2
	}, bin, "app-server")
	if err != nil {
		return nil, err
	}
	return codexLimits(out)
}

func codexLimits(answer []byte) ([]UsageLimit, error) {
	type window struct {
		Used    *float64 `json:"usedPercent"`
		Minutes int64    `json:"windowDurationMins"`
		Resets  int64    `json:"resetsAt"`
	}
	var m struct {
		Error  *struct{} `json:"error"`
		Result struct {
			Limits struct {
				Primary   *window `json:"primary"`
				Secondary *window `json:"secondary"`
			} `json:"rateLimits"`
		} `json:"result"`
	}
	if json.Unmarshal(answer, &m) != nil || m.Error != nil {
		return nil, errors.New("Codex gave no limits (not signed in with ChatGPT?)")
	}
	l := []UsageLimit{}
	for _, w := range []*window{m.Result.Limits.Primary, m.Result.Limits.Secondary} {
		if w != nil && w.Used != nil {
			l = append(l, UsageLimit{positive(w.Minutes), math.Min(100, math.Max(0, *w.Used)), positive(w.Resets)})
		}
	}
	return l, nil
}

// askUntil writes `ask` to the program and gives back the first line that is the answer. Its input stays open until then
// (Codex's app-server ends with it).
func askUntil(timeout time.Duration, env []string, ask string, answer func([]byte) bool, name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = env
	cmd.WaitDelay = 2 * time.Second
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	w := &answerWriter{is: answer, done: func() { _ = in.Close() }}
	cmd.Stdout = w
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	_, _ = io.WriteString(in, ask)
	_ = cmd.Wait()
	if w.got == nil {
		return nil, errors.New("it did not answer")
	}
	return w.got, nil
}

// answerWriter keeps the one line that is the answer.
type answerWriter struct {
	is   func([]byte) bool
	done func()
	buf  []byte
	got  []byte
}

func (w *answerWriter) Write(p []byte) (int, error) {
	if w.got != nil {
		return len(p), nil
	}
	w.buf = append(w.buf, p...)
	for {
		i := bytes.IndexByte(w.buf, '\n')
		if i < 0 {
			break
		}
		line := w.buf[:i]
		w.buf = w.buf[i+1:]
		if w.is(line) {
			w.got = append([]byte{}, line...)
			w.done()
			return len(p), nil
		}
	}
	if len(w.buf) > 1<<20 {
		return 0, errors.New("too long a line")
	}
	return len(p), nil
}

func agyUsage(bin string) ([]UsageLimit, error) {
	if bin == "" {
		return nil, errors.New("Antigravity is not installed on this machine")
	}
	env := append(cleanEnv(), "AGY_CLI_DISABLE_AUTO_UPDATE=true")
	// Its own slash command in print mode (server/agyproto.ts parseAgyUsage): num_turns 0, no tokens.
	return geminiLimits(runEnv(usageTimeout, env, "", bin, "-p", "/usage", "--output-format", "json").Stdout)
}

var reWindow = regexp.MustCompile(`(?i)^(\d+)\s*(h|d)`)

func windowMinutes(w string) *int64 {
	if m := reWindow.FindStringSubmatch(w); m != nil {
		n, _ := strconv.ParseInt(m[1], 10, 32)
		if strings.EqualFold(m[2], "h") {
			return positive(n * 60)
		}
		return positive(n * 1440)
	}
	switch w = strings.ToLower(w); {
	case strings.HasPrefix(w, "week"):
		return positive(7 * 1440)
	case strings.HasPrefix(w, "day"), strings.HasPrefix(w, "daily"):
		return positive(1440)
	}
	return nil
}

// geminiLimits: the Gemini models' limits, as used (agy says what is left).
func geminiLimits(out string) ([]UsageLimit, error) {
	none := errors.New("Antigravity gave no limits")
	for _, line := range strings.Split(out, "\n") {
		if !strings.HasPrefix(strings.TrimSpace(line), "{") {
			continue
		}
		var m struct {
			Status  string `json:"status"`
			Command struct {
				Data struct {
					Groups []struct {
						Name    string `json:"name"`
						Buckets []struct {
							Window string   `json:"window"`
							Left   *float64 `json:"remaining_fraction"`
							Reset  string   `json:"reset_time"`
						} `json:"buckets"`
					} `json:"groups"`
				} `json:"data"`
			} `json:"command"`
		}
		if json.Unmarshal([]byte(line), &m) != nil || (m.Status != "" && m.Status != "SUCCESS") {
			continue
		}
		for _, g := range m.Command.Data.Groups {
			if !strings.Contains(strings.ToLower(g.Name), "gemini") {
				continue
			}
			l := []UsageLimit{}
			for _, b := range g.Buckets {
				if b.Left == nil {
					continue
				}
				used := math.Round((1-math.Min(1, math.Max(0, *b.Left)))*1000) / 10
				u := UsageLimit{Minutes: windowMinutes(b.Window), UsedPct: used}
				if t, err := time.Parse(time.RFC3339, b.Reset); err == nil {
					u.ResetsAt = positive(t.Unix())
				}
				l = append(l, u)
			}
			return l, nil
		}
	}
	return nil, none
}
