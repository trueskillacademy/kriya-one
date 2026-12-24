package main

// HOST-UPD1: an update of Kriya Host always ends finished or rolled back, and Kriya One hears which.
// install.sh (host/install/install.sh) swaps the program, restarts the service, waits until Kriya One sees this machine
// again and goes back by itself when it doesn't. When install.sh itself is gone (killed, the computer restarted), what
// it was doing is still in <folder>/update.json, and the Kriya Host that runs then takes over:
//   - it reached Kriya One: the update is finished (Kriya One saw the new version in the hello);
//   - it is started again and again, or Kriya One answers but never lets it in: the previous program goes back;
//   - it is the old one (the swap never happened, or it was undone): the update failed, nothing is left half-way.
// A report that could not be sent (no network then) goes out as soon as there is a connection.
// Not on Windows: install.ps1 doesn't write update.json.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

type updateJournal struct {
	State    string `json:"state"` // swapping | waiting | rolling-back | failed
	From     string `json:"from"`
	To       string `json:"to"`
	Token    string `json:"token"`
	Pid      int    `json:"pid"`
	Reason   string `json:"reason"`
	Attempts int    `json:"attempts,omitempty"` // starts of the new version without install.sh
}

const (
	guardMaxStarts = 5
	guardTick      = 10 * time.Second
	guardRejoin    = 3 * time.Minute // this long with Kriya One answering, and still not connected: go back
)

var guard struct{ connected atomic.Bool }

func updateJournalPath() string { return filepath.Join(baseDir(), "update.json") }

func readUpdateJournal() *updateJournal {
	b, err := os.ReadFile(updateJournalPath())
	if err != nil {
		return nil
	}
	var j updateJournal
	if json.Unmarshal(b, &j) != nil || j.State == "" {
		return nil
	}
	return &j
}

// writeUpdateJournal: on one line, as install.sh writes it (it reads it with grep and sed).
func writeUpdateJournal(j *updateJournal) {
	if b, err := json.Marshal(j); err == nil {
		_ = writeFileAtomic(updateJournalPath(), append(b, '\n'))
	}
}

// updaterAlive: is the install.sh that wrote it still running (by its pid, and that it is a shell)?
var updaterAlive = func(pid int) bool {
	if pid <= 0 || !pidRunning(pid) {
		return false
	}
	r := run(5*time.Second, "", "ps", "-p", fmt.Sprint(pid), "-o", "comm=")
	c := filepath.Base(strings.TrimPrefix(strings.TrimSpace(r.Stdout), "-"))
	return r.Code != 0 || c == "sh" || c == "dash" || c == "bash" || c == "zsh"
}

// updateGuard: what one look does. answers, post and restart are replaced in tests.
type updateGuard struct {
	exe     string                          // <folder>/bin/kriya-host
	ver     string                          // this program's version
	answers func() bool                     // does Kriya One answer at all?
	post    func(token, reason string) bool // tell Kriya One; true once it answered
	restart func()                          // start the program that is in place now
	say     func(string)
	waited  time.Duration
}

// begin: at the start of `kriya-host run`.
func (g *updateGuard) begin() {
	j := readUpdateJournal()
	if j == nil || j.State == "failed" || j.State == "rolling-back" || j.To != g.ver || updaterAlive(j.Pid) {
		return
	}
	j.Attempts++
	writeUpdateJournal(j)
	if j.Attempts > guardMaxStarts {
		g.goBack(j, fmt.Sprintf("kriya-host %s was started %d times and never reached Kriya One", j.To, j.Attempts-1))
	}
}

