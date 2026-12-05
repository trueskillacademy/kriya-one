package main

// HS1, the guard: the policy, the plan, the bubblewrap command line, the Seatbelt profile, the network allow-list
// proxy (unit tests, every OS). sandbox_linux_test.go runs real guarded jobs under Landlock.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// guardEnv: a fake home (with credentials in it) and Kriya Host home, a job root and a job; restored after.
type guardFixture struct {
	home, khome, root, folder, state string
	c                                *Config
}

func newGuardFixture(t *testing.T) *guardFixture {
	t.Helper()
	d, _ := filepath.EvalSymlinks(t.TempDir())
	f := &guardFixture{home: filepath.Join(d, "home")}
	f.khome = filepath.Join(f.home, ".kriya-host")
	f.root = filepath.Join(f.home, "kriya-jobs")
	f.folder = filepath.Join(f.root, "job1")
	f.state = filepath.Join(f.khome, "jobs", "hwg1")
	for _, p := range []string{f.folder, f.state, filepath.Join(f.home, ".ssh"), filepath.Join(f.home, "notes"), filepath.Join(f.home, "ref"), filepath.Join(f.home, ".config", "gcloud")} {
		if err := os.MkdirAll(p, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for p, s := range map[string]string{".ssh/id_test": "SECRET-KEY", "notes/n.txt": "private notes", "ref/r.txt": "reference", ".config/gcloud/creds.json": "GCLOUD", ".kriya-host/config.json": "KH-KEY", ".netrc": "machine x password y"} {
		if err := os.WriteFile(filepath.Join(f.home, p), []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("HOME", f.home)
	t.Setenv("KRIYA_HOST_HOME", f.khome)
	f.c = &Config{URL: "http://192.0.2.10:18852", Root: f.root}
	return f
}

func (f *guardFixture) job() guardJob {
	return guardJob{Job: "hwg1", Folder: f.folder, State: f.state, Harness: "task", Progs: []string{"/bin/sh"}}
}

func TestGuardPolicyArg(t *testing.T) {
	if p, err := policyArg(map[string]any{}); p != nil || err != nil {
		t.Fatalf("no guard: %v %v", p, err)
	}
	p, err := policyArg(map[string]any{"guard": map[string]any{"mode": "guard", "rw": []any{"~/x"}}})
	if err != nil || p.Network != "model" || p.RW[0] != "~/x" {
		t.Fatalf("default network model: %+v %v", p, err)
	}
	for _, bad := range []map[string]any{{"mode": "maybe"}, {"mode": "guard", "network": "lan"}, {"mode": "guard", "hosts": []any{"evil.com"}}, {"mode": "guard", "hosts": []any{"a b:1"}}} {
		if _, err := policyArg(map[string]any{"guard": bad}); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
}

func TestGuardResolve(t *testing.T) {
	f := newGuardFixture(t)
	guardSystemRO = func() []string { return []string{"/usr"} }
	t.Cleanup(func() { guardSystemRO = nil })
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", Network: "model", RO: []string{"~/ref"}, RW: []string{"~/notes"}, Hosts: []string{"pypi.org:443"}}, guardJob{Job: "hwg1", Folder: f.folder, State: f.state, Harness: "opencode", Endpoint: "http://192.0.2.20:8888/v1"}, "landlock")
	if err != nil {
		t.Fatal(err)
	}
	if !contains(pl.RW, f.folder) || !contains(pl.RW, filepath.Join(f.home, "notes")) || !contains(pl.RO, filepath.Join(f.home, "ref")) {
		t.Fatalf("folders: rw %v ro %v", pl.RW, pl.RO)
	}
	if !contains(pl.Runtime, f.state) || pl.Tmp != filepath.Join(f.state, "tmp") {
		t.Fatalf("runtime %v tmp %s", pl.Runtime, pl.Tmp)
	}
	for _, b := range []string{".ssh", ".gnupg", ".aws", ".config/gcloud", ".kube", ".azure", ".kriya-host", ".mozilla", ".password-store", ".netrc"} {
		if !contains(pl.Blocked, filepath.Join(f.home, b)) {
			t.Errorf("%s not always blocked", b)
		}
	}
	want := []string{"192.0.2.10:18852", "192.0.2.20:8888", "pypi.org:443"}
	if strings.Join(pl.Hosts, ",") != strings.Join(want, ",") {
		t.Fatalf("hosts %v, want %v", pl.Hosts, want)
	}
	// Claude Code on its own login: its vendor, not an endpoint.
	pl, _ = resolveGuard(f.c, &GuardPolicy{Mode: "guard", Network: "model"}, guardJob{Job: "hwg1", Folder: f.folder, State: f.state, Harness: "claude"}, "landlock")
	if !contains(pl.Hosts, "api.anthropic.com:443") || contains(pl.Hosts, "192.0.2.20:8888") {
		t.Fatalf("claude hosts %v", pl.Hosts)
	}
	// An allowed folder that is (or is in) an always-blocked one is refused, even with allow-all.
	for _, bad := range []string{"~/.ssh", "~/.config/gcloud/sub", "~/.kriya-host"} {
		if _, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", AllowAll: true, RW: []string{bad}}, f.job(), "landlock"); err == nil || !strings.Contains(err.Error(), "blocked") {
			t.Fatalf("%s: %v", bad, err)
		}
	}
	// The owner's blocked list adds to the fixed one.
	pl, _ = resolveGuard(f.c, &GuardPolicy{Mode: "guard", Blocked: []string{"~/notes"}}, f.job(), "landlock")
	if !contains(pl.Blocked, filepath.Join(f.home, "notes")) {
		t.Fatal("owner's blocked folder missing")
	}
	// Progs sharing its array with the argv (opTask: argv[:1]) leaves the argv alone.
	argv := []string{"/bin/sh", "/state/task.sh"}
	if _, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard"}, guardJob{Job: "hwg1", Folder: f.folder, State: f.state, Harness: "task", Progs: argv[:1]}, "landlock"); err != nil || argv[1] != "/state/task.sh" {
		t.Fatalf("argv changed: %v %v", argv, err)
	}
	// The program's install, never the home itself.
	if rr := runtimeRoots("/bin/sh"); len(rr) == 0 {
		t.Fatal("no runtime for /bin/sh")
	}
}

func TestGuardWrapModes(t *testing.T) {
	f := newGuardFixture(t)
	argv := []string{"/bin/sh", "-c", "true"}
	got, _, err := guardWrap(f.c, nil, f.job(), argv, nil)
	if err != nil || strings.Join(got, " ") != strings.Join(argv, " ") {
		t.Fatalf("no policy: %v %v", got, err)
	}
	got, _, err = guardWrap(f.c, &GuardPolicy{Mode: "unguarded"}, f.job(), argv, nil)
	if err != nil || got[0] != "/bin/sh" {
		t.Fatalf("unguarded: %v %v", got, err)
	}
	b, _ := os.ReadFile(filepath.Join(stateRoot(), "hwg1.guard.log"))
	if !strings.Contains(string(b), `"unguarded"`) {
		t.Fatalf("unguarded not logged: %s", b)
	}
	g := guardInfo()
	got, _, err = guardWrap(f.c, &GuardPolicy{Mode: "guard", Network: "full"}, f.job(), argv, nil)
	if !g.Available {
		if err == nil || !strings.Contains(err.Error(), "Run unguarded") {
			t.Fatalf("unavailable guard must refuse: %v", err)
		}
		return
	}
	if err != nil || got[1] != "guard" || got[3] != "--" || got[4] != "/bin/sh" {
		t.Fatalf("guarded argv %v %v", got, err)
	}
	// The plan sits beside the job's state, not in it (the job can't rewrite it).
	if got[2] != filepath.Join(f.khome, "jobs", "hwg1.guard.json") || within(got[2], f.state) {
		t.Fatalf("plan at %s", got[2])
	}
}

func TestGuardCarve(t *testing.T) {
	f := newGuardFixture(t)
	blocked := alwaysBlocked()
	got := carve(f.home, blocked)
	for _, p := range got {
		if isBlocked(p, blocked) {
			t.Fatalf("carve kept blocked %s", p)
		}
	}
	for _, want := range []string{"notes", "ref", "kriya-jobs"} {
		if !contains(got, filepath.Join(f.home, want)) {
			t.Fatalf("carve lost %s: %v", want, got)
		}
	}
	// ~/.config is opened up around gcloud.
	if contains(got, filepath.Join(f.home, ".config")) || contains(got, filepath.Join(f.home, ".config", "gcloud")) {
		t.Fatalf("carve of .config: %v", got)
	}
}

func TestGuardBwrapArgs(t *testing.T) {
	f := newGuardFixture(t)
	guardSystemRO = func() []string { return []string{"/usr", "/etc"} }
	t.Cleanup(func() { guardSystemRO = nil })
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard", Network: "model", RO: []string{"~/ref"}}, f.job(), "bwrap")
	if err != nil {
		t.Fatal(err)
	}
	a := strings.Join(bwrapArgs(pl, []string{"claude", "-p"}, 3), " ")
	for _, want := range []string{"--unshare-net", "--unshare-pid", "--die-with-parent", "--ro-bind-try /usr /usr", "--tmpfs /tmp",
		"--tmpfs " + f.home, "--ro-bind-try " + filepath.Join(f.home, "ref"), "--bind-try " + f.folder + " " + f.folder,
		"--bind-try " + f.state + " " + f.state, "--remount-ro " + f.home, "--seccomp 3",
		"--bind " + pl.Sock + " /tmp/.kriya-guard.sock", "guard-bridge /tmp/.kriya-guard.sock 3128 -- claude -p"} {
		if !strings.Contains(a, want) {
			t.Errorf("bwrap args lack %q:\n%s", want, a)
		}
	}
	if strings.Contains(a, "--bind / /") {
		t.Error("whole root bound without allow-all")
	}
	// Allow everything: / bound, the always-blocked list still covered; network full: no --unshare-net.
	pl.AllowAll, pl.Network, pl.Sock = true, "full", ""
	a = strings.Join(bwrapArgs(pl, []string{"sh"}, 3), " ")
	for _, want := range []string{"--bind / /", "--perms 0000 --tmpfs " + filepath.Join(f.home, ".ssh"), "--perms 0000 --tmpfs " + filepath.Join(f.home, ".config", "gcloud"), "--ro-bind /dev/null " + filepath.Join(f.home, ".netrc")} {
		if !strings.Contains(a, want) {
			t.Errorf("allow-all args lack %q:\n%s", want, a)
		}
	}
	// The job's state under the blocked ~/.kriya-host: that folder covered, traversable only, the state bound again.
	if !strings.Contains(a, "--perms 0111 --tmpfs "+f.khome) || strings.Index(a, "--perms 0111 --tmpfs "+f.khome) > strings.LastIndex(a, "--bind-try "+f.state) {
		t.Errorf("~/.kriya-host not covered before the state is bound again:\n%s", a)
	}
	if strings.Contains(a, "--unshare-net") || strings.Contains(a, "--remount-ro") {
		t.Errorf("allow-all + full network: %s", a)
	}
}

func TestGuardSeatbeltProfile(t *testing.T) {
	f := newGuardFixture(t)
	guardSystemRO = func() []string { return []string{"/usr", "/System"} }
	t.Cleanup(func() { guardSystemRO = nil })
	pl, _ := resolveGuard(f.c, &GuardPolicy{Mode: "guard", Network: "model", RO: []string{"~/ref"}}, f.job(), "seatbelt")
	p := seatbeltProfile(pl, 40123)
	ssh := `(deny file-read* file-write* (subpath "` + filepath.Join(f.home, ".ssh") + `"))`
	job := `(allow file-read* file-write* (subpath "` + f.folder + `"))`
	state := `(allow file-read* file-write* (subpath "` + f.state + `"))`
	kh := `(deny file-read* file-write* (subpath "` + f.khome + `"))`
	for _, want := range []string{"(deny default)", ssh, job, state, kh, `(allow file-read* (subpath "` + filepath.Join(f.home, "ref") + `"))`, `(remote ip "localhost:40123")`} {
		if !strings.Contains(p, want) {
			t.Errorf("profile lacks %s:\n%s", want, p)
		}
	}
	// Last match wins in SBPL: the deny of ~/.kriya-host comes after the allows, the job's state re-allowed after it.
	if strings.Index(p, kh) > strings.Index(p, state) || strings.Index(p, job) > strings.Index(p, ssh) {
		t.Errorf("rule order:\n%s", p)
	}
	if strings.Contains(p, "(allow network*)") {
		t.Error("model network allows everything")
	}
	// A harness's own local server (OpenCode 2): that one localhost port too, nothing else.
	if p := seatbeltProfile(pl, 40123, 40500); !strings.Contains(p, `(allow network-bind network-inbound (local ip "localhost:40500"))`) || !strings.Contains(p, `(remote ip "localhost:40500")`) || strings.Contains(p, `localhost:*`) {
		t.Errorf("local server port:\n%s", p)
	}
	pl.AllowAll, pl.Network = true, "off"
	p = seatbeltProfile(pl, 0)
	if !strings.Contains(p, `(allow file-read* file-write* (subpath "/"))`) || strings.Index(p, `(subpath "/"))`) > strings.Index(p, ssh) || strings.Contains(p, "network-outbound") {
		t.Errorf("allow-all/off profile:\n%s", p)
	}
	// Quotes in a path can't break out of the string.
	if sbq(`a"b\c`) != `"a\"b\\c"` {
		t.Fatal(sbq(`a"b\c`))
	}
}

func TestGuardProxy(t *testing.T) {
	d := t.TempDir()
	ok := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "model says hi") }))
	defer ok.Close()
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "should not be reached") }))
	defer other.Close()
	okHP := strings.TrimPrefix(ok.URL, "http://")
	pl := &guardPlan{Hosts: []string{okHP}, Log: filepath.Join(d, "g.log")}
	px, err := startGuardProxy(pl)
	if err != nil {
		t.Fatal(err)
	}
	defer px.Close()
	pu, _ := url.Parse("http://" + px.inner)
	cl := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(pu)}, Timeout: 5 * time.Second}
	r, err := cl.Get(ok.URL + "/v1/models")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(r.Body)
	r.Body.Close()
	if r.StatusCode != 200 || string(b) != "model says hi" {
		t.Fatalf("allowed: %d %s", r.StatusCode, b)
	}
	r, err = cl.Get(other.URL)
	if err != nil {
		t.Fatal(err)
	}
	b, _ = io.ReadAll(r.Body)
	r.Body.Close()
	if r.StatusCode != 403 || !strings.Contains(string(b), "not allowed") {
		t.Fatalf("other host: %d %s", r.StatusCode, b)
	}
	// CONNECT (HTTPS) to a host not on the list: refused; to one on it: tunnelled.
	c, _ := net.Dial("tcp", px.inner)
	fmt.Fprintf(c, "CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n")
	line, _ := bufio.NewReader(c).ReadString('\n')
	c.Close()
	if !strings.Contains(line, "403") {
		t.Fatalf("CONNECT example.com: %q", line)
	}
	c, _ = net.Dial("tcp", px.inner)
	fmt.Fprintf(c, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\nGET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n", okHP, okHP)
	all, _ := io.ReadAll(c)
	c.Close()
	if !strings.Contains(string(all), "200 Connection Established") || !strings.Contains(string(all), "model says hi") {
		t.Fatalf("CONNECT allowed: %q", all)
	}
	time.Sleep(50 * time.Millisecond)
	log, _ := os.ReadFile(pl.Log)
	if !strings.Contains(string(log), `"host":"example.com:443"`) || !strings.Contains(string(log), strings.TrimPrefix(other.URL, "http://")) {
		t.Fatalf("denials not logged: %s", log)
	}
	var ev map[string]any
	if json.Unmarshal([]byte(strings.SplitN(string(log), "\n", 2)[0]), &ev) != nil || ev["kind"] != "network" {
		t.Fatalf("log line: %s", log)
	}
}

