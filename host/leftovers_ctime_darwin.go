package main

import (
	"os"
	"syscall"
	"time"
)

// changedAt: when the file last changed in any way (its text, name, rights), also when its date was set back.
func changedAt(st os.FileInfo) time.Time {
	t := st.ModTime()
	if s, ok := st.Sys().(*syscall.Stat_t); ok {
		if c := time.Unix(s.Ctimespec.Sec, s.Ctimespec.Nsec); c.After(t) {
			return c
		}
	}
	return t
}
