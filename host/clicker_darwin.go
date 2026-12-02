//go:build darwin

package main

// The clicker on macOS: IOKit HID, without cgo (github.com/ebitengine/purego loads IOKit and CoreFoundation, so the
// binary still cross-compiles with CGO_ENABLED=0). Each HID interface of the presenter is its own IOHIDDevice (the
// keyboard, the consumer control with the volume keys, the air mouse); a keyboard or consumer interface is opened
// with kIOHIDOptionsTypeSeizeDevice, so its keys reach no other program, and its input values come to a callback on a
// CFRunLoop of a locked thread. The air mouse is not opened at all: it keeps moving the cursor. Reading a keyboard
// needs the Input Monitoring permission (System Settings → Privacy & Security → Input Monitoring → kriya-host);
// `kriya-host clicker learn` asks for it (IOHIDRequestAccess).
//
// The air mouse's click = Talk (0.4.7 N6b): with the setting on, the air mouse's interface is seized as well; its
// values become evdev-style events (clicker_pass.go macPointerEvent), clicker.go readPass makes its left button Talk,
// and everything else (the movement, the wheel, the other buttons) is posted back to macOS with CGEventPost
// (macPointerOut, CoreGraphics through purego). Posting needs the Accessibility permission: without it (or without
// Input Monitoring) the air mouse is not taken at all, so the cursor never freezes, and the hello says which
// permission to give (Settings → Clicker shows it).
//
// The devices are listed hidapi's way: an IOHIDManager matching everything, IOHIDManagerCopyDevices, the properties
// read from each; a device is named by its IORegistry entry id (hid:<id>), and opened again from that id.

import (
	"errors"
	"fmt"
	"os"
	"runtime"
	"sync"
	"time"
	"unsafe"

	"github.com/ebitengine/purego"
)

const (
	clickerCanSeize  = true
	clickerSeizeNote = "macOS: the keyboard and volume interfaces are seized (Input Monitoring permission); the air mouse's movement stays with macOS (its click is Talk unless air-click is mouse: Accessibility permission)"
)

const (
	kIOHIDOptionsTypeNone        = 0
	kIOHIDOptionsTypeSeizeDevice = 1
	kCFStringEncodingUTF8        = 0x08000100
	kCFNumberSInt64Type          = 4
	kIOReturnSuccess             = 0
	kIOReturnExclusiveAccess     = 0xe00002c5
	kIOReturnNotPermitted        = 0xe00002e2
	kIOReturnNotPrivileged       = 0xe00002c1
	kIOHIDRequestTypeListenEvent = 1
)

var mac struct {
	once sync.Once
	err  error

	cfRunLoopDefaultMode uintptr

	CFStringCreateWithCString func(alloc uintptr, s string, enc uint32) uintptr
	CFStringGetCString        func(s uintptr, buf *byte, n int64, enc uint32) bool
	CFNumberGetValue          func(n uintptr, typ int64, out unsafe.Pointer) bool
	CFGetTypeID               func(r uintptr) uint64
	CFNumberGetTypeID         func() uint64
	CFStringGetTypeID         func() uint64
	CFArrayGetTypeID          func() uint64
	CFArrayGetCount           func(a uintptr) int64
	CFArrayGetValueAtIndex    func(a uintptr, i int64) uintptr
	CFDictionaryGetValue      func(d, key uintptr) uintptr
	CFSetGetCount             func(s uintptr) int64
	CFSetGetValues            func(s uintptr, out unsafe.Pointer)
	CFRelease                 func(r uintptr)
	CFRetain                  func(r uintptr) uintptr
	CFRunLoopGetCurrent       func() uintptr
	CFRunLoopRunInMode        func(mode uintptr, seconds float64, returnAfterSource bool) int32

	IOHIDManagerCreate                func(alloc uintptr, opts uint32) uintptr
	IOHIDManagerSetDeviceMatching     func(m, dict uintptr)
	IOHIDManagerCopyDevices           func(m uintptr) uintptr
	IOHIDDeviceGetProperty            func(d, key uintptr) uintptr
	IOHIDDeviceGetService             func(d uintptr) uint32
	IOHIDDeviceCreate                 func(alloc uintptr, service uint32) uintptr
	IOHIDDeviceOpen                   func(d uintptr, opts uint32) int32
	IOHIDDeviceClose                  func(d uintptr, opts uint32) int32
	IOHIDDeviceScheduleWithRunLoop    func(d, rl, mode uintptr)
	IOHIDDeviceUnscheduleFromRunLoop  func(d, rl, mode uintptr)
	IOHIDDeviceRegisterInputValueCB   func(d, cb, ctx uintptr)
	IOHIDDeviceRegisterRemovalCB      func(d, cb, ctx uintptr)
	IOHIDValueGetElement              func(v uintptr) uintptr
	IOHIDValueGetIntegerValue         func(v uintptr) int64
	IOHIDElementGetUsagePage          func(e uintptr) uint32
	IOHIDElementGetUsage              func(e uintptr) uint32
	IORegistryEntryGetRegistryEntryID func(entry uint32, id *uint64) int32
	IORegistryEntryIDMatching         func(id uint64) uintptr
	IOServiceGetMatchingService       func(port uint32, matching uintptr) uint32
	IOObjectRelease                   func(o uint32) int32
	IOHIDCheckAccess                  func(req uint32) uint32
	IOHIDRequestAccess                func(req uint32) bool

	valueCB, removalCB uintptr
}

