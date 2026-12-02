package main

// The launchpad autoheal (batch 22 item 89). On a machine that runs the Kriya launchpad in Docker, the service polls
// its /healthz every 15 s (5 s timeout). Docker's `restart: unless-stopped` covers a crash, not a container that is
// "running" but no longer answers (13 Nov 2026: the launchpad's main thread died in a kernel Oops, the container stayed
// "running" for 20 minutes and `docker restart` hung). After 4 failures in a row:
//
//  1. docker compose up -d --no-build --force-recreate launchpad   in the install folder, under a timeout;
//  2. if that hangs or fails: docker rm -f kriya-launchpad, then docker compose up -d --no-build launchpad.
//
// At most 3 heals an hour; past that it only alerts (once) until the hour has passed. Every step goes to
// ~/.kriya-host/launchpad-heal/heal.log; the user is told when the launchpad is back (notify-send on this machine's
// desktop, and the caps' launchpadHeal, which the launchpad shows under Settings → Machines).
//
// It never acts on a launchpad stopped on purpose: only a container Docker says is running (and not still starting)
// counts; `docker compose stop` (exited), `down` (no container), `docker pause` and a stopped Docker daemon do not.
// The install and update scripts also write <install folder>/.kriya-maintenance while they work (ignored once it is
// older than 2 hours, so a script that died can't switch the heal off for good).
//
// Opt-out: `kriya-host launchpad off` (config.json "launchpadHeal": {"off": true}) or KRIYA_HOST_LAUNCHPAD_HEAL=off.
// By hand: `kriya-host launchpad status|heal|on|off`. Tests give docker, curl and notify-send by explicit path
// (KRIYA_HOST_DOCKER, KRIYA_HOST_CURL, KRIYA_HOST_NOTIFY).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// HealConfig is config.json's "launchpadHeal": everything optional.
type HealConfig struct {
	Off       bool   `json:"off,omitempty"`
	Dir       string `json:"dir,omitempty"`       // the install folder (default: the container's compose working_dir label)
	Container string `json:"container,omitempty"` // default kriya-launchpad
	Service   string `json:"service,omitempty"`   // the compose service, default launchpad
	URL       string `json:"url,omitempty"`       // default http://127.0.0.1:8800/healthz
}

const maintenanceMarker = ".kriya-maintenance"

func healDir() string     { return filepath.Join(baseDir(), "launchpad-heal") }
func healLogPath() string { return filepath.Join(healDir(), "heal.log") }
func healStatePath() string {
	return filepath.Join(healDir(), "state.json")
}

func healEnabled(c *Config) bool {
	if v := strings.ToLower(os.Getenv("KRIYA_HOST_LAUNCHPAD_HEAL")); v == "off" || v == "0" || v == "false" {
		return false
	}
	return c == nil || c.LaunchpadHeal == nil || !c.LaunchpadHeal.Off
}

// healState is state.json: kept across restarts of this service, so the hourly cap holds.
type healState struct {
	Heals   []time.Time `json:"heals"`
	Alerted bool        `json:"alerted,omitempty"`
	// What the last inspect said about the compose project (a removed container has no labels left to read).
	Project     string   `json:"project,omitempty"`
	WorkDir     string   `json:"workDir,omitempty"`
	ConfigFiles []string `json:"configFiles,omitempty"`
	Service     string   `json:"service,omitempty"`
	// A heal whose launchpad wasn't back yet when it ended: the poll tells the user when it is.
	Pending *time.Time `json:"pending,omitempty"`
	LastOK  *time.Time `json:"lastOk,omitempty"`
}

type healer struct {
	cfg                    *Config
	now                    func() time.Time
	interval, probeTimeout time.Duration
	upTimeout, rmTimeout   time.Duration
	backTimeout, backPoll  time.Duration
	threshold, perHour     int
	mu                     sync.Mutex
	fails                  int
	lastErr, state         string
	st                     healState
}

func newHealer(c *Config) *healer {
	h := &healer{cfg: c, now: time.Now, interval: 15 * time.Second, probeTimeout: 5 * time.Second,
		upTimeout: 2 * time.Minute, rmTimeout: time.Minute, backTimeout: 2 * time.Minute, backPoll: 3 * time.Second,
		threshold: 4, perHour: 3, state: "starting"}
	if b, err := os.ReadFile(healStatePath()); err == nil {
		_ = json.Unmarshal(b, &h.st)
	}
	return h
}

