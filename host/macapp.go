package main

// REMOTENATIVE1: an app somebody made in Kriya ("Add New App" > On this MacBook), put on this Mac. Kriya runs elsewhere
// and sends the laid-out .app (server/osshellpack.ts) and, for an app in Swift, its sources. Everything that counts is
// decided here, not by the server:
//   - the call has three fixed actions (put, open, has); no command, path or address comes with it
//   - only ~/Applications, only a name that is free or already this app's (its id), swapped in with one move
//   - every file is looked at. An app from web pages must be the pinned ready-made program, byte for byte
//   - Swift is machine code of its own: this Mac asks its user once per app before it is compiled the first time
//   - signed here with Apple's codesign, without an account; no administrator rights
// A machine joined with --apps-only (the one-button setup) answers this call and nothing else that does anything.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// macAppProto: what the server may expect of this call.
const macAppProto = 1

// macShells: the ready-made Mac window, the same pins as server/osshellparts.ts PINS (test/osnewapp-mac-link.test.ts
// compares them). An architecture that is not here has none.
var macShells = map[string]string{
	"arm64": "5bf2809ec837cf6ca63093c00469e5972ac424dd6a42459f7ce45668a3a089db",
}

const macAppMax = 400 << 20

var (
	reMacAppID  = regexp.MustCompile(`^one\.kriya\.app\.([a-z](?:[a-z0-9-]{0,58}[a-z0-9])?)$`)
	reHere      = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	macAppLock  sync.Mutex
	errAppsOnly = errors.New("this computer is set up for apps only: it runs no jobs, desktop or phone calls")
	// Tests play the Mac with these.
	macOS      = runtime.GOOS
	macExists  = func(p string) bool { st, err := os.Stat(p); return err == nil && !st.IsDir() }
	macRun     = macRunReal
	macFetch   = macFetchReal
	macAppsDir = func() string { return filepath.Join(home(), "Applications") }
)

func appsOnly(c *Config) bool { return c != nil && c.AppsOnly }

func appsOnlyAllows(op string) bool { return op == "health" || op == "ping" || op == "app" }

// macErr: a reason the server turns into words (server/osnewappmac.ts).
type macErr struct{ Code, Text string }

func (e *macErr) Error() string { return e.Code + ": " + e.Text }
func macBad(code, f string, a ...any) error {
	return &macErr{code, fmt.Sprintf(f, a...)}
}

func macRunReal(timeout time.Duration, dir string, env []string, name string, args ...string) res {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir, cmd.Env = dir, env
	cmd.WaitDelay = 5 * time.Second
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	err := cmd.Run()
	if ctx.Err() != nil {
		return res{124, out.String(), "timeout"}
	}
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			return res{ee.ExitCode(), out.String(), ""}
		}
		return res{127, out.String(), err.Error()}
	}
	return res{0, out.String(), ""}
}

func macEnv() []string {
	return []string{"HOME=" + home(), "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "LANG=en_US.UTF-8"}
}

func macFetchReal(c *Config, a map[string]any, dest string) error {
	u, err := transferURL(c, a)
	if err != nil {
		return err
	}
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Key)
	resp, err := httpClient(30 * time.Minute).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("download: HTTP %d", resp.StatusCode)
	}
	got, err := untar(resp.Body, dest, macAppMax)
	if err != nil {
		return err
	}
	if len(got.Skipped) > 0 {
		return macBad("files", "%s can't be in an app", got.Skipped[0])
	}
	return nil
}

// ---------------------------------------------------------------- what this Mac can do

var macSwift struct {
	sync.Mutex
	at    time.Time
	dirs  []string
	major int
}

func swiftcIn(dev string) bool {
	return macExists(filepath.Join(dev, "Toolchains", "XcodeDefault.xctoolchain", "usr", "bin", "swiftc")) || macExists(filepath.Join(dev, "usr", "bin", "swiftc"))
}

