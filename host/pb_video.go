package main

// The live view's video over the bridge (b20, item 86 a): scrcpy's H.264 → PHONE-LINK binary frames (4.7).
//
// Why the real Pixel's live view stayed black while screenshots worked (and video_start took ~38 s):
//   - The picture needs a key frame. The bridge (on a full send queue), the launchpad (a viewer that falls behind or
//     joins late) and the live view all drop frames until the next KEY, and wait for it. The emulator's software
//     encoder sends one every keyIntervalS; a phone's hardware encoder may not (it sends frames only when the screen
//     changes, and some ignore i-frame-interval), so after the first key frame was dropped nothing ever came again:
//     black. Now the bridge asks the encoder for a key frame (scrcpy RESET_VIDEO) whenever it starts dropping and
//     whenever no KEY followed the INFO within keyWait, at most once per keyKickEvery.
//   - 4 Mbit/s at up to 1280 px is more than a Tailscale relay (DERP) carries; the video then filled the bridge's one
//     WebSocket, and every op's answer (including video_start's own) queued behind it. Over Tailscale the stream is
//     capped (720 px, 1 Mbit/s, 15 fps), over Wi-Fi at 1280 px / 4 Mbit/s; over USB as asked.
//   - video_start waited for the agent's ops (opMu): an act of many seconds held it. It no longer does.
//   - The stages are timed (push, server, socket, meta, config, first key) and logged, and kept in `timings`.
// The launchpad also sends screenshots to a view that has no picture after a few seconds (launchpad/server/
// phonesnap.ts), so the user always sees the screen.

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"
)

var (
	keyWait      = 1500 * time.Millisecond // no KEY this long after INFO (or a drop): ask for one
	keyKickEvery = 2 * time.Second         // at most one RESET_VIDEO per this
	infoWait     = 20 * time.Second        // video_start fails when no INFO came by then
)

// videoOpts: what the live view asked for, capped by the link the phone is on.
func videoOpts(a map[string]any, kind string) map[string]int {
	o := map[string]int{"maxSize": int(num(a["maxSize"], 1280)), "bitRate": int(num(a["bitRate"], 4_000_000)), "fps": int(num(a["fps"], 30)), "keyIntervalS": int(num(a["keyIntervalS"], 2))}
	capTo := func(k string, v int) {
		if o[k] <= 0 || o[k] > v {
			o[k] = v
		}
	}
	switch kind {
	case "tailscale":
		capTo("maxSize", 720)
		capTo("bitRate", 1_000_000)
		capTo("fps", 15)
	case "lan":
		capTo("maxSize", 1280)
		capTo("bitRate", 4_000_000)
	}
	capTo("keyIntervalS", 2)
	return o
}

// stageClock: the start-up stages of one video_start, as parts (ms each) and one log line.
type stageClock struct {
	mu    sync.Mutex
	t0    time.Time
	last  time.Time
	parts map[string]int64
	order []string
}

func newStageClock() *stageClock {
	n := time.Now()
	return &stageClock{t0: n, last: n, parts: map[string]int64{}}
}

func (c *stageClock) mark(stage string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := time.Now()
	if _, ok := c.parts[stage]; !ok {
		c.order = append(c.order, stage)
	}
	c.parts[stage] += n.Sub(c.last).Milliseconds()
	c.last = n
}

func (c *stageClock) line() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	var b []string
	for _, k := range c.order {
		b = append(b, fmt.Sprintf("%s %d ms", k, c.parts[k]))
	}
	return strings.Join(b, ", ")
}

func (c *stageClock) snapshot() map[string]int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := map[string]int64{}
	for k, v := range c.parts {
		out[k] = v
	}
	return out
}

// keyKicker: asks the encoder for a key frame (throttled) while the stream waits for one.
type keyKicker struct {
	mu      sync.Mutex
	last    time.Time
	gotKey  bool
	kicks   int
	request func() error
}

func (k *keyKicker) kick(why string, logf func(string, ...any)) {
	k.mu.Lock()
	if time.Since(k.last) < keyKickEvery {
		k.mu.Unlock()
		return
	}
	k.last = time.Now()
	k.kicks++
	n := k.kicks
	k.mu.Unlock()
	if n <= 3 || n%10 == 0 {
		logf("video: asking the phone for a key frame (%s; %d so far)", why, n)
	}
	go func() { _ = k.request() }()
}

