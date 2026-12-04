package main

// Red team 0.4.11, finding M4: the guard's blocked-folder check was textual. resolveGuard, isBlocked and carve
// compared cleaned paths, while Landlock grants by inode (its O_PATH open follows symlinks), bubblewrap binds what a
// link points to and Seatbelt matches real paths. So an allowed folder that is a symlink to (or into) a blocked one
// (~/.ssh, ~/.kriya-host), or a symlink inside an allowed folder that carve opens up, exposed the blocked one.
// Now allowed and blocked paths are resolved (realpath) at plan time, the plan holds the resolved paths, and the
// backends check and use resolved paths again when the job starts.

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// symlinkFixture: the guard fixture plus ~/work/link → ~/.ssh, ~/sshlink → ~/.ssh (a link carve meets when it
// opens up the home), ~/notes-link → ~/notes, and ~/.aws as a link to ~/vault/aws (a blocked path that is a link).
func symlinkFixture(t *testing.T) *guardFixture {
	t.Helper()
	f := newGuardFixture(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(f.home, "work"), 0o700))
	must(os.Symlink(filepath.Join(f.home, ".ssh"), filepath.Join(f.home, "work", "link")))
	must(os.Symlink(filepath.Join(f.home, ".ssh"), filepath.Join(f.home, "sshlink")))
	must(os.Symlink(filepath.Join(f.home, "notes"), filepath.Join(f.home, "notes-link")))
	must(os.MkdirAll(filepath.Join(f.home, "vault", "aws"), 0o700))
	must(os.WriteFile(filepath.Join(f.home, "vault", "aws", "credentials"), []byte("AWS-SECRET"), 0o600))
	must(os.Symlink(filepath.Join(f.home, "vault", "aws"), filepath.Join(f.home, ".aws")))
	return f
}

func TestGuardResolveSymlinks(t *testing.T) {
	f := symlinkFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	// An allowed folder that is a link to a blocked one, or to inside one: refused, as the blocked folder itself is.
	// (~/vault itself, which holds the target of the blocked ~/.aws link, is allowed around it: carve.)
	for _, bad := range []string{"~/work/link", "~/sshlink", "~/vault/aws"} {
		for _, rw := range []bool{true, false} {
			pol := &GuardPolicy{Mode: "guard"}
			if rw {
				pol.RW = []string{bad}
			} else {
				pol.RO = []string{bad}
			}
			if _, err := resolveGuard(f.c, pol, f.job(), "landlock"); err == nil || !strings.Contains(err.Error(), "blocked") {
				t.Errorf("%s (rw %v): %v", bad, rw, err)
			}
		}
	}
	// A blocked path that is a link: its target is blocked too.
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", RO: []string{"~/notes-link"}}, f.job(), "landlock")
	if err != nil {
		t.Fatal(err)
	}
	if !contains(pl.Blocked, filepath.Join(f.home, "vault", "aws")) {
		t.Errorf("the target of the blocked ~/.aws link is not blocked: %v", pl.Blocked)
	}
	// The plan holds the resolved path (what the backends grant), not the link.
	if !contains(pl.RO, filepath.Join(f.home, "notes")) || contains(pl.RO, filepath.Join(f.home, "notes-link")) {
		t.Errorf("RO %v: want the resolved ~/notes", pl.RO)
	}
	// carve: a link inside an allowed folder is never a way into a blocked one (Landlock's open would follow it).
	for _, p := range carve(f.home, pl.Blocked) {
		if r, err := filepath.EvalSymlinks(p); err != nil || isBlocked(r, pl.Blocked) || r != p {
			t.Errorf("carve kept %s (→ %s)", p, r)
		}
	}
	// The backends, when the job starts, from a plan whose allowed folder became a link to ~/.ssh since it was
	// written (the Landlock rules: sandbox_symlink_linux_test.go).
	pl.RO = []string{filepath.Join(f.home, "work", "link")}
	// bwrap: no bind of a path whose target is blocked; Seatbelt: no allow of one either.
	a := strings.Join(bwrapArgs(pl, []string{"sh"}, 3), " ")
	if strings.Contains(a, filepath.Join(f.home, "work", "link")) || strings.Contains(a, "--ro-bind-try "+filepath.Join(f.home, ".ssh")) {
		t.Errorf("bwrap binds the link to ~/.ssh:\n%s", a)
	}
	if p := seatbeltProfile(pl, 0); strings.Contains(p, `(allow file-read* (subpath "`+filepath.Join(f.home, "work", "link")) || strings.Contains(p, `(allow file-read* (subpath "`+filepath.Join(f.home, ".ssh")) {
		t.Errorf("seatbelt allows the link to ~/.ssh:\n%s", p)
	}
}
