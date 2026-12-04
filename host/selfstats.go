package main

import (
	"os"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// kriya-host's own heartbeat (item 106, docs/HEALTH.md): sent with the caps every 30 s, shown in the launchpad's
// Health view next to Kriya Desktop and the bridges. Its memory, its goroutines, when it started and its last error
// (short, secrets scrubbed). Never argv.

var started = time.Now()

var lastErr struct {
	sync.Mutex
	msg string
	at  time.Time
}

var reSecret = []struct {
	re *regexp.Regexp
	to string
}{
	{regexp.MustCompile(`(?i)([?&](?:token|key|secret|t)=)[^\s&#"']+`), "${1}…"},
	{regexp.MustCompile(`(?i)(bearer\s+)[\w.~+/=-]+`), "${1}…"},
	{regexp.MustCompile(`\b[a-fA-F0-9]{32,}\b`), "…"},
}

// noteError keeps the last error for the heartbeat.
func noteError(msg string) {
	for _, r := range reSecret {
		msg = r.re.ReplaceAllString(msg, r.to)
	}
	msg = strings.Join(strings.Fields(msg), " ")
	if len(msg) > 300 {
		msg = msg[:297] + "…"
	}
	lastErr.Lock()
	lastErr.msg, lastErr.at = msg, time.Now()
	lastErr.Unlock()
}

func selfStats() map[string]any {
	s := map[string]any{"goroutines": float64(runtime.NumGoroutine()), "startedAt": started.UTC().Format(time.RFC3339), "lastError": nil, "lastErrorAt": nil}
	if b, err := os.ReadFile("/proc/self/status"); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			if f := strings.Fields(l); len(f) >= 2 && f[0] == "VmRSS:" {
				if kb, err := strconv.ParseFloat(f[1], 64); err == nil {
					s["rssMB"] = float64(int(kb/1024*10)) / 10
				}
			}
		}
	}
	if _, ok := s["rssMB"]; !ok {
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		s["rssMB"] = float64(m.Sys / (1 << 20))
	}
	lastErr.Lock()
	if lastErr.msg != "" {
		s["lastError"], s["lastErrorAt"] = lastErr.msg, lastErr.at.UTC().Format(time.RFC3339)
	}
	lastErr.Unlock()
	return s
}
