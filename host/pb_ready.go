package main

// b23 (item 95): input only when the target is ready. On the user's phone typing and tapping started before the
// screen / field was ready: first letters were lost (WhatsApp search "Home" → "me", "Chinu" → "hinu"), text went into
// the previously focused field (Investobuddy), a tap by text right after opening an app landed on the app that was
// still in front (MyGate behind WhatsApp). Here: wait for the right field's focus and the keyboard, read the field
// back and type again when characters were lost, wait until an opened app is drawn, find a tap's text on the screen
// as it is now. Polls with short steps and caps; no fixed long sleeps.

import (
	"regexp"
	"strings"
	"time"
	"unicode"
)

var (
	readyPoll   = 100 * time.Millisecond  // between reads while waiting
	focusCap    = 2 * time.Second         // a tapped field takes the focus (a search bar may open a new screen first)
	imeCap      = 1500 * time.Millisecond // the keyboard comes up
	inputSettle = 120 * time.Millisecond  // after the focus moved / the keyboard came up: the input connection binds
	readbackCap = 600 * time.Millisecond  // the typed text shows in the field
	frontCap    = 5 * time.Second         // an opened app's window is drawn
	tapTextCap  = 3 * time.Second         // a tap's text appears on the screen
	recentInput = 1500 * time.Millisecond // a tap / open this recent may still be changing the screen
)

// reInvisible: zero-width, bidi and format characters apps put around names (WhatsApp: U+200B + "Chinnu").
var reInvisible = regexp.MustCompile(`[\x{200b}-\x{200f}\x{202a}-\x{202e}\x{2060}-\x{2064}\x{2066}-\x{2069}\x{feff}]`)

// cleanText: text as the user reads it: invisible characters dropped, whitespace (NBSP too) collapsed, trimmed.
func cleanText(s string) string {
	return strings.Join(strings.Fields(reInvisible.ReplaceAllString(s, "")), " ")
}

