package main

// Hold to talk on an air mouse that sends no button while held (R5, 0.4.9). The Norwii BLE Presenter Dongle
// (3243:03f2) clicks BTN_LEFT for ~50 ms on a short press of its Talk button. While that button is held it sends no
// button at all: it turns its gyro pointer on and streams mouse reports every ~10 ms, most of them all zero (no
// motion), until the button is let go. The kernel drops reports with no change, so the evdev node shows only the
// motion in that stream (nothing while the hand is still), and the hold never reached Kriya in 0.4.8.
// The presenter's own HID reports (Linux: the hidraw node of the pointer's interface, read beside the evdev node; a
// hidraw read takes nothing from anyone) show the stream: reports ~10 ms apart, three all-zero ones in a row, are
// the button held (Talk down); the stream going quiet is its release (Talk up). A plain air mouse never sends an
// all-zero report (it reports a change), and a click is a press and one all-zero release: neither is a hold.

import (
	"errors"
	"fmt"
	"os"
	"time"
)

const (
	airHoldGap   = 60 * time.Millisecond  // reports further apart than this are not one stream
	airHoldQuiet = 150 * time.Millisecond // a held stream this long quiet: the button was let go
	// All-zero reports in a row (no button, no motion: held still, ~20 ms of stream) that make a hold. A click's
	// release is one all-zero report after its press, so clicks as fast as one can press never make two in a row.
	airHoldZeros = 3
)

type airHoldEvent int

const (
	airHoldDown airHoldEvent = iota + 1
	airHoldUp
)

func (e airHoldEvent) String() string {
	if e == airHoldDown {
		return "down"
	}
	return "up"
}

// airHoldDetector: one interface's HID reports (with their report id first) → hold down / up. Pure, for the tests.
type airHoldDetector struct {
	last  time.Time
	zeros int // all-zero reports in a row, in this stream
	held  bool
}

// zeroReport: nothing after the report id (no buttons, no motion, no wheel).
func zeroReport(b []byte) bool {
	if len(b) < 2 {
		return false
	}
	for _, x := range b[1:] {
		if x != 0 {
			return false
		}
	}
	return true
}

// report: a report at `at`.
func (d *airHoldDetector) report(at time.Time, b []byte) []airHoldEvent {
	var out []airHoldEvent
	if d.held && at.Sub(d.last) >= airHoldQuiet {
		out = append(out, d.idle(at)...)
	}
	if d.held {
		d.last = at
		return out
	}
	if d.last.IsZero() || at.Sub(d.last) > airHoldGap {
		d.zeros = 0
	}
	d.last = at
	if !zeroReport(b) {
		d.zeros = 0
		return out
	}
	d.zeros++
	if d.zeros >= airHoldZeros {
		d.held = true
		out = append(out, airHoldDown)
	}
	return out
}

// deadline: when idle should be asked (a hold is on), and whether there is one.
func (d *airHoldDetector) deadline() (time.Time, bool) {
	if !d.held {
		return time.Time{}, false
	}
	return d.last.Add(airHoldQuiet), true
}

// idle: no report until now: a hold quiet for airHoldQuiet is over.
func (d *airHoldDetector) idle(now time.Time) []airHoldEvent {
	if !d.held || now.Sub(d.last) < airHoldQuiet {
		return nil
	}
	d.held, d.zeros = false, 0
	return []airHoldEvent{airHoldUp}
}

// clickerHoldReader: the HID reports of a presenter's pointer interface, one per Next.
type clickerHoldReader interface {
	Next() ([]byte, error)
	Close() error
}

// clickerHoldOpen: the hold reader for a passed-through pointer node, and its path (Linux: its hidraw node). An error
// means there is none (no access, or not this platform: errClickerHoldNone, said nowhere). Tests swap it.
var clickerHoldOpen = platformHoldOpen

var errClickerHoldNone = errors.New("no hold reader on this platform")