func (b *bridge) startVideo(d *phoneDev, a map[string]any) (any, error) {
	b.mu.Lock()
	cur := b.mir
	kind := ""
	if b.transport != nil {
		kind = str(b.transport["kind"])
	}
	b.mu.Unlock()
	if kind == "" {
		kind = transportOf(d.serial)
	}
	if cur != nil && cur.video && !cur.isClosed() {
		_ = cur.resetVideo()
		w, h := cur.size()
		return map[string]any{"w": w, "h": h, "codec": "avc1"}, nil
	}
	b.stopMirror()
	clock := newStageClock()
	opts := videoOpts(a, kind)
	info := make(chan map[string]any, 1)
	frames := make(chan []byte, 64)
	m := &mirror{adb: b.adb, serial: d.serial, video: true, opts: opts, mark: clock.mark}
	kk := &keyKicker{request: m.resetVideo}
	var once, keyOnce sync.Once
	var infoAt time.Time
	var waitMu sync.Mutex
	waitKey := false
	m.onWire = func(msg []byte) {
		waitMu.Lock()
		defer waitMu.Unlock()
		switch msg[0] {
		case wInfo:
			var i map[string]any
			_ = json.Unmarshal(msg[5:], &i)
			infoAt = time.Now()
			kk.mu.Lock()
			kk.gotKey = false // a new capture session: its key frame is due
			kk.mu.Unlock()
			once.Do(func() { clock.mark("config"); info <- i })
		case wKey:
			kk.mu.Lock()
			kk.gotKey = true
			kk.mu.Unlock()
			keyOnce.Do(func() {
				clock.mark("key")
				b.log.Printf("video: first key frame; start-up %s (over %s, %d px, %.1f Mbit/s, %d fps)", clock.line(), kind, opts["maxSize"], float64(opts["bitRate"])/1e6, opts["fps"])
			})
		}
		// Backpressure: a slow link drops DELTA frames until the next KEY (never a broken picture), and asks for
		// that KEY now (a hardware encoder may not send one by itself).
		if msg[0] == wDelta && waitKey {
			kk.kick("the link fell behind", b.log.Printf)
			return
		}
		if msg[0] == wKey {
			waitKey = false
		}
		select {
		case frames <- msg:
		default:
			if msg[0] == wDelta || msg[0] == wKey {
				waitKey = true
				kk.kick("the link fell behind", b.log.Printf)
			}
		}
	}
	done := make(chan struct{})
	m.onEnd = func(error) { close(done); b.mirrorEnded(m) }
	go func() {
		for {
			var f []byte
			select {
			case <-done:
				return
			case f = <-frames:
			}
			b.wsMu.Lock()
			ws := b.ws
			b.wsMu.Unlock()
			if ws != nil {
				if err := ws.WriteBinary(f); err != nil {
					m.stop(err)
				}
			}
		}
	}()
	// No KEY after the INFO (or since a drop): ask for one, until one comes.
	go func() {
		tk := time.NewTicker(keyWait / 3)
		defer tk.Stop()
		for {
			select {
			case <-done:
				return
			case <-tk.C:
			}
			waitMu.Lock()
			at, waiting := infoAt, waitKey
			waitMu.Unlock()
			kk.mu.Lock()
			got := kk.gotKey
			kk.mu.Unlock()
			if !at.IsZero() && !got && time.Since(at) > keyWait {
				kk.kick(fmt.Sprintf("no key frame %s after the stream began", keyWait), b.log.Printf)
			} else if waiting {
				kk.kick("the link fell behind", b.log.Printf)
			}
		}
	}()
	if err := m.start(); err != nil {
		b.log.Printf("video_start failed after %s: %v", clock.line(), err)
		return nil, oerr("internal", "%v", err)
	}
	b.mu.Lock()
	b.mir = m
	b.mu.Unlock()
	t := &opTiming{Op: "video_start", At: clock.t0.UnixMilli(), Src: "scrcpy"}
	select {
	case i := <-info:
		t.Ms, t.Parts = time.Since(clock.t0).Milliseconds(), clock.snapshot()
		b.timings.push(*t)
		b.log.Printf("video_start: %d ms (%s; over %s, %d px, %.1f Mbit/s, %d fps)", t.Ms, clock.line(), kind, opts["maxSize"], float64(opts["bitRate"])/1e6, opts["fps"])
		b.sendStatus(map[string]any{"video": true})
		return map[string]any{"w": i["w"], "h": i["h"], "codec": i["codec"], "t": t, "opts": opts}, nil
	case <-time.After(infoWait):
		m.stop(nil)
		b.log.Printf("video_start: no picture from the phone's encoder in %s (%s)", infoWait, clock.line())
		return nil, oerr("timeout", "the phone's video did not start")
	}
}
