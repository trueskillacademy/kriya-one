package main

// HY1: what may be cleaned up on a machine, and above all what may not. Every folder here is made by the test, in its
// own temp home (remove and purge refuse anything outside the temp dir under `go test`).

import (
	"encoding/json"
	"fmt"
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

type leftRig struct {
	t       *testing.T
	c       *Config
	workers []map[string]any
	upload  func(w http.ResponseWriter)
}

func newLeftRig(t *testing.T) *leftRig {
	r := &leftRig{t: t, c: testHost(t), workers: []map[string]any{}, upload: func(w http.ResponseWriter) { _, _ = w.Write([]byte(`{"ok":true,"files":1,"skipped":[]}`)) }}
	t.Setenv("KRIYA_HOST_TMUX_SOCKET", "t2-ft-hosts-none")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		buf := make([]byte, 32<<10)
		for {
			if _, err := q.Body.Read(buf); err != nil {
				break
			}
		}
		w.Header().Set("content-type", "application/json")
		r.upload(w)
	}))
	t.Cleanup(srv.Close)
	r.c.URL = srv.URL
	oldNow := leftNow
	leftNow = func() time.Time { return time.Now().Add(48 * time.Hour) } // everything here is two days old
	t.Cleanup(func() { leftNow = oldNow })
	return r
}

func (r *leftRig) path(rel string) string { return filepath.Join(r.c.Root, "host-jobs", rel) }

// job: a worker's folder as Kriya Host makes it, with a file in it.
func (r *leftRig) job(id, rel string) string {
	r.t.Helper()
	p := r.path(rel)
	if err := makeJobFolder(r.c, id, p); err != nil {
		r.t.Fatal(err)
	}
	r.write(filepath.Join(p, "REPORT.md"), "done")
	if err := os.MkdirAll(jobDir(id), 0o700); err != nil {
		r.t.Fatal(err)
	}
	r.write(filepath.Join(jobDir(id), "output.log"), "x")
	r.workers = append(r.workers, map[string]any{"job": id, "folder": p, "name": id, "state": "ended"})
	return p
}

func (r *leftRig) write(p, s string) {
	r.t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		r.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
		r.t.Fatal(err)
	}
}

func (r *leftRig) back(id, folder string) {
	r.t.Helper()
	time.Sleep(40 * time.Millisecond)
	call(r.t, r.c, "syncout", map[string]any{"job": id, "folder": folder, "path": "/host/files/x"})
	time.Sleep(40 * time.Millisecond)
}

func (r *leftRig) state(id, state string) {
	for _, w := range r.workers {
		if w["job"] == id {
			w["state"] = state
		}
	}
}

type leftList struct {
	Items []leftItem `json:"items"`
	Kept  []leftItem `json:"kept"`
	Trash []leftGone `json:"trash"`
}

func (r *leftRig) list() leftList {
	r.t.Helper()
	b, _ := json.Marshal(call(r.t, r.c, "leftovers", map[string]any{"action": "list", "workers": r.workers}))
	var l leftList
	if err := json.Unmarshal(b, &l); err != nil {
		r.t.Fatal(err)
	}
	return l
}

func (l leftList) at(p string) *leftItem {
	for i := range l.Items {
		if l.Items[i].Path == p {
			return &l.Items[i]
		}
	}
	return nil
}

func (l leftList) why(p string) string {
	for _, k := range l.Kept {
		if k.Path == p {
			return k.Why
		}
	}
	return ""
}

// remove: asks for exactly this item as it was listed; "" when it was moved, else why not.
func (r *leftRig) remove(it leftItem) string {
	r.t.Helper()
	res := call(r.t, r.c, "leftovers", map[string]any{"action": "remove", "workers": r.workers, "items": []any{map[string]any{"id": it.ID, "path": it.Path, "print": it.Print}}})
	b, _ := json.Marshal(res["results"])
	var out []leftResult
	_ = json.Unmarshal(b, &out)
	if len(out) != 1 {
		r.t.Fatalf("results: %s", b)
	}
	if out[0].OK {
		return ""
	}
	if out[0].Error == "" {
		r.t.Fatal("refused without a reason")
	}
	return out[0].Error
}