// macSwiftHere: Apple's developer folders with a Swift compiler (the chosen one first), and the macOS version. Only
// looked for as files: Apple's stubs in /usr/bin would open its installer.
func macSwiftHere() ([]string, int) {
	macSwift.Lock()
	defer macSwift.Unlock()
	if time.Since(macSwift.at) < 20*time.Second {
		return macSwift.dirs, macSwift.major
	}
	chosen := strings.TrimSpace(macRun(10*time.Second, "/", macEnv(), "/usr/bin/xcode-select", "-p").Stdout)
	dirs := []string{}
	for _, d := range []string{chosen, "/Applications/Xcode.app/Contents/Developer", "/Library/Developer/CommandLineTools"} {
		if filepath.IsAbs(d) && !strings.ContainsAny(d, "\n\r") && swiftcIn(d) && !has(dirs, d) {
			dirs = append(dirs, d)
		}
	}
	v := strings.TrimSpace(macRun(10*time.Second, "/", macEnv(), "/usr/bin/sw_vers", "-productVersion").Stdout)
	major, _ := strconv.Atoi(strings.SplitN(v, ".", 2)[0])
	macSwift.at, macSwift.dirs, macSwift.major = time.Now(), dirs, major
	return dirs, major
}

func has(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

func swiftMinimum(major int) string { return strconv.Itoa(min(14, major)) + ".0" }

// macAppCaps: nil where no such app can be put.
func macAppCaps(c *Config) map[string]any {
	if macOS != "darwin" {
		return nil
	}
	dirs, major := macSwiftHere()
	swift := "ready"
	if major < 12 {
		swift = "old"
	} else if len(dirs) == 0 {
		swift = "none"
	}
	return map[string]any{"v": macAppProto, "only": appsOnly(c), "shell": macShells[runtime.GOARCH] != "", "swift": swift, "minimum": swiftMinimum(major)}
}

// ---------------------------------------------------------------- the call

func opMacApp(c *Config, a map[string]any) (any, error) {
	if macOS != "darwin" {
		return nil, errors.New("apps of this kind are for a Mac")
	}
	out, err := macApp(c, a)
	var m *macErr
	if errors.As(err, &m) {
		return map[string]any{"ok": false, "code": m.Code, "error": m.Text}, nil
	}
	return out, err
}

func macApp(c *Config, a map[string]any) (any, error) {
	id, name := sArg(a, "id"), sArg(a, "name")
	m := reMacAppID.FindStringSubmatch(id)
	if m == nil {
		return nil, macBad("bad_request", "not an app's id")
	}
	if !goodBundleName(name) {
		return nil, macBad("bad_request", "not an app's name")
	}
	target := filepath.Join(macAppsDir(), name)
	switch sArg(a, "action") {
	case "has":
		return map[string]any{"ok": true, "there": macMine(target, id)}, nil
	case "open":
		if !macMine(target, id) {
			return nil, macBad("gone", "the app was moved or deleted")
		}
		return map[string]any{"ok": true}, macOpen(target)
	case "put":
		macAppLock.Lock()
		defer macAppLock.Unlock()
		return macPut(c, a, id, m[1], name, target)
	}
	return nil, macBad("bad_request", "unknown action")
}

func macOpen(target string) error {
	if r := macRun(30*time.Second, "/", macEnv(), "/usr/bin/open", target); r.Code != 0 {
		return macBad("open", "%s", firstNonEmpty(strings.TrimSpace(r.Stdout), r.Stderr, "it did not open"))
	}
	return nil
}

// goodBundleName: "My app.app", one visible name inside a folder.
func goodBundleName(s string) bool {
	if !utf8.ValidString(s) || len(s) > 200 || !strings.HasSuffix(s, ".app") || len(s) == 4 || strings.HasPrefix(s, ".") || strings.ContainsAny(s, `/\:`) {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return false
		}
	}
	return true
}

// macOwner: whose program stands there: its id, or "" when it is not one of Kriya's (a link is none either).
func macOwner(target string) (string, bool) {
	st, err := os.Lstat(target)
	if err != nil {
		return "", !errors.Is(err, os.ErrNotExist)
	}
	if !st.IsDir() {
		return "", true
	}
	b, err := os.ReadFile(filepath.Join(target, "Contents", "Resources", "app", "app.json"))
	var j struct {
		ID string `json:"id"`
	}
	if err != nil || json.Unmarshal(b, &j) != nil {
		return "", true
	}
	return j.ID, true
}

const macStage = ".kriya-app-"

// macWork: the compiler's folder in the temp folder, kriya-swift-PID-…: 62 MB that a service killed during a build leaves there.
const macWork = "kriya-swift-"