// looseText: what typed text is compared by: cleanText, lower case, without the spaces and separators a field adds
// as it formats ("₹1,000", "98765 43210", "(022) 555-0100").
func looseText(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(cleanText(s)) {
		if unicode.IsSpace(r) || strings.ContainsRune(",.-()/", r) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

// lostChars: got is want with characters missing (a strict subsequence, compared loosely): what typing into a field
// that was not ready does. Not for an empty got (a field that does not show its text) or other text (autocorrect,
// formatting, a length limit that cut the end is still a subsequence: retyping gives the same, see verifyTyped).
func lostChars(got, want string) bool {
	g, w := []rune(looseText(got)), []rune(looseText(want))
	if len(g) == 0 || len(g) >= len(w) {
		return false
	}
	i := 0
	for _, r := range w {
		if i < len(g) && g[i] == r {
			i++
		}
	}
	return i == len(g)
}

// fieldValue: a field's text unless that is only its hint.
func fieldValue(n pbNode) string {
	if n.Text != "" && cleanText(n.Text) != cleanText(n.Hint) {
		return n.Text
	}
	return ""
}

func boxHas(b [4]int, p pt, slack int) bool {
	return p.X >= b[0]-slack && p.X <= b[2]+slack && p.Y >= b[1]-slack && p.Y <= b[3]+slack
}

func sameField(a, b *pbNode) bool { return a != nil && b != nil && a.B == b.B && a.ID == b.ID }

func (v *drive) markInput() {
	v.mu.Lock()
	v.lastInput = time.Now()
	v.mu.Unlock()
}

func (v *drive) inputRecent() bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return time.Since(v.lastInput) < recentInput
}

// waitFocus: after a tap (at a point, or on a field the bridge picked), the field that has the focus now. With a
// point, the focus must be on the field there, or at least have moved off the field focused before the tap: the
// previously focused field still holding it is not the target (Investobuddy). Without a tap: the focused field as is.
// (Without a point, `tapped` only means: read again first.)
func (v *drive) waitFocus(t *opTiming, nodes []pbNode, at *pt, before *pbNode, tapped bool) (*pbNode, []pbNode, error) {
	end := time.Now().Add(focusCap)
	for first := true; ; first = false {
		if !first || tapped {
			time.Sleep(readyPoll)
			var err error
			if nodes, _, err = v.read(t, 0); err != nil {
				return nil, nil, err
			}
		}
		f := focused(nodes)
		ok := false
		switch {
		case f == nil:
		case at == nil, boxHas(f.B, *at, 24):
			ok = true
		case before != nil:
			ok = !sameField(f, before) // the focus moved off the old field (to the one next to a tapped label)
		default:
			ok = fieldAtPoint(nodes, *at) == nil // no field at the point: the tap focused this one
		}
		if ok {
			c := *f
			return &c, nodes, nil
		}
		if time.Now().After(end) {
			if f != nil && at != nil {
				return nil, nil, oerr("no_focused_field", "the tap did not move the focus to the field there (%s still has it): nothing typed", firstNonEmpty(f.Hint, f.Desc, shortID(f.ID), "another field"))
			}
			return nil, nil, oerr("no_focused_field", "the field did not take the focus")
		}
	}
}

// fieldAtPoint: the smallest editable field under p.
func fieldAtPoint(nodes []pbNode, p pt) *pbNode {
	var best *pbNode
	for i := range nodes {
		n := &nodes[i]
		if !n.Edit || !boxHas(n.B, p, 0) {
			continue
		}
		if best == nil || (n.B[2]-n.B[0])*(n.B[3]-n.B[1]) < (best.B[2]-best.B[0])*(best.B[3]-best.B[1]) {
			best = n
		}
	}
	return best
}

// imeUp: the keyboard's window in the last u2 read, else the system's word (dumpsys input_method).
func (v *drive) imeUp() bool {
	v.d.mu.Lock()
	ime := v.d.lastDump.ime && time.Since(v.d.lastDump.at) < time.Second
	v.d.mu.Unlock()
	return ime || v.d.keyboardShown()
}

// waitIME: wait (≤ imeCap) for the keyboard; then a short settle when anything changed (a tap, the focus, the
// keyboard just came up), so the field's input connection is there before the first character. "up" / "came up" /
// "not seen" (a hardware keyboard, an app that keeps it down: typed anyway after the cap).
func (v *drive) waitIME(t *opTiming, changed bool) string {
	end := time.Now().Add(imeCap)
	state := "up"
	for !v.imeUp() {
		if time.Now().After(end) {
			state = "not seen"
			break
		}
		state = "came up"
		time.Sleep(readyPoll)
		v.read(t, 0) // refreshes u2's view of the keyboard window
	}
	if changed || state != "up" {
		time.Sleep(inputSettle)
	}
	return state
}

// readField: the field's value now (the focused field, else the one at the same place), polled ≤ readbackCap until
// it equals want; ok false when the field is gone.
func (v *drive) readField(t *opTiming, f *pbNode, want string) (string, bool) {
	end := time.Now().Add(readbackCap)
	got, ok := "", false
	for {
		time.Sleep(readyPoll)
		nodes, _, err := v.read(t, 0)
		if err != nil {
			return got, ok
		}
		cur := focused(nodes)
		if cur == nil || !cur.Edit {
			cur = nil
			for i := range nodes {
				if nodes[i].B == f.B && nodes[i].Edit {
					cur = &nodes[i]
					break
				}
			}
		}
		if cur != nil {
			got, ok = fieldValue(*cur), true
			if looseText(got) == looseText(want) {
				return got, true
			}
		}
		if time.Now().After(end) {
			return got, ok
		}
	}
}

// verifyTyped: read the field back; when characters were lost, select all, delete and type the whole expected text
// again (at most twice). Returns verified (the field shows the text), the retypes, and what it holds. A field that
// shows nothing is not retyped (it may not expose its text: typing again would double it); text that differs in
// another way (autocorrect, formatting) is left as is. Still missing characters after the retypes: type_mismatch,
// so a batch does not go on to Send.
func (v *drive) verifyTyped(t *opTiming, f *pbNode, want string) (bool, int, string, error) {
	retyped := 0
	prev := "\x00"
	for {
		got, ok := v.readField(t, f, want)
		if !ok || looseText(got) == looseText(want) {
			return ok && looseText(got) == looseText(want), retyped, got, nil
		}
		if !lostChars(got, want) || got == prev {
			// another text, or the same result twice (a length limit, a field that reformats): as it is
			return false, retyped, got, nil
		}
		if retyped >= 2 {
			return false, retyped, got, oerr("type_mismatch", "the field lost characters while typing (it holds %d of %d) even after typing it again", len([]rune(looseText(got))), len([]rune(looseText(want))))
		}
		prev = got
		v.b.log.Printf("typing: the field lost characters (%d of %d): typing it again", len([]rune(looseText(got))), len([]rune(looseText(want))))
		if err := v.selectAllDelete(t); err != nil {
			return false, retyped, got, err
		}
		time.Sleep(inputSettle)
		if err := v.typeText(t, want); err != nil {
			return false, retyped, got, err
		}
		retyped++
	}
}

// waitFront: after opening pkg (from the app `from` in front before), wait until pkg's window is drawn (the u2 read's
// app) and the screen has settled. Another app drawn instead (a permission dialog, an app lock) counts as opened; the
// app that was in front still drawn after the cap is not_in_front, so nothing after the open taps that app.
func (v *drive) waitFront(t *opTiming, pkg, from string) (string, error) {
	end := time.Now().Add(frontCap)
	other := "" // another app (not the launcher) drawn in the previous read
	for {
		_, cur, err := v.read(t, 0)
		if err != nil {
			return "", err
		}
		// another app counts once two reads in a row show it (not a frame of the switch animation)
		isOther := cur != "" && cur != pkg && cur != from && from != "" && !strings.Contains(cur, "launcher")
		if cur == pkg || (isOther && cur == other) {
			v.settle(t, 1200*time.Millisecond)
			return cur, nil
		}
		if time.Now().After(end) {
			if cur == "" || from == "" {
				fg, _, _ := v.d.foreground()
				if fg == pkg {
					return fg, nil
				}
			}
			return cur, oerr("not_in_front", "%s did not come to the front (%s is still there): nothing was done in it", pkg, firstNonEmpty(cur, "another app"))
		}
		other = ""
		if isOther {
			other = cur
		}
		time.Sleep(readyPoll)
	}
}

// openAndWait: the open step: open the app (or the link in it), then wait until it is really in front.
func (v *drive) openAndWait(t *opTiming, pkg, url string) (map[string]any, error) {
	_, from, _ := v.fresh(t)
	if from == pkg && url == "" {
		from = "" // already in front: any drawn app counts
	}
	if err := v.openApp(t, pkg, url); err != nil {
		return nil, err
	}
	v.markInput()
	fg, err := v.waitFront(t, pkg, from)
	if err != nil {
		return map[string]any{"foreground": fg}, err
	}
	return map[string]any{"foreground": fg}, nil
}

// findText: the node a tap by text means on the screen as it is now: a label equal to text (invisible characters and
// case ignored), else one containing it; clickable and higher up first. Waits ≤ tapTextCap for it to appear.
func (v *drive) findText(t *opTiming, text string) (*pbNode, error) {
	q := strings.ToLower(cleanText(text))
	if q == "" {
		return nil, oerr("bad_args", "tap: text is empty")
	}
	end := time.Now().Add(tapTextCap)
	for {
		nodes, _, err := v.read(t, 0)
		if err != nil {
			return nil, err
		}
		var best *pbNode
		score := 0
		for i := range nodes {
			n := &nodes[i]
			if n.B[2]-n.B[0] <= 1 || n.B[3]-n.B[1] <= 1 {
				continue
			}
			s := 0
			for _, l := range []string{n.Text, n.Desc} {
				l = strings.ToLower(cleanText(l))
				if l == q {
					s = max(s, 4)
				} else if l != "" && strings.Contains(l, q) {
					s = max(s, 2)
				}
			}
			if s == 0 {
				continue
			}
			if n.Click {
				s++
			}
			if s > score {
				best, score = n, s
			}
		}
		if best != nil {
			c := *best
			return &c, nil
		}
		if time.Now().After(end) {
			return nil, oerr("not_found", "\"%.60s\" is not on the screen now: nothing tapped (read the screen again)", text)
		}
		time.Sleep(readyPoll)
	}
}
