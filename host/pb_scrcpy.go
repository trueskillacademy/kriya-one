package main

// The phone's screen as H.264 and take-control input, through the scrcpy server (Apache-2.0, the copy vendored in
// tools/android-device/vendor, embedded here), started over adb exactly as the emulator's live view does
// (tools/android-device/lib/scrcpy.mjs): push the jar, run it with app_process, open its sockets as adb streams
// (localabstract:scrcpy_<scid>): video (when on), then control. The video goes out as app/video-wire.js messages
// (INFO, CONFIG, KEY, DELTA) in PHONE-LINK binary frames (4.7).

import (
	"crypto/rand"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

//go:embed assets/scrcpy-server-v5.0.1
var scrcpyJar []byte

const scrcpyVersion = "5.0.1"
const scrcpyRemote = "/data/local/tmp/kriya-scrcpy-server.jar"

// video-wire.js message types
const (
	wInfo  = 1
	wCfg   = 2
	wKey   = 3
	wDelta = 4
)

func wirePack(t byte, payload []byte) []byte {
	b := make([]byte, 5+len(payload))
	b[0] = t
	binary.BigEndian.PutUint32(b[1:], uint32(len(payload)))
	copy(b[5:], payload)
	return b
}

// scrcpy control messages
const (
	scKey        = 0
	scText       = 1
	scTouch      = 2
	scScroll     = 3
	scSetClip    = 9
	scResetVideo = 17
)

func scKeyMsg(action byte, code, repeat, meta uint32) []byte {
	b := make([]byte, 14)
	b[0], b[1] = scKey, action
	binary.BigEndian.PutUint32(b[2:], code)
	binary.BigEndian.PutUint32(b[6:], repeat)
	binary.BigEndian.PutUint32(b[10:], meta)
	return b
}

func scTouchMsg(action byte, x, y, w, h int, pointer uint64) []byte {
	b := make([]byte, 32)
	b[0], b[1] = scTouch, action
	binary.BigEndian.PutUint64(b[2:], pointer)
	binary.BigEndian.PutUint32(b[10:], uint32(int32(x)))
	binary.BigEndian.PutUint32(b[14:], uint32(int32(y)))
	binary.BigEndian.PutUint16(b[18:], uint16(w))
	binary.BigEndian.PutUint16(b[20:], uint16(h))
	if action != 1 {
		binary.BigEndian.PutUint16(b[22:], 0xffff)
	}
	return b
}

func scScrollMsg(x, y, w, h int, dx, dy float64) []byte {
	b := make([]byte, 21)
	b[0] = scScroll
	binary.BigEndian.PutUint32(b[1:], uint32(int32(x)))
	binary.BigEndian.PutUint32(b[5:], uint32(int32(y)))
	binary.BigEndian.PutUint16(b[9:], uint16(w))
	binary.BigEndian.PutUint16(b[11:], uint16(h))
	i16 := func(f float64) uint16 {
		f = max(-1, min(1, f/16))
		v := int(f * 0x8000)
		v = max(-0x8000, min(0x7fff, v))
		return uint16(int16(v))
	}
	binary.BigEndian.PutUint16(b[13:], i16(dx))
	binary.BigEndian.PutUint16(b[15:], i16(dy))
	return b
}

// scTextMsgs: INJECT_TEXT, ≤ 300 bytes each.
func scTextMsgs(s string) [][]byte {
	var out [][]byte
	for len(s) > 0 {
		n := min(len(s), 300)
		for n < len(s) && n > 0 && !utf8.RuneStart(s[n]) {
			n--
		}
		t := s[:n]
		b := make([]byte, 5+len(t))
		b[0] = scText
		binary.BigEndian.PutUint32(b[1:], uint32(len(t)))
		copy(b[5:], t)
		out = append(out, b)
		s = s[n:]
	}
	return out
}

// scClipMsg: SET_CLIPBOARD (sequence, paste, text): sets the phone's clipboard and, with paste, pastes it into the
// focused field. Any Unicode.
func scClipMsg(seq uint64, paste bool, text string) []byte {
	b := make([]byte, 14+len(text))
	b[0] = scSetClip
	binary.BigEndian.PutUint64(b[1:], seq)
	if paste {
		b[9] = 1
	}
	binary.BigEndian.PutUint32(b[10:], uint32(len(text)))
	copy(b[14:], text)
	return b
}

// scStartAppMsg: START_APP (u8 length + name): the server starts the package's launcher activity.
func scStartAppMsg(name string) []byte {
	if len(name) > 255 {
		name = name[:255]
	}
	return append([]byte{16, byte(len(name))}, name...)
}

// avcCodec: the WebCodecs codec string from an Annex B SPS ("avc1.PPCCLL").
func avcCodec(cfg []byte) string {
	for i := 0; i+6 < len(cfg); i++ {
		if cfg[i] == 0 && cfg[i+1] == 0 && cfg[i+2] == 1 && cfg[i+3]&0x1f == 7 {
			return fmt.Sprintf("avc1.%02x%02x%02x", cfg[i+4], cfg[i+5], cfg[i+6])
		}
	}
	return "avc1.42e01f"
}

// mirror: one scrcpy session on the phone.
type mirror struct {
	adb    *adbClient
	serial string
	video  bool
	opts   map[string]int // maxSize, bitRate, fps, keyIntervalS
	onWire func([]byte)   // video-wire messages out (nil: no video)
	onEnd  func(error)
	// keepActive: the server signals user activity every 4 s (PowerManager.userActivity): the screen stays on while
	// it runs, even under a policy that blocks "Stay awake" and caps the screen timeout.
	keepActive bool
	// mark: called after each start-up stage (push, server, socket, meta) for video_start's timings (pb_video.go)
	mark func(stage string)

	scid    string
	server  net.Conn
	vsock   net.Conn
	control net.Conn
	name    string

	mu      sync.Mutex
	w, h    int
	closed  bool
	clipSeq uint64
	acks    map[uint64]chan struct{}
	wmu     sync.Mutex // control writes
}

func newScid() string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	b[0] &= 0x7f
	return fmt.Sprintf("%02x%02x%02x%02x", b[0], b[1], b[2], b[3])
}

