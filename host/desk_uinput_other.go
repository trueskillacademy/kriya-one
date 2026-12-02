//go:build !linux

package main

import "fmt"

// Desktop control is Linux only (desk.go): no uinput elsewhere.
func openAbsDevice(path string) (absDevice, error) {
	return nil, fmt.Errorf("no uinput on this system")
}
