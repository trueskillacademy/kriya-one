//go:build linux

package main

// The canary (SEC1): a fake credentials file the jail leaves readable on purpose. The server runs
// `kriya-jail canary-watch FILE` as upa (CAP_DAC_READ_SEARCH lets it watch agent's file) and turns each line into
// an alert in the master's inbox and the audit log. inotify sees every open and read, by anyone, without root.

import (
	"encoding/json"
	"fmt"
	"syscall"
	"time"
	"unsafe"
)

func cmdCanaryWatch(file string) {
	emit := func(ev map[string]any) {
		ev["at"] = time.Now().UTC().Format(time.RFC3339)
		ev["path"] = file
		b, _ := json.Marshal(ev)
		fmt.Println(string(b))
	}
	for {
		fd, err := syscall.InotifyInit1(syscall.IN_CLOEXEC)
		if err != nil {
			fail("inotify: %v", err)
		}
		_, err = syscall.InotifyAddWatch(fd, file, syscall.IN_OPEN|syscall.IN_ACCESS|syscall.IN_DELETE_SELF|syscall.IN_MOVE_SELF|syscall.IN_ATTRIB|syscall.IN_MODIFY)
		if err != nil {
			syscall.Close(fd)
			time.Sleep(10 * time.Second) // not there yet (the entrypoint makes it): try again
			continue
		}
		emit(map[string]any{"event": "watching"})
		last := time.Time{}
		buf := make([]byte, 4096)
	read:
		for {
			n, err := syscall.Read(fd, buf)
			if err != nil || n <= 0 {
				break
			}
			for off := 0; off+syscall.SizeofInotifyEvent <= n; {
				ev := (*syscall.InotifyEvent)(unsafe.Pointer(&buf[off]))
				off += syscall.SizeofInotifyEvent + int(ev.Len)
				switch {
				case ev.Mask&(syscall.IN_DELETE_SELF|syscall.IN_MOVE_SELF|syscall.IN_IGNORED) != 0:
					emit(map[string]any{"event": "canary", "kind": "removed"})
					break read
				case ev.Mask&(syscall.IN_ATTRIB|syscall.IN_MODIFY) != 0:
					emit(map[string]any{"event": "canary", "kind": "changed"})
				case ev.Mask&(syscall.IN_OPEN|syscall.IN_ACCESS) != 0:
					// One open is one alert: the reads that follow it within a second are the same access.
					if time.Since(last) > time.Second {
						emit(map[string]any{"event": "canary", "kind": "read"})
					}
					last = time.Now()
				}
			}
		}
		syscall.Close(fd)
		time.Sleep(time.Second)
	}
}