func macLoad() error {
	mac.once.Do(func() {
		cf, err := purego.Dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			mac.err = err
			return
		}
		iokit, err := purego.Dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			mac.err = err
			return
		}
		reg := func(fn any, lib uintptr, name string) {
			if mac.err == nil {
				if _, err := purego.Dlsym(lib, name); err != nil {
					mac.err = fmt.Errorf("%s: %v", name, err)
					return
				}
				purego.RegisterLibFunc(fn, lib, name)
			}
		}
		reg(&mac.CFStringCreateWithCString, cf, "CFStringCreateWithCString")
		reg(&mac.CFStringGetCString, cf, "CFStringGetCString")
		reg(&mac.CFNumberGetValue, cf, "CFNumberGetValue")
		reg(&mac.CFGetTypeID, cf, "CFGetTypeID")
		reg(&mac.CFNumberGetTypeID, cf, "CFNumberGetTypeID")
		reg(&mac.CFStringGetTypeID, cf, "CFStringGetTypeID")
		reg(&mac.CFArrayGetTypeID, cf, "CFArrayGetTypeID")
		reg(&mac.CFArrayGetCount, cf, "CFArrayGetCount")
		reg(&mac.CFArrayGetValueAtIndex, cf, "CFArrayGetValueAtIndex")
		reg(&mac.CFDictionaryGetValue, cf, "CFDictionaryGetValue")
		reg(&mac.CFSetGetCount, cf, "CFSetGetCount")
		reg(&mac.CFSetGetValues, cf, "CFSetGetValues")
		reg(&mac.CFRelease, cf, "CFRelease")
		reg(&mac.CFRetain, cf, "CFRetain")
		reg(&mac.CFRunLoopGetCurrent, cf, "CFRunLoopGetCurrent")
		reg(&mac.CFRunLoopRunInMode, cf, "CFRunLoopRunInMode")
		reg(&mac.IOHIDManagerCreate, iokit, "IOHIDManagerCreate")
		reg(&mac.IOHIDManagerSetDeviceMatching, iokit, "IOHIDManagerSetDeviceMatching")
		reg(&mac.IOHIDManagerCopyDevices, iokit, "IOHIDManagerCopyDevices")
		reg(&mac.IOHIDDeviceGetProperty, iokit, "IOHIDDeviceGetProperty")
		reg(&mac.IOHIDDeviceGetService, iokit, "IOHIDDeviceGetService")
		reg(&mac.IOHIDDeviceCreate, iokit, "IOHIDDeviceCreate")
		reg(&mac.IOHIDDeviceOpen, iokit, "IOHIDDeviceOpen")
		reg(&mac.IOHIDDeviceClose, iokit, "IOHIDDeviceClose")
		reg(&mac.IOHIDDeviceScheduleWithRunLoop, iokit, "IOHIDDeviceScheduleWithRunLoop")
		reg(&mac.IOHIDDeviceUnscheduleFromRunLoop, iokit, "IOHIDDeviceUnscheduleFromRunLoop")
		reg(&mac.IOHIDDeviceRegisterInputValueCB, iokit, "IOHIDDeviceRegisterInputValueCallback")
		reg(&mac.IOHIDDeviceRegisterRemovalCB, iokit, "IOHIDDeviceRegisterRemovalCallback")
		reg(&mac.IOHIDValueGetElement, iokit, "IOHIDValueGetElement")
		reg(&mac.IOHIDValueGetIntegerValue, iokit, "IOHIDValueGetIntegerValue")
		reg(&mac.IOHIDElementGetUsagePage, iokit, "IOHIDElementGetUsagePage")
		reg(&mac.IOHIDElementGetUsage, iokit, "IOHIDElementGetUsage")
		reg(&mac.IORegistryEntryGetRegistryEntryID, iokit, "IORegistryEntryGetRegistryEntryID")
		reg(&mac.IORegistryEntryIDMatching, iokit, "IORegistryEntryIDMatching")
		reg(&mac.IOServiceGetMatchingService, iokit, "IOServiceGetMatchingService")
		reg(&mac.IOObjectRelease, iokit, "IOObjectRelease")
		reg(&mac.IOHIDCheckAccess, iokit, "IOHIDCheckAccess")
		reg(&mac.IOHIDRequestAccess, iokit, "IOHIDRequestAccess")
		if mac.err != nil {
			return
		}
		sym, err := purego.Dlsym(cf, "kCFRunLoopDefaultMode")
		if err != nil {
			mac.err = err
			return
		}
		mac.cfRunLoopDefaultMode = derefPtr(sym)
		mac.valueCB = purego.NewCallback(macValueCallback)
		mac.removalCB = purego.NewCallback(macRemovalCallback)
	})
	return mac.err
}

