//go:build linux

package main

// The uinput device's bytes and ioctl numbers (item 87); uinputAbs and openAbsDevice exist only on Linux.

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDeskUinputEventsAndIoctls(t *testing.T) {
	// the kernel's numbers (linux/uinput.h on 64-bit)
	if uiDevSetup != 0x405c5503 || uiAbsSetup != 0x401c5504 || uiSetEvBit != 0x40045564 || uiDevCreate != 0x5501 {
		t.Fatal("ioctl numbers")
	}
	var buf bytes.Buffer
	u := &uinputAbs{w: &buf, c: io.NopCloser(nil), sleep: func(time.Duration) {}}
	if err := u.move(0.5, 0.25); err != nil {
		t.Fatal(err)
	}
	_ = u.button("left", 2)
	_ = u.wheel(0, 3)
	b := buf.Bytes()
	if len(b)%24 != 0 {
		t.Fatalf("24-byte input_event: %d", len(b))
	}
	var evs []string
	for i := 0; i < len(b); i += 24 {
		evs = append(evs, fmt.Sprintf("%d:%d:%d", binary.LittleEndian.Uint16(b[i+16:]), binary.LittleEndian.Uint16(b[i+18:]), int32(binary.LittleEndian.Uint32(b[i+20:]))))
	}
	got := strings.Join(evs, " ")
	wantEv := "3:0:16384 3:1:8192 0:0:0 1:272:1 0:0:0 1:272:0 0:0:0 1:272:1 0:0:0 1:272:0 0:0:0 2:8:-3 0:0:0"
	if got != wantEv {
		t.Fatalf("events:\n%s\nwant:\n%s", got, wantEv)
	}
	// a path that is no uinput device: a clean error (then ydotool)
	if _, err := openAbsDevice(filepath.Join(t.TempDir(), "nope")); err == nil {
		t.Fatal("no device, no pointer")
	}
	f := filepath.Join(t.TempDir(), "plain")
	_ = os.WriteFile(f, nil, 0o600)
	if _, err := openAbsDevice(f); err == nil || !strings.Contains(err.Error(), "uinput") {
		t.Fatalf("a plain file is not uinput: %v", err)
	}
}
