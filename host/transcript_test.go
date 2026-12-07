package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// 0.4.15 (JAIL3e, host workers): worker.transcript returns a host worker's Claude Code session, paged and capped, and
// nothing else: only the session prepare recorded for a job of this Kriya Host (this Kriya One), never another path.

const tSid = "0f8fad5b-d9cb-469f-a165-70867728950e"

type tEnv struct {
	c      *Config
	home   string
	base   string
	root   string
	folder string
}

func newTEnv(t *testing.T) *tEnv {
	t.Helper()
	d := t.TempDir()
	e := &tEnv{home: filepath.Join(d, "home"), base: filepath.Join(d, "home", ".kriya-host-one"), root: filepath.Join(d, "home", "kriya-jobs")}
	for _, p := range []string{e.home, e.base, e.root} {
		if err := os.MkdirAll(p, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("HOME", e.home)
	t.Setenv("USERPROFILE", e.home)
	t.Setenv("KRIYA_HOST_HOME", e.base)
	e.c = &Config{Root: e.root}
	e.folder = filepath.Join(e.root, "job-a")
	return e
}

func tcall(t *testing.T, c *Config, op string, args map[string]any) (map[string]any, error) {
	t.Helper()
	raw, _ := json.Marshal(args)
	r, err := dispatch(c, op, raw)
	if err != nil {
		return nil, err
	}
	b, _ := json.Marshal(r)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	return m, nil
}

func (e *tEnv) prepare(t *testing.T, job, sid string, endpoint bool) {
	t.Helper()
	a := map[string]any{"job": job, "folder": e.folder, "sessionId": sid}
	if endpoint {
		a["endpoint"] = true
	}
	if _, err := tcall(t, e.c, "prepare", a); err != nil {
		t.Fatal(err)
	}
}

func (e *tEnv) session(job, sid string, endpoint bool) string {
	if endpoint {
		return transcriptIn(filepath.Join(stateRoot(), job, "claude-local"), e.folder, sid)
	}
	return transcriptIn(filepath.Join(e.home, ".claude"), e.folder, sid)
}

func write(t *testing.T, p, s string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(s), 0o600); err != nil {
		t.Fatal(err)
	}
}

func lines(n int) string {
	var b strings.Builder
	for i := 0; i < n; i++ {
		b.WriteString(`{"type":"assistant","n":` + strings.Repeat("1", 1+i%7) + `,"message":{"content":[{"type":"text","text":"step ` + strings.Repeat("x", i%50) + `"}]}}` + "\n")
	}
	return b.String()
}

// readAll pages through the op with a small page size and returns the data joined.
func readAll(t *testing.T, c *Config, job string, max int) (string, int) {
	t.Helper()
	off, pages, got := 0.0, 0, ""
	for pages < 10000 {
		r, err := tcall(t, c, "worker.transcript", map[string]any{"job": job, "offset": off, "max": max})
		if err != nil {
			t.Fatal(err)
		}
		pages++
		got += r["data"].(string)
		if r["eof"] == true {
			return got, pages
		}
		if r["next"].(float64) <= off {
			t.Fatalf("no progress at %v: %v", off, r)
		}
		off = r["next"].(float64)
	}
	t.Fatal("never reached eof")
	return "", 0
}

func TestWorkerTranscriptPages(t *testing.T) {
	e := newTEnv(t)
	e.prepare(t, "hwabc123", tSid, false)
	want := lines(400)
	write(t, e.session("hwabc123", tSid, false), want)
	got, pages := readAll(t, e.c, "hwabc123", 4096)
	if got != want {
		t.Fatalf("the pages don't add up: %d bytes vs %d", len(got), len(want))
	}
	if pages < 5 {
		t.Errorf("expected several pages, got %d", pages)
	}
	// A line still being written (no newline yet) is left for the next call.
	write(t, e.session("hwabc123", tSid, false), want+`{"type":"assist`)
	r, err := tcall(t, e.c, "worker.transcript", map[string]any{"job": "hwabc123", "offset": float64(len(want))})
	if err != nil || r["data"] != "" || r["next"].(float64) != float64(len(want)) {
		t.Fatalf("a partial last line: %v %v", r, err)
	}
	// Before its first turn: no file yet, not an error.
	e.prepare(t, "hwnew0001", "1f8fad5b-d9cb-469f-a165-70867728950e", false)
	r, err = tcall(t, e.c, "worker.transcript", map[string]any{"job": "hwnew0001"})
	if err != nil || r["exists"] != false || r["eof"] != true {
		t.Fatalf("no session yet: %v %v", r, err)
	}
}

func TestWorkerTranscriptEndpoint(t *testing.T) {
	e := newTEnv(t)
	e.prepare(t, "hwep00001", tSid, true)
	want := lines(20)
	write(t, e.session("hwep00001", tSid, true), want)
	if got, _ := readAll(t, e.c, "hwep00001", 1<<20); got != want {
		t.Fatalf("endpoint session: %q", got)
	}
	// The same session id in the owner's own ~/.claude is not what this job ran.
	write(t, e.session("hwep00001", tSid, false), `{"owner":"secret"}`+"\n")
	if got, _ := readAll(t, e.c, "hwep00001", 1<<20); strings.Contains(got, "owner") {
		t.Fatal("read the owner's session for an endpoint job")
	}
}

func TestWorkerTranscriptSkipsHugeLine(t *testing.T) {
	e := newTEnv(t)
	e.prepare(t, "hwbig0001", tSid, false)
	huge := `{"type":"user","big":"` + strings.Repeat("A", 3<<20) + `"}` + "\n"
	write(t, e.session("hwbig0001", tSid, false), `{"a":1}`+"\n"+huge+`{"b":2}`+"\n")
	got, _ := readAll(t, e.c, "hwbig0001", 1<<20)
	if got != `{"a":1}`+"\n"+`{"b":2}`+"\n" {
		t.Fatalf("huge line: %d bytes: %.80q", len(got), got)
	}
}

func TestWorkerTranscriptCap(t *testing.T) {
	e := newTEnv(t)
	e.prepare(t, "hwcap0001", tSid, false)
	write(t, e.session("hwcap0001", tSid, false), lines(60000))
	r, err := tcall(t, e.c, "worker.transcript", map[string]any{"job": "hwcap0001", "max": float64(1 << 30)})
	if err != nil {
		t.Fatal(err)
	}
	if n := len(r["data"].(string)); n > transcriptMaxPage || n == 0 {
		t.Fatalf("page of %d bytes (cap %d)", n, transcriptMaxPage)
	}
}

// ---------------------------------------------------------------- red team

func trefused(t *testing.T, c *Config, why string, args map[string]any) {
	t.Helper()
	r, err := tcall(t, c, "worker.transcript", args)
	if err == nil {
		t.Errorf("%s: allowed: %v", why, r)
	}
}

func TestWorkerTranscriptRefusesOtherJobs(t *testing.T) {
	e := newTEnv(t)
	e.prepare(t, "hwabc123", tSid, false)
	write(t, e.session("hwabc123", tSid, false), lines(3))
	for _, j := range []string{"", "../x", "hwabc123/../../x", "HWABC", "hw" + strings.Repeat("a", 30), "hwnone0001"} {
		trefused(t, e.c, "job "+j, map[string]any{"job": j})
	}
	// A job folder there without a record (made by hand, or a job of an older Kriya Host): no.
	if err := os.MkdirAll(filepath.Join(stateRoot(), "hwhand0001"), 0o700); err != nil {
		t.Fatal(err)
	}
	trefused(t, e.c, "a job without a record", map[string]any{"job": "hwhand0001"})
	// Paths in the arguments are never used.
	r, err := tcall(t, e.c, "worker.transcript", map[string]any{"job": "hwabc123", "path": "/etc/passwd", "file": "/etc/passwd", "sessionId": "x", "folder": "/"})
	if err != nil || strings.Contains(r["data"].(string), "root:") {
		t.Fatalf("extra arguments: %v %v", r, err)
	}
}

// Another Kriya One on the same machine has its own Kriya Host (its own KRIYA_HOST_HOME): its jobs are not this one's.
func TestWorkerTranscriptOtherKriyaOne(t *testing.T) {
	e := newTEnv(t)
	e.prepare(t, "hwabc123", tSid, false)
	write(t, e.session("hwabc123", tSid, false), lines(3))
	other := filepath.Join(e.home, ".kriya-host-two")
	t.Setenv("KRIYA_HOST_HOME", other)
	trefused(t, e.c, "the other Kriya One's Kriya Host", map[string]any{"job": "hwabc123"})
	t.Setenv("KRIYA_HOST_HOME", e.base)
	if _, err := tcall(t, e.c, "worker.transcript", map[string]any{"job": "hwabc123"}); err != nil {
		t.Fatal(err)
	}
}

// The record lives outside the job's state folder (which the worker can write); a tampered record is refused anyway.
func TestWorkerTranscriptTamperedRecord(t *testing.T) {
	e := newTEnv(t)
	e.prepare(t, "hwabc123", tSid, false)
	write(t, e.session("hwabc123", tSid, false), lines(2))
	if got, _ := readAll(t, e.c, "hwabc123", 1<<20); got != lines(2) {
		t.Fatalf("untampered: %q", got)
	}
	rec := sessionRecordPath("hwabc123")
	if within(rec, filepath.Join(stateRoot(), "hwabc123")) {
		t.Fatal("the record is in the worker's state folder")
	}
	outside := t.TempDir()
	write(t, transcriptIn(filepath.Join(e.home, ".claude"), outside, tSid), `{"outside":1}`+"\n")
	for why, js := range map[string]string{
		"a folder outside the root": `{"sessionId":"` + tSid + `","folder":"` + filepath.ToSlash(outside) + `"}`,
		"a folder with ..":          `{"sessionId":"` + tSid + `","folder":"` + filepath.ToSlash(filepath.Join(e.root, "..", "..")) + `"}`,
		"a bad session id":          `{"sessionId":"../../../etc/passwd","folder":"` + filepath.ToSlash(e.folder) + `"}`,
		"the root itself":           `{"sessionId":"` + tSid + `","folder":"` + filepath.ToSlash(e.root) + `"}`,
	} {
		write(t, rec, js)
		trefused(t, e.c, why, map[string]any{"job": "hwabc123"})
	}
	// The record as a symlink.
	_ = os.Remove(rec)
	real := filepath.Join(t.TempDir(), "r.json")
	write(t, real, `{"sessionId":"`+tSid+`","folder":"`+filepath.ToSlash(e.folder)+`"}`)
	if err := os.Symlink(real, rec); err == nil {
		trefused(t, e.c, "a symlinked record", map[string]any{"job": "hwabc123"})
	}
}

func TestWorkerTranscriptRefusesSymlinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks need privileges on Windows")
	}
	e := newTEnv(t)
	e.prepare(t, "hwabc123", tSid, false)
	secret := filepath.Join(t.TempDir(), "secret.jsonl")
	write(t, secret, `{"secret":"owner"}`+"\n")
	p := e.session("hwabc123", tSid, false)
	write(t, p, lines(2))
	if got, _ := readAll(t, e.c, "hwabc123", 1<<20); got != lines(2) {
		t.Fatalf("a plain file: %q", got)
	}
	_ = os.Remove(p)
	// The session file a symlink out.
	if err := os.Symlink(secret, p); err != nil {
		t.Fatal(err)
	}
	trefused(t, e.c, "a symlinked session file", map[string]any{"job": "hwabc123"})
	_ = os.Remove(p)
	// Its project folder a symlink to another project of the owner's.
	ownerProj := filepath.Join(e.home, ".claude", "projects", "-owner-project")
	write(t, filepath.Join(ownerProj, tSid+".jsonl"), `{"secret":"owner"}`+"\n")
	if err := os.Remove(filepath.Dir(p)); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(ownerProj, filepath.Dir(p)); err != nil {
		t.Fatal(err)
	}
	trefused(t, e.c, "a symlinked project folder", map[string]any{"job": "hwabc123"})
	// A hard link to another file.
	_ = os.Remove(filepath.Dir(p))
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(secret, p); err == nil {
		trefused(t, e.c, "a hard link", map[string]any{"job": "hwabc123"})
		_ = os.Remove(p)
	}
	// An endpoint job whose claude-local is a symlink to the owner's ~/.claude.
	e.prepare(t, "hwep00001", tSid, true)
	cl := filepath.Join(stateRoot(), "hwep00001", "claude-local")
	_ = os.RemoveAll(cl)
	write(t, e.session("hwabc123", tSid, false), `{"secret":"owner"}`+"\n")
	if err := os.Symlink(filepath.Join(e.home, ".claude"), cl); err != nil {
		t.Fatal(err)
	}
	trefused(t, e.c, "claude-local a symlink", map[string]any{"job": "hwep00001"})
}

