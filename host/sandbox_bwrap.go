package main

// The bubblewrap command line for a guard plan (HS1; sandbox_linux.go runs it). Not OS-tagged so its tests run
// everywhere.

import (
	"os"
	"strconv"
	"strings"
)

// bwrapArgs: the bubblewrap command line for a plan (seccomp read from fd sfd).
func bwrapArgs(pl *guardPlan, argv []string, sfd int) []string {
	a := []string{"--die-with-parent", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try"}
	if pl.Network != "full" {
		a = append(a, "--unshare-net")
	}
	if pl.AllowAll {
		a = append(a, "--bind", "/", "/")
	} else {
		for _, p := range pl.RO {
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
		for _, p := range pl.RO {
			if within(p, pl.Home) {
				a = append(a, "--ro-bind-try", p, p)
			}
		}
	}
	for _, p := range pl.RuntimeRO {
		a = append(a, "--ro-bind-try", p, p)
	}
	for _, p := range pl.RW {
		a = append(a, "--bind-try", p, p)
	}
	for _, p := range pl.Runtime {
		a = append(a, "--bind-try", p, p)
	}
	// Blocked folders under anything bound: an empty, inaccessible tmpfs (or /dev/null for a file); a blocked folder
	// that holds what the job needs (the state folder under ~/.kriya-host) stays traversable, not listable.
	for _, b := range pl.Blocked {
		if !pl.AllowAll && !underAny(b, append(append(append([]string{}, pl.RW...), pl.RO...), pl.RuntimeRO...)) {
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
		for _, r := range append(append(append([]string{}, pl.Runtime...), pl.RO...), pl.RuntimeRO...) {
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
	if !pl.AllowAll {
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
