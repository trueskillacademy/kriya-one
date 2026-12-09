package main

// The Seatbelt (SBPL) profile for a guard plan (HS1; sandbox_darwin.go runs it with sandbox-exec). Not OS-tagged so
// its tests run everywhere. See sandbox_darwin.go for the approach and its sources.

import (
	"strings"
)

func sbq(s string) string {
	return `"` + strings.ReplaceAll(strings.ReplaceAll(s, `\`, `\\`), `"`, `\"`) + `"`
}

// seatbeltProfile: the SBPL profile for a plan.
func seatbeltProfile(pl *guardPlan) string {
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
	// A key file inside the job's runtime (Claude Code's credentials in ~/.claude): denied again after it.
	for _, p := range pl.Blocked {
		if underAny(p, pl.Runtime) {
			w("(deny file-read* file-write* (subpath " + sbq(p) + "))")
		}
	}
	// Docker (open): its socket.
	if pl.Docker && pl.DockerSock != "" {
		w("(allow file-read* file-write* (literal " + sbq(pl.DockerSock) + "))")
	}
	// The network is open (9 Dec 2026), unix sockets too, but not one under a key file or a door out of the guard
	// (the SSH agent, gpg-agent, Kriya Host's own tmux server: sessionDoors).
	w("(allow network*)")
	w(`(allow system-socket)`)
	for _, p := range pl.Blocked {
		w("(deny network-outbound (subpath " + sbq(p) + "))")
	}
	return b.String()
}
