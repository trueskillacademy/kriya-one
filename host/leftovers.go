package main

// HY1 · Cleaning up what old workers left on this machine (op `leftovers`; Settings → System → Disk in Kriya One).
//
// Nothing is deleted by itself. `list` says what is left over, with its size, age and why, and what is kept and why.
// `remove` takes exactly the lines the owner approved, each with the fingerprint it had in that list; everything is
// checked again, the folder is moved to a trash folder on the same disk, and looked at once more there: anything that
// changed on the way is put back. After 7 days (or by the owner's click) it is deleted for good; until then `restore`.
//
// What may be offered:
//   - folder: a job folder this Kriya Host made itself. It writes that down when it makes one (folders/<id>.json, with
//     the folder's identity on the disk); a folder that was there before a worker used it is never offered.
//   - state: a job's state folder in this Kriya Host's own jobs/.
//   - engine: a version of a harness it installed that a newer one replaced. download: an install that was cut off.
// Never: anything of a worker that runs or can still be continued (Kriya One says which; a job that runs here is kept
// whatever it says), a folder not copied back whole or changed since, git work that is not committed and pushed, a folder
// a program works in, with another disk mounted in it, or not readable to the end. Links are never followed: a link in
// a folder goes with it, what it points at stays. If something can't be judged, it is kept.

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	trashName    = ".kriya-trash"
	trashDays    = 7
	leftMinAge   = 24 * time.Hour      // younger than this: kept
	leftLostAge  = 14 * 24 * time.Hour // a job Kriya One doesn't list any more
	leftWalkTime = 4 * time.Minute     // one folder that takes longer to read is kept
	leftMax      = 300                 // lines in one answer
	copySlack    = 20 * time.Millisecond
)

// Replaced in tests: the clock, and what happens just before and after a folder is moved.
var (
	leftNow    = time.Now
	leftBefore = func() {}
	leftMoved  = func(string) {}
)

type leftItem struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"` // folder | state | engine | download
	Path     string `json:"path"`
	Name     string `json:"name,omitempty"` // the worker's
	Bytes    int64  `json:"bytes"`
	Files    int    `json:"files"`
	LastUsed string `json:"lastUsed,omitempty"`
	Why      string `json:"why"`
	Print    string `json:"print,omitempty"`
}

