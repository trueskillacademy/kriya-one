//go:build windows

package main

// The clicker on Windows: Raw Input. A hidden window (never shown) registers for every keyboard with RIDEV_INPUTSINK
// (it gets the keys whichever window has the focus) and learns which device each key came from (the hDevice of
// WM_INPUT; GetRawInputDeviceInfo gives its path, \\?\HID#VID_3243&PID_0122&MI_00#…, so its VID and PID). Windows has
// no way for a user program to take a keyboard away from the system: the presenter's keys also reach the focused
// window. The events say seize:false and the panel drops the copy it got as a keyboard key (docs/CLICKER.md). The
// volume keys come here only when Windows reports them as keyboard keys (VK_VOLUME_*). No cgo: syscall.NewLazyDLL.
//
// The air mouse's click = Talk (0.4.7 N6b): the mouse can't be taken from Windows either, so while the presenter's
// pointer is passed through, the same thread also installs a low-level mouse hook (WH_MOUSE_LL) and registers Raw
// Input for mice. The hook sees every left button event, Raw Input says which mouse it came from; clicker_pass.go
// llGate pairs them: the presenter's left button is swallowed and becomes Talk, every other mouse's click goes
// through (held for a moment and given back with SendInput if the hook ran before Raw Input said whose it was). The
// presenter's movement, wheel and other buttons are never touched. The hook goes when no presenter pointer is open.

import (
	"errors"
	"fmt"
	"os"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	clickerCanSeize  = false
	clickerSeizeNote = "Windows: Raw Input reads the presenter but can't take it from Windows; the panel drops the duplicate keys"
)

var (
	user32                     = syscall.NewLazyDLL("user32.dll")
	kernel32c                  = syscall.NewLazyDLL("kernel32.dll")
	hidDLL                     = syscall.NewLazyDLL("hid.dll")
	procRegisterClassExW       = user32.NewProc("RegisterClassExW")
	procCreateWindowExW        = user32.NewProc("CreateWindowExW")
	procDefWindowProcW         = user32.NewProc("DefWindowProcW")
	procGetMessageW            = user32.NewProc("GetMessageW")
	procTranslateMessage       = user32.NewProc("TranslateMessage")
	procDispatchMessageW       = user32.NewProc("DispatchMessageW")
	procRegisterRawInputDevs   = user32.NewProc("RegisterRawInputDevices")
	procGetRawInputData        = user32.NewProc("GetRawInputData")
	procGetRawInputDeviceList  = user32.NewProc("GetRawInputDeviceList")
	procGetRawInputDeviceInfoW = user32.NewProc("GetRawInputDeviceInfoW")
	procGetModuleHandleW       = kernel32c.NewProc("GetModuleHandleW")
	procCreateFileW            = kernel32c.NewProc("CreateFileW")
	procCloseHandle            = kernel32c.NewProc("CloseHandle")
	procHidDGetProductString   = hidDLL.NewProc("HidD_GetProductString")
	procSetWindowsHookExW      = user32.NewProc("SetWindowsHookExW")
	procUnhookWindowsHookEx    = user32.NewProc("UnhookWindowsHookEx")
	procCallNextHookEx         = user32.NewProc("CallNextHookEx")
	procPeekMessageW           = user32.NewProc("PeekMessageW")
	procPostThreadMessageW     = user32.NewProc("PostThreadMessageW")
	procSendInput              = user32.NewProc("SendInput")
	procSetTimer               = user32.NewProc("SetTimer")
	procKillTimer              = user32.NewProc("KillTimer")
	procGetCurrentThreadId     = kernel32c.NewProc("GetCurrentThreadId")
)

const (
	wmInput         = 0x00FF
	ridInput        = 0x10000003
	rimTypeMouse    = 0
	rimTypeKeyboard = 1
	ridiDeviceName  = 0x20000007
	ridiDeviceInfo  = 0x2000000b
	ridevInputSink  = 0x00000100
	riKeyBreak      = 0x01
	riKeyE0         = 0x02

	ridevRemove          = 0x00000001
	whMouseLL            = 14
	wmTimer              = 0x0113
	wmLButtonDown        = 0x0201
	wmLButtonUp          = 0x0202
	wmAppHook            = 0x8000 + 0x4b // a thread message to the Raw Input thread: the hook on or off (hookN says)
	llmhfInjected        = 0x01
	llmhfLowerILInjected = 0x02
	riMouseLeftDown      = 0x0001
	riMouseLeftUp        = 0x0002
	pmRemove             = 0x0001
	inputMouse           = 0
	mouseeventfLeftDown  = 0x0002
	mouseeventfLeftUp    = 0x0004
	llTimerID            = 0x4b52
	llReinjectMark       = 0x4b524941 // dwExtraInfo of our own SendInput ("KRIA")
)

