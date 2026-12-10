package main

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

// The tsserve call (batch 9, item 62): the only tailscale commands Kriya may run here, on the agent ports only, never
// over or off another target. A fake `tailscale` on PATH records its arguments and answers `serve status --json`
// from a file the test writes.

func TestServeArgs(t *testing.T) {
	on, err := serveArgs("on", 8810)
	if err != nil || !reflect.DeepEqual(on, []string{"serve", "--bg", "--https=18810", "http://127.0.0.1:8810"}) {
		t.Fatalf("on: %v %v", on, err)
	}
	off, err := serveArgs("off", 8949)
	if err != nil || !reflect.DeepEqual(off, []string{"serve", "--https=18949", "off"}) {
		t.Fatalf("off: %v %v", off, err)
	}
	for _, p := range []int{0, 22, 443, 7800, 8809, 8850, 8909, 8950, 18810, 65535, -1} {
		if _, err := serveArgs("on", p); err == nil {
			t.Errorf("port %d allowed", p)
		}
	}
	if _, err := serveArgs("reset", 8810); err == nil {
		t.Error("reset allowed")
	}
}

func TestServeArgsOwnRanges(t *testing.T) {
	r, err := parseRanges("9000-9001, 9100")
	if err != nil || len(r) != 2 {
		t.Fatalf("%v %v", r, err)
	}
	for _, bad := range []string{"x", "9001-9000", "80-90", "60000-65535", "1-2,3"} {
		if _, err := parseRanges(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestPortArg(t *testing.T) {
	for _, v := range []any{8810.5, "8810", nil, true, 1e9} {
		if _, err := portArg(map[string]any{"port": v}); err == nil {
			t.Errorf("%v accepted", v)
		}
	}
	if p, err := portArg(map[string]any{"port": float64(8810)}); err != nil || p != 8810 {
		t.Errorf("%d %v", p, err)
	}
}

// fakeTailscale puts a `tailscale` on PATH that logs each call and prints status.json for `serve status --json`.
func fakeTailscale(t *testing.T, status string) (log string, setStatus func(string)) {
	dir := t.TempDir()
	log = filepath.Join(dir, "calls.log")
	st := filepath.Join(dir, "status.json")
	setStatus = func(s string) {
		if err := os.WriteFile(st, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	setStatus(status)
	script := "#!/bin/sh\necho \"$*\" >> '" + log + "'\nif [ \"$1 $2 $3\" = 'serve status --json' ]; then cat '" + st + "'; fi\n"
	if err := os.WriteFile(filepath.Join(dir, "tailscale"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	// By path, as kriya-host's own PATH puts the usual tool folders first (main.go setPath): never the real CLI.
	t.Setenv("KRIYA_HOST_TAILSCALE", filepath.Join(dir, "tailscale"))
	return log, setStatus
}

func calls(t *testing.T, log string) []string {
	b, _ := os.ReadFile(log)
	var out []string
	for _, l := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		if l != "" && l != "serve status --json" && l != "status --self --json" {
			out = append(out, l)
		}
	}
	return out
}

const statusOther = `{"Web":{"node.example.test:18811":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:9999"}}},"node.example.test:18810":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8810"}}}}}`

func TestOpTsServe(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake tailscale is a shell script")
	}
	log, setStatus := fakeTailscale(t, `{}`)
	call := func(action string, port int) (map[string]any, error) {
		r, err := opTsServe(map[string]any{"action": action, "port": float64(port)})
		m, _ := r.(map[string]any)
		return m, err
	}

	// on: runs exactly the allowlisted command
	r, err := call("on", 8812)
	if err != nil || r["state"] != "on" {
		t.Fatalf("on: %v %v", r, err)
	}
	if got := calls(t, log); !reflect.DeepEqual(got, []string{"serve --bg --https=18812 http://127.0.0.1:8812"}) {
		t.Fatalf("calls: %q", got)
	}

	// already ours: nothing to run; another target on the port: refused, untouched
	setStatus(statusOther)
	os.Remove(log)
	if r, err := call("on", 8810); err != nil || r["state"] != "already" {
		t.Errorf("already: %v %v", r, err)
	}
	if _, err := call("on", 8811); err == nil || !strings.Contains(err.Error(), "127.0.0.1:9999") {
		t.Errorf("another target: %v", err)
	}
	if _, err := call("off", 8811); err == nil {
		t.Error("off over another target allowed")
	}
	if got := calls(t, log); len(got) != 0 {
		t.Errorf("ran %q", got)
	}

	// status
	if r, err := call("status", 8810); err != nil || r["target"] != "http://127.0.0.1:8810" || r["ours"] != true || r["https"] != 18810 {
		t.Errorf("status: %v %v", r, err)
	}
	if r, err := call("status", 8813); err != nil || r["target"] != nil || r["ours"] != false {
		t.Errorf("status of a free port: %v %v", r, err)
	}

	// off: ours goes; a port with nothing on it: nothing to do
	if r, err := call("off", 8810); err != nil || r["state"] != "off" {
		t.Errorf("off: %v %v", r, err)
	}
	if r, err := call("off", 8813); err != nil || r["state"] != "absent" {
		t.Errorf("off absent: %v %v", r, err)
	}
	if got := calls(t, log); !reflect.DeepEqual(got, []string{"serve --https=18810 off"}) {
		t.Errorf("calls: %q", got)
	}

	// outside the agent ports, bad actions, turned off on this machine
	if _, err := call("on", 22); err == nil {
		t.Error("port 22 allowed")
	}
	if _, err := call("reset", 8810); err == nil {
		t.Error("reset allowed")
	}
	t.Setenv("KRIYA_HOST_SERVE", "0")
	if _, err := call("on", 8814); err == nil || !strings.Contains(err.Error(), "KRIYA_HOST_SERVE=0") {
		t.Errorf("off switch: %v", err)
	}
}

func TestOpTsServeNoCli(t *testing.T) {
	t.Setenv("KRIYA_HOST_TAILSCALE", filepath.Join(t.TempDir(), "tailscale"))
	if _, err := opTsServe(map[string]any{"action": "on", "port": float64(8810)}); err == nil || !strings.Contains(err.Error(), "tailscale") {
		t.Errorf("no CLI: %v", err)
	}
}

// OD1: fakeTailscaleFull handles both `status --self --json`, `serve status --json`, and `serve ...`
// with configurable self status and optional serve failure stderr.
func fakeTailscaleFull(t *testing.T, selfJSON, serveJSON, serveErr string) (log string, setSelf, setServe, setErr func(string)) {
	dir := t.TempDir()
	log = filepath.Join(dir, "calls.log")
	sf := filepath.Join(dir, "self.json")
	sv := filepath.Join(dir, "serve.json")
	ef := filepath.Join(dir, "err.txt")
	write := func(p, s string) {
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	setSelf = func(s string) { write(sf, s) }
	setServe = func(s string) { write(sv, s) }
	setErr = func(s string) { write(ef, s) }
	setSelf(selfJSON)
	setServe(serveJSON)
	setErr(serveErr)
	script := `#!/bin/sh
echo "$*" >> '` + log + `'
if [ "$1" = "status" ]; then cat '` + sf + `'; exit 0; fi
if [ "$1 $2 $3" = "serve status --json" ]; then cat '` + sv + `'; exit 0; fi
if [ -s '` + ef + `' ]; then cat '` + ef + `' >&2; exit 1; fi
exit 0
`
	bin := filepath.Join(dir, "tailscale")
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KRIYA_HOST_TAILSCALE", bin)
	return log, setSelf, setServe, setErr
}

func TestOpTsServePhoneAccess(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake tailscale is a shell script")
	}
	const selfRunning = `{"BackendState":"Running","Self":{"DNSName":"desk.tail1234.ts.net.","Online":true},"CurrentTailnet":{"Name":"me@example.com","MagicDNSSuffix":"tail1234.ts.net","MagicDNSEnabled":true},"CertDomains":["desk.tail1234.ts.net"]}`
	const selfNoCerts = `{"BackendState":"Running","Self":{"DNSName":"desk.tail1234.ts.net.","Online":true},"CurrentTailnet":{"Name":"me@example.com","MagicDNSSuffix":"tail1234.ts.net","MagicDNSEnabled":true},"CertDomains":null}`
	const selfNoMagic = `{"BackendState":"Running","Self":{"DNSName":"desk.tail1234.ts.net.","Online":true},"CurrentTailnet":{"Name":"me@example.com","MagicDNSSuffix":"tail1234.ts.net","MagicDNSEnabled":false},"CertDomains":null}`
	const selfStopped = `{"BackendState":"Stopped","Self":{"DNSName":""}}`

	log, setSelf, setServe, setErr := fakeTailscaleFull(t, selfRunning, `{}`, "")
	call := func(a map[string]any) map[string]any {
		r, err := opTsServe(a)
		if err != nil {
			t.Fatalf("opTsServe(%v) err: %v", a, err)
		}
		m, _ := r.(map[string]any)
		return m
	}

	// phone_status: ready when Tailscale is running with MagicDNS + CertDomains.
	st := call(map[string]any{"action": "phone_status", "port": float64(8810)})
	if st["ok"] != true || st["state"] != "ready" || st["dnsName"] != "desk.tail1234.ts.net" {
		t.Fatalf("phone_status ready: %v", st)
	}

	// phone_status / phone_on when CertDomains is empty or MagicDNS is off → needs_https_certs with admin link.
	setSelf(selfNoCerts)
	nc := call(map[string]any{"action": "phone_on", "port": float64(8810)})
	if nc["ok"] != false || nc["state"] != "needs_https_certs" || nc["adminUrl"] != "https://login.tailscale.com/admin/dns" {
		t.Fatalf("needs_https_certs (no certs): %v", nc)
	}
	setSelf(selfNoMagic)
	nm := call(map[string]any{"action": "phone_status", "port": float64(8810)})
	if nm["ok"] != false || nm["state"] != "needs_https_certs" || nm["magicDns"] != false {
		t.Fatalf("needs_https_certs (no MagicDNS): %v", nm)
	}

	// Tailscale stopped → not_running.
	setSelf(selfStopped)
	nr := call(map[string]any{"action": "phone_on", "port": float64(8810)})
	if nr["ok"] != false || nr["state"] != "not_running" {
		t.Fatalf("not_running: %v", nr)
	}

	// phone_on with running Tailscale & busy P+10000 (someone else's target): picks a free pair H, H+100 from 18000 without touching busy port.
	setSelf(selfRunning)
	setServe(`{"Web":{"desk.tail1234.ts.net:18810":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:9999"}}}}}`)
	os.Remove(log)
	on := call(map[string]any{"action": "phone_on", "port": float64(8810)})
	if on["ok"] != true || on["state"] != "on" || on["dnsName"] != "desk.tail1234.ts.net" {
		t.Fatalf("phone_on: %v", on)
	}
	hp, _ := on["httpsPort"].(int)
	if hp < 18000 || hp == 18810 || on["url"] != "https://desk.tail1234.ts.net:"+strings.TrimPrefix(on["url"].(string), "https://desk.tail1234.ts.net:") {
		t.Fatalf("picked free port: %v", on)
	}
	got := calls(t, log)
	if len(got) != 2 || !strings.Contains(got[0], "http://127.0.0.1:8810") || !strings.Contains(got[1], "http://127.0.0.1:8910") {
		t.Fatalf("phone_on calls: %q", got)
	}

	// phone_on stderr mentioning HTTPS not enabled → needs_https_certs.
	setServe(`{}`)
	setErr("HTTPS is not enabled on your tailnet; visit https://login.tailscale.com/admin/dns")
	er := call(map[string]any{"action": "phone_on", "port": float64(8810)})
	if er["ok"] != false || er["state"] != "needs_https_certs" {
		t.Fatalf("stderr needs_https_certs: %v", er)
	}
	setErr("Access denied: run tailscale set --operator=$USER")
	op := call(map[string]any{"action": "phone_on", "port": float64(8810)})
	if op["ok"] != false || op["state"] != "needs_operator" {
		t.Fatalf("stderr needs_operator: %v", op)
	}

	// phone_off removes only our pair, leaves other targets alone.
	setErr("")
	setServe(`{"Web":{"desk.tail1234.ts.net:18810":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8810"}}},"desk.tail1234.ts.net:18910":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8910"}}},"desk.tail1234.ts.net:15185":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:5185"}}}}}`)
	os.Remove(log)
	off := call(map[string]any{"action": "phone_off", "port": float64(8810)})
	if off["ok"] != true || off["state"] != "off" {
		t.Fatalf("phone_off: %v", off)
	}
	if got := calls(t, log); !reflect.DeepEqual(got, []string{"serve --https=18810 off", "serve --https=18910 off"}) {
		t.Fatalf("phone_off calls: %q", got)
	}

	// no_cli returns structured state (not an error) for phone_status / phone_on.
	t.Setenv("KRIYA_HOST_TAILSCALE", filepath.Join(t.TempDir(), "missing-ts"))
	nc2 := call(map[string]any{"action": "phone_status", "port": float64(8810)})
	if nc2["ok"] != false || nc2["state"] != "no_cli" || nc2["downloadUrl"] == "" {
		t.Fatalf("no_cli: %v", nc2)
	}
}

func TestResolveTailscaleAppCandidate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell stub")
	}
	dir := t.TempDir()
	appBin := filepath.Join(dir, "Tailscale")
	if err := os.WriteFile(appBin, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	bin, ok := findTailscaleIn("", []string{filepath.Join(dir, "missing"), appBin})
	if !ok || bin != appBin {
		t.Fatalf("findTailscaleIn: %q %v", bin, ok)
	}
}
