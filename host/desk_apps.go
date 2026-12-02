package main

// Apps for the desktop call's `open`: the .desktop files of the XDG data folders (the user's first), found by name,
// desktop id or a word of the name; started from their Exec line inside the user's session (desk_session.go,
// desk_open.go). Hidden / NoDisplay entries and terminal-only ones are left out.

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

type appEntry struct {
	ID      string // its desktop id: org.gnome.Nautilus
	Name    string
	Path    string
	Exec    string
	WMClass string // StartupWMClass
}

func appDirs() []string {
	var dirs []string
	dataHome := os.Getenv("XDG_DATA_HOME")
	if dataHome == "" {
		dataHome = filepath.Join(home(), ".local", "share")
	}
	dirs = append(dirs, filepath.Join(dataHome, "applications"))
	dd := os.Getenv("XDG_DATA_DIRS")
	if dd == "" {
		dd = "/usr/local/share:/usr/share"
	}
	for _, d := range strings.Split(dd, ":") {
		if d != "" {
			dirs = append(dirs, filepath.Join(d, "applications"))
		}
	}
	// Snap and Flatpak apps (not always in XDG_DATA_DIRS of a service)
	dirs = append(dirs, "/var/lib/snapd/desktop/applications", "/var/lib/flatpak/exports/share/applications", filepath.Join(home(), ".local/share/flatpak/exports/share/applications"))
	return dirs
}