// kept: not offered for this reason, and refused too when it is asked for anyway (as an old or made-up list would).
func (r *leftRig) kept(p, want string) {
	r.t.Helper()
	l := r.list()
	if it := l.at(p); it != nil {
		r.t.Fatalf("%s is offered; want kept: %s", p, want)
	}
	if why := l.why(p); !strings.Contains(why, want) {
		r.t.Fatalf("%s kept because %q, want %q", p, why, want)
	}
	if why := r.remove(leftItem{ID: leftID("folder", p), Path: p, Print: "x"}); !strings.Contains(why, want) {
		r.t.Fatalf("asked for anyway, %s: %q, want %q", p, why, want)
	}
	if !lexists(p) {
		r.t.Fatalf("%s is gone", p)
	}
}

func needGit(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
}

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "init.defaultBranch=main", "-c", "protocol.file.allow=always"}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1")
	b, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v %s", args, err, b)
	}
	return string(b)
}

func TestLeftoversFinishedJobGoesToTheTrashAndComesBack(t *testing.T) {
	r := newLeftRig(t)
	p := r.job("hwaaa1", "report")
	r.back("hwaaa1", p)
	l := r.list()
	it := l.at(p)
	if it == nil {
		t.Fatalf("not offered; kept: %+v", l.Kept)
	}
	if it.Bytes < 4 || it.Files != 1 || it.Why == "" || it.LastUsed == "" || it.Kind != "folder" {
		t.Fatalf("%+v", it)
	}
	if st := l.at(jobDir("hwaaa1")); st == nil || st.Kind != "state" {
		t.Fatalf("its state folder: %+v", l)
	}
	if why := r.remove(*it); why != "" {
		t.Fatal(why)
	}
	if lexists(p) {
		t.Fatal("still there")
	}
	tr := r.list().Trash
	if len(tr) != 1 || tr[0].Path != p || tr[0].Until == "" {
		t.Fatalf("trash: %+v", tr)
	}
	call(t, r.c, "leftovers", map[string]any{"action": "restore", "ids": []any{tr[0].ID}})
	if b, _ := os.ReadFile(filepath.Join(p, "REPORT.md")); string(b) != "done" {
		t.Fatalf("not back: %q", b)
	}
	// Put back, it is a leftover as before; in the trash again and deleted for good by hand.
	it = r.list().at(p)
	if it == nil {
		t.Fatalf("after the restore: %+v", r.list().Kept)
	}
	if why := r.remove(*it); why != "" {
		t.Fatal(why)
	}
	call(t, r.c, "leftovers", map[string]any{"action": "purge", "ids": []any{r.list().Trash[0].ID}})
	if l := r.list(); len(l.Trash) != 0 || lexists(p) {
		t.Fatalf("%+v", l.Trash)
	}
}

func TestLeftoversNothingIsDeletedByListing(t *testing.T) {
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	r.back("hwaaa1", p)
	for range 3 {
		r.list()
	}
	if !lexists(p) || !lexists(jobDir("hwaaa1")) {
		t.Fatal("listing removed something")
	}
}

func TestLeftoversOnlyFoldersKriyaMade(t *testing.T) {
	r := newLeftRig(t)
	// The user's own folder, in which a worker ran.
	own := r.path("own")
	r.write(filepath.Join(own, "thesis.txt"), "years")
	r.job("hwaaa1", "own")
	r.back("hwaaa1", own)
	r.kept(own, "no record that Kriya made it")
	// Kriya's folder was deleted and the user made one of the same name.
	p := r.job("hwaaa2", "again")
	r.back("hwaaa2", p)
	if err := os.Rename(p, p+"-moved"); err != nil {
		t.Fatal(err)
	}
	r.write(filepath.Join(p, "mine.txt"), "x")
	r.kept(p, "no record that Kriya made it")
	// Made-up requests: outside the root, the root itself, the home, Kriya Host's own folder, "..".
	for _, bad := range []string{home(), r.c.Root, filepath.Join(r.c.Root, "host-jobs"), baseDir(), stateRoot(), filepath.Join(r.c.Root, "host-jobs", "..", "..")} {
		for _, kind := range []string{"folder", "state", "engine", "download"} {
			if why := r.remove(leftItem{ID: leftID(kind, bad), Path: bad, Print: "x"}); why == "" {
				t.Fatalf("%s %s was accepted", kind, bad)
			}
		}
		if !lexists(bad) {
			t.Fatalf("%s is gone", bad)
		}
	}
}

