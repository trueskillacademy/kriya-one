package main

// The user's graphical session, for what the desktop call starts (item 87): Kriya Host's service may have started
// before GNOME did (systemd --user starts it at login, or at boot with lingering), so its own environment can lack
// WAYLAND_DISPLAY / DISPLAY / XAUTHORITY: an app started with it never shows a window. The session's environment is
// read from the user's service manager (`systemctl --user show-environment`: GNOME puts its variables there), then
// what is still missing is found in the runtime folder (the bus, the wayland-N socket) and /tmp/.X11-unix. Apps are
// started in their own transient unit (`systemd-run --user`, like the dash's app-gnome-… units): outside Kriya
// Host's own cgroup, with that environment; without systemd-run, a detached process.
//
// KRIYA_HOST_SYSTEMCTL / KRIYA_HOST_SYSTEMD_RUN: other programs for those two (tests give fakes by explicit path).

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// sessionKeys: the variables an app of the graphical session needs (only these are taken from the service manager
// and passed on the systemd-run command line: nothing secret).
var sessionKeys = []string{"DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "XDG_SESSION_DESKTOP", "DESKTOP_SESSION", "XDG_DATA_DIRS"}

// a11yEnv: accessibility on for what Kriya starts (Chromium/Electron read ACCESSIBILITY_ENABLED, Qt the other).
var a11yEnv = map[string]string{"ACCESSIBILITY_ENABLED": "1", "QT_LINUX_ACCESSIBILITY_ALWAYS_ON": "1"}

type sessionProbe struct {
	systemctl  string // "" : none
	runtimeDir string
	x11Dir     string
	base       []string
}

func defaultProbe() sessionProbe {
	rt := os.Getenv("XDG_RUNTIME_DIR")
	if rt == "" || !filepath.IsAbs(rt) {
		rt = fmt.Sprintf("/run/user/%d", os.Getuid())
	}
	return sessionProbe{systemctl: toolPath("KRIYA_HOST_SYSTEMCTL", "systemctl"), runtimeDir: rt, x11Dir: "/tmp/.X11-unix", base: os.Environ()}
}

// toolPath: the program an env var names (tests), else the one on PATH, else "".
func toolPath(env, name string) string {
	if p := os.Getenv(env); p != "" {
		return p
	}
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	return ""
}

func envMap(kv []string) map[string]string {
	m := map[string]string{}
	for _, s := range kv {
		if k, v, ok := strings.Cut(s, "="); ok && k != "" {
			m[k] = v
		}
	}
	return m
}

// managerEnv: `systemctl --user show-environment` (KEY=value lines; values with special characters come as $'…',
// which none of the session keys need: those lines are skipped).
func (p sessionProbe) managerEnv() map[string]string {
	if p.systemctl == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, p.systemctl, "--user", "show-environment").Output()
	if err != nil {
		return nil
	}
	m := map[string]string{}
	for _, l := range strings.Split(string(out), "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(l), "=")
		if !ok || strings.HasPrefix(v, "$'") {
			continue
		}
		m[k] = v
	}
	return m
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

// vars: the session's variables (sessionKeys only) and where each came from (manager | own | found).
func (p sessionProbe) vars() (map[string]string, map[string]string) {
	own := envMap(p.base)
	mgr := p.managerEnv()
	out, src := map[string]string{}, map[string]string{}
	for _, k := range sessionKeys {
		if v := mgr[k]; v != "" {
			out[k], src[k] = v, "manager"
		} else if v := own[k]; v != "" {
			out[k], src[k] = v, "own"
		}
	}
	found := func(k, v string) {
		if out[k] == "" && v != "" {
			out[k], src[k] = v, "found"
		}
	}
	rt := out["XDG_RUNTIME_DIR"]
	if rt == "" && exists(p.runtimeDir) {
		rt = p.runtimeDir
		found("XDG_RUNTIME_DIR", rt)
	}
	if rt != "" {
		if exists(filepath.Join(rt, "bus")) {
			found("DBUS_SESSION_BUS_ADDRESS", "unix:path="+filepath.Join(rt, "bus"))
		}
		// our own WAYLAND_DISPLAY that names no socket (stale) is replaced by the socket that is there
		if w := out["WAYLAND_DISPLAY"]; w != "" && src["WAYLAND_DISPLAY"] == "own" && !filepath.IsAbs(w) && !exists(filepath.Join(rt, w)) {
			delete(out, "WAYLAND_DISPLAY")
		}
		if ents, err := os.ReadDir(rt); err == nil {
			var ws []string
			for _, e := range ents {
				if n := e.Name(); waylandSock.MatchString(n) {
					ws = append(ws, n)
				}
			}
			sort.Strings(ws)
			if len(ws) > 0 {
				found("WAYLAND_DISPLAY", ws[0])
			}
			for _, e := range ents { // Mutter's Xwayland authority
				if strings.HasPrefix(e.Name(), ".mutter-Xwaylandauth.") {
					found("XAUTHORITY", filepath.Join(rt, e.Name()))
					break
				}
			}
		}
	}
	if ents, err := os.ReadDir(p.x11Dir); err == nil {
		best := -1
		for _, e := range ents {
			if n, err := strconv.Atoi(strings.TrimPrefix(e.Name(), "X")); err == nil && strings.HasPrefix(e.Name(), "X") && (best < 0 || n < best) {
				best = n
			}
		}
		if best >= 0 {
			found("DISPLAY", fmt.Sprintf(":%d", best))
		}
	}
	if out["XDG_SESSION_TYPE"] == "" {
		if out["WAYLAND_DISPLAY"] != "" {
			found("XDG_SESSION_TYPE", "wayland")
		} else if out["DISPLAY"] != "" {
			found("XDG_SESSION_TYPE", "x11")
		}
	}
	return out, src
}

// environ: the process's own environment with the session's variables on top (the helper and fallback launches).
func (p sessionProbe) environ(extra map[string]string) []string {
	m := envMap(p.base)
	v, _ := p.vars()
	for k, x := range v {
		m[k] = x
	}
	for k, x := range extra {
		m[k] = x
	}
	if !strings.Contains(m["PATH"], "/snap/bin") && exists("/snap/bin") {
		m["PATH"] = strings.TrimSuffix(m["PATH"], ":") + ":/snap/bin"
	}
	out := make([]string, 0, len(m))
	for k, x := range m {
		out = append(out, k+"="+x)
	}
	sort.Strings(out)
	return out
}

// missingGraphics: what an app would lack to show a window ("" when the session looks complete).
func missingGraphics(v map[string]string) string {
	var miss []string
	if v["WAYLAND_DISPLAY"] == "" && v["DISPLAY"] == "" {
		miss = append(miss, "WAYLAND_DISPLAY/DISPLAY")
	}
	if v["DBUS_SESSION_BUS_ADDRESS"] == "" {
		miss = append(miss, "DBUS_SESSION_BUS_ADDRESS")
	}
	return strings.Join(miss, ", ")
}

// ---------------------------------------------------------------- the launch

type launched struct {
	Unit string // the transient unit (systemd-run), else ""
	PID  int    // the process (no systemd-run), else 0
	How  string // systemd-run | direct
}

type appLauncher struct {
	probe      func() sessionProbe
	systemdRun string
	procs      map[int]*exec.Cmd // direct launches, for alive()
}

func newAppLauncher() *appLauncher {
	return &appLauncher{probe: defaultProbe, systemdRun: toolPath("KRIYA_HOST_SYSTEMD_RUN", "systemd-run"), procs: map[int]*exec.Cmd{}}
}

var waylandSock = regexp.MustCompile(`^wayland-\d+$`)

var unitSafe = regexp.MustCompile(`[^A-Za-z0-9_.-]+`)

// launch: argv in the user's session, in its own unit; extra env on top (accessibility).
func (l *appLauncher) launch(id string, argv []string, extra map[string]string, now time.Time) (launched, error) {
	if len(argv) == 0 {
		return launched{}, fmt.Errorf("nothing to start")
	}
	p := l.probe()
	vars, _ := p.vars()
	if m := missingGraphics(vars); m != "" {
		return launched{}, &codedErr{"no_session", "no graphical session found for this user (missing " + m + "): is someone logged in at the desk?"}
	}
	if l.systemdRun != "" {
		unit := fmt.Sprintf("app-kriya-%s-%d", strings.Trim(unitSafe.ReplaceAllString(id, "_"), "_."), now.UnixMilli())
		args := []string{"--user", "--quiet", "--unit=" + unit, "--description=" + trunc("Kriya: "+id, 80)}
		keys := make([]string, 0, len(vars)+len(extra))
		all := map[string]string{}
		for k, v := range vars {
			all[k] = v
		}
		for k, v := range extra {
			all[k] = v
		}
		for k := range all {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			args = append(args, "--setenv="+k+"="+all[k])
		}
		args = append(args, "--")
		args = append(args, argv...)
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, l.systemdRun, args...).CombinedOutput()
		if err != nil {
			return launched{}, &codedErr{"not_started", fmt.Sprintf("%s did not start: systemd-run: %v %s", id, err, trunc(strings.TrimSpace(string(out)), 200))}
		}
		return launched{Unit: unit, How: "systemd-run"}, nil
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env = p.environ(extra)
	detach(cmd)
	if err := cmd.Start(); err != nil {
		return launched{}, &codedErr{"not_started", fmt.Sprintf("%s did not start: %v", id, err)}
	}
	l.procs[cmd.Process.Pid] = cmd
	go func() { _ = cmd.Wait() }()
	return launched{PID: cmd.Process.Pid, How: "direct"}, nil
}

// state: "running", "exited" (finished: e.g. a browser handed its window to the instance already running),
// "failed: …" or "unknown".
func (l *appLauncher) state(x launched) string {
	if x.Unit != "" {
		sc := l.probe().systemctl
		if sc == "" {
			return "unknown"
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, sc, "--user", "show", x.Unit+".service", "-p", "ActiveState", "-p", "Result", "-p", "ExecMainStatus", "-p", "LoadState").Output()
		if err != nil {
			return "unknown"
		}
		m := map[string]string{}
		for _, ln := range strings.Split(string(out), "\n") {
			if k, v, ok := strings.Cut(strings.TrimSpace(ln), "="); ok {
				m[k] = v
			}
		}
		switch {
		case m["ActiveState"] == "failed" || (m["Result"] != "" && m["Result"] != "success"):
			return fmt.Sprintf("failed: %s, exit status %s", m["Result"], m["ExecMainStatus"])
		case m["ActiveState"] == "active" || m["ActiveState"] == "activating" || m["ActiveState"] == "reloading":
			return "running"
		case m["LoadState"] == "not-found" || m["ActiveState"] == "inactive":
			return "exited"
		}
		return "unknown"
	}
	if c := l.procs[x.PID]; c != nil {
		if c.ProcessState == nil {
			return "running"
		}
		if c.ProcessState.Success() {
			return "exited"
		}
		return "failed: " + c.ProcessState.String()
	}
	return "unknown"
}

// forget: a failed unit is reset, so its name does not linger in `systemctl --user --failed`.
func (l *appLauncher) forget(x launched) {
	if sc := l.probe().systemctl; x.Unit != "" && sc != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = exec.CommandContext(ctx, sc, "--user", "reset-failed", x.Unit+".service").Run()
	}
}

// ---------------------------------------------------------------- the desktop's accessibility switch

// toolkitA11y: GNOME's org.gnome.desktop.interface toolkit-accessibility. On, every GTK app and Chrome started after
// it (also the user's own, from the dash) builds its accessibility tree, so desktop_read sees inside it. Only the
// machine's user turns it on (`kriya-host desktop enable` / `a11y on`): the agent can't. KRIYA_HOST_GSETTINGS: a
// fake for tests.
func toolkitA11y(set string) (string, error) {
	gs := toolPath("KRIYA_HOST_GSETTINGS", "gsettings")
	if gs == "" {
		return "", fmt.Errorf("gsettings is not installed")
	}
	args := []string{"get", "org.gnome.desktop.interface", "toolkit-accessibility"}
	if set != "" {
		args = []string{"set", "org.gnome.desktop.interface", "toolkit-accessibility", set}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, gs, args...)
	cmd.Env = defaultProbe().environ(nil) // the session's bus: dconf writes through it
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("gsettings: %v %s", err, trunc(strings.TrimSpace(string(out)), 160))
	}
	if set != "" {
		return set, nil
	}
	return strings.TrimSpace(string(out)), nil
}
