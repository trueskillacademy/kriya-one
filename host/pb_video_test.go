package main

import (
	"bufio"
	"encoding/binary"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// b20 (item 86 a): the real Pixel's live view stayed black. A hardware encoder that sends a key frame only at the
// start (or on request) left every viewer that missed it waiting for one forever. The bridge now asks for a key frame
// (scrcpy RESET_VIDEO) when none follows the stream's INFO, and video_start does not wait behind the agent's ops.

// fakeVideoPhone: scrcpy with video whose encoder sends the config and then only delta frames, until RESET_VIDEO.
type fakeVideoPhone struct {
	mu     sync.Mutex
	resets int
	keys   int
	args   string
	video  net.Conn
}

func (p *fakeVideoPhone) packet(flags uint64, data []byte) []byte {
	h := make([]byte, 12)
	binary.BigEndian.PutUint64(h, flags)
	binary.BigEndian.PutUint32(h[8:], uint32(len(data)))
	return append(h, data...)
}

func (p *fakeVideoPhone) handle(svc string, c net.Conn) bool {
	switch {
	case strings.HasPrefix(svc, "shell:") && strings.Contains(svc, "com.genymobile.scrcpy.Server"):
		p.mu.Lock()
		p.args = svc
		p.mu.Unlock()
		c.Write([]byte("OKAY"))
		io.Copy(io.Discard, c)
		return true
	case strings.HasPrefix(svc, "localabstract:scrcpy_"):
		c.Write([]byte("OKAY"))
		p.mu.Lock()
		first := p.video == nil
		if first {
			p.video = c
		}
		p.mu.Unlock()
		if first {
			c.Write([]byte{0})
			name := make([]byte, 64)
			copy(name, "Pixel 10")
			c.Write(name)
			c.Write([]byte("h264"))
			sess := make([]byte, 12)
			sess[0] = 0x80
			binary.BigEndian.PutUint32(sess[4:], 568)
			binary.BigEndian.PutUint32(sess[8:], 1280)
			c.Write(sess)
			c.Write(p.packet(1<<62, []byte{0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0, 0, 0, 1, 0x68}))
			go func() { // deltas only, like a still screen on an encoder that ignores i-frame-interval
				for i := 0; i < 200; i++ {
					if _, err := c.Write(p.packet(uint64(i), []byte{0, 0, 0, 1, 0x41, 1})); err != nil {
						return
					}
					time.Sleep(20 * time.Millisecond)
				}
			}()
			io.Copy(io.Discard, c)
			return true
		}
		// control: RESET_VIDEO (17) → a key frame on the video socket
		r := bufio.NewReader(c)
		for {
			t, err := r.ReadByte()
			if err != nil {
				return true
			}
			if t == scResetVideo {
				p.mu.Lock()
				p.resets++
				p.keys++
				v := p.video
				p.mu.Unlock()
				v.Write(p.packet(1<<61, []byte{0, 0, 0, 1, 0x65, 9}))
			}
		}
	}
	return false
}

func videoBridge(t *testing.T) (*fakeVideoPhone, *bridge) {
	t.Helper()
	f := newFakeAdb(t)
	f.exec = phoneShell(chatXML, map[string]string{"stat -c": strconv.Itoa(len(scrcpyJar))}) // the jar is there already
	p := &fakeVideoPhone{}
	f.stream = p.handle
	b := testBridge(t, f)
	b.dev = &phoneDev{adb: b.adb, serial: "FAKE01"}
	b.transport = map[string]any{"kind": "tailscale", "addr": "100.81.148.55:43203"}
	return p, b
}

func TestVideoAsksForKeyFrame(t *testing.T) {
	oldW, oldK := keyWait, keyKickEvery
	keyWait, keyKickEvery = 200*time.Millisecond, 300*time.Millisecond
	defer func() { keyWait, keyKickEvery = oldW, oldK }()
	p, b := videoBridge(t)
	// an act holds the ops lock: video_start must not wait for it
	b.opMu.Lock()
	t0 := time.Now()
	r, err := b.do("video_start", map[string]any{"maxSize": 1280.0, "bitRate": 4e6, "fps": 30.0})
	b.opMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(t0) > 3*time.Second {
		t.Fatalf("video_start took %s", time.Since(t0))
	}
	m := r.(map[string]any)
	if m["w"] != 568.0 && m["w"] != 568 {
		t.Fatalf("result: %+v", m)
	}
	// over Tailscale the stream is capped
	p.mu.Lock()
	args := p.args
	p.mu.Unlock()
	for _, want := range []string{"max_size=720", "video_bit_rate=1000000", "max_fps=15"} {
		if !strings.Contains(args, want) {
			t.Errorf("scrcpy args lack %s: %s", want, args)
		}
	}
	// stage timings, kept in `timings`
	tm := m["t"].(*opTiming)
	for _, s := range []string{"push", "server", "socket", "meta", "config"} {
		if _, ok := tm.Parts[s]; !ok {
			t.Errorf("stage %s missing: %+v", s, tm.Parts)
		}
	}
	if med := b.timings.summary()["median"].(map[string]int64); med["video_start"] == 0 && med["video_start.config"] == 0 && len(med) == 0 {
		t.Errorf("timings: %+v", med)
	}
	// no key frame after the config: the bridge asks for one
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		p.mu.Lock()
		n := p.resets
		p.mu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	p.mu.Lock()
	n := p.resets
	p.mu.Unlock()
	if n == 0 {
		t.Fatal("no RESET_VIDEO: the stream would wait for a key frame forever")
	}
	// once the key frame came, it stops asking
	time.Sleep(700 * time.Millisecond)
	p.mu.Lock()
	n2 := p.resets
	p.mu.Unlock()
	if n2 > n+1 {
		t.Fatalf("kept asking after the key frame: %d → %d", n, n2)
	}
	b.stopMirror()
}

func TestVideoOptsByLink(t *testing.T) {
	asked := map[string]any{"maxSize": 1280.0, "bitRate": 4e6, "fps": 30.0, "keyIntervalS": 2.0}
	if o := videoOpts(asked, "usb"); o["maxSize"] != 1280 || o["bitRate"] != 4_000_000 || o["fps"] != 30 {
		t.Errorf("usb: %+v", o)
	}
	if o := videoOpts(asked, "tailscale"); o["maxSize"] != 720 || o["bitRate"] != 1_000_000 || o["fps"] != 15 {
		t.Errorf("tailscale: %+v", o)
	}
	if o := videoOpts(map[string]any{"maxSize": 1920.0, "bitRate": 8e6}, "lan"); o["maxSize"] != 1280 || o["bitRate"] != 4_000_000 {
		t.Errorf("lan: %+v", o)
	}
	if o := videoOpts(map[string]any{"keyIntervalS": 10.0}, "usb"); o["keyIntervalS"] != 2 {
		t.Errorf("key interval: %+v", o)
	}
}
