package main

// Pointer moves that land where they should (item 87). ydotool's `mousemove --absolute` is a relative move from the
// corner, so the desktop's pointer acceleration scales it: clicks landed off target or nowhere. The RemoteDesktop
// portal moves absolutely (its stream); without it Kriya Host makes its own absolute pointer, a uinput device like
// a VM's tablet (desk_uinput_linux.go: ABS_X/ABS_Y over the whole screen, no acceleration), and keeps ydotool for
// keys and text. Coordinates are screenshot pixels: the screen's size comes from the last screenshot (kept in
// ~/.kriya-host/desktop/screen.json across restarts). After a move the pointer is read back where a client can read
// it (an X11 session) and a miss is moved again once, then refused (never a click in the wrong place); on Wayland the
// result says how sure the position is: "absolute" (the portal, uinput) or "unverified" (ydotool's relative move).

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// absDevice: an absolute pointer: moves are fractions of the screen (0..1).
type absDevice interface {
	move(fx, fy float64) error
	button(name string, clicks int) error
	wheel(dx, dy int) error
	close() error
}

type absInput struct {
	d   *deskCtl
	dev absDevice
	kb  deskInput // ydotool: keys and text
}

func (a *absInput) name() string { return "uinput" }

func (a *absInput) pointer(x, y int) error {
	w, h := a.d.screenSize()
	if w <= 0 || h <= 0 {
		return &codedErr{"no_screen_size", "the screen's size is not known yet: take a desktop_screenshot first (its pixels are the coordinates)"}
	}
	return a.dev.move((float64(x)+0.5)/float64(w), (float64(y)+0.5)/float64(h))
}

func (a *absInput) click(button string, clicks int) error { return a.dev.button(button, clicks) }
func (a *absInput) keys(chord []keySpec) error            { return a.kb.keys(chord) }
func (a *absInput) text(s string) error                   { return a.kb.text(s) }
func (a *absInput) scroll(dx, dy int) error               { return a.dev.wheel(dx, dy) }

// withAbs: ydotool with the absolute pointer when /dev/uinput can be opened (tried again a minute after a failure).
func (d *deskCtl) withAbs(keys deskInput) deskInput {
	if d.abs == nil && (d.absTried.IsZero() || time.Since(d.absTried) > time.Minute) {
		d.absTried = time.Now()
		d.abs, d.absErr = openAbsDevice(d.uinput)
		if d.absErr != nil {
			d.log("desktop: no absolute pointer (%v): ydotool's relative moves, unverified", d.absErr)
		}
	}
	if d.abs != nil {
		return &absInput{d: d, dev: d.abs, kb: keys}
	}
	return keys
}

func (d *deskCtl) closeAbs() {
	if d.abs != nil {
		_ = d.abs.close()
		d.abs = nil
		d.absTried = time.Time{}
	}
}

type screenFile struct {
	W int `json:"w"`
	H int `json:"h"`
}

func screenPath() string { return filepath.Join(deskDir(), "screen.json") }

// screenSize: the screen in screenshot pixels (the last screenshot; else the one kept on disk).
func (d *deskCtl) screenSize() (int, int) {
	if d.shotW > 0 && d.shotH > 0 {
		return d.shotW, d.shotH
	}
	var s screenFile
	if b, err := os.ReadFile(screenPath()); err == nil && json.Unmarshal(b, &s) == nil && s.W > 0 && s.H > 0 {
		d.shotW, d.shotH = s.W, s.H
	}
	return d.shotW, d.shotH
}

func (d *deskCtl) keepScreenSize(w, h int) {
	var old screenFile
	if b, err := os.ReadFile(screenPath()); err == nil && json.Unmarshal(b, &old) == nil && old.W == w && old.H == h {
		return
	}
	if os.MkdirAll(deskDir(), 0o700) == nil {
		b, _ := json.Marshal(screenFile{w, h})
		_ = os.WriteFile(screenPath(), b, 0o600)
	}
}

// pointerTo: move, then check where the pointer is (where it can be read). Returns how sure the position is:
// "verified" | "absolute" | "unverified".
func (d *deskCtl) pointerTo(in deskInput, x, y int) (string, error) {
	if err := in.pointer(x, y); err != nil {
		return "", err
	}
	sure := "absolute"
	if in.name() == "ydotool" {
		sure = "unverified"
	}
	if d.session == "" {
		d.hello()
	}
	if d.session != "x11" {
		return sure, nil // on Wayland no client can read the pointer
	}
	for attempt := 0; attempt < 2; attempt++ {
		r, err := d.hcall("pointer_pos", nil, 3*time.Second)
		if err != nil || r["x"] == nil {
			return sure, nil
		}
		px, py := dnum(r["x"]), dnum(r["y"])
		if iabs(px-x) <= 3 && iabs(py-y) <= 3 {
			return "verified", nil
		}
		if attempt == 1 {
			return "", &codedErr{"pointer_miss", fmt.Sprintf("the pointer went to %d, %d, not %d, %d: not clicked. Take a desktop_screenshot and try again (or click the element by its number)", px, py, x, y)}
		}
		if err := in.pointer(x, y); err != nil {
			return "", err
		}
	}
	return sure, nil
}

func iabs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}

// absMax is the uinput pointer's axis range (0..absMax on ABS_X/ABS_Y, like a VM's tablet).
const absMax = 32767

// scaleAbs turns a screen fraction (0..1, clamped) into the absolute device's axis value.
func scaleAbs(f float64) int32 {
	if f < 0 {
		f = 0
	}
	if f > 1 {
		f = 1
	}
	return int32(f*absMax + 0.5)
}
