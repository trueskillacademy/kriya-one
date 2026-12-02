package main

// Web pages in Kriya's own Chrome on the desk, through CDP (desk_cdp.go, item 87): the web-browser tool's numbered
// elements (assets/desk_web.json, made from tools/web-browser/lib/dom.mjs), exact clicks at an element's own point
// (CDP input events in the page: no pointer, no screenshot), typing into a numbered field. The same guard as every
// desktop step: the lock screen, the hand-back, send / pay / delete / install need the approval, never a password.
//
//	web_read   {tab?}                                  → url, title, rows, gen, tabs
//	web_click  {n, gen, role, name, tab?, clicks?}     the element [n] of list gen (refused if it changed)
//	web_type   {text, n?, gen?, role?, name?, replace?, enter?} (replace: true, false, or left out: single-line fields only)
//	web_goto   {url, new_tab?}

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

//go:embed assets/desk_web.json
var deskWebRaw []byte

var deskWeb = func() (w struct{ Elements, Resolve, Focus, Focused string }) {
	_ = json.Unmarshal(deskWebRaw, &w)
	return
}()

var procRoot = "/proc"

// isKriyaChrome: is this process Kriya's Chrome (its command line names Kriya's profile)?
func isKriyaChrome(pid int, c *kriyaChrome) bool {
	if pid <= 0 || c == nil || c.Profile == "" {
		return false
	}
	b, err := os.ReadFile(filepath.Join(procRoot, fmt.Sprint(pid), "cmdline"))
	if err != nil {
		return false
	}
	for _, a := range strings.Split(string(b), "\x00") {
		if a == "--user-data-dir="+c.Profile {
			return true
		}
	}
	return false
}

// annotateRead: a Chromium window in front: Kriya's (web: its page through web_read) or the user's own without an
// accessibility tree (hint: Kriya's Chrome has one).
func (d *deskCtl) annotateRead(r map[string]any) {
	w, _ := r["window"].(map[string]any)
	if w == nil {
		return
	}
	app := strings.ToLower(fmt.Sprint(w["app"]))
	if !reChromium.MatchString(strings.ReplaceAll(app, " ", "-") + " ") {
		return
	}
	if c := d.chromeAlive(); c != nil && isKriyaChrome(dnum(w["pid"]), c) {
		r["web"] = true
		return
	}
	if nodes, _ := r["nodes"].([]any); len(nodes) <= 3 {
		r["hint"] = "chrome_no_a11y"
	}
}

func (d *deskCtl) webChrome() (*kriyaChrome, error) {
	c := d.chromeAlive()
	if c == nil {
		return nil, &codedErr{"no_web", "Kriya's Chrome is not running: desktop_open({app: \"Chrome\"}) starts it (its own profile, with exact page control)"}
	}
	return c, nil
}

// webPage: the tab (by id, else the one used last) and a CDP session to it.
func (d *deskCtl) webPage(c *kriyaChrome, tab string) (cdpTarget, *cdpSession, []cdpTarget, error) {
	ps, err := c.pages()
	if err != nil {
		return cdpTarget{}, nil, nil, err
	}
	if len(ps) == 0 {
		return cdpTarget{}, nil, nil, &codedErr{"no_web", "Kriya's Chrome has no tab open"}
	}
	t := ps[0]
	if tab != "" {
		found := false
		for _, p := range ps {
			if p.ID == tab {
				t, found = p, true
			}
		}
		if !found {
			return cdpTarget{}, nil, nil, &codedErr{"stale", "that tab is closed: desktop_read again"}
		}
	}
	s, err := c.attach(t)
	d.mark("cdp attach")
	return t, s, ps, err
}

func (d *deskCtl) webRead(a map[string]any) (map[string]any, error) {
	if locked, err := d.locked(); err == nil && locked {
		return nil, &codedErr{"locked", "the screen is locked: only the user unlocks it"}
	}
	c, err := d.webChrome()
	if err != nil {
		return nil, err
	}
	t, s, ps, err := d.webPage(c, sArg(a, "tab"))
	if err != nil {
		return nil, err
	}
	defer s.close()
	max := dnum(a["max"])
	if max <= 0 || max > 300 {
		max = 150
	}
	v, err := s.eval(deskWeb.Elements, map[string]any{"max": max})
	d.mark("cdp elements")
	if err != nil {
		return nil, err
	}
	d.webGen[t.ID] = fmt.Sprint(v["gen"])
	tabs := []any{}
	for i, p := range ps {
		if i >= 12 {
			break
		}
		tabs = append(tabs, map[string]any{"id": p.ID, "title": trunc(p.Title, 80), "url": trunc(p.URL, 160)})
	}
	return map[string]any{"tab": t.ID, "url": v["url"], "title": trunc(t.Title, 120), "gen": v["gen"], "rows": v["rows"], "more": v["more"], "below": v["below"], "tabs": tabs}, nil
}

// webTarget: the CDP session and the element's check args from a {n, gen, role, name, tab}.
func (d *deskCtl) webTarget(a map[string]any) (*cdpSession, map[string]any, error) {
	n := dnum(a["n"])
	if n <= 0 {
		return nil, nil, &codedErr{"bad_args", "n: the element's number from the page list"}
	}
	c, err := d.webChrome()
	if err != nil {
		return nil, nil, err
	}
	t, s, _, err := d.webPage(c, sArg(a, "tab"))
	if err != nil {
		return nil, nil, err
	}
	gen := sArg(a, "gen")
	if gen == "" || d.webGen[t.ID] != gen {
		s.close()
		return nil, nil, &codedErr{"stale", "the page's list is out of date (another tab, or not read yet): desktop_read again"}
	}
	return s, map[string]any{"n": n, "gen": gen, "role": sArg(a, "role"), "name": sArg(a, "name")}, nil
}

