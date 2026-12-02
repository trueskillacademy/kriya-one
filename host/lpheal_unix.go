//go:build !windows

package main

import (
	"os/exec"
	"syscall"
)

// killGroup: the command and everything it started (detach gave it its own session and process group).
func killGroup(cmd *exec.Cmd) error {
	if cmd.Process == nil {
		return nil
	}
	return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
}