// derefPtr: the value at a C address (a CFStringRef global from Dlsym).
func derefPtr(addr uintptr) uintptr { return **(**uintptr)(unsafe.Pointer(&addr)) }

var cfKeys struct {
	sync.Once
	vendor, product, name, page, usage, pairs, pairPage, pairUsage uintptr
}

func cfStr(s string) uintptr { return mac.CFStringCreateWithCString(0, s, kCFStringEncodingUTF8) }

func macKeys() {
	cfKeys.Do(func() {
		cfKeys.vendor, cfKeys.product, cfKeys.name = cfStr("VendorID"), cfStr("ProductID"), cfStr("Product")
		cfKeys.page, cfKeys.usage, cfKeys.pairs = cfStr("PrimaryUsagePage"), cfStr("PrimaryUsage"), cfStr("DeviceUsagePairs")
		cfKeys.pairPage, cfKeys.pairUsage = cfStr("DeviceUsagePage"), cfStr("DeviceUsage")
	})
}

func cfNumber(r uintptr) (int64, bool) {
	if r == 0 || mac.CFGetTypeID(r) != mac.CFNumberGetTypeID() {
		return 0, false
	}
	var v int64
	ok := mac.CFNumberGetValue(r, kCFNumberSInt64Type, unsafe.Pointer(&v))
	return v, ok
}

func cfString(r uintptr) string {
	if r == 0 || mac.CFGetTypeID(r) != mac.CFStringGetTypeID() {
		return ""
	}
	buf := make([]byte, 256)
	if !mac.CFStringGetCString(r, &buf[0], int64(len(buf)), kCFStringEncodingUTF8) {
		return ""
	}
	for i, b := range buf {
		if b == 0 {
			return string(buf[:i])
		}
	}
	return string(buf)
}

