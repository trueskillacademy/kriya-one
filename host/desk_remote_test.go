package main

// Kriya One's Computer control switch (desk_remote.go): desktop_setup turns desktop control on and off from Kriya,
// a local `kriya-host desktop disable` wins over a remote "on", the caps say so (and go out at once), and the
// `desktop` op "stop" hands control back to the user (the next steps refused) even without Kriya Desktop's dot.

import (
	"errors"
	"runtime"
	"testing"
)

func setupHome(t *testing.T) *int {
	t.Helper()
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("KRIYA_HOST_HOME", h+"/kh")
	sent := 0
	oldCaps, oldA11y := capsNow, deskA11y
	capsNow = func() { sent++ }
	deskA11y = func() error { return nil }
	t.Cleanup(func() { capsNow, deskA11y = oldCaps, oldA11y })
	return &sent
}

func TestDeskSetupOnAndOff(t *testing.T) {
	if !deskSupported() {
		t.Skip("desktop control is Linux only")
	}
	sent := setupHome(t)
	r, _ := opDesktopSetup(map[string]any{"enabled": "yes"})
	want(t, r.(map[string]any), false, "bad_args")
	r, _ = opDesktopSetup(map[string]any{"enabled": true})
	m := r.(map[string]any)
	want(t, m, true, "")
	if !loadDeskConfig().Enabled || m["a11y"] != true || *sent != 1 {
		t.Fatalf("on: %v, config %+v, caps sent %d", m, loadDeskConfig(), *sent)
	}
	if c := deskCapsInfo(); c["enabled"] != true || c["supported"] != true || c["input"] != "auto" {
		t.Fatalf("caps: %v", c)
	}
	r, _ = opDesktopSetup(map[string]any{"enabled": false})
	want(t, r.(map[string]any), true, "")
	if loadDeskConfig().Enabled || *sent != 2 {
		t.Fatalf("off: %+v", loadDeskConfig())
	}
	if c := deskCapsInfo(); c["enabled"] != false || c["localOff"] != nil {
		t.Fatalf("caps off: %v", c)
	}
}

func TestDeskSetupA11yFailureStillOn(t *testing.T) {
	if !deskSupported() {
		t.Skip("Linux only")
	}
	setupHome(t)
	deskA11y = func() error { return errors.New("gsettings is not installed") }
	r, _ := opDesktopSetup(map[string]any{"enabled": true})
	m := r.(map[string]any)
	want(t, m, true, "")
	if m["a11y"] != false || m["a11yError"] != "gsettings is not installed" {
		t.Fatalf("%v", m)
	}
}

func TestDeskSetupLocalOffWins(t *testing.T) {
	if !deskSupported() {
		t.Skip("Linux only")
	}
	setupHome(t)
	if err := saveDeskConfig(&deskConfig{Enabled: false, LocalOff: true, Input: "auto"}); err != nil {
		t.Fatal(err)
	}
	r, _ := opDesktopSetup(map[string]any{"enabled": true})
	want(t, r.(map[string]any), false, "local_off")
	if loadDeskConfig().Enabled {
		t.Fatal("a local off stays off")
	}
	if c := deskCapsInfo(); c["localOff"] != true {
		t.Fatalf("caps: %v", c)
	}
	// off is always taken
	r, _ = opDesktopSetup(map[string]any{"enabled": false})
	want(t, r.(map[string]any), true, "")
}

func TestDeskSetupUnsupportedOS(t *testing.T) {
	if deskSupported() {
		if c := deskCapsInfo(); c["supported"] != true {
			t.Fatalf("%s: %v", runtime.GOOS, c)
		}
		return
	}
	setupHome(t)
	r, _ := opDesktopSetup(map[string]any{"enabled": true})
	want(t, r.(map[string]any), false, "unsupported")
	if c := deskCapsInfo(); c["supported"] != false || c["enabled"] != false {
		t.Fatalf("%v", c)
	}
}

func TestDeskStopHandsControlBack(t *testing.T) {
	d, fh, ck := testDesk(t, "portal")
	want(t, d.run("key", map[string]any{"keys": "ctrl+s"}), true, "")
	r := d.run("stop", nil)
	want(t, r, true, "")
	if r["wasDriving"] != true {
		t.Fatalf("stop: %v", r)
	}
	if f := driveState(t, d); f.Driving || f.Handback != "stopped from Kriya" {
		t.Fatalf("state.json: %+v", f)
	}
	n := len(fh.log())
	want(t, d.run("type", map[string]any{"text": "hello"}), false, "user_control")
	want(t, d.run("click", map[string]any{"x": 3.0, "y": 4.0}), false, "user_control")
	if len(fh.log()) != n+len("focused {}\n") {
		t.Fatalf("nothing typed after the stop:\n%s", fh.log()[n:])
	}
	ck.add(deskHoldAfter + deskRingWindow + 1)
	want(t, d.run("key", map[string]any{"keys": "ctrl+s"}), true, "")
	// stop works when desktop control is off too (nothing to stop, nothing refused)
	d.cfg.Enabled = false
	d.reload = nil
	want(t, d.run("stop", nil), true, "")
}

func TestDeskSetupOffStopsTheDriving(t *testing.T) {
	d, _, _ := testDesk(t, "portal")
	d.reload = func() { d.cfg = loadDeskConfig() }
	old := deskInst
	deskInst = d
	defer func() { deskInst = old }()
	sent := 0
	oldCaps := capsNow
	capsNow = func() { sent++ }
	defer func() { capsNow = oldCaps }()
	want(t, d.run("key", map[string]any{"keys": "ctrl+s"}), true, "")
	r, _ := opDesktopSetup(map[string]any{"enabled": false})
	want(t, r.(map[string]any), true, "")
	if f := driveState(t, d); f.Driving || f.Handback == "" {
		t.Fatalf("state.json: %+v", f)
	}
	want(t, d.run("key", map[string]any{"keys": "ctrl+s"}), false, "disabled")
}

func TestCapsNowCallsTheConnection(t *testing.T) {
	called := make(chan struct{}, 1)
	engState.Lock()
	old := engState.onChange
	engState.onChange = func() { called <- struct{}{} }
	engState.Unlock()
	defer func() { engState.Lock(); engState.onChange = old; engState.Unlock() }()
	capsNow()
	<-called
}
