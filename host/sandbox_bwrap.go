package main

// The bubblewrap command line for a guard plan (HS1; sandbox_linux.go runs it). Not OS-tagged so its tests run
// everywhere.

import (
	"os"
	"sort"
	"strconv"
	"strings"
)

// bwrapArgs: the bubblewrap command line for a plan (seccomp read from fd sfd).
func bwrapArgs(pl *guardPlan, argv []string, sfd int) []string {
	// The allowed folders as they resolve now, never one that leads into a blocked folder (red team 0.4.11 M4).
	ro, rw := liveAllowed(pl.RO, pl.Blocked), liveAllowed(pl.RW, pl.Blocked)
	a := []string{"--die-with-parent", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try"}
	if pl.Network != "full" {
		a = append(a, "--unshare-net")
	}
	if pl.AllowAll {
		a = append(a, "--bind", "/", "/")
	} else {
		for _, p := range ro {
			if p == "/dev" || strings.HasPrefix(p, "/proc") {
				continue
			}
			a = append(a, "--ro-bind-try", p, p)
		}
	}
	a = append(a, "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp")
	if !pl.AllowAll {
		// $HOME: an empty folder, read-only once the allowed ones are bound into it.
		a = append(a, "--tmpfs", pl.Home)
		for _, p := range ro {
			if within(p, pl.Home) {
				a = append(a, "--ro-bind-try", p, p)
			}
		}
	}
	for _, p := range pl.RuntimeRO {
		a = append(a, "--ro-bind-try", p, p)
	}
	for _, p := range rw {
		a = append(a, "--bind-try", p, p)
	}
	for _, p := range pl.Runtime {
		a = append(a, "--bind-try", p, p)
	}
	// HS1b: Docker approved: the daemon's socket, and DOCKER_HOST at it.
	if pl.Docker && pl.DockerSock != "" {
		a = append(a, "--bind", pl.DockerSock, pl.DockerSock, "--setenv", "DOCKER_HOST", "unix://"+pl.DockerSock)
	}
	// Blocked folders under anything bound: an empty, inaccessible tmpfs (or /dev/null for a file); a blocked folder
	// that holds what the job needs (the state folder under ~/.kriya-host) stays traversable, not listable.
	for _, b := range pl.Blocked {
		if !pl.AllowAll && !underAny(b, append(append(append([]string{}, rw...), ro...), pl.RuntimeRO...)) {
			continue
		}
		st, err := os.Stat(b)
		if err != nil {
			continue
		}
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
	if !pl.AllowAll {
		for _, p := range sortedKeys(pl.Links) {
			r := pl.Links[p]
			if within(p, pl.Home) && p != pl.Home && (contains(rw, r) || contains(ro, r)) && !underAny(p, append(append([]string{}, rw...), ro...)) && !contains(rw, p) && !contains(ro, p) {
				a = append(a, "--symlink", r, p)
			}
		}
		a = append(a, "--remount-ro", pl.Home)
	}
	if pl.Network == "model" && pl.Sock != "" {
		a = append(a, "--bind", pl.Sock, "/run/kriya-guard.sock")
	}
	a = append(a, "--setenv", "TMPDIR", pl.Tmp, "--seccomp", strconv.Itoa(sfd), "--")
	if pl.Network == "model" && pl.Sock != "" {
		a = append(a, pl.Exe, "guard-bridge", "/run/kriya-guard.sock", strconv.Itoa(bridgePort), "--")
	}
	return append(a, argv...)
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
