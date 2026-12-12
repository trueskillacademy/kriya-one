package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The launchpad autoheal (lpheal.go) against fake docker, curl and notify-send (KRIYA_HOST_DOCKER, KRIYA_HOST_CURL,
// KRIYA_HOST_NOTIFY: explicit paths, never PATH). The fakes keep their state in files of the test's folder: the
// container's status (running, exited, absent), whether /healthz answers, whether `compose up` hangs or fails.

type fakeHost struct {
	t   *testing.T
	dir string // the fakes' state
	h   *healer
	now time.Time
}

const fakeDocker = `#!/bin/sh
D=__D__
echo "$*" >> $D/docker.calls
case "$1" in
inspect)
  [ -f $D/absent ] && { echo "Error: No such object: $2" >&2; exit 1; }
  st=$(cat $D/status 2>/dev/null || echo running); run=false; [ "$st" = running ] && run=true
  hl=$(cat $D/health 2>/dev/null || echo unhealthy)
  echo '[{"State":{"Status":"'$st'","Running":'$run',"Health":{"Status":"'$hl'"}},"Config":{"Labels":{"com.docker.compose.project":"kriya","com.docker.compose.project.working_dir":"'$D/install'","com.docker.compose.project.config_files":"'$D/install/docker-compose.yaml'","com.docker.compose.service":"launchpad"}}}]'
  ;;
compose)
  pwd > $D/compose.cwd
  [ -f $D/up_hang ] && { sleep 30; exit 0; }
  [ -f $D/up_fail ] && { echo "Error response from daemon: boom" >&2; exit 1; }
  echo running > $D/status; rm -f $D/absent
  [ -f $D/stays_down ] || rm -f $D/down
  ;;
rm)
  rm -f $D/up_hang $D/up_fail; touch $D/absent
  ;;
info) echo 27.0 ;;
esac
exit 0
`

const fakeCurl = `#!/bin/sh
D=__D__
echo "$*" >> $D/curl.calls
[ -f $D/down ] && { echo "curl: (28) Operation timed out after 5000 milliseconds" >&2; exit 28; }
exit 0
`

const fakeNotify = `#!/bin/sh
echo "$*" >> __D__/notify.calls
`

func newFakeHost(t *testing.T) *fakeHost {
	t.Helper()
	tmp := t.TempDir()
	t.Setenv("HOME", filepath.Join(tmp, "home"))
	// HT1: never the KRIYA_HOST_HOME the tests inherited (a host worker's is the machine's live folder).
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(tmp, "home", ".kriya-host"))
	d := filepath.Join(tmp, "fake")
	for _, p := range []string{d, filepath.Join(d, "install"), filepath.Join(tmp, "home")} {
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write := func(name, body string) string {
		p := filepath.Join(d, name)
		if err := os.WriteFile(p, []byte(strings.ReplaceAll(body, "__D__", d)), 0o755); err != nil {
			t.Fatal(err)
		}
		return p
	}
	t.Setenv("KRIYA_HOST_DOCKER", write("docker", fakeDocker))
	t.Setenv("KRIYA_HOST_CURL", write("curl", fakeCurl))
	t.Setenv("KRIYA_HOST_NOTIFY", write("notify-send", fakeNotify))
	f := &fakeHost{t: t, dir: d, now: time.Date(2026, 11, 13, 7, 0, 0, 0, time.UTC)}
	f.h = newHealer(&Config{})
	f.h.now = func() time.Time { return f.now }
	f.h.upTimeout, f.h.rmTimeout, f.h.backTimeout, f.h.backPoll = 3*time.Second, 3*time.Second, 300*time.Millisecond, 20*time.Millisecond
	return f
}

func (f *fakeHost) set(name, content string) {
	if err := os.WriteFile(filepath.Join(f.dir, name), []byte(content), 0o644); err != nil {
		f.t.Fatal(err)
	}
}
func (f *fakeHost) unset(name string) { _ = os.Remove(filepath.Join(f.dir, name)) }
func (f *fakeHost) read(name string) string {
	b, _ := os.ReadFile(filepath.Join(f.dir, name))
	return string(b)
}

// ticks: n polls, 15 s apart on the fake clock.
func (f *fakeHost) ticks(n int) {
	for i := 0; i < n; i++ {
		f.h.tick()
		f.now = f.now.Add(15 * time.Second)
	}
}

func (f *fakeHost) composeUps() int { return strings.Count(f.read("docker.calls"), "compose ") }

func healLog(t *testing.T) string {
	b, _ := os.ReadFile(healLogPath())
	return string(b)
}

func TestHealHangLeadsToHeal(t *testing.T) {
	f := newFakeHost(t)
	f.ticks(2) // healthy
	if f.composeUps() != 0 || f.h.fails != 0 {
		t.Fatalf("healthy launchpad touched: %q", f.read("docker.calls"))
	}
	if c := f.read("curl.calls"); !strings.Contains(c, "-m 5") || !strings.Contains(c, "http://127.0.0.1:8800/healthz") {
		t.Fatalf("health probe: %q", c)
	}
	f.set("down", "") // running, but /healthz times out (13 Nov)
	f.ticks(3)
	if f.composeUps() != 0 {
		t.Fatalf("healed after 3 failures: %q", f.read("docker.calls"))
	}
	f.ticks(1)
	calls := f.read("docker.calls")
	if !strings.Contains(calls, "compose --project-directory "+filepath.Join(f.dir, "install")+" -p kriya -f "+filepath.Join(f.dir, "install", "docker-compose.yaml")+" up -d --no-build --force-recreate launchpad") {
		t.Fatalf("no compose up after 4 failures: %q", calls)
	}
	if strings.Contains(calls, "rm -f") {
		t.Fatalf("force remove although up worked: %q", calls)
	}
	if strings.TrimSpace(f.read("compose.cwd")) != filepath.Join(f.dir, "install") {
		t.Fatalf("compose ran in %q", f.read("compose.cwd"))
	}
	lg := healLog(t)
	for _, w := range []string{"heal 1/3", "4 failed checks", "Operation timed out", "compose up: ok", "back after"} {
		if !strings.Contains(lg, w) {
			t.Errorf("heal log lacks %q:\n%s", w, lg)
		}
	}
	if n := f.read("notify.calls"); !strings.Contains(n, "back") {
		t.Fatalf("user not told it is back: %q", n)
	}
	st := f.h.status()
	if st["state"] != "ok" || st["heals1h"] != 1 {
		t.Fatalf("status after heal: %v", st)
	}
}

func TestHealHungRestartForceRemoves(t *testing.T) {
	f := newFakeHost(t)
	f.h.upTimeout = 400 * time.Millisecond
	f.set("down", "")
	f.set("up_hang", "")
	start := time.Now()
	f.ticks(4)
	if el := time.Since(start); el > 10*time.Second {
		t.Fatalf("a hung compose up was waited for %s", el)
	}
	calls := strings.Split(strings.TrimSpace(f.read("docker.calls")), "\n")
	var seq []string
	for _, c := range calls {
		if strings.HasPrefix(c, "compose") || strings.HasPrefix(c, "rm") {
			seq = append(seq, c)
		}
	}
	if len(seq) != 3 || !strings.Contains(seq[0], "up -d") || seq[1] != "rm -f kriya-launchpad" || !strings.Contains(seq[2], "up -d --no-build launchpad") {
		t.Fatalf("want up (hangs), rm -f, up; got %q", seq)
	}
	lg := healLog(t)
	for _, w := range []string{"timed out after", "docker rm -f kriya-launchpad: ok", "back after"} {
		if !strings.Contains(lg, w) {
			t.Errorf("heal log lacks %q:\n%s", w, lg)
		}
	}
}

func TestHealHourlyCap(t *testing.T) {
	f := newFakeHost(t)
	f.set("down", "")
	f.set("stays_down", "") // every restart "works" but /healthz never comes back
	f.ticks(4 * 3)
	if n := f.composeUps(); n != 3 {
		t.Fatalf("want 3 heals, got %d: %q", n, f.read("docker.calls"))
	}
	f.ticks(4 * 3) // well within the hour: no 4th heal, one alert
	if n := f.composeUps(); n != 3 {
		t.Fatalf("heal past the cap: %d", n)
	}
	lg := healLog(t)
	if strings.Count(lg, "ALERT") != 1 {
		t.Fatalf("want one alert:\n%s", lg)
	}
	if n := f.read("notify.calls"); strings.Count(n, "not healing") != 1 {
		t.Fatalf("want one alert notification: %q", n)
	}
	if st := f.h.status(); st["state"] != "capped" {
		t.Fatalf("status: %v", st)
	}
	f.now = f.now.Add(time.Hour)
	f.ticks(4)
	if n := f.composeUps(); n != 4 {
		t.Fatalf("no heal an hour later: %d", n)
	}
	// The count survives a restart of kriya-host (state file).
	h2 := newHealer(&Config{})
	h2.now = f.h.now
	if n := h2.recentHeals(); n != 1 || len(h2.st.Heals) != 4 {
		t.Fatalf("after reload: %d heals in the last hour, %d kept", n, len(h2.st.Heals))
	}
}

func TestHealDeliberateStopDoesNothing(t *testing.T) {
	f := newFakeHost(t)
	f.set("down", "")
	f.set("status", "exited") // docker compose stop
	f.ticks(10)
	if f.composeUps() != 0 || strings.Contains(f.read("docker.calls"), "rm ") {
		t.Fatalf("healed a stopped launchpad: %q", f.read("docker.calls"))
	}
	if st := f.h.status(); st["state"] != "stopped" {
		t.Fatalf("status: %v", st)
	}
	f.set("absent", "") // docker compose down
	f.ticks(10)
	if f.composeUps() != 0 {
		t.Fatalf("healed a removed launchpad: %q", f.read("docker.calls"))
	}
	if st := f.h.status(); st["state"] != "absent" {
		t.Fatalf("status: %v", st)
	}
	// Running but the install/update scripts' maintenance marker is there (fresh): nothing.
	f.unset("absent")
	f.set("status", "running")
	f.set("install/.kriya-maintenance", "update.sh\n")
	f.ticks(1) // learns the install folder
	mt := f.now.Add(-time.Minute)
	_ = os.Chtimes(filepath.Join(f.dir, "install/.kriya-maintenance"), mt, mt)
	f.ticks(10)
	if f.composeUps() != 0 {
		t.Fatalf("healed during maintenance: %q", f.read("docker.calls"))
	}
	if st := f.h.status(); st["state"] != "maintenance" {
		t.Fatalf("status: %v", st)
	}
	// A marker left behind for hours by a script that died no longer holds the heal back.
	old := f.now.Add(-3 * time.Hour)
	_ = os.Chtimes(filepath.Join(f.dir, "install/.kriya-maintenance"), old, old)
	f.ticks(4)
	if f.composeUps() != 1 {
		t.Fatalf("stale marker blocked the heal: %q", f.read("docker.calls"))
	}
	// Docker still starting it (health "starting"): failures don't count.
	f2 := newFakeHost(t)
	f2.set("down", "")
	f2.set("health", "starting")
	f2.ticks(10)
	if f2.composeUps() != 0 {
		t.Fatalf("healed while starting: %q", f2.read("docker.calls"))
	}
}

func TestHealOptOut(t *testing.T) {
	f := newFakeHost(t)
	f.h.cfg = &Config{LaunchpadHeal: &HealConfig{Off: true}}
	f.set("down", "")
	f.ticks(10)
	if f.composeUps() != 0 || f.read("curl.calls") != "" {
		t.Fatalf("autoheal off still probed or healed: %q %q", f.read("docker.calls"), f.read("curl.calls"))
	}
	if st := f.h.status(); st["enabled"] != false || st["state"] != "off" {
		t.Fatalf("status: %v", st)
	}
	t.Setenv("KRIYA_HOST_LAUNCHPAD_HEAL", "off")
	if healEnabled(&Config{}) {
		t.Fatal("KRIYA_HOST_LAUNCHPAD_HEAL=off ignored")
	}
}

func TestHealManual(t *testing.T) {
	f := newFakeHost(t)
	// Healthy: a manual heal still restarts (the user asked), and goes past the hourly cap.
	for i := 0; i < 4; i++ {
		if err := f.h.heal("by hand", true); err != nil {
			t.Fatal(err)
		}
	}
	if n := f.composeUps(); n != 4 {
		t.Fatalf("manual heals: %d", n)
	}
	if !strings.Contains(healLog(t), "by hand") {
		t.Fatal("manual heal not logged")
	}
}

func TestHealProbeTimeoutWithoutCurl(t *testing.T) {
	// Without curl, the Go client probes, with the same 5 s cap (here shortened).
	t.Setenv("KRIYA_HOST_CURL", filepath.Join(t.TempDir(), "missing"))
	h := newHealer(&Config{})
	h.probeTimeout = 200 * time.Millisecond
	if err := h.probe("http://127.0.0.1:1/healthz"); err == nil {
		t.Fatal("probe of a closed port passed")
	}
}
