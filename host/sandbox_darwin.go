//go:build darwin

package main

// The guard on macOS (HS1): Seatbelt, through /usr/bin/sandbox-exec with a profile written for the job. The
// approach follows OpenAI Codex's seatbelt policy and Anthropic's sandbox-runtime (both Apache-2.0; the ideas are
// reused, not their code): deny by default; allow process, sysctl and Mach services a CLI needs; reads of the system
// and of the harness's runtime; reads and writes of the job folder, the owner's read-write folders, a private tmp;
// the always-blocked folders denied after every allow (in SBPL the last matching rule wins), then the job's own
// runtime allowed again (its state sits under the blocked ~/.kriya-host). The network is open; unix sockets under a
// key file and the user session's doors (sessionDoors: the SSH agent, Kriya Host's tmux server) are denied.

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
)

const sandboxExec = "/usr/bin/sandbox-exec"

func landlockABI() int { return 0 }

func probeGuard() GuardInfo {
	if _, err := os.Stat(sandboxExec); err != nil {
		return GuardInfo{Reason: "sandbox-exec (Seatbelt) is missing on this Mac"}
	}
	return GuardInfo{Available: true, Backend: "seatbelt"}
}

func guardCommand(pl *guardPlan, argv, env []string) (*exec.Cmd, error) {
	if pl.Backend != "seatbelt" {
		return nil, fmt.Errorf("no guard backend %q on macOS", pl.Backend)
	}
	cmd := exec.Command(sandboxExec, append([]string{"-p", seatbeltProfile(pl), "--"}, argv...)...)
	cmd.Env = env
	return cmd, nil
}

func cmdGuardInner(args []string) { fail("guard-inner is Linux only") }

func planPathOf(pl *guardPlan) string {
	if pl.path != "" {
		return pl.path
	}
	return filepath.Join(stateRoot(), pl.Job+".guard.json")
}

// loopbackPeerUID: Linux only (the Docker bridge is for Landlock).
func loopbackPeerUID(c net.Conn) (int, bool) { return 0, false }