func (d *deskCtl) webClick(a map[string]any) (map[string]any, error) {
	name := sArg(a, "name")
	if k := outwardKind(name); k != "" && !approvedFor(a, k) {
		return nil, needsApproval(k, name)
	}
	s, o, err := d.webTarget(a)
	if err != nil {
		return nil, err
	}
	defer s.close()
	if err := d.preflight(fmt.Sprintf("clicking “%s”", trunc(name, 40))); err != nil {
		return nil, err
	}
	p, err := s.eval(deskWeb.Resolve, o)
	d.mark("cdp resolve")
	if err != nil {
		return nil, err
	}
	if st, ok := p["stale"]; ok {
		return nil, &codedErr{"stale", fmt.Sprint(st) + ": desktop_read again"}
	}
	x, y := p["x"].(float64), p["y"].(float64)
	clicks := dnum(a["clicks"])
	if clicks < 1 || clicks > 3 {
		clicks = 1
	}
	_, _ = s.call("Page.bringToFront", map[string]any{}, 3*time.Second)
	if err := d.inject(func() error {
		if _, err := s.call("Input.dispatchMouseEvent", map[string]any{"type": "mouseMoved", "x": x, "y": y}, 5*time.Second); err != nil {
			return err
		}
		for i := 1; i <= clicks; i++ {
			for _, typ := range []string{"mousePressed", "mouseReleased"} {
				if _, err := s.call("Input.dispatchMouseEvent", map[string]any{"type": typ, "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": i}, 5*time.Second); err != nil {
					return err
				}
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	d.mark("cdp click")
	return map[string]any{"via": "cdp", "x": int(x), "y": int(y), "under": p["under"]}, nil
}

func (d *deskCtl) webType(a map[string]any) (map[string]any, error) {
	text := sArg(a, "text")
	if text == "" || len(text) > 4000 {
		return nil, &codedErr{"bad_args", "text: 1 to 4000 characters"}
	}
	if k := commandKind(text); k != "" && !approvedFor(a, k) {
		return nil, needsApproval(k, text)
	}
	var s *cdpSession
	mode := "caret" // the page's focused field: at its caret
	if dnum(a["n"]) > 0 {
		var o map[string]any
		var err error
		if s, o, err = d.webTarget(a); err != nil {
			return nil, err
		}
		defer s.close()
		if err := d.preflight("typing"); err != nil {
			return nil, err
		}
		// Replace only a single-line field by default (desk_web.json focus: "auto"); a document gets the text at its caret.
		o["replace"] = "auto"
		if b, ok := a["replace"].(bool); ok {
			o["replace"] = b
		}
		r, err := s.eval(deskWeb.Focus, o)
		if err != nil {
			return nil, err
		}
		if st, ok := r["stale"]; ok {
			return nil, &codedErr{"stale", fmt.Sprint(st) + ": desktop_read again"}
		}
		if r["secret"] == true {
			return nil, &codedErr{"password", "a password (or card / one-time code) field: the user types it themselves (never typed for them)"}
		}
		if m, ok := r["mode"].(string); ok {
			mode = m
		}
	} else {
		c, err := d.webChrome()
		if err != nil {
			return nil, err
		}
		_, sess, _, err := d.webPage(c, sArg(a, "tab"))
		if err != nil {
			return nil, err
		}
		s = sess
		defer s.close()
		r, err := s.eval(deskWeb.Focused, map[string]any{})
		if err != nil {
			return nil, err
		}
		if r["secret"] == true {
			return nil, &codedErr{"password", "the focused field is a password (or card / one-time code) field: the user types it themselves"}
		}
		if err := d.preflight("typing"); err != nil {
			return nil, err
		}
	}
	d.mark("cdp focus")
	if err := d.inject(func() error {
		if _, err := s.call("Input.insertText", map[string]any{"text": text}, 10*time.Second); err != nil {
			return err
		}
		if a["enter"] == true {
			for _, typ := range []string{"keyDown", "keyUp"} {
				p := map[string]any{"type": typ, "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13}
				if typ == "keyDown" {
					p["text"] = "\r"
				}
				if _, err := s.call("Input.dispatchKeyEvent", p, 5*time.Second); err != nil {
					return err
				}
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	d.mark("cdp type")
	return map[string]any{"via": "cdp", "chars": len([]rune(text)), "enter": a["enter"] == true, "mode": mode}, nil
}

func (d *deskCtl) webGoto(a map[string]any) (map[string]any, error) {
	link := strings.TrimSpace(sArg(a, "url"))
	if !okWebURL(link) {
		return nil, &codedErr{"bad_args", "url: an http(s) address"}
	}
	c, err := d.webChrome()
	if err != nil {
		return nil, err
	}
	if err := d.preflight("opening " + trunc(link, 60)); err != nil {
		return nil, err
	}
	if a["new_tab"] == true {
		var t cdpTarget
		if err := c.getJSON("PUT", "/json/new?"+url.QueryEscape(link), &t); err != nil {
			return nil, err
		}
		return map[string]any{"via": "cdp", "url": link, "tab": t.ID}, nil
	}
	t, s, _, err := d.webPage(c, sArg(a, "tab"))
	if err != nil {
		return nil, err
	}
	defer s.close()
	if _, err := s.call("Page.navigate", map[string]any{"url": link}, 15*time.Second); err != nil {
		return nil, err
	}
	delete(d.webGen, t.ID)
	return map[string]any{"via": "cdp", "url": link, "tab": t.ID}, nil
}
