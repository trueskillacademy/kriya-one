package main

// A small terminal emulator: what a job's screen shows, rebuilt from the bytes its pseudo-console writes (Windows
// ConPTY speaks VT sequences), so Kriya can read the last lines like tmux capture-pane. Enough of VT100/xterm for a
// full-screen redraw (cursor moves, erases, insert/delete, scroll regions, the alternate screen); colours and modes are
// read and dropped. Lines that scroll off the top go to a bounded scrollback.

import (
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"
)

type vterm struct {
	mu         sync.Mutex
	cols, rows int
	grid       [][]rune
	cx, cy     int
	sx, sy     int // saved cursor
	top, bot   int // scroll region (inclusive)
	wrapNext   bool
	scroll     []string
	maxScroll  int
	alt        bool
	bracketed  bool // the program asked for bracketed paste (?2004h)
	mainSaved  [][]rune
	state      int // 0 ground, 1 ESC, 2 CSI, 3 OSC, 4 OSC ESC, 5 ESC intermediate (charset etc.)
	params     []byte
	partial    []byte // an incomplete UTF-8 sequence
}

func newVterm(cols, rows, scrollback int) *vterm {
	t := &vterm{cols: cols, rows: rows, maxScroll: scrollback}
	t.grid = t.blank()
	t.top, t.bot = 0, rows-1
	return t
}

func (t *vterm) blank() [][]rune {
	g := make([][]rune, t.rows)
	for i := range g {
		g[i] = t.blankRow()
	}
	return g
}

func (t *vterm) blankRow() []rune {
	r := make([]rune, t.cols)
	for i := range r {
		r[i] = ' '
	}
	return r
}

func (t *vterm) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	b := p
	if len(t.partial) > 0 {
		b = append(append([]byte{}, t.partial...), p...)
		t.partial = nil
	}
	for i := 0; i < len(b); {
		c := b[i]
		if t.state == 0 && c >= 0x80 {
			if !utf8.FullRune(b[i:]) {
				t.partial = append(t.partial, b[i:]...)
				break
			}
			r, n := utf8.DecodeRune(b[i:])
			t.put(r)
			i += n
			continue
		}
		t.byte(c)
		i++
	}
	return len(p), nil
}

func (t *vterm) byte(c byte) {
	switch t.state {
	case 1: // after ESC
		switch c {
		case '[':
			t.state, t.params = 2, t.params[:0]
		case ']':
			t.state = 3
		case '7':
			t.sx, t.sy, t.state = t.cx, t.cy, 0
		case '8':
			t.cx, t.cy, t.state = t.sx, t.sy, 0
		case 'c':
			t.grid, t.cx, t.cy, t.top, t.bot, t.state = t.blank(), 0, 0, 0, t.rows-1, 0
		case 'D':
			t.lf()
			t.state = 0
		case 'E':
			t.cx = 0
			t.lf()
			t.state = 0
		case 'M':
			if t.cy == t.top {
				t.scrollDown(1)
			} else if t.cy > 0 {
				t.cy--
			}
			t.state = 0
		case '(', ')', '*', '+', '#', '%':
			t.state = 5
		default:
			t.state = 0
		}
		return
	case 5:
		t.state = 0
		return
	case 2: // CSI
		if c >= 0x40 && c <= 0x7e {
			t.csi(c)
			t.state = 0
		} else if len(t.params) < 64 {
			t.params = append(t.params, c)
		}
		return
	case 3: // OSC: up to BEL or ST
		if c == 0x07 {
			t.state = 0
		} else if c == 0x1b {
			t.state = 4
		}
		return
	case 4:
		t.state = 0
		if c != '\\' {
			t.byte(c)
		}
		return
	}
	switch c {
	case 0x1b:
		t.state = 1
	case '\r':
		t.cx, t.wrapNext = 0, false
	case '\n', 0x0b, 0x0c:
		t.wrapNext = false
		t.lf()
	case '\b':
		if t.cx > 0 {
			t.cx--
		}
		t.wrapNext = false
	case '\t':
		t.cx = min((t.cx/8+1)*8, t.cols-1)
	default:
		if c >= 0x20 && c < 0x7f {
			t.put(rune(c))
		}
	}
}

func (t *vterm) put(r rune) {
	if t.wrapNext {
		t.cx = 0
		t.lf()
		t.wrapNext = false
	}
	t.grid[t.cy][t.cx] = r
	if t.cx == t.cols-1 {
		t.wrapNext = true
	} else {
		t.cx++
	}
}

func (t *vterm) lf() {
	if t.cy == t.bot {
		t.scrollUp(1)
	} else if t.cy < t.rows-1 {
		t.cy++
	}
}

func rowText(r []rune) string { return strings.TrimRight(string(r), " ") }

func (t *vterm) scrollUp(n int) {
	for ; n > 0; n-- {
		if t.top == 0 && !t.alt {
			t.scroll = append(t.scroll, rowText(t.grid[0]))
			if len(t.scroll) > t.maxScroll {
				t.scroll = t.scroll[len(t.scroll)-t.maxScroll:]
			}
		}
		copy(t.grid[t.top:t.bot], t.grid[t.top+1:t.bot+1])
		t.grid[t.bot] = t.blankRow()
	}
}

func (t *vterm) scrollDown(n int) {
	for ; n > 0; n-- {
		copy(t.grid[t.top+1:t.bot+1], t.grid[t.top:t.bot])
		t.grid[t.top] = t.blankRow()
	}
}

