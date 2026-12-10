package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// fakeCLI: a kriya-one that prints its arguments (status --json: a running instance).
func fakeCLI(t *testing.T) string {
	if runtime.GOOS == "windows" {
		t.Skip("the fake kriya-one is a shell script")
	}
	p := filepath.Join(t.TempDir(), "kriya-one")
	script := `#!/bin/sh
case "$1 $2" in
  "status --json") echo '{"name":"therapist","docker":true,"installed":true,"state":"running","health":"healthy","version":"0.4.8"}' ;;
  "stop --name") echo "stopping"; printf 'Pulling 10%%\r20%%\r100%%\n'; echo "args: $*"; exit 3 ;;
  *) echo "args: $*" ;;
esac
`
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func newPanel(t *testing.T) *Panel {
	cli := fakeCLI(t)
	return &Panel{Name: "therapist", CLI: cli, Token: "tok", run: func(a ...string) *exec.Cmd { return exec.Command("sh", append([]string{cli}, a...)...) }, jobs: map[int]*Job{}}
}

func do(p *Panel, method, host, path, body string, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://"+host+path, strings.NewReader(body))
	r.Host = host
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	p.ServeHTTP(w, r)
	return w
}

func TestGuards(t *testing.T) {
	p := newPanel(t)
	if w := do(p, "GET", "127.0.0.1:5000", "/tok/", "", nil); w.Code != 200 || !strings.Contains(w.Body.String(), "Kriya One Server") {
		t.Fatalf("the page: %d", w.Code)
	}
	if w := do(p, "GET", "evil.example:5000", "/tok/", "", nil); w.Code != http.StatusForbidden {
		t.Fatalf("another Host (DNS rebinding) is refused: %d", w.Code)
	}
	if w := do(p, "GET", "127.0.0.1:5000", "/nope/", "", nil); w.Code != http.StatusNotFound {
		t.Fatalf("a wrong token: %d", w.Code)
	}
	if w := do(p, "POST", "127.0.0.1:5000", "/tok/api/run", `{"action":"stop"}`, nil); w.Code != http.StatusForbidden {
		t.Fatalf("a POST without the page's header: %d", w.Code)
	}
	h := map[string]string{"X-Kriya-Panel": "1", "Origin": "http://evil.example"}
	if w := do(p, "POST", "127.0.0.1:5000", "/tok/api/run", `{"action":"stop"}`, h); w.Code != http.StatusForbidden {
		t.Fatalf("a POST from another origin: %d", w.Code)
	}
	h = map[string]string{"X-Kriya-Panel": "1"}
	if w := do(p, "POST", "127.0.0.1:5000", "/tok/api/run", `{"action":"rm -rf"}`, h); w.Code != http.StatusBadRequest {
		t.Fatalf("an unknown action: %d", w.Code)
	}
	if w := do(p, "POST", "127.0.0.1:5000", "/tok/api/run", `{"action":"port","port":"80"}`, h); w.Code != http.StatusBadRequest {
		t.Fatalf("a port below 1024: %d", w.Code)
	}
	if w := do(p, "POST", "127.0.0.1:5000", "/tok/api/run", `{"action":"image","image":"x; rm -rf /"}`, h); w.Code != http.StatusBadRequest {
		t.Fatalf("an image that isn't a name: %d", w.Code)
	}
}

func TestStatusAndJob(t *testing.T) {
	p := newPanel(t)
	w := do(p, "GET", "localhost:5000", "/tok/api/status", "", nil)
	var s map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil || s["state"] != "running" || s["name"] != "therapist" {
		t.Fatalf("status: %s", w.Body.String())
	}
	h := map[string]string{"X-Kriya-Panel": "1", "Origin": "http://127.0.0.1:5000"}
	w = do(p, "POST", "127.0.0.1:5000", "/tok/api/run", `{"action":"stop"}`, h)
	var r struct{ ID int }
	if err := json.Unmarshal(w.Body.Bytes(), &r); err != nil || r.ID != 1 {
		t.Fatalf("run: %d %s", w.Code, w.Body.String())
	}
	var j struct {
		Lines []string
		Done  bool
		Code  int
	}
	for i := 0; i < 50 && !j.Done; i++ {
		time.Sleep(100 * time.Millisecond)
		_ = json.Unmarshal(do(p, "GET", "127.0.0.1:5000", "/tok/api/job/1?from=0", "", nil).Body.Bytes(), &j)
	}
	got := strings.Join(j.Lines, "|")
	if !j.Done || j.Code != 3 || got != "stopping|Pulling 10%|20%|100%|args: stop --name therapist" {
		t.Fatalf("the job: done=%v code=%d lines=%q", j.Done, j.Code, got)
	}
	w = do(p, "GET", "127.0.0.1:5000", "/tok/api/text?what=logs", "", nil)
	if !strings.Contains(w.Body.String(), "args: logs --tail 200 --name therapist") {
		t.Fatalf("logs: %s", w.Body.String())
	}
	if w := do(p, "GET", "127.0.0.1:5000", "/tok/api/text?what=uninstall", "", nil); w.Code != http.StatusBadRequest {
		t.Fatalf("text runs only the read-only ones: %d", w.Code)
	}
}

func TestArgs(t *testing.T) {
	for a, want := range map[string]string{"update": "update --yes", "uninstall": "uninstall --yes", "start": "start --no-open", "open": "open", "phone-on": "https on", "phone-off": "https off"} {
		got, err := argsFor(a, "", "")
		if err != nil || strings.Join(got, " ") != want {
			t.Errorf("%s: %v %v", a, got, err)
		}
	}
	if got, _ := argsFor("port", "18870", ""); strings.Join(got, " ") != "config --port 18870" {
		t.Errorf("port: %v", got)
	}
	if got, _ := argsFor("image", "", "ghcr.io/trueskillacademy/kriya-one:latest"); strings.Join(got, " ") != "config --image ghcr.io/trueskillacademy/kriya-one:latest" {
		t.Errorf("image: %v", got)
	}
	if clean("\x1b[1mhello\x1b[0m") != "hello" {
		t.Error("colours are dropped")
	}
}

// 0.4.9 R6: the setup code reaches the page only while setup isn't finished (pending), whatever the command says.
func TestSetupCodeOnlyWhilePending(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake kriya-one is a shell script")
	}
	for _, c := range []struct {
		status string
		want   any
	}{
		{`{"name":"therapist","installed":true,"state":"running","pending":true,"setupDone":false,"setupCode":"ABCD-EF23"}`, "ABCD-EF23"},
		{`{"name":"therapist","installed":true,"state":"running","pending":false,"setupDone":true,"setupCode":"ABCD-EF23"}`, nil},
		{`{"name":"therapist","installed":true,"state":"running","setupCode":"ABCD-EF23"}`, nil},
		{`{"name":"therapist","installed":true,"state":"running","pending":true,"setupCode":"<b>x</b>"}`, nil},
	} {
		cli := filepath.Join(t.TempDir(), "kriya-one")
		if err := os.WriteFile(cli, []byte("#!/bin/sh\n[ \"$KRIYA_ONE_PANEL\" = 1 ] || exit 9\necho '"+c.status+"'\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		p := &Panel{Name: "therapist", CLI: cli, Token: "tok", run: cliCommand(cli), jobs: map[int]*Job{}}
		var s map[string]any
		w := do(p, "GET", "127.0.0.1:5000", "/tok/api/status", "", nil)
		if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil || s["name"] != "therapist" {
			t.Fatalf("status: %s", w.Body.String())
		}
		if s["setupCode"] != c.want {
			t.Errorf("%s: setupCode %v, want %v", c.status, s["setupCode"], c.want)
		}
	}
	if w := do(newPanel(t), "GET", "127.0.0.1:5000", "/tok/", "", nil); !strings.Contains(w.Body.String(), "only needed from another device") {
		t.Error("the page says the code is only needed from another device")
	}
}
