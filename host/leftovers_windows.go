package main

import (
	"fmt"
	"os"
	"syscall"
	"time"
)

// fileID: which folder this is on its disk, whatever its name (the volume and its file index).
func fileID(p string, _ os.FileInfo) string {
	name, err := syscall.UTF16PtrFromString(p)
	if err != nil {
		return ""
	}
	// Opened for its attributes only; a junction itself, not what it points at.
	h, err := syscall.CreateFile(name, 0, syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE, nil, syscall.OPEN_EXISTING, syscall.FILE_FLAG_BACKUP_SEMANTICS|syscall.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return ""
	}
	defer syscall.CloseHandle(h)
	var d syscall.ByHandleFileInformation
	if syscall.GetFileInformationByHandle(h, &d) != nil {
		return ""
	}
	return fmt.Sprintf("%d:%d:%d", d.VolumeSerialNumber, d.FileIndexHigh, d.FileIndexLow)
}

// deviceOf: a mounted disk is a reparse point on Windows, which is never entered.
func deviceOf(os.FileInfo) string { return "" }

// changedAt: the later of its date and when it was made here. Windows tells no more: a file rewritten in place with its
// old date set back is not seen.
func changedAt(st os.FileInfo) time.Time {
	t := st.ModTime()
	if s, ok := st.Sys().(*syscall.Win32FileAttributeData); ok {
		if c := time.Unix(0, s.CreationTime.Nanoseconds()); c.After(t) {
			return c
		}
	}
	return t
}