// macHeal: what a build that was cut off left behind. Its old program goes back if it had been moved away already.
func macHeal(dir, slug, target string) {
	l, _ := filepath.Glob(filepath.Join(dir, macStage+slug+".*"))
	for _, d := range l {
		if _, err := os.Lstat(target); errors.Is(err, os.ErrNotExist) {
			if who, there := macOwner(filepath.Join(d, "before.app")); there && who == "one.kriya.app."+slug {
				_ = os.Rename(filepath.Join(d, "before.app"), target)
			}
		}
		_ = os.RemoveAll(d)
	}
}

// macHealWork: compiler folders whose Kriya Host is gone. Another Kriya Host on this Mac may be building in its own right now.
// With macAppLock held, so none is this process's: one with its number is from before the Mac was restarted.
func macHealWork() {
	l, _ := filepath.Glob(filepath.Join(os.TempDir(), macWork+"*-*"))
	for _, d := range l {
		n, _, _ := strings.Cut(strings.TrimPrefix(filepath.Base(d), macWork), "-")
		pid, err := strconv.Atoi(n)
		fi, serr := os.Lstat(d)
		if err != nil || pid <= 0 || serr != nil || !fi.IsDir() || (pid != os.Getpid() && pidRunning(pid)) {
			continue
		}
		_ = os.RemoveAll(d)
	}
}

// macHealAll: at the start of the service, for every app.
func macHealAll() {
	if macOS != "darwin" {
		return
	}
	macAppLock.Lock()
	defer macAppLock.Unlock()
	macHealWork()
	l, _ := filepath.Glob(filepath.Join(macAppsDir(), macStage+"*"))
	for _, d := range l {
		slug, _, _ := strings.Cut(strings.TrimPrefix(filepath.Base(d), macStage), ".")
		id := "one.kriya.app." + slug
		if !reMacAppID.MatchString(id) {
			continue
		}
		name, _ := os.ReadFile(filepath.Join(d, "name"))
		if !goodBundleName(string(name)) {
			_ = os.RemoveAll(d)
			continue
		}
		macHeal(macAppsDir(), slug, filepath.Join(macAppsDir(), string(name)))
	}
}

func macPut(c *Config, a map[string]any, id, slug, name, target string) (any, error) {
	kind := sArg(a, "kind")
	if kind != "web" && kind != "swift" {
		return nil, macBad("bad_request", "unknown kind")
	}
	dirs, major := []string(nil), 0
	if kind == "web" {
		if macShells[runtime.GOARCH] == "" {
			return nil, macBad("no_shell", "no ready-made program for this Mac")
		}
	} else if dirs, major = macSwiftHere(); major < 12 {
		return nil, macBad("swift_old", "macOS is too old")
	} else if len(dirs) == 0 {
		return nil, macBad("no_swift", "Apple's tools are not here")
	}
	apps := macAppsDir()
	if err := os.MkdirAll(apps, 0o755); err != nil {
		return nil, macBad("no_write", "%v", err)
	}
	macHeal(apps, slug, target)
	_, there := macOwner(target)
	if there && !macMine(target, id) {
		return nil, macBad("name_taken", "another program has this name")
	}
	if kind == "swift" {
		if err := macAsk(c, id, strings.TrimSuffix(name, ".app")); err != nil {
			return nil, err
		}
	}
	// Beside its place, so that one move brings it there. Hidden, and removed whatever happens.
	stage, err := os.MkdirTemp(apps, macStage+slug+".")
	if err != nil {
		return nil, macBad("no_write", "%v", err)
	}
	defer os.RemoveAll(stage)
	// What the server sends has a folder of its own: beside it stand "name" and "before.app", which macHeal trusts after a
	// build that was cut off. Were they to come from the server, an app nobody looked at could get into Applications.
	sent := filepath.Join(stage, "sent")
	if err := os.Mkdir(sent, 0o700); err != nil {
		return nil, macBad("no_write", "%v", err)
	}
	if err := macFetch(c, a, sent); err != nil {
		return nil, err
	}
	bundle := filepath.Join(sent, name)
	if err := macCheck(sent, bundle, id, slug, kind); err != nil {
		return nil, err
	}
	exe := filepath.Join(bundle, "Contents", "MacOS", slug)
	if kind == "swift" {
		if err := macCompile(sent, exe, dirs, major); err != nil {
			return nil, err
		}
	}
	if err := os.Chmod(exe, 0o755); err != nil {
		return nil, err
	}
	for _, args := range [][]string{{"--force", "--sign", "-", "--timestamp=none", "--identifier", id, bundle}, {"--verify", "--strict", bundle}} {
		if r := macRun(2*time.Minute, "/", macEnv(), "/usr/bin/codesign", args...); r.Code != 0 {
			return nil, macBad("signing", "%.300s", firstNonEmpty(strings.TrimSpace(r.Stdout), r.Stderr))
		}
	}
	// Looked at again: compiling takes minutes, and somebody may have put a program there meanwhile.
	if _, there = macOwner(target); there && !macMine(target, id) {
		return nil, macBad("name_taken", "another program has this name")
	}
	if k := macKnown(); !k.Made[id] {
		k.Made[id] = true
		if err := k.save(); err != nil {
			return nil, macBad("no_write", "%v", err)
		}
	}
	before := filepath.Join(stage, "before.app")
	if there {
		if err := os.WriteFile(filepath.Join(stage, "name"), []byte(name), 0o600); err != nil {
			return nil, macBad("no_write", "%v", err)
		}
		if err := os.Rename(target, before); err != nil {
			return nil, macBad("running", "%v", err)
		}
	}
	if err := os.Rename(bundle, target); err != nil {
		if there {
			_ = os.Rename(before, target)
		}
		return nil, err
	}
	out := map[string]any{"ok": true}
	if a["open"] == true {
		if err := macOpen(target); err != nil {
			out["note"] = "open" // it is there; only the start did not work
		}
	}
	return out, nil
}