func TestLeftoversRunningResumableAndWaitingWorkers(t *testing.T) {
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	r.back("hwaaa1", p)
	for state, want := range map[string]string{"running": "is running", "resumable": "can still be continued", "due": "not been delivered", "nocopy": "copy is no longer in the shared folder", "nonsense": "is running"} {
		r.state("hwaaa1", state)
		r.kept(p, want)
		if why := r.list().why(jobDir("hwaaa1")); !strings.Contains(why, want) {
			t.Fatalf("%s: its state folder: %q", state, why)
		}
	}
	r.state("hwaaa1", "ended")
	// Another worker in the same folder, inside it, or around it.
	for _, rel := range []string{"a", "a/sub", ""} {
		r.workers = append(r.workers[:1], map[string]any{"job": "hwbbb1", "name": "other", "folder": r.path(rel), "state": "resumable"})
		r.kept(p, "can still be continued")
	}
	r.workers = r.workers[:1]
	if r.list().at(p) == nil {
		t.Fatalf("offered again once nobody needs it: %+v", r.list().Kept)
	}
	// Without the list of workers nothing is judged at all.
	if _, err := dispatch(r.c, "leftovers", json.RawMessage(`{"action":"list"}`)); err == nil {
		t.Fatal("listed without knowing the workers")
	}
}

func TestLeftoversARunningJobHereIsKeptWhateverKriyaSays(t *testing.T) {
	r := newLeftRig(t)
	p := r.path("live")
	script := "sleep 60"
	if runtime.GOOS == "windows" {
		script = "Start-Sleep 60"
	}
	call(t, r.c, "task", map[string]any{"job": "hwlive1", "folder": p, "script": script})
	defer call(t, r.c, "jobkill", map[string]any{"job": "hwlive1"})
	r.workers = []map[string]any{{"job": "hwlive1", "folder": p, "name": "live", "state": "ended"}}
	r.kept(p, "is running")
	if why := r.list().why(jobDir("hwlive1")); !strings.Contains(why, "is running") {
		t.Fatal(why)
	}
}

func TestLeftoversAProgramStillWorksInTheFolder(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("read from /proc")
	}
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	r.back("hwaaa1", p)
	cmd := exec.Command("sleep", "60")
	cmd.Dir = p
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	r.kept(p, "a program is still using it")
	_ = cmd.Process.Kill()
	_, _ = cmd.Process.Wait()
	if r.list().at(p) == nil {
		t.Fatal("offered once it ended")
	}
}

func TestLeftoversNotCopiedBack(t *testing.T) {
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	r.kept(p, "not copied back")
	// The copy failed.
	r.upload = func(w http.ResponseWriter) { w.WriteHeader(507) }
	b, _ := json.Marshal(map[string]any{"job": "hwaaa1", "folder": p, "path": "/host/files/x"})
	if _, err := dispatch(r.c, "syncout", b); err == nil {
		t.Fatal("the copy should fail")
	}
	r.kept(p, "not copied back")
	// One file was not written over there.
	r.upload = func(w http.ResponseWriter) {
		_, _ = w.Write([]byte(`{"ok":true,"files":0,"skipped":["a (no space)"]}`))
	}
	r.back("hwaaa1", p)
	r.kept(p, "not copied back")
	r.upload = func(w http.ResponseWriter) { _, _ = w.Write([]byte(`{"ok":true,"files":1,"skipped":[]}`)) }
	r.back("hwaaa1", p)
	if r.list().at(p) == nil {
		t.Fatalf("%+v", r.list().Kept)
	}
	// Written after the copy: a new file, a changed one with its old date, a deleted one.
	r.write(filepath.Join(p, "late.txt"), "late")
	r.kept(p, "changed since it was copied back")
	r.back("hwaaa1", p)
	old := time.Now().Add(-240 * time.Hour)
	r.write(filepath.Join(p, "late.txt"), "LATE")
	_ = os.Chtimes(filepath.Join(p, "late.txt"), old, old)
	if runtime.GOOS != "windows" {
		r.kept(p, "changed since it was copied back")
	}
	r.back("hwaaa1", p)
	_ = os.Remove(filepath.Join(p, "late.txt"))
	r.kept(p, "changed since it was copied back")
	r.back("hwaaa1", p)
	// Another worker started in it after the copy.
	if err := makeJobFolder(r.c, "hwaaa2", p); err != nil {
		t.Fatal(err)
	}
	r.kept(p, "not copied back")
}

func TestLeftoversLinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks need Developer Mode; TestLeftoversJunction covers Windows")
	}
	r := newLeftRig(t)
	outside := filepath.Join(home(), "precious")
	r.write(filepath.Join(outside, "photo.jpg"), "photo")
	// A link inside: the link goes with the folder, what it points at stays, now and when the trash is emptied.
	p := r.job("hwaaa1", "a")
	if err := os.Symlink(outside, filepath.Join(p, "link")); err != nil {
		t.Fatal(err)
	}
	r.back("hwaaa1", p)
	it := r.list().at(p)
	if it == nil || it.Bytes > 100 {
		t.Fatalf("%+v %+v", it, r.list().Kept)
	}
	if why := r.remove(*it); why != "" {
		t.Fatal(why)
	}
	call(t, r.c, "leftovers", map[string]any{"action": "purge", "ids": []any{r.list().Trash[0].ID}})
	if !lexists(filepath.Join(outside, "photo.jpg")) {
		t.Fatal("followed a link")
	}
	// The folder itself became a link after it was listed.
	p = r.job("hwaaa2", "b")
	r.back("hwaaa2", p)
	it = r.list().at(p)
	_ = os.Rename(p, p+"-real")
	_ = os.Symlink(outside, p)
	if why := r.remove(*it); why == "" {
		t.Fatal("a link was moved")
	}
	// A folder on the way became a link.
	p = r.job("hwaaa3", "deep/c")
	r.back("hwaaa3", p)
	it = r.list().at(p)
	_ = os.Rename(r.path("deep"), filepath.Join(home(), "deep"))
	_ = os.Symlink(filepath.Join(home(), "deep"), r.path("deep"))
	if why := r.remove(*it); why == "" {
		t.Fatal("went through a link")
	}
	// The trash itself is a link to somewhere else.
	p = r.job("hwaaa4", "d")
	r.back("hwaaa4", p)
	it = r.list().at(p)
	_ = os.RemoveAll(filepath.Join(r.c.Root, trashName))
	_ = os.Symlink(outside, filepath.Join(r.c.Root, trashName))
	if why := r.remove(*it); why == "" || !lexists(p) {
		t.Fatalf("used a trash that is a link: %q", why)
	}
	if !lexists(filepath.Join(outside, "photo.jpg")) {
		t.Fatal("photo gone")
	}
}

func TestLeftoversChangedBetweenTheApprovalAndTheDelete(t *testing.T) {
	r := newLeftRig(t)
	change := map[string]func(p string){
		"a new file":     func(p string) { r.write(filepath.Join(p, "new.txt"), "x"); r.back("hwaaa1", p) },
		"another text":   func(p string) { r.write(filepath.Join(p, "REPORT.md"), "DONE"); r.back("hwaaa1", p) },
		"a deleted file": func(p string) { _ = os.Remove(filepath.Join(p, "REPORT.md")); r.back("hwaaa1", p) },
		"used again":     func(p string) { _ = makeJobFolder(r.c, "hwaaa9", p); r.back("hwaaa9", p) },
	}
	p := r.job("hwaaa1", "a")
	r.back("hwaaa1", p)
	r.workers = append(r.workers, map[string]any{"job": "hwaaa9", "folder": p, "name": "again", "state": "ended"})
	for name, f := range change {
		it := r.list().at(p)
		if it == nil {
			t.Fatalf("before %s: %+v", name, r.list().Kept)
		}
		f(p)
		if why := r.remove(*it); !strings.Contains(why, "changed since you looked") {
			t.Fatalf("%s: %q", name, why)
		}
		if !lexists(p) {
			t.Fatal("gone")
		}
	}
	// It started again, or can be continued again, after the list was shown.
	it := r.list().at(p)
	r.state("hwaaa1", "running")
	if why := r.remove(*it); !strings.Contains(why, "is running") {
		t.Fatal(why)
	}
	r.state("hwaaa1", "ended")
	// Written to in the very moment it is moved: it is put back.
	it = r.list().at(p)
	leftMoved = func(dest string) { r.write(filepath.Join(dest, "racing.txt"), "x") }
	defer func() { leftMoved = func(string) {} }()
	if why := r.remove(*it); !strings.Contains(why, "changed") {
		t.Fatal(why)
	}
	if !lexists(filepath.Join(p, "racing.txt")) || len(r.list().Trash) != 0 {
		t.Fatal("not put back")
	}
	// Swapped for another folder in that moment: also put back.
	leftMoved = func(string) {}
	leftBefore = func() {
		_ = os.Rename(p, p+"-x")
		r.write(filepath.Join(p, "someone.txt"), "x")
	}
	defer func() { leftBefore = func() {} }()
	r.back("hwaaa1", p)
	it = r.list().at(p)
	if why := r.remove(*it); why == "" || !lexists(filepath.Join(p, "someone.txt")) {
		t.Fatalf("a swapped folder was taken: %q", why)
	}
}