// macKind: what the interface's top-level collections are (DeviceUsagePairs, else the primary usage).
func macKind(dev uintptr) (pointer, keys bool) {
	note := func(page, usage int64) {
		switch {
		case page == 1 && (usage == 1 || usage == 2):
			pointer = true
		case page == 1 && (usage == 6 || usage == 7), page == 0x0C && usage == 1:
			keys = true
		}
	}
	if arr := mac.IOHIDDeviceGetProperty(dev, cfKeys.pairs); arr != 0 && mac.CFGetTypeID(arr) == mac.CFArrayGetTypeID() {
		for i := int64(0); i < mac.CFArrayGetCount(arr); i++ {
			d := mac.CFArrayGetValueAtIndex(arr, i)
			p, _ := cfNumber(mac.CFDictionaryGetValue(d, cfKeys.pairPage))
			u, _ := cfNumber(mac.CFDictionaryGetValue(d, cfKeys.pairUsage))
			note(p, u)
		}
		return
	}
	p, _ := cfNumber(mac.IOHIDDeviceGetProperty(dev, cfKeys.page))
	u, _ := cfNumber(mac.IOHIDDeviceGetProperty(dev, cfKeys.usage))
	note(p, u)
	return
}

type platformClicker struct{}

func (platformClicker) List() []clickerDev {
	if macLoad() != nil {
		return nil
	}
	macKeys()
	mgr := mac.IOHIDManagerCreate(0, kIOHIDOptionsTypeNone)
	if mgr == 0 {
		return nil
	}
	defer mac.CFRelease(mgr)
	mac.IOHIDManagerSetDeviceMatching(mgr, 0)
	set := mac.IOHIDManagerCopyDevices(mgr)
	if set == 0 {
		return nil
	}
	defer mac.CFRelease(set)
	n := mac.CFSetGetCount(set)
	if n <= 0 {
		return nil
	}
	refs := make([]uintptr, n)
	mac.CFSetGetValues(set, unsafe.Pointer(&refs[0]))
	var out []clickerDev
	for _, dev := range refs {
		var id uint64
		if svc := mac.IOHIDDeviceGetService(dev); svc == 0 || mac.IORegistryEntryGetRegistryEntryID(svc, &id) != kIOReturnSuccess {
			continue
		}
		v, _ := cfNumber(mac.IOHIDDeviceGetProperty(dev, cfKeys.vendor))
		p, _ := cfNumber(mac.IOHIDDeviceGetProperty(dev, cfKeys.product))
		pointer, keys := macKind(dev)
		// A mouse or pointer collection has buttons (the Button page): what clicker.go's plan looks for to pass it.
		out = append(out, clickerDev{Path: fmt.Sprintf("hid:%x", id), Name: cfString(mac.IOHIDDeviceGetProperty(dev, cfKeys.name)), VID: uint16(v), PID: uint16(p), Pointer: pointer, Keys: keys, Buttons: pointer, Readable: true})
	}
	return out
}

// ---------------------------------------------------------------- reading one interface

type macReader struct {
	id     uintptr // the callbacks' context
	ch     chan rawKey
	raw    bool          // the air mouse passed through: every value goes to rawCh (NextRaw), a SYN after each batch
	rawCh  chan rawEvent // raw only
	dirty  bool          // raw: values since the last SYN (the run loop's thread only)
	done   chan struct{}
	once   sync.Once
	closed chan struct{}
}

var macReaders struct {
	sync.Mutex
	next uintptr
	m    map[uintptr]*macReader
}

func macValueCallback(ctx, result, sender, value uintptr) uintptr {
	macReaders.Lock()
	r := macReaders.m[ctx]
	macReaders.Unlock()
	if r == nil {
		return 0
	}
	el := mac.IOHIDValueGetElement(value)
	if r.raw {
		if e, ok := macPointerEvent(mac.IOHIDElementGetUsagePage(el), mac.IOHIDElementGetUsage(el), mac.IOHIDValueGetIntegerValue(value)); ok {
			select {
			case r.rawCh <- e:
				r.dirty = true
			default:
			}
		}
		return 0
	}
	code, ok := hidToEvdev(mac.IOHIDElementGetUsagePage(el), mac.IOHIDElementGetUsage(el))
	if !ok {
		return 0
	}
	v := int32(0)
	if mac.IOHIDValueGetIntegerValue(value) != 0 {
		v = 1
	}
	select {
	case r.ch <- rawKey{Code: code, Value: v}:
	default:
	}
	return 0
}

