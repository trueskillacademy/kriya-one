//go:build !linux

package main

import "fmt"

// fakeMPTCP: Linux only (sandbox_linux_test.go).
func fakeMPTCP([]string) int {
	fmt.Println("MPTCP-ERROR not linux")
	return 1
}