type wndClassExW struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     uintptr
	hIcon         uintptr
	hCursor       uintptr
	hbrBackground uintptr
	lpszMenuName  *uint16
	lpszClassName *uint16
	hIconSm       uintptr
}

type winMsg struct {
	hwnd    uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      struct{ x, y int32 }
	private uint32
}

type rawInputDevice struct {
	usagePage uint16
	usage     uint16
	flags     uint32
	target    uintptr
}

type rawInputHeader struct {
	dwType  uint32
	dwSize  uint32
	hDevice uintptr
	wParam  uintptr
}

type rawKeyboard struct {
	makeCode, flags, reserved, vKey uint16
	message, extra                  uint32
}

type rawInputDeviceList struct {
	hDevice uintptr
	dwType  uint32
}

// vkToEvdev: Windows virtual-key codes → evdev codes (clicker.go's table names them).
var vkToEvdev = func() map[uint16]uint16 {
	m := map[uint16]uint16{
		0x08: 14, 0x09: 15, 0x0D: 28, 0x1B: 1, 0x20: 57, 0x21: 104, 0x22: 109, 0x23: 107, 0x24: 102,
		0x25: 105, 0x26: 103, 0x27: 106, 0x28: 108, 0x2D: 110, 0x2E: 111, 0x13: 119,
		0xAD: 113, 0xAE: 114, 0xAF: 115, 0xB0: 163, 0xB1: 165, 0xB2: 166, 0xB3: 164, 0xA6: 158, 0xA7: 159,
		0x10: 42, 0xA0: 42, 0xA1: 54, 0x11: 29, 0xA2: 29, 0xA3: 97, 0x12: 56, 0xA4: 56, 0xA5: 100, 0x5B: 125, 0x5C: 126,
		0xBA: 39, 0xBB: 13, 0xBC: 51, 0xBD: 12, 0xBE: 52, 0xBF: 53, 0xC0: 41, 0xDB: 26, 0xDC: 43, 0xDD: 27, 0xDE: 40,
	}
	byKey := map[string]uint16{}
	for code, k := range clickerKeys {
		byKey[k.key] = code
	}
	for c := 'a'; c <= 'z'; c++ {
		m[uint16('A'+(c-'a'))] = byKey[string(c)]
	}
	for c := '0'; c <= '9'; c++ {
		m[uint16(c)] = byKey[string(c)]
	}
	for i := 0; i < 24; i++ {
		m[uint16(0x70+i)] = byKey[fmt.Sprintf("F%d", i+1)]
	}
	return m
}()

type platformClicker struct{}

var reVidPid = regexp.MustCompile(`(?i)VID_([0-9a-f]{4}).*?PID_([0-9a-f]{4})`)

func rawDeviceName(h uintptr) string {
	var n uint32
	procGetRawInputDeviceInfoW.Call(h, ridiDeviceName, 0, uintptr(unsafe.Pointer(&n)))
	if n == 0 || n > 4096 {
		return ""
	}
	buf := make([]uint16, n+1)
	r, _, _ := procGetRawInputDeviceInfoW.Call(h, ridiDeviceName, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n)))
	if int32(r) <= 0 {
		return ""
	}
	return syscall.UTF16ToString(buf)
}

// hidProduct: the device's product string (HidD_GetProductString on a handle opened without access rights).
func hidProduct(path string) string {
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return ""
	}
	h, _, _ := procCreateFileW.Call(uintptr(unsafe.Pointer(p)), 0, 3 /* share read|write */, 0, 3 /* OPEN_EXISTING */, 0, 0)
	if h == 0 || h == ^uintptr(0) {
		return ""
	}
	defer procCloseHandle.Call(h)
	buf := make([]uint16, 128)
	if r, _, _ := procHidDGetProductString.Call(h, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)*2)); r == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf)
}

