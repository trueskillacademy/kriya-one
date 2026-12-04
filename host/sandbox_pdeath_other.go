//go:build !linux

package main

import "os/exec"

func setPdeathsig(c *exec.Cmd) {}
