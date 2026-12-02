//go:build linux

package main

// The clicker on Linux: evdev. The nodes are /dev/input/event*, described in /sys/class/input/eventN/device (name,
// id/vendor, id/product, capabilities/{ev,key,rel}); a matching keyboard or consumer node is held with EVIOCGRAB, so
// its keys reach neither X/Wayland nor the browser. No cgo: ioctl through syscall.

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math/bits"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"unsafe"
)

const (
	clickerCanSeize  = true
	clickerSeizeNote = "Linux: EVIOCGRAB holds the keyboard and volume nodes; the air mouse's movement stays with the desktop (its click is Talk unless air-click is mouse)"
	eviocgrab        = 0x40044590 // _IOW('E', 0x90, int)
	ckRelX, ckRelY   = 0x00, 0x01
)

type platformClicker struct{}

// clickerSysRoot: /sys/class/input and /dev/input (tests point them elsewhere).
var clickerSysRoot, clickerDevRoot = "/sys/class/input", "/dev/input"

// parseBitmap: a sysfs capability bitmap ("120013" or "10000 0 0 e0b0ffdf 1cfffff ffffffff fffffffe", most significant
// word first, words of the kernel's long) → the set bits.
func parseBitmap(s string) map[int]bool {
	out := map[int]bool{}
	words := strings.Fields(s)
	n := len(words)
	for i, w := range words {
		v, err := strconv.ParseUint(w, 16, 64)
		if err != nil {
			continue
		}
		base := (n - 1 - i) * bits.UintSize
		for b := 0; b < 64; b++ {
			if v&(1<<uint(b)) != 0 {
				out[base+b] = true
			}
		}
	}
	return out
}

