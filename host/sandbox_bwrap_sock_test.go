//go:build !windows

package main

// The bubblewrap command line on a machine with Docker: the socket blocked at its real path only, once, never through
// the /var/run → /run link (0.4.12: "bwrap: Can't create file at /var/run/docker.sock: No such file or directory"
// stopped every job on a bwrap machine with Docker); the guard's proxy socket not on the machine's /run; merged-/usr
// links put back in a guarded sandbox. sandbox_bwrap_linux_test.go runs it live.

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// sockTree: d/run/docker.sock (a listening socket when withSock), d/var/run → d/run (absolute, as /var/run → /run).
func sockTree(t *testing.T, withSock bool) (d, runSock, varSock string) {
	t.Helper()
	// A short folder: a unix socket path is limited to ~104 bytes.
	d, err := os.MkdirTemp("/tmp", "kgs")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(d) })
	d, _ = filepath.EvalSymlinks(d)
	for _, p := range []string{"run", "var"} {
		if err := os.MkdirAll(filepath.Join(d, p), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(d, "run"), filepath.Join(d, "var", "run")); err != nil {
		t.Fatal(err)
	}
	runSock, varSock = filepath.Join(d, "run", "docker.sock"), filepath.Join(d, "var", "run", "docker.sock")
	if withSock {
		ln, err := net.Listen("unix", runSock)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ln.Close() })
	}
	return d, runSock, varSock
}

// destinations: every path bubblewrap creates or mounts on (the second argument of a two-path op, the one of
// --tmpfs / --symlink's link).
func destinations(a []string) []string {
	var out []string
	for i := 0; i < len(a); i++ {
		switch a[i] {
		case "--bind", "--ro-bind", "--bind-try", "--ro-bind-try", "--symlink":
			out = append(out, a[i+2])
			i += 2
		case "--tmpfs", "--remount-ro", "--dev", "--proc":
			out = append(out, a[i+1])
			i++
		case "--perms", "--chdir", "--seccomp":
			i++
		case "--setenv":
			i += 2
		case "--":
			return out
		}
	}
	return out
}

func count(a []string, seq ...string) int {
	n := 0
	for i := 0; i+len(seq) <= len(a); i++ {
		ok := true
		for j, s := range seq {
			if a[i+j] != s {
				ok = false
				break
			}
		}
		if ok {
			n++
		}
	}
	return n
}

func TestGuardBwrapDockerSockArgs(t *testing.T) {
	d, runSock, varSock := sockTree(t, true)
	// Both names blocked, as alwaysBlocked() + withReal() give them on a real machine.
	blocked := withReal([]string{varSock, runSock})
	if !contains(blocked, varSock) || !contains(blocked, runSock) {
		t.Fatalf("blocked %v", blocked)
	}
	for _, tc := range []struct {
		name   string
		pl     guardPlan
		masked bool
	}{
		{"allow-all", guardPlan{AllowAll: true, Network: "model", Sock: "/x/hw.guard.sock"}, true},
		{"allow-all, network full", guardPlan{AllowAll: true, Network: "full"}, true},
		// Guarded: the socket's folders aren't bound, so it isn't there at all; nothing to cover.
		{"guarded", guardPlan{Network: "model", RO: []string{"/usr"}}, false},
		// Guarded, the owner allowed the folder that holds the link (/var), or the real one (/run): covered.
		{"guarded, /var allowed", guardPlan{Network: "off", RO: []string{filepath.Join(d, "var")}}, true},
		{"guarded, /run allowed", guardPlan{Network: "off", RO: []string{filepath.Join(d, "run")}}, true},
	} {
		pl := tc.pl
		pl.Blocked, pl.Home, pl.Tmp = blocked, "/nonexistent-home", "/tmp"
		a := bwrapArgs(&pl, []string{"sh"}, 3)
		js := strings.Join(a, " ")
		for _, dst := range destinations(a) {
			if strings.HasPrefix(dst, d) {
				if r, err := filepath.EvalSymlinks(filepath.Dir(dst)); err == nil && r != filepath.Dir(dst) {
					t.Errorf("%s: a destination through a symlink, bwrap can't create it: %s\n%s", tc.name, dst, js)
				}
			}
		}
		if n := count(a, "--ro-bind", "/dev/null", runSock); (n == 1) != tc.masked || n > 1 {
			t.Errorf("%s: /dev/null on %s %d times (want masked %v):\n%s", tc.name, runSock, n, tc.masked, js)
		}
		if strings.Contains(js, varSock) {
			t.Errorf("%s: %s in the args:\n%s", tc.name, varSock, js)
		}
		if strings.Contains(js, "/run/kriya-guard.sock") {
			t.Errorf("%s: the proxy socket on the machine's /run:\n%s", tc.name, js)
		}
	}
	// Docker approved (HS1b): the socket not blocked (withoutDocker), bound at its real path, DOCKER_HOST at it.
	pl := guardPlan{AllowAll: true, Network: "model", Docker: true, DockerSock: runSock, Home: "/nonexistent-home", Tmp: "/tmp"}
	a := bwrapArgs(&pl, []string{"sh"}, 3)
	js := strings.Join(a, " ")
	if count(a, "--bind", runSock, runSock) != 1 || count(a, "--setenv", "DOCKER_HOST", "unix://"+runSock) != 1 || count(a, "--ro-bind", "/dev/null", runSock) != 0 {
		t.Errorf("docker approved:\n%s", js)
	}
}

