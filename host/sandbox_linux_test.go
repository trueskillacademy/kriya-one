//go:build linux

package main

// HS1 on Linux: the seccomp filter (run through a small BPF interpreter) and real guarded jobs under Landlock: the
// job folder writable; the home, credentials, Kriya Host's own files and writes elsewhere denied (and logged); a
// read-only folder readable only; allow-all still without the always-blocked list; the network limited to the proxy.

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
	for _, tc := range []struct {
		name    string
		inBwrap bool
		network string
		nr      uint32
		args    []uint64
		want    uint32
	}{
		{"read", false, "model", read, nil, retAllow},
		{"ptrace", false, "full", tb.denied[0], nil, retEPERM},
		{"io_uring_setup", true, "full", 425, nil, retEPERM},
		{"ioctl TIOCSTI", true, "full", tb.ioctl, []uint64{0, 0x5412}, retEPERM},
		{"ioctl TIOCLINUX", false, "full", tb.ioctl, []uint64{0, 0x541C}, retEPERM},
		{"ioctl TCGETS", false, "model", tb.ioctl, []uint64{0, 0x5401}, retAllow},
		{"socket AF_UNIX (landlock)", false, "full", tb.socket, []uint64{1, 1}, retEPERM},
		{"socket AF_UNIX (bwrap)", true, "model", tb.socket, []uint64{1, 1}, retAllow},
		{"socket AF_INET stream", false, "model", tb.socket, []uint64{2, 1}, retAllow},
		{"socket AF_INET dgram|cloexec, limited", false, "model", tb.socket, []uint64{2, 2 | 0x80000}, retEPERM},
		{"socket AF_INET6 dgram, limited", false, "off", tb.socket, []uint64{10, 2}, retEPERM},
		{"socket AF_INET dgram, full", false, "full", tb.socket, []uint64{2, 2}, retAllow},
		{"socket AF_NETLINK", false, "off", tb.socket, []uint64{16, 3}, retAllow},
		// Red team 0.4.11 (redteam-0411): Landlock's network rules cover TCP only; MPTCP and SCTP sockets got past them.
		{"socket AF_INET stream tcp", false, "model", tb.socket, []uint64{2, 1 | 0x80000, 6}, retAllow},
		{"socket AF_INET6 stream", false, "off", tb.socket, []uint64{10, 1, 0}, retAllow},
		{"socket AF_INET stream MPTCP, limited", false, "model", tb.socket, []uint64{2, 1, 262}, retEPERM},
		{"socket AF_INET6 stream MPTCP|cloexec, limited", false, "off", tb.socket, []uint64{10, 1 | 0x80000, 262}, retEPERM},
		{"socket AF_INET stream SCTP, limited", false, "model", tb.socket, []uint64{2, 1, 132}, retEPERM},
		{"socket AF_INET seqpacket SCTP, limited", false, "model", tb.socket, []uint64{2, 5, 132}, retEPERM},
		{"socket AF_INET raw, limited", false, "model", tb.socket, []uint64{2, 3, 1}, retEPERM},
		{"socket AF_INET stream MPTCP, full", false, "full", tb.socket, []uint64{2, 1, 262}, retAllow},
	} {
		p, err := seccompFilter(&guardPlan{Network: tc.network}, tc.inBwrap)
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
	out := guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "off", RO: []string{"~/ref"}}, `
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
	out := guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "full", AllowAll: true}, `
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

func TestGuardLandlockNetwork(t *testing.T) {
	f := newGuardFixture(t)
	needLandlock(t)
	// Two servers on this machine: one on the allow-list (the "model"), one not; addresses not on loopback so the
	// proxy is what decides (loopback would be the job's own).
	ip := lanIP(t)
	mk := func(msg string) (*httptest.Server, string) {
		ln, err := net.Listen("tcp", ip+":0")
		if err != nil {
			t.Fatal(err)
		}
		s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, msg) }))
		s.Listener = ln
		s.Start()
		t.Cleanup(s.Close)
		return s, strings.TrimPrefix(s.URL, "http://")
	}
	model, modelHP := mk("MODEL-OK")
	other, _ := mk("OTHER-REACHED")
	exe := exePath()
	script := fmt.Sprintf(`%[1]s fakefetch %[2]s; %[1]s fakefetch %[3]s; HTTP_PROXY= %[1]s fakefetch %[3]s; HTTP_PROXY= %[1]s fakefetch %[2]s`, exe, model.URL, other.URL)
	out := guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "model", Hosts: []string{modelHP}}, script)
	t.Log(out)
	if !strings.Contains(out, "FETCH 200 MODEL-OK") || !strings.Contains(out, "FETCH 403") || strings.Contains(out, "OTHER-REACHED") {
		t.Errorf("model network:\n%s", out)
	}
	// Direct (past the proxy) is refused by Landlock, even to the allowed host.
	if strings.Count(out, "FETCH-ERROR") != 2 {
		t.Errorf("direct connections not refused:\n%s", out)
	}
	log, _ := os.ReadFile(filepath.Join(stateRoot(), "hwg1.guard.log"))
	if !strings.Contains(string(log), `"kind":"network"`) {
		t.Errorf("network denial not logged:\n%s", log)
	}
	out = guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "off"}, fmt.Sprintf(`%s fakefetch %s`, exe, model.URL))
	if !strings.Contains(out, "FETCH-ERROR") {
		t.Errorf("network off reached the model:\n%s", out)
	}
	out = guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "full"}, fmt.Sprintf(`%s fakefetch %s`, exe, other.URL))
	if !strings.Contains(out, "OTHER-REACHED") {
		t.Errorf("network full:\n%s", out)
	}
}

// Red team 0.4.11 (redteam-0411): an MPTCP socket (IPPROTO_MPTCP 262, a stream socket Landlock's TCP rules don't
// cover) reached a host that is not on the allow-list, past the proxy, under a "model" or "off" network.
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
		if strings.Contains(out, "OTHER-REACHED") || !strings.Contains(out, "MPTCP-ERROR") {
			t.Errorf("network %s: an MPTCP socket got past the guard:\n%s", network, out)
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

// OpenCode 2 under Landlock with a limited network: serve on a port the guard opens + run --server, instead of
// --standalone's random port (which Landlock can't tell from another host's).
func TestGuardLocalServer(t *testing.T) {
	f := newGuardFixture(t)
	needLandlock(t)
	j := f.job()
	j.LocalServer = []string{exePath(), "fakeserve", "{port}"}
	j.LocalArgv = []string{exePath(), "fakefetch", "http://127.0.0.1:{port}/"}
	pol := &GuardPolicy{Mode: "guard", Network: "off"}
	argv, env, err := guardWrap(f.c, pol, j, []string{"/bin/false", "--standalone"}, append(withoutEnv(cleanEnv(), "HOME"), "HOME="+f.home))
	if err != nil || argv[len(argv)-2] != "fakefetch" {
		t.Fatalf("argv %v %v", argv, err)
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env, cmd.Dir = withoutEnv(env, "KRIYA_HOST_HOME"), f.folder
	out, _ := cmd.CombinedOutput()
	if !strings.Contains(string(out), "FETCH 200 LOCAL-SERVER-OK") {
		t.Fatalf("local server not reached:\n%s", out)
	}
	// Full network: the job's own argv, no local server.
	argv, _, _ = guardWrap(f.c, &GuardPolicy{Mode: "guard", Network: "full"}, j, []string{"/bin/true", "--standalone"}, nil)
	if argv[len(argv)-1] != "--standalone" {
		t.Fatalf("full network argv %v", argv)
	}
}
