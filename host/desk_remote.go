package main

// Computer control switched from Kriya One (item B4): Settings → Devices → Machines → "Computer control" on a machine
// joined with Kriya Host calls `desktop_setup {enabled}` here, so a Kriya One user needs no terminal (and no Kriya
// Desktop) on the machine. The switch in Kriya One is the owner's own, behind their sign-in; the OS still asks at the
// machine itself before anything is driven (GNOME's "allow remote control" dialog, unless ydotool was set up there).
//
//   - off is always taken (the safe way);
//   - on is refused when the machine's own user ran `kriya-host desktop disable` there (LocalOff): a local "off" wins
//     until they run `kriya-host desktop enable`; refused on an OS without a desktop driver (deskSupported);
//   - on also switches GNOME's toolkit-accessibility on (as `kriya-host desktop enable` does), so apps opened from now
//     on show desktop_read their elements;
//   - the caps go out at once (not at the next 30 s), so Kriya One's list and the tool see it straight away.
//
// The `desktop` op "stop" (desk.go run, stopNow): the user takes control back from Kriya One's Stop now (or a voice
// "stop") without Kriya Desktop's dot: the same hand-back as a key press, the next steps are refused for a while.

import (
	"fmt"
	"runtime"
	"time"
)

// capsNow: the connection's "send the caps now" (main.go session; engState.onChange), when connected.
var capsNow = func() {
	engState.Lock()
	f := engState.onChange
	engState.Unlock()
	if f != nil {
		go f()
	}
}

// deskA11y: GNOME's toolkit-accessibility on (a variable for the tests).
var deskA11y = func() error { _, err := toolkitA11y("true"); return err }

func opDesktopSetup(a map[string]any) (any, error) {
	on, ok := a["enabled"].(bool)
	if !ok {
		return deskFail("bad_args", "enabled: true or false"), nil
	}
	c := loadDeskConfig()
	if !on {
		if c.Enabled {
			c.Enabled = false
			if err := saveDeskConfig(c); err != nil {
				return deskFail("error", trunc(err.Error(), 200)), nil
			}
			if deskInst != nil {
				deskInst.stopNow() // anything driving now stops
			}
		}
		capsNow()
		return map[string]any{"ok": true, "enabled": false, "desktop": deskCapsInfo()}, nil
	}
	if !deskSupported() {
		return deskFail("unsupported", fmt.Sprintf("computer control is Linux only for now (GNOME); not yet on %s", runtime.GOOS)), nil
	}
	if c.LocalOff {
		return deskFail("local_off", "this machine's user turned desktop control off there (kriya-host desktop disable): only they turn it on again, with kriya-host desktop enable"), nil
	}
	c.Enabled = true
	if err := saveDeskConfig(c); err != nil {
		return deskFail("error", trunc(err.Error(), 200)), nil
	}
	out := map[string]any{"ok": true, "enabled": true, "a11y": true}
	if err := deskA11y(); err != nil {
		out["a11y"] = false
		out["a11yError"] = trunc(err.Error(), 160)
	}
	out["desktop"] = deskCapsInfo()
	capsNow()
	return out, nil
}

// stopNow: control goes back to the user at once (the same hold as a key press: the next steps are refused).
func (d *deskCtl) stopNow() map[string]any {
	d.dm.Lock()
	defer d.dm.Unlock()
	now := d.now()
	driving := now.Before(d.activeUntil)
	d.handBack("stopped from Kriya", now)
	return map[string]any{"ok": true, "stopped": true, "wasDriving": driving, "heldFor": int(deskHoldAfter / time.Second)}
}
