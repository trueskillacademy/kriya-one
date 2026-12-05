//go:build linux

package main

// HS1 live under bubblewrap, on a machine with Docker's socket at /run/docker.sock and /var/run a symlink to /run (every
// current Debian, Ubuntu, Fedora, Arch): a task job starts, allow-all or guarded, network "model"; without a Docker
// approval the socket can't be reached (by either name), with one it can. 0.4.12 failed every such job before its
// script ran ("bwrap: Can't create file at /var/run/docker.sock: No such file or directory").
//
// It needs the bubblewrap backend and a socket at /run/docker.sock that answers (any reply), so it only runs where
// KRIYA_GUARD_LIVE_BWRAP=1 says the machine was set up for it (repro/run.sh in the fix's job folder: a container).

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func needBwrapDockerSock(t *testing.T) {
	t.Helper()
	if os.Getenv("KRIYA_GUARD_LIVE_BWRAP") != "1" {
		t.Skip("set KRIYA_GUARD_LIVE_BWRAP=1 where bubblewrap works and /run/docker.sock answers")
	}
	if g := guardInfo(); !g.Available || g.Backend != "bwrap" {
		t.Fatalf("needs the bubblewrap guard here (have %+v)", g)
	}
	if l, err := os.Readlink("/var/run"); err != nil || (l != "/run" && l != "../run") {
		t.Fatalf("needs /var/run → /run (have %q, %v)", l, err)
	}
	if st, err := os.Stat("/run/docker.sock"); err != nil || st.Mode()&os.ModeSocket == 0 {
		t.Fatalf("needs a socket at /run/docker.sock: %v", err)
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Fatal("needs python3")
	}
}

// dockerProbe: what a job sees at both names of the socket ("REPLY …" when it reached the daemon), then SCRIPT-RAN.
const dockerProbe = `python3 - <<'EOF'
import os, socket
print("DOCKER_HOST=" + os.environ.get("DOCKER_HOST", ""))
for p in ["/var/run/docker.sock", "/run/docker.sock"]:
    try:
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(3)
        s.connect(p)
        s.sendall(b"PING\n")
        print(p, "REPLY", s.recv(64).decode().strip())
    except Exception as e:
        print(p, "ERR", type(e).__name__, e)
EOF
echo SCRIPT-RAN`

func TestGuardBwrapDockerSock(t *testing.T) {
	needBwrapDockerSock(t)
	t.Setenv("DOCKER_HOST", "")
	for _, tc := range []struct {
		name string
		pol  GuardPolicy
	}{
		{"allowall", GuardPolicy{Mode: "guard", AllowAll: true, Network: "model"}},
		{"allowall-docker", GuardPolicy{Mode: "guard", AllowAll: true, Network: "model", Docker: true}},
		{"guarded", GuardPolicy{Mode: "guard", Network: "model"}},
		{"guarded-docker", GuardPolicy{Mode: "guard", Network: "model", Docker: true}},
		{"allowall-netfull", GuardPolicy{Mode: "guard", AllowAll: true, Network: "full"}},
		{"guarded-varrun", GuardPolicy{Mode: "guard", Network: "off", RO: []string{"/var", "/run"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newGuardFixture(t)
			pol := tc.pol
			out := guardRun(t, f, &pol, dockerProbe)
			t.Logf("%s:\n%s", tc.name, out)
			if b, err := os.ReadFile(filepath.Join(f.khome, "jobs", "hwg1.guard.json")); err == nil {
				var pl guardPlan
				if json.Unmarshal(b, &pl) == nil {
					t.Logf("bwrap %s", strings.Join(bwrapArgs(&pl, []string{"/bin/sh", "-c", "…"}, 3), " "))
				}
			}
			if !strings.Contains(out, "SCRIPT-RAN") {
				t.Fatalf("the job didn't run:\n%s", out)
			}
			reached := strings.Contains(out, "REPLY PONG")
			if pol.Docker {
				if !strings.Contains(out, "/run/docker.sock REPLY PONG") || !strings.Contains(out, "DOCKER_HOST=unix:///run/docker.sock") {
					t.Errorf("Docker approved, the job can't reach the daemon:\n%s", out)
				}
			} else if reached {
				t.Errorf("the job reached the Docker socket without a Docker approval:\n%s", out)
			}
		})
	}
}
