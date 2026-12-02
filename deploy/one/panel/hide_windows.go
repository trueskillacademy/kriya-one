package main

import (
	"os/exec"
	"syscall"
)

// hideWindow: no console window flashes up for each kriya-one call.
func hideWindow(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}
