package main

// Kriya Host manages the phone bridge (pb_link.go) on this machine: its config (~/.kriya-host/phone-bridge/, 0700),
// Google's platform-tools (adb, fetched into that folder at install, pinned by SHA-256), and its own user service
// (systemd --user `kriya-phone-bridge.service`, Restart=always; a LaunchAgent on macOS; a logon task on Windows):
//
//	kriya-host phone-bridge install --token upad_… [--url URL] [--adb PATH] [--adb-port 5047]
//	kriya-host phone-bridge run [--config PATH]     what the service runs (also: a test instance with its own config)
//	kriya-host phone-bridge status | uninstall
//
// and from Kriya, the call `phonebridge` {action: status | install (token) | uninstall | restart}: Settings →
// Machines → Phone bridge. Its state also rides in the caps (phoneBridge) every 30 s.

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const bridgeUnit = "kriya-phone-bridge.service"
const bridgePlist = "ai.kriya.phone-bridge"
const bridgeTask = "KriyaPhoneBridge"

func bridgeCfgPath() string { return filepath.Join(bridgeDir(), "config.json") }

// platform-tools r35.0.2 (Android SDK Platform-Tools, Google; its license terms apply). There is no official
// linux/arm64 build: there the bridge uses adb from PATH (apt install adb) or --adb.
var platformTools = map[string]struct{ url, sha string }{
	"linux/amd64":  {"https://dl.google.com/android/repository/platform-tools_r35.0.2-linux.zip", "acfdcccb123a8718c46c46c059b2f621140194e5ec1ac9d81715be3d6ab6cd0a"},
	"darwin/amd64": {"https://dl.google.com/android/repository/platform-tools_r35.0.2-darwin.zip", "1820078db90bf21628d257ff052528af1c61bb48f754b3555648f5652fa35d78"},
	"darwin/arm64": {"https://dl.google.com/android/repository/platform-tools_r35.0.2-darwin.zip", "1820078db90bf21628d257ff052528af1c61bb48f754b3555648f5652fa35d78"},
}

func cmdPhoneBridge(args []string) {
	if len(args) == 0 {
		fmt.Println("usage: kriya-host phone-bridge install|run|status|uninstall")
		os.Exit(2)
	}
	switch args[0] {
	case "run":
		fs := flag.NewFlagSet("run", flag.ExitOnError)
		cfg := fs.String("config", bridgeCfgPath(), "the bridge's config")
		_ = fs.Parse(args[1:])
		if err := runBridge(*cfg); err != nil {
			fail("phone-bridge: %v", err)
		}
	case "install":
		fs := flag.NewFlagSet("install", flag.ExitOnError)
		token := fs.String("token", "", "the bridge's device token (upad_…), from Settings → Machines → Phone bridge")
		url := fs.String("url", "", "Kriya's address (default: the one this machine joined)")
		adb := fs.String("adb", "", "the adb binary (default: platform-tools fetched now, else adb on PATH)")
		port := fs.Int("adb-port", 5047, "the bridge's own adb server port (127.0.0.1)")
		noService := fs.Bool("no-service", false, "write the config and fetch adb only")
		_ = fs.Parse(args[1:])
		r, err := installBridge(*token, *url, *adb, *port, !*noService)
		if err != nil {
			fail("phone-bridge: %v", err)
		}
		b, _ := json.MarshalIndent(r, "", "  ")
		fmt.Println(string(b))
	case "status":
		b, _ := json.MarshalIndent(bridgeStatus(), "", "  ")
		fmt.Println(string(b))
	case "uninstall":
		r := uninstallBridge()
		b, _ := json.MarshalIndent(r, "", "  ")
		fmt.Println(string(b))
	default:
		fail("unknown phone-bridge command %q", args[0])
	}
}

var reToken = regexp.MustCompile(`^upad_[\w-]{20,100}$`)

// installBridge writes the config (keeping the remembered phone), fetches adb, installs and (re)starts the service.
func installBridge(token, url, adb string, port int, service bool) (map[string]any, error) {
	old, _ := loadBridgeConfig(bridgeCfgPath())
	c := &bridgeConfig{}
	if old != nil {
		*c = *old
	}
	if token != "" {
		if !reToken.MatchString(token) {
			return nil, errors.New("--token: a device token (upad_…)")
		}
		c.Token = token
	}
	if c.Token == "" {
		return nil, errors.New("--token is needed (Settings → Machines → Phone bridge makes one)")
	}
	if url != "" {
		c.URL = strings.TrimRight(url, "/")
	}
	if c.URL == "" {
		if hc, err := loadConfig(); err == nil {
			c.URL = hc.URL
		}
	}
	if !strings.HasPrefix(c.URL, "http://") && !strings.HasPrefix(c.URL, "https://") {
		return nil, errors.New("--url: Kriya's address (https://…)")
	}
	if port > 0 {
		c.AdbPort = port
	}
	if adb != "" {
		c.Adb = adb
	}
	if err := os.MkdirAll(bridgeDir(), 0o700); err != nil {
		return nil, err
	}
	note := ""
	if c.Adb == "" {
		if err := fetchPlatformTools(); err != nil {
			if p := findAdb(); p != "" {
				note = fmt.Sprintf("using %s (%v)", p, err)
			} else {
				return nil, fmt.Errorf("no adb: %v. Install adb (apt install adb / brew install android-platform-tools) or give --adb", err)
			}
		}
	}
	if err := saveBridgeConfig(bridgeCfgPath(), c); err != nil {
		return nil, err
	}
	if service {
		if err := installBridgeService(); err != nil {
			return nil, err
		}
	}
	r := bridgeStatus()
	if note != "" {
		r["note"] = note
	}
	return r, nil
}

