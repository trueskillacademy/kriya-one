//go:build linux

package main

// Kriya Host's own absolute pointer (desk_pointer.go): a uinput device shaped like a VM's USB tablet (EV_ABS
// ABS_X/ABS_Y 0..32767, the three buttons, the wheels). udev calls such a device an absolute mouse, libinput maps it
// over the whole screen without acceleration, so a move lands exactly where it was asked. It needs write access to
// /dev/uinput (what ydotoold has; the desk's setup gives the user access: docs/DESKTOP-CONTROL.md).

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"syscall"
	"time"
	"unsafe"
)

const (
	evSyn, evKey, evRel, evAbs = 0x00, 0x01, 0x02, 0x03
	absX, absY                 = 0x00, 0x01
	relHWheel, relWheel        = 0x06, 0x08
	btnLeft, btnRight, btnMid  = 0x110, 0x111, 0x112

	// ioctl numbers: _IOW('U', n, size) = 1<<30 | size<<16 | 'U'<<8 | n
	uiDevCreate  = 0x5501
	uiDevDestroy = 0x5502
	uiDevSetup   = 0x405c5503 // struct uinput_setup: 92 bytes
	uiAbsSetup   = 0x401c5504 // struct uinput_abs_setup: 28 bytes
	uiSetEvBit   = 0x40045564
	uiSetKeyBit  = 0x40045565
	uiSetRelBit  = 0x40045566
	uiSetAbsBit  = 0x40045567
)

var absButtons = map[string]uint16{"left": btnLeft, "right": btnRight, "middle": btnMid}

// inputEvent: struct input_event on 64-bit Linux (amd64, arm64): timeval (2×8), type, code (2×2), value (4).
func inputEvent(typ, code uint16, value int32) []byte {
	b := make([]byte, 24)
	binary.LittleEndian.PutUint16(b[16:], typ)
	binary.LittleEndian.PutUint16(b[18:], code)
	binary.LittleEndian.PutUint32(b[20:], uint32(value))
	return b
}

func syn() []byte { return inputEvent(evSyn, 0, 0) }

type uinputAbs struct {
	w     io.Writer
	c     io.Closer
	sleep func(time.Duration)
}

func (u *uinputAbs) write(evs ...[]byte) error {
	_, err := u.w.Write(bytes.Join(evs, nil))
	return err
}

func (u *uinputAbs) move(fx, fy float64) error {
	return u.write(inputEvent(evAbs, absX, scaleAbs(fx)), inputEvent(evAbs, absY, scaleAbs(fy)), syn())
}

func (u *uinputAbs) button(name string, clicks int) error {
	code, ok := absButtons[name]
	if !ok {
		return fmt.Errorf("no button %q", name)
	}
	for i := 0; i < clicks; i++ {
		if err := u.write(inputEvent(evKey, code, 1), syn()); err != nil {
			return err
		}
		u.sleep(20 * time.Millisecond)
		if err := u.write(inputEvent(evKey, code, 0), syn()); err != nil {
			return err
		}
		if i+1 < clicks {
			u.sleep(60 * time.Millisecond)
		}
	}
	return nil
}

func (u *uinputAbs) wheel(dx, dy int) error {
	var evs [][]byte
	if dy != 0 {
		evs = append(evs, inputEvent(evRel, relWheel, int32(-dy))) // wheel up is positive; dy > 0 scrolls down
	}
	if dx != 0 {
		evs = append(evs, inputEvent(evRel, relHWheel, int32(dx)))
	}
	if len(evs) == 0 {
		return nil
	}
	return u.write(append(evs, syn())...)
}

func (u *uinputAbs) close() error { return u.c.Close() }

func ioctl(fd uintptr, req uintptr, arg uintptr) error {
	if _, _, e := syscall.Syscall(syscall.SYS_IOCTL, fd, req, arg); e != 0 {
		return e
	}
	return nil
}

// uinputSetup / absSetup: struct uinput_setup and struct uinput_abs_setup.
type uinputSetup struct {
	Bustype, Vendor, Product, Version uint16
	Name                              [80]byte
	FFEffectsMax                      uint32
}

type absSetup struct {
	Code                                            uint16
	_                                               uint16
	Value, Minimum, Maximum, Fuzz, Flat, Resolution int32
}

// openAbsDevice: create the device (path: /dev/uinput, or KRIYA_HOST_UINPUT).
func openAbsDevice(path string) (absDevice, error) {
	f, err := os.OpenFile(path, os.O_WRONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, fmt.Errorf("uinput: %v", err)
	}
	fd := f.Fd()
	fail := func(what string, err error) (absDevice, error) {
		f.Close()
		return nil, fmt.Errorf("uinput %s: %v", what, err)
	}
	for _, x := range [][2]uintptr{{uiSetEvBit, evKey}, {uiSetKeyBit, btnLeft}, {uiSetKeyBit, btnRight}, {uiSetKeyBit, btnMid}, {uiSetEvBit, evAbs}, {uiSetAbsBit, absX}, {uiSetAbsBit, absY}, {uiSetEvBit, evRel}, {uiSetRelBit, relWheel}, {uiSetRelBit, relHWheel}} {
		if err := ioctl(fd, x[0], x[1]); err != nil {
			return fail("setup", err)
		}
	}
	for _, code := range []uint16{absX, absY} {
		s := absSetup{Code: code, Maximum: absMax}
		if err := ioctl(fd, uiAbsSetup, uintptr(unsafe.Pointer(&s))); err != nil {
			return fail("abs setup", err)
		}
	}
	s := uinputSetup{Bustype: 0x06 /* BUS_VIRTUAL */, Vendor: 0x4b52, Product: 0x0087, Version: 1}
	copy(s.Name[:], "Kriya Host absolute pointer")
	if err := ioctl(fd, uiDevSetup, uintptr(unsafe.Pointer(&s))); err != nil {
		return fail("dev setup", err)
	}
	if err := ioctl(fd, uiDevCreate, 0); err != nil {
		return fail("create", err)
	}
	time.Sleep(300 * time.Millisecond) // the compositor picks the new device up
	return &uinputAbs{w: f, c: closerFunc(func() error { _ = ioctl(fd, uiDevDestroy, 0); return f.Close() }), sleep: time.Sleep}, nil
}

type closerFunc func() error

func (c closerFunc) Close() error { return c() }
