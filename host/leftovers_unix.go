//go:build !windows

package main

import (
	"fmt"
	"os"
	"syscall"
)

// fileID: which file or folder this is on its disk, whatever its name.
func fileID(_ string, st os.FileInfo) string {
	if s, ok := st.Sys().(*syscall.Stat_t); ok {
		return fmt.Sprintf("%d:%d", uint64(s.Dev), uint64(s.Ino))
	}
	return ""
}

// deviceOf: the disk it is on.
func deviceOf(st os.FileInfo) string {
	if s, ok := st.Sys().(*syscall.Stat_t); ok {
		return fmt.Sprint(uint64(s.Dev))
	}
	return ""
}