func macRemovalCallback(ctx, result, sender uintptr) uintptr {
	macReaders.Lock()
	r := macReaders.m[ctx]
	macReaders.Unlock()
	if r != nil {
		r.stop()
	}
	return 0
}

func (r *macReader) stop() { r.once.Do(func() { close(r.done) }) }

var errMacPermission = fmt.Errorf("%w: macOS refused to open the presenter: give kriya-host Input Monitoring (System Settings → Privacy & Security → Input Monitoring), then restart it", os.ErrPermission)

func (platformClicker) Open(d clickerDev, grab bool) (clickerReader, error) {
	if err := macLoad(); err != nil {
		return nil, err
	}
	var entry uint64
	if _, err := fmt.Sscanf(d.Path, "hid:%x", &entry); err != nil {
		return nil, fmt.Errorf("bad device %q", d.Path)
	}
	macReaders.Lock()
	if macReaders.m == nil {
		macReaders.m = map[uintptr]*macReader{}
	}
	macReaders.next++
	r := &macReader{id: macReaders.next, ch: make(chan rawKey, 256), done: make(chan struct{}), closed: make(chan struct{})}
	// A pointer interface is grabbed only to pass it through (clicker.go clickerPlanFor): its values all come raw.
	if grab && d.Pointer && !d.Keys {
		r.raw, r.rawCh = true, make(chan rawEvent, 1024)
	}
	macReaders.m[r.id] = r
	macReaders.Unlock()
	opened := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		defer close(r.closed)
		defer func() {
			macReaders.Lock()
			delete(macReaders.m, r.id)
			macReaders.Unlock()
		}()
		svc := mac.IOServiceGetMatchingService(0, mac.IORegistryEntryIDMatching(entry)) // consumes the matching dict
		if svc == 0 {
			opened <- errors.New("the device is gone")
			return
		}
		dev := mac.IOHIDDeviceCreate(0, svc)
		mac.IOObjectRelease(svc)
		if dev == 0 {
			opened <- errors.New("IOHIDDeviceCreate failed")
			return
		}
		defer mac.CFRelease(dev)
		opts := uint32(kIOHIDOptionsTypeNone)
		if grab {
			opts = kIOHIDOptionsTypeSeizeDevice
		}
		switch ret := uint32(mac.IOHIDDeviceOpen(dev, opts)); ret {
		case kIOReturnSuccess:
		case kIOReturnNotPermitted, kIOReturnNotPrivileged:
			opened <- errMacPermission
			return
		case kIOReturnExclusiveAccess:
			opened <- errClickerBusy
			return
		default:
			opened <- fmt.Errorf("IOHIDDeviceOpen: 0x%x", ret)
			return
		}
		rl := mac.CFRunLoopGetCurrent()
		mac.IOHIDDeviceRegisterInputValueCB(dev, mac.valueCB, r.id)
		mac.IOHIDDeviceRegisterRemovalCB(dev, mac.removalCB, r.id)
		mac.IOHIDDeviceScheduleWithRunLoop(dev, rl, mac.cfRunLoopDefaultMode)
		opened <- nil
		for {
			select {
			case <-r.done:
				mac.IOHIDDeviceRegisterInputValueCB(dev, 0, 0)
				mac.IOHIDDeviceUnscheduleFromRunLoop(dev, rl, mac.cfRunLoopDefaultMode)
				mac.IOHIDDeviceClose(dev, opts)
				return
			default:
			}
			// Raw: back after each batch of values (a report), which then ends with a SYN, as evdev's does.
			mac.CFRunLoopRunInMode(mac.cfRunLoopDefaultMode, 0.25, r.raw)
			if r.raw && r.dirty {
				r.dirty = false
				select {
				case r.rawCh <- rawEvent{Type: evTypeSyn}:
				default:
				}
			}
		}
	}()
	if err := <-opened; err != nil {
		<-r.closed
		return nil, err
	}
	return r, nil
}

