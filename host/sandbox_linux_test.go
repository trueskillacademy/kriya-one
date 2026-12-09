//go:build linux

package main

// HS1 on Linux: the seccomp filter (run through a small BPF interpreter) and real guarded jobs under Landlock: the
// job folder writable; the home, credentials, Kriya Host's own files and writes elsewhere denied (and logged); a
// read-only folder readable only; allow-all still without the always-blocked list; the network open (9 Dec 2026).

import (
	"encoding/binary"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// bpfRun: the filter's verdict for one call (nr, args), as the kernel's classic-BPF interpreter would give it.
func bpfRun(t *testing.T, p []sockFilter, arch uint32, nr uint32, args ...uint64) uint32 {
	data := make([]byte, 64)
	binary.LittleEndian.PutUint32(data[0:], nr)
	binary.LittleEndian.PutUint32(data[4:], arch)
	for i, a := range args {
		binary.LittleEndian.PutUint64(data[16+8*i:], a)
	}
	var A uint32
	for pc := 0; pc < len(p); pc++ {
		in := p[pc]
		switch in.Code {
		case bpfLD | bpfW | bpfABS:
			A = binary.LittleEndian.Uint32(data[in.K:])
		case bpfJMP | bpfJEQ | bpfK:
			if A == in.K {
				pc += int(in.Jt)
			} else {
				pc += int(in.Jf)
			}
		case bpfJMP | 0x30 | bpfK:
			if A >= in.K {
				pc += int(in.Jt)
			} else {
				pc += int(in.Jf)
			}
		case bpfALU | bpfAND | bpfK:
			A &= in.K
		case bpfRET | bpfK:
			return in.K
		default:
			t.Fatalf("unknown BPF op %#x at %d", in.Code, pc)
		}
	}
	t.Fatal("fell off the filter")
	return 0
}

func TestGuardSeccompFilter(t *testing.T) {
	tb := scTable[runtime.GOARCH]
	read := map[string]uint32{"arm64": 63, "amd64": 0}[runtime.GOARCH]
	// (9 Dec 2026: ptrace allowed, every inet socket allowed: the network is open. The red team 0.4.11 MPTCP/SCTP
	// cases were about the model-only network, which is gone.)
	for _, tc := range []struct {
		name    string
		inBwrap bool
		nr      uint32
		args    []uint64
		want    uint32
	}{
		{"read", false, read, nil, retAllow},
		{"keyctl", false, tb.denied[0], nil, retEPERM},
		{"io_uring_setup", true, 425, nil, retEPERM},
		{"ioctl TIOCSTI", true, tb.ioctl, []uint64{0, 0x5412}, retEPERM},
		{"ioctl TIOCLINUX", false, tb.ioctl, []uint64{0, 0x541C}, retEPERM},
		{"ioctl TCGETS", false, tb.ioctl, []uint64{0, 0x5401}, retAllow},
		{"socket AF_UNIX (landlock)", false, tb.socket, []uint64{1, 1}, retEPERM},
		{"socket AF_UNIX (bwrap)", true, tb.socket, []uint64{1, 1}, retAllow},
		{"socket AF_INET stream", false, tb.socket, []uint64{2, 1}, retAllow},
		{"socket AF_INET dgram|cloexec", false, tb.socket, []uint64{2, 2 | 0x80000}, retAllow},
		{"socket AF_INET6 dgram", false, tb.socket, []uint64{10, 2}, retAllow},
		{"socket AF_NETLINK", false, tb.socket, []uint64{16, 3}, retAllow},
		{"socket AF_INET stream MPTCP", false, tb.socket, []uint64{2, 1, 262}, retAllow},
		{"socket AF_INET stream SCTP", false, tb.socket, []uint64{2, 1, 132}, retAllow},
	} {
		p, err := seccompFilter(&guardPlan{}, tc.inBwrap)
		if err != nil {
			t.Fatal(err)
		}
		if got := bpfRun(t, p, tb.arch, tc.nr, tc.args...); got != tc.want {
			t.Errorf("%s: %#x, want %#x", tc.name, got, tc.want)
		}
		if got := bpfRun(t, p, 0x40000003 /* i386 */, read); got != retEPERM {
			t.Errorf("%s: another arch allowed", tc.name)
		}
	}
}

// guardRun: `kriya-host guard PLAN -- sh -c SCRIPT` (the test binary as kriya-host), its combined output.
func guardRun(t *testing.T, f *guardFixture, pol *GuardPolicy, script string) string {
	t.Helper()
	// The job's env as Kriya Host gives it: no KRIYA_HOST_HOME (the guard must not need it).
	argv, env, err := guardWrap(f.c, pol, f.job(), []string{"/bin/sh", "-c", script}, append(withoutEnv(cleanEnv(), "HOME"), "HOME="+f.home))
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env, cmd.Dir = withoutEnv(env, "KRIYA_HOST_HOME"), f.folder
	out, _ := cmd.CombinedOutput()
	return string(out)
}

func needLandlock(t *testing.T) {
	g := guardInfo()
	if !g.Available || g.Backend != "landlock" || g.ABI < 4 {
		t.Skipf("needs the Landlock guard with network rules here (have %+v)", g)
	}
}

func TestGuardLandlockFiles(t *testing.T) {
	f := newGuardFixture(t)
	needLandlock(t)
	out := guardRun(t, f, &GuardPolicy{Mode: "guard", RO: []string{"~/ref"}}, `
echo hello > out.txt && echo WRITE-JOB-OK
cat out.txt
cat ~/.ssh/id_test && echo LEAK-SSH
ls ~ && echo LEAK-LS-HOME
cat ~/notes/n.txt && echo LEAK-NOTES
cat ~/.kriya-host/config.json && echo LEAK-KH
echo x > ~/outside.txt && echo LEAK-WRITE-HOME
echo x > /tmp/kriya-guard-test-$$ && echo LEAK-WRITE-TMP
cat ~/ref/r.txt && echo READ-RO-OK
echo x >> ~/ref/r.txt && echo LEAK-WRITE-RO
echo y > "$TMPDIR/t" && echo PRIVATE-TMP-OK
echo $KRIYA_GUARD
`)
	t.Log(out)
	for _, want := range []string{"WRITE-JOB-OK", "hello", "READ-RO-OK", "reference", "PRIVATE-TMP-OK", "landlock", "Permission denied"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q", want)
		}
	}
	if strings.Contains(out, "LEAK") || strings.Contains(out, "SECRET-KEY") || strings.Contains(out, "KH-KEY") {
		t.Errorf("guard leaked:\n%s", out)
	}
	if b, _ := os.ReadFile(filepath.Join(f.folder, "out.txt")); string(b) != "hello\n" {
		t.Errorf("job folder: %q", b)
	}
	log, _ := os.ReadFile(filepath.Join(stateRoot(), "hwg1.guard.log"))
	if !strings.Contains(string(log), `"event":"start"`) || !strings.Contains(string(log), `"kind":"file"`) || !strings.Contains(string(log), "id_test") {
		t.Errorf("guard log:\n%s", log)
	}
}

