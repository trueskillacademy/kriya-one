package main

// A kriya-host with its own KRIYA_HOST_HOME never touches another Kriya Host's login service (0.4.8, H2): on
// 1 Dec 2026 `KRIYA_HOST_HOME=… kriya-host join …` without KRIYA_HOST_UNIT rewrote ~/.config/systemd/user/
// kriya-host.service and restarted the machine's own Kriya Host onto another binary. The CLI tests run the test
// binary as kriya-host (TestMain "khmain") in a throwaway HOME and XDG_CONFIG_HOME, with a fake systemctl and
// loginctl first and alone on PATH: no real unit is written and no real service is touched.

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func TestHomeServiceName(t *testing.T) {
	for in, want := range map[string]string{
		"/home/u/.kriya-host-professional":  "kriya-host-professional",
		"/home/u/.kriya-host-test":          "kriya-host-test",
		"/tmp/t/khome":                      "kriya-host-khome",
		"/tmp/t/My Host!":                   "kriya-host-my-host",
		"/tmp/t/kriya-host-npx.1":           "kriya-host-npx.1",
		"/tmp/t/" + strings.Repeat("x", 80): "kriya-host-" + strings.Repeat("x", 53),
	} {
		if got := homeServiceName(in); got != want || !serviceNameRe.MatchString(got) {
			t.Errorf("homeServiceName(%q) = %q, want %q", in, got, want)
		}
	}
	// Nothing in the name: a hash of the path, different per path.
	a, b := homeServiceName("/srv/a/.kriya-host"), homeServiceName("/srv/b/.kriya-host")
	if !strings.HasPrefix(a, "kriya-host-") || a == "kriya-host-" || a == b || !serviceNameRe.MatchString(a) {
		t.Errorf("hashed names %q %q", a, b)
	}
}

// The names a folder other than ~/.kriya-host gets, without KRIYA_HOST_UNIT, on each OS.
func TestDerivedServiceNames(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("USERPROFILE", h)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(h, "xdg"))
	t.Setenv("KRIYA_HOST_UNIT", "")
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(h, ".kriya-host"))
	if n := serviceName(); n != "kriya-host" || plistLabel() != "ai.kriya.host" || taskName() != "KriyaHost" {
		t.Fatalf("the default folder, named: %s %s %s", n, plistLabel(), taskName())
	}
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(h, ".kriya-host-professional"))
	if n := serviceName(); n != "kriya-host-professional" {
		t.Fatalf("derived %q", n)
	}
	if unitName() != "kriya-host-professional.service" || unitPath() != filepath.Join(h, "xdg", "systemd", "user", "kriya-host-professional.service") {
		t.Fatalf("linux: %s %s", unitName(), unitPath())
	}
	if plistLabel() != "ai.kriya.kriya-host-professional" || plistPath() != filepath.Join(h, "Library", "LaunchAgents", "ai.kriya.kriya-host-professional.plist") {
		t.Fatalf("darwin: %s %s", plistLabel(), plistPath())
	}
	if taskName() != "kriya-host-professional" {
		t.Fatalf("windows: %s", taskName())
	}
	// Its service carries the name, so `kriya-host run` inside it agrees.
	for _, want := range []string{`Environment="KRIYA_HOST_UNIT=kriya-host-professional"`, `Environment="KRIYA_HOST_HOME=` + filepath.Join(h, ".kriya-host-professional") + `"`} {
		if u := systemdUnit("/x/kriya-host"); !strings.Contains(u, want) {
			t.Fatalf("unit lacks %s:\n%s", want, u)
		}
	}
	if p := launchdPlist("/x/kriya-host"); !strings.Contains(p, "<key>KRIYA_HOST_UNIT</key><string>kriya-host-professional</string>") {
		t.Fatalf("plist:\n%s", p)
	}
	if w := windowsTaskRun(`C:\kh\kriya-host.exe`); !strings.Contains(w, `--env "KRIYA_HOST_UNIT=kriya-host-professional"`) {
		t.Fatalf("task: %s", w)
	}
	// KRIYA_HOST_UNIT still wins (the multi-instance installs set it).
	t.Setenv("KRIYA_HOST_UNIT", "kriya-host-mine")
	if serviceName() != "kriya-host-mine" || taskName() != "kriya-host-mine" {
		t.Fatalf("explicit: %s", serviceName())
	}
}