func (h *healer) hc() HealConfig {
	if h.cfg != nil && h.cfg.LaunchpadHeal != nil {
		return *h.cfg.LaunchpadHeal
	}
	return HealConfig{}
}
func (h *healer) container() string { return firstNonEmpty(h.hc().Container, "kriya-launchpad") }
func (h *healer) url() string       { return firstNonEmpty(h.hc().URL, "http://127.0.0.1:8800/healthz") }
func (h *healer) service() string   { return firstNonEmpty(h.hc().Service, h.st.Service, "launchpad") }
func (h *healer) installDir() string {
	return expand(firstNonEmpty(h.hc().Dir, h.st.WorkDir))
}

func dockerBin() string { return firstNonEmpty(os.Getenv("KRIYA_HOST_DOCKER"), "docker") }

func (h *healer) save() {
	_ = os.MkdirAll(healDir(), 0o700)
	b, _ := json.MarshalIndent(h.st, "", "  ")
	tmp := healStatePath() + ".tmp"
	if os.WriteFile(tmp, b, 0o600) == nil {
		_ = os.Rename(tmp, healStatePath())
	}
}

func (h *healer) logf(f string, a ...any) {
	line := h.now().Local().Format("2006-01-02 15:04:05 MST") + " " + fmt.Sprintf(f, a...)
	fmt.Fprintln(os.Stderr, "kriya-host: launchpad: "+fmt.Sprintf(f, a...))
	if strings.HasPrefix(f, "ALERT") {
		noteError("launchpad: " + fmt.Sprintf(f, a...))
	}
	_ = os.MkdirAll(healDir(), 0o700)
	if fi, err := os.Stat(healLogPath()); err == nil && fi.Size() > 1<<20 {
		_ = os.Rename(healLogPath(), healLogPath()+".1")
	}
	if fh, err := os.OpenFile(healLogPath(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
		fmt.Fprintln(fh, line)
		fh.Close()
	}
}

// notify: a desktop notification on this machine (best effort; the heal log and the caps carry it too).
func (h *healer) notify(title, body string) {
	bin := os.Getenv("KRIYA_HOST_NOTIFY")
	if bin == "" {
		p, err := exec.LookPath("notify-send")
		if err != nil {
			return
		}
		bin = p
	}
	runCmd(10*time.Second, "", bin, "-a", "Kriya Host", title, body)
}

// runCmd: a command under a timeout, in its own process group, killed whole when the time is up (docker compose runs
// a plugin process under the docker CLI; a hung one must not outlive the timeout).
func runCmd(timeout time.Duration, dir, name string, args ...string) (res, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	cmd.Env = cleanEnv()
	detach(cmd)
	cmd.Cancel = func() error { return killGroup(cmd) }
	cmd.WaitDelay = 2 * time.Second
	var out, errb strings.Builder
	cmd.Stdout, cmd.Stderr = &out, &errb
	err := cmd.Run()
	timedOut := ctx.Err() == context.DeadlineExceeded
	code := 0
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		} else {
			code = 127
			errb.WriteString(err.Error())
		}
	}
	if timedOut && code == 0 {
		code = 124
	}
	return res{code, out.String(), errb.String()}, timedOut
}

// probe: GET /healthz with the timeout: curl when there is one (KRIYA_HOST_CURL, else PATH), else Go's client.
func (h *healer) probe(url string) error {
	secs := fmt.Sprint(int(h.probeTimeout.Round(time.Second) / time.Second))
	if secs == "0" {
		secs = "1"
	}
	curl := os.Getenv("KRIYA_HOST_CURL")
	if curl == "" {
		curl, _ = exec.LookPath("curl")
	} else if _, err := os.Stat(curl); err != nil {
		curl = ""
	}
	if curl != "" {
		r, timedOut := runCmd(h.probeTimeout+2*time.Second, "", curl, "-fsS", "-m", secs, "-o", "/dev/null", url)
		if r.Code == 0 {
			return nil
		}
		if timedOut {
			return errors.New("no answer")
		}
		return errors.New(firstNonEmpty(oneLine(r.Stderr), fmt.Sprintf("curl exit %d", r.Code)))
	}
	cl := &http.Client{Timeout: h.probeTimeout}
	resp, err := cl.Get(url)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}

func oneLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.LastIndexByte(s, '\n'); i >= 0 {
		s = s[i+1:]
	}
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// inspect: the container's state ("running", "exited", "paused", …; "absent" without one; "docker-down" when the
// daemon can't be reached; "unknown" when docker didn't answer in time) and its Docker health.
func (h *healer) inspect() (state, health string) {
	r, timedOut := runCmd(15*time.Second, "", dockerBin(), "inspect", h.container())
	if timedOut {
		return "unknown", ""
	}
	if r.Code != 0 {
		if strings.Contains(r.Stderr, "No such") {
			return "absent", ""
		}
		return "docker-down", ""
	}
	var v []struct {
		State struct {
			Status  string
			Running bool
			Health  *struct{ Status string }
		}
		Config struct{ Labels map[string]string }
	}
	if json.Unmarshal([]byte(r.Stdout), &v) != nil || len(v) == 0 {
		return "unknown", ""
	}
	l := v[0].Config.Labels
	if p := l["com.docker.compose.project"]; p != "" {
		h.st.Project, h.st.WorkDir, h.st.Service = p, l["com.docker.compose.project.working_dir"], l["com.docker.compose.service"]
		h.st.ConfigFiles = nil
		for _, f := range strings.Split(l["com.docker.compose.project.config_files"], ",") {
			if f = strings.TrimSpace(f); f != "" {
				h.st.ConfigFiles = append(h.st.ConfigFiles, f)
			}
		}
	}
	if v[0].State.Health != nil {
		health = v[0].State.Health.Status
	}
	return v[0].State.Status, health
}

// maintenance: the install/update scripts' marker, fresh (under 2 hours old).
func (h *healer) maintenance() bool {
	d := h.installDir()
	if d == "" {
		return false
	}
	fi, err := os.Stat(filepath.Join(d, maintenanceMarker))
	return err == nil && h.now().Sub(fi.ModTime()) < 2*time.Hour
}

func (h *healer) recentHeals() int {
	n := 0
	for _, t := range h.st.Heals {
		if h.now().Sub(t) < time.Hour {
			n++
		}
	}
	return n
}

// tick: one poll. Healthy → reset (and tell the user a pending heal worked). Failing → count, only while Docker says
// the container runs; the 4th failure in a row heals.
func (h *healer) tick() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !healEnabled(h.cfg) {
		h.state, h.fails = "off", 0
		return
	}
	err := h.probe(h.url())
	if err == nil {
		if h.st.Pending != nil {
			h.logf("back: /healthz answers again (%s after the heal)", h.now().Sub(*h.st.Pending).Round(time.Second))
			h.notify("Kriya launchpad is back", "kriya-host restarted it after it stopped answering; it answers again.")
			h.st.Pending = nil
		}
		if h.fails > 0 || h.st.Alerted || h.st.LastOK == nil {
			t := h.now()
			h.st.LastOK, h.st.Alerted = &t, false
			h.save()
		}
		h.fails, h.lastErr, h.state = 0, "", "ok"
		return
	}
	h.lastErr = err.Error()
	state, health := h.inspect()
	switch {
	case state == "absent" || state == "docker-down" || state == "paused" || state == "exited" || state == "created" || state == "dead" || state == "removing":
		// Stopped or removed on purpose (or by Docker): not ours to start.
		h.fails = 0
		h.state = map[string]string{"absent": "absent", "docker-down": "docker-down", "paused": "paused"}[state]
		if h.state == "" {
			h.state = "stopped"
		}
		return
	case state == "restarting" || health == "starting":
		h.fails, h.state = 0, "starting"
		return
	case h.maintenance():
		h.fails, h.state = 0, "maintenance"
		return
	}
	h.fails++
	h.state = "failing"
	if h.fails < h.threshold {
		return
	}
	if h.recentHeals() >= h.perHour {
		h.state = "capped"
		if !h.st.Alerted {
			h.st.Alerted = true
			h.save()
			h.logf("ALERT: the launchpad still doesn't answer (%s) after %d heals in the last hour: not healing again until the hour has passed. Check it by hand: kriya-host launchpad status", h.lastErr, h.recentHeals())
			h.notify("Kriya launchpad is down", fmt.Sprintf("It still doesn't answer after %d restarts in an hour; kriya-host is not healing it again. Check the machine.", h.recentHeals()))
		}
		return
	}
	_ = h.healLocked(fmt.Sprintf("%d failed checks in a row, last: %s", h.fails, h.lastErr), false)
	h.fails = 0
}

// heal: restart the launchpad now (kriya-host launchpad heal). manual skips the hourly cap.
func (h *healer) heal(reason string, manual bool) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s, _ := h.inspect(); s == "docker-down" {
		return errors.New("Docker isn't answering on this machine")
	}
	return h.healLocked(reason, manual)
}

