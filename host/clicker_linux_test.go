//go:build linux

package main

import (
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The sysfs side: a fake /sys/class/input with a Norwii-like dongle (three nodes) and a laptop keyboard.
func TestClickerLinuxList(t *testing.T) {
	sys, dev := t.TempDir(), t.TempDir()
	oldS, oldD := clickerSysRoot, clickerDevRoot
	clickerSysRoot, clickerDevRoot = sys, dev
	defer func() { clickerSysRoot, clickerDevRoot = oldS, oldD }()
	node := func(n, name, vid, pid, key, rel string) {
		d := filepath.Join(sys, n, "device")
		os.MkdirAll(filepath.Join(d, "id"), 0o755)
		os.MkdirAll(filepath.Join(d, "capabilities"), 0o755)
		os.WriteFile(filepath.Join(d, "name"), []byte(name+"\n"), 0o644)
		os.WriteFile(filepath.Join(d, "id", "vendor"), []byte(vid+"\n"), 0o644)
		os.WriteFile(filepath.Join(d, "id", "product"), []byte(pid+"\n"), 0o644)
		os.WriteFile(filepath.Join(d, "capabilities", "key"), []byte(key+"\n"), 0o644)
		os.WriteFile(filepath.Join(d, "capabilities", "rel"), []byte(rel+"\n"), 0o644)
		os.WriteFile(filepath.Join(dev, n), nil, 0o644)
	}
	// PageUp (104) and PageDown (109) are bits 104 and 109: word 1 (bits 64..127), bits 40 and 45.
	node("event5", "Norwii N9S Keyboard", "3243", "0122", "210000000000 0", "0")
	node("event6", "Norwii N9S Mouse", "3243", "0122", "1f0000 0 0 0 0", "143")
	node("event7", "Norwii N9S Consumer Control", "3243", "0122", "c000000000000 0", "0") // 114, 115
	node("event10", "AT keyboard", "0001", "0001", "fffffffffffffffe", "0")
	devs := (platformClicker{}).List()
	if len(devs) != 4 || devs[3].Path != filepath.Join(dev, "event10") {
		t.Fatalf("%+v", devs)
	}
	kb, mouse, cc := devs[0], devs[1], devs[2]
	if kb.VID != 0x3243 || kb.PID != 0x0122 || !kb.Keys || kb.Pointer || !kb.Readable {
		t.Errorf("keyboard %+v", kb)
	}
	if !mouse.Pointer || !mouse.Buttons || mouse.Keys {
		t.Errorf("mouse %+v", mouse)
	}
	if !cc.Keys || cc.Pointer {
		t.Errorf("consumer %+v", cc)
	}
	if b := parseBitmap("210000000000 0"); !b[104] || !b[109] || len(b) != 2 {
		t.Errorf("bitmap %v", b)
	}
}

// A fake evdev node (a file of struct input_event): NextRaw gives every event, Next only the keys; the air mouse's
// pass-through needs a writable /dev/uinput, and says so when there is none.
func TestClickerLinuxRawEvents(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "event3")
	var b []byte
	put := func(typ, code uint16, v int32) {
		e := make([]byte, evSize)
		binary.LittleEndian.PutUint16(e[evSize-8:], typ)
		binary.LittleEndian.PutUint16(e[evSize-6:], code)
		binary.LittleEndian.PutUint32(e[evSize-4:], uint32(v))
		b = append(b, e...)
	}
	put(evTypeRel, ckRelX, -7)
	put(evTypeSyn, 0, 0)
	put(evTypeKey, ckBtnLeft, 1)
	put(evTypeSyn, 0, 0)
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Fatal(err)
	}
	r, err := (platformClicker{}).Open(clickerDev{Path: p}, false)
	if err != nil {
		t.Fatal(err)
	}
	rr, ok := r.(clickerRawReader)
	if !ok {
		t.Fatal("the evdev reader gives raw events")
	}
	var got []rawEvent
	for i := 0; i < 4; i++ {
		e, err := rr.NextRaw()
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, e)
	}
	if got[0] != (rawEvent{evTypeRel, ckRelX, -7}) || got[2] != (rawEvent{evTypeKey, ckBtnLeft, 1}) || got[3].Type != evTypeSyn {
		t.Fatalf("%+v", got)
	}
	r.Close()
	r, _ = (platformClicker{}).Open(clickerDev{Path: p}, false)
	if k, err := r.Next(); err != nil || k != (rawKey{ckBtnLeft, 1}) {
		t.Fatal(k, err)
	}
	r.Close()

	t.Setenv("KRIYA_HOST_UINPUT", filepath.Join(dir, "no-uinput"))
	if _, err := platformPointerOpen(); err == nil || !os.IsNotExist(errors.Unwrap(err)) && !strings.Contains(err.Error(), "no such file") {
		t.Fatalf("no uinput: %v", err)
	}
	t.Setenv("KRIYA_HOST_UINPUT", p) // a plain file: the uinput ioctls fail
	if _, err := platformPointerOpen(); err == nil {
		t.Fatal("a plain file is no uinput")
	}
	// The virtual mouse writes struct input_event as the kernel reads them.
	var w bytesBuf
	u := &uinputRel{w: &w, c: closerFunc(func() error { return nil })}
	if err := u.Write([]rawEvent{{evTypeRel, ckRelY, 4}, {evTypeSyn, 0, 0}}); err != nil || len(w.b) != 48 || binary.LittleEndian.Uint16(w.b[18:]) != ckRelY || int32(binary.LittleEndian.Uint32(w.b[20:])) != 4 {
		t.Fatalf("%v %x", err, w.b)
	}
}

type bytesBuf struct{ b []byte }

func (w *bytesBuf) Write(p []byte) (int, error) { w.b = append(w.b, p...); return len(p), nil }