func (platformClicker) List() []clickerDev {
	var n uint32
	sz := unsafe.Sizeof(rawInputDeviceList{})
	procGetRawInputDeviceList.Call(0, uintptr(unsafe.Pointer(&n)), sz)
	if n == 0 {
		return nil
	}
	list := make([]rawInputDeviceList, n+8)
	n = uint32(len(list))
	r, _, _ := procGetRawInputDeviceList.Call(uintptr(unsafe.Pointer(&list[0])), uintptr(unsafe.Pointer(&n)), sz)
	if int32(r) < 0 {
		return nil
	}
	var out []clickerDev
	for _, e := range list[:r] {
		if e.dwType != rimTypeKeyboard && e.dwType != rimTypeMouse {
			continue
		}
		path := rawDeviceName(e.hDevice)
		if path == "" {
			continue
		}
		// A mouse has buttons: what clicker.go's plan looks for to pass it (its click = Talk).
		d := clickerDev{Path: path, Readable: true, Keys: e.dwType == rimTypeKeyboard, Pointer: e.dwType == rimTypeMouse, Buttons: e.dwType == rimTypeMouse}
		if m := reVidPid.FindStringSubmatch(path); m != nil {
			v, _ := strconv.ParseUint(m[1], 16, 16)
			p, _ := strconv.ParseUint(m[2], 16, 16)
			d.VID, d.PID = uint16(v), uint16(p)
		}
		d.Name = hidProduct(path)
		if d.Name == "" {
			d.Name = map[bool]string{true: "Keyboard", false: "Mouse"}[d.Keys]
			if d.VID != 0 {
				d.Name += fmt.Sprintf(" %04x:%04x", d.VID, d.PID)
			}
		}
		out = append(out, d)
	}
	return out
}

// ---------------------------------------------------------------- the message-only window

var rawIn struct {
	sync.Mutex
	started bool
	err     error
	ready   chan struct{}
	subs    map[string]map[*winReader]bool // device path (lowercase) → readers
	names   map[uintptr]string             // hDevice → path (lowercase)
	thread  uintptr                        // the Raw Input thread's id (wmAppHook goes there)
	hwnd    uintptr

	pass  map[string]map[*winPassReader]bool // the presenters' pointers passed through: device path → readers
	gate  llGate
	hook  uintptr // the low-level mouse hook while one is installed (set on the Raw Input thread)
	hookN int     // pass readers open (the hook is wanted while > 0)
}

type winReader struct {
	path   string
	ch     chan rawKey
	closed chan struct{}
	once   sync.Once
	down   map[uint16]bool
}

func startRawInput() error {
	rawIn.Lock()
	if rawIn.started {
		rawIn.Unlock()
		<-rawIn.ready
		return rawIn.err
	}
	rawIn.started = true
	rawIn.ready = make(chan struct{})
	rawIn.subs = map[string]map[*winReader]bool{}
	rawIn.names = map[uintptr]string{}
	rawIn.pass = map[string]map[*winPassReader]bool{}
	rawIn.gate.noDefer = os.Getenv("KRIYA_HOST_CLICKER_HOOK") == "nodefer"
	rawIn.Unlock()
	go rawInputLoop()
	<-rawIn.ready
	return rawIn.err
}