func TestGuardBwrapNoDockerSock(t *testing.T) {
	_, runSock, varSock := sockTree(t, false)
	pl := guardPlan{AllowAll: true, Network: "model", Blocked: withReal([]string{varSock, runSock}), Home: "/nonexistent-home", Tmp: "/tmp"}
	js := strings.Join(bwrapArgs(&pl, []string{"sh"}, 3), " ")
	if strings.Contains(js, "docker.sock") {
		t.Errorf("no socket here, still in the args:\n%s", js)
	}
}

// A blocked folder reached through a symlinked parent is covered at its real path (once); one given by both names too.
func TestGuardBwrapBlockedDirViaLink(t *testing.T) {
	d, _ := filepath.EvalSymlinks(t.TempDir())
	realSSH := filepath.Join(d, "data", "ssh")
	if err := os.MkdirAll(realSSH, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(d, "data"), filepath.Join(d, "link")); err != nil {
		t.Fatal(err)
	}
	pl := guardPlan{AllowAll: true, Network: "full", Blocked: withReal([]string{filepath.Join(d, "link", "ssh")}), Home: "/nonexistent-home", Tmp: "/tmp"}
	a := bwrapArgs(&pl, []string{"sh"}, 3)
	if count(a, "--perms", "0000", "--tmpfs", realSSH) != 1 || strings.Contains(strings.Join(a, " "), filepath.Join(d, "link")) {
		t.Errorf("blocked folder via a link:\n%s", strings.Join(a, " "))
	}
}

// Merged /usr: a guarded sandbox binds /usr/bin for /bin, and puts the /bin link back, so /bin/sh and the dynamic
// loader exist; a link into a blocked folder is not put back.
func TestGuardBwrapRootLinks(t *testing.T) {
	d, _ := filepath.EvalSymlinks(t.TempDir())
	for _, p := range []string{"usr/bin", "usr/lib", "secret"} {
		if err := os.MkdirAll(filepath.Join(d, p), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for l, tg := range map[string]string{"bin": "usr/bin", "lib": "usr/lib", "sec": "secret"} {
		if err := os.Symlink(tg, filepath.Join(d, l)); err != nil {
			t.Fatal(err)
		}
	}
	bin, lib, usr, sec := filepath.Join(d, "bin"), filepath.Join(d, "lib"), filepath.Join(d, "usr"), filepath.Join(d, "sec")
	pl := guardPlan{Network: "off", RO: []string{usr, bin, lib, sec}, Blocked: []string{filepath.Join(d, "secret")}, Home: "/nonexistent-home", Tmp: "/tmp"}
	a := bwrapArgs(&pl, []string{"sh"}, 3)
	js := strings.Join(a, " ")
	if count(a, "--symlink", "usr/bin", bin) != 1 || count(a, "--symlink", "usr/lib", lib) != 1 {
		t.Errorf("merged-/usr links not put back:\n%s", js)
	}
	if strings.Contains(js, sec) || strings.Contains(js, filepath.Join(d, "secret")+" ") {
		t.Errorf("a link into a blocked folder put back:\n%s", js)
	}
	// Allow everything binds / as it is: no links to add.
	pl.AllowAll = true
	if a := bwrapArgs(&pl, []string{"sh"}, 3); count(a, "--symlink", "usr/bin", bin) != 0 {
		t.Errorf("allow-all adds links:\n%s", strings.Join(a, " "))
	}
}