// The owner of a service, read back from the files this program writes, on each OS.
func TestServiceOwnerParsers(t *testing.T) {
	for _, k := range serviceEnvKeys {
		t.Setenv(k, "")
	}
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("USERPROFILE", h)
	o := parseSystemdOwner(systemdUnit("/opt/kh/kriya-host"))
	if !o.Kriya || o.Home != "" || o.Exec != "/opt/kh/kriya-host" {
		t.Fatalf("default unit: %+v", o)
	}
	o = parsePlistOwner(launchdPlist("/opt/kh/kriya-host"))
	if !o.Kriya || o.Home != "" || o.Exec != "/opt/kh/kriya-host" {
		t.Fatalf("default plist: %+v", o)
	}
	dir := filepath.Join(h, "other home & co")
	t.Setenv("KRIYA_HOST_HOME", dir)
	o = parseSystemdOwner(systemdUnit("/opt/kh 2/kriya-host"))
	if !o.Kriya || o.Home != dir || o.Exec != "/opt/kh 2/kriya-host" {
		t.Fatalf("custom unit: %+v", o)
	}
	o = parsePlistOwner(launchdPlist("/opt/kh/kriya-host"))
	if !o.Kriya || o.Home != dir {
		t.Fatalf("custom plist: %+v", o)
	}
	// schtasks /Query /XML: the /TR command line split into Command and Arguments, XML-escaped.
	tr := windowsTaskRun(`C:\Users\u\.kriya-host-x\bin\kriya-host.exe`)
	cmd, args, _ := strings.Cut(tr, " ")
	x := "<Task><Actions Context=\"Author\"><Exec><Command>" + xmlEscape(cmd) + "</Command><Arguments>" + strings.ReplaceAll(xmlEscape(args), `"`, "&quot;") + "</Arguments></Exec></Actions></Task>"
	o = parseTaskOwner(x)
	if !o.Kriya || o.Home != dir || o.Exec != `C:\Users\u\.kriya-host-x\bin\kriya-host.exe` {
		t.Fatalf("task: %+v\n%s", o, x)
	}
	if o = parseTaskOwner("<Task><Exec><Command>C:\\x\\kriya-host.exe</Command><Arguments>run</Arguments></Exec></Task>"); !o.Kriya || o.Home != "" {
		t.Fatalf("default task: %+v", o)
	}
	if o = parseTaskOwner("<Task><Exec><Command>notepad.exe</Command></Exec></Task>"); o.Kriya {
		t.Fatalf("not ours: %+v", o)
	}
	if o = parseSystemdOwner("[Unit]\nDescription=Something else\n[Service]\nExecStart=/bin/true\n"); o.Kriya {
		t.Fatalf("not ours: %+v", o)
	}
}

// ---------------------------------------------------------------- the CLI, in a throwaway home

type khSandbox struct {
	t    *testing.T
	home string // HOME
	xdg  string // XDG_CONFIG_HOME
	log  string // what the fake systemctl was asked
}

