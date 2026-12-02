package main

import (
	"bufio"
	"encoding/hex"
	"errors"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// R5 (0.4.9): holding the Norwii's Talk button sends no button at all. The dongle turns its gyro pointer on and
// streams mouse reports (report 4, every ~10 ms, most of them all zero) for as long as the button is held; a short
// press is a BTN_LEFT click of ~50 ms. The kernel drops reports with no change, so the evdev node shows only the
// motion in the stream, and nothing at all while the hand is still: 0.4.8 never saw the hold. The fixture is the
// dongle's hidraw as captured on the desk (testdata/norwii-hold-hidraw.txt).

type holdReport struct {
	ms   int
	data []byte
}

func loadHoldFixture(t *testing.T) []holdReport {
	t.Helper()
	return loadHoldFile(t, "testdata/norwii-hold-hidraw.txt")
}

func loadHoldFile(t *testing.T, name string) []holdReport {
	t.Helper()
	f, err := os.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var out []holdReport
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		ms, rest, _ := strings.Cut(line, " ")
		n, err := strconv.Atoi(ms)
		if err != nil {
			t.Fatalf("%q: %v", line, err)
		}
		b, err := hex.DecodeString(strings.ReplaceAll(rest, " ", ""))
		if err != nil {
			t.Fatalf("%q: %v", line, err)
		}
		out = append(out, holdReport{n, b})
	}
	return out
}

// The captured sequence: the five clicks are not holds; each of the two holds is one Talk down, and one release
// shortly after its stream ends.
func TestAirHoldDetectorNorwiiCapture(t *testing.T) {
	reps := loadHoldFixture(t)
	t0 := time.Unix(1_800_000_000, 0)
	at := func(ms int) time.Time { return t0.Add(time.Duration(ms) * time.Millisecond) }
	var d airHoldDetector
	type got struct {
		down bool
		ms   int
	}
	var evs []got
	record := func(es []airHoldEvent, now time.Time) {
		for _, e := range es {
			evs = append(evs, got{e == airHoldDown, int(now.Sub(t0) / time.Millisecond)})
		}
	}
	for _, r := range reps {
		// The release comes from the quiet: the manager's timer asks at the deadline.
		if dl, ok := d.deadline(); ok && !at(r.ms).Before(dl) {
			record(d.idle(dl), dl)
		}
		record(d.report(at(r.ms), r.data), at(r.ms))
	}
	if dl, ok := d.deadline(); ok {
		record(d.idle(dl), dl)
	}
	// First hold: its stream is 4190–7889 ms; the second: 10029–13309 ms (fixture times).
	want := []struct {
		down       bool
		from, till int
	}{{true, 4190, 4260}, {false, 7889, 7889 + 300}, {true, 10029, 10100}, {false, 13309, 13309 + 300}}
	if len(evs) != len(want) {
		t.Fatalf("events %+v, want %d (two holds, down and up each)", evs, len(want))
	}
	for i, w := range want {
		if evs[i].down != w.down || evs[i].ms < w.from || evs[i].ms > w.till {
			t.Errorf("event %d: %+v, want down=%v within %d–%d ms", i, evs[i], w.down, w.from, w.till)
		}
	}
}

// A plain air mouse moving (reports with motion, none all zero) and a quick double click are not holds.
func TestAirHoldDetectorNotAHold(t *testing.T) {
	t0 := time.Unix(1_800_000_000, 0)
	var d airHoldDetector
	for i := 0; i < 100; i++ {
		if es := d.report(t0.Add(time.Duration(i*8)*time.Millisecond), []byte{4, 0, 3, 0xf0, 0xff, 0}); len(es) != 0 {
			t.Fatalf("motion at report %d: %v", i, es)
		}
	}
	d = airHoldDetector{}
	// Clicks as fast as the dongle sends them (~50 ms each, the next one a moment after the release).
	click := [][]byte{{4, 1, 0, 0, 0, 0}, {4, 0, 0, 0, 0, 0}, {4, 1, 0, 0, 0, 0}, {4, 0, 0, 0, 0, 0}, {4, 1, 0, 0, 0, 0}, {4, 0, 0, 0, 0, 0}}
	for i, b := range click {
		if es := d.report(t0.Add(time.Duration(i*45)*time.Millisecond), b); len(es) != 0 {
			t.Fatalf("double click at %d: %v", i, es)
		}
	}
}

// fakeHold: the hidraw reports of the presenter's pointer interface, at the pace given.
type fakeHold struct {
	ch   chan []byte
	done chan struct{}
	once sync.Once
}

func (h *fakeHold) Next() ([]byte, error) {
	select {
	case b := <-h.ch:
		return b, nil
	case <-h.done:
		return nil, errors.New("closed")
	}
}
func (h *fakeHold) Close() error { h.once.Do(func() { close(h.done) }); return nil }

