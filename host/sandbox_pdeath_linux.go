//go:build linux

package main

import (
	"os/exec"
	"syscall"
)

// setPdeathsig: the process ends when the one that started it does (the guard's local server).
func setPdeathsig(c *exec.Cmd) { c.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGTERM} }