// look: every guardTick while there is an update.json. It returns false once there is nothing left to watch.
func (g *updateGuard) look(connected bool, passed time.Duration) bool {
	j := readUpdateJournal()
	if j == nil {
		return false
	}
	if j.State == "failed" {
		if updaterAlive(j.Pid) {
			return true // install.sh is still trying to send it
		}
		if j.Token == "" || g.post(j.Token, j.Reason) {
			_ = os.Remove(updateJournalPath())
			return false
		}
		return true
	}
	if updaterAlive(j.Pid) {
		return true
	}
	if j.To != g.ver {
		why := j.Reason
		if why == "" {
			why = fmt.Sprintf("the update to kriya-host %s was cut off", j.To)
		}
		j.State, j.Reason = "failed", fmt.Sprintf("%s; kriya-host %s runs", why, g.ver)
		writeUpdateJournal(j)
		return true
	}
	if j.State == "rolling-back" {
		if _, err := os.Stat(g.exe + ".prev"); os.IsNotExist(err) {
			// Killed after the old program was put back and before its service was started: this is still the new one.
			j.State, j.Reason = "failed", j.Reason+"; rolled back to the previous Kriya Host"
			g.leave(j)
			return true
		}
	}
	if connected {
		_ = os.Remove(updateJournalPath())
		g.say("update to " + j.To + " finished (the installer was cut off)")
		return false
	}
	if j.State == "rolling-back" { // cut off before the old program was put back
		g.goBack(j, j.Reason)
		return true
	}
	if g.answers() {
		if g.waited += passed; g.waited >= guardRejoin {
			g.goBack(j, fmt.Sprintf("kriya-host %s did not rejoin although Kriya One answers", j.To))
		}
	}
	return true
}

// goBack: the previous program in place of this one; the service manager starts it.
func (g *updateGuard) goBack(j *updateJournal, why string) {
	prev := g.exe + ".prev"
	out, err := exec.Command(prev, "version").Output()
	if err != nil || len(bytes.TrimSpace(out)) == 0 {
		g.say("can't go back: no working " + prev)
		return
	}
	j.State, j.Reason = "failed", why+"; rolled back to the previous Kriya Host"
	writeUpdateJournal(j)
	if err := os.Rename(prev, g.exe); err != nil {
		g.say("can't go back: " + err.Error())
		return
	}
	g.leave(j)
}

// leave: the old program is in place again; say so and start it.
func (g *updateGuard) leave(j *updateJournal) {
	writeUpdateJournal(j)
	g.say(j.Reason)
	// The previous one may be too old to know update.json: said now, if it can be.
	if j.Token != "" && g.post(j.Token, j.Reason) {
		_ = os.Remove(updateJournalPath())
	}
	g.restart()
}

func updateGuardStart(c *Config) {
	if runtime.GOOS == "windows" {
		return
	}
	hc := &http.Client{Timeout: 15 * time.Second}
	g := &updateGuard{
		exe: filepath.Join(baseDir(), "bin", "kriya-host"),
		ver: version,
		answers: func() bool {
			r, err := hc.Get(c.URL + "/healthz")
			if err != nil {
				return false
			}
			r.Body.Close()
			return r.StatusCode < 500
		},
		post: func(token, reason string) bool {
			b, _ := json.Marshal(map[string]string{"failed": reason})
			r, err := hc.Post(c.URL+"/host/update-check/"+token, "application/json", bytes.NewReader(b))
			if err != nil {
				return false
			}
			r.Body.Close()
			return r.StatusCode < 500
		},
		restart: func() {
			// In place of this process: also right where no service manager would start it again.
			exe := filepath.Join(baseDir(), "bin", "kriya-host")
			_ = syscall.Exec(exe, append([]string{exe}, os.Args[1:]...), os.Environ())
			os.Exit(1) // systemd Restart=on-failure, launchd KeepAlive SuccessfulExit=false
		},
		say: func(s string) { fmt.Fprintln(os.Stderr, "kriya-host: "+s) },
	}
	g.begin()
	go func() {
		for {
			if g.look(guard.connected.Load(), guardTick) {
				time.Sleep(guardTick)
			} else {
				g.waited = 0
				time.Sleep(time.Minute) // a report an update leaves behind later on is found too
			}
		}
	}()
}
