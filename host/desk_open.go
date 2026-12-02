package main

// The desktop call's `open` (item 87): the app is started inside the user's graphical session (desk_session.go),
// with accessibility on (Chromium / Electron: --force-renderer-accessibility); then Kriya Host waits for its window
// to appear (AT-SPI's window list) and says so only when it did. An app that already has a window is not started
// again (unless `new`); one started a moment ago that is still coming up is waited for, not started twice. A
// Chromium browser opens as Kriya's own Chrome (desk_cdp.go: its own profile, remote debugging on 127.0.0.1).

import (
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
	"time"
)

type deskWin struct {
	App, Title string
	Active     bool
	PID        int
}

type pendingLaunch struct {
	l      launched
	before []deskWin
	at     time.Time
}

func (d *deskCtl) windowList() ([]deskWin, error) {
	r, err := d.hcall("windows", nil, 10*time.Second)
	if err != nil {
		return nil, err
	}
	var out []deskWin
	ws, _ := r["windows"].([]any)
	for _, x := range ws {
		m, _ := x.(map[string]any)
		if m == nil {
			continue
		}
		act, _ := m["active"].(bool)
		out = append(out, deskWin{App: fmt.Sprint(m["app"]), Title: fmt.Sprint(m["title"]), Active: act, PID: dnum(m["pid"])})
	}
	return out, nil
}

// appKeys: the names a window of this app may carry in AT-SPI (its app name): the entry's name and its first word,
// the id's last part, the program's name, StartupWMClass.
func appKeys(e appEntry) []string {
	var ks []string
	add := func(s string) {
		s = strings.ToLower(strings.TrimSpace(s))
		for _, suf := range []string{"-stable", "-browser", ".desktop"} {
			s = strings.TrimSuffix(s, suf)
		}
		if len(s) >= 3 && s != "gnome" && s != "org" && s != "com" {
			ks = append(ks, s)
		}
	}
	add(e.Name)
	add(strings.Fields(e.Name + " x")[0])
	id := e.ID
	if i := strings.LastIndex(id, "."); i >= 0 {
		add(id[i+1:])
	}
	add(strings.Split(e.ID, "_")[0])
	add(e.WMClass)
	if argv, _ := splitExec(e.Exec); len(argv) > 0 {
		add(filepath.Base(argv[0]))
	}
	return ks
}

func winMatches(w deskWin, e appEntry) bool {
	app := strings.ToLower(strings.TrimSpace(w.App))
	if app == "" {
		return false
	}
	for _, k := range appKeys(e) {
		if app == k || (len(k) >= 4 && strings.Contains(app, k)) || (len(app) >= 4 && strings.Contains(k, app)) {
			return true
		}
	}
	return false
}

func matching(ws []deskWin, e appEntry) []deskWin {
	var out []deskWin
	for _, w := range ws {
		if winMatches(w, e) {
			out = append(out, w)
		}
	}
	return out
}

// waitWindow: a new window of the app (more of its windows than before), polled until the deadline; it stops early
// when the launch failed. Returns the window (or nil) and the launch's last state.
func (d *deskCtl) waitWindow(e appEntry, before []deskWin, l launched, wait time.Duration) (*deskWin, string) {
	had := map[string]int{}
	for _, w := range matching(before, e) {
		had[w.Title]++
	}
	n0 := len(matching(before, e))
	deadline := time.Now().Add(wait)
	state, exitedAt := "unknown", time.Time{}
	for i := 0; ; i++ {
		if ws, err := d.windowList(); err == nil {
			m := matching(ws, e)
			if len(m) > n0 {
				for _, w := range m {
					if had[w.Title] == 0 {
						return &w, "running"
					}
					had[w.Title]--
				}
				return &m[len(m)-1], "running"
			}
		}
		if i%3 == 0 {
			state = d.launcher.state(l)
			if strings.HasPrefix(state, "failed") {
				return nil, state
			}
			// exited: a single-instance app handed over to its running instance; its window may still come
			if state == "exited" && exitedAt.IsZero() {
				exitedAt = time.Now()
			}
		}
		if time.Now().After(deadline) || (!exitedAt.IsZero() && time.Since(exitedAt) > d.openWait/2+time.Second) {
			return nil, state
		}
		time.Sleep(d.pollEvery)
	}
}

func okWebURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" && len(s) <= 2000
}

func (d *deskCtl) open(a map[string]any) (map[string]any, error) {
	app := strings.TrimSpace(sArg(a, "app"))
	if app == "" || len(app) > 80 {
		return nil, &codedErr{"bad_args", "app: its name (\"Files\", \"Firefox\") or desktop id"}
	}
	link := strings.TrimSpace(sArg(a, "url"))
	if link != "" && !okWebURL(link) {
		return nil, &codedErr{"bad_args", "url: an http(s) address"}
	}
	e, err := findApp(app, appDirs())
	if err != nil {
		return nil, &codedErr{"no_app", err.Error()}
	}
	if chromiumKind(e) == "browser" && !d.cfg.UserChrome {
		return d.openKriyaChrome(e, link)
	}
	// started a moment ago and still coming up: wait for it, never a second copy
	if p, ok := d.pending[e.ID]; ok && a["new"] != true && d.now().Sub(p.at) < 2*time.Minute {
		if st := d.launcher.state(p.l); st == "running" || st == "unknown" {
			if w, _ := d.waitWindow(e, p.before, p.l, d.openWait); w != nil {
				delete(d.pending, e.ID)
				return map[string]any{"opened": e.Name, "id": e.ID, "window": w.Title, "how": p.l.How, "late": true}, nil
			}
			return nil, &codedErr{"no_window", fmt.Sprintf("%s is still starting (started %ds ago, no window yet): not started again. Check with desktop_windows or desktop_screenshot in a moment", e.Name, int(d.now().Sub(p.at).Seconds()))}
		}
		delete(d.pending, e.ID)
	}
	before, werr := d.windowList()
	if werr == nil && a["new"] != true && link == "" {
		if m := matching(before, e); len(m) > 0 {
			return map[string]any{"opened": e.Name, "id": e.ID, "already": true, "window": m[0].Title}, nil
		}
	}
	if err := d.preflight("opening " + e.Name); err != nil {
		return nil, err
	}
	argv, err := execArgv(e, link, a11yArgs(e))
	if err != nil {
		return nil, &codedErr{"no_app", err.Error()}
	}
	l, err := d.launcher.launch(e.ID, argv, a11yEnv, d.now())
	if err != nil {
		return nil, err
	}
	d.mark("launch")
	w, st := d.waitWindow(e, before, l, d.openWait)
	d.mark("window")
	if w != nil {
		return map[string]any{"opened": e.Name, "id": e.ID, "window": w.Title, "how": l.How}, nil
	}
	if strings.HasPrefix(st, "failed") {
		d.launcher.forget(l)
		return nil, &codedErr{"not_started", fmt.Sprintf("%s did not start (%s)", e.Name, st)}
	}
	if st == "exited" {
		return nil, &codedErr{"not_started", fmt.Sprintf("%s ended at once without a window", e.Name)}
	}
	d.pending[e.ID] = pendingLaunch{l: l, before: before, at: d.now()}
	return nil, &codedErr{"no_window", fmt.Sprintf("%s was started (still running) but no window appeared in %ds. Don't open it again: check with desktop_windows or desktop_screenshot in a moment", e.Name, int(d.openWait.Seconds()))}
}