// Through the manager: the pointer node passed through (BTN_LEFT clicks are Talk as before) and its hidraw read beside
// it; a hold there is Talk down, then Talk's release ~0.15 s after the stream ends: the panel's push to talk.
func TestClickerAirHoldTalk(t *testing.T) {
	out := &fakeOut{}
	withPointer(t, out, nil)
	h := &fakeHold{ch: make(chan []byte, 64), done: make(chan struct{})}
	opened := ""
	old := clickerHoldOpen
	clickerHoldOpen = func(d clickerDev) (clickerHoldReader, string, error) {
		opened = d.Path
		return h, "hidraw1", nil
	}
	t.Cleanup(func() { clickerHoldOpen = old })
	src := &rawSrc{hold: true, nodes: []*rawNode{{dev: norwiiMouse}, {dev: norwiiKb}}}
	c := &collector{}
	m := newClickerManager(src, func() *ClickerConfig { return norwiiCfg("") }, c.emit, t.Logf)
	m.scan()
	defer m.closeAll()
	if opened != norwiiMouse.Path {
		t.Fatalf("hold reader opened for %q, want the pointer node %q", opened, norwiiMouse.Path)
	}
	// A click on hidraw (its BTN_LEFT reaches Kriya from evdev): nothing from here.
	h.ch <- []byte{4, 1, 0, 0, 0, 0}
	time.Sleep(45 * time.Millisecond)
	h.ch <- []byte{4, 0, 0, 0, 0, 0}
	time.Sleep(300 * time.Millisecond)
	if evs := c.events(); len(evs) != 0 {
		t.Fatalf("a click on hidraw: %+v", evs)
	}
	// Held still for ~0.4 s: all-zero reports every 10 ms, a little motion in between.
	start := time.Now()
	for i := 0; i < 40; i++ {
		b := []byte{4, 0, 0, 0, 0, 0}
		if i%7 == 3 {
			b = []byte{4, 0, 0xff, 0x0f, 0, 0}
		}
		h.ch <- b
		time.Sleep(10 * time.Millisecond)
	}
	held := time.Since(start)
	waitAir(t, "talk down and up", func() bool { return len(c.events()) >= 2 })
	evs := c.events()
	if len(evs) != 2 || evs[0].Type != "action" || evs[0].Action != "talk" || evs[0].Phase != "down" || evs[1].Type != "action-up" || evs[1].Action != "talk" {
		t.Fatalf("hold: %+v, want talk down then action-up", evs)
	}
	if evs[1].At-evs[0].At < held.Milliseconds()-100 {
		t.Errorf("released after %d ms, held ~%d ms", evs[1].At-evs[0].At, held.Milliseconds())
	}
	// Unplugged (the reader ends) while held: let go.
	for i := 0; i < 6; i++ {
		h.ch <- []byte{4, 0, 0, 0, 0, 0}
		time.Sleep(10 * time.Millisecond)
	}
	waitAir(t, "talk down", func() bool { return len(c.events()) == 3 })
	m.closeAll()
	waitAir(t, "talk up after close", func() bool { return len(c.events()) == 4 })
	if e := c.events()[3]; e.Type != "action-up" {
		t.Fatalf("after close: %+v", e)
	}
}

// No permission for the hidraw node: the click stays Talk; the log says what to run (once).
func TestClickerAirHoldNoAccess(t *testing.T) {
	withPointer(t, &fakeOut{}, nil)
	old := clickerHoldOpen
	clickerHoldOpen = func(d clickerDev) (clickerHoldReader, string, error) {
		return nil, "/dev/hidraw1", os.ErrPermission
	}
	t.Cleanup(func() { clickerHoldOpen = old })
	var mu sync.Mutex
	var logs []string
	src := &rawSrc{hold: true, nodes: []*rawNode{{dev: norwiiMouse}}}
	m := newClickerManager(src, func() *ClickerConfig { return norwiiCfg("") }, func(any) {}, func(f string, a ...any) {
		mu.Lock()
		logs = append(logs, f)
		mu.Unlock()
	})
	m.scan()
	m.scan()
	defer m.closeAll()
	mu.Lock()
	defer mu.Unlock()
	n := 0
	for _, l := range logs {
		if strings.Contains(l, "hold") {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("hold logs %d, want 1: %q", n, logs)
	}
	if _, ok := m.open[norwiiMouse.Path]; !ok {
		t.Fatal("the pointer node should stay open without its hidraw")
	}
	// The udev rule added meanwhile: the next scan reads it, without a restart.
	h := &fakeHold{ch: make(chan []byte, 1), done: make(chan struct{})}
	clickerHoldOpen = func(d clickerDev) (clickerHoldReader, string, error) { return h, "/dev/hidraw1", nil }
	mu.Unlock()
	m.scan()
	mu.Lock()
	m.mu.Lock()
	got := m.open[norwiiMouse.Path].hold
	m.mu.Unlock()
	if got != h {
		t.Fatal("the hidraw node not read after access was given")
	}
}
