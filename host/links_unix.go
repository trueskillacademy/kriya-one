//go:build !windows

package main

import (
	"os"
	"syscall"
)

// links: how many names the file has (1 for a file nobody linked elsewhere).
func links(st os.FileInfo) uint64 {
	if s, ok := st.Sys().(*syscall.Stat_t); ok {
		return uint64(s.Nlink)
	}
	return 1
}
