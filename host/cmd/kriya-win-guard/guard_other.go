//go:build !windows

package main

import (
	"errors"
	"fmt"
	"os"
	"runtime"
)

func totalPhysicalMemory() uint64 { return 0 }

// probeOS reports no capabilities off Windows; main() runs finalizeProbe to fill the derived fields.
func probeOS() ProbeResult {
	return ProbeResult{
		OK:       false,
		Platform: runtime.GOOS,
		Version:  GuardVersion,
		Reason:   "kriya-win-guard requires Windows (Job Object + AppContainer / Low-IL / Restricted Token)",
	}
}

func runGuarded(_ LaunchConfig) (int, error) {
	return ExitGuardFailure, errors.New("kriya-win-guard can only execute guarded commands on Windows")
}

func ptyMain(_ []string) int {
	fmt.Fprintln(os.Stderr, "kriya-win-guard pty: only on Windows")
	return ExitGuardFailure
}
