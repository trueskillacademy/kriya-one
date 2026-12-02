package main

// Key names for the desktop call (desk.go): "ctrl+s", "Enter", "alt+F4", "super" → X keysyms (the RemoteDesktop
// portal) and Linux evdev key codes (ydotool). Keys that reach the lock screen, the session or the VTs are refused.

import (
	"fmt"
	"strings"
)

type keySpec struct {
	Name   string
	Keysym int
	Code   int // linux/input-event-codes.h
}

var keyTable = map[string]keySpec{}

func addKey(names string, keysym, code int) {
	for _, n := range strings.Split(names, "|") {
		keyTable[strings.ToLower(n)] = keySpec{Name: strings.Split(names, "|")[0], Keysym: keysym, Code: code}
	}
}

func init() {
	// modifiers
	addKey("ctrl|control|ctl", 0xffe3, 29)
	addKey("shift", 0xffe1, 42)
	addKey("alt", 0xffe9, 56)
	addKey("super|meta|win|cmd", 0xffeb, 125)
	// letters: keysym = lower-case ASCII; evdev codes follow the QWERTY rows
	rows := []struct {
		keys  string
		start int
	}{{"qwertyuiop", 16}, {"asdfghjkl", 30}, {"zxcvbnm", 44}}
	for _, r := range rows {
		for i, ch := range r.keys {
			addKey(string(ch), int(ch), r.start+i)
		}
	}
	for i, ch := range "1234567890" {
		addKey(string(ch), int(ch), 2+i)
	}
	for i := 1; i <= 12; i++ {
		code := 58 + i // F1=59 … F10=68
		if i == 11 {
			code = 87
		} else if i == 12 {
			code = 88
		}
		addKey(fmt.Sprintf("F%d", i), 0xffbd+i, code)
	}
	addKey("Enter|Return", 0xff0d, 28)
	addKey("Escape|Esc", 0xff1b, 1)
	addKey("Tab", 0xff09, 15)
	addKey("BackSpace|Backspace", 0xff08, 14)
	addKey("Delete|Del", 0xffff, 111)
	addKey("Insert", 0xff63, 110)
	addKey("Home", 0xff50, 102)
	addKey("End", 0xff57, 107)
	addKey("PageUp|Page_Up|PgUp|Prior", 0xff55, 104)
	addKey("PageDown|Page_Down|PgDn|Next", 0xff56, 109)
	addKey("Up", 0xff52, 103)
	addKey("Down", 0xff54, 108)
	addKey("Left", 0xff51, 105)
	addKey("Right", 0xff53, 106)
	addKey("space|Space", 0x20, 57)
	addKey("minus|-", 0x2d, 12)
	addKey("equal|=|plus", 0x3d, 13)
	addKey("comma|,", 0x2c, 51)
	addKey("period|.", 0x2e, 52)
	addKey("slash|/", 0x2f, 53)
	addKey("semicolon|;", 0x3b, 39)
	addKey("Print", 0xff61, 99)
	addKey("Menu", 0xff67, 127)
	addKey("AudioMute", 0x1008ff12, 113)
	addKey("AudioLowerVolume", 0x1008ff11, 114)
	addKey("AudioRaiseVolume", 0x1008ff13, 115)
	addKey("AudioPlay", 0x1008ff14, 164)
}

var modifierNames = map[string]bool{"ctrl": true, "shift": true, "alt": true, "super": true}

// parseKeys: "ctrl+shift+t" → the chord (modifiers first), or why it is refused.
func parseKeys(s string) ([]keySpec, error) {
	s = strings.TrimSpace(s)
	if s == "" || len(s) > 60 {
		return nil, fmt.Errorf("keys: a key or a chord like \"ctrl+s\" or \"Enter\"")
	}
	var mods, main []keySpec
	for _, p := range strings.Split(s, "+") {
		p = strings.TrimSpace(p)
		if p == "" && strings.HasSuffix(s, "+") {
			p = "plus"
		}
		k, ok := keyTable[strings.ToLower(p)]
		if !ok {
			return nil, fmt.Errorf("unknown key %q", p)
		}
		if modifierNames[strings.ToLower(k.Name)] || k.Name == "ctrl" || k.Name == "shift" || k.Name == "alt" || k.Name == "super" {
			mods = append(mods, k)
		} else {
			main = append(main, k)
		}
	}
	if len(main) > 1 {
		return nil, fmt.Errorf("one key at a time (with modifiers): %q", s)
	}
	chord := append(mods, main...)
	if why := forbiddenChord(chord); why != "" {
		return nil, fmt.Errorf("%s", why)
	}
	return chord, nil
}

// forbiddenChord: the lock screen, logging out, switching VTs, the session's power keys are the user's.
func forbiddenChord(ch []keySpec) string {
	has := map[string]bool{}
	for _, k := range ch {
		has[strings.ToLower(k.Name)] = true
	}
	if has["super"] && has["l"] && len(ch) == 2 {
		return "super+l locks the screen: never done for the user"
	}
	if has["ctrl"] && has["alt"] && (has["delete"] || has["backspace"]) {
		return "ctrl+alt+delete/backspace (log out, kill the session) is the user's"
	}
	if has["ctrl"] && has["alt"] {
		for i := 1; i <= 12; i++ {
			if has[strings.ToLower(fmt.Sprintf("F%d", i))] {
				return "ctrl+alt+F… switches the console: not done"
			}
		}
	}
	if has["ctrl"] && has["alt"] && has["l"] {
		return "ctrl+alt+l locks the screen: never done for the user"
	}
	return ""
}