func (r *macReader) Next() (rawKey, error) {
	select {
	case k := <-r.ch:
		return k, nil
	case <-r.done:
		return rawKey{}, errors.New("closed")
	}
}

// NextRaw: the passed-through air mouse's next event (clicker.go readPass).
func (r *macReader) NextRaw() (rawEvent, error) {
	if !r.raw {
		return rawEvent{}, errors.New("not a passed-through pointer")
	}
	select {
	case e := <-r.rawCh:
		return e, nil
	case <-r.done:
		return rawEvent{}, errors.New("closed")
	}
}

// macStopRaw: every passed-through air mouse is let go (seize released: macOS moves the cursor again).
func macStopRaw() {
	macReaders.Lock()
	var rs []*macReader
	for _, r := range macReaders.m {
		if r.raw {
			rs = append(rs, r)
		}
	}
	macReaders.Unlock()
	for _, r := range rs {
		r.stop()
	}
}

func (r *macReader) Close() error {
	r.stop()
	<-r.closed // the seize ends before Close returns
	return nil
}

func clickerPermissionHintOS(clickerDev) string {
	return "macOS: give kriya-host the Input Monitoring permission (System Settings → Privacy & Security → Input Monitoring: add or tick kriya-host), then `kriya-host start` to restart the service"
}

func clickerListNote() string {
	if macLoad() == nil && mac.IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) != 0 {
		return "\nInput Monitoring is not granted to kriya-host yet: kriya-host clicker learn asks for it."
	}
	return ""
}

func clickerAfterLearnNote(ClickerDevice) string {
	if macLoad() == nil && mac.IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) != 0 {
		mac.IOHIDRequestAccess(kIOHIDRequestTypeListenEvent)
		return clickerPermissionHintOS(clickerDev{})
	}
	return ""
}

// clickerLearnPrepare (macOS): ask for Input Monitoring before listening.
func init() {
	clickerBeforeLearn = func() {
		if macLoad() == nil && mac.IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) != 0 {
			mac.IOHIDRequestAccess(kIOHIDRequestTypeListenEvent)
		}
	}
}

// hidToEvdev: a HID usage → the evdev code clicker.go names.
func hidToEvdev(page, usage uint32) (uint16, bool) {
	switch page {
	case 0x07:
		if c, ok := hidKeyboard[usage]; ok {
			return c, true
		}
	case 0x0C:
		if c, ok := hidConsumer[usage]; ok {
			return c, true
		}
	case 0x09:
		if usage >= 1 && usage <= 5 {
			return [...]uint16{ckBtnLeft, ckBtnRight, ckBtnMiddle, ckBtnSide, ckBtnExtra}[usage-1], true
		}
	}
	return 0, false
}

// ---------------------------------------------------------------- the air mouse's click = Talk (N6b)

const (
	clickerCanPass  = true
	clickerPassNote = ""
)

var cg struct {
	once sync.Once
	err  error

	CGPreflightPostEventAccess     func() bool
	CGRequestPostEventAccess       func() bool
	CGEventCreate                  func(source uintptr) uintptr
	CGEventGetLocation             func(ev uintptr) cgPoint
	CGEventCreateMouseEvent        func(source uintptr, typ uint32, at cgPoint, button uint32) uintptr
	CGEventCreateScrollWheelEvent2 func(source uintptr, units, count uint32, w1, w2, w3 int32) uintptr // macOS 13+
	CGEventSetType                 func(ev uintptr, typ uint32)
	CGEventSetIntegerValueField    func(ev uintptr, field uint32, v int64)
	CGEventPost                    func(tap uint32, ev uintptr)
	CGGetActiveDisplayList         func(max uint32, ids *uint32, count *uint32) int32
	CGDisplayBounds                func(id uint32) cgRect
}

// cgPoint: CGPoint (two doubles; purego passes it, and cgRect, in registers on darwin amd64 and arm64).
type cgPoint struct{ X, Y float64 }