func newKHSandbox(t *testing.T) *khSandbox {
	if runtime.GOOS != "linux" {
		t.Skip("the systemd user service: Linux")
	}
	w := t.TempDir()
	s := &khSandbox{t: t, home: filepath.Join(w, "home"), xdg: filepath.Join(w, "xdg"), log: filepath.Join(w, "systemctl.log")}
	// The fakes in ~/.local/bin too: kriya-host's setPath puts that first, before /usr/bin (whose real systemctl, with
	// no bus here, made installService start `<test binary> run` in the background: the fork storm of 9 Dec 2026).
	bin, local := filepath.Join(w, "bin"), filepath.Join(s.home, ".local", "bin")
	for _, d := range []string{s.home, s.xdg, bin, local} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	fake := "#!/bin/sh\necho \"$(basename \"$0\") $*\" >> '" + s.log + "'\n[ \"$(basename \"$0\")\" = loginctl ] && echo Linger=yes\nexit 0\n"
	for _, n := range []string{"systemctl", "loginctl"} {
		for _, d := range []string{bin, local} {
			if err := os.WriteFile(filepath.Join(d, n), []byte(fake), 0o755); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Setenv("PATH", bin) // run() hands the child processes this PATH: the fakes only
	// Not the Kriya Host this test runs under (a host worker has KRIYA_HOST_HOME): systemdUnit() here reads them.
	for _, k := range []string{"KRIYA_HOST_HOME", "KRIYA_HOST_UNIT"} {
		t.Setenv(k, "")
		_ = os.Unsetenv(k)
	}
	return s
}

func (s *khSandbox) unit(name string) string {
	return filepath.Join(s.xdg, "systemd", "user", name+".service")
}

func (s *khSandbox) read(p string) string {
	b, _ := os.ReadFile(p)
	return string(b)
}

func (s *khSandbox) calls() string { return s.read(s.log) }

func (s *khSandbox) resetCalls() { _ = os.Remove(s.log) }

// joined: a config.json in dir (as join leaves it).
func (s *khSandbox) joined(dir string) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		s.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"url":"http://k:8810","machine":"m","key":"kh_x","root":"`+filepath.Join(s.home, "kriya-jobs")+`"}`), 0o600); err != nil {
		s.t.Fatal(err)
	}
}

// kh: kriya-host ARGS with env (KEY=VALUE); its output and exit code.
func (s *khSandbox) kh(env []string, args ...string) (string, int) {
	self, _ := os.Executable()
	cmd := exec.Command(self, append([]string{"khmain"}, args...)...)
	cmd.Env = append([]string{"HOME=" + s.home, "XDG_CONFIG_HOME=" + s.xdg, "PATH=" + os.Getenv("PATH"), "USER=khtest", "KRIYA_HOST_PTY=jobd"}, env...)
	out, err := cmd.CombinedOutput()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		s.t.Fatal(err)
	}
	return string(out), code
}

// The sandbox's fakes are what kriya-host runs, never the machine's own systemctl: kriya-host puts the system folders
// on PATH before the given one (setPath), so on a machine with systemd the real systemctl answered (no bus there),
// installService fell back to starting `<test binary> run` detached, and that ran the whole suite again (9 Dec 2026).
func TestKHSandboxNeverReachesTheRealServiceManager(t *testing.T) {
	s := newKHSandbox(t)
	s.joined(filepath.Join(s.home, ".kriya-host"))
	out, code := s.kh(nil, "start")
	if code != 0 || strings.Contains(out, "in the background") || strings.Contains(out, "is not available") {
		t.Fatalf("start: %d\n%s", code, out)
	}
	if c := s.calls(); !strings.Contains(c, "systemctl --user daemon-reload") || !strings.Contains(c, "systemctl --user restart kriya-host.service") {
		t.Fatalf("the fake systemctl was not the one asked:\n%s", c)
	}
}

// stubJoin: a launchpad that answers /host/join; how many joins it saw.
func stubJoin(t *testing.T) (string, *int32) {
	var n int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/host/join" {
			w.WriteHeader(404)
			return
		}
		atomic.AddInt32(&n, 1)
		_ = json.NewEncoder(w).Encode(map[string]any{"key": "kh_stub", "machine": map[string]any{"id": "m2", "label": "M2"}})
	}))
	t.Cleanup(srv.Close)
	return srv.URL, &n
}

// The 1 Dec incident, replayed: the machine's own Kriya Host runs as kriya-host.service; a second kriya-host joins
// with only KRIYA_HOST_HOME set and starts its service. Before 0.4.8 that rewrote kriya-host.service (ExecStart:
// the other binary) and restarted it.
func TestJoinWithOwnHomeLeavesTheMainServiceAlone(t *testing.T) {
	s := newKHSandbox(t)
	s.joined(filepath.Join(s.home, ".kriya-host"))
	if out, code := s.kh(nil, "start"); code != 0 {
		t.Fatalf("the main install: %d\n%s", code, out)
	}
	main := s.read(s.unit("kriya-host"))
	if o := parseSystemdOwner(main); !o.Kriya || o.Home != "" {
		t.Fatalf("main unit:\n%s", main)
	}
	s.resetCalls()

	url, _ := stubJoin(t)
	other := filepath.Join(s.home, "kh2")
	out, code := s.kh([]string{"KRIYA_HOST_HOME=" + other}, "join", url, "ABCD-EFGH-JKLM", "--root", filepath.Join(s.home, "jobs2"))
	if code != 0 {
		t.Fatalf("join: %d\n%s", code, out)
	}
	if got := s.read(s.unit("kriya-host")); got != main {
		t.Fatalf("the main unit was rewritten:\n%s", got)
	}
	if c := s.calls(); strings.Contains(c, " kriya-host.service") || !strings.Contains(c, "restart kriya-host-kh2.service") {
		t.Fatalf("systemctl calls:\n%s", c)
	}
	if o := parseSystemdOwner(s.read(s.unit("kriya-host-kh2"))); !o.Kriya || o.Home != other {
		t.Fatalf("its own unit: %+v", o)
	}
	var cfg Config
	b, _ := os.ReadFile(filepath.Join(other, "config.json"))
	if json.Unmarshal(b, &cfg) != nil || cfg.Unit != "kriya-host-kh2" {
		t.Fatalf("join keeps the name: %s", b)
	}
	// Later commands with only KRIYA_HOST_HOME find the same service; status says whose it is.
	s.resetCalls()
	if out, code := s.kh([]string{"KRIYA_HOST_HOME=" + other}, "stop"); code != 0 || !strings.Contains(s.calls(), "stop kriya-host-kh2.service") {
		t.Fatalf("stop: %d %s\n%s", code, out, s.calls())
	}
	out, _ = s.kh([]string{"KRIYA_HOST_HOME=" + other}, "status")
	if !strings.Contains(out, `"name": "kriya-host-kh2.service"`) || !strings.Contains(out, `"ownerHome": "`+other+`"`) || !strings.Contains(out, "Service kriya-host-kh2.service, for the Kriya Host in "+other) {
		t.Fatalf("status:\n%s", out)
	}
}

// A service of that name that belongs to another folder: start, join, stop and uninstall leave it alone and say
// whose it is; start --replace takes it over.
func TestForeignServiceRefusedUnlessReplace(t *testing.T) {
	s := newKHSandbox(t)
	s.joined(filepath.Join(s.home, ".kriya-host"))
	if out, code := s.kh(nil, "start"); code != 0 {
		t.Fatalf("the main install: %d\n%s", code, out)
	}
	main := s.read(s.unit("kriya-host"))
	other := filepath.Join(s.home, "kh3")
	s.joined(other)
	env := []string{"KRIYA_HOST_HOME=" + other, "KRIYA_HOST_UNIT=kriya-host"} // names the main one's service
	s.resetCalls()
	for _, args := range [][]string{{"start"}, {"stop"}, {"uninstall", "--keep-config"}} {
		out, code := s.kh(env, args...)
		if args[0] != "uninstall" && code == 0 {
			t.Fatalf("%v: no refusal\n%s", args, out)
		}
		for _, want := range []string{"belongs to the Kriya Host in " + filepath.Join(s.home, ".kriya-host"), "KRIYA_HOST_UNIT=kriya-host-<name>", "left alone"} {
			if !strings.Contains(out, want) {
				t.Fatalf("%v: lacks %q:\n%s", args, want, out)
			}
		}
		if (args[0] == "start") != strings.Contains(out, "kriya-host start --replace") {
			t.Fatalf("%v: --replace hint:\n%s", args, out)
		}
	}
	if got := s.read(s.unit("kriya-host")); got != main || strings.TrimSpace(s.calls()) != "" {
		t.Fatalf("touched: calls %q\n%s", s.calls(), got)
	}
	// join refuses before the code is spent.
	url, joins := stubJoin(t)
	if out, code := s.kh(env, "join", url, "ABCD-EFGH-JKLM"); code == 0 || atomic.LoadInt32(joins) != 0 || !strings.Contains(out, "not joining") {
		t.Fatalf("join: %d joins %d\n%s", code, atomic.LoadInt32(joins), out)
	}
	// Not a Kriya Host unit at all.
	if err := os.WriteFile(s.unit("kriya-host-foo"), []byte("[Unit]\nDescription=foo\n[Service]\nExecStart=/bin/foo\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, code := s.kh([]string{"KRIYA_HOST_HOME=" + other, "KRIYA_HOST_UNIT=kriya-host-foo"}, "start"); code == 0 || !strings.Contains(out, "is not a Kriya Host service") {
		t.Fatalf("foreign unit: %d\n%s", code, out)
	}
	// --replace: taken over.
	if out, code := s.kh(env, "start", "--replace"); code != 0 {
		t.Fatalf("--replace: %d\n%s", code, out)
	}
	if o := parseSystemdOwner(s.read(s.unit("kriya-host"))); o.Home != other || !strings.Contains(s.calls(), "restart kriya-host.service") {
		t.Fatalf("after --replace: %+v\n%s", o, s.calls())
	}
}

// Upgrades: the default install (same folder → same unit, replaced in place even from another binary), the
// multi-instance installs that name their service, and a pre-0.4.8 folder whose service already is kriya-host.
func TestUpgradesReplaceInPlace(t *testing.T) {
	s := newKHSandbox(t)
	s.joined(filepath.Join(s.home, ".kriya-host"))
	_ = os.MkdirAll(filepath.Dir(s.unit("kriya-host")), 0o755)
	old := strings.Replace(systemdUnit("/old/place/kriya-host"), "RestartSec=5", "RestartSec=9", 1)
	if err := os.WriteFile(s.unit("kriya-host"), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, code := s.kh(nil, "start"); code != 0 {
		t.Fatalf("default upgrade: %d\n%s", code, out)
	}
	self, _ := os.Executable()
	if u := s.read(s.unit("kriya-host")); strings.Contains(u, "/old/place") || strings.Contains(u, "Environment=") || parseSystemdOwner(u).Exec != self {
		t.Fatalf("default upgrade unit:\n%s", u)
	}
	// Explicit name, as the join commands of a second Kriya One give it.
	pro := filepath.Join(s.home, ".kriya-host-professional")
	s.joined(pro)
	env := []string{"KRIYA_HOST_HOME=~/.kriya-host-professional", "KRIYA_HOST_UNIT=kriya-host-professional", "KRIYA_HOST_LAUNCHPAD_HEAL=off"}
	for i := 0; i < 2; i++ {
		if out, code := s.kh(env, "start"); code != 0 {
			t.Fatalf("professional, round %d: %d\n%s", i, code, out)
		}
	}
	if o := parseSystemdOwner(s.read(s.unit("kriya-host-professional"))); o.Home != pro {
		t.Fatalf("professional: %+v", o)
	}
	// Legacy: /srv-like folder that already runs as kriya-host (its unit names it), no default install here.
	s2 := newKHSandbox(t)
	legacy := filepath.Join(s2.home, "legacy-kh")
	s2.joined(legacy)
	t.Setenv("KRIYA_HOST_HOME", legacy)
	t.Setenv("HOME", s2.home)
	t.Setenv("XDG_CONFIG_HOME", s2.xdg)
	t.Setenv("KRIYA_HOST_UNIT", "")
	_ = os.MkdirAll(filepath.Dir(s2.unit("kriya-host")), 0o755)
	pre048 := "[Unit]\nDescription=Kriya Host (keeps this machine connected to Kriya)\n\n[Service]\nExecStart=\"/old/kriya-host\" run\nEnvironment=\"KRIYA_HOST_HOME=" + legacy + "\"\nRestart=on-failure\n"
	if err := os.WriteFile(s2.unit("kriya-host"), []byte(pre048), 0o644); err != nil {
		t.Fatal(err)
	}
	if serviceName() != "kriya-host" {
		t.Fatalf("legacy name: %s", serviceName())
	}
	if out, code := s2.kh([]string{"KRIYA_HOST_HOME=" + legacy}, "start"); code != 0 || !strings.Contains(s2.calls(), "restart kriya-host.service") {
		t.Fatalf("legacy upgrade: %d\n%s\n%s", code, out, s2.calls())
	}
	if _, err := os.Stat(s2.unit(homeServiceName(legacy))); err == nil {
		t.Fatal("legacy: a second unit")
	}
}
