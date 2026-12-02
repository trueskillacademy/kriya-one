package main

import (
	"testing"
	"time"
)

// R5d (0.4.9): the founder held Talk ~18 s, then ~9 s (desk capture 17:08, testdata/norwii-long-holds-hidraw.txt).
// The dongle streams report 4 for the whole hold (never more than ~30 ms apart, about a quarter of them gyro jitter),
// so each hold is one Talk down at its start and one Talk up just after its end: nothing in between.
func TestAirHoldDetectorLongHolds(t *testing.T) {
	reps := loadHoldFile(t, "testdata/norwii-long-holds-hidraw.txt")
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
		if dl, ok := d.deadline(); ok && !at(r.ms).Before(dl) {
			record(d.idle(dl), dl)
		}
		record(d.report(at(r.ms), r.data), at(r.ms))
	}
	if dl, ok := d.deadline(); ok {
		record(d.idle(dl), dl)
	}
	// Hold 1: stream 0–18070 ms; hold 2: 22751–31831 ms.
	want := []struct {
		down       bool
		from, till int
	}{{true, 0, 100}, {false, 18070, 18070 + 300}, {true, 22751, 22751 + 100}, {false, 31831, 31831 + 300}}
	if len(evs) != len(want) {
		t.Fatalf("events %+v, want %d (two holds, down and up each)", evs, len(want))
	}
	for i, w := range want {
		if evs[i].down != w.down || evs[i].ms < w.from || evs[i].ms > w.till {
			t.Errorf("event %d: %+v, want down=%v within %d–%d ms", i, evs[i], w.down, w.from, w.till)
		}
	}
}