const (
	kCGHIDEventTap                = 0
	kCGMouseEventClickState       = 1
	kCGMouseEventButtonNumber     = 3
	kCGMouseEventDeltaX           = 4
	kCGMouseEventDeltaY           = 5
	kCGScrollWheelEventDeltaAxis1 = 11
	kCGScrollWheelEventDeltaAxis2 = 12
	kCGScrollEventUnitLine        = 1
)

func cgLoad() error {
	cg.once.Do(func() {
		lib, err := purego.Dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			cg.err = err
			return
		}
		reg := func(fn any, name string, need bool) {
			if cg.err != nil {
				return
			}
			if _, err := purego.Dlsym(lib, name); err != nil {
				if need {
					cg.err = fmt.Errorf("%s: %v", name, err)
				}
				return
			}
			purego.RegisterLibFunc(fn, lib, name)
		}
		reg(&cg.CGPreflightPostEventAccess, "CGPreflightPostEventAccess", true)
		reg(&cg.CGRequestPostEventAccess, "CGRequestPostEventAccess", true)
		reg(&cg.CGEventCreate, "CGEventCreate", true)
		reg(&cg.CGEventGetLocation, "CGEventGetLocation", true)
		reg(&cg.CGEventCreateMouseEvent, "CGEventCreateMouseEvent", true)
		reg(&cg.CGEventCreateScrollWheelEvent2, "CGEventCreateScrollWheelEvent2", false)
		reg(&cg.CGEventSetType, "CGEventSetType", true)
		reg(&cg.CGEventSetIntegerValueField, "CGEventSetIntegerValueField", true)
		reg(&cg.CGEventPost, "CGEventPost", true)
		reg(&cg.CGGetActiveDisplayList, "CGGetActiveDisplayList", true)
		reg(&cg.CGDisplayBounds, "CGDisplayBounds", true)
	})
	return cg.err
}

var macPassAsked sync.Once

// macPassPermission: what kriya-host still needs before it may take the air mouse ("" when nothing), in words for
// Settings → Clicker: Input Monitoring to read (seize) it, Accessibility to post its movement back. Asks macOS for the
// missing ones once (its prompts).
func macPassPermission() string {
	var miss []string
	if mac.IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) != 0 {
		miss = append(miss, "Input Monitoring")
	}
	if !cg.CGPreflightPostEventAccess() {
		miss = append(miss, "Accessibility")
	}
	if len(miss) == 0 {
		return ""
	}
	macPassAsked.Do(func() {
		if mac.IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) != 0 {
			mac.IOHIDRequestAccess(kIOHIDRequestTypeListenEvent)
		}
		if !cg.CGPreflightPostEventAccess() {
			cg.CGRequestPostEventAccess()
		}
	})
	return macPassPermissionText(miss)
}

// platformPointerOpen (macOS): the "virtual mouse" is CGEventPost. Only with both permissions: without Accessibility
// the posted movement would be dropped and a seized air mouse would freeze the cursor.
func platformPointerOpen() (clickerPointerOut, error) {
	if err := macLoad(); err != nil {
		return nil, err
	}
	if err := cgLoad(); err != nil {
		return nil, fmt.Errorf("CoreGraphics: %v", err)
	}
	if why := macPassPermission(); why != "" {
		return nil, clickerPermError(why)
	}
	return &macPointerOut{held: map[uint16]bool{}}, nil
}

type macPointerOut struct {
	mu       sync.Mutex
	held     map[uint16]bool // buttons down now (a move while one is held is a drag)
	checked  time.Time       // when Accessibility was last checked
	displays []cgRect
	shown    time.Time // when displays was read
}

