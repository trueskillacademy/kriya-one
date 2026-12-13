package main

// NAT-HOST5: a program the job runs reached through a symlink outside the system folders (node from the official
// tarball linked into ~/.local/bin, as on most Linux machines where npm installed Claude Code or Codex). The guard
// bound only where the link leads; under bubblewrap the home is an empty tmpfs, so ~/.local/bin (first on the job's
// PATH) was missing and every `#!/usr/bin/env node` program died: "/usr/bin/env: 'node': No such file or directory".

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// nodeLinkFixture: the guard fixture plus ~/.local/node-v99/bin/node (a script that says NODE-RAN) and
// ~/.local/bin/node → it (absolute, as the tarball's install guides make it), ~/bin/node2 → ../.local/bin/node (a
// relative second hop), ~/.ssh/bin/sshnode → the node (a link inside a blocked folder); PATH starts with the links.
func nodeLinkFixture(t *testing.T) (*guardFixture, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("symlinked node: Linux/macOS")
	}
	f := newGuardFixture(t)
	nodeDir := filepath.Join(f.home, ".local", "node-v99", "bin")
	for _, d := range []string{nodeDir, filepath.Join(f.home, ".local", "bin"), filepath.Join(f.home, "bin"), filepath.Join(f.home, ".ssh", "bin")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(nodeDir, "node"), []byte("#!/bin/sh\necho NODE-RAN \"$@\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	for l, tg := range map[string]string{
		filepath.Join(f.home, ".local", "bin", "node"):  filepath.Join(nodeDir, "node"),
		filepath.Join(f.home, "bin", "node2"):           "../.local/bin/node",
		filepath.Join(f.home, ".ssh", "bin", "sshnode"): filepath.Join(nodeDir, "node"),
	} {
		if err := os.Symlink(tg, l); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", strings.Join([]string{filepath.Join(f.home, ".local", "bin"), filepath.Join(f.home, "bin"), filepath.Join(f.home, ".ssh", "bin"), "/usr/bin", "/bin"}, ":"))
	return f, nodeDir
}

// argsHave: the run seq appears in a, at what index (-1: not there).
func argsHave(a []string, seq ...string) int {
	for i := 0; i+len(seq) <= len(a); i++ {
		ok := true
		for k := range seq {
			if a[i+k] != seq[k] {
				ok = false
				break
			}
		}
		if ok {
			return i
		}
	}
	return -1
}

func TestGuardBwrapSymlinkedNode(t *testing.T) {
	f, nodeDir := nodeLinkFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	j := f.job()
	j.Progs = []string{"node2", "sshnode"}
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard"}, j, "bwrap")
	if err != nil {
		t.Fatal(err)
	}
	if !contains(pl.RuntimeRO, nodeDir) {
		t.Fatalf("the real node folder isn't bound: %v", pl.RuntimeRO)
	}
	link := filepath.Join(f.home, ".local", "bin", "node")
	link2 := filepath.Join(f.home, "bin", "node2")
	if pl.ProgLinks[link] != filepath.Join(nodeDir, "node") || pl.ProgLinks[link2] != "../.local/bin/node" {
		t.Fatalf("the program links: %v", pl.ProgLinks)
	}
	if _, ok := pl.ProgLinks[filepath.Join(f.home, ".ssh", "bin", "sshnode")]; ok {
		t.Fatalf("a link inside ~/.ssh recreated: %v", pl.ProgLinks)
	}
	a := bwrapArgs(pl, []string{"/bin/sh", "-c", "env node"}, 3)
	tmpfs, remount := argsHave(a, "--tmpfs", f.home), argsHave(a, "--remount-ro", f.home)
	for _, l := range [][2]string{{link, filepath.Join(nodeDir, "node")}, {link2, "../.local/bin/node"}} {
		i := argsHave(a, "--symlink", l[1], l[0])
		if i < 0 || i < tmpfs || i > remount {
			t.Errorf("%s isn't recreated inside the home's tmpfs (at %d, tmpfs %d, remount-ro %d):\n%s", l[0], i, tmpfs, remount, strings.Join(a, " "))
		}
	}
	if strings.Contains(strings.Join(a, " "), "sshnode") {
		t.Errorf("a link inside ~/.ssh is recreated:\n%s", strings.Join(a, " "))
	}
	// Only the links: ~/.local/bin itself is not bound (the rest of it stays out).
	if argsHave(a, "--ro-bind-try", filepath.Join(f.home, ".local", "bin"), filepath.Join(f.home, ".local", "bin")) >= 0 {
		t.Errorf("~/.local/bin bound whole")
	}
	// The home granted (read-write or read-only) or everything allowed: the links are there already.
	for _, pol := range []*GuardPolicy{{Mode: "guard", RW: []string{"~"}}, {Mode: "guard", RO: []string{"~"}}, {Mode: "guard", AllowAll: true}} {
		pl, err := resolveGuard(f.c, pol, j, "bwrap")
		if err != nil {
			t.Fatal(err)
		}
		if a := bwrapArgs(pl, []string{"/bin/sh"}, 3); argsHave(a, "--symlink", filepath.Join(nodeDir, "node"), link) >= 0 {
			t.Errorf("%+v: link recreated over the bound home:\n%s", pol, strings.Join(a, " "))
		}
	}
}