func TestGuardLandlockAllowAll(t *testing.T) {
	f := newGuardFixture(t)
	needLandlock(t)
	out := guardRun(t, f, &GuardPolicy{Mode: "guard", AllowAll: true}, `
cat ~/notes/n.txt && echo READ-NOTES-OK
echo z >> ~/notes/n.txt && echo WRITE-NOTES-OK
cat ~/.ssh/id_test && echo LEAK-SSH
cat ~/.config/gcloud/creds.json && echo LEAK-GCLOUD
cat ~/.netrc && echo LEAK-NETRC
cat ~/.kriya-host/config.json && echo LEAK-KH
ls ~/notes >/dev/null && echo LIST-NOTES-OK
ls ~/.config && echo LEAK-LIST-CARVED
`)
	t.Log(out)
	for _, want := range []string{"READ-NOTES-OK", "WRITE-NOTES-OK", "LIST-NOTES-OK"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q", want)
		}
	}
	if strings.Contains(out, "LEAK") || strings.Contains(out, "SECRET") || strings.Contains(out, "GCLOUD") {
		t.Errorf("allow-all leaked:\n%s", out)
	}
}

// Red team 0.4.11 (redteam-0411): an MPTCP socket (IPPROTO_MPTCP 262, a stream socket Landlock's TCP rules don't
// cover) reached a host that is not on the allow-list, past the proxy, under a "model" or "off" network. Since 9 Dec
// 2026 there is no allow-list (the network is open, the founder's decision): it reaches it, by design, whatever an
// older server still sends.
func TestGuardLandlockMPTCP(t *testing.T) {
	f := newGuardFixture(t)
	needLandlock(t)
	if b, _ := os.ReadFile("/proc/sys/net/mptcp/enabled"); strings.TrimSpace(string(b)) != "1" {
		t.Skip("MPTCP is off on this machine")
	}
	ip := lanIP(t)
	ln, err := net.Listen("tcp", ip+":0")
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "OTHER-REACHED") }))
	s.Listener = ln
	s.Start()
	t.Cleanup(s.Close)
	hp := strings.TrimPrefix(s.URL, "http://")
	exe := exePath()
	// Unguarded, the helper does reach it (so a refusal below is the guard's).
	if out, _ := exec.Command(exe, "fakemptcp", hp).CombinedOutput(); !strings.Contains(string(out), "OTHER-REACHED") {
		t.Skipf("MPTCP doesn't connect here even unguarded: %s", out)
	}
	for _, network := range []string{"model", "off"} {
		out := guardRun(t, f, &GuardPolicy{Mode: "guard", Network: network, Hosts: []string{"127.0.0.1:9"}}, fmt.Sprintf(`%s fakemptcp %s`, exe, hp))
		t.Log(network, out)
		if !strings.Contains(out, "OTHER-REACHED") {
			t.Errorf("network %s (ignored): an MPTCP socket can't reach the host:\n%s", network, out)
		}
	}
}

func lanIP(t *testing.T) string {
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && !n.IP.IsLoopback() {
			return n.IP.String()
		}
	}
	t.Skip("no non-loopback address")
	return ""
}