func (t *vterm) csi(final byte) {
	priv := len(t.params) > 0 && (t.params[0] == '?' || t.params[0] == '>' || t.params[0] == '=')
	ps := string(t.params)
	if priv {
		ps = ps[1:]
	}
	var n []int
	for _, f := range strings.Split(ps, ";") {
		v, _ := strconv.Atoi(strings.TrimSpace(f))
		n = append(n, v)
	}
	arg := func(i, def int) int {
		if i < len(n) && n[i] > 0 {
			return n[i]
		}
		return def
	}
	clampX := func() { t.cx = max(0, min(t.cx, t.cols-1)) }
	clampY := func() { t.cy = max(0, min(t.cy, t.rows-1)) }
	t.wrapNext = false
	if priv {
		if (final == 'h' || final == 'l') && (ps == "1049" || ps == "47" || ps == "1047") {
			t.altScreen(final == 'h')
		}
		if (final == 'h' || final == 'l') && ps == "2004" {
			t.bracketed = final == 'h'
		}
		return
	}
	switch final {
	case 'A':
		t.cy -= arg(0, 1)
		clampY()
	case 'B', 'e':
		t.cy += arg(0, 1)
		clampY()
	case 'C', 'a':
		t.cx += arg(0, 1)
		clampX()
	case 'D':
		t.cx -= arg(0, 1)
		clampX()
	case 'E':
		t.cy, t.cx = t.cy+arg(0, 1), 0
		clampY()
	case 'F':
		t.cy, t.cx = t.cy-arg(0, 1), 0
		clampY()
	case 'G', '`':
		t.cx = arg(0, 1) - 1
		clampX()
	case 'd':
		t.cy = arg(0, 1) - 1
		clampY()
	case 'H', 'f':
		t.cy, t.cx = arg(0, 1)-1, arg(1, 1)-1
		clampX()
		clampY()
	case 'J':
		switch arg(0, 0) {
		case 0:
			t.eraseRow(t.cy, t.cx, t.cols)
			for y := t.cy + 1; y < t.rows; y++ {
				t.grid[y] = t.blankRow()
			}
		case 1:
			t.eraseRow(t.cy, 0, t.cx+1)
			for y := 0; y < t.cy; y++ {
				t.grid[y] = t.blankRow()
			}
		case 2, 3:
			t.grid = t.blank()
		}
	case 'K':
		switch arg(0, 0) {
		case 0:
			t.eraseRow(t.cy, t.cx, t.cols)
		case 1:
			t.eraseRow(t.cy, 0, t.cx+1)
		case 2:
			t.grid[t.cy] = t.blankRow()
		}
	case 'X':
		t.eraseRow(t.cy, t.cx, min(t.cols, t.cx+arg(0, 1)))
	case 'P':
		row := t.grid[t.cy]
		k := min(arg(0, 1), t.cols-t.cx)
		copy(row[t.cx:], row[t.cx+k:])
		for i := t.cols - k; i < t.cols; i++ {
			row[i] = ' '
		}
	case '@':
		row := t.grid[t.cy]
		k := min(arg(0, 1), t.cols-t.cx)
		copy(row[t.cx+k:], row[t.cx:t.cols-k])
		for i := t.cx; i < t.cx+k; i++ {
			row[i] = ' '
		}
	case 'L', 'M':
		if t.cy < t.top || t.cy > t.bot {
			return
		}
		top := t.top
		t.top = t.cy
		if final == 'L' {
			t.scrollDown(min(arg(0, 1), t.bot-t.cy+1))
		} else {
			alt := t.alt
			t.alt = true // deleted lines don't go to the scrollback
			t.scrollUp(min(arg(0, 1), t.bot-t.cy+1))
			t.alt = alt
		}
		t.top = top
	case 'S':
		t.scrollUp(arg(0, 1))
	case 'T':
		t.scrollDown(arg(0, 1))
	case 'r':
		t.top, t.bot = arg(0, 1)-1, arg(1, t.rows)-1
		if t.top < 0 || t.bot >= t.rows || t.top >= t.bot {
			t.top, t.bot = 0, t.rows-1
		}
		t.cx, t.cy = 0, 0
	case 's':
		t.sx, t.sy = t.cx, t.cy
	case 'u':
		t.cx, t.cy = t.sx, t.sy
	}
}

func (t *vterm) eraseRow(y, from, to int) {
	for x := max(0, from); x < min(to, t.cols); x++ {
		t.grid[y][x] = ' '
	}
}

func (t *vterm) altScreen(on bool) {
	if on == t.alt {
		return
	}
	if on {
		t.mainSaved, t.grid = t.grid, t.blank()
	} else {
		t.grid, t.mainSaved = t.mainSaved, nil
	}
	t.alt = on
}

// Lines: the last n lines of the scrollback and the screen, trailing blanks trimmed (like capture-pane -J -S -n).
func (t *vterm) Lines(n int) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	all := append([]string{}, t.scroll...)
	if t.alt {
		all = all[:0]
	}
	for _, r := range t.grid {
		all = append(all, rowText(r))
	}
	end := len(all)
	for end > 0 && all[end-1] == "" {
		end--
	}
	all = all[:end]
	if n > 0 && len(all) > n {
		all = all[len(all)-n:]
	}
	return strings.Join(all, "\n") + "\n"
}

func (t *vterm) Bracketed() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.bracketed
}