func rawInputLoop() {
	runtime.LockOSThread()
	fail := func(err error) {
		rawIn.err = err
		close(rawIn.ready)
	}
	hinst, _, _ := procGetModuleHandleW.Call(0)
	cls, _ := syscall.UTF16PtrFromString("KriyaHostClicker")
	wc := wndClassExW{lpfnWndProc: syscall.NewCallback(rawWndProc), hInstance: hinst, lpszClassName: cls}
	wc.cbSize = uint32(unsafe.Sizeof(wc))
	if r, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); r == 0 {
		fail(fmt.Errorf("RegisterClassEx: %v", err))
		return
	}
	// A hidden top-level window, never shown (some Windows builds don't send RIDEV_INPUTSINK input to a
	// message-only window).
	hwnd, _, err := procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(cls)), 0, 0x80000000 /* WS_POPUP */, 0, 0, 0, 0, 0, 0, hinst, 0)
	if hwnd == 0 {
		fail(fmt.Errorf("CreateWindowEx: %v", err))
		return
	}
	devs := []rawInputDevice{{usagePage: 0x01, usage: 0x06, flags: ridevInputSink, target: hwnd}}
	if r, _, err := procRegisterRawInputDevs.Call(uintptr(unsafe.Pointer(&devs[0])), uintptr(len(devs)), unsafe.Sizeof(devs[0])); r == 0 {
		fail(fmt.Errorf("RegisterRawInputDevices: %v", err))
		return
	}
	tid, _, _ := procGetCurrentThreadId.Call()
	rawIn.Lock()
	rawIn.thread, rawIn.hwnd = tid, hwnd
	rawIn.Unlock()
	close(rawIn.ready)
	var m winMsg
	for {
		r, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			return
		}
		if m.hwnd == 0 && m.message == wmAppHook {
			llHookSet()
			continue
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func rawWndProc(hwnd, msg, wParam, lParam uintptr) uintptr {
	switch {
	case msg == wmInput:
		onRawInput(lParam)
	case msg == wmTimer && wParam == llTimerID:
		rawIn.Lock()
		acts := rawIn.gate.expire(time.Now())
		rawIn.Unlock()
		llDo(acts)
		return 0
	}
	r, _, _ := procDefWindowProcW.Call(hwnd, msg, wParam, lParam)
	return r
}

func onRawInput(h uintptr) {
	var size uint32
	hs := unsafe.Sizeof(rawInputHeader{})
	procGetRawInputData.Call(h, ridInput, 0, uintptr(unsafe.Pointer(&size)), hs)
	if size == 0 || size > 1024 {
		return
	}
	buf := make([]byte, size)
	if r, _, _ := procGetRawInputData.Call(h, ridInput, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)), hs); int32(r) <= 0 {
		return
	}
	hdr := (*rawInputHeader)(unsafe.Pointer(&buf[0]))
	if hdr.dwType == rimTypeMouse {
		onRawMouse(hdr.hDevice, buf[hs:])
		return
	}
	if hdr.dwType != rimTypeKeyboard || uintptr(len(buf)) < hs+unsafe.Sizeof(rawKeyboard{}) {
		return
	}
	kb := (*rawKeyboard)(unsafe.Pointer(&buf[hs]))
	rawIn.Lock()
	path, ok := rawIn.names[hdr.hDevice]
	if !ok {
		path = strings.ToLower(rawDeviceName(hdr.hDevice))
		rawIn.names[hdr.hDevice] = path
	}
	var subs []*winReader
	for r := range rawIn.subs[path] {
		subs = append(subs, r)
	}
	rawIn.Unlock()
	code, ok := vkToEvdev[kb.vKey]
	if !ok || code == 0 || len(subs) == 0 {
		return
	}
	up := kb.flags&riKeyBreak != 0
	for _, r := range subs {
		v := int32(1)
		if up {
			v = 0
			delete(r.down, code)
		} else if r.down[code] {
			v = 2
		} else {
			r.down[code] = true
		}
		select {
		case r.ch <- rawKey{Code: code, Value: v}:
		default:
		}
	}
}

func (platformClicker) Open(d clickerDev, grab bool) (clickerReader, error) {
	if grab && d.Pointer && !d.Keys {
		return openPass(d) // the air mouse passed through: its click = Talk (clicker.go clickerPlanFor)
	}
	if grab {
		return nil, errors.New("Windows can't hold a keyboard exclusively")
	}
	if err := startRawInput(); err != nil {
		return nil, err
	}
	r := &winReader{path: strings.ToLower(d.Path), ch: make(chan rawKey, 256), closed: make(chan struct{}), down: map[uint16]bool{}}
	rawIn.Lock()
	if rawIn.subs[r.path] == nil {
		rawIn.subs[r.path] = map[*winReader]bool{}
	}
	rawIn.subs[r.path][r] = true
	rawIn.Unlock()
	return r, nil
}

func (r *winReader) Next() (rawKey, error) {
	select {
	case k := <-r.ch:
		return k, nil
	case <-r.closed:
		return rawKey{}, errors.New("closed")
	}
}

func (r *winReader) Close() error {
	r.once.Do(func() {
		rawIn.Lock()
		delete(rawIn.subs[r.path], r)
		rawIn.Unlock()
		close(r.closed)
	})
	return nil
}

func clickerPermissionHintOS(clickerDev) string { return "" }
func clickerListNote() string                   { return "" }
func clickerAfterLearnNote(ClickerDevice) string {
	return "On Windows the presenter's keys also reach the focused window; Kriya's panel drops the duplicates (docs/CLICKER.md)."
}

// ---------------------------------------------------------------- the air mouse's click = Talk (N6b)

const (
	clickerCanPass  = true
	clickerPassNote = ""
)

