package main

// The user service that keeps `kriya-host run` going: systemd --user on Linux (KillMode=process, so jobs in tmux
// survive a restart of the service), a LaunchAgent on macOS, a logon task on Windows. No root anywhere.
//
// Its name is kriya-host (kriya-host.service, ai.kriya.host, the task KriyaHost) unless $KRIYA_HOST_UNIT names another
// one (kriya-host-test.service, ai.kriya.kriya-host-test, the task kriya-host-test): join keeps that name in
// config.json, so start/stop/status/uninstall later act on the same service. With $KRIYA_HOST_HOME (another config
// folder than ~/.kriya-host) the service gets that folder too, so a second, isolated kriya-host can run beside the
// machine's own (tests; see docs/KRIYA-HOST-NPX.md).

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const defaultService = "kriya-host"

var serviceNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// serviceName: $KRIYA_HOST_UNIT, else the name join saved in config.json, else kriya-host for the machine's own
// config folder (~/.kriya-host), else a name of the folder's own (homeServiceName: ~/.kriya-host-test →
// kriya-host-test). Only ~/.kriya-host gets kriya-host: a kriya-host with another $KRIYA_HOST_HOME and no
// $KRIYA_HOST_UNIT once rewrote and restarted the machine's own service (0.4.7). One exception keeps installs from
// before 0.4.8 working: a folder whose service already is kriya-host (its unit names that folder) keeps that name.
func serviceName() string {
	n := strings.TrimSuffix(os.Getenv("KRIYA_HOST_UNIT"), ".service")
	if n == "" {
		if c, err := loadConfig(); err == nil {
			n = c.Unit
		}
	}
	if n != "" && serviceNameRe.MatchString(n) {
		return n
	}
	if isDefaultHome() || ownsDefaultService() {
		return defaultService
	}
	return homeServiceName(baseDir())
}

// defaultHome: the machine's own Kriya Host folder.
func defaultHome() string { return filepath.Join(home(), ".kriya-host") }

func isDefaultHome() bool { return sameDir(baseDir(), defaultHome()) }

