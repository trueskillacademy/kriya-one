package main

// HS1b: a brief may ask for Docker (one approval): the guard then lets the job read ~/.docker and reach the Docker
// daemon's socket, which are always blocked otherwise (Docker can do what root can). Landlock can't hide a path
// socket from a job allowed unix sockets at all, so there the job gets the daemon through a bridge the guard runs
// outside the sandbox (DOCKER_HOST=tcp://127.0.0.1:<port>, that one port opened, only this user's connections);
// bubblewrap binds the socket in; Seatbelt allows that one socket.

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
	if p, err := policyArg(map[string]any{"guard": map[string]any{"mode": "guard", "docker": true}}); err != nil || !p.Docker {
		t.Fatalf("docker in the policy: %+v %v", p, err)
	}
	// Without it: ~/.docker and the sockets stay blocked, no socket in the plan.
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", Network: "model"}, f.job(), "landlock")
	if err != nil {
		t.Fatal(err)
	}
	if !contains(pl.Blocked, filepath.Join(f.home, ".docker")) || pl.DockerSock != "" {
		t.Fatalf("no docker asked: blocked %v sock %q", pl.Blocked, pl.DockerSock)
	}
	// With it: ~/.docker readable, the socket found, the rest of the blocked list kept.
	pl, err = resolveGuard(f.c, &GuardPolicy{Mode: "guard", Network: "model", Docker: true}, f.job(), "landlock")
	if err != nil {
		t.Fatal(err)
	}
	if contains(pl.Blocked, filepath.Join(f.home, ".docker")) || contains(pl.Blocked, "/var/run/docker.sock") || contains(pl.Blocked, "/run/docker.sock") {
		t.Errorf("docker asked, still blocked: %v", pl.Blocked)
	}
	if !contains(pl.RO, filepath.Join(f.home, ".docker")) || pl.DockerSock != sock || !pl.Docker {
		t.Errorf("docker plan: ro %v sock %q", pl.RO, pl.DockerSock)
	}
	for _, b := range []string{".ssh", ".kriya-host", ".aws"} {
		if !contains(pl.Blocked, filepath.Join(f.home, b)) {
			t.Errorf("%s no longer blocked", b)
		}
	}
	// bubblewrap: the socket bound in, DOCKER_HOST at it; Seatbelt: that socket only.
	a := strings.Join(bwrapArgs(pl, []string{"sh"}, 3), " ")
	if !strings.Contains(a, "--bind "+sock+" "+sock) || !strings.Contains(a, "--setenv DOCKER_HOST unix://"+sock) {
		t.Errorf("bwrap docker:\n%s", a)
	}
	p := seatbeltProfile(pl, 0)
	if !strings.Contains(p, `(allow network-outbound (literal "`+sock+`"))`) || !strings.Contains(p, `(allow system-socket (socket-domain AF_UNIX))`) {
		t.Errorf("seatbelt docker:\n%s", p)
	}
	pl.Docker, pl.DockerSock = false, ""
	if p := seatbeltProfile(pl, 0); strings.Contains(p, "AF_UNIX") {
		t.Error("seatbelt allows unix sockets without docker")
	}
}

// The proxy's refusal names the guard and how to get the exception.
func TestGuardProxyRefusalSaysHow(t *testing.T) {
	if !strings.Contains(proxyRefusal("evil.example:443"), `network: "full"`) || !strings.Contains(proxyRefusal("evil.example:443"), "Kriya guard") {
		t.Fatal(proxyRefusal("evil.example:443"))
	}
}