// msllHookStruct: MSLLHOOKSTRUCT, what the low-level mouse hook gets.
type msllHookStruct struct {
	pt          struct{ x, y int32 }
	mouseData   uint32
	flags       uint32
	time        uint32
	dwExtraInfo uintptr
}

// winMouseInput: INPUT with a MOUSEINPUT (the union is aligned as MOUSEINPUT's ULONG_PTR, as Go aligns mi).
type winMouseInput struct {
	typ uint32
	mi  struct {
		dx, dy      int32
		mouseData   uint32
		dwFlags     uint32
		time        uint32
		dwExtraInfo uintptr
	}
}

// winPassReader: the presenter's pointer passed through. It gives only its left button (as BTN_LEFT, then a SYN):
// the hook already swallowed it, and the rest of the presenter's events were never taken from Windows.
type winPassReader struct {
	path   string
	ch     chan rawEvent
	closed chan struct{}
	once   sync.Once
}

var llProc = syscall.NewCallback(llMouseProc)

func openPass(d clickerDev) (clickerReader, error) {
	if err := startRawInput(); err != nil {
		return nil, err
	}
	r := &winPassReader{path: strings.ToLower(d.Path), ch: make(chan rawEvent, 64), closed: make(chan struct{})}
	rawIn.Lock()
	if rawIn.pass[r.path] == nil {
		rawIn.pass[r.path] = map[*winPassReader]bool{}
	}
	rawIn.pass[r.path][r] = true
	rawIn.hookN++
	first := rawIn.hookN == 1
	tid := rawIn.thread
	rawIn.Unlock()
	if first {
		procPostThreadMessageW.Call(tid, wmAppHook, 1, 0)
	}
	return r, nil
}

func (r *winPassReader) NextRaw() (rawEvent, error) {
	select {
	case e := <-r.ch:
		return e, nil
	case <-r.closed:
		return rawEvent{}, errors.New("closed")
	}
}

func (r *winPassReader) Next() (rawKey, error) {
	for {
		e, err := r.NextRaw()
		if err != nil {
			return rawKey{}, err
		}
		if e.Type == evTypeKey {
			return rawKey{Code: e.Code, Value: e.Value}, nil
		}
	}
}

func (r *winPassReader) Close() error {
	r.once.Do(func() {
		rawIn.Lock()
		delete(rawIn.pass[r.path], r)
		if len(rawIn.pass[r.path]) == 0 {
			delete(rawIn.pass, r.path)
		}
		rawIn.hookN--
		last := rawIn.hookN == 0
		tid := rawIn.thread
		rawIn.Unlock()
		close(r.closed)
		if last {
			procPostThreadMessageW.Call(tid, wmAppHook, 0, 0)
		}
	})
	return nil
}

// llHookSet: the hook and Raw Input for mice on (or off), on the Raw Input thread (a low-level hook is called on the
// thread that installed it, from its message loop). Off: whatever the gate still holds goes back to Windows.
func llHookSet() {
	rawIn.Lock()
	want := rawIn.hookN > 0 // the latest word: messages may have crossed
	hwnd := rawIn.hwnd
	have := rawIn.hook != 0
	rawIn.Unlock()
	switch {
	case want && !have:
		devs := []rawInputDevice{{usagePage: 0x01, usage: 0x02, flags: ridevInputSink, target: hwnd}}
		procRegisterRawInputDevs.Call(uintptr(unsafe.Pointer(&devs[0])), 1, unsafe.Sizeof(devs[0]))
		hinst, _, _ := procGetModuleHandleW.Call(0)
		h, _, _ := procSetWindowsHookExW.Call(whMouseLL, llProc, hinst, 0)
		if h == 0 {
			return // the click stays a click; nothing is swallowed
		}
		procSetTimer.Call(hwnd, llTimerID, 50, 0)
		rawIn.Lock()
		rawIn.hook = h
		rawIn.Unlock()
	case !want && have:
		rawIn.Lock()
		h := rawIn.hook
		rawIn.hook = 0
		acts := rawIn.gate.reset()
		rawIn.Unlock()
		procUnhookWindowsHookEx.Call(h)
		procKillTimer.Call(hwnd, llTimerID)
		devs := []rawInputDevice{{usagePage: 0x01, usage: 0x02, flags: ridevRemove}}
		procRegisterRawInputDevs.Call(uintptr(unsafe.Pointer(&devs[0])), 1, unsafe.Sizeof(devs[0]))
		llDo(acts)
	}
}

