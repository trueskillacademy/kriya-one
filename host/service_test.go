package main

import (
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestJoinPositional(t *testing.T) {
	for _, c := range []struct {
		pos               []string
		url, code, env    string
		wantURL, wantCode string
		wantErr           string
	}{
		{pos: []string{"http://10.0.0.5:8810", "ABCD-EFGH-JKLM"}, wantURL: "http://10.0.0.5:8810", wantCode: "ABCD-EFGH-JKLM"},
		{pos: []string{"abcd-efgh-jklm", "https://kriya.example/"}, wantURL: "https://kriya.example", wantCode: "ABCD-EFGH-JKLM"},
		{pos: []string{"kriya.example", "ABCD-EFGH"}, wantURL: "https://kriya.example", wantCode: "ABCD-EFGH"},
		{pos: []string{"ABCD-EFGH-JKLM"}, url: "https://k.example", wantURL: "https://k.example", wantCode: "ABCD-EFGH-JKLM"},
		{pos: []string{"ABCD-EFGH-JKLM"}, env: "http://env.example:8810", wantURL: "http://env.example:8810", wantCode: "ABCD-EFGH-JKLM"},
		{pos: []string{"ABCD-EFGH-JKLM"}, url: "https://flag.example", env: "http://env.example", wantURL: "https://flag.example", wantCode: "ABCD-EFGH-JKLM"},
		{url: "https://k.example", code: "ABCD-EFGH-JKLM", wantURL: "https://k.example", wantCode: "ABCD-EFGH-JKLM"}, // --url/--code still work
		{pos: []string{"ABCD-EFGH-JKLM"}, wantErr: "address"},
		{pos: []string{"https://k.example"}, wantErr: "join code"},
		{pos: []string{"https://k.example", "ABCD-EFGH-JKLM", "extra"}, wantErr: "unexpected argument"},
		{pos: []string{"ABCD-EFGH-JKLM"}, code: "WXYZ-WXYZ-WXYZ", url: "https://k.example", wantErr: "unexpected argument"},
		{pos: []string{"ftp://k.example", "ABCD-EFGH-JKLM"}, wantErr: "not an http"},
	} {
		u, code, err := joinTarget(c.pos, c.url, c.code, c.env)
		if c.wantErr != "" {
			if err == nil || !strings.Contains(err.Error(), c.wantErr) {
				t.Errorf("%v: want error %q, got %v (%q %q)", c.pos, c.wantErr, err, u, code)
			}
			continue
		}
		if err != nil || u != c.wantURL || code != c.wantCode {
			t.Errorf("%v %q %q: got %q %q %v, want %q %q", c.pos, c.url, c.code, u, code, err, c.wantURL, c.wantCode)
		}
	}
}

func TestParseInterspersed(t *testing.T) {
	fs := flag.NewFlagSet("join", flag.ContinueOnError)
	name := fs.String("name", "", "")
	noStart := fs.Bool("no-start", false, "")
	root := fs.String("root", "~/kriya-jobs", "")
	pos := parseInterspersed(fs, []string{"--root", "/tmp/r", "http://k:1", "--no-start", "ABCD-EFGH-JKLM", "--name", "desk"})
	if !reflect.DeepEqual(pos, []string{"http://k:1", "ABCD-EFGH-JKLM"}) || *name != "desk" || !*noStart || *root != "/tmp/r" {
		t.Fatalf("pos %v name %q noStart %v root %q", pos, *name, *noStart, *root)
	}
}

func TestHomeAndUnitOverrides(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", t.TempDir()) // never this machine's own ~/.kriya-host
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	t.Setenv("KRIYA_HOST_UNIT", "")
	t.Setenv("KRIYA_HOST_HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	if serviceName() != "kriya-host" || unitName() != "kriya-host.service" || plistLabel() != "ai.kriya.host" || taskName() != "KriyaHost" {
		t.Fatalf("defaults: %s %s %s %s", serviceName(), unitName(), plistLabel(), taskName())
	}
	if !strings.HasSuffix(unitPath(), filepath.Join(".config", "systemd", "user", "kriya-host.service")) {
		t.Fatalf("unitPath %q", unitPath())
	}
	if !strings.HasSuffix(baseDir(), string(filepath.Separator)+".kriya-host") {
		t.Fatalf("default baseDir %q", baseDir())
	}
	t.Setenv("KRIYA_HOST_HOME", dir)
	if baseDir() != dir || cfgPath() != filepath.Join(dir, "config.json") || stateRoot() != filepath.Join(dir, "jobs") {
		t.Fatalf("baseDir %q cfg %q", baseDir(), cfgPath())
	}
	// Another folder, not joined, no KRIYA_HOST_UNIT: a name of its own, never the machine's kriya-host (0.4.8).
	own := homeServiceName(dir)
	if serviceName() != own || own == "kriya-host" || unitName() != own+".service" || plistLabel() != "ai.kriya."+own || taskName() != own {
		t.Fatalf("own folder: %s %s %s %s", serviceName(), unitName(), plistLabel(), taskName())
	}
	t.Setenv("KRIYA_HOST_UNIT", "kriya-host-test1.service")
	if serviceName() != "kriya-host-test1" || unitName() != "kriya-host-test1.service" || plistLabel() != "ai.kriya.kriya-host-test1" || taskName() != "kriya-host-test1" {
		t.Fatalf("env: %s %s %s %s", serviceName(), unitName(), plistLabel(), taskName())
	}
	if !strings.HasSuffix(plistPath(), "ai.kriya.kriya-host-test1.plist") {
		t.Fatalf("plistPath %q", plistPath())
	}
	t.Setenv("KRIYA_HOST_UNIT", "../evil")
	if serviceName() != own {
		t.Fatalf("a bad name must not be used: %q", serviceName())
	}
	// The name saved at join is used later without the env.
	t.Setenv("KRIYA_HOST_UNIT", "")
	if err := saveConfig(&Config{URL: "http://k", Machine: "m", Key: "kh_x", Root: dir, Unit: "kriya-host-saved"}); err != nil {
		t.Fatal(err)
	}
	if serviceName() != "kriya-host-saved" {
		t.Fatalf("from config: %q", serviceName())
	}
	t.Setenv("KRIYA_HOST_UNIT", "kriya-host-env")
	if serviceName() != "kriya-host-env" {
		t.Fatalf("env wins: %q", serviceName())
	}
}

func TestServiceFiles(t *testing.T) {
	for _, k := range serviceEnvKeys {
		t.Setenv(k, "")
	}
	t.Setenv("HOME", t.TempDir()) // never this machine's own ~/.kriya-host
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	t.Setenv("KRIYA_HOST_HOME", "")
	os.Unsetenv("KRIYA_HOST_HOME")
	// The default install's unit is what it always was (no Environment lines).
	want := `[Unit]
Description=Kriya Host (keeps this machine connected to Kriya)
After=network-online.target
Wants=network-online.target

[Service]
ExecStart="/opt/kh/kriya-host" run
Restart=on-failure
RestartSec=5
# Jobs run in their own tmux server: stopping or upgrading the service leaves them running.
KillMode=process

[Install]
WantedBy=default.target
`
	if got := systemdUnit("/opt/kh/kriya-host"); got != want {
		t.Fatalf("default unit:\n%s", got)
	}
	if got := windowsTaskRun(`C:\kh\kriya-host.exe`); got != `"C:\kh\kriya-host.exe" run` {
		t.Fatalf("default task: %s", got)
	}
	if strings.Contains(launchdPlist("/opt/kh/kriya-host"), "EnvironmentVariables") {
		t.Fatal("default plist has env")
	}

	dir := t.TempDir()
	t.Setenv("KRIYA_HOST_HOME", dir)
	t.Setenv("KRIYA_HOST_UNIT", "kriya-host-npxtest-1")
	t.Setenv("KRIYA_HOST_LAUNCHPAD_HEAL", "off")
	u := systemdUnit("/opt/kh/kriya-host")
	for _, s := range []string{`ExecStart="/opt/kh/kriya-host" run` + "\n", `Environment="KRIYA_HOST_HOME=` + dir + `"`, `Environment="KRIYA_HOST_UNIT=kriya-host-npxtest-1"`, `Environment="KRIYA_HOST_LAUNCHPAD_HEAL=off"` + "\nRestart=on-failure"} {
		if !strings.Contains(u, s) {
			t.Fatalf("custom unit lacks %q:\n%s", s, u)
		}
	}
	p := launchdPlist("/opt/kh/kriya-host")
	for _, s := range []string{"<string>ai.kriya.kriya-host-npxtest-1</string>", "<key>KRIYA_HOST_HOME</key><string>" + dir + "</string>", filepath.Join(dir, "kriya-host.log")} {
		if !strings.Contains(p, s) {
			t.Fatalf("custom plist lacks %q:\n%s", s, p)
		}
	}
	w := windowsTaskRun(`C:\kh\kriya-host.exe`)
	if !strings.Contains(w, `run --env "KRIYA_HOST_HOME=`+dir+`" --env "KRIYA_HOST_UNIT=kriya-host-npxtest-1"`) {
		t.Fatalf("custom task: %s", w)
	}
}

func TestApplyRunEnv(t *testing.T) {
	t.Setenv("KRIYA_HOST_HOME", "")
	t.Setenv("PATH_TEST_X", "")
	applyRunEnv([]string{"--env", "KRIYA_HOST_HOME=/x/y", "--env", "PATH_TEST_X=no", "--env"})
	if os.Getenv("KRIYA_HOST_HOME") != "/x/y" || os.Getenv("PATH_TEST_X") != "" {
		t.Fatalf("got %q %q", os.Getenv("KRIYA_HOST_HOME"), os.Getenv("PATH_TEST_X"))
	}
}

func TestServiceExeCopiedFromTheLauncherCache(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("KRIYA_HOST_HOME", dir)
	t.Setenv("KRIYA_HOST_LAUNCHER", "")
	self := exePath()
	if got, err := serviceExe(); err != nil || got != self {
		t.Fatalf("not from the launcher: %q %v, want itself %q", got, err, self)
	}
	t.Setenv("KRIYA_HOST_LAUNCHER", "1")
	got, err := serviceExe()
	name := "kriya-host"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if err != nil || got != filepath.Join(dir, "bin", name) {
		t.Fatalf("from the launcher: %q %v", got, err)
	}
	if same, _ := sameFile(self, got); !same {
		t.Fatal("the copy differs")
	}
	if st, _ := os.Stat(got); runtime.GOOS != "windows" && st.Mode().Perm()&0o100 == 0 {
		t.Fatalf("not executable: %v", st.Mode())
	}
	if again, err := serviceExe(); err != nil || again != got { // the same binary again: kept
		t.Fatalf("again: %q %v", again, err)
	}
}
