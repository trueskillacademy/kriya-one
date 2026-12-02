//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Junctions (mklink /J, no admin needed) are refused like symlinks: as a job folder and on the way of a copy.
func TestJunctionsRefused(t *testing.T) {
	root := t.TempDir()
	out := t.TempDir()
	link := filepath.Join(root, "link")
	if b, err := exec.Command("cmd", "/c", "mklink", "/J", link, out).CombinedOutput(); err != nil {
		t.Skipf("mklink /J: %v %s", err, b)
	}
	c := &Config{Root: root}
	if _, err := inRoot(c, filepath.Join(link, "x")); err == nil {
		t.Error("a folder through a junction out of the root: allowed")
	}
	if err := mkdirsNoLinks(root, "link/x"); err == nil {
		t.Error("made folders through a junction")
	}
	r, err := untarFor(tarOf(t, map[string]string{"link/evil.txt": "x"}, []string{"link/evil.txt"}), root, 1<<20, true)
	if err != nil || r.Files != 0 {
		t.Errorf("wrote through a junction: %+v %v", r, err)
	}
	if _, err := os.Stat(filepath.Join(out, "evil.txt")); err == nil {
		t.Error("evil.txt landed outside the root")
	}
}

// Drive letters and case: C:\Users\A\kriya-jobs and c:/users/a/KRIYA-JOBS/x are the same root.
func TestInRootWindowsPaths(t *testing.T) {
	root := t.TempDir()
	c := &Config{Root: root}
	mixed := strings.ToUpper(root[:1]) + strings.ToLower(root[1:])
	if _, err := inRoot(c, filepath.ToSlash(mixed)+"/Job/x"); err != nil {
		t.Errorf("case and slashes: %v", err)
	}
	other := "Z:\\kriya-jobs\\x"
	if strings.EqualFold(root[:1], "Z") {
		other = "Y:\\kriya-jobs\\x"
	}
	for _, p := range []string{other, `\\server\share\x`, root + `\..\x`, `kriya-jobs\x`} {
		if _, err := inRoot(c, p); err == nil {
			t.Errorf("%q: allowed", p)
		}
	}
}