// ---------------------------------------------------------------- every file is looked at

func macCheck(stage, bundle, id, slug, kind string) error {
	exe := filepath.Join("Contents", "MacOS", slug)
	seen := map[string]bool{}
	err := filepath.Walk(stage, func(p string, fi os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if p == stage || p == bundle {
			if !fi.IsDir() {
				return macBad("files", "not an app")
			}
			return nil
		}
		if rel, err := filepath.Rel(bundle, p); err == nil && !strings.HasPrefix(rel, "..") {
			if fi.IsDir() {
				if rel == "Contents" || rel == filepath.Join("Contents", "MacOS") || rel == filepath.Join("Contents", "Resources") || strings.HasPrefix(rel, filepath.Join("Contents", "Resources")+string(filepath.Separator)) {
					return nil
				}
				return macBad("files", "%s has no place in an app", rel)
			}
			if !fi.Mode().IsRegular() {
				return macBad("files", "%s is not a plain file", rel)
			}
			if rel != exe && rel != filepath.Join("Contents", "Info.plist") && rel != filepath.Join("Contents", "PkgInfo") && !strings.HasPrefix(rel, filepath.Join("Contents", "Resources")+string(filepath.Separator)) {
				return macBad("files", "%s has no place in an app", rel)
			}
			seen[rel] = true
			return os.Chmod(p, 0o644) // nothing but the program itself can be started
		}
		rel, _ := filepath.Rel(stage, p)
		if kind == "swift" && (rel == "src" || strings.HasPrefix(rel, "src"+string(filepath.Separator))) && (fi.IsDir() || fi.Mode().IsRegular()) {
			return nil
		}
		return macBad("files", "%s does not belong to the app", rel)
	})
	if err != nil {
		return err
	}
	for _, f := range []string{exe, filepath.Join("Contents", "Info.plist"), filepath.Join("Contents", "Resources", "app", "app.json")} {
		if !seen[f] {
			return macBad("files", "%s is missing", f)
		}
	}
	if who, _ := macOwner(bundle); who != id {
		return macBad("files", "the app's own id is another one")
	}
	plist, err := os.ReadFile(filepath.Join(bundle, "Contents", "Info.plist"))
	if err != nil {
		return err
	}
	if err := checkPlist(plist, id, slug, kind); err != nil {
		return err
	}
	if kind == "web" {
		b, err := os.ReadFile(filepath.Join(bundle, exe))
		if err != nil {
			return err
		}
		if sum := sha256.Sum256(b); hex.EncodeToString(sum[:]) != macShells[runtime.GOARCH] {
			return macBad("not_ours", "the program is not Kriya's ready-made one")
		}
	}
	return nil
}