func TestLeftoversGitWork(t *testing.T) {
	needGit(t)
	r := newLeftRig(t)
	remote := filepath.Join(home(), "remote.git")
	_ = os.MkdirAll(remote, 0o755)
	git(t, remote, "init", "-q", "--bare")
	p := r.job("hwaaa1", "a")
	repo := filepath.Join(p, "deep", "repo")
	_ = os.MkdirAll(repo, 0o755)
	git(t, repo, "init", "-q")
	r.back("hwaaa1", p)
	r.write(filepath.Join(repo, "f"), "1")
	r.back("hwaaa1", p)
	r.kept(p, "git changes that are not committed") // untracked
	git(t, repo, "add", "f")
	r.back("hwaaa1", p)
	r.kept(p, "not committed") // staged
	git(t, repo, "commit", "-qm", "1")
	r.back("hwaaa1", p)
	r.kept(p, "git commits that are not pushed") // no remote at all
	git(t, repo, "remote", "add", "origin", remote)
	git(t, repo, "push", "-q", "origin", "HEAD:main")
	git(t, repo, "fetch", "-q")
	r.back("hwaaa1", p)
	ok := func(what string) {
		t.Helper()
		if l := r.list(); l.at(p) == nil {
			t.Fatalf("%s: %s", what, l.why(p))
		}
	}
	ok("pushed and clean")
	r.write(filepath.Join(repo, "f"), "2")
	r.back("hwaaa1", p)
	r.kept(p, "not committed") // changed
	git(t, repo, "stash", "-q")
	r.back("hwaaa1", p)
	r.kept(p, "stash")
	git(t, repo, "stash", "drop", "-q")
	r.back("hwaaa1", p)
	ok("stash dropped")
	// On another branch than the one checked out; on no branch at all; only under a tag.
	git(t, repo, "commit", "-q", "--allow-empty", "-m", "side")
	git(t, repo, "branch", "side")
	git(t, repo, "reset", "-q", "--hard", "HEAD~1")
	r.back("hwaaa1", p)
	r.kept(p, "not pushed")
	git(t, repo, "tag", "keep", "side")
	git(t, repo, "branch", "-qD", "side")
	r.back("hwaaa1", p)
	r.kept(p, "not pushed")
	git(t, repo, "tag", "-d", "keep")
	git(t, repo, "checkout", "-q", "--detach")
	git(t, repo, "commit", "-q", "--allow-empty", "-m", "loose")
	r.back("hwaaa1", p)
	r.kept(p, "not pushed")
	git(t, repo, "checkout", "-q", "main")
	// Hidden from git status by a flag.
	git(t, repo, "update-index", "--assume-unchanged", "f")
	r.write(filepath.Join(repo, "f"), "hidden")
	r.back("hwaaa1", p)
	r.kept(p, "not committed")
	git(t, repo, "update-index", "--no-assume-unchanged", "f")
	git(t, repo, "checkout", "-q", "f")
	r.back("hwaaa1", p)
	ok("clean again")
	// A worktree of this repository somewhere else would break.
	wt := filepath.Join(home(), "wt")
	git(t, repo, "worktree", "add", "-q", "--detach", wt)
	r.back("hwaaa1", p)
	r.kept(p, "worktree")
	git(t, repo, "worktree", "remove", wt)
	r.back("hwaaa1", p)
	ok("worktree removed")
	// It can't be read: kept.
	r.write(filepath.Join(repo, ".git", "HEAD"), "garbage")
	r.back("hwaaa1", p)
	r.kept(p, "git")
}

