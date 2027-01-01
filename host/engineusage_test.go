package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A Codex that answers as its app-server does, and ends only when its input closes; it notes every method it was sent.
const fakeAppServer = `#!/bin/sh
[ "$1" = app-server ] || exit 9
while read -r l; do
  echo "$l" >> "$HOME/asked"
  case "$l" in
    *'"id":1'*) echo '{"id":1,"result":{"userAgent":"x"}}'; echo '{"method":"remoteControl/status/changed","params":{}}' ;;
    *'"id":2'*) echo 'ANSWER' ;;
  esac
done
echo ended >> "$HOME/asked"
`

func TestCodexUsageAsksOnlyForTheLimits(t *testing.T) {
	c := fakeEngines(t, "", 0)
	bin := filepath.Join(home(), "fakebin", "codex")
	answer := `{"id":2,"result":{"accountId":"SECRET-account","rateLimits":{"planType":"plus","primary":{"usedPercent":27,"windowDurationMins":10080,"resetsAt":1796275773},"secondary":{"usedPercent":6.5,"windowDurationMins":300,"resetsAt":null}}}}`
	writeTok(t, bin, strings.Replace(fakeAppServer, "ANSWER", answer, 1), 0o755)
	l, err := codexUsage(bin)
	if err != nil || len(l) != 2 {
		t.Fatalf("%+v %v", l, err)
	}
	asked, _ := os.ReadFile(filepath.Join(home(), "asked"))
	if n := strings.Count(string(asked), `"method"`); n != 3 || strings.Contains(string(asked), "turn/") || strings.Contains(string(asked), "thread/") || !strings.HasSuffix(string(asked), "ended\n") {
		t.Fatalf("asked %s", asked)
	}
	r, err := dispatch(c, "engineusage", json.RawMessage(`{"engine":"codex"}`))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(r)
	if string(b) != `{"limits":[{"minutes":300,"usedPct":6.5,"resetsAt":null},{"minutes":10080,"usedPct":27,"resetsAt":1796275773}]}` {
		t.Fatalf("only the numbers, the short limit first: %s", b)
	}
}

func TestCodexUsageSignedOutAndSilent(t *testing.T) {
	fakeEngines(t, "", 0)
	bin := filepath.Join(home(), "fakebin", "codex")
	writeTok(t, bin, strings.Replace(fakeAppServer, "ANSWER", `{"id":2,"error":{"code":-32600,"message":"codex account authentication required to read rate limits"}}`, 1), 0o755)
	if _, err := codexUsage(bin); err == nil {
		t.Fatal("signed out: no numbers")
	}
	writeTok(t, bin, "#!/bin/sh\nexit 2\n", 0o755) // one without an app-server
	if _, err := codexUsage(bin); err == nil {
		t.Fatal("no answer: no numbers")
	}
	writeTok(t, bin, "#!/bin/sh\nexec sleep 20\n", 0o755)
	at := time.Now()
	if _, err := askUntil(300*time.Millisecond, cleanEnv(), "x\n", func([]byte) bool { return true }, bin); err == nil || time.Since(at) > 5*time.Second {
		t.Fatalf("one that hangs is ended: %v", err)
	}
	if _, err := codexUsage(""); err == nil {
		t.Fatal("not installed")
	}
}

func TestGeminiUsageIsWhatIsUsed(t *testing.T) {
	out := `some log line
{"status":"SUCCESS","num_turns":0,"command":{"data":{"groups":[{"name":"Claude and GPT models","buckets":[{"window":"5h","remaining_fraction":0.1}]},{"name":"Gemini Models","buckets":[{"window":"weekly","remaining_fraction":0.9949682,"reset_time":"2027-01-07T02:26:58Z"},{"window":"5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"},{"window":"24h"}]}]}}}
`
	l, err := geminiLimits(out)
	if err != nil || len(l) != 2 || l[0].UsedPct != 0.5 || *l[0].Minutes != 10080 || *l[0].ResetsAt != 1799288818 || l[1].UsedPct != 0 || *l[1].Minutes != 300 || l[1].ResetsAt != nil {
		t.Fatalf("%+v %v", l, err)
	}
	for _, bad := range []string{"", "Please sign in", `{"status":"ERROR"}`, `{"status":"SUCCESS","command":{"data":{"groups":[]}}}`} {
		if _, err := geminiLimits(bad); err == nil {
			t.Fatalf("%q has no numbers", bad)
		}
	}
}

func TestEngineUsageUnknownEngine(t *testing.T) {
	if _, err := opEngineUsage(map[string]any{"engine": "claude"}); err == nil {
		t.Fatal("only codex and agy")
	}
}

// KRIYA_REAL_USAGE=1: this machine's own Codex and Antigravity, as Kriya Host asks them.
func TestRealUsage(t *testing.T) {
	if os.Getenv("KRIYA_REAL_USAGE") == "" {
		t.Skip("KRIYA_REAL_USAGE=1 asks the real ones")
	}
	for _, e := range []string{"codex", "agy"} {
		r, err := opEngineUsage(map[string]any{"engine": e})
		b, _ := json.Marshal(r)
		t.Logf("%s: %s %v", e, b, err)
	}
}