// llMouseProc: the low-level mouse hook. Only the left button is looked at; anything else goes on at once.
func llMouseProc(nCode, wParam, lParam uintptr) uintptr {
	if int32(nCode) >= 0 && (wParam == wmLButtonDown || wParam == wmLButtonUp) {
		info := *(**msllHookStruct)(unsafe.Pointer(&lParam)) // a pointer Windows passed as an LPARAM
		injected := info.flags&(llmhfInjected|llmhfLowerILInjected) != 0 || info.dwExtraInfo == llReinjectMark
		if !injected {
			llDrainRawInput() // Raw Input for this very click may be queued already: count it first
		}
		rawIn.Lock()
		swallow, acts := rawIn.gate.hook(wParam == wmLButtonDown, injected, time.Now())
		rawIn.Unlock()
		llDo(acts)
		if swallow {
			return 1
		}
	}
	r, _, _ := procCallNextHookEx.Call(0, nCode, wParam, lParam)
	return r
}

// llDrainRawInput: the WM_INPUT messages waiting in this thread's queue, handled now.
func llDrainRawInput() {
	var m winMsg
	for i := 0; i < 32; i++ {
		r, _, _ := procPeekMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, wmInput, wmInput, pmRemove)
		if r == 0 {
			return
		}
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
}

// onRawMouse: Raw Input from a mouse (b: the RAWMOUSE). Its left button events go to the gate, with whether it is a
// passed-through presenter's.
func onRawMouse(hDevice uintptr, b []byte) {
	if hDevice == 0 || len(b) < 8 {
		return // injected (SendInput) input has no device
	}
	flags := uint16(b[4]) | uint16(b[5])<<8 // usButtonFlags, after usFlags and its padding
	if flags&(riMouseLeftDown|riMouseLeftUp) == 0 {
		return
	}
	rawIn.Lock()
	if rawIn.hook == 0 {
		rawIn.Unlock()
		return
	}
	path, ok := rawIn.names[hDevice]
	if !ok {
		rawIn.Unlock()
		p := strings.ToLower(rawDeviceName(hDevice))
		rawIn.Lock()
		rawIn.names[hDevice] = p
		path = p
	}
	who := ""
	if len(rawIn.pass[path]) > 0 {
		who = path // a presenter's pointer
	}
	now := time.Now()
	var acts []llAct
	if flags&riMouseLeftDown != 0 {
		acts = append(acts, rawIn.gate.rawInput(who, true, now)...)
	}
	if flags&riMouseLeftUp != 0 {
		acts = append(acts, rawIn.gate.rawInput(who, false, now)...)
	}
	rawIn.Unlock()
	llDo(acts)
}

// llDo: Talk goes to the pass readers of that presenter's pointer, a reinjection back to Windows.
func llDo(acts []llAct) {
	for _, a := range acts {
		switch {
		case a.Talk:
			v := int32(0)
			if a.Down {
				v = 1
			}
			rawIn.Lock()
			var rs []*winPassReader
			for r := range rawIn.pass[a.Path] {
				rs = append(rs, r)
			}
			rawIn.Unlock()
			for _, r := range rs {
				select {
				case r.ch <- rawEvent{Type: evTypeKey, Code: ckBtnLeft, Value: v}:
				default:
				}
				select {
				case r.ch <- rawEvent{Type: evTypeSyn}:
				default:
				}
			}
		case a.Reinject:
			in := winMouseInput{typ: inputMouse}
			in.mi.dwFlags = mouseeventfLeftUp
			if a.Down {
				in.mi.dwFlags = mouseeventfLeftDown
			}
			in.mi.dwExtraInfo = llReinjectMark
			procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
		}
	}
}

// platformPointerOpen (Windows): nothing to make. The presenter's movement is never taken from Windows (only its
// left button is swallowed, by the hook), so nothing goes back: Write is never called with anything to do.
func platformPointerOpen() (clickerPointerOut, error) { return winNoPointer{}, nil }

type winNoPointer struct{}

func (winNoPointer) Write([]rawEvent) error { return nil }
func (winNoPointer) Close() error           { return nil }

// platformHoldOpen: no hold reader here (Linux reads the hidraw node, clicker_hold.go).
func platformHoldOpen(clickerDev) (clickerHoldReader, string, error) {
	return nil, "", errClickerHoldNone
}