// Write: one report of the air mouse, posted to macOS at the HID level (as a mouse's own events are).
func (o *macPointerOut) Write(evs []rawEvent) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	now := time.Now()
	if now.Sub(o.checked) > 2*time.Second {
		o.checked = now
		if !cg.CGPreflightPostEventAccess() {
			// Accessibility taken away while the air mouse is seized: give it back to macOS now (the cursor moves
			// again); the next scan says why it isn't Talk any more.
			go macStopRaw()
			return clickerPermError("macOS took Accessibility from kriya-host")
		}
	}
	f := pointerFrame(evs)
	at := o.location()
	if f.DX != 0 || f.DY != 0 {
		if now.Sub(o.shown) > 2*time.Second {
			o.shown, o.displays = now, macDisplays()
		}
		at.X, at.Y = clampToDisplays(at.X, at.Y, float64(f.DX), float64(f.DY), o.displays)
		typ, btn := macMoveType(o.held)
		if ev := cg.CGEventCreateMouseEvent(0, typ, at, btn); ev != 0 {
			cg.CGEventSetIntegerValueField(ev, kCGMouseEventDeltaX, int64(f.DX))
			cg.CGEventSetIntegerValueField(ev, kCGMouseEventDeltaY, int64(f.DY))
			cg.CGEventPost(kCGHIDEventTap, ev)
			mac.CFRelease(ev)
		}
	}
	for _, b := range f.Buttons {
		btn, down, up, _, ok := macButton(b.Code)
		if !ok || o.held[b.Code] == b.Down {
			continue
		}
		o.held[b.Code] = b.Down
		typ := up
		if b.Down {
			typ = down
		}
		o.postButton(typ, btn, at)
	}
	if f.Wheel != 0 || f.HWheel != 0 {
		o.postWheel(f.Wheel, -f.HWheel) // CGEvent's second axis: positive is left
	}
	return nil
}

func (o *macPointerOut) location() cgPoint {
	ev := cg.CGEventCreate(0)
	if ev == 0 {
		return cgPoint{}
	}
	defer mac.CFRelease(ev)
	return cg.CGEventGetLocation(ev)
}

func (o *macPointerOut) postButton(typ, btn uint32, at cgPoint) {
	ev := cg.CGEventCreateMouseEvent(0, typ, at, btn)
	if ev == 0 {
		return
	}
	cg.CGEventSetIntegerValueField(ev, kCGMouseEventButtonNumber, int64(btn))
	cg.CGEventSetIntegerValueField(ev, kCGMouseEventClickState, 1)
	cg.CGEventPost(kCGHIDEventTap, ev)
	mac.CFRelease(ev)
}

func (o *macPointerOut) postWheel(v, h int32) {
	var ev uintptr
	if cg.CGEventCreateScrollWheelEvent2 != nil {
		ev = cg.CGEventCreateScrollWheelEvent2(0, kCGScrollEventUnitLine, 2, v, h, 0)
	} else if ev = cg.CGEventCreate(0); ev != 0 {
		cg.CGEventSetType(ev, cgEventScrollWheel)
		cg.CGEventSetIntegerValueField(ev, kCGScrollWheelEventDeltaAxis1, int64(v))
		cg.CGEventSetIntegerValueField(ev, kCGScrollWheelEventDeltaAxis2, int64(h))
	}
	if ev == 0 {
		return
	}
	cg.CGEventPost(kCGHIDEventTap, ev)
	mac.CFRelease(ev)
}

// Close: a button still held is let go, so nothing stays pressed when the air mouse goes back to macOS.
func (o *macPointerOut) Close() error {
	o.mu.Lock()
	defer o.mu.Unlock()
	at := o.location()
	for c, down := range o.held {
		if down {
			if btn, _, up, _, ok := macButton(c); ok {
				o.postButton(up, btn, at)
			}
		}
	}
	o.held = map[uint16]bool{}
	return nil
}

func macDisplays() []cgRect {
	ids := make([]uint32, 16)
	var n uint32
	if cg.CGGetActiveDisplayList(uint32(len(ids)), &ids[0], &n) != 0 {
		return nil
	}
	var out []cgRect
	for _, id := range ids[:n] {
		out = append(out, cg.CGDisplayBounds(id))
	}
	return out
}

// platformHoldOpen: no hold reader here (Linux reads the hidraw node, clicker_hold.go).
func platformHoldOpen(clickerDev) (clickerHoldReader, string, error) {
	return nil, "", errClickerHoldNone
}