func readDesktopEntry(p string) (e appEntry, show bool) {
	f, err := os.Open(p)
	if err != nil {
		return e, false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	inEntry, show := false, true
	typ := ""
	for sc.Scan() {
		l := strings.TrimSpace(sc.Text())
		if strings.HasPrefix(l, "[") {
			inEntry = l == "[Desktop Entry]"
			continue
		}
		if !inEntry {
			continue
		}
		k, v, ok := strings.Cut(l, "=")
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		switch strings.TrimSpace(k) {
		case "Name":
			e.Name = v
		case "Exec":
			e.Exec = v
		case "StartupWMClass":
			e.WMClass = v
		case "Type":
			typ = v
		case "NoDisplay", "Hidden", "Terminal":
			if strings.EqualFold(v, "true") {
				show = false
			}
		}
	}
	return e, show && e.Name != "" && (typ == "" || typ == "Application")
}

func listApps(dirs []string) []appEntry {
	seen := map[string]bool{}
	var out []appEntry
	for _, d := range dirs {
		ents, err := os.ReadDir(d)
		if err != nil {
			continue
		}
		for _, de := range ents {
			if !strings.HasSuffix(de.Name(), ".desktop") {
				continue
			}
			id := strings.TrimSuffix(de.Name(), ".desktop")
			if seen[id] {
				continue // the user's own entry (first dir) wins
			}
			seen[id] = true
			p := filepath.Join(d, de.Name())
			if e, ok := readDesktopEntry(p); ok {
				e.ID, e.Path = id, p
				out = append(out, e)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// findApp: exact name, then desktop id (or its last part: "nautilus"), then a name that starts with or contains it.
func findApp(q string, dirs []string) (appEntry, error) {
	apps := listApps(dirs)
	lq := strings.ToLower(strings.TrimSpace(q))
	tests := []func(a appEntry) bool{
		func(a appEntry) bool { return strings.ToLower(a.Name) == lq },
		func(a appEntry) bool {
			id := strings.ToLower(a.ID)
			return id == lq || strings.HasSuffix(id, "."+lq)
		},
		func(a appEntry) bool { return strings.HasPrefix(strings.ToLower(a.Name), lq) },
		func(a appEntry) bool { return strings.Contains(strings.ToLower(a.Name), lq) },
	}
	for _, t := range tests {
		for _, a := range apps {
			if t(a) {
				return a, nil
			}
		}
	}
	var some []string
	for i, a := range apps {
		if i >= 12 {
			break
		}
		some = append(some, a.Name)
	}
	return appEntry{}, fmt.Errorf("no app called %q here (some that are: %s)", trunc(q, 40), strings.Join(some, ", "))
}

// execArgv: the entry's Exec line as argv (the desktop entry spec's quoting; field codes: %u/%U take the url, the
// other file codes go, %c is the name, %k the file), with extra arguments before the url's place.
func execArgv(e appEntry, url string, extra []string) ([]string, error) {
	toks, err := splitExec(e.Exec)
	if err != nil || len(toks) == 0 {
		return nil, fmt.Errorf("%s: its .desktop file has no usable Exec line", e.Name)
	}
	var out []string
	urlAt := -1
	for _, t := range toks {
		switch t {
		case "%u", "%U":
			urlAt = len(out)
			continue
		case "%f", "%F", "%d", "%D", "%n", "%N", "%v", "%m", "%i":
			continue
		case "%c":
			out = append(out, e.Name)
			continue
		case "%k":
			out = append(out, e.Path)
			continue
		}
		out = append(out, strings.ReplaceAll(t, "%%", "%"))
	}
	if urlAt < 0 {
		urlAt = len(out)
	}
	tail := append([]string{}, out[urlAt:]...)
	out = append(append(out[:urlAt:urlAt], extra...), tail...)
	if url != "" {
		out = append(out, url)
	}
	return out, nil
}

// splitExec: double quotes with backslash escapes inside, spaces between arguments.
func splitExec(s string) ([]string, error) {
	var out []string
	var cur strings.Builder
	in, have := false, false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case in && c == '\\' && i+1 < len(s):
			i++
			cur.WriteByte(s[i])
		case c == '"':
			in, have = !in, true
		case !in && (c == ' ' || c == '\t'):
			if have || cur.Len() > 0 {
				out = append(out, cur.String())
				cur.Reset()
				have = false
			}
		default:
			cur.WriteByte(c)
		}
	}
	if in {
		return nil, fmt.Errorf("unbalanced quotes")
	}
	if have || cur.Len() > 0 {
		out = append(out, cur.String())
	}
	return out, nil
}

var (
	reChromium = regexp.MustCompile(`(?i)(^|[/_ .-])(google-chrome(-stable|-beta|-unstable)?|chromium(-browser)?|chrome|brave(-browser)?|microsoft-edge(-stable)?|msedge|vivaldi(-stable)?|opera)( |$)`)
	reElectron = regexp.MustCompile(`(?i)(electron|(^|/)(code|codium|slack|discord|signal-desktop|teams(-for-linux)?|whatsapp[a-z-]*|obsidian|spotify|notion[a-z-]*|figma-linux|postman|skypeforlinux)( |$))`)
)

// chromiumKind: "browser" (Chrome, Chromium, Edge, Brave…), "electron" (an Electron app), or "".
func chromiumKind(e appEntry) string {
	argv, _ := splitExec(e.Exec)
	head := ""
	if len(argv) > 0 {
		head = argv[0]
		if b := filepath.Base(argv[0]); b == "flatpak" || b == "env" {
			head = strings.Join(argv, " ")
		}
	}
	switch {
	case reChromium.MatchString(head+" ") || reChromium.MatchString(e.ID+" "):
		return "browser"
	case reElectron.MatchString(head + " "):
		return "electron"
	}
	if len(argv) > 0 {
		if p, err := exec.LookPath(argv[0]); err == nil {
			if r, err := filepath.EvalSymlinks(p); err == nil && exists(filepath.Join(filepath.Dir(r), "resources", "app.asar")) {
				return "electron"
			}
		}
	}
	return ""
}

// a11yArgs: Chromium and Electron build their accessibility tree only when asked (item 87: Chrome showed one
// "frame" and nothing in it).
func a11yArgs(e appEntry) []string {
	if chromiumKind(e) != "" {
		return []string{"--force-renderer-accessibility"}
	}
	return nil
}