var rePrivacyKey = regexp.MustCompile(`^NS[A-Za-z]{3,60}UsageDescription$`)
var plistKeys = map[string]bool{"CFBundleDevelopmentRegion": true, "CFBundleDisplayName": true, "CFBundleExecutable": true, "CFBundleIconFile": true, "CFBundleIdentifier": true,
	"CFBundleInfoDictionaryVersion": true, "CFBundleName": true, "CFBundlePackageType": true, "CFBundleShortVersionString": true, "CFBundleVersion": true, "LSMinimumSystemVersion": true, "NSHighResolutionCapable": true}

// checkPlist: only the keys osshellpack.ts writes. Others can change which code runs (LSEnvironment with DYLD_…, NSPrincipalClass).
func checkPlist(b []byte, id, slug, kind string) error {
	bad := macBad("files", "Info.plist is not as Kriya makes it")
	d := xml.NewDecoder(bytes.NewReader(b))
	got := map[string]string{}
	key, depth := "", 0
	for {
		t, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return bad
		}
		switch x := t.(type) {
		case xml.Directive:
			if bytes.ContainsAny(x, "[]") {
				return bad
			}
		case xml.StartElement:
			n := x.Name.Local
			switch {
			case depth == 0 && n == "plist", depth == 1 && n == "dict":
				depth++
			case depth == 2 && (n == "key" || n == "string" || n == "true"):
				var s string
				if d.DecodeElement(&s, &x) != nil {
					return bad
				}
				if n == "key" {
					if key != "" {
						return bad
					}
					key = s
					continue
				}
				if _, twice := got[key]; key == "" || twice {
					return bad
				}
				got[key], key = s, ""
			default:
				return bad
			}
		case xml.EndElement:
			depth--
		case xml.CharData:
			if len(bytes.TrimSpace(x)) > 0 {
				return bad
			}
		}
	}
	for k, v := range got {
		web := k == "NSMicrophoneUsageDescription" || k == "NSAudioCaptureUsageDescription"
		if !plistKeys[k] && !web && !(kind == "swift" && (rePrivacyKey.MatchString(k) || k == "NSPrincipalClass" && v == "NSApplication")) {
			return bad
		}
	}
	if key != "" || got["CFBundleExecutable"] != slug || got["CFBundleIdentifier"] != id || got["CFBundlePackageType"] != "APPL" {
		return bad
	}
	return nil
}

// ---------------------------------------------------------------- Swift

