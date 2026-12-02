//go:build linux

package main

import (
	"os"
	"path/filepath"
	"testing"
)

// The pointer node's hidraw: /sys/class/input/eventN/device/device/hidraw/hidrawM → /dev/hidrawM, read by the real
// reader (a regular file here: one read, one "report").
func TestClickerHidrawFor(t *testing.T) {
	sys, dev := t.TempDir(), t.TempDir()
	oldSys, oldDev := clickerSysRoot, clickerHidrawDevRoot
	clickerSysRoot, clickerHidrawDevRoot = sys, dev
	t.Cleanup(func() { clickerSysRoot, clickerHidrawDevRoot = oldSys, oldDev })
	if err := os.MkdirAll(filepath.Join(sys, "event3", "device", "device", "hidraw", "hidraw1"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := clickerHidrawFor(clickerDev{Path: "/dev/input/event3"}); got != filepath.Join(dev, "hidraw1") {
		t.Fatalf("hidraw for event3: %q", got)
	}
	if got := clickerHidrawFor(clickerDev{Path: "/dev/input/event9"}); got != "" {
		t.Fatalf("hidraw for event9: %q", got)
	}
	if _, _, err := platformHoldOpen(clickerDev{Path: "/dev/input/event9"}); err != errClickerHoldNone {
		t.Fatalf("no hidraw: %v", err)
	}
	if _, p, err := platformHoldOpen(clickerDev{Path: "/dev/input/event3"}); !os.IsNotExist(err) || p != filepath.Join(dev, "hidraw1") {
		t.Fatalf("missing node: %q %v", p, err)
	}
	if err := os.WriteFile(filepath.Join(dev, "hidraw1"), []byte{4, 0, 0, 0, 0, 0}, 0o600); err != nil {
		t.Fatal(err)
	}
	r, _, err := platformHoldOpen(clickerDev{Path: "/dev/input/event3"})
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if b, err := r.Next(); err != nil || len(b) != 6 || !zeroReport(b) {
		t.Fatalf("report %v %v", b, err)
	}
}