type leftResult struct {
	ID    string `json:"id"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// leftGone: one folder in the trash. Its record is in this Kriya Host's own folder, never beside the data.
type leftGone struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Path  string `json:"path"`
	Name  string `json:"name,omitempty"`
	Bytes int64  `json:"bytes"`
	At    string `json:"at"`
	Until string `json:"until"`
	Disk  string `json:"disk"` // root | home: which trash folder
	Dir   string `json:"dir"`  // its identity on the disk
}

type leftWorker struct{ Job, Name, Folder, State, EndedAt string }

// ---------------------------------------------------------------- the folders Kriya Host made

type folderRecord struct {
	Folder string   `json:"folder"`
	Dir    string   `json:"dir"` // its identity on the disk (fileID)
	Jobs   []string `json:"jobs"`
	UsedAt string   `json:"usedAt"`
	// CopiedAt: the last whole copy back to Kriya One began then; "" when there was none since a job last started in it.
	CopiedAt string `json:"copiedAt,omitempty"`
	// NotCopied: how many links (and devices) that copy left out (tarsync.go skippedHere).
	NotCopied int `json:"notCopied,omitempty"`
}

// foldersMu: a job starting in a folder, and a folder being moved to the trash, never at the same time.
var foldersMu sync.Mutex

func foldersDir() string { return filepath.Join(baseDir(), "folders") }
func leftID(kind, p string) string {
	s := sha256.Sum256([]byte(p))
	return kind + "-" + hex.EncodeToString(s[:8])
}
func folderRecordPath(folder string) string {
	return filepath.Join(foldersDir(), leftID("folder", folder)+".json")
}

func readFolderRecord(p string) *folderRecord {
	b, err := os.ReadFile(p)
	if err != nil {
		return nil
	}
	var r folderRecord
	if json.Unmarshal(b, &r) != nil || r.Folder == "" || r.Dir == "" || folderRecordPath(r.Folder) != filepath.Join(foldersDir(), filepath.Base(p)) {
		return nil
	}
	return &r
}

func (r *folderRecord) save() {
	if os.MkdirAll(foldersDir(), 0o700) == nil {
		_ = writeJSONFile(folderRecordPath(r.Folder), r)
	}
}

func stamp(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }
func parseStamp(s string) time.Time {
	t, _ := time.Parse(time.RFC3339Nano, s)
	return t
}

// makeJobFolder: the folder a job works in, made if it isn't there; written down when this Kriya Host made it.
func makeJobFolder(c *Config, job, folder string) error {
	foldersMu.Lock()
	defer foldersMu.Unlock()
	if within(folder, filepath.Join(filepath.Clean(c.Root), trashName)) {
		return fmt.Errorf("%s is Kriya's trash folder: a job can't work there", folder)
	}
	if strings.HasPrefix(job, "hwupd") { // Kriya Host's own update (hostupdate.ts)
		return os.MkdirAll(folder, 0o755)
	}
	folder = filepath.Clean(folder)
	rec := readFolderRecord(folderRecordPath(folder))
	_, err := os.Lstat(folder)
	made := os.IsNotExist(err)
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return err
	}
	st, err := os.Lstat(folder)
	if err != nil || !st.IsDir() {
		return nil // a link the user made inside the root (inRoot looked at it): not Kriya's
	}
	id := fileID(folder, st)
	if made {
		rec = &folderRecord{Folder: folder, Dir: id}
	} else if rec == nil || rec.Dir != id {
		// Not made here. A second Kriya Host's folder: it sees by this that others use it (usedElsewhere).
		noteUse(folder, job)
		return nil
	}
	known := false
	for _, j := range rec.Jobs {
		known = known || j == job
	}
	if !known {
		rec.Jobs = append(rec.Jobs, job)
	}
	rec.UsedAt, rec.CopiedAt = stamp(time.Now()), ""
	rec.save()
	return nil
}

// noteUse: jobs of this Kriya Host in folders it did not make: another Kriya Host on this machine keeps those.
func noteUse(folder, job string) {
	p := filepath.Join(foldersDir(), "used.json")
	used := map[string]string{}
	if b, err := os.ReadFile(p); err == nil {
		_ = json.Unmarshal(b, &used)
	}
	used[folder] = job
	if os.MkdirAll(foldersDir(), 0o700) == nil {
		_ = writeJSONFile(p, used)
	}
}

// usedElsewhere: another Kriya Host of this user had a worker in this folder, in it or around it.
func usedElsewhere(folder string) bool {
	bases, _ := filepath.Glob(filepath.Join(home(), ".kriya-host*"))
	for _, b := range bases {
		if samePath(b, baseDir()) {
			continue
		}
		files, _ := filepath.Glob(filepath.Join(b, "folders", "*.json"))
		for _, f := range files {
			raw, err := os.ReadFile(f)
			if err != nil {
				return true
			}
			if filepath.Base(f) == "used.json" {
				used := map[string]string{}
				if json.Unmarshal(raw, &used) != nil {
					return true
				}
				for p := range used {
					if overlap(p, folder) {
						return true
					}
				}
				continue
			}
			var r folderRecord
			if json.Unmarshal(raw, &r) != nil || overlap(r.Folder, folder) {
				return true
			}
		}
	}
	return false
}

func overlap(a, b string) bool { return a != "" && b != "" && (within(a, b) || within(b, a)) }

// copiedBack: the whole folder went back to Kriya One; the copy began at `began`.
func copiedBack(folder string, began time.Time, res map[string]any) {
	foldersMu.Lock()
	defer foldersMu.Unlock()
	rec := readFolderRecord(folderRecordPath(filepath.Clean(folder)))
	if rec == nil {
		return
	}
	skipped, ok := res["skipped"].([]any)
	if res["ok"] == true && ok && len(skipped) == 0 && parseStamp(rec.UsedAt).Before(began) {
		rec.CopiedAt = stamp(began)
		rec.NotCopied, _ = res["skippedHere"].(int)
	} else {
		rec.CopiedAt, rec.NotCopied = "", 0
	}
	rec.save()
}

// ---------------------------------------------------------------- reading a folder

type survey struct {
	bytes   int64
	files   int
	newest  time.Time // the last change of anything in it
	print   string
	gitDirs []string // git repositories (.git, bare ones, submodules'): HEAD, objects, refs
	trees   []string // folders with a .git (a folder, or a file: a worktree or submodule)
	other   string   // a repository of another kind
	mounted bool
}

// surveyDir reads everything at p, never following a link. An error: it could not be read to the end.
func surveyDir(p string) (*survey, error) {
	top, err := os.Lstat(p)
	if err != nil {
		return nil, err
	}
	if !top.IsDir() || isLinkMode(top.Mode()) {
		return nil, errors.New("not a plain folder")
	}
	s := &survey{newest: top.ModTime()}
	h := sha256.New()
	fmt.Fprintf(h, "%s %d\n", fileID(p, top), top.ModTime().UnixNano())
	for _, m := range mountPoints() {
		if m != p && within(m, p) {
			s.mounted = true
		}
	}
	end := time.Now().Add(leftWalkTime)
	var walk func(dir, rel string) error
	walk = func(dir, rel string) error {
		if time.Now().After(end) {
			return errors.New("it is too large to check")
		}
		ents, err := os.ReadDir(dir)
		if err != nil {
			return err
		}
		has := map[string]bool{}
		for _, e := range ents {
			n := e.Name()
			q, r := filepath.Join(dir, n), rel+"/"+n
			st, err := os.Lstat(q)
			if err != nil {
				return err
			}
			ch := changedAt(st)
			if ch.Nanosecond() == 0 {
				ch = ch.Add(2 * time.Second) // a disk that keeps whole seconds (or two)
			}
			if ch.After(s.newest) {
				s.newest = ch
			}
			fmt.Fprintf(h, "%q %v %d %d %d\n", r, st.Mode(), st.Size(), st.ModTime().UnixNano(), changedAt(st).UnixNano())
			if isLinkMode(st.Mode()) {
				if n == ".git" {
					s.other = "a linked .git"
				}
				continue
			}
			if n == ".git" {
				s.trees = append(s.trees, dir)
			}
			if !st.IsDir() {
				s.files++
				if st.Mode().IsRegular() {
					s.bytes += st.Size()
				}
				has[n] = true
				continue
			}
			switch n {
			case ".hg", ".svn", ".jj", ".bzr":
				s.other = n
			}
			has[n+"/"] = true
			if deviceOf(st) != deviceOf(top) {
				s.mounted = true
				continue
			}
			if err := walk(q, r); err != nil {
				return err
			}
		}
		if has["HEAD"] && has["objects/"] && has["refs/"] {
			s.gitDirs = append(s.gitDirs, dir)
		}
		return nil
	}
	if err := walk(p, ""); err != nil {
		return nil, err
	}
	s.print = hex.EncodeToString(h.Sum(nil))
	return s, nil
}

var reOctal = regexp.MustCompile(`\\[0-7]{3}`)

// mountPoints: where disks and folders are mounted (Linux; elsewhere the disk's number tells).
var mountPoints = func() []string {
	if runtime.GOOS != "linux" {
		return nil
	}
	b, _ := os.ReadFile("/proc/self/mountinfo")
	var out []string
	for _, l := range strings.Split(string(b), "\n") {
		if f := strings.Fields(l); len(f) > 4 {
			out = append(out, reOctal.ReplaceAllStringFunc(f[4], func(o string) string {
				return string([]byte{(o[1]-'0')<<6 | (o[2]-'0')<<3 | (o[3] - '0')})
			}))
		}
	}
	return out
}

// openPaths: the folders and files this user's programs work in or have open now; false when that can't be told.
// Windows: it refuses to move a folder that is in use.
func openPaths() ([]string, bool) {
	switch runtime.GOOS {
	case "linux":
		procs, err := os.ReadDir("/proc")
		if err != nil {
			return nil, false
		}
		var out []string
		for _, p := range procs {
			if p.Name()[0] < '0' || p.Name()[0] > '9' || p.Name() == fmt.Sprint(os.Getpid()) {
				continue
			}
			d := filepath.Join("/proc", p.Name())
			for _, l := range []string{"cwd", "exe"} {
				if t, err := os.Readlink(filepath.Join(d, l)); err == nil {
					out = append(out, strings.TrimSuffix(t, " (deleted)"))
				}
			}
			fds, _ := os.ReadDir(filepath.Join(d, "fd"))
			for _, f := range fds {
				if t, err := os.Readlink(filepath.Join(d, "fd", f.Name())); err == nil && strings.HasPrefix(t, "/") {
					out = append(out, t)
				}
			}
		}
		return out, true
	case "darwin":
		r := run(60*time.Second, "", "/usr/sbin/lsof", "-nP", "-w", "-u", fmt.Sprint(os.Getuid()), "-Fn")
		var out []string
		for _, l := range strings.Split(r.Stdout, "\n") {
			if strings.HasPrefix(l, "n/") {
				out = append(out, l[1:])
			}
		}
		return out, len(out) > 0
	}
	return nil, true
}

// ---------------------------------------------------------------- git

// The settings a repository may have for git to be asked about it: none of these runs a program. A worker could have
// written any others (core.fsmonitor, filter.*.clean, include.path …), and this program is not in the guard.
var reGitKey = regexp.MustCompile(`^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|longpaths|worktree|sparsecheckout|sparsecheckoutcone|abbrev|quotepath)|remote\..*\.(url|pushurl|fetch|push|tagopt|prune|mirror|promisor|partialclonefilter|skipdefaultupdate|skipfetchall)|branch\..*\.(remote|merge|pushremote|rebase|description|vscode-merge-base|gh-merge-base|github-pr-owner-number)|submodule\..*|user\.(name|email|signingkey)|extensions\.[a-z]+|init\.defaultbranch|pull\.(rebase|ff)|push\.(default|autosetupremote|followtags)|fetch\.[a-z]+|gc\.[a-z]+|maintenance\.[a-z]+|index\.[a-z]+|feature\.[a-z]+|pack\.[a-z]+|advice\.[a-z]+|color\.[a-z.]+|merge\.conflictstyle|rebase\.[a-z]+|commit\.gpgsign|tag\.gpgsign|lfs\..*)$`)

func gitRun(args ...string) res {
	env := append(cleanEnv(), "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0", "GIT_NO_LAZY_FETCH=1", "GIT_NO_REPLACE_OBJECTS=1", "GIT_PAGER=cat")
	return runEnv(3*time.Minute, env, "", "git", args...)
}

const gitUnread = "it holds a git repository that Kriya can't read"

// gitSafe: "" when git may be asked about this repository.
func gitSafe(gitDir string) string {
	files := []string{filepath.Join(gitDir, "config"), filepath.Join(gitDir, "config.worktree")}
	more, _ := filepath.Glob(filepath.Join(gitDir, "worktrees", "*", "config.worktree"))
	for i, f := range append(files, more...) {
		st, err := os.Lstat(f)
		if os.IsNotExist(err) && i > 0 {
			continue
		}
		if err != nil || !st.Mode().IsRegular() {
			return gitUnread
		}
		r := gitRun("config", "--file", f, "--no-includes", "--name-only", "--null", "--list")
		if r.Code != 0 {
			return gitUnread
		}
		for _, k := range strings.Split(strings.TrimRight(r.Stdout, "\x00"), "\x00") {
			if k != "" && !reGitKey.MatchString(strings.ToLower(k)) {
				return "a git repository in it has git settings of its own (" + hLine(k, 60) + "), so Kriya doesn't ask git about it"
			}
		}
	}
	return ""
}

// gitKeep: why the git work in the folder keeps it; "" when all of it is committed and pushed (or there is none).
func gitKeep(p string, s *survey) string {
	if s.other != "" {
		return "it holds a repository Kriya can't check (" + s.other + ")"
	}
	if len(s.gitDirs)+len(s.trees) == 0 {
		return ""
	}
	if _, err := exec.LookPath("git"); err != nil {
		return "it holds a git repository, and git isn't installed here to check it"
	}
	unpushed := func(gd string, refs ...string) string {
		if gitRun("--git-dir="+gd, "rev-parse", "-q", "--verify", "HEAD^{commit}").Code == 0 {
			refs = append(refs, "HEAD")
		} else if h := gitRun("--git-dir="+gd, "symbolic-ref", "-q", "HEAD"); h.Code != 0 {
			return gitUnread
		}
		if len(refs) == 0 {
			return ""
		}
		r := gitRun(append(append([]string{"--git-dir=" + gd, "rev-list", "--max-count=1"}, refs...), "--not", "--remotes")...)
		if r.Code != 0 {
			return gitUnread
		}
		if strings.TrimSpace(r.Stdout) != "" {
			return "it has git commits that are not pushed"
		}
		return ""
	}
	for _, gd := range s.gitDirs {
		if why := gitSafe(gd); why != "" {
			return why
		}
		if gitRun("--git-dir="+gd, "rev-parse", "-q", "--verify", "refs/stash").Code == 0 {
			return "it has git changes in a stash"
		}
		if why := unpushed(gd, "--branches", "--tags"); why != "" {
			return why
		}
		wts, _ := filepath.Glob(filepath.Join(gd, "worktrees", "*", "gitdir"))
		for _, w := range wts {
			b, err := os.ReadFile(w)
			t := strings.TrimSpace(string(b))
			if err != nil {
				return gitUnread
			}
			if !filepath.IsAbs(t) {
				t = filepath.Join(filepath.Dir(w), t)
			}
			if _, err := os.Lstat(t); err == nil && !within(filepath.Clean(t), p) {
				return "a git worktree somewhere else belongs to a repository in it"
			}
		}
	}
	for _, tree := range s.trees {
		gd := filepath.Join(tree, ".git")
		if st, err := os.Lstat(gd); err != nil {
			return gitUnread
		} else if !st.IsDir() {
			// A worktree or a submodule: ".git" names the repository's folder; its settings are in the common one.
			b, err := os.ReadFile(gd)
			t, ok := strings.CutPrefix(strings.TrimSpace(string(b)), "gitdir: ")
			if err != nil || !ok {
				return gitUnread
			}
			if !filepath.IsAbs(t) {
				t = filepath.Join(tree, t)
			}
			gd = filepath.Clean(t)
			common := gd
			if b, err := os.ReadFile(filepath.Join(gd, "commondir")); err == nil {
				if common = strings.TrimSpace(string(b)); !filepath.IsAbs(common) {
					common = filepath.Join(gd, common)
				}
			}
			if why := gitSafe(filepath.Clean(common)); why != "" {
				return why
			}
			if why := unpushed(gd); why != "" {
				return why
			}
		} else if why := gitSafe(gd); why != "" {
			return why
		}
		at := []string{"-C", tree, "--git-dir=" + gd, "--work-tree=" + tree}
		r := gitRun(append(at, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=dirty")...)
		if r.Code != 0 {
			return gitUnread
		}
		dirty := strings.TrimSpace(r.Stdout) != ""
		// Files git was told not to look at.
		f := gitRun(append(at, "ls-files", "-v", "-z")...)
		if f.Code != 0 {
			return gitUnread
		}
		for _, l := range strings.Split(f.Stdout, "\x00") {
			if len(l) > 2 && l[0] >= 'a' && l[0] <= 'z' {
				dirty = true
			} else if len(l) > 2 && l[0] == 'S' {
				if _, err := os.Lstat(filepath.Join(tree, l[2:])); err == nil {
					dirty = true
				}
			}
		}
		if dirty {
			return "it has git changes that are not committed"
		}
	}
	return ""
}

// ---------------------------------------------------------------- what is left over

// leftView: what is known when a list is made or a line of it is moved.
type leftView struct {
	c       *Config
	workers []leftWorker
	live    map[string]bool // jobs that run here
	open    []string
	openOK  bool
}

func leftWorkers(a map[string]any) ([]leftWorker, error) {
	raw, ok := a["workers"].([]any)
	if !ok {
		return nil, errors.New("the list of workers is missing")
	}
	out := []leftWorker{}
	for _, x := range raw {
		m, _ := x.(map[string]any)
		w := leftWorker{Job: sArg(m, "job"), Name: hLine(sArg(m, "name"), 80), State: sArg(m, "state"), EndedAt: sArg(m, "endedAt")}
		if f := sArg(m, "folder"); f != "" {
			w.Folder = filepath.Clean(filepath.FromSlash(f))
		}
		if !reJob.MatchString(w.Job) {
			return nil, fmt.Errorf("bad job id %q", w.Job)
		}
		out = append(out, w)
	}
	return out, nil
}

// jobRuns: a supervisor or a tmux session of this job is there.
func jobRuns(job string) bool {
	if jobAlive(job) {
		return true
	}
	if c, err := readCtl(job); err == nil && pidRunning(c.Pid) {
		if _, err := os.Stat(filepath.Join(jobDir(job), "exit.json")); err != nil {
			return true // it runs and doesn't answer
		}
	}
	return !usesJobd() && hasTmux() && tmux("", "has-session", "-t", "=upa-hw-"+job).Code == 0
}

func newLeftView(c *Config, ws []leftWorker) *leftView {
	v := &leftView{c: c, workers: ws, live: map[string]bool{}}
	ents, _ := os.ReadDir(stateRoot())
	for _, e := range ents {
		if reJob.MatchString(e.Name()) && jobRuns(e.Name()) {
			v.live[e.Name()] = true
		}
	}
	v.open, v.openOK = openPaths()
	return v
}

func (w leftWorker) keep() string {
	who := "its worker"
	if w.Name != "" {
		who = "the worker " + w.Name
	}
	switch w.State {
	case "ended":
		return ""
	case "resumable":
		return who + " can still be continued"
	case "due":
		return "the report of " + who + " has not been delivered yet"
	case "nocopy":
		return "Kriya's copy is no longer in the shared folder"
	}
	return who + " is running"
}

// jobKeep: why something of these jobs is kept; the newest end of them that Kriya One knows.
func (v *leftView) jobKeep(jobs []string) (why, name string, ended time.Time) {
	for _, j := range jobs {
		if v.live[j] {
			return "its worker is running", name, ended
		}
		known := false
		for _, w := range v.workers {
			if w.Job != j {
				continue
			}
			known, name = true, w.Name
			if k := w.keep(); k != "" {
				return k, name, ended
			}
			if t := parseStamp(w.EndedAt); t.After(ended) {
				ended = t
			}
		}
		if !known && !strings.HasPrefix(j, "hwupd") {
			why = "lost"
		}
	}
	return why, name, ended
}

// finish: the checks every kind has: its age, a program in it, mounts, git; then its size and fingerprint.
func (v *leftView) finish(it *leftItem, used time.Time, lost bool, more func(s *survey) string) (kept bool) {
	keep := func(why string) bool { it.Why = why; return true }
	s, err := surveyDir(it.Path)
	if err != nil {
		return keep("Kriya can't read all of it (" + hLine(err.Error(), 120) + ")")
	}
	it.Bytes, it.Files = s.bytes, s.files
	if s.newest.After(used) {
		used = s.newest
	}
	it.LastUsed = used.UTC().Format(time.RFC3339)
	if s.mounted {
		return keep("another disk or folder is mounted in it")
	}
	age := leftNow().Sub(used)
	if lost && age < leftLostAge {
		return keep("this Kriya One doesn't know this worker: it is offered two weeks after its last use")
	}
	if age < leftMinAge {
		return keep("it was used less than a day ago")
	}
	if !v.openOK {
		return keep("Kriya can't tell whether a program is using it")
	}
	real, err := filepath.EvalSymlinks(it.Path)
	if err != nil {
		return keep("Kriya can't read all of it")
	}
	for _, o := range v.open {
		if within(o, it.Path) || within(o, real) {
			return keep("a program is still using it")
		}
	}
	if more != nil {
		if why := more(s); why != "" {
			return keep(why)
		}
	}
	if why := gitKeep(it.Path, s); why != "" {
		return keep(why)
	}
	it.Print = s.print
	return false
}

// plainUnder: p is inside base, and every folder from base down to it is a real one, no link or junction.
func plainUnder(p, base string) bool {
	if p != filepath.Clean(p) || p == base || !within(p, base) {
		return false
	}
	for q := p; q != base; q = filepath.Dir(q) {
		if st, err := os.Lstat(q); err != nil || !st.IsDir() || isLinkMode(st.Mode()) {
			return false
		}
		if q == filepath.Dir(q) {
			return false
		}
	}
	return true
}

func (v *leftView) root() string { return filepath.Clean(v.c.Root) }

// folder: a job folder, by its record.
func (v *leftView) folder(p string) (leftItem, bool) {
	it := leftItem{ID: leftID("folder", p), Kind: "folder", Path: p}
	keep := func(why string) (leftItem, bool) { it.Why = why; return it, true }
	if !plainUnder(p, v.root()) || within(p, filepath.Join(v.root(), trashName)) {
		return keep("it is not a plain folder inside the job folder of this machine")
	}
	st, err := os.Lstat(p)
	rec := readFolderRecord(folderRecordPath(p))
	if err != nil || rec == nil || rec.Folder != p || rec.Dir == "" || rec.Dir != fileID(p, st) {
		return keep("there is no record that Kriya made it")
	}
	for _, w := range v.workers {
		if overlap(w.Folder, p) {
			if why := w.keep(); why != "" {
				return keep(why)
			}
		}
	}
	recs, _ := filepath.Glob(filepath.Join(foldersDir(), "folder-*.json"))
	for _, f := range recs {
		o := readFolderRecord(f)
		if o == nil || o.Folder == p {
			continue
		}
		if within(o.Folder, p) && lexists(o.Folder) {
			return keep("another worker's folder is inside")
		}
		if overlap(o.Folder, p) {
			for _, j := range o.Jobs {
				if v.live[j] {
					return keep("a worker is running in a folder around it")
				}
			}
		}
	}
	why, name, ended := v.jobKeep(rec.Jobs)
	it.Name = name
	if why != "" && why != "lost" {
		return keep(why)
	}
	if usedElsewhere(p) {
		return keep("another Kriya on this machine has used it")
	}
	if rec.CopiedAt == "" {
		return keep("it was not copied back to Kriya whole")
	}
	used := parseStamp(rec.UsedAt)
	if ended.After(used) {
		used = ended
	}
	it.Why = "The worker has ended and its files were copied back to Kriya."
	if n := rec.NotCopied; n == 1 {
		it.Why += " One link in it was not copied back."
	} else if n > 1 {
		it.Why += fmt.Sprintf(" %d links in it were not copied back.", n)
	}
	kept := v.finish(&it, used, why == "lost", func(s *survey) string {
		if s.newest.After(parseStamp(rec.CopiedAt).Add(-copySlack)) {
			return "it changed since it was copied back to Kriya"
		}
		return ""
	})
	// A job that started in it meanwhile, or another copy, makes it another thing than the one approved.
	if !kept {
		it.Print = short(it.Print + rec.UsedAt + strings.Join(rec.Jobs, ","))
	}
	return it, kept
}

func short(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:16]) }

// lexists: something is at p, also a link that leads nowhere.
func lexists(p string) bool { _, err := os.Lstat(p); return err == nil }

// state: a job's state folder.
func (v *leftView) state(p string) (leftItem, bool) {
	it := leftItem{ID: leftID("state", p), Kind: "state", Path: p}
	job := filepath.Base(p)
	if p != jobDir(job) || !reJob.MatchString(job) || !plainUnder(p, stateRoot()) {
		it.Why = "it is not a worker's state folder"
		return it, true
	}
	why, name, ended := v.jobKeep([]string{job})
	it.Name = name
	if why != "" && why != "lost" {
		it.Why = why
		return it, true
	}
	it.Why = "Kriya's own notes and logs of a worker that has ended."
	kept := v.finish(&it, ended, why == "lost", nil)
	it.Print = short(it.Print)
	return it, kept
}

// busy: a worker or an install could be using the installed programs now.
func (v *leftView) busy() string {
	if len(v.live) > 0 {
		return "a worker is running on this machine"
	}
	for _, w := range v.workers {
		if w.State != "ended" && w.State != "resumable" {
			return "a worker is running on this machine"
		}
	}
	hState.Lock()
	defer hState.Unlock()
	for _, i := range hState.installs {
		if i.State == "running" {
			return "something is being installed"
		}
	}
	return ""
}

// engine: <harnesses>/<harness>/<version>, not the version in use.
func (v *leftView) engine(p string) (leftItem, bool) {
	it := leftItem{ID: leftID("engine", p), Kind: "engine", Path: p, Name: filepath.Base(filepath.Dir(p)) + " " + filepath.Base(p)}
	keep := func(why string) (leftItem, bool) { it.Why = why; return it, true }
	id := filepath.Base(filepath.Dir(p))
	pkg, ok := harnessPkgs[id]
	if !ok || p != filepath.Join(harnessPrefix(), id, filepath.Base(p)) || !reHarnessVersion.MatchString(filepath.Base(p)) || !plainUnder(p, harnessPrefix()) {
		return keep("it is not an engine Kriya installed")
	}
	raw, _ := readJSON(filepath.Join(harnessPrefix(), id, "installed.json"))
	m, _ := raw.(map[string]any)
	target := sArg(m, "target")
	if _, err := os.Stat(target); target == "" || err != nil {
		return keep("Kriya can't tell which version is in use")
	}
	for _, t := range []string{target, filepath.Join(harnessBinDir(), binName(pkg.Bin)), filepath.Join(home(), ".local", "bin", pkg.Bin)} {
		r, err := filepath.EvalSymlinks(t)
		if within(t, p) || (err == nil && samePathUnder(r, p)) {
			return keep("it is the version in use")
		}
		if b, err := os.ReadFile(t); err == nil && len(b) < 4096 && strings.Contains(string(b), p+string(filepath.Separator)) {
			return keep("it is the version in use") // a .cmd or script that starts it
		}
	}
	if why := v.busy(); why != "" {
		return keep(why)
	}
	it.Why = "An older version: a newer one is installed."
	kept := v.finish(&it, time.Time{}, false, nil)
	it.Print = short(it.Print)
	return it, kept
}

func samePathUnder(r, p string) bool {
	q, err := filepath.EvalSymlinks(p)
	return err == nil && within(r, q)
}

func (v *leftView) download(p string) (leftItem, bool) {
	it := leftItem{ID: leftID("download", p), Kind: "download", Path: p}
	if filepath.Dir(p) != harnessPrefix() || !strings.HasPrefix(filepath.Base(p), ".dl-") || !plainUnder(p, harnessPrefix()) {
		it.Why = "it is not a download of Kriya's"
		return it, true
	}
	if it.Why = v.busy(); it.Why != "" {
		return it, true
	}
	it.Why = "An install that was cut off."
	kept := v.finish(&it, time.Time{}, false, nil)
	it.Print = short(it.Print)
	return it, kept
}

// judge: one line, looked at now.
func (v *leftView) judge(kind, p string) (leftItem, bool) {
	switch kind {
	case "folder":
		return v.folder(p)
	case "state":
		return v.state(p)
	case "engine":
		return v.engine(p)
	case "download":
		return v.download(p)
	}
	return leftItem{Why: "unknown kind"}, true
}

func subdirs(dir string) []string {
	ents, _ := os.ReadDir(dir)
	var out []string
	for _, e := range ents {
		if e.IsDir() {
			out = append(out, filepath.Join(dir, e.Name()))
		}
	}
	return out
}

func leftoversList(c *Config, ws []leftWorker) map[string]any {
	v := newLeftView(c, ws)
	items, kept := []leftItem{}, []leftItem{}
	seen := map[string]bool{}
	add := func(kind, p string) {
		if seen[kind+p] {
			return
		}
		seen[kind+p] = true
		if it, k := v.judge(kind, p); k {
			it.Print = ""
			kept = append(kept, it)
		} else {
			items = append(items, it)
		}
	}
	recs, _ := filepath.Glob(filepath.Join(foldersDir(), "folder-*.json"))
	for _, f := range recs {
		if r := readFolderRecord(f); r != nil && lexists(r.Folder) {
			add("folder", r.Folder)
		}
	}
	for _, w := range ws {
		if w.Folder != "" && w.Folder != v.root() && within(w.Folder, v.root()) && lexists(w.Folder) {
			add("folder", w.Folder)
		}
	}
	for _, d := range subdirs(stateRoot()) {
		if reJob.MatchString(filepath.Base(d)) {
			add("state", d)
		}
	}
	for _, id := range harnessIDs {
		for _, d := range subdirs(filepath.Join(harnessPrefix(), id)) {
			if reHarnessVersion.MatchString(filepath.Base(d)) {
				add("engine", d)
			}
		}
	}
	for _, d := range subdirs(harnessPrefix()) {
		if strings.HasPrefix(filepath.Base(d), ".dl-") {
			add("download", d)
		}
	}
	big := func(l []leftItem) []leftItem {
		sort.SliceStable(l, func(i, j int) bool { return l[i].Bytes > l[j].Bytes })
		return l[:min(len(l), leftMax)]
	}
	return map[string]any{"items": big(items), "kept": big(kept), "trash": trashList(), "disk": disk(c.Root), "days": trashDays}
}

// ---------------------------------------------------------------- the trash

var reTrashID = regexp.MustCompile(`^[0-9a-f]{24}$`)

func trashRecords() string { return filepath.Join(baseDir(), "trash") }

// trashIn: the trash folder on the disk of that item: in the job root, or in Kriya Host's own folder.
func trashIn(c *Config, where string) string {
	if where == "root" {
		return filepath.Join(filepath.Clean(c.Root), trashName)
	}
	return filepath.Join(baseDir(), "trash", "files")
}

func readTrash(id string) *leftGone {
	if !reTrashID.MatchString(id) {
		return nil
	}
	b, err := os.ReadFile(filepath.Join(trashRecords(), id+".json"))
	var g leftGone
	if err != nil || json.Unmarshal(b, &g) != nil || g.ID != id || g.Dir == "" || (g.Disk != "root" && g.Disk != "home") {
		return nil
	}
	return &g
}

func trashList() []leftGone {
	out := []leftGone{}
	files, _ := filepath.Glob(filepath.Join(trashRecords(), "*.json"))
	for _, f := range files {
		if g := readTrash(strings.TrimSuffix(filepath.Base(f), ".json")); g != nil {
			out = append(out, *g)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At > out[j].At })
	return out[:min(len(out), leftMax)]
}

// leftTestOK: under `go test` nothing outside the temp folder is moved or deleted (as testConfigWriteOK).
func leftTestOK(p string) error {
	if testConfigWriteOK(p) != nil {
		return fmt.Errorf("go test: refusing to touch %s outside the temp folder", p)
	}
	return nil
}

// plainDir: d is a real folder of its own (made if it isn't there), not a link.
func plainDir(d string) error {
	if err := os.MkdirAll(filepath.Dir(d), 0o700); err != nil {
		return err
	}
	if err := os.Mkdir(d, 0o700); err != nil && !os.IsExist(err) {
		return err
	}
	st, err := os.Lstat(d)
	if err != nil {
		return err
	}
	if !st.IsDir() || isLinkMode(st.Mode()) {
		return fmt.Errorf("%s is not a plain folder", d)
	}
	return nil
}

const leftChanged = "it changed since you looked: look again"

// trashItem moves one approved line to the trash; an error says why it stays.
func trashItem(v *leftView, kind string, want leftItem) error {
	if want.Print == "" || want.ID != leftID(kind, want.Path) {
		return errors.New(leftChanged)
	}
	it, kept := v.judge(kind, want.Path)
	if kept {
		return errors.New(it.Why)
	}
	if it.Print != want.Print {
		return errors.New(leftChanged)
	}
	if err := leftTestOK(it.Path); err != nil {
		return err
	}
	before, err := surveyDir(it.Path)
	if err != nil {
		return errors.New(leftChanged)
	}
	st, err := os.Lstat(it.Path)
	if err != nil {
		return errors.New(leftChanged)
	}
	g := leftGone{Kind: kind, Path: it.Path, Name: it.Name, Bytes: it.Bytes, Disk: "home", Dir: fileID(it.Path, st)}
	base := baseDir()
	if kind == "folder" {
		g.Disk, base = "root", v.root()
	}
	raw := make([]byte, 12)
	if _, err := rand.Read(raw); err != nil || g.Dir == "" {
		return errors.New("Kriya can't tell which folder this is on its disk")
	}
	g.ID = hex.EncodeToString(raw)
	g.At, g.Until = leftNow().UTC().Format(time.RFC3339), leftNow().Add(trashDays*24*time.Hour).UTC().Format(time.RFC3339)
	noTrash := func(err error) error {
		return fmt.Errorf("it can't be moved to a trash folder on its disk, so it stays (%s)", hLine(err.Error(), 160))
	}

	foldersMu.Lock()
	defer foldersMu.Unlock()
	leftBefore()
	dir := trashIn(v.c, g.Disk)
	if err := plainDir(trashRecords()); err != nil {
		return noTrash(err)
	}
	if err := plainDir(dir); err != nil {
		return noTrash(err)
	}
	// Once more, now that no job can start: the same folder, no link on the way, nothing of its worker started.
	if st, err := os.Lstat(it.Path); err != nil || fileID(it.Path, st) != g.Dir || !plainUnder(it.Path, base) {
		return errors.New(leftChanged)
	}
	jobs := []string{}
	if kind == "folder" {
		rec := readFolderRecord(folderRecordPath(it.Path))
		if rec == nil || short(before.print+rec.UsedAt+strings.Join(rec.Jobs, ",")) != want.Print {
			return errors.New(leftChanged)
		}
		jobs = rec.Jobs
	} else if short(before.print) != want.Print {
		return errors.New(leftChanged)
	}
	if kind == "state" {
		jobs = []string{filepath.Base(it.Path)}
	}
	for _, j := range jobs {
		if jobRuns(j) {
			return errors.New("its worker is running")
		}
	}
	recPath := filepath.Join(trashRecords(), g.ID+".json")
	if err := writeJSONFile(recPath, g); err != nil {
		return noTrash(err)
	}
	dest := filepath.Join(dir, g.ID)
	if err := os.Rename(it.Path, dest); err != nil {
		_ = os.Remove(recPath)
		return noTrash(err)
	}
	leftMoved(dest)
	if after, err := surveyDir(dest); err != nil || after.print != before.print {
		if err := os.Rename(dest, it.Path); err != nil {
			return fmt.Errorf("it changed while it was moved; it is in the trash now, put it back from there (%s)", hLine(err.Error(), 120))
		}
		_ = os.Remove(recPath)
		return errors.New(leftChanged)
	}
	return nil
}

// trashed: the folder of a trash record, checked: exactly the one that was moved there.
func trashed(c *Config, g *leftGone) (string, error) {
	dir := trashIn(c, g.Disk)
	p := filepath.Join(dir, g.ID)
	if err := leftTestOK(p); err != nil {
		return "", err
	}
	if !plainUnder(p, filepath.Dir(dir)) {
		return "", errors.New("it is not in the trash any more")
	}
	if st, err := os.Lstat(p); err != nil || fileID(p, st) != g.Dir {
		return "", errors.New("something else is in its place in the trash")
	}
	return p, nil
}

func trashRestore(c *Config, id string) error {
	g := readTrash(id)
	if g == nil {
		return errors.New("it is not in the trash any more")
	}
	foldersMu.Lock()
	defer foldersMu.Unlock()
	p, err := trashed(c, g)
	if err != nil {
		return err
	}
	base := baseDir()
	if g.Disk == "root" {
		base = filepath.Clean(c.Root)
	}
	if lexists(g.Path) {
		return fmt.Errorf("there is something at that place now (%s)", g.Path)
	}
	up := filepath.Dir(g.Path)
	if !within(g.Path, base) || os.MkdirAll(up, 0o755) != nil || (up != base && !plainUnder(up, base)) {
		return fmt.Errorf("its place is not a plain folder any more (%s)", g.Path)
	}
	if err := os.Rename(p, g.Path); err != nil {
		return err
	}
	return os.Remove(filepath.Join(trashRecords(), id+".json"))
}

func trashPurge(c *Config, id string) error {
	g := readTrash(id)
	if g == nil {
		return errors.New("it is not in the trash any more")
	}
	foldersMu.Lock()
	defer foldersMu.Unlock()
	p, err := trashed(c, g)
	if err != nil {
		return err
	}
	s, err := surveyDir(p)
	if err != nil {
		return fmt.Errorf("Kriya can't read all of it (%s)", hLine(err.Error(), 120))
	}
	if s.mounted {
		return errors.New("another disk or folder is mounted in it")
	}
	if err := removeTree(p); err != nil {
		return err
	}
	if rec := readFolderRecord(folderRecordPath(g.Path)); rec != nil && rec.Dir == g.Dir {
		_ = os.Remove(folderRecordPath(g.Path))
	}
	return os.Remove(filepath.Join(trashRecords(), id+".json"))
}

// removeTree: os.RemoveAll (it removes a link, never what it points at), also through folders without write permission.
func removeTree(p string) error {
	if os.RemoveAll(p) == nil {
		return nil
	}
	_ = filepath.WalkDir(p, func(q string, e os.DirEntry, err error) error {
		if e != nil && e.IsDir() && !isLinkMode(e.Type()) {
			_ = os.Chmod(q, 0o700)
		}
		return nil
	})
	return os.RemoveAll(p)
}

// emptyOldTrash: what the owner approved more than 7 days ago is deleted for good.
func emptyOldTrash(c *Config) {
	for _, g := range trashList() {
		if t, err := time.Parse(time.RFC3339, g.Until); err == nil && leftNow().After(t) {
			if err := trashPurge(c, g.ID); err != nil {
				fmt.Fprintf(os.Stderr, "kriya-host: trash: %s stays: %v\n", g.ID, err)
			}
		}
	}
}

func trashKeeper(c *Config) {
	for {
		time.Sleep(time.Hour)
		emptyOldTrash(c)
	}
}

// ---------------------------------------------------------------- the call

// leftOne: one clean-up at a time.
var leftOne sync.Mutex

func opLeftovers(c *Config, a map[string]any) (any, error) {
	action := sArg(a, "action")
	var ws []leftWorker
	if action == "list" || action == "remove" {
		var err error
		if ws, err = leftWorkers(a); err != nil {
			return nil, err
		}
	}
	if !leftOne.TryLock() {
		return nil, errors.New("Kriya is looking at this machine's disk already: try again in a moment")
	}
	defer leftOne.Unlock()
	out := []leftResult{}
	done := func(id string, err error) {
		r := leftResult{ID: id, OK: err == nil}
		if err != nil {
			r.Error = err.Error()
		}
		out = append(out, r)
	}
	switch action {
	case "list":
		return leftoversList(c, ws), nil
	case "remove":
		items, _ := a["items"].([]any)
		if len(items) == 0 || len(items) > leftMax {
			return nil, errors.New("nothing was chosen")
		}
		v := newLeftView(c, ws)
		for _, x := range items {
			m, _ := x.(map[string]any)
			it := leftItem{ID: sArg(m, "id"), Path: sArg(m, "path"), Print: sArg(m, "print")}
			kind, _, _ := strings.Cut(it.ID, "-")
			done(it.ID, trashItem(v, kind, it))
		}
	case "restore", "purge":
		ids, _ := a["ids"].([]any)
		if len(ids) == 0 || len(ids) > leftMax {
			return nil, errors.New("nothing was chosen")
		}
		for _, x := range ids {
			id, _ := x.(string)
			if action == "restore" {
				done(id, trashRestore(c, id))
			} else {
				done(id, trashPurge(c, id))
			}
		}
	default:
		return nil, errors.New("action is list, remove, restore or purge")
	}
	return map[string]any{"results": out, "trash": trashList(), "disk": disk(c.Root)}, nil
}