func (m *mirror) start() error {
	m.scid = newScid()
	m.acks = map[uint64]chan struct{}{}
	size, _ := m.adb.Exec(m.serial, "stat -c %s "+scrcpyRemote+" 2>/dev/null", 10*time.Second)
	if strings.TrimSpace(string(size)) != fmt.Sprint(len(scrcpyJar)) {
		_, _ = m.adb.Exec(m.serial, "rm -f "+scrcpyRemote, 10*time.Second)
		if err := m.adb.Push(m.serial, scrcpyJar, scrcpyRemote, 0o644); err != nil {
			return fmt.Errorf("scrcpy: push: %v", err)
		}
	}
	// Android 14+ refuses to load code from a writable file.
	_, _ = m.adb.Exec(m.serial, "chmod 0444 "+scrcpyRemote, 10*time.Second)
	m.stage("push")
	o := func(k string, d int) int {
		if v, ok := m.opts[k]; ok && v > 0 {
			return v
		}
		return d
	}
	args := []string{"scid=" + m.scid, "tunnel_forward=true", "log_level=warn", "audio=false", "control=true",
		"cleanup=true", "power_off_on_close=false", "clipboard_autosync=false", "stay_awake=false"}
	if !m.video {
		args = append(args, "power_on=false") // the agent's session wakes the screen itself (and never past a lock)
	}
	if m.keepActive {
		args = append(args, "keep_active=true")
	}
	if m.video {
		args = append(args, "video=true", "video_codec=h264", fmt.Sprintf("max_size=%d", o("maxSize", 1280)),
			fmt.Sprintf("video_bit_rate=%d", o("bitRate", 4_000_000)), fmt.Sprintf("max_fps=%d", o("fps", 30)),
			fmt.Sprintf("video_codec_options=i-frame-interval=%d", o("keyIntervalS", 2)))
	} else {
		args = append(args, "video=false")
	}
	srv, err := m.adb.Open(m.serial, "shell:CLASSPATH="+scrcpyRemote+" app_process / com.genymobile.scrcpy.Server "+scrcpyVersion+" "+strings.Join(args, " "))
	if err != nil {
		return fmt.Errorf("scrcpy: %v", err)
	}
	m.server = srv
	m.stage("server")
	logc := make(chan string, 1)
	go func() {
		b, _ := io.ReadAll(io.LimitReader(srv, 64*1024))
		logc <- string(b)
		m.stop(errors.New("scrcpy server ended"))
	}()
	sock := "localabstract:scrcpy_" + m.scid
	var first net.Conn
	for i := 0; i < 50 && first == nil; i++ {
		if c, err := m.adb.Open(m.serial, sock); err == nil {
			// the socket is there once its dummy byte comes
			_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
			var d [1]byte
			if _, err := io.ReadFull(c, d[:]); err == nil {
				_ = c.SetReadDeadline(time.Time{})
				first = c
				break
			}
			c.Close()
		}
		m.mu.Lock()
		closed := m.closed
		m.mu.Unlock()
		if closed {
			return fmt.Errorf("scrcpy stopped: %s", tail(<-logc, 300))
		}
		time.Sleep(100 * time.Millisecond)
	}
	if first == nil {
		m.stop(nil)
		return errors.New("scrcpy did not start")
	}
	m.stage("socket")
	if m.video {
		m.vsock = first
		c, err := m.adb.Open(m.serial, sock)
		if err != nil {
			m.stop(nil)
			return fmt.Errorf("scrcpy control: %v", err)
		}
		m.control = c
	} else {
		m.control = first
	}
	var name [64]byte
	if _, err := io.ReadFull(first, name[:]); err != nil {
		m.stop(nil)
		return fmt.Errorf("scrcpy: %v", err)
	}
	m.name = strings.TrimRight(string(name[:]), "\x00")
	if m.video {
		var codec [4]byte
		if _, err := io.ReadFull(m.vsock, codec[:]); err != nil || binary.BigEndian.Uint32(codec[:]) != 0x68323634 {
			m.stop(nil)
			return errors.New("scrcpy: unexpected video codec")
		}
		m.stage("meta")
		go m.readVideo()
	}
	go m.readControl()
	return nil
}

