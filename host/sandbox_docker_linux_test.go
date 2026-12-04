package main

// HS1b live under Landlock: a guarded job reaches the Docker daemon only when its brief asked for Docker (approved),
// through the guard's bridge; without it, it can't. Skips without Landlock (ABI 4+) or a Docker daemon here.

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
	out := guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "off"}, script)
	t.Logf("no docker:\n%s", out)
	if regexp.MustCompile(`SERVER=\d`).MatchString(out) {
		t.Errorf("the job reached the Docker daemon without asking:\n%s", out)
	}
	out = guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "off", Docker: true}, script)
	t.Logf("docker:\n%s", out)
	if !regexp.MustCompile(`SERVER=\d`).MatchString(out) {
		t.Errorf("docker asked and approved, the job can't reach the daemon:\n%s", out)
	}
	// Unix sockets in general stay refused (the bridge is TCP): only Docker was approved.
	out = guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "off", Docker: true}, `python3 -c 'import socket; socket.socket(socket.AF_UNIX).connect("/run/dbus/system_bus_socket"); print("UNIX-OK")' 2>&1`)
	if strings.Contains(out, "UNIX-OK") {
		t.Errorf("docker opened unix sockets in general:\n%s", out)
	}
}
