//go:build linux

package main

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// 0.4.8: the presenter's → / ← (KEY_RIGHT / KEY_LEFT, a Norwii in its arrow mode) pressed once, twice and held, as
// the kernel delivers them on the grabbed keyboard node (EV_MSC scan code, EV_KEY value 1 / 2 autorepeat / 0, EV_SYN),
// read by the real evdev reader and the clicker manager: every press reaches Kriya as key down, its autorepeats as
// down+repeat, and the release, in order, with increasing ids. The hold is not lost here: web/clicker.js tells a hold
// apart from the down and the release (test/clicker-hold-browser.test.ts, test/clicker-map.test.ts).

const (
	keyLeft, keyRight = 105, 106
	evTypeMsc         = 0x04
)

// fileSrc: one presenter keyboard node whose events are a file of struct input_event, read by the real reader.
type fileSrc struct{ dev clickerDev }

func (s fileSrc) List() []clickerDev { return []clickerDev{s.dev} }
func (s fileSrc) Open(d clickerDev, grab bool) (clickerReader, error) {
	return platformClicker{}.Open(d, false) // a regular file can't be grabbed; the reading is the same
}

// norwiiEvents: a script of presses as the kernel reports them. "d" down, "r" an autorepeat, "u" up.
func norwiiEvents(code uint16, scan int32, script string) []byte {
	var b []byte
	put := func(typ, c uint16, v int32) {
		e := make([]byte, evSize)
		binary.LittleEndian.PutUint16(e[evSize-8:], typ)
		binary.LittleEndian.PutUint16(e[evSize-6:], c)
		binary.LittleEndian.PutUint32(e[evSize-4:], uint32(v))
		b = append(b, e...)
	}
	for _, s := range script {
		v := map[rune]int32{'d': 1, 'r': 2, 'u': 0}[s]
		if v != 2 {
			put(evTypeMsc, 4, scan) // MSC_SCAN: the HID usage (07:4f right, 07:50 left); autorepeats carry none
		}
		put(evTypeKey, code, v)
		put(evTypeSyn, 0, 0)
	}
	return b
}

func runNorwii(t *testing.T, code uint16, scan int32, script string) []ClickerEvent {
	t.Helper()
	p := filepath.Join(t.TempDir(), "event5")
	if err := os.WriteFile(p, norwiiEvents(code, scan, script), 0o644); err != nil {
		t.Fatal(err)
	}
	dev := clickerDev{Path: p, Name: "Norwii N9S Keyboard", VID: 0x3243, PID: 0x0122, Keys: true, Readable: true}
	var mu sync.Mutex
	var got []ClickerEvent
	var raw []string
	done := make(chan struct{}, 1)
	emit := func(v any) {
		if e, ok := v.(ClickerEvent); ok {
			b, _ := json.Marshal(e)
			mu.Lock()
			got = append(got, e)
			raw = append(raw, string(b))
			mu.Unlock()
		}
	}
	cfg := &ClickerConfig{Enabled: true, Devices: []ClickerDevice{{VID: 0x3243, PID: 0x0122}}, AirClick: "mouse"}
	m := newClickerManager(fileSrc{dev}, func() *ClickerConfig { return cfg }, emit, func(f string, a ...any) {
		if strings.Contains(fmt.Sprintf(f, a...), "gone") {
			select {
			case done <- struct{}{}:
			default:
			}
		}
	})
	m.scan()
	select {
	case <-done: // the file's events are over (EOF): the node went away
	case <-time.After(3 * time.Second):
		t.Fatal("the node's events never ended")
	}
	m.closeAll()
	mu.Lock()
	defer mu.Unlock()
	t.Logf("%s %q →\n%s", clickerCodeName(code), script, strings.Join(raw, "\n"))
	return got
}

func TestClickerHoldReachesKriya(t *testing.T) {
	for _, b := range []struct {
		code uint16
		scan int32
		key  string
	}{{keyRight, 0x7004f, "ArrowRight"}, {keyLeft, 0x70050, "ArrowLeft"}, {109, 0x7004e, "PageDown"}, {104, 0x7004b, "PageUp"}} {
		for _, script := range []string{
			"du",                                // a single press
			"dudu",                              // a double press
			"d" + strings.Repeat("r", 30) + "u", // held ~1.2 s: 250 ms, then a repeat every 33 ms
			"du" + "d" + strings.Repeat("r", 20) + "u", // a press, then a hold
		} {
			t.Run(b.key+"/"+strconv.Itoa(len(script)), func(t *testing.T) {
				got := runNorwii(t, b.code, b.scan, script)
				if len(got) != len(script) {
					t.Fatalf("%d events for %d key events: %+v", len(got), len(script), got)
				}
				last := int64(0)
				for i, s := range script {
					e := got[i]
					wantDown, wantRepeat := s != 'u', s == 'r'
					if e.Type != "key" || e.Key != b.key || e.Code != clickerCodeName(b.code) || e.Down != wantDown || e.Repeat != wantRepeat || e.Seize != clickerCanSeize {
						t.Fatalf("event %d (%c): %+v", i, s, e)
					}
					seq, err := strconv.ParseInt(e.ID[strings.LastIndex(e.ID, "-")+1:], 10, 64)
					if err != nil || seq <= last {
						t.Fatalf("event %d: id %q not after %d (the server drops an older id)", i, e.ID, last)
					}
					last = seq
				}
			})
		}
	}
}

// The JSON of a hold's events is what the server cleans (launchpad/server/hostclicker.ts) and web/clicker.js reads.
func TestClickerHoldJSON(t *testing.T) {
	tr := newClickerTranslator()
	want := []string{
		`{"type":"key","key":"ArrowRight","code":"KEY_RIGHT","down":true,"seize":false}`,
		`{"type":"key","key":"ArrowRight","code":"KEY_RIGHT","down":true,"repeat":true,"seize":false}`,
		`{"type":"key","key":"ArrowRight","code":"KEY_RIGHT","down":false,"seize":false}`,
	}
	for i, v := range []int32{1, 2, 0} {
		evs := tr.feed(rawKey{keyRight, v})
		b, _ := json.Marshal(evs[0])
		if len(evs) != 1 || string(b) != want[i] {
			t.Fatalf("value %d: %s", v, b)
		}
	}
}