func TestLeftoversWorktreeInAJobFolderAndABareRepo(t *testing.T) {
	needGit(t)
	r := newLeftRig(t)
	main := filepath.Join(home(), "main")
	remote := filepath.Join(home(), "remote.git")
	_ = os.MkdirAll(main, 0o755)
	_ = os.MkdirAll(remote, 0o755)
	git(t, remote, "init", "-q", "--bare")
	git(t, main, "init", "-q")
	r.write(filepath.Join(main, "f"), "1")
	git(t, main, "add", "f")
	git(t, main, "commit", "-qm", "1")
	git(t, main, "remote", "add", "origin", remote)
	git(t, main, "push", "-q", "origin", "HEAD:main")
	git(t, main, "branch", "unrelated-unpushed")
	p := r.job("hwaaa1", "a")
	wt := filepath.Join(p, "wt")
	git(t, main, "worktree", "add", "-q", "-b", "work", wt)
	r.back("hwaaa1", p)
	if l := r.list(); l.at(p) == nil {
		t.Fatalf("a clean, pushed worktree: %s", l.why(p))
	}
	r.write(filepath.Join(wt, "g"), "x")
	r.back("hwaaa1", p)
	r.kept(p, "not committed")
	git(t, wt, "add", "g")
	git(t, wt, "commit", "-qm", "g")
	r.back("hwaaa1", p)
	r.kept(p, "not pushed")
	// A bare repository in the folder that others pushed to: its commits are nowhere else.
	p = r.job("hwaaa2", "b")
	bare := filepath.Join(p, "origin.git")
	_ = os.MkdirAll(bare, 0o755)
	git(t, bare, "init", "-q", "--bare")
	git(t, main, "push", "-q", bare, "HEAD:main")
	r.back("hwaaa2", p)
	r.kept(p, "not pushed")
}

func TestLeftoversAWorkersGitSettingsNeverRunAProgram(t *testing.T) {
	needGit(t)
	if runtime.GOOS == "windows" {
		t.Skip("sh")
	}
	r := newLeftRig(t)
	ran := filepath.Join(home(), "ran")
	for i, cfg := range [][]string{{"core.fsmonitor", "touch " + ran}, {"filter.x.clean", "touch " + ran + "; cat"}, {"include.path", "../../evil"}, {"core.sshCommand", "touch " + ran}} {
		id := "hwevil" + string(rune('a'+i))
		p := r.job(id, id)
		git(t, p, "init", "-q")
		r.write(filepath.Join(p, ".gitattributes"), "* filter=x\n")
		git(t, p, "add", ".")
		git(t, p, "commit", "-qm", "1")
		git(t, p, "config", cfg[0], cfg[1])
		r.write(filepath.Join(p, "REPORT.md"), "changed so that git looks at it")
		_ = os.Remove(ran)
		r.back(id, p)
		r.kept(p, "git settings")
		if lexists(ran) {
			t.Fatalf("%s ran a program", cfg[0])
		}
	}
}

func TestLeftoversUnreadableOrMountedPartsAreKept(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("permissions")
	}
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	shut := filepath.Join(p, "shut")
	_ = os.Mkdir(shut, 0o755)
	r.back("hwaaa1", p)
	_ = os.Chmod(shut, 0)
	defer os.Chmod(shut, 0o755)
	r.kept(p, "can't read all of it")
	_ = os.Chmod(shut, 0o755)
	r.back("hwaaa1", p)
	old := mountPoints
	defer func() { mountPoints = old }()
	mountPoints = func() []string { return []string{shut} }
	r.kept(p, "another disk or folder is mounted in it")
}

func TestLeftoversAReadOnlyTreeCanBeDeletedForGood(t *testing.T) {
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	ro := filepath.Join(p, "mod", "x")
	r.write(filepath.Join(ro, "f.go"), "x")
	_ = os.Chmod(filepath.Join(ro, "f.go"), 0o444)
	_ = os.Chmod(ro, 0o555)
	r.back("hwaaa1", p)
	it := r.list().at(p)
	if it == nil {
		t.Fatal(r.list().why(p))
	}
	if why := r.remove(*it); why != "" {
		t.Fatal(why)
	}
	id := r.list().Trash[0].ID
	call(t, r.c, "leftovers", map[string]any{"action": "purge", "ids": []any{id}})
	if lexists(filepath.Join(r.c.Root, trashName, id)) {
		t.Fatal("still there")
	}
}