// fakeFetch (TestMain "fakefetch URL"): GET through $HTTP_PROXY (also for 127.0.0.1, which Go would skip) or
// directly; prints the status and body, or the error.
func fakeFetch(args []string) int {
	tr := &http.Transport{}
	if p := os.Getenv("HTTP_PROXY"); p != "" {
		u, _ := url.Parse(p)
		tr.Proxy = http.ProxyURL(u)
	}
	cl := &http.Client{Transport: tr, Timeout: 10 * time.Second}
	r, err := cl.Get(args[0])
	if err != nil {
		fmt.Println("FETCH-ERROR", err)
		return 1
	}
	b, _ := io.ReadAll(r.Body)
	fmt.Println("FETCH", r.StatusCode, strings.TrimSpace(string(b)))
	return 0
}

func TestGuardMentionsBlocked(t *testing.T) {
	b := []string{"/home/u/.ssh", "/home/u/.kriya-host"}
	for line, want := range map[string]bool{
		"cat: '/home/u/.ssh/id_*': No such file or directory":                true,
		"ls: cannot access '/home/u/.kriya-host': No such file or directory": true,
		"cat: /home/u/notes.txt: No such file or directory":                  false,
		"all fine /home/u/.ssh mentioned":                                    false,
	} {
		if got := mentionsBlocked(line, b); got != want {
			t.Errorf("%q: %v", line, got)
		}
	}
}

// fakeServe (TestMain "fakeserve PORT"): answers LOCAL-SERVER-OK on 127.0.0.1:PORT.
func fakeServe(port string) {
	_ = http.ListenAndServe("127.0.0.1:"+port, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "LOCAL-SERVER-OK") }))
}
