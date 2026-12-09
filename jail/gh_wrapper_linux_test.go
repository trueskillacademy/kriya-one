//go:build linux

package main

// GH2b: the gh wrapper, run as a real process (the test binary re-run as the wrapper) against a fake broker (the
// jail parent's answer, here a TCP server) and a fake gh.

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const fakeToken = "ghu_FAKEKRIYATOKEN0123456789abcdefghij"

// The wrapper's own process: only when the test starts it (TestGH2bWrapperProcess is not a test by itself).
func TestGH2bWrapperProcess(t *testing.T) {
	if os.Getenv("KRIYA_TEST_WRAPPER") != "1" {
		t.Skip("helper process")
	}
	realGh = os.Getenv("KRIYA_TEST_REAL_GH")
	cmdGhWrapper(strings.Split(os.Getenv("KRIYA_TEST_ARGS"), "\x1f"))
	os.Exit(0)
}

type wrapRun struct {
	out, errOut string
	code        int
	ghLog       string
	home        string
}

// fakeBroker answers every request with res; returns "addr/key".
func fakeBroker(t *testing.T, res credRes) string {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				_, _ = bufio.NewReader(c).ReadBytes('\n')
				b, _ := json.Marshal(res)
				_, _ = c.Write(append(b, '\n'))
			}()
		}
	}()
	return ln.Addr().String() + "/k"
}

func runWrapper(t *testing.T, res credRes, extraEnv []string, args ...string) wrapRun {
	dir := t.TempDir()
	home := filepath.Join(dir, "home")
	os.MkdirAll(home, 0o755)
	log := filepath.Join(dir, "gh.log") // outside HOME
	fake := filepath.Join(dir, "gh")
	script := `#!/bin/sh
echo "gh $*" >> "` + log + `"
if [ "$1 $2" = "auth status" ]; then
  echo "github.com"
  echo "  ✓ Logged in to github.com account asha-k (GH_TOKEN)"
  echo "  - Token: $GH_TOKEN"   # a gh that did not mask it
  exit 0
fi
if [ -n "$GH_TOKEN" ]; then echo "ran $* with a token"; else echo "ran $* WITHOUT a token"; fi
`
	os.WriteFile(fake, []byte(script), 0o755)
	cmd := exec.Command(os.Args[0], "-test.run=^TestGH2bWrapperProcess$")
	cmd.Env = append([]string{"HOME=" + home, "PATH=/usr/local/go/bin:/usr/bin:/bin", "KRIYA_TEST_WRAPPER=1", "KRIYA_TEST_REAL_GH=" + fake, "KRIYA_TEST_ARGS=" + strings.Join(args, "\x1f"), "KRIYA_JAIL_CTL=" + fakeBroker(t, res)}, extraEnv...)
	var so, se strings.Builder
	cmd.Stdout, cmd.Stderr = &so, &se
	err := cmd.Run()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(log)
	r := wrapRun{out: so.String(), errOut: se.String(), code: code, ghLog: string(b), home: home}
	if strings.Contains(r.out+r.errOut, fakeToken) {
		t.Fatalf("the token reached stdout or stderr of gh %v:\n%s\n%s", args, r.out, r.errOut)
	}
	if ents, _ := os.ReadDir(home); len(ents) != 0 {
		t.Fatalf("gh %v wrote under HOME: %v", args, ents)
	}
	if testing.Verbose() {
		t.Logf("$ gh %s\n  exit %d\n  stdout: %q\n  stderr: %q\n  real gh ran: %q", strings.Join(args, " "), code, r.out, r.errOut, r.ghLog)
	}
	return r
}

var signedIn = credRes{Username: "x-access-token", Password: fakeToken}

func TestGH2bAllowedCommandsGetTheTokenInTheChildOnly(t *testing.T) {
	r := runWrapper(t, signedIn, nil, "repo", "view")
	if r.code != 0 || !strings.Contains(r.out, "ran repo view with a token") {
		t.Fatalf("gh repo view: %+v", r)
	}
	for _, a := range [][]string{{"pr", "list"}, {"issue", "list"}, {"release", "list"}, {"api", "user", "-i"}} {
		if r := runWrapper(t, signedIn, nil, a...); r.code != 0 || !strings.Contains(r.out, "with a token") {
			t.Fatalf("gh %v: %+v", a, r)
		}
	}
	r = runWrapper(t, signedIn, nil, "auth", "status")
	if r.code != 0 || !strings.Contains(r.out, "Logged in to github.com account asha-k") || !strings.Contains(r.out, "via Kriya") || !strings.Contains(r.out, "Token: ***") {
		t.Fatalf("gh auth status: %+v", r)
	}
}

func TestGH2bBlockedCommandsNeverRunGh(t *testing.T) {
	for _, a := range [][]string{
		{"auth", "token"}, {"auth", "status", "-t"}, {"auth", "status", "-at"}, {"auth", "status", "--show-token"}, {"auth", "status", "--show-token=true"},
		{"auth", "login"}, {"auth", "logout"}, {"auth", "refresh"}, {"auth", "switch"}, {"auth", "setup-git"}, {"auth"}, {"auth", "--", "token"},
		{"auth", "-h", "status", "-h", "github.com", "token"}, {"-h", "api", "-h", "github.com", "auth", "token"}, {"-u", "api", "auth", "token"}, {"-R", "a/b", "auth", "token"},
		{"api", "user", "--verbose"}, {"api", "--verbose=true", "user"}, {"api", "-X", "GET", "--verbose", "user"},
	} {
		r := runWrapper(t, signedIn, nil, a...)
		if r.code == 0 || r.ghLog != "" || r.out != "" || strings.Count(strings.TrimSpace(r.errOut), "\n") != 0 || !strings.HasPrefix(r.errOut, "gh: ") || strings.Contains(r.errOut, "  ") {
			t.Fatalf("gh %v should be refused with one clean line, gh not run: %+v", a, r)
		}
	}
}

func TestGH2bNotSignedIn(t *testing.T) {
	for _, res := range []credRes{{Error: "not signed in"}, {Error: "not signed in (no Kriya session here)"}} {
		for _, a := range [][]string{{"auth", "status"}, {"repo", "view"}} {
			r := runWrapper(t, res, nil, a...)
			if r.code == 0 || r.ghLog != "" || strings.TrimSpace(r.errOut) != "GitHub isn't signed in: Settings → Accounts → GitHub" {
				t.Fatalf("gh %v not signed in: %+v", a, r)
			}
		}
	}
	if r := runWrapper(t, credRes{Error: "refused: not a jailed process"}, nil, "pr", "list"); r.code == 0 || r.ghLog != "" || !strings.Contains(r.errOut, "refused") {
		t.Fatalf("a refusal: %+v", r)
	}
}

func TestGH2bUsersOwnTokenWinsAndOutsideASessionItIsTheRealGh(t *testing.T) {
	r := runWrapper(t, signedIn, []string{"GH_TOKEN=user-own"}, "repo", "view")
	if r.code != 0 || !strings.Contains(r.out, "with a token") {
		t.Fatalf("user token: %+v", r)
	}
	// blocked even then
	if r := runWrapper(t, signedIn, []string{"GH_TOKEN=user-own"}, "auth", "token"); r.code == 0 || r.ghLog != "" {
		t.Fatalf("auth token with the user's token: %+v", r)
	}
}
