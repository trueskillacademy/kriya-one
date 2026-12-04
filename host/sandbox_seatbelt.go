package main

// The Seatbelt (SBPL) profile for a guard plan (HS1; sandbox_darwin.go runs it with sandbox-exec). Not OS-tagged so
// its tests run everywhere. See sandbox_darwin.go for the approach and its sources.

import (
	"strconv"
	"strings"
)

func sbq(s string) string {
	return `"` + strings.ReplaceAll(strings.ReplaceAll(s, `\`, `\\`), `"`, `\"`) + `"`
}

// seatbeltProfile: the SBPL profile for a plan; proxyPort is the guard's proxy (network "model").
func seatbeltProfile(pl *guardPlan, proxyPort int, localPorts ...int) string {
	var b strings.Builder
	w := func(s string) { b.WriteString(s + "\n") }
	w("(version 1)")
	w("(deny default)")
	w("(allow process-exec process-fork)")
	w("(allow signal (target same-sandbox))")
	w("(allow process-info* (target same-sandbox))")
	w("(allow sysctl-read)")
	w("(allow file-read-metadata)")
	w("(allow pseudo-tty)")
	w("(allow ipc-posix-sem ipc-posix-shm)")
	w(`(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo" "com.apple.system.notification_center" "com.apple.logd" "com.apple.system.logger" "com.apple.coreservices.launchservicesd" "com.apple.SecurityServer" "com.apple.trustd.agent" "com.apple.ocspd" "com.apple.cfprefsd.daemon" "com.apple.cfprefsd.agent" "com.apple.diagnosticd" "com.apple.analyticsd" "com.apple.FSEvents" "com.apple.dnssd.service" "com.apple.mDNSResponder" "com.apple.system.DirectoryService.libinfo_v1"))`)
	w(`(allow file-read* (literal "/") (literal "/private") (literal "/var") (literal "/tmp"))`)
	w(`(allow file-read* file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/ttys[0-9]+$") (literal "/dev/ptmx"))`)
	w(`(allow file-read* (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/autofs_nowait"))`)
	if pl.AllowAll {
		w(`(allow file-read* file-write* (subpath "/"))`)
	}
	// Seatbelt matches real paths: the allowed folders as they resolve now, never one leading into a blocked folder
	// (red team 0.4.11 M4); the blocked ones are denied at their real paths too (resolveGuard adds them).
	for _, p := range liveAllowed(pl.RO, pl.Blocked) {
		w("(allow file-read* (subpath " + sbq(p) + "))")
	}
	for _, p := range liveAllowed(pl.RW, pl.Blocked) {
		w("(allow file-read* file-write* (subpath " + sbq(p) + "))")
	}
	for _, p := range pl.Blocked {
		w("(deny file-read* file-write* (subpath " + sbq(p) + "))")
	}
	for _, p := range pl.RuntimeRO {
		w("(allow file-read* (subpath " + sbq(p) + "))")
	}
	for _, p := range append(append([]string{}, pl.Runtime...), pl.Tmp) {
		w("(allow file-read* file-write* (subpath " + sbq(p) + "))")
	}
	// HS1b: Docker approved: that one socket (unix sockets otherwise stay off).
	if pl.Docker && pl.DockerSock != "" {
		w("(allow file-read* file-write* (literal " + sbq(pl.DockerSock) + "))")
		w("(allow network-outbound (literal " + sbq(pl.DockerSock) + "))")
		w("(allow system-socket (socket-domain AF_UNIX))")
	}
	switch pl.Network {
	case "full":
		w("(allow network*)")
		w(`(allow system-socket)`)
	case "model":
		w(`(allow network-outbound (remote ip "localhost:` + strconv.Itoa(proxyPort) + `"))`)
		for _, p := range localPorts {
			if p > 0 {
				w(`(allow network-bind network-inbound (local ip "localhost:` + strconv.Itoa(p) + `"))`)
				w(`(allow network-outbound (remote ip "localhost:` + strconv.Itoa(p) + `"))`)
			}
		}
		w(`(allow system-socket (socket-domain AF_INET) (socket-domain AF_INET6) (socket-domain AF_SYSTEM))`)
	default:
		w(`(allow system-socket (socket-domain AF_SYSTEM))`)
	}
	return b.String()
}