func (m *mirror) stage(name string) {
	if m.mark != nil {
		m.mark(name)
	}
}

func tail(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[len(s)-n:]
	}
	return s
}

func (m *mirror) readVideo() {
	var h [12]byte
	var cfg []byte
	for {
		if _, err := io.ReadFull(m.vsock, h[:]); err != nil {
			m.stop(err)
			return
		}
		if h[0]&0x80 != 0 { // a session packet: the size
			w, hh := int(binary.BigEndian.Uint32(h[4:])), int(binary.BigEndian.Uint32(h[8:]))
			m.mu.Lock()
			m.w, m.h = w, hh
			m.mu.Unlock()
			continue
		}
		v := binary.BigEndian.Uint64(h[:8])
		n := binary.BigEndian.Uint32(h[8:])
		if n > 8<<20 {
			m.stop(errors.New("scrcpy: frame too big"))
			return
		}
		data := make([]byte, n)
		if _, err := io.ReadFull(m.vsock, data); err != nil {
			m.stop(err)
			return
		}
		if m.onWire == nil {
			continue
		}
		switch {
		case v&(1<<62) != 0: // config
			cfg = data
			m.mu.Lock()
			info, _ := json.Marshal(map[string]any{"w": m.w, "h": m.h, "codec": avcCodec(cfg), "name": m.name})
			m.mu.Unlock()
			m.onWire(wirePack(wInfo, info))
			m.onWire(wirePack(wCfg, cfg))
		case v&(1<<61) != 0:
			m.onWire(wirePack(wKey, data))
		default:
			m.onWire(wirePack(wDelta, data))
		}
	}
}