// fetchPlatformTools downloads and unpacks platform-tools into ~/.kriya-host/phone-bridge/platform-tools (once).
func fetchPlatformTools() error {
	dest := filepath.Join(bridgeDir(), "platform-tools")
	if _, err := os.Stat(filepath.Join(dest, "adb")); err == nil {
		return nil
	}
	pt, ok := platformTools[runtime.GOOS+"/"+runtime.GOARCH]
	if !ok {
		return fmt.Errorf("Google has no platform-tools for %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	resp, err := httpClient(5 * time.Minute).Get(pt.url)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("%s: HTTP %d", pt.url, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 100<<20))
	if err != nil {
		return err
	}
	sum := sha256.Sum256(body)
	if hex.EncodeToString(sum[:]) != pt.sha {
		return errors.New("platform-tools: the download's SHA-256 doesn't match")
	}
	return unzipTo(body, bridgeDir(), "platform-tools/")
}

// unzipTo unpacks the entries under prefix into dir (no paths outside it).
func unzipTo(data []byte, dir, prefix string) error {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, ".platform-tools.tmp")
	_ = os.RemoveAll(tmp)
	for _, f := range zr.File {
		if !strings.HasPrefix(f.Name, prefix) || strings.Contains(f.Name, "..") {
			continue
		}
		p := filepath.Join(tmp, filepath.FromSlash(strings.TrimPrefix(f.Name, prefix)))
		if !within(p, tmp) {
			continue
		}
		if f.FileInfo().IsDir() {
			_ = os.MkdirAll(p, 0o755)
			continue
		}
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		mode := os.FileMode(0o644)
		if f.Mode()&0o111 != 0 {
			mode = 0o755
		}
		w, err := os.OpenFile(p, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
		if err != nil {
			rc.Close()
			return err
		}
		_, err = io.Copy(w, io.LimitReader(rc, 200<<20))
		rc.Close()
		w.Close()
		if err != nil {
			return err
		}
	}
	dest := filepath.Join(dir, strings.TrimSuffix(prefix, "/"))
	_ = os.RemoveAll(dest)
	return os.Rename(tmp, dest)
}

func bridgeUnitPath() string { return filepath.Join(home(), ".config", "systemd", "user", bridgeUnit) }

func installBridgeService() error {
	exe := exePath()
	switch runtime.GOOS {
	case "linux":
		unit := fmt.Sprintf(`[Unit]
Description=Kriya phone bridge (your Android phone over Wireless debugging)
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=%s phone-bridge run
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`, strconv.Quote(exe))
		if err := os.MkdirAll(filepath.Dir(bridgeUnitPath()), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(bridgeUnitPath(), []byte(unit), 0o644); err != nil {
			return err
		}
		if r := run(20*time.Second, "", "systemctl", "--user", "daemon-reload"); r.Code != 0 {
			return fmt.Errorf("systemctl --user is not available (%s): run `%s phone-bridge run` yourself", strings.TrimSpace(r.Stderr), exe)
		}
		if r := run(20*time.Second, "", "systemctl", "--user", "enable", bridgeUnit); r.Code != 0 {
			return fmt.Errorf("systemctl --user enable: %s", strings.TrimSpace(r.Stderr))
		}
		if r := run(20*time.Second, "", "systemctl", "--user", "restart", bridgeUnit); r.Code != 0 {
			return fmt.Errorf("systemctl --user restart: %s", strings.TrimSpace(r.Stderr))
		}
	case "darwin":
		plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>%s</string>
  <key>ProgramArguments</key><array><string>%s</string><string>phone-bridge</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>%s</string>
</dict></plist>
`, bridgePlist, xmlEscape(exe), xmlEscape(filepath.Join(bridgeDir(), "bridge.log")))
		p := filepath.Join(home(), "Library", "LaunchAgents", bridgePlist+".plist")
		if err := os.WriteFile(p, []byte(plist), 0o644); err != nil {
			return err
		}
		dom := "gui/" + strconv.Itoa(os.Getuid())
		run(10*time.Second, "", "launchctl", "bootout", dom+"/"+bridgePlist)
		if r := run(10*time.Second, "", "launchctl", "bootstrap", dom, p); r.Code != 0 {
			return fmt.Errorf("launchctl bootstrap: %s", strings.TrimSpace(r.Stderr))
		}
	case "windows":
		run(20*time.Second, "", "schtasks", "/End", "/TN", bridgeTask)
		if r := run(20*time.Second, "", "schtasks", "/Create", "/TN", bridgeTask, "/TR", `"`+exe+`" phone-bridge run`, "/SC", "ONLOGON", "/RL", "LIMITED", "/F"); r.Code != 0 {
			return fmt.Errorf("schtasks /Create: %s", strings.TrimSpace(r.Stdout+r.Stderr))
		}
		run(20*time.Second, "", "schtasks", "/Run", "/TN", bridgeTask)
	default:
		return fmt.Errorf("%s has no service support here: run `%s phone-bridge run` yourself", runtime.GOOS, exe)
	}
	return nil
}

func bridgeServiceState() string {
	switch runtime.GOOS {
	case "linux":
		if _, err := os.Stat(bridgeUnitPath()); err != nil {
			return "not installed"
		}
		return strings.TrimSpace(run(5*time.Second, "", "systemctl", "--user", "is-active", bridgeUnit).Stdout)
	case "darwin":
		if run(5*time.Second, "", "launchctl", "print", "gui/"+strconv.Itoa(os.Getuid())+"/"+bridgePlist).Code == 0 {
			return "loaded"
		}
		return "not installed"
	case "windows":
		if run(5*time.Second, "", "schtasks", "/Query", "/TN", bridgeTask).Code == 0 {
			return "installed"
		}
		return "not installed"
	}
	return "unknown"
}

// bridgeStatus: what `status`, the call and the caps report (never the token).
func bridgeStatus() map[string]any {
	r := map[string]any{"installed": false}
	c, err := loadBridgeConfig(bridgeCfgPath())
	if err != nil {
		return r
	}
	r["installed"] = true
	r["url"] = c.URL
	r["service"] = bridgeServiceState()
	r["adb"] = firstNonEmpty(c.Adb, findAdb())
	r["paired"] = c.Phone.Guid != "" || c.Phone.IP != ""
	r["paused"] = c.Paused
	if b, err := os.ReadFile(filepath.Join(bridgeDir(), "state.json")); err == nil {
		var s map[string]any
		if json.Unmarshal(b, &s) == nil {
			for _, k := range []string{"state", "line", "phoneId", "phoneName", "model", "updatedAt"} {
				if v, ok := s[k]; ok {
					r[k] = v
				}
			}
		}
	}
	return r
}

// bridgeCaps: the short form for the caps (nil when not installed).
func bridgeCapsInfo() map[string]any {
	if _, err := os.Stat(bridgeCfgPath()); err != nil {
		return nil
	}
	s := bridgeStatus()
	out := map[string]any{}
	for _, k := range []string{"installed", "service", "state", "line", "phoneId", "model", "paired", "paused"} {
		if v, ok := s[k]; ok {
			out[k] = v
		}
	}
	return out
}

func uninstallBridge() map[string]any {
	switch runtime.GOOS {
	case "linux":
		if _, err := os.Stat(bridgeUnitPath()); err == nil {
			run(20*time.Second, "", "systemctl", "--user", "disable", "--now", bridgeUnit)
			_ = os.Remove(bridgeUnitPath())
			run(20*time.Second, "", "systemctl", "--user", "daemon-reload")
		}
	case "darwin":
		run(10*time.Second, "", "launchctl", "bootout", "gui/"+strconv.Itoa(os.Getuid())+"/"+bridgePlist)
		_ = os.Remove(filepath.Join(home(), "Library", "LaunchAgents", bridgePlist+".plist"))
	case "windows":
		run(20*time.Second, "", "schtasks", "/End", "/TN", bridgeTask)
		run(20*time.Second, "", "schtasks", "/Delete", "/TN", bridgeTask, "/F")
	}
	phone := ""
	if b, err := os.ReadFile(filepath.Join(bridgeDir(), "state.json")); err == nil {
		var s map[string]any
		if json.Unmarshal(b, &s) == nil {
			phone, _ = s["phoneId"].(string)
		}
	}
	// The token goes; platform-tools and the pairing keys (in ~/.android) stay.
	_ = os.Remove(bridgeCfgPath())
	_ = os.Remove(filepath.Join(bridgeDir(), "state.json"))
	return map[string]any{"ok": true, "phoneId": phone}
}

// opPhoneBridge: the call from Kriya (Settings → Machines → Phone bridge).
func opPhoneBridge(a map[string]any) (any, error) {
	switch sArg(a, "action") {
	case "", "status":
		return bridgeStatus(), nil
	case "install":
		return installBridge(sArg(a, "token"), sArg(a, "url"), "", 0, true)
	case "uninstall":
		return uninstallBridge(), nil
	case "restart":
		if _, err := os.Stat(bridgeCfgPath()); err != nil {
			return nil, errors.New("the phone bridge is not installed")
		}
		if err := installBridgeService(); err != nil {
			return nil, err
		}
		return bridgeStatus(), nil
	}
	return nil, fmt.Errorf("phonebridge: unknown action %q", sArg(a, "action"))
}
