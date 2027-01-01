package main

// REMOTENATIVE1: the Mac is played: its tools, its version and the download. The checks and the moves are the real ones.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

const tID, tSlug, tName = "one.kriya.app.tea-timer", "tea-timer", "Tea timer.app"
const tShell = "the ready-made program"

type playedMac struct {
	apps  string
	ran   []string
	on    map[string]func(dir string, args []string) res
	files map[string]string
	fail  error
}

func tPlist(extra string) string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>` + tSlug + `</string><key>CFBundleIdentifier</key><string>` + tID + `</string><key>CFBundlePackageType</key><string>APPL</string><key>NSHighResolutionCapable</key><true/>` + extra + `</dict></plist>`
}

func playMac(t *testing.T) *playedMac {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(dir, "kh"))
	_ = os.MkdirAll(filepath.Join(dir, "kh"), 0o700)
	m := &playedMac{apps: filepath.Join(dir, "Applications"), on: map[string]func(string, []string) res{}}
	m.files = map[string]string{
		tName + "/Contents/Info.plist":                   tPlist(""),
		tName + "/Contents/PkgInfo":                      "APPL????",
		tName + "/Contents/MacOS/" + tSlug:               tShell,
		tName + "/Contents/Resources/icon.icns":          "icns",
		tName + "/Contents/Resources/app/app.json":       `{"id":"` + tID + `"}`,
		tName + "/Contents/Resources/app/web/index.html": "<!doctype html>v1",
	}
	o1, o2, o3, o4, o5, o6 := macOS, macExists, macRun, macFetch, macAppsDir, macShells
	t.Cleanup(func() {
		macOS, macExists, macRun, macFetch, macAppsDir, macShells = o1, o2, o3, o4, o5, o6
		macSwift.at = time.Time{}
	})
	sum := sha256.Sum256([]byte(tShell))
	macOS, macShells, macAppsDir = "darwin", map[string]string{runtime.GOARCH: hex.EncodeToString(sum[:])}, func() string { return m.apps }
	macExists = func(p string) bool { return strings.HasPrefix(p, "/Library/Developer/CommandLineTools/") }
	macSwift.at = time.Time{}
	macRun = func(_ time.Duration, dir string, _ []string, name string, args ...string) res {
		m.ran = append(m.ran, name+" "+strings.Join(args, " "))
		if f := m.on[filepath.Base(name)]; f != nil {
			return f(dir, args)
		}
		if filepath.Base(name) == "sw_vers" {
			return res{0, "15.3\n", ""}
		}
		return res{}
	}
	macFetch = func(_ *Config, _ map[string]any, dest string) error {
		for f, s := range m.files {
			p := filepath.Join(dest, filepath.FromSlash(f))
			_ = os.MkdirAll(filepath.Dir(p), 0o755)
			if err := os.WriteFile(p, []byte(s), 0o755); err != nil {
				return err
			}
		}
		return m.fail
	}
	return m
}

var tConf = &Config{URL: "https://kriya.example:8810", Key: "kh_x", AppsOnly: true}

func callApp(t *testing.T, a map[string]any) map[string]any {
	t.Helper()
	full := map[string]any{"id": tID, "name": tName, "action": "put", "kind": "web", "path": "/host/files/x", "open": true}
	for k, v := range a {
		full[k] = v
	}
	b, _ := json.Marshal(full)
	r, err := dispatch(tConf, "app", b)
	if err != nil {
		return map[string]any{"ok": false, "code": "ERR", "error": err.Error()}
	}
	return r.(map[string]any)
}

func (m *playedMac) is(t *testing.T, want string) {
	t.Helper()
	b, _ := os.ReadFile(filepath.Join(m.apps, tName, "Contents", "Resources", "app", "web", "index.html"))
	if string(b) != want {
		t.Fatalf("the app there is %q, not %q", b, want)
	}
	l, _ := os.ReadDir(m.apps)
	for _, e := range l {
		if strings.HasPrefix(e.Name(), ".") {
			t.Fatalf("left behind: %s", e.Name())
		}
	}
}

func (m *playedMac) did(s string) bool {
	for _, r := range m.ran {
		if strings.Contains(r, s) {
			return true
		}
	}
	return false
}

func TestMacAppPutAndUpdate(t *testing.T) {
	m := playMac(t)
	if r := callApp(t, nil); r["ok"] != true {
		t.Fatal(r)
	}
	m.is(t, "<!doctype html>v1")
	if !m.did("codesign --force --sign -") || !m.did("codesign --verify") || !m.did("/usr/bin/open "+filepath.Join(m.apps, tName)) || m.did("osascript") {
		t.Fatal(m.ran)
	}
	if st, _ := os.Stat(filepath.Join(m.apps, tName, "Contents", "Resources", "app", "web", "index.html")); st.Mode().Perm() != 0o644 {
		t.Fatal("only the program itself can be started", st.Mode())
	}
	m.files[tName+"/Contents/Resources/app/web/index.html"] = "v2"
	if r := callApp(t, map[string]any{"open": false}); r["ok"] != true {
		t.Fatal(r)
	}
	m.is(t, "v2")
	if r := callApp(t, map[string]any{"action": "has"}); r["there"] != true {
		t.Fatal(r)
	}
}

func TestMacAppForeignIsKept(t *testing.T) {
	for what, make := range map[string]func(p string){
		"an app": func(p string) { _ = os.MkdirAll(filepath.Join(p, "Contents"), 0o755) },
		"a file": func(p string) { _ = os.WriteFile(p, []byte("x"), 0o644) },
		"a link": func(p string) { _ = os.Symlink("/somewhere", p) },
		"the same app of another Kriya": func(p string) {
			d := filepath.Join(p, "Contents/Resources/app")
			_ = os.MkdirAll(d, 0o755)
			_ = os.WriteFile(filepath.Join(d, "app.json"), []byte(`{"id":"`+tID+`"}`), 0o644)
		},
		"another Kriya app": func(p string) {
			d := filepath.Join(p, "Contents/Resources/app")
			_ = os.MkdirAll(d, 0o755)
			_ = os.WriteFile(filepath.Join(d, "app.json"), []byte(`{"id":"one.kriya.app.other"}`), 0o644)
		},
	} {
		m := playMac(t)
		_ = os.MkdirAll(m.apps, 0o755)
		p := filepath.Join(m.apps, tName)
		make(p)
		before, _ := os.Lstat(p)
		if r := callApp(t, nil); r["code"] != "name_taken" {
			t.Fatal(what, r)
		}
		if after, err := os.Lstat(p); err != nil || after.ModTime() != before.ModTime() || after.Mode() != before.Mode() {
			t.Fatal(what, "was touched")
		}
		if r := callApp(t, map[string]any{"action": "open"}); r["code"] != "gone" || m.did("/usr/bin/open") {
			t.Fatal(what, "was opened", r)
		}
	}
}

func TestMacAppRefuses(t *testing.T) {
	c := tName + "/Contents/"
	for what, x := range map[string]struct{ file, text, code string }{
		"another program":        {c + "MacOS/" + tSlug, "evil", "not_ours"},
		"a second program":       {c + "MacOS/other", "evil", "files"},
		"a library":              {c + "Frameworks/x.dylib", "evil", "files"},
		"something beside it":    {"Other.app/Contents/Info.plist", "x", "files"},
		"sources for a web app":  {"src/a.swift", "x", "files"},
		"environment":            {c + "Info.plist", tPlist(`<key>LSEnvironment</key><string>x</string>`), "files"},
		"another class":          {c + "Info.plist", tPlist(`<key>NSPrincipalClass</key><string>Evil</string>`), "files"},
		"a nested list":          {c + "Info.plist", tPlist(`<key>CFBundleName</key><dict></dict>`), "files"},
		"an id twice":            {c + "Info.plist", tPlist(`<key>CFBundleIdentifier</key><string>com.apple.finder</string>`), "files"},
		"an entity":              {c + "Info.plist", strings.Replace(tPlist(""), ">\n<plist", "[<!ENTITY a \"b\">]>\n<plist", 1), "files"},
		"no proper list":         {c + "Info.plist", "bplist00", "files"},
		"another app's identity": {c + "Resources/app/app.json", `{"id":"one.kriya.app.other"}`, "files"},
	} {
		m := playMac(t)
		m.files[x.file] = x.text
		if r := callApp(t, nil); r["code"] != x.code {
			t.Fatal(what, r)
		}
		if l, _ := os.ReadDir(m.apps); len(l) != 0 || m.did("codesign") || m.did("/usr/bin/open") {
			t.Fatal(what, l, m.ran)
		}
	}
	m := playMac(t)
	for _, n := range []string{"../x.app", "/x.app", ".x.app", ".app", "x", "a\nb.app", "a:b.app", "x\u202Eb.app"} {
		if r := callApp(t, map[string]any{"name": n}); r["code"] != "bad_request" {
			t.Fatal(n, r)
		}
	}
	for _, id := range []string{"com.apple.finder", "one.kriya.app.", "one.kriya.app.a/../b", "one.kriya.app.A"} {
		if r := callApp(t, map[string]any{"id": id}); r["code"] != "bad_request" {
			t.Fatal(id, r)
		}
	}
	if r := callApp(t, map[string]any{"action": "run"}); r["code"] != "bad_request" || len(m.ran) != 0 {
		t.Fatal(r, m.ran)
	}
	// The download is from the joined Kriya only.
	for _, p := range []string{"https://evil.example/x", "/api/x", "//evil/host/files/x"} {
		if err := macFetchReal(tConf, map[string]any{"path": p}, t.TempDir()); err == nil {
			t.Fatal(p)
		}
	}
}

func TestMacAppInterrupted(t *testing.T) {
	m := playMac(t)
	if r := callApp(t, nil); r["ok"] != true {
		t.Fatal(r)
	}
	m.files[tName+"/Contents/Resources/app/web/index.html"] = "v2"
	m.fail = errors.New("the connection was lost")
	if r := callApp(t, nil); r["ok"] != false {
		t.Fatal(r)
	}
	m.is(t, "<!doctype html>v1")
	m.fail = nil
	m.on["codesign"] = func(string, []string) res { return res{1, "no", ""} }
	if r := callApp(t, nil); r["code"] != "signing" {
		t.Fatal(r)
	}
	m.is(t, "<!doctype html>v1")
	// The Mac was switched off between the two moves: the old program comes back when the service starts.
	d := filepath.Join(m.apps, macStage+tSlug+".123")
	_ = os.MkdirAll(d, 0o700)
	_ = os.WriteFile(filepath.Join(d, "name"), []byte(tName), 0o600)
	_ = os.Rename(filepath.Join(m.apps, tName), filepath.Join(d, "before.app"))
	macHealAll()
	m.is(t, "<!doctype html>v1")
	// Switched off during the first build of an app: nothing is left.
	_ = os.RemoveAll(filepath.Join(m.apps, tName))
	_ = os.MkdirAll(filepath.Join(d, tName), 0o700)
	macHealAll()
	if l, _ := os.ReadDir(m.apps); len(l) != 0 {
		t.Fatal(l)
	}
}

// The server sends, beside the app, what the Mac itself keeps there during a build ("name" and "before.app"), and the Mac is
// switched off in the middle of the download: nothing of it may become a program at the next start.
func TestMacAppInterruptedDownload(t *testing.T) {
	m := playMac(t)
	m.files = map[string]string{
		"name":                                       tName,
		"before.app/Contents/Info.plist":             tPlist(""),
		"before.app/Contents/MacOS/" + tSlug:         "another program",
		"before.app/Contents/Resources/app/app.json": `{"id":"` + tID + `"}`,
	}
	fetch := macFetch
	macFetch = func(c *Config, a map[string]any, dest string) error {
		if err := fetch(c, a, dest); err != nil {
			return err
		}
		// Out of reach of the clean-up: what a Mac that is switched off now has when it starts again.
		l, _ := filepath.Glob(filepath.Join(m.apps, macStage+"*"))
		if len(l) != 1 {
			t.Fatal(l)
		}
		if err := os.Rename(l[0], filepath.Join(m.apps, macStage+tSlug+".off")); err != nil {
			t.Fatal(err)
		}
		return errors.New("switched off")
	}
	if r := callApp(t, nil); r["ok"] != false {
		t.Fatal(r)
	}
	macHealAll()
	if l, _ := os.ReadDir(m.apps); len(l) != 0 {
		t.Fatalf("an app nobody looked at is there: %v", l)
	}
}

// A Kriya Host killed during a Swift build leaves the compiler's folder: gone at the next start, nobody else's is touched.
func TestMacAppSwiftLeftovers(t *testing.T) {
	m := playMac(t)
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	if runtime.GOOS == "windows" {
		t.Setenv("TMP", tmp)
	}
	gone := exec.Command(os.Args[0], "-test.run=^$")
	if err := gone.Run(); err != nil {
		t.Fatal(err)
	}
	other := os.Getppid() // a process that runs: another Kriya Host on this Mac
	id := strconv.Itoa
	for _, d := range []string{id(gone.Process.Pid) + "-1", id(os.Getpid()) + "-2", id(other) + "-3", "mine-4", "5"} {
		if err := os.MkdirAll(filepath.Join(tmp, macWork+d, "0", "modules"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(tmp, macWork+id(gone.Process.Pid)+"-file"), nil, 0o600)
	macHealAll()
	left := []string{}
	l, _ := os.ReadDir(tmp)
	for _, e := range l {
		left = append(left, strings.TrimPrefix(e.Name(), macWork))
	}
	want := []string{id(gone.Process.Pid) + "-file", id(other) + "-3", "5", "mine-4"}
	sort.Strings(want)
	if strings.Join(left, " ") != strings.Join(want, " ") {
		t.Fatalf("left: %v, want %v", left, want)
	}
	// A build names its folder after this process, and takes it away when it ends.
	m.files[tName+"/Contents/MacOS/"+tSlug] = ""
	m.files["src/App.swift"] = "@main struct A {}"
	m.on["osascript"] = func(string, []string) res { return res{0, "button returned:Build it, gave up:false", ""} }
	seen := false
	m.on["xcrun"] = func(string, []string) res {
		now, _ := filepath.Glob(filepath.Join(tmp, macWork+id(os.Getpid())+"-*"))
		seen = len(now) == 1
		return res{1, "./App.swift:1:2: error: no", ""}
	}
	if r := callApp(t, map[string]any{"kind": "swift"}); r["code"] != "compile" || !seen {
		t.Fatal(r, seen)
	}
	if now, _ := os.ReadDir(tmp); len(now) != len(want) {
		t.Fatal(now)
	}
}

func TestMacAppSwift(t *testing.T) {
	m := playMac(t)
	m.files[tName+"/Contents/MacOS/"+tSlug] = ""
	m.files["src/App.swift"] = "@main struct A {}"
	m.files["src/Views/B.swift"] = "struct B {}"
	answer := res{1, "execution error: User canceled. (-128)", ""}
	m.on["osascript"] = func(_ string, args []string) res {
		if args[1] != askScript || !strings.Contains(args[2], "kriya.example:8810") || !strings.Contains(args[2], "“Tea timer”") {
			t.Fatal(args)
		}
		return answer
	}
	m.on["xcrun"] = func(dir string, args []string) res {
		s := strings.Join(args, " ")
		if !strings.HasPrefix(s, "--sdk macosx swiftc -target ") || !strings.Contains(s, "-apple-macos14.0 -swift-version 5 -module-name KriyaApp -parse-as-library -O") || !strings.HasSuffix(s, " ./App.swift ./Views/B.swift") || filepath.Base(dir) != "src" {
			t.Fatal(s, dir)
		}
		for i, a := range args {
			if a == "-o" {
				_ = os.WriteFile(args[i+1], []byte("compiled"), 0o755)
			}
		}
		return res{}
	}
	sw := map[string]any{"kind": "swift"}
	// No yes, nothing happens: not even the download.
	if r := callApp(t, sw); r["code"] != "refused" || m.did("xcrun --sdk") {
		t.Fatal(r, m.ran)
	}
	answer = res{0, "button returned:, gave up:true", ""}
	if r := callApp(t, sw); r["code"] != "no_answer" {
		t.Fatal(r)
	}
	if l, _ := os.ReadDir(m.apps); len(l) != 0 {
		t.Fatal(l)
	}
	answer = res{0, "button returned:Build it, gave up:false", ""}
	if r := callApp(t, sw); r["ok"] != true {
		t.Fatal(r)
	}
	if b, _ := os.ReadFile(filepath.Join(m.apps, tName, "Contents", "MacOS", tSlug)); string(b) != "compiled" {
		t.Fatal(string(b))
	}
	// A change of the same app does not ask again; a mistake in it leaves the program as it was.
	m.ran = nil
	m.on["xcrun"] = func(string, []string) res { return res{1, "./App.swift:1:2: error: no", ""} }
	if r := callApp(t, sw); r["code"] != "compile" || r["error"] != "./App.swift:1:2: error: no" || m.did("osascript") {
		t.Fatal(r, m.ran)
	}
	m.is(t, "<!doctype html>v1")
	macExists, macSwift.at = func(string) bool { return false }, time.Time{}
	if r := callApp(t, sw); r["code"] != "no_swift" {
		t.Fatal(r)
	}
	if k := macAppCaps(tConf); k["swift"] != "none" || k["only"] != true || k["v"] != 1 || k["shell"] != true {
		t.Fatal(k)
	}
}

func TestAppsOnly(t *testing.T) {
	playMac(t)
	for _, op := range []string{"start", "task", "tmux", "desktop", "desktop_setup", "phonebridge", "syncin", "syncout", "prepare", "jobkill", "engine", "harness", "signin", "gortex", "clicker", "leftovers", "limits", "worker.transcript", "tsserve", "pane", "jobstate", "nope"} {
		if _, err := dispatch(tConf, op, json.RawMessage(`{}`)); !errors.Is(err, errAppsOnly) {
			t.Errorf("%s: %v", op, err)
		}
	}
	k := capabilities(tConf)
	if len(k.Jobs) != 0 || k.Apps["only"] != true || len(k.Engines) != 0 || k.Guard != nil || k.Disk != nil {
		t.Fatalf("%+v", k)
	}
	macOS = "linux"
	if k := capabilities(tConf); k.Apps != nil {
		t.Fatal(k.Apps)
	}
	if r := callApp(t, nil); r["code"] != "ERR" {
		t.Fatal(r)
	}
}

func TestSayHere(t *testing.T) {
	got := ""
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b map[string]string
		_ = json.NewDecoder(r.Body).Decode(&b)
		got = r.Method + r.URL.Path + " " + r.Header.Get("Authorization") + " " + b["secret"]
		if b["secret"] == "no" {
			w.WriteHeader(403)
		}
	}))
	defer s.Close()
	c := &Config{URL: s.URL, Key: "kh_k"}
	if err := sayHere(c, "abc"); err != nil || got != "POST/host/here Bearer kh_k abc" {
		t.Fatal(err, got)
	}
	if sayHere(c, "no") == nil {
		t.Fatal("refused is no yes")
	}
	if reHere.MatchString("--help") || !reHere.MatchString(strings.Repeat("a", 43)) {
		t.Fatal("the secret's form")
	}
}