func sameDir(a, b string) bool {
	a, b = filepath.Clean(a), filepath.Clean(b)
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

var nameJunk = regexp.MustCompile(`[^a-z0-9._-]+`)

// homeServiceName: the service name of a config folder other than ~/.kriya-host: kriya-host-<its name without a
// leading ".kriya-host-">, so ~/.kriya-host-professional → kriya-host-professional, /tmp/t/khome → kriya-host-khome.
// A folder whose name gives nothing (/srv/x/.kriya-host) gets a short hash of its path.
func homeServiceName(dir string) string {
	s := strings.ToLower(filepath.Base(filepath.Clean(dir)))
	s = strings.TrimPrefix(strings.TrimLeft(s, "."), defaultService)
	s = strings.Trim(nameJunk.ReplaceAllString(s, "-"), "-._")
	if s == "" {
		sum := sha256.Sum256([]byte(filepath.Clean(dir)))
		s = hex.EncodeToString(sum[:4])
	}
	n := defaultService + "-" + s
	if len(n) > 64 {
		n = strings.TrimRight(n[:64], "-._")
	}
	return n
}

// ownsDefaultService: this config folder is not ~/.kriya-host but the installed kriya-host service is its own (an
// install from before 0.4.8, or one moved there with --replace): it keeps that service.
func ownsDefaultService() bool {
	if runtime.GOOS == "windows" { // schtasks is slow: once per folder
		ownsMu.Lock()
		defer ownsMu.Unlock()
		if v, ok := ownsMemo[baseDir()]; ok {
			return v
		}
	}
	o := ownerOf(defaultService)
	v := o.Exists && o.Kriya && sameDir(o.Home, baseDir())
	if runtime.GOOS == "windows" {
		ownsMemo[baseDir()] = v
	}
	return v
}

var (
	ownsMu   sync.Mutex
	ownsMemo = map[string]bool{}
)

func unitName() string { return serviceName() + ".service" }

func labelFor(n string) string {
	if n != defaultService {
		return "ai.kriya." + n
	}
	return "ai.kriya.host"
}

func taskFor(n string) string {
	if n != defaultService {
		return n
	}
	return "KriyaHost"
}

func plistLabel() string { return labelFor(serviceName()) }

func taskName() string { return taskFor(serviceName()) }

// serviceEnv: the KRIYA_HOST_* settings the service must run with too (only those set now, and the service's name
// when it is not kriya-host; none for the default install, whose service files stay as they were).
var serviceEnvKeys = []string{"KRIYA_HOST_HOME", "KRIYA_HOST_UNIT", "KRIYA_HOST_LAUNCHPAD_HEAL", "KRIYA_HOST_TMUX_SOCKET", "KRIYA_HOST_CLAUDE_TOKEN_FILE"}

func serviceEnv() [][2]string {
	var out [][2]string
	for _, k := range serviceEnvKeys {
		v := os.Getenv(k)
		if k == "KRIYA_HOST_HOME" && v != "" {
			v = baseDir() // absolute
		}
		if k == "KRIYA_HOST_UNIT" {
			if v = serviceName(); v == defaultService && os.Getenv(k) == "" {
				v = ""
			}
		}
		if v != "" {
			out = append(out, [2]string{k, v})
		}
	}
	return out
}

// applyRunEnv: `kriya-host run --env KEY=VALUE …` (the Windows logon task can't carry environment variables).
func applyRunEnv(args []string) {
	for i := 0; i+1 < len(args); i++ {
		if args[i] != "--env" {
			continue
		}
		k, v, ok := strings.Cut(args[i+1], "=")
		if ok && strings.HasPrefix(k, "KRIYA_HOST_") {
			os.Setenv(k, v)
		}
		i++
	}
}

func exePath() string {
	exe, err := os.Executable()
	if err != nil {
		fail("can't find myself: %v", err)
	}
	if r, err := filepath.EvalSymlinks(exe); err == nil {
		exe = r
	}
	return exe
}

// serviceExe: the program the service runs. One started by the npx launcher (kriya-host.tgz from the Kriya portal:
// it runs the binary from its download cache, ~/.kriya/host/<version>/, and says so with KRIYA_HOST_LAUNCHER=1) or
// from a node_modules or npx cache folder (which npm may clean or replace) is copied to <config folder>/bin first,
// where install.sh puts it too, so the service doesn't depend on those caches.
func serviceExe() (string, error) {
	exe := exePath()
	slash := filepath.ToSlash(exe)
	if os.Getenv("KRIYA_HOST_LAUNCHER") != "1" && !strings.Contains(slash, "/node_modules/") && !strings.Contains(slash, "/_npx/") {
		return exe, nil
	}
	name := "kriya-host"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	dst := filepath.Join(baseDir(), "bin", name)
	if same, _ := sameFile(exe, dst); same {
		return dst, nil
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return "", err
	}
	src, err := os.Open(exe)
	if err != nil {
		return "", err
	}
	defer src.Close()
	tmp := dst + ".new"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(f, src); err != nil {
		f.Close()
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, dst); err != nil {
		return "", fmt.Errorf("can't install %s: %v", dst, err)
	}
	fmt.Println("Installed " + dst)
	return dst, nil
}

func sameFile(a, b string) (bool, error) {
	x, err := os.ReadFile(a)
	if err != nil {
		return false, err
	}
	y, err := os.ReadFile(b)
	if err != nil {
		return false, err
	}
	return bytes.Equal(x, y), nil
}

func unitPath() string { return unitPathFor(serviceName()) }

// unitPathFor: where systemd --user reads the unit: $XDG_CONFIG_HOME/systemd/user, else ~/.config/systemd/user.
func unitPathFor(n string) string {
	cfg := os.Getenv("XDG_CONFIG_HOME")
	if cfg == "" || !filepath.IsAbs(cfg) {
		cfg = filepath.Join(home(), ".config")
	}
	return filepath.Join(cfg, "systemd", "user", n+".service")
}

func plistPath() string { return plistPathFor(serviceName()) }

func plistPathFor(n string) string {
	return filepath.Join(home(), "Library", "LaunchAgents", labelFor(n)+".plist")
}

// svcOwner: an installed service and the Kriya Host it belongs to.
type svcOwner struct {
	Exists bool   // a service by that name is installed
	Kriya  bool   // it is a Kriya Host service
	Home   string // the config folder it runs with (~/.kriya-host when it names none)
	Exec   string // the program it runs
	Where  string // its unit file, plist or task name
}

// ownerOf: the installed service named n (kriya-host, kriya-host-test, …) on this OS, if any.
func ownerOf(n string) svcOwner {
	var o svcOwner
	switch runtime.GOOS {
	case "linux":
		p := unitPathFor(n)
		b, err := os.ReadFile(p)
		if err != nil {
			return svcOwner{}
		}
		o = parseSystemdOwner(string(b))
		o.Where = p
	case "darwin":
		p := plistPathFor(n)
		b, err := os.ReadFile(p)
		if err != nil {
			return svcOwner{}
		}
		o = parsePlistOwner(string(b))
		o.Where = p
	case "windows":
		return ownerOfWindows(n)
	default:
		return svcOwner{}
	}
	o.Exists = true
	if o.Kriya && o.Home == "" {
		o.Home = defaultHome()
	}
	return o
}

// ownerOfWindows: checks the scheduled logon task first, then the per-user Startup-folder launcher (.vbs).
func ownerOfWindows(n string) svcOwner {
	var o svcOwner
	if r := run(15*time.Second, "", "schtasks", "/Query", "/TN", taskFor(n), "/XML"); r.Code == 0 {
		o = parseTaskOwner(r.Stdout)
		o.Where = "the logon task " + taskFor(n)
		o.Exists = true
	} else if p := windowsStartupPathFor(n); p != "" {
		if b, err := os.ReadFile(p); err == nil {
			o = parseStartupOwner(string(b))
			o.Where = p
			o.Exists = true
		}
	}
	if o.Exists && o.Kriya && o.Home == "" {
		o.Home = defaultHome()
	}
	return o
}

// parseSystemdOwner: a unit written by systemdUnit (Description=Kriya Host, ExecStart="exe" run, the folder in
// Environment="KRIYA_HOST_HOME=…").
func parseSystemdOwner(s string) svcOwner {
	o := svcOwner{Kriya: strings.Contains(s, "\nDescription=Kriya Host") || strings.HasPrefix(s, "Description=Kriya Host")}
	for _, l := range strings.Split(s, "\n") {
		l = strings.TrimSpace(l)
		if v, ok := strings.CutPrefix(l, "ExecStart="); ok {
			if strings.HasPrefix(v, `"`) {
				if q, err := strconv.QuotedPrefix(v); err == nil {
					o.Exec, _ = strconv.Unquote(q)
				}
			} else if f := strings.Fields(v); len(f) > 0 {
				o.Exec = f[0]
			}
		}
		if v, ok := strings.CutPrefix(l, "Environment="); ok {
			if strings.HasPrefix(v, `"`) {
				if u, err := strconv.Unquote(v); err == nil {
					v = u
				}
			}
			if h, ok := strings.CutPrefix(v, "KRIYA_HOST_HOME="); ok {
				o.Home = h
			}
		}
	}
	return o
}

func xmlUnescape(s string) string {
	return strings.NewReplacer("&lt;", "<", "&gt;", ">", "&quot;", `"`, "&apos;", "'", "&#34;", `"`, "&#39;", "'", "&amp;", "&").Replace(s)
}

// between: the text after a and up to b in s.
func between(s, a, b string) (string, bool) {
	i := strings.Index(s, a)
	if i < 0 {
		return "", false
	}
	s = s[i+len(a):]
	j := strings.Index(s, b)
	if j < 0 {
		return "", false
	}
	return s[:j], true
}

// parsePlistOwner: a LaunchAgent written by launchdPlist.
func parsePlistOwner(s string) svcOwner {
	o := svcOwner{}
	if l, ok := between(s, "<key>Label</key><string>", "</string>"); ok {
		o.Kriya = strings.HasPrefix(l, "ai.kriya.")
	}
	if a, ok := between(s, "<key>ProgramArguments</key><array><string>", "</string>"); ok {
		o.Exec = xmlUnescape(a)
	}
	if h, ok := between(s, "<key>KRIYA_HOST_HOME</key><string>", "</string>"); ok {
		o.Home = xmlUnescape(h)
	}
	return o
}

// parseTaskOwner: `schtasks /Query /XML` of a logon task made by installService ("exe" run --env "KRIYA_HOST_HOME=…").
func parseTaskOwner(s string) svcOwner {
	s = strings.ReplaceAll(s, "\x00", "") // UTF-16 read as bytes
	o := svcOwner{}
	cmd, _ := between(s, "<Command>", "</Command>")
	args, _ := between(s, "<Arguments>", "</Arguments>")
	cmd, args = strings.Trim(xmlUnescape(cmd), `"`), xmlUnescape(args)
	o.Exec = cmd
	base := strings.ToLower(cmd[strings.LastIndexAny(cmd, `\/`)+1:])
	o.Kriya = strings.HasPrefix(base, "kriya-host") && (args == "run" || strings.HasPrefix(args, "run "))
	if h, ok := between(args, `--env "KRIYA_HOST_HOME=`, `"`); ok {
		o.Home = h
	}
	return o
}

// windowsStartupPathFor: the per-user Startup-folder VBScript for service n (no admin required).
func windowsStartupPathFor(n string) string {
	appData := os.Getenv("APPDATA")
	if appData == "" {
		appData = filepath.Join(home(), "AppData", "Roaming")
	}
	return filepath.Join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", taskFor(n)+".vbs")
}

// sanitizeWinCmdArg strips control characters and double quotes that could break out of a Windows command-line
// quoted argument or a VBScript string literal, and trims trailing backslashes (except drive roots like C:\)
// so a closing quote is never escaped by a trailing backslash.
func sanitizeWinCmdArg(s string) string {
	s = strings.NewReplacer("\r", "", "\n", "", "\x00", "", `"`, "").Replace(s)
	if len(s) > 3 || (len(s) > 0 && (len(s) < 2 || s[1] != ':')) {
		s = strings.TrimRight(s, `\`)
	}
	return s
}

// windowsStartupVBS: a Startup-folder VBScript that starts `kriya-host.exe run` hidden (window style 0, no wait).
func windowsStartupVBS(exe string) string {
	cmd := strings.NewReplacer("\r", "", "\n", "", "\x00", "").Replace(windowsTaskRun(exe))
	cmd = strings.ReplaceAll(cmd, `"`, `""`)
	return "' Kriya Host logon launcher (no admin required)\r\n" +
		`CreateObject("WScript.Shell").Run "` + cmd + `", 0, False` + "\r\n"
}

func parseWindowsCmdLine(s string) (cmd, args string) {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, `"`) {
		if i := strings.Index(s[1:], `"`); i >= 0 {
			return s[1 : 1+i], strings.TrimSpace(s[2+i:])
		}
	}
	cmd, args, _ = strings.Cut(s, " ")
	return cmd, strings.TrimSpace(args)
}

// parseStartupOwner: a Startup-folder VBScript written by windowsStartupVBS.
func parseStartupOwner(s string) svcOwner {
	raw, ok := between(s, `CreateObject("WScript.Shell").Run "`, `", 0, False`)
	if !ok {
		return svcOwner{}
	}
	cmdLine := strings.ReplaceAll(raw, `""`, `"`)
	cmd, args := parseWindowsCmdLine(cmdLine)
	o := svcOwner{Exec: cmd}
	base := strings.ToLower(cmd[strings.LastIndexAny(cmd, `\/`)+1:])
	o.Kriya = strings.HasPrefix(base, "kriya-host") && (args == "run" || strings.HasPrefix(args, "run "))
	if h, ok := between(args, `--env "KRIYA_HOST_HOME=`, `"`); ok {
		o.Home = h
	}
	return o
}

// foreignService: nil when the service this install would use is not installed or is its own (same config folder:
// an upgrade replaces it in place); else why it is left alone and how to go on. verb: start, stop or uninstall.
func foreignService(verb string) error {
	n := serviceName()
	o := ownerOf(n)
	if !o.Exists || (o.Kriya && sameDir(o.Home, baseDir())) {
		return nil
	}
	whose := "is not a Kriya Host service"
	if o.Kriya {
		whose = "belongs to the Kriya Host in " + o.Home
		if o.Exec != "" {
			whose += " (it runs " + o.Exec + ")"
		}
	}
	msg := fmt.Sprintf("the service %s (%s) %s, not to this one in %s: left alone.\n"+
		"  To give this Kriya Host a service of its own, name one: KRIYA_HOST_HOME=%s KRIYA_HOST_UNIT=kriya-host-<name> kriya-host %s",
		n, o.Where, whose, baseDir(), baseDir(), verb)
	if verb == "start" {
		msg += "\n  To replace that service with this one (the other Kriya Host stops): kriya-host start --replace"
	}
	return errors.New(msg)
}

func systemdUnit(exe string) string {
	env := ""
	for _, kv := range serviceEnv() {
		env += "Environment=" + strconv.Quote(kv[0]+"="+kv[1]) + "\n"
	}
	return fmt.Sprintf(`[Unit]
Description=Kriya Host (keeps this machine connected to Kriya)
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=%s run
%sRestart=on-failure
RestartSec=5
# Jobs run in their own tmux server: stopping or upgrading the service leaves them running.
KillMode=process

[Install]
WantedBy=default.target
`, strconv.Quote(exe), env)
}

func launchdPlist(exe string) string {
	env := ""
	if kvs := serviceEnv(); len(kvs) > 0 {
		env = "  <key>EnvironmentVariables</key><dict>"
		for _, kv := range kvs {
			env += "<key>" + xmlEscape(kv[0]) + "</key><string>" + xmlEscape(kv[1]) + "</string>"
		}
		env += "</dict>\n"
	}
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>%s</string>
  <key>ProgramArguments</key><array><string>%s</string><string>run</string></array>
%s  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardErrorPath</key><string>%s</string>
  <key>AbandonProcessGroup</key><true/>
</dict></plist>
`, plistLabel(), xmlEscape(exe), env, xmlEscape(filepath.Join(baseDir(), "kriya-host.log")))
}

// windowsTaskRun: the logon task's command line.
func windowsTaskRun(exe string) string {
	s := `"` + sanitizeWinCmdArg(exe) + `" run`
	for _, kv := range serviceEnv() {
		s += ` --env "` + sanitizeWinCmdArg(kv[0]) + "=" + sanitizeWinCmdArg(kv[1]) + `"`
	}
	return s
}

func windowsRunArgs() []string {
	args := []string{"run"}
	for _, kv := range serviceEnv() {
		args = append(args, "--env", kv[0]+"="+kv[1])
	}
	return args
}

func servicePidPath() string { return filepath.Join(baseDir(), "kriya-host.pid") }

func writeServicePid(pid int) {
	if pid <= 0 {
		return
	}
	_ = os.MkdirAll(baseDir(), 0o700)
	_ = os.WriteFile(servicePidPath(), []byte(strconv.Itoa(pid)), 0o600)
}

func stopWindowsPid() {
	b, err := os.ReadFile(servicePidPath())
	if err != nil {
		return
	}
	if pid, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil && pid > 0 && pid != os.Getpid() {
		if p, err := os.FindProcess(pid); err == nil {
			_ = p.Kill()
		}
	}
	_ = os.Remove(servicePidPath())
}

// startWindowsBg starts `kriya-host.exe run` detached and hidden in the background. Overridable in tests.
var startWindowsBg = startWindowsBackground

func startWindowsBackground(exe string) (int, error) {
	logf, err := os.OpenFile(filepath.Join(baseDir(), "kriya-host.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return 0, err
	}
	cmd, err := startDetached(func() *exec.Cmd {
		c := exec.Command(exe, windowsRunArgs()...)
		c.Stdout, c.Stderr = logf, logf
		return c
	})
	_ = logf.Close()
	if err != nil {
		return 0, err
	}
	writeServicePid(cmd.Process.Pid)
	return cmd.Process.Pid, nil
}

// installWindowsService tries schtasks first; when schtasks fails (e.g. ERROR: Access is denied in a non-elevated
// shell), it falls back to a per-user Startup-folder VBScript (no admin required) and starts kriya-host immediately.
func installWindowsService(exe string) error {
	r := run(20*time.Second, "", "schtasks", "/Create", "/TN", taskName(), "/TR", windowsTaskRun(exe), "/SC", "ONLOGON", "/RL", "LIMITED", "/F")
	if r.Code == 0 {
		_ = os.Remove(windowsStartupPathFor(serviceName()))
		run(20*time.Second, "", "schtasks", "/Run", "/TN", taskName())
		fmt.Println("Installed and started the logon task " + taskName() + " for " + baseDir() + "; it starts again at logon.")
		return nil
	}
	why := strings.TrimSpace(r.Stdout + r.Stderr)
	vbs := windowsStartupPathFor(serviceName())
	if err := os.MkdirAll(filepath.Dir(vbs), 0o755); err != nil {
		return fmt.Errorf("schtasks /Create failed (%s) and Startup folder fallback failed: %v", why, err)
	}
	if err := os.WriteFile(vbs, []byte(windowsStartupVBS(exe)), 0o644); err != nil {
		return fmt.Errorf("schtasks /Create failed (%s) and Startup script write failed: %v", why, err)
	}
	pid, err := startWindowsBg(exe)
	if err != nil {
		return fmt.Errorf("installed Startup script %s (after schtasks /Create failed: %s), but failed to start kriya-host: %v", vbs, why, err)
	}
	fmt.Printf("Note: schtasks /Create failed (%s); installed Startup folder launcher %s for %s and started kriya-host in the background (pid %d); it starts again at logon (no admin required).\n", why, vbs, baseDir(), pid)
	return nil
}

func stopWindowsService() {
	run(20*time.Second, "", "schtasks", "/End", "/TN", taskName())
	stopWindowsPid()
}

func uninstallWindowsService() {
	run(20*time.Second, "", "schtasks", "/End", "/TN", taskName())
	run(20*time.Second, "", "schtasks", "/Delete", "/TN", taskName(), "/F")
	stopWindowsPid()
	_ = os.Remove(windowsStartupPathFor(serviceName()))
}

func serviceStatusWindows() string {
	if run(5*time.Second, "", "schtasks", "/Query", "/TN", taskName()).Code == 0 {
		return "installed"
	}
	if _, err := os.Stat(windowsStartupPathFor(serviceName())); err == nil {
		return "installed"
	}
	return "not installed"
}

// installService (kriya-host start, install-service): install or update the login service and (re)start it. Safe
// to run again. A service by that name that belongs to another config folder (another Kriya Host) is left alone
// unless replace (--replace).
func installService(replace bool) error {
	if _, err := loadConfig(); err != nil {
		return err
	}
	if !replace {
		if err := foreignService("start"); err != nil {
			return err
		}
	}
	if runtime.GOOS == "windows" {
		stopWindowsService() // its program can't be replaced while it runs
	}
	exe, err := serviceExe()
	if err != nil {
		return err
	}
	switch runtime.GOOS {
	case "linux":
		if err := os.MkdirAll(filepath.Dir(unitPath()), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(unitPath(), []byte(systemdUnit(exe)), 0o644); err != nil {
			return err
		}
		if r := run(20*time.Second, "", "systemctl", "--user", "daemon-reload"); r.Code != 0 {
			return fallbackStart(exe, "systemctl --user is not available ("+strings.TrimSpace(r.Stderr)+")")
		}
		if r := run(20*time.Second, "", "systemctl", "--user", "enable", unitName()); r.Code != 0 {
			return fmt.Errorf("systemctl --user enable: %s", strings.TrimSpace(r.Stderr))
		}
		if r := run(20*time.Second, "", "systemctl", "--user", "restart", unitName()); r.Code != 0 {
			return fmt.Errorf("systemctl --user restart: %s", strings.TrimSpace(r.Stderr))
		}
		if !strings.Contains(run(5*time.Second, "", "loginctl", "show-user", os.Getenv("USER"), "-p", "Linger").Stdout, "Linger=yes") {
			if run(10*time.Second, "", "loginctl", "enable-linger").Code != 0 {
				fmt.Println("Note: the service runs while you are logged in. To keep it running after logout, run once: sudo loginctl enable-linger " + os.Getenv("USER"))
			}
		}
		fmt.Println("Installed and started the user service " + unitName() + " for " + baseDir() + " (systemctl --user status " + serviceName() + "); it starts again at login.")
	case "darwin":
		if err := os.MkdirAll(filepath.Dir(plistPath()), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(plistPath(), []byte(launchdPlist(exe)), 0o644); err != nil {
			return err
		}
		if err := launchdRestart("gui/"+strconv.Itoa(os.Getuid()), plistLabel(), plistPath(), func(a ...string) res { return run(20*time.Second, "", "launchctl", a...) }, time.Sleep); err != nil {
			return err
		}
		fmt.Println("Installed and started the LaunchAgent " + plistLabel() + " for " + baseDir() + "; it starts again at login.")
	case "windows":
		return installWindowsService(exe)
	default:
		return fallbackStart(exe, runtime.GOOS+" has no service support here")
	}
	return nil
}

// launchdRestart (HOST-UPD1): the LaunchAgent stopped, then loaded from its plist. launchctl bootout answers before
// the old process is gone, and a bootstrap meanwhile fails ("5: Input/output error", "37: Operation already in
// progress"): the agent was then unloaded and nothing started it again until the next login. So: wait until it is
// gone, then try the bootstrap again a few times; one that is loaded after all is started.
func launchdRestart(dom, label, plist string, launchctl func(...string) res, sleep func(time.Duration)) error {
	target := dom + "/" + label
	loaded := func() bool { return launchctl("print", target).Code == 0 }
	if loaded() {
		launchctl("bootout", target)
		for i := 0; i < 30 && loaded(); i++ {
			sleep(500 * time.Millisecond)
		}
	}
	why := ""
	for i := 0; i < 6; i++ {
		if i > 0 {
			sleep(time.Duration(i) * time.Second)
		}
		r := launchctl("bootstrap", dom, plist)
		if r.Code == 0 {
			return nil
		}
		why = strings.TrimSpace(r.Stderr)
		if loaded() {
			if r := launchctl("kickstart", "-k", target); r.Code == 0 {
				return nil
			}
		}
	}
	return fmt.Errorf("launchctl bootstrap: %s", why)
}

// stopService (kriya-host stop): stop it now; it stays installed (it starts again at the next login, or with start).
func stopService() error {
	if err := foreignService("stop"); err != nil {
		return err
	}
	switch runtime.GOOS {
	case "linux":
		r := run(20*time.Second, "", "systemctl", "--user", "stop", unitName())
		// NAT-LNX3 F4: a host that start ran in the background (no systemd --user: a container, WSL, a minimal
		// server) has only its pid file; stop ends that one too.
		if pid := stopBackgroundHost(); pid > 0 {
			fmt.Printf("Stopped the kriya-host that ran in the background (pid %d; started without systemd).\n", pid)
			if r.Code != 0 {
				return nil
			}
		} else if r.Code != 0 {
			return fmt.Errorf("systemctl --user stop: %s", strings.TrimSpace(r.Stderr))
		}
	case "darwin":
		run(10*time.Second, "", "launchctl", "bootout", "gui/"+strconv.Itoa(os.Getuid())+"/"+plistLabel())
		if pid := stopBackgroundHost(); pid > 0 {
			fmt.Printf("Stopped the kriya-host that ran in the background (pid %d).\n", pid)
		}
	case "windows":
		stopWindowsService()
	default:
		return fmt.Errorf("%s has no service support here", runtime.GOOS)
	}
	fmt.Println("Stopped " + serviceName() + " (still installed: kriya-host start runs it again).")
	return nil
}

// fallbackStart: no service manager: run in the background now (it won't come back after a reboot).
func fallbackStart(exe, why string) error {
	logf, err := os.OpenFile(filepath.Join(baseDir(), "kriya-host.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, "run")
	cmd.Stdout, cmd.Stderr = logf, logf
	detach(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	writeServicePid(cmd.Process.Pid) // kriya-host stop finds it here (NAT-LNX3 F4)
	fmt.Printf("Note: %s; started kriya-host in the background (pid %d). Start it again after a reboot: %s run\n", why, cmd.Process.Pid, exe)
	return nil
}

// isBackgroundHost: is pid a running `kriya-host run` (what fallbackStart starts)? A pid file can outlive its process
// and the number be reused: only a process whose arguments include "run" is ever stopped. Overridable in tests.
var isBackgroundHost = func(pid int) bool {
	var args []string
	if b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline"); err == nil {
		args = strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")
	} else if out := run(5*time.Second, "", "ps", "-o", "command=", "-p", strconv.Itoa(pid)); out.Code == 0 {
		args = strings.Fields(out.Stdout)
	}
	for _, a := range args[min(1, len(args)):] {
		if a == "run" {
			return true
		}
	}
	return false
}

// stopBackgroundHost (Linux, macOS): end the kriya-host fallbackStart left running (its pid file in the config
// folder): SIGTERM, then a kill after 5 s. Returns its pid, or 0 when there was none.
func stopBackgroundHost() int {
	b, err := os.ReadFile(servicePidPath())
	if err != nil {
		return 0
	}
	defer os.Remove(servicePidPath())
	pid, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil || pid <= 1 || pid == os.Getpid() || !isBackgroundHost(pid) {
		return 0
	}
	p, err := os.FindProcess(pid)
	if err != nil || p.Signal(syscall.SIGTERM) != nil {
		return 0
	}
	for i := 0; i < 50; i++ {
		if p.Signal(syscall.Signal(0)) != nil {
			return pid
		}
		time.Sleep(100 * time.Millisecond)
	}
	_ = p.Kill()
	return pid
}

func xmlEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}

func uninstallService() error {
	if err := foreignService("uninstall"); err != nil {
		return err
	}
	switch runtime.GOOS {
	case "linux":
		run(20*time.Second, "", "systemctl", "--user", "disable", "--now", unitName())
		_ = os.Remove(unitPath())
		run(20*time.Second, "", "systemctl", "--user", "daemon-reload")
	case "darwin":
		run(10*time.Second, "", "launchctl", "bootout", "gui/"+strconv.Itoa(os.Getuid())+"/"+plistLabel())
		_ = os.Remove(plistPath())
	case "windows":
		uninstallWindowsService()
	}
	return nil
}

func serviceStatus() string {
	switch runtime.GOOS {
	case "linux":
		return strings.TrimSpace(run(5*time.Second, "", "systemctl", "--user", "is-active", unitName()).Stdout)
	case "darwin":
		if run(5*time.Second, "", "launchctl", "print", "gui/"+strconv.Itoa(os.Getuid())+"/"+plistLabel()).Code == 0 {
			return "loaded"
		}
		return "not loaded"
	case "windows":
		return serviceStatusWindows()
	}
	return "unknown"
}

// serviceInfo (kriya-host status): the service's name on this OS, its file, and the config folder the installed one
// belongs to (empty when it is not installed; another folder than home means it is another Kriya Host's).
func serviceInfo() map[string]any {
	n := serviceName()
	name, file := unitName(), unitPath()
	switch runtime.GOOS {
	case "darwin":
		name, file = plistLabel(), plistPath()
	case "windows":
		name, file = taskName(), ""
	}
	o := ownerOf(n)
	if runtime.GOOS == "windows" && o.Exists && strings.HasSuffix(strings.ToLower(o.Where), ".vbs") {
		file = o.Where
	}
	m := map[string]any{"name": name, "home": baseDir(), "installed": o.Exists}
	if file != "" {
		m["file"] = file
	}
	if runtime.GOOS == "windows" && o.Exists {
		if strings.HasSuffix(strings.ToLower(o.Where), ".vbs") {
			m["mechanism"] = "startup"
		} else {
			m["mechanism"] = "schtasks"
		}
	}
	if o.Exists {
		m["ownerHome"] = o.Home
		m["exec"] = o.Exec
		m["own"] = o.Kriya && sameDir(o.Home, baseDir())
	}
	return m
}