// prepare records a session only when it is new (or the same as recorded): Kriya One can't name a session the
// machine's owner already has (one of their own Claude Code's) and have it read.
func TestPrepareDoesNotAdoptOwnerSessions(t *testing.T) {
	e := newTEnv(t)
	write(t, e.session("hwabc123", tSid, false), `{"owner":"own session"}`+"\n")
	e.prepare(t, "hwabc123", tSid, false)
	trefused(t, e.c, "an owner's existing session", map[string]any{"job": "hwabc123"})
	// Its own session, resumed (prepare again): still readable.
	sid2 := "2f8fad5b-d9cb-469f-a165-70867728950e"
	e.prepare(t, "hwown0001", sid2, false)
	write(t, e.session("hwown0001", sid2, false), lines(2))
	e.prepare(t, "hwown0001", sid2, false)
	if got, _ := readAll(t, e.c, "hwown0001", 1<<20); got != lines(2) {
		t.Fatalf("resumed: %q", got)
	}
	// Re-pointed at the owner's session: the old record stays.
	e.prepare(t, "hwown0001", tSid, false)
	if got, _ := readAll(t, e.c, "hwown0001", 1<<20); strings.Contains(got, "owner") {
		t.Fatal("re-pointed at the owner's session")
	}
}

func TestInfoProto(t *testing.T) {
	e := newTEnv(t)
	if p := info(e.c)["proto"]; p != hostProto || hostProto < 2 {
		t.Fatalf("proto %v", p)
	}
}