func (h *healer) composeArgs(extra ...string) []string {
	a := []string{"compose"}
	if d := h.installDir(); d != "" {
		a = append(a, "--project-directory", d)
	}
	if h.st.Project != "" {
		a = append(a, "-p", h.st.Project)
	}
	for _, f := range h.st.ConfigFiles {
		a = append(a, "-f", f)
	}
	return append(append(a, "up", "-d", "--no-build"), extra...)
}

func (h *healer) healLocked(reason string, manual bool) error {
	if !manual && h.recentHeals() >= h.perHour {
		return fmt.Errorf("already %d heals in the last hour", h.recentHeals())
	}
	unlock, err := healLock()
	if err != nil {
		return err
	}
	defer unlock()
	h.st.Heals = append(h.st.Heals, h.now())
	keep := h.st.Heals[:0]
	for _, t := range h.st.Heals {
		if h.now().Sub(t) < 24*time.Hour {
			keep = append(keep, t)
		}
	}
	h.st.Heals, h.st.Alerted = keep, false
	h.save()
	what := fmt.Sprintf("heal %d/%d", h.recentHeals(), h.perHour)
	if manual {
		what = "heal (by hand)"
	}
	h.state = "healing"
	dir := h.installDir()
	h.logf("%s: %s: %s: docker %s", what, h.container(), reason, strings.Join(h.composeArgs("--force-recreate", h.service()), " "))
	started := h.now()
	wall := time.Now()
	r, to := runCmd(h.upTimeout, dir, dockerBin(), h.composeArgs("--force-recreate", h.service())...)
	if r.Code == 0 {
		h.logf("compose up: ok")
	} else {
		if to {
			h.logf("compose up: timed out after %s: docker rm -f %s", h.upTimeout, h.container())
		} else {
			h.logf("compose up: failed (exit %d: %s): docker rm -f %s", r.Code, oneLine(r.Stderr), h.container())
		}
		rr, rto := runCmd(h.rmTimeout, "", dockerBin(), "rm", "-f", h.container())
		switch {
		case rr.Code == 0:
			h.logf("docker rm -f %s: ok", h.container())
		case rto:
			h.logf("docker rm -f %s: timed out after %s", h.container(), h.rmTimeout)
		default:
			h.logf("docker rm -f %s: failed (exit %d: %s)", h.container(), rr.Code, oneLine(rr.Stderr))
		}
		r2, to2 := runCmd(h.upTimeout, dir, dockerBin(), h.composeArgs(h.service())...)
		switch {
		case r2.Code == 0:
			h.logf("compose up after rm: ok")
		case to2:
			h.logf("compose up after rm: timed out after %s", h.upTimeout)
		default:
			h.logf("compose up after rm: failed (exit %d: %s)", r2.Code, oneLine(r2.Stderr))
		}
	}
	// Wait for /healthz (the poll reports it later when this runs out first).
	restarted := time.Now()
	for time.Since(restarted) < h.backTimeout {
		if h.probe(h.url()) == nil {
			t := h.now()
			h.logf("back after %s: /healthz answers", time.Since(wall).Round(time.Second))
			h.notify("Kriya launchpad is back", "It had stopped answering ("+reason+"); kriya-host restarted it.")
			h.st.Pending, h.st.LastOK = nil, &t
			h.save()
			h.state, h.fails = "ok", 0
			return nil
		}
		time.Sleep(h.backPoll)
	}
	h.st.Pending = &started
	h.save()
	h.state = "failing"
	h.logf("not back yet after %s: kriya-host keeps polling", h.backTimeout)
	return errors.New("the launchpad doesn't answer yet")
}

// healLock: one heal at a time on this machine (the service's and `kriya-host launchpad heal`); a lock older than 10
// minutes is a dead holder's.
func healLock() (func(), error) {
	_ = os.MkdirAll(healDir(), 0o700)
	p := filepath.Join(healDir(), "heal.lock")
	for i := 0; i < 2; i++ {
		f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil {
			fmt.Fprintln(f, os.Getpid())
			f.Close()
			return func() { _ = os.Remove(p) }, nil
		}
		if fi, serr := os.Stat(p); serr == nil && time.Since(fi.ModTime()) > 10*time.Minute {
			_ = os.Remove(p)
			continue
		}
		break
	}
	return nil, errors.New("a heal is already running")
}

