//go:build !linux && !darwin

package main

// The guard elsewhere (HS1): native Windows has no guard yet. Host workers there run only when the machine's owner
// chose "Run unguarded"; the machine is labelled so. The plan for guarded Windows workers is WSL + bubblewrap: the
// probe reports whether WSL has a working bwrap, so the UI can say what's possible.

import (
	"errors"
	"net"
	"os/exec"
	"strings"
	"time"
)

func landlockABI() int { return 0 }

var wslBwrap = func() bool {
	p, err := exec.LookPath("wsl.exe")
	if err != nil {
		return false
	}
	r := run(10*time.Second, "", p, "-e", "bwrap", "--version")
	return r.Code == 0 && strings.Contains(r.Stdout, "bubblewrap")
}

func probeGuard() GuardInfo {
	g := GuardInfo{Reason: "native Windows has no guard yet: host workers here run unguarded, only if the owner chooses so"}
	if wslBwrap() {
		g.WSL = true
		g.Hint = "WSL with bubblewrap is present: guarded workers through WSL are planned (not in this version)."
	} else {
		g.Hint = "Guarded workers on Windows will run through WSL + bubblewrap (planned): install WSL (wsl --install) and bubblewrap in it."
	}
	return g
}

func guardCommand(pl *guardPlan, argv, env []string) (*exec.Cmd, error) {
	return nil, errors.New("no guard on this OS")
}

func cmdGuardInner(args []string) { fail("guard-inner is Linux only") }

// loopbackPeerUID: Linux only (the Docker bridge is for Landlock).
func loopbackPeerUID(c net.Conn) (int, bool) { return 0, false }
