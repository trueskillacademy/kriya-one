//go:build !windows

package main

import (
	"errors"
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