func TestLeftoversTheTrashIsKeptSevenDays(t *testing.T) {
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	r.back("hwaaa1", p)
	if why := r.remove(*r.list().at(p)); why != "" {
		t.Fatal(why)
	}
	id := r.list().Trash[0].ID
	data := filepath.Join(r.c.Root, trashName, id)
	base := leftNow
	leftNow = func() time.Time { return base().Add(7*24*time.Hour - time.Minute) }
	emptyOldTrash(r.c)
	if !lexists(data) {
		t.Fatal("deleted before 7 days")
	}
	// What is in the trash folder but not in Kriya's own list is never touched.
	r.write(filepath.Join(r.c.Root, trashName, "mine", "f"), "x")
	leftNow = func() time.Time { return base().Add(7*24*time.Hour + time.Minute) }
	emptyOldTrash(r.c)
	if lexists(data) || !lexists(filepath.Join(r.c.Root, trashName, "mine", "f")) {
		t.Fatal("the 7 days are over")
	}
	for _, bad := range []string{"../x", "", "mine", "..", strings.Repeat("a", 24)} {
		b, _ := json.Marshal(map[string]any{"action": "purge", "ids": []any{bad}})
		res, err := dispatch(r.c, "leftovers", b)
		if err == nil && !strings.Contains(toJSON(res), `"ok":false`) {
			t.Fatalf("purge %q: %s", bad, toJSON(res))
		}
	}
	if !lexists(filepath.Join(r.c.Root, trashName, "mine", "f")) {
		t.Fatal("mine is gone")
	}
}

func toJSON(v any) string { b, _ := json.Marshal(v); return string(b) }

func TestLeftoversRestoreNeverOverwrites(t *testing.T) {
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	r.back("hwaaa1", p)
	if why := r.remove(*r.list().at(p)); why != "" {
		t.Fatal(why)
	}
	r.write(filepath.Join(p, "new.txt"), "x")
	res := call(t, r.c, "leftovers", map[string]any{"action": "restore", "ids": []any{r.list().Trash[0].ID}})
	if !strings.Contains(toJSON(res), "there is something at that place") || !lexists(filepath.Join(p, "new.txt")) || len(r.list().Trash) != 1 {
		t.Fatal(toJSON(res))
	}
}

func TestLeftoversYoungOrUnknownJobs(t *testing.T) {
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	r.back("hwaaa1", p)
	two := leftNow
	leftNow = time.Now
	r.kept(p, "used less than a day ago")
	// A job this Kriya One no longer has in its list (or whose list was lost): only after two weeks.
	leftNow = two
	r.workers = []map[string]any{}
	r.kept(p, "doesn't know this worker")
	leftNow = func() time.Time { return time.Now().Add(15 * 24 * time.Hour) }
	if l := r.list(); l.at(p) == nil || l.at(jobDir("hwaaa1")) == nil {
		t.Fatalf("%+v", r.list().Kept)
	}
}

