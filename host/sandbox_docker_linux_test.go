//go:build linux

package main

// Docker live under Landlock: a guarded job reaches the Docker daemon with no approval (open since 9 Dec 2026),
// through the guard's bridge; unix sockets in general stay refused. Skips without Landlock or a Docker daemon here.

import (
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"
)

func TestGuardLandlockDocker(t *testing.T) {
	f := newGuardFixture(t)
	needLandlock(t)
	docker, err := exec.LookPath("docker")
	if err != nil {
		t.Skip("no docker CLI here")
	}
	if _, err := os.Stat("/var/run/docker.sock"); err != nil {
		t.Skip("no Docker daemon socket here")
	}
	t.Setenv("DOCKER_HOST", "")
	script := docker + ` version --format 'SERVER={{.Server.Version}}' 2>&1`
	for _, pol := range []*GuardPolicy{{Mode: "guard"}, {Mode: "guard", Network: "off", Docker: true}} {
		out := guardRun(t, f, pol, script)
		t.Logf("%+v:\n%s", pol, out)
		if !regexp.MustCompile(`SERVER=\d`).MatchString(out) {
			t.Errorf("the job can't reach the Docker daemon:\n%s", out)
		}
	}
	// Unix sockets in general stay refused (the bridge is TCP): the session's doors out stay shut.
	out := guardRun(t, f, &GuardPolicy{Mode: "guard"}, `python3 -c 'import socket; socket.socket(socket.AF_UNIX).connect("/run/dbus/system_bus_socket"); print("UNIX-OK")' 2>&1`)
	if strings.Contains(out, "UNIX-OK") {
		t.Errorf("unix sockets open:\n%s", out)
	}
}