// watchHold: the pointer node o's hold reader; a hold is Talk down, its end Talk up (through the gate, like the click).
func (m *clickerManager) watchHold(o *clickerOpen, hr clickerHoldReader, path string) {
	type rep struct {
		b   []byte
		at  time.Time
		err error
	}
	ch := make(chan rep, 64)
	go func() {
		for {
			b, err := hr.Next()
			ch <- rep{b, time.Now(), err}
			if err != nil {
				return
			}
		}
	}()
	var d airHoldDetector
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	apply := func(es []airHoldEvent) {
		for _, e := range es {
			m.holdTalk(path, e == airHoldDown)
		}
		if dl, ok := d.deadline(); ok {
			timer.Reset(time.Until(dl))
		}
	}
	for {
		select {
		case r := <-ch:
			if r.err != nil {
				timer.Stop()
				m.mu.Lock()
				if m.gate.forget(path) {
					m.talkUpLocked(o)
				}
				m.mu.Unlock()
				return
			}
			apply(d.report(r.at, r.b))
		case now := <-timer.C:
			apply(d.idle(now))
		}
	}
}

// holdTalk: a hold's start or end through the gate (a click on the evdev node at the same moment is one Talk).
func (m *clickerManager) holdTalk(path string, down bool) {
	v := int32(0)
	if down {
		v = 1
	}
	now := time.Now()
	m.mu.Lock()
	send, isDown := m.gate.press(path, v, now)
	since := now.Sub(m.holdAt)
	if down {
		m.holdAt = now
	}
	m.mu.Unlock()
	if send {
		m.emitEv(airTalkEvent(isDown), true)
	}
	// What the panel got, in the journal (R5d: a hold that seemed to end early can be checked here).
	switch {
	case down && send:
		m.logf("%s: Talk held: push to talk down", path)
	case down:
		m.logf("%s: Talk held, but a press is already down: dropped", path)
	case send:
		m.logf("%s: Talk let go after %.1f s: push to talk up", path, since.Seconds())
	}
}

// openHold: start the hold reader beside a passed-through pointer node (once per node; a failure said once).
func (m *clickerManager) openHold(o *clickerOpen) {
	hr, path, err := clickerHoldOpen(o.dev)
	if err != nil {
		if errors.Is(err, errClickerHoldNone) {
			return
		}
		key := o.dev.Path + "#hold"
		m.mu.Lock()
		if m.errs[key] != err.Error() {
			m.errs[key] = err.Error()
			hint := ""
			if errors.Is(err, os.ErrPermission) {
				hint = "; " + clickerHoldHint(o.dev)
			}
			m.logf("%s (%s): hold to talk needs %s: %v%s", o.dev.Path, o.dev.Name, path, err, hint)
		}
		m.mu.Unlock()
		return
	}
	m.mu.Lock()
	delete(m.errs, o.dev.Path+"#hold")
	if m.open[o.dev.Path] != o {
		m.mu.Unlock()
		_ = hr.Close()
		return
	}
	o.hold = hr
	m.mu.Unlock()
	m.logf("%s: reading %s too (holding the click is push to talk)", o.dev.Path, path)
	go m.watchHold(o, hr, path)
}

// clickerHoldHint: the udev rule that lets this user read the presenter's hidraw nodes.
func clickerHoldHint(d clickerDev) string {
	return fmt.Sprintf(`once: echo 'SUBSYSTEM=="hidraw", ATTRS{idVendor}=="%04x", ATTRS{idProduct}=="%04x", TAG+="uaccess"' | sudo tee /etc/udev/rules.d/71-kriya-clicker-hidraw.rules && sudo udevadm control --reload && sudo udevadm trigger --subsystem-match=hidraw`, d.VID, d.PID)
}

// close: the node's readers (the evdev node, and its hold reader).
func (o *clickerOpen) close() {
	_ = o.r.Close()
	if o.hold != nil {
		_ = o.hold.Close()
	}
}
