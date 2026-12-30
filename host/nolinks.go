package main

// NAT-HOST4 · On Windows no link in a job's state folder (the same class as NAT-WIN4 in Kriya One, server/nolinks.ts).
//
// kriya-win-guard starts an engine under a restricted token in a Job Object; Windows will not let such a process
// traverse a mount point (junction) made by a less-trusted creator: ERROR_UNTRUSTED_MOUNT_POINT (448, "The path cannot
// be traversed because it contains an untrusted mount point"); symlinks are reparse points too (and need Developer
// Mode or an administrator to make). opEngine linked Codex's auth.json and every entry of the real HOME into an agy
// job's HOME, which is why engine jobs were refused on Windows outright. With engineNoLinks the job's HOME gets copies
// of the few files an engine needs (Codex: auth.json; agy: the top-level files of ~/.gemini/antigravity-cli but a
// run's csrf token, ~/.gemini/settings.json, ~/.gitconfig), and after the turn a sign-in the engine refreshed goes back
// (only while the real file is there: a sign-out is never undone), and the job's copy is removed (WIN9). findLinks is the invariant the tests check.

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
)

// engineNoLinks: no link in a job's state folder (Windows); a variable so the tests run the Windows way anywhere.
var engineNoLinks = runtime.GOOS == "windows"

// fileCopy: a file copied into a job (Copy) from where it lives (Real); a newer copy goes back after the turn.
type fileCopy struct {
	Real string `json:"real"`
	Copy string `json:"copy"`
	// New: the copy goes back only while there is no real file yet (agy's installation_id first made in a job).
	New bool `json:"new,omitempty"`
}

// syncCopiesBack: after a turn, what the engine changed in its copies goes back (syncFileBack; New: copyFileIn).
func syncCopiesBack(cs []fileCopy) {
	for _, c := range cs {
		if !c.New {
			syncFileBack(c.Copy, c.Real)
		} else if _, err := os.Stat(c.Real); os.IsNotExist(err) {
			copyFileIn(c.Copy, c.Real)
		}
	}
}

// findLinks: every symlink or junction at or under dir (at most depth folders down), never following one.
func findLinks(dir string, depth int) []string {
	st, err := os.Lstat(dir)
	if err != nil {
		return nil
	}
	if isLinkMode(st.Mode()) {
		return []string{dir}
	}
	if !st.IsDir() || depth < 1 {
		return nil
	}
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range ents {
		p := filepath.Join(dir, e.Name())
		if isLinkMode(e.Type()) {
			out = append(out, p)
		} else if e.IsDir() {
			out = append(out, findLinks(p, depth-1)...)
		}
	}
	return out
}

// isLinkMode: a symlink, or a Windows junction / other reparse point Go reports as irregular.
func isLinkMode(m fs.FileMode) bool { return m&os.ModeSymlink != 0 || m&os.ModeIrregular != 0 }

// removeLinks: remove every link at or under dir (the link itself, never what it points at); the paths removed.
func removeLinks(dir string, depth int) []string {
	var out []string
	for _, p := range findLinks(dir, depth) {
		if os.Remove(p) == nil {
			out = append(out, p)
		}
	}
	return out
}

// copyFileIn: a regular file over dst (tmp + rename, src's mtime kept) unless it has the same bytes; true when copied.
func copyFileIn(src, dst string) bool {
	st, err := os.Stat(src)
	if err != nil || !st.Mode().IsRegular() {
		return false
	}
	if l, err := os.Lstat(dst); err == nil && isLinkMode(l.Mode()) {
		_ = os.Remove(dst)
	}
	b, err := os.ReadFile(src)
	if err != nil {
		return false
	}
	if cur, err := os.ReadFile(dst); err == nil && bytes.Equal(cur, b) {
		return false
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return false
	}
	tmp := dst + ".kriya-tmp-" + strconv.Itoa(os.Getpid())
	if os.WriteFile(tmp, b, 0o600) != nil {
		return false
	}
	_ = os.Chtimes(tmp, st.ModTime(), st.ModTime())
	if os.Rename(tmp, dst) != nil {
		_ = os.Remove(tmp)
		return false
	}
	return true
}