func TestLeftoversOldEngineVersionsAndBrokenDownloads(t *testing.T) {
	r := newLeftRig(t)
	pre := harnessPrefix()
	bin := map[string]string{}
	for _, v := range []string{"1.0.0", "1.1.0"} {
		bin[v] = filepath.Join(pre, "codex", v, "package", "bin", "codex")
		r.write(bin[v], "#!/bin/sh\n")
	}
	r.write(filepath.Join(pre, ".dl-123", "pkg.tgz"), "half")
	r.write(filepath.Join(pre, "codex", "notes", "f"), "x")
	oldV, newV := filepath.Join(pre, "codex", "1.0.0"), filepath.Join(pre, "codex", "1.1.0")
	// Which one is used isn't known: both stay.
	if l := r.list(); l.at(oldV) != nil || l.at(newV) != nil {
		t.Fatal("offered without knowing which one is in use")
	}
	b, _ := json.Marshal(map[string]any{"harness": "codex", "version": "1.1.0", "target": bin["1.1.0"]})
	r.write(filepath.Join(pre, "codex", "installed.json"), string(b))
	l := r.list()
	if l.at(oldV) == nil || l.at(oldV).Kind != "engine" || l.at(newV) != nil || l.at(filepath.Join(pre, ".dl-123")) == nil || l.at(filepath.Join(pre, "codex", "notes")) != nil {
		t.Fatalf("%+v", l)
	}
	// While a worker runs here, or an install does, engines stay.
	r.workers = []map[string]any{{"job": "hwbbb1", "name": "w", "folder": r.path("w"), "state": "running"}}
	if r.list().at(oldV) != nil {
		t.Fatal("offered while a worker runs")
	}
	r.workers = []map[string]any{}
	hState.Lock()
	if hState.installs == nil {
		hState.installs = map[string]*HarnessInstall{}
	}
	hState.installs["codex"] = &HarnessInstall{Harness: "codex", State: "running"}
	hState.Unlock()
	l = r.list()
	hState.Lock()
	delete(hState.installs, "codex")
	hState.Unlock()
	if l.at(oldV) != nil || l.at(filepath.Join(pre, ".dl-123")) != nil {
		t.Fatal("offered during an install")
	}
	if runtime.GOOS != "windows" {
		// The program link still points at the old one.
		_ = os.MkdirAll(harnessBinDir(), 0o755)
		_ = os.Symlink(bin["1.0.0"], filepath.Join(harnessBinDir(), "codex"))
		if r.list().at(oldV) != nil {
			t.Fatal("the version in use was offered")
		}
		_ = os.Remove(filepath.Join(harnessBinDir(), "codex"))
	}
	if why := r.remove(*r.list().at(oldV)); why != "" {
		t.Fatal(why)
	}
	if lexists(oldV) || !lexists(bin["1.1.0"]) {
		t.Fatal("wrong version moved")
	}
}

func TestLeftoversAFolderWithAnotherWorkersFolderInside(t *testing.T) {
	r := newLeftRig(t)
	a := r.job("hwaaa1", "a")
	b := r.job("hwaaa2", "a/b")
	r.back("hwaaa2", b)
	r.back("hwaaa1", a)
	r.kept(a, "another worker's folder is inside")
	if r.list().at(b) == nil {
		t.Fatal(r.list().why(b))
	}
}

func TestLeftoversAnotherKriyaHostUsesTheFolder(t *testing.T) {
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	r.back("hwaaa1", p)
	mine := os.Getenv("KRIYA_HOST_HOME")
	t.Setenv("KRIYA_HOST_HOME", filepath.Join(home(), ".kriya-host-second"))
	if err := makeJobFolder(r.c, "hwzzz1", p); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KRIYA_HOST_HOME", mine)
	r.kept(p, "another Kriya")
}

func TestLeftoversRefuseOutsideTheTempDirInTests(t *testing.T) {
	if err := leftTestOK("/home/someone/kriya-jobs/x"); err == nil {
		t.Fatal("a test could delete a real folder")
	}
}

func TestLeftoversTheTrashIsNoJobFolder(t *testing.T) {
	r := newLeftRig(t)
	if err := makeJobFolder(r.c, "hwaaa1", filepath.Join(r.c.Root, trashName, "x")); err == nil {
		t.Fatal("a worker may not work in the trash")
	}
}

// The Disk line says how many links stayed behind: a copy never takes them along.
func TestLeftoversSaysLinksNotCopied(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("making a link needs a right there")
	}
	r := newLeftRig(t)
	p := r.job("hwaaa1", "a")
	r.back("hwaaa1", p)
	if it := r.list().at(p); it == nil || strings.Contains(it.Why, "link") {
		t.Fatalf("without links: %+v", it)
	}
	for i, want := range []string{" One link in it was not copied back.", " 2 links in it were not copied back."} {
		if err := os.Symlink("nowhere", filepath.Join(p, fmt.Sprintf("link%d", i))); err != nil {
			t.Fatal(err)
		}
		r.back("hwaaa1", p)
		if it := r.list().at(p); it == nil || !strings.HasSuffix(it.Why, want) {
			t.Fatalf("%d: %+v", i, it)
		}
	}
}
