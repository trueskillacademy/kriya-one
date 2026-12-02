package main

// Batch 21, item 87 (desk control fast and reliable): the state the new parts of the desktop call keep, the extra
// ops (Kriya's Chrome through CDP), and the timing log: every step's time, split by phase (each helper call, the
// launch, the CDP calls), in the result (`ms`, `timing`) and one JSON line per step in
// ~/.kriya-host/desktop/steps.log (op, ok, code, via, ms, phases: never the text typed or read).

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type deskExt struct {
	launcher  *appLauncher
	pending   map[string]pendingLaunch
	openWait  time.Duration // how long open waits for the new window
	pollEvery time.Duration
	abs       absDevice // the absolute pointer (uinput), nil until opened
	absErr    error     // why it could not be opened (not retried every step)
	absTried  time.Time
	uinput    string            // its device path (KRIYA_HOST_UINPUT, else /dev/uinput)
	webGen    map[string]string // CDP page id → the generation of its last element list
	rec       stepRec
	stepLog   string // "" : none
}

func (d *deskCtl) initExt() {
	d.launcher = newAppLauncher()
	d.pending = map[string]pendingLaunch{}
	d.openWait = 20 * time.Second
	d.pollEvery = 300 * time.Millisecond
	d.webGen = map[string]string{}
	d.uinput = os.Getenv("KRIYA_HOST_UINPUT")
	if d.uinput == "" {
		d.uinput = "/dev/uinput"
	}
	d.stepLog = filepath.Join(deskDir(), "steps.log")
}

// runExt: the ops of item 87 (ok=false: not one of them).
func (d *deskCtl) runExt(op string, a map[string]any) (map[string]any, bool, error) {
	var res map[string]any
	var err error
	switch op {
	case "web_read":
		res, err = d.webRead(a)
	case "web_click":
		res, err = d.webClick(a)
	case "web_type":
		res, err = d.webType(a)
	case "web_goto":
		res, err = d.webGoto(a)
	default:
		return nil, false, nil
	}
	return res, true, err
}

// ---------------------------------------------------------------- timing

type stepRec struct {
	mu     sync.Mutex
	on     bool
	start  time.Time
	last   time.Time
	phases []string
}

func (r *stepRec) begin() {
	r.mu.Lock()
	r.on, r.start, r.last, r.phases = true, time.Now(), time.Now(), nil
	r.mu.Unlock()
}

func (r *stepRec) add(name string, dur time.Duration) {
	r.mu.Lock()
	if r.on && len(r.phases) < 40 {
		r.phases = append(r.phases, fmt.Sprintf("%s %d", name, dur.Milliseconds()))
		r.last = time.Now()
	}
	r.mu.Unlock()
}

func (r *stepRec) end() (time.Duration, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.on = false
	return time.Since(r.start), strings.Join(r.phases, " · ")
}

// mark: a phase that ends now (since the last helper call or mark).
func (d *deskCtl) mark(name string) {
	d.rec.mu.Lock()
	since := d.rec.last
	d.rec.mu.Unlock()
	if !since.IsZero() {
		d.rec.add(name, time.Since(since))
	}
}

// hcall: a helper call, timed.
func (d *deskCtl) hcall(op string, args map[string]any, timeout time.Duration) (map[string]any, error) {
	t := time.Now()
	r, err := d.helper.call(op, args, timeout)
	d.rec.add(op, time.Since(t))
	return r, err
}

// finishStep: the step's time in its result and the log.
func (d *deskCtl) finishStep(op string, res map[string]any) {
	total, phases := d.rec.end()
	res["ms"] = total.Milliseconds()
	if phases != "" {
		res["timing"] = phases
	}
	if op != "status" {
		d.log("desktop: %s %v %dms (%s)", op, res["ok"], total.Milliseconds(), phases)
	}
	if d.stepLog == "" {
		return
	}
	line := map[string]any{"at": time.Now().UTC().Format(time.RFC3339Nano), "op": op, "ok": res["ok"], "ms": total.Milliseconds(), "phases": phases}
	for _, k := range []string{"code", "via", "pointer"} {
		if v, ok := res[k]; ok {
			line[k] = v
		}
	}
	b, _ := json.Marshal(line)
	if st, err := os.Stat(d.stepLog); err == nil && st.Size() > 1<<20 {
		_ = os.Rename(d.stepLog, d.stepLog+".1")
	}
	if err := os.MkdirAll(filepath.Dir(d.stepLog), 0o700); err == nil {
		if f, err := os.OpenFile(d.stepLog, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			_, _ = f.Write(append(b, '\n'))
			_ = f.Close()
		}
	}
}