func readSys(p string) string {
	b, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func (platformClicker) List() []clickerDev {
	ents, _ := filepath.Glob(filepath.Join(clickerSysRoot, "event*"))
	sort.Slice(ents, func(i, j int) bool {
		a, _ := strconv.Atoi(strings.TrimPrefix(filepath.Base(ents[i]), "event"))
		b, _ := strconv.Atoi(strings.TrimPrefix(filepath.Base(ents[j]), "event"))
		return a < b
	})
	var out []clickerDev
	for _, e := range ents {
		dev := filepath.Join(e, "device")
		d := clickerDev{Path: filepath.Join(clickerDevRoot, filepath.Base(e)), Name: readSys(filepath.Join(dev, "name"))}
		v, _ := strconv.ParseUint(readSys(filepath.Join(dev, "id", "vendor")), 16, 16)
		p, _ := strconv.ParseUint(readSys(filepath.Join(dev, "id", "product")), 16, 16)
		d.VID, d.PID = uint16(v), uint16(p)
		keys := parseBitmap(readSys(filepath.Join(dev, "capabilities", "key")))
		rel := parseBitmap(readSys(filepath.Join(dev, "capabilities", "rel")))
		d.Pointer = rel[ckRelX] && rel[ckRelY]
		for c := range keys {
			if _, ok := clickerKeys[uint16(c)]; ok {
				d.Keys = true
			}
			if _, ok := clickerButtons[uint16(c)]; ok {
				d.Buttons = true
			}
		}
		if f, err := os.Open(d.Path); err == nil {
			d.Readable = true
			f.Close()
		} else {
			d.Err = err.Error()
		}
		out = append(out, d)
	}
	return out
}

type evdevReader struct {
	f        *os.File
	buf      []byte
	off, end int
}

// evSize: struct input_event: a timeval (two longs), type, code (u16 each), value (s32).
var evSize = 2*(bits.UintSize/8) + 8

func (platformClicker) Open(d clickerDev, grab bool) (clickerReader, error) {
	// Opened in Go's poller (an evdev node can be polled), so Close wakes a blocked Read.
	f, err := os.OpenFile(d.Path, os.O_RDONLY, 0)
	if err != nil {
		return nil, err
	}
	if grab {
		rc, err := f.SyscallConn()
		if err != nil {
			f.Close()
			return nil, err
		}
		var ierr error
		_ = rc.Control(func(fd uintptr) {
			if _, _, e := syscall.Syscall(syscall.SYS_IOCTL, fd, eviocgrab, 1); e != 0 {
				ierr = e
			}
		})
		if ierr != nil {
			f.Close()
			if errors.Is(ierr, syscall.EBUSY) {
				return nil, fmt.Errorf("EVIOCGRAB: %w", errClickerBusy)
			}
			return nil, fmt.Errorf("EVIOCGRAB: %w", ierr)
		}
	}
	return &evdevReader{f: f, buf: make([]byte, evSize*64)}, nil
}

// Next: the next EV_KEY event (the rest: EV_SYN, EV_MSC scancodes, EV_REL is skipped).
func (r *evdevReader) Next() (rawKey, error) {
	for {
		e, err := r.NextRaw()
		if err != nil {
			return rawKey{}, err
		}
		if e.Type == evTypeKey {
			return rawKey{Code: e.Code, Value: e.Value}, nil
		}
	}
}

// NextRaw: the next event of any type (a passed-through pointer node: clicker.go readPass).
func (r *evdevReader) NextRaw() (rawEvent, error) {
	for {
		if r.end-r.off >= evSize {
			e := r.buf[r.off : r.off+evSize]
			r.off += evSize
			return rawEvent{Type: binary.LittleEndian.Uint16(e[evSize-8:]), Code: binary.LittleEndian.Uint16(e[evSize-6:]), Value: int32(binary.LittleEndian.Uint32(e[evSize-4:]))}, nil
		}
		n, err := r.f.Read(r.buf)
		if err != nil {
			return rawEvent{}, err
		}
		r.off, r.end = 0, n
	}
}

// ---------------------------------------------------------------- the air mouse's pass-through (N6)

const (
	clickerCanPass  = true
	clickerPassNote = ""
	relWheelHiRes   = 0x0b
	relHWheelHiRes  = 0x0c
)

// clickerUinputPath: /dev/uinput, or KRIYA_HOST_UINPUT (as the desk's absolute pointer; tests point it elsewhere).
func clickerUinputPath() string {
	if p := os.Getenv("KRIYA_HOST_UINPUT"); p != "" {
		return p
	}
	return "/dev/uinput"
}

// uinputRel: a relative mouse like the presenter's own pointer node ("Kriya Host clicker pointer"): REL_X / REL_Y,
// the wheels, and the five buttons (BTN_LEFT is declared, so udev calls it a mouse, but never sent: it is Talk).
type uinputRel struct {
	w io.Writer
	c io.Closer
}

func (u *uinputRel) Write(evs []rawEvent) error {
	b := make([]byte, 0, len(evs)*24)
	for _, e := range evs {
		b = append(b, inputEvent(e.Type, e.Code, e.Value)...)
	}
	_, err := u.w.Write(b)
	return err
}

func (u *uinputRel) Close() error { return u.c.Close() }

func platformPointerOpen() (clickerPointerOut, error) {
	path := clickerUinputPath()
	f, err := os.OpenFile(path, os.O_WRONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, fmt.Errorf("%s: %w (the desk's setup gives this user /dev/uinput: docs/DESKTOP-CONTROL.md)", path, err)
	}
	fd := f.Fd()
	fail := func(what string, err error) (clickerPointerOut, error) {
		f.Close()
		return nil, fmt.Errorf("uinput %s: %v", what, err)
	}
	set := [][2]uintptr{{uiSetEvBit, evKey}, {uiSetEvBit, evRel}}
	for _, b := range []uintptr{ckBtnLeft, ckBtnRight, ckBtnMiddle, ckBtnSide, ckBtnExtra} {
		set = append(set, [2]uintptr{uiSetKeyBit, b})
	}
	for _, r := range []uintptr{ckRelX, ckRelY, relWheel, relHWheel, relWheelHiRes, relHWheelHiRes} {
		set = append(set, [2]uintptr{uiSetRelBit, r})
	}
	for _, x := range set {
		if err := ioctl(fd, x[0], x[1]); err != nil {
			return fail("setup", err)
		}
	}
	s := uinputSetup{Bustype: 0x06 /* BUS_VIRTUAL */, Vendor: 0x4b52, Product: 0x0088, Version: 1}
	copy(s.Name[:], "Kriya Host clicker pointer")
	if err := ioctl(fd, uiDevSetup, uintptr(unsafe.Pointer(&s))); err != nil {
		return fail("dev setup", err)
	}
	if err := ioctl(fd, uiDevCreate, 0); err != nil {
		return fail("create", err)
	}
	return &uinputRel{w: f, c: closerFunc(func() error { _ = ioctl(fd, uiDevDestroy, 0); return f.Close() })}, nil
}

func (r *evdevReader) Close() error { return r.f.Close() } // closing releases the grab

func clickerPermissionHintOS(d clickerDev) string { return linuxUdevHint(d.VID, d.PID) }

func clickerListNote() string {
	if os.Geteuid() == 0 {
		return ""
	}
	for _, d := range (platformClicker{}).List() {
		if !d.Readable {
			return "\nSome devices can't be read by this user: " + strings.SplitN(linuxUdevHint(0, 0), "\n", 2)[0] + " (kriya-host clicker learn --vid … --pid … prints the rule for it)"
		}
	}
	return ""
}

func clickerAfterLearnNote(d ClickerDevice) string {
	for _, x := range (platformClicker{}).List() {
		if x.VID == d.VID && x.PID == d.PID && !x.Readable {
			return linuxUdevHint(d.VID, d.PID)
		}
	}
	return ""
}

// ---------------------------------------------------------------- hold to talk: the pointer's hidraw (R5)

// clickerHidrawDevRoot: where the hidraw nodes are (tests point it elsewhere).
var clickerHidrawDevRoot = "/dev"

// clickerHidrawFor: the hidraw node of the HID interface an evdev node belongs to (/sys/class/input/eventN/device is
// the input device, its parent the HID device, which lists its hidraw node).
func clickerHidrawFor(d clickerDev) string {
	m, _ := filepath.Glob(filepath.Join(clickerSysRoot, filepath.Base(d.Path), "device", "device", "hidraw", "hidraw*"))
	if len(m) == 0 {
		return ""
	}
	sort.Strings(m)
	return filepath.Join(clickerHidrawDevRoot, filepath.Base(m[0]))
}

type hidrawReader struct {
	f   *os.File
	buf []byte
}

// Next: one report (a hidraw read returns one, with its report id first when the device numbers its reports).
func (h *hidrawReader) Next() ([]byte, error) {
	n, err := h.f.Read(h.buf)
	if err != nil {
		return nil, err
	}
	return append([]byte(nil), h.buf[:n]...), nil
}

func (h *hidrawReader) Close() error { return h.f.Close() }

// platformHoldOpen: the pointer node's hidraw, read only (nothing is grabbed or written: the desktop keeps it).
func platformHoldOpen(d clickerDev) (clickerHoldReader, string, error) {
	p := clickerHidrawFor(d)
	if p == "" {
		return nil, "", errClickerHoldNone
	}
	// In Go's poller (a hidraw node can be polled), so Close wakes a blocked Read.
	f, err := os.OpenFile(p, os.O_RDONLY, 0)
	if err != nil {
		return nil, p, err
	}
	return &hidrawReader{f: f, buf: make([]byte, 4096)}, p, nil
}
