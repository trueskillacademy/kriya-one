package main

import (
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// b15 hotfix: "disconnect my phone" must stick. adb's own mDNS auto-connect brought the phone back 3 s after
// device_disconnect, and adbTick attached to it before it looked at Hold (or Paused).

// autoSerial: the transport adb makes by itself when it sees the paired phone on mDNS (ADB_MDNS_AUTO_CONNECT).
const autoSerial = "adb-FAKE01-abc._adb-tls-connect._tcp"

// connectedBridge: a bridge paired with and connected to the fake phone (guid adb-FAKE01-abc at 10.0.0.5:40001).
func connectedBridge(t *testing.T) (*fakeAdb, *bridge) {
	t.Helper()
	f := newFakeAdb(t)
	f.exec = phoneShell(chatXML, nil)
	f.mdns = "adb-FAKE01-abc\t_adb-tls-connect._tcp\t10.0.0.5:40001\n"
	b := testBridge(t, f)
	if _, err := b.do("pair", map[string]any{"code": "123456", "host": "10.0.0.5:37000"}); err != nil {
		t.Fatal(err)
	}
	if !b.agentMode() || b.state != stConnected {
		t.Fatalf("connected: %s", b.state)
	}
	return f, b
}

// adbAutoConnects: adb itself brings the phone back (mDNS auto-connect), as on the desk PC.
func adbAutoConnects(f *fakeAdb) {
	f.mu.Lock()
	f.devices = autoSerial + " device product:x model:Pixel_Fake device:y"
	f.discons = nil
	f.mu.Unlock()
}

func (f *fakeAdb) snapshot() (devices string, discons []string, connects int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.devices, append([]string{}, f.discons...), len(f.connects)
}

func TestHoldDropsAdbAutoConnect(t *testing.T) {
	f, b := connectedBridge(t)
	b.do("disconnect", nil)
	if b.agentMode() || b.state != stHold {
		t.Fatalf("after disconnect: %s", b.state)
	}
	_, _, connects0 := f.snapshot()
	for i := 0; i < 3; i++ {
		adbAutoConnects(f)
		b.adbTick() // one tick
		devs, discons, connects := f.snapshot()
		if devs != "" || len(discons) == 0 || discons[0] != autoSerial {
			t.Fatalf("tick %d: adb's own connection must be dropped: devices %q, disconnects %v", i, devs, discons)
		}
		if b.agentMode() || b.device() != nil || b.state != stHold {
			t.Fatalf("tick %d: held, never attached: state %s", i, b.state)
		}
		if connects != connects0 {
			t.Fatalf("tick %d: no host:connect while held", i)
		}
	}
	if !strings.Contains(b.line, "Disconnected (by you)") {
		t.Fatalf("line: %s", b.line)
	}
	// bridge_status and hello report hold
	st, _ := b.do("bridge_status", nil)
	if bi := st.(map[string]any)["bridge"].(map[string]any); bi["hold"] != true || bi["state"] != stHold {
		t.Fatalf("bridge_status: %+v", bi)
	}
	if bi := b.hello()["bridge"].(map[string]any); bi["hold"] != true {
		t.Fatalf("hello: %+v", bi)
	}
	// connect lifts the hold
	if _, err := b.do("connect", map[string]any{}); err != nil || !b.agentMode() {
		t.Fatalf("connect: %v", err)
	}
	if bi := b.hello()["bridge"].(map[string]any); bi["hold"] == true {
		t.Fatalf("hold after connect: %+v", bi)
	}
}

func TestPausedDropsAdbAutoConnect(t *testing.T) {
	f, b := connectedBridge(t)
	b.setAgentMode(false)
	if b.agentMode() || b.state != stPaused {
		t.Fatalf("after agent mode off: %s", b.state)
	}
	_, _, connects0 := f.snapshot()
	for i := 0; i < 3; i++ {
		adbAutoConnects(f)
		b.adbTick()
		devs, discons, connects := f.snapshot()
		if devs != "" || len(discons) == 0 || discons[0] != autoSerial {
			t.Fatalf("tick %d: adb's own connection must be dropped while paused: devices %q, disconnects %v", i, devs, discons)
		}
		if b.agentMode() || b.state != stPaused {
			t.Fatalf("tick %d: paused, never attached: state %s", i, b.state)
		}
		if connects != connects0 {
			t.Fatalf("tick %d: no host:connect while paused", i)
		}
	}
	if bi := b.hello()["bridge"].(map[string]any); bi["paused"] != true {
		t.Fatalf("hello: %+v", bi)
	}
}

func TestReconnectWithoutHold(t *testing.T) {
	f, b := connectedBridge(t)
	// the connection drops: the bridge itself reconnects (candidates: the remembered address, mDNS)
	f.mu.Lock()
	f.devices = ""
	f.mu.Unlock()
	b.adbTick()
	if !b.agentMode() || b.state != stConnected {
		t.Fatalf("reconnect: %s %v", b.state, f.connects)
	}
	// not held: a transport adb made by itself is the phone, and is used, not dropped
	adbAutoConnects(f)
	b.adbTick()
	devs, discons, _ := f.snapshot()
	if !b.agentMode() || devs == "" || len(discons) != 0 {
		t.Fatalf("not held: %s, devices %q, disconnects %v", b.state, devs, discons)
	}
	if bi := b.hello()["bridge"].(map[string]any); bi["hold"] == true || bi["paused"] == true {
		t.Fatalf("hello: %+v", bi)
	}
}

func TestHoldSurvivesRestart(t *testing.T) {
	f, b := connectedBridge(t)
	b.do("disconnect", nil)
	// a new bridge process on the same config (kriya-phone-bridge restarted, or the machine rebooted)
	b2, err := newBridge(b.cfgPath, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	b2.log = log.New(io.Discard, "", 0)
	b2.probe = func(string) error { return nil }
	b2.cfg.NoU2, b2.cfg.NoScrcpy = true, true
	b2.adbSrv.Port = b.adbSrv.Port
	b2.adb = b2.adbSrv.client()
	if !b2.cfg.Hold {
		t.Fatal("hold must be in the saved config")
	}
	adbAutoConnects(f)
	b2.adbTick()
	devs, discons, _ := f.snapshot()
	if b2.agentMode() || b2.state != stHold || devs != "" || len(discons) == 0 {
		t.Fatalf("after restart: %s, devices %q, disconnects %v", b2.state, devs, discons)
	}
	// paused too
	b2.setAgentMode(false)
	b3, err := newBridge(b.cfgPath, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if !b3.cfg.Paused || !b3.cfg.Hold {
		t.Fatalf("paused / hold after restart: %+v", b3.cfg)
	}
}

func TestAdbServerMdnsAutoConnectOff(t *testing.T) {
	// a fake adb by explicit path: it writes its environment and argv, then exits (Ensure then times out: fine here)
	dir := t.TempDir()
	envFile := filepath.Join(dir, "env.txt")
	bin := filepath.Join(dir, "adb")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\necho \"ARGS=$*\" > \""+envFile+".tmp\"\nenv >> \""+envFile+".tmp\"\nmv \""+envFile+".tmp\" \""+envFile+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ADB_MDNS_AUTO_CONNECT", "adb-tls-connect") // inherited from the user's environment: must not leak through
	s := &adbServer{Bin: bin, Port: freePort(t), Home: filepath.Join(dir, "home"), Log: io.Discard}
	go s.Ensure()
	var env []byte
	for i := 0; i < 100; i++ {
		if b, err := os.ReadFile(envFile); err == nil {
			env = b
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if env == nil {
		t.Fatal("the fake adb did not run")
	}
	var vals []string
	for _, l := range strings.Split(string(env), "\n") {
		if strings.HasPrefix(l, "ADB_MDNS_AUTO_CONNECT=") {
			vals = append(vals, strings.TrimPrefix(l, "ADB_MDNS_AUTO_CONNECT="))
		}
	}
	if len(vals) != 1 || vals[0] != "0" {
		t.Fatalf("ADB_MDNS_AUTO_CONNECT must be 0 (off), got %v", vals)
	}
	if !strings.Contains(string(env), "ARGS=-P ") || !strings.Contains(string(env), "nodaemon server") {
		t.Fatalf("argv: %s", env)
	}
}