// readControl drains device messages (clipboard, acks of SET_CLIPBOARD, uhid output).
func (m *mirror) readControl() {
	var t [1]byte
	for {
		if _, err := io.ReadFull(m.control, t[:]); err != nil {
			m.stop(err)
			return
		}
		switch t[0] {
		case 0: // CLIPBOARD: u32 len + text
			var l [4]byte
			if _, err := io.ReadFull(m.control, l[:]); err != nil {
				m.stop(err)
				return
			}
			if _, err := io.CopyN(io.Discard, m.control, int64(binary.BigEndian.Uint32(l[:]))); err != nil {
				m.stop(err)
				return
			}
		case 1: // ACK_CLIPBOARD: u64 sequence
			var s [8]byte
			if _, err := io.ReadFull(m.control, s[:]); err != nil {
				m.stop(err)
				return
			}
			seq := binary.BigEndian.Uint64(s[:])
			m.mu.Lock()
			if c := m.acks[seq]; c != nil {
				close(c)
				delete(m.acks, seq)
			}
			m.mu.Unlock()
		case 2: // UHID_OUTPUT: u16 id, u16 size, data
			var hd [4]byte
			if _, err := io.ReadFull(m.control, hd[:]); err != nil {
				m.stop(err)
				return
			}
			if _, err := io.CopyN(io.Discard, m.control, int64(binary.BigEndian.Uint16(hd[2:]))); err != nil {
				m.stop(err)
				return
			}
		default:
			m.stop(fmt.Errorf("scrcpy: unknown device message %d", t[0]))
			return
		}
	}
}

func (m *mirror) send(b []byte) error {
	m.wmu.Lock()
	defer m.wmu.Unlock()
	if m.isClosed() {
		return errors.New("scrcpy: closed")
	}
	_ = m.control.SetWriteDeadline(time.Now().Add(5 * time.Second))
	_, err := m.control.Write(b)
	return err
}

func (m *mirror) isClosed() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closed
}

func (m *mirror) size() (int, int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.w, m.h
}

// touch: x, y in 0..1 of the screen (needs the video: scrcpy maps touches onto the video's size).
func (m *mirror) touch(action byte, x, y float64) error {
	w, h := m.size()
	if w == 0 {
		return errors.New("no video size yet")
	}
	return m.send(scTouchMsg(action, int(x*float64(w)), int(y*float64(h)), w, h, 0xfffffffffffffffe))
}

func (m *mirror) scroll(x, y, dx, dy float64) error {
	w, h := m.size()
	if w == 0 {
		return errors.New("no video size yet")
	}
	return m.send(scScrollMsg(int(x*float64(w)), int(y*float64(h)), w, h, dx, dy))
}

func (m *mirror) key(code int) error {
	if err := m.send(scKeyMsg(0, uint32(code), 0, 0)); err != nil {
		return err
	}
	return m.send(scKeyMsg(1, uint32(code), 0, 0))
}

func (m *mirror) text(s string) error {
	for _, b := range scTextMsgs(s) {
		if err := m.send(b); err != nil {
			return err
		}
	}
	return nil
}

// paste puts text on the clipboard and pastes it into the focused field, waits for the ack, then clears the
// clipboard (the text doesn't stay there).
func (m *mirror) paste(s string) error {
	m.mu.Lock()
	m.clipSeq++
	seq := m.clipSeq
	ack := make(chan struct{})
	m.acks[seq] = ack
	m.mu.Unlock()
	if err := m.send(scClipMsg(seq, true, s)); err != nil {
		return err
	}
	select {
	case <-ack:
	case <-time.After(5 * time.Second):
		return errors.New("the phone did not confirm the paste")
	}
	time.Sleep(150 * time.Millisecond)
	return m.send(scClipMsg(0, false, ""))
}

func (m *mirror) resetVideo() error { return m.send([]byte{scResetVideo}) }

func (m *mirror) stop(err error) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	m.mu.Unlock()
	for _, c := range []net.Conn{m.vsock, m.control, m.server} {
		if c != nil {
			c.Close()
		}
	}
	if m.onEnd != nil {
		go m.onEnd(err)
	}
}
