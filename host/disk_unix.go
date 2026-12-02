//go:build !windows

package main

import "syscall"

func disk(p string) *DiskInfo {
	var s syscall.Statfs_t
	if syscall.Statfs(p, &s) != nil {
		return nil
	}
	return &DiskInfo{Total: int64(s.Blocks) * int64(s.Bsize), Avail: int64(s.Bavail) * int64(s.Bsize)}
}