// status: what the caps and `kriya-host launchpad status` show.
func (h *healer) status() map[string]any {
	if !h.mu.TryLock() { // a heal runs (minutes, at worst): the caps don't wait for it
		return map[string]any{"enabled": true, "state": "healing", "log": healLogTail(5)}
	}
	defer h.mu.Unlock()
	return h.statusLocked()
}

func (h *healer) statusLocked() map[string]any {
	st := map[string]any{"enabled": healEnabled(h.cfg), "state": h.state, "fails": h.fails, "heals1h": h.recentHeals(), "max1h": h.perHour}
	if !healEnabled(h.cfg) {
		st["state"] = "off"
	}
	if h.lastErr != "" {
		st["lastError"] = h.lastErr
	}
	if n := len(h.st.Heals); n > 0 {
		st["lastHeal"] = h.st.Heals[n-1].UTC().Format(time.RFC3339)
	}
	st["log"] = healLogTail(5)
	return st
}

// healLogTail: the heal log's last n lines.
func healLogTail(n int) []string {
	t := tailLines(healLogPath(), n)
	if t == "" {
		return []string{}
	}
	return strings.Split(t, "\n")
}

// The service's healer (nil until the loop starts: machines without a launchpad report nothing).
var lpHealer struct {
	sync.Mutex
	h *healer
}

func healCapsInfo() map[string]any {
	lpHealer.Lock()
	h := lpHealer.h
	lpHealer.Unlock()
	if h == nil {
		return nil
	}
	st := h.status()
	if st["state"] == "absent" && st["heals1h"] == 0 {
		return nil
	}
	return st
}

// healLoop: the service's poll (main.go starts it). Settings are read again each time, so `kriya-host launchpad
// off` takes effect without a restart. A machine with no launchpad container just polls Docker once a minute.
func healLoop(c *Config) {
	h := newHealer(c)
	lpHealer.Lock()
	lpHealer.h = h
	lpHealer.Unlock()
	for {
		if nc, err := loadConfig(); err == nil {
			h.mu.Lock()
			h.cfg = nc
			h.mu.Unlock()
		}
		h.tick()
		wait := h.interval
		if s := h.status()["state"]; s == "absent" || s == "docker-down" || s == "off" {
			wait = time.Minute
		}
		time.Sleep(wait)
	}
}

// cmdLaunchpad: kriya-host launchpad status|heal|on|off.
func cmdLaunchpad(args []string) {
	c, err := loadConfig()
	if err != nil {
		c = &Config{}
	}
	sub := ""
	if len(args) > 0 {
		sub = args[0]
	}
	switch sub {
	case "status", "":
		h := newHealer(c)
		h.mu.Lock()
		err := h.probe(h.url())
		state, health := h.inspect()
		h.mu.Unlock()
		fmt.Printf("autoheal: %s\n", map[bool]string{true: "on", false: "off (kriya-host launchpad on)"}[healEnabled(c)])
		fmt.Printf("container %s: %s%s\n", h.container(), state, map[bool]string{true: ", health " + health, false: ""}[health != ""])
		if err != nil {
			fmt.Printf("%s: not answering (%v)\n", h.url(), err)
		} else {
			fmt.Printf("%s: ok\n", h.url())
		}
		if h.maintenance() {
			fmt.Printf("maintenance marker: %s (no heals while it is there)\n", filepath.Join(h.installDir(), maintenanceMarker))
		}
		fmt.Printf("install folder: %s\nheals in the last hour: %d of %d\nlog: %s\n", firstNonEmpty(h.installDir(), "(not known yet)"), h.recentHeals(), h.perHour, healLogPath())
		for _, l := range healLogTail(10) {
			fmt.Println("  " + l)
		}
	case "heal":
		h := newHealer(c)
		h.inspect() // learn the compose project
		if err := h.heal("by hand (kriya-host launchpad heal)", true); err != nil {
			fail("%v (log: %s)", err, healLogPath())
		}
		fmt.Println("the launchpad answers again")
	case "on", "off":
		if c.Key == "" {
			fail("not joined yet: nothing to switch")
		}
		if c.LaunchpadHeal == nil {
			c.LaunchpadHeal = &HealConfig{}
		}
		c.LaunchpadHeal.Off = sub == "off"
		if err := saveConfig(c); err != nil {
			fail("%v", err)
		}
		fmt.Printf("launchpad autoheal %s (the running service picks it up within a minute)\n", sub)
	default:
		fail("launchpad status|heal|on|off")
	}
}