// macCompile: the same compiler call as server/osswift.ts compileSwift, made up here: the server sends files only.
func macCompile(stage, exe string, dirs []string, major int) error {
	src := filepath.Join(stage, "src")
	files := []string{}
	library := true
	err := filepath.Walk(src, func(p string, fi os.FileInfo, err error) error {
		if err != nil || fi.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		if !strings.HasSuffix(strings.ToLower(rel), ".swift") {
			return macBad("files", "%s is not a Swift file", rel)
		}
		if filepath.Base(rel) == "main.swift" {
			library = false
		}
		files = append(files, "./"+filepath.ToSlash(rel))
		return nil
	})
	if err != nil {
		return err
	}
	if len(files) == 0 {
		return macBad("files", "no Swift files")
	}
	sort.Strings(files)
	arch := "x86_64"
	if runtime.GOARCH == "arm64" {
		arch = "arm64"
	}
	work, err := os.MkdirTemp("", macWork+strconv.Itoa(os.Getpid())+"-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	last := ""
	for n, dev := range dirs {
		tmp := filepath.Join(work, strconv.Itoa(n))
		if err := os.MkdirAll(tmp, 0o700); err != nil {
			return err
		}
		out := filepath.Join(tmp, "program")
		args := []string{"--sdk", "macosx", "swiftc", "-target", arch + "-apple-macos" + swiftMinimum(major), "-swift-version", "5", "-module-name", "KriyaApp"}
		if library {
			args = append(args, "-parse-as-library")
		}
		args = append(append(args, "-O", "-module-cache-path", filepath.Join(tmp, "modules"), "-o", out), files...)
		r := macRun(5*time.Minute, src, []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin", "HOME=" + tmp, "TMPDIR=" + tmp, "LANG=en_US.UTF-8", "DEVELOPER_DIR=" + dev}, "/usr/bin/xcrun", args...)
		if r.Code == 124 {
			return macBad("late", "compiling took longer than 5 minutes")
		}
		b, rerr := os.ReadFile(out)
		if r.Code == 0 && rerr == nil {
			return os.WriteFile(exe, b, 0o755)
		}
		last = firstNonEmpty(strings.TrimSpace(r.Stdout), r.Stderr, "the compiler stopped")
		if !toolsFault.MatchString(last) {
			break
		}
	}
	if len(last) > 200_000 {
		last = last[:200_000]
	}
	return macBad("compile", "%s", last)
}

// toolsFault: another copy of Apple's tools may do it (osswift.ts TOOLS_FAULT, which decides what people are told).
var toolsFault = regexp.MustCompile(`(?i)xcrun: error|xcodebuild: error|xcode-select: error|license agreements?|failed to build module|could not build (?:Objective-C )?module|unable to load standard library|SDK (?:is|does) not support`)

// The question of this Mac. The texts are arguments of the script, never part of it.
const askScript = `on run argv
display dialog (item 1 of argv) with title "Kriya" buttons {"Don’t build it", "Build it"} default button 2 cancel button 1 with icon note giving up after 600
end run`

// known: what this Mac remembers, for the one Kriya this folder is joined to. Made: the apps that came from it: another
// Kriya's app, or one made on this Mac itself, can have the same id and is not replaced.
type known struct {
	Swift map[string]bool `json:"swift"`
	Made  map[string]bool `json:"made"`
}

func knownFile() string { return filepath.Join(baseDir(), "apps.json") }
func macKnown() *known {
	k := &known{}
	if b, err := os.ReadFile(knownFile()); err == nil {
		_ = json.Unmarshal(b, k)
	}
	if k.Swift == nil {
		k.Swift = map[string]bool{}
	}
	if k.Made == nil {
		k.Made = map[string]bool{}
	}
	return k
}
func (k *known) save() error {
	b, _ := json.Marshal(k)
	return writeFileAtomic(knownFile(), b)
}

// macMine: the app that stands there came from this Kriya.
func macMine(target, id string) bool {
	who, there := macOwner(target)
	return there && who == id && macKnown().Made[id]
}

// macAsk: may this app in Swift be built here? Asked once per app; the yes is kept on this Mac.
func macAsk(c *Config, id, name string) error {
	k := macKnown()
	if k.Swift[id] {
		return nil
	}
	host := c.URL
	if u, err := url.Parse(c.URL); err == nil && u.Host != "" {
		host = u.Host
	}
	text := fmt.Sprintf("Kriya on %s wants to build “%s” on this Mac.\n\nIt is a Swift app: it can do what any program on this Mac can do. Build it only if you asked for it.", host, name)
	r := macRun(11*time.Minute, "/", macEnv(), "/usr/bin/osascript", "-e", askScript, text)
	if r.Code != 0 || !strings.Contains(r.Stdout, "button returned:Build it") {
		if strings.Contains(r.Stdout, "gave up:true") || r.Code == 124 {
			return macBad("no_answer", "nobody answered")
		}
		if r.Code != 0 && !strings.Contains(r.Stdout, "-128") {
			return macBad("no_answer", "the question could not be shown: %.200s", firstNonEmpty(r.Stdout, r.Stderr))
		}
		return macBad("refused", "the answer was no")
	}
	k.Swift[id] = true
	return k.save()
}

// ---------------------------------------------------------------- "this is the Mac the page is on"

// cmdHere: kriya-host here SECRET. Kriya's page gave the secret to Kriya's own program on this computer, which runs this;
// sent with this computer's key it tells Kriya which joined computer the page is on. It says nothing else.
func cmdHere(args []string) {
	if len(args) != 1 || !reHere.MatchString(args[0]) {
		fail("here needs the page's secret")
	}
	c, err := loadConfig()
	if err != nil || c.Key == "" || c.Revoked {
		fail("not joined")
	}
	if err := sayHere(c, args[0]); err != nil {
		fail("%v", err)
	}
	fmt.Println("ok")
}

func sayHere(c *Config, secret string) error {
	b, _ := json.Marshal(map[string]string{"secret": secret})
	req, err := http.NewRequest("POST", c.URL+"/host/here", bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := httpClient(10 * time.Second).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}
