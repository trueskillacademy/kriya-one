package main

// Docker is open on every guarded machine (the founder's decision of 9 Dec 2026; until then a brief asked for it and
// the user approved it once, HS1b): the guard lets the job reach the Docker daemon's socket and use ~/.docker. Docker
// can do what root can on the machine (a container can mount any folder: the key files too), and the docs and the
// machine's card say so. Landlock can't hide a path socket from a job allowed unix sockets at all, so there the job
// gets the daemon through a bridge the guard runs outside the sandbox (DOCKER_HOST=tcp://127.0.0.1:<port>, only this
// user's connections); bubblewrap binds the socket in; Seatbelt allows that one socket.

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGuardDockerPlan(t *testing.T) {
	f := newGuardFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	if err := os.MkdirAll(filepath.Join(f.home, ".docker"), 0o700); err != nil {
		t.Fatal(err)
	}
	sock := filepath.Join(f.home, "fake-docker.sock")
	if err := os.WriteFile(sock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DOCKER_HOST", "unix://"+sock)
	// An older server's docker: true is accepted (and changes nothing).
	if _, err := policyArg(map[string]any{"guard": map[string]any{"mode": "guard", "docker": true}}); err != nil {
		t.Fatalf("docker in the policy: %v", err)
	}
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard"}, f.job(), "landlock")
	if err != nil {
		t.Fatal(err)
	}
	if contains(pl.Blocked, filepath.Join(f.home, ".docker")) || contains(pl.Blocked, "/var/run/docker.sock") || contains(pl.Blocked, "/run/docker.sock") {
		t.Errorf("docker still blocked: %v", pl.Blocked)
	}
	if !contains(pl.RW, filepath.Join(f.home, ".docker")) || pl.DockerSock != sock || !pl.Docker {
		t.Errorf("docker plan: rw %v sock %q", pl.RW, pl.DockerSock)
	}
	for _, b := range []string{".ssh", ".kriya-host", ".aws"} {
		if !contains(pl.Blocked, filepath.Join(f.home, b)) {
			t.Errorf("%s no longer blocked", b)
		}
	}
	// bubblewrap: the socket bound in, DOCKER_HOST at it; Seatbelt: that socket.
	a := strings.Join(bwrapArgs(pl, []string{"sh"}, 3), " ")
	if !strings.Contains(a, "--bind "+sock+" "+sock) || !strings.Contains(a, "--setenv DOCKER_HOST unix://"+sock) {
		t.Errorf("bwrap docker:\n%s", a)
	}
	if p := seatbeltProfile(pl); !strings.Contains(p, `(allow file-read* file-write* (literal "`+sock+`"))`) {
		t.Errorf("seatbelt docker:\n%s", p)
	}
	// Kriya's own Colima on a Mac is one of the places looked at.
	if !contains(dockerSockets, "~/Kriya/engine/colima/default/docker.sock") {
		t.Errorf("Kriya's Colima socket not looked for: %v", dockerSockets)
	}
}