// syncFileBack: a copy the engine changed goes back to the real file: only while the real one exists (a sign-out
// meanwhile is not undone), its bytes differ and the copy is the newer one. True when copied back.
func syncFileBack(copyPath, real string) bool {
	c, err := os.Lstat(copyPath)
	if err != nil || !c.Mode().IsRegular() || c.Size() == 0 {
		return false
	}
	r, err := os.Lstat(real)
	if err != nil || !r.Mode().IsRegular() || !c.ModTime().After(r.ModTime()) {
		return false
	}
	cb, err1 := os.ReadFile(copyPath)
	rb, err2 := os.ReadFile(real)
	if err1 != nil || err2 != nil || bytes.Equal(cb, rb) {
		return false
	}
	tmp := real + ".kriya-tmp-" + strconv.Itoa(os.Getpid())
	if os.WriteFile(tmp, cb, 0o600) != nil {
		return false
	}
	_ = os.Chtimes(tmp, c.ModTime(), c.ModTime())
	if os.Rename(tmp, real) != nil {
		_ = os.Remove(tmp)
		return false
	}
	return true
}

var (
	reAgyCopied = regexp.MustCompile(`(?i)csrf|\.(lock|pid|tmp)$|\.kriya-tmp-`)
	reAgyToken  = regexp.MustCompile(`(?i)oauth-token$`)
	reCsrf      = regexp.MustCompile(`(?i)csrf`)
)

// agyTokenFile: agy's file sign-in (server/agyproto.ts isAgyTokenFile).
func agyTokenFile(n string) bool { return reAgyToken.MatchString(n) && !reCsrf.MatchString(n) }

const agyCopyMax = 1 << 20

// copyAgyHome (server/agy.ts copyAgyHome): what agy needs from the real HOME, as copies in the job's HOME h; the
// copies whose newer version goes back after the turn.
func copyAgyHome(real, h string) []fileCopy {
	removeLinks(h, 3) // links an earlier build left: gone, never followed
	realAuth := filepath.Join(real, ".gemini", "antigravity-cli")
	auth := filepath.Join(h, ".gemini", "antigravity-cli")
	for _, d := range []string{filepath.Join(h, ".gemini", "config"), auth, realAuth} {
		_ = os.MkdirAll(d, 0o700)
	}
	var back []fileCopy
	ents, _ := os.ReadDir(realAuth)
	for _, e := range ents {
		n := e.Name()
		if !e.Type().IsRegular() || reAgyCopied.MatchString(n) {
			continue
		}
		src := filepath.Join(realAuth, n)
		if st, err := os.Stat(src); err != nil || st.Size() > agyCopyMax {
			continue
		}
		if agyTokenFile(n) {
			syncFileBack(filepath.Join(auth, n), src) // refreshed in a turn that was cut off
		}
		copyFileIn(src, filepath.Join(auth, n))
		if agyTokenFile(n) {
			back = append(back, fileCopy{Real: src, Copy: filepath.Join(auth, n)})
		}
	}
	// Signed out (or the file moved): no copy keeps the job signed in.
	mine, _ := os.ReadDir(auth)
	for _, e := range mine {
		if agyTokenFile(e.Name()) {
			if _, err := os.Stat(filepath.Join(realAuth, e.Name())); err != nil {
				_ = os.Remove(filepath.Join(auth, e.Name()))
			}
		}
	}
	back = append(back, fileCopy{Real: filepath.Join(realAuth, "installation_id"), Copy: filepath.Join(auth, "installation_id"), New: true})
	copyFileIn(filepath.Join(real, ".gemini", "settings.json"), filepath.Join(h, ".gemini", "settings.json"))
	copyFileIn(filepath.Join(real, ".gitconfig"), filepath.Join(h, ".gitconfig"))
	return back
}

// dropCopies: after the turn no sign-in stays in the job, only where it lives. One case is kept: a refreshed copy that
// could not be written back is the only good sign-in; the next turn's keepRefreshed tries again.
func dropCopies(cs []fileCopy) {
	for _, c := range cs {
		if c.New {
			continue // no sign-in
		}
		cp, err1 := os.Lstat(c.Copy)
		r, err2 := os.Lstat(c.Real)
		if err1 != nil {
			continue
		}
		if err2 == nil && cp.Mode().IsRegular() && cp.Size() > 0 && cp.ModTime().After(r.ModTime()) {
			a, errA := os.ReadFile(c.Copy)
			b, errB := os.ReadFile(c.Real)
			if errA != nil || errB != nil || !bytes.Equal(a, b) {
				continue
			}
		}
		_ = os.Remove(c.Copy)
	}
}

// signInFolderOK: Windows protects a file by the folder it is in. In the user's own folder only that user (and the
// PC's administrators) can read it; elsewhere others may, so no sign-in is copied there.
func signInFolderOK(dir string) error {
	if !within(filepath.Clean(dir), filepath.Clean(home())) {
		return errors.New("Kriya Host's folder on this machine is outside your user folder, where others could read a copied sign-in: join the machine again without KRIYA_HOST_HOME, then try again")
	}
	return nil
}
