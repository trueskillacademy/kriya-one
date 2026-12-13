package main

// The bubblewrap command line for a guard plan (HS1; sandbox_linux.go runs it). Not OS-tagged so its tests run
// everywhere.

import (
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// bwrapArgs: the bubblewrap command line for a plan (seccomp read from fd sfd).
func bwrapArgs(pl *guardPlan, argv []string, sfd int) []string {
	// The allowed folders as they resolve now, never one that leads into a blocked folder (red team 0.4.11 M4).
	ro, rw := liveAllowed(pl.RO, pl.Blocked), liveAllowed(pl.RW, pl.Blocked)
	// The network is the machine's own (no --unshare-net): the guard limits files, not the network (9 Dec 2026).
	a := []string{"--die-with-parent", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try"}
	// The home granted whole (read-write, or read-only: "~" in the owner's list or the brief's machine_folders): bound
	// as it is, never emptied first.
	homeRW, homeRO := contains(rw, pl.Home), contains(ro, pl.Home)
	if pl.AllowAll {
		a = append(a, "--bind", "/", "/")
	} else {
		for _, p := range ro {
			if p == "/dev" || strings.HasPrefix(p, "/proc") {
				continue
			}
			a = append(a, "--ro-bind-try", p, p)
		}
		// A system folder that is a symlink (merged /usr: /bin → usr/bin, /lib, /lib64, /sbin): the link itself, to
		// the real folder bound above; without it /bin/sh and the dynamic loader (/lib64/ld-linux-x86-64.so.2) are
		// missing and nothing execs.
		for _, l := range rootLinks(pl.RO, ro, pl.Blocked) {
			a = append(a, "--symlink", l[1], l[0])
		}
	}
	a = append(a, "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp")
	if homeRW {
		// The whole home read-write first, so what is bound inside it below (a read-only folder, the runtime) stays.
		a = append(a, "--bind-try", pl.Home, pl.Home)
	} else if !pl.AllowAll {
		// $HOME: an empty folder, read-only once the allowed ones are bound into it.
		a = append(a, "--tmpfs", pl.Home)
	}
	if homeRW || !pl.AllowAll {
		for _, p := range ro {
			if within(p, pl.Home) && !(homeRW && p == pl.Home) {
				a = append(a, "--ro-bind-try", p, p)
			}
		}
	}
	for _, p := range pl.RuntimeRO {
		a = append(a, "--ro-bind-try", p, p)
	}
	for _, p := range rw {
		if !(homeRW && p == pl.Home) {
			a = append(a, "--bind-try", p, p)
		}
	}
	for _, p := range pl.Runtime {
		a = append(a, "--bind-try", p, p)
	}
	// Docker (open): the daemon's socket, and DOCKER_HOST at it.
	if pl.Docker && pl.DockerSock != "" {
		a = append(a, "--bind", pl.DockerSock, pl.DockerSock, "--setenv", "DOCKER_HOST", "unix://"+pl.DockerSock)
	}
	// Blocked folders under anything bound: an empty, inaccessible tmpfs (or /dev/null for a file); a blocked folder
	// that holds what the job needs (the state folder under ~/.kriya-host) stays traversable, not listable.
	//
	// Each at its real path, once: bubblewrap resolves a destination inside its new root, where an absolute link on
	// the way (/var/run → /run on every current distro) leads nowhere ("Can't create file at /var/run/docker.sock: No
	// such file or directory", 0.4.12, every job on a bwrap machine with Docker). The real path covers every name.
	// (The runtime too: Claude Code's ~/.claude is in it, its credentials file blocked inside.)
	bound := append(append(append(append([]string{}, rw...), ro...), pl.RuntimeRO...), pl.Runtime...)
	masked := map[string]bool{}
	for _, blk := range pl.Blocked {
		st, err := os.Stat(blk)
		if err != nil {
			continue
		}
		b, err := filepath.EvalSymlinks(blk)
		if err != nil || masked[b] {
			continue
		}
		if !pl.AllowAll && !underAny(blk, bound) && !underAny(b, bound) {
			continue
		}
		masked[b] = true
		if !st.IsDir() {
			a = append(a, "--ro-bind", "/dev/null", b)
			continue
		}
		perms := "0000"
		var inner []string
		for _, r := range append(append(append([]string{}, pl.Runtime...), ro...), pl.RuntimeRO...) {
			if within(r, b) && r != b {
				perms = "0111"
				inner = append(inner, r)
			}
		}
		a = append(a, "--perms", perms, "--tmpfs", b)
		for _, r := range inner {
			if contains(pl.Runtime, r) {
				a = append(a, "--bind-try", r, r)
			} else {
				a = append(a, "--ro-bind-try", r, r)
			}
		}
	}
	// A path asked for through a symlink (the job folder under a linked ~/kriya-jobs): the link again, to the real
	// path bound above, where the home's tmpfs would otherwise leave nothing.
	if !pl.AllowAll && !homeRW {
		for _, p := range sortedKeys(pl.Links) {
			r := pl.Links[p]
			if within(p, pl.Home) && p != pl.Home && (contains(rw, r) || contains(ro, r)) && !underAny(p, append(append([]string{}, rw...), ro...)) && !contains(rw, p) && !contains(ro, p) {
				a = append(a, "--symlink", r, p)
			}
		}
	}
	// NAT-HOST5: a program reached through symlinks outside what is bound (~/.local/bin/node under the home's tmpfs):
	// the links again, read-only with the home, to the real install bound above (RuntimeRO).
	if !pl.AllowAll {
		all := append(append(append(append([]string{}, rw...), ro...), pl.RuntimeRO...), pl.Runtime...)
		for _, p := range sortedKeys(pl.ProgLinks) {
			if homeRW && within(p, pl.Home) || contains(all, p) || underAny(p, all) || isBlocked(p, pl.Blocked) {
				continue
			}
			a = append(a, "--symlink", pl.ProgLinks[p], p)
		}
	}
	if !pl.AllowAll && !homeRW && !homeRO {
		a = append(a, "--remount-ro", pl.Home)
	}
	a = append(a, "--setenv", "TMPDIR", pl.Tmp, "--seccomp", strconv.Itoa(sfd), "--")
	return append(a, argv...)
}

// rootLinks: the allowed folders given as symlinks (raw) whose real path is bound (ro, resolved) and which aren't
// already inside something bound: [link, its target as written] for bubblewrap to recreate. A link that leads into a
// blocked folder is never recreated (liveAllowed left its target out anyway).
func rootLinks(raw, ro, blocked []string) [][2]string {
	var out [][2]string
	seen := map[string]bool{}
	for _, p := range raw {
		st, err := os.Lstat(p)
		if err != nil || st.Mode()&os.ModeSymlink == 0 || seen[p] || underAny(p, ro) || contains(ro, p) {
			continue
		}
		t, err1 := os.Readlink(p)
		r, err2 := filepath.EvalSymlinks(p)
		if err1 != nil || err2 != nil || isBlocked(p, blocked) || isBlocked(r, blocked) || !(contains(ro, r) || underAny(r, ro)) {
			continue
		}
		seen[p] = true
		out = append(out, [2]string{p, t})
	}
	return out
}

func underAny(p string, dirs []string) bool {
	for _, d := range dirs {
		if within(p, d) && p != d {
			return true
		}
	}
	return false
}

func sortedKeys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
