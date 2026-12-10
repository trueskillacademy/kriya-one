//go:build !windows

package main

import (
	"errors"
	"runtime"
)

func totalPhysicalMemory() uint64 { return 0 }

func probeOS() ProbeResult {
	return ProbeResult{
		OK:       false,
		Platform: runtime.GOOS,
		Version:  GuardVersion,
		Reason:   "kriya-win-guard requires Windows (Win32 Job Object + Restricted Token)",
	}
}

func runGuarded(_ LaunchConfig) (int, error) {
	return 126, errors.New("kriya-win-guard can only execute guarded commands on Windows")
}
