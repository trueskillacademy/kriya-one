package main

// 0.4.15 (JAIL3e): "How it was done" and the Transcript for host workers. Kriya One reads a host worker's Claude Code
// session (its .jsonl) through worker.transcript, paged and capped, and nothing else on this machine:
//   - prepare records the job's session (its id, folder, and whether Claude Code runs on a model endpoint) in
//     <kriya-host home>/sessions/<job>.json, outside the job's state folder (which the job can write). It records a
//     session only when that session is new or is the one already recorded: a session the machine's owner already
//     has (their own Claude Code's) is never adopted.
//   - worker.transcript takes only the job id: the path is rebuilt from the record (the folder inside the job root,
//     the session id a UUID) under ~/.claude/projects (or the job's own claude-local for an endpoint job), and must be
//     exactly that: a plain file, one link, no symlink on the way below the config folder.
//   - Another Kriya One on this machine has its own Kriya Host (its own home: joinInstance), so its jobs are not here.
// Only Kriya One calls it, over this machine's connection (dispatch); no command of kriya-host runs it.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
)

// hostProto: what this Kriya Host speaks beyond the calls of 0.4.14 (sent in its hello). 2: worker.transcript.
const hostProto = 2

const (
	transcriptPage    = 1 << 20 // a page by default
	transcriptMaxPage = 2 << 20 // at most (under the connection's message limit once JSON-escaped)
)

var reSid = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

type sessionRecord struct {
	SessionID string `json:"sessionId"`
	Folder    string `json:"folder"`
	Endpoint  bool   `json:"endpoint,omitempty"`
}

func sessionRecordPath(job string) string { return filepath.Join(baseDir(), "sessions", job+".json") }

func readSessionRecord(job string) (*sessionRecord, error) {
	p := sessionRecordPath(job)
	st, err := os.Lstat(p)
	if err != nil {
		return nil, fmt.Errorf("no session recorded for %s on this Kriya Host (it isn't one of this Kriya One's workers here, or it started before Kriya Host was updated)", job)
	}
	if !st.Mode().IsRegular() {
		return nil, fmt.Errorf("the session record of %s is not a plain file", job)
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return nil, err
	}
	var r sessionRecord
	if err := json.Unmarshal(b, &r); err != nil {
		return nil, fmt.Errorf("the session record of %s is unreadable", job)
	}
	return &r, nil
}

// sessionConfigDir: the Claude Code config folder the job's session is in.
func sessionConfigDir(job string, endpoint bool) string {
	if endpoint {
		return filepath.Join(stateRoot(), job, "claude-local")
	}
	return filepath.Join(home(), ".claude")
}

// recordSession (prepare): the job's session, unless that would adopt a session that already exists and isn't the one
// recorded for this job.
func recordSession(job, folder, sid string, endpoint bool) {
	rec := sessionRecord{SessionID: sid, Folder: folder, Endpoint: endpoint}
	if old, err := readSessionRecord(job); err == nil && *old == rec {
		return
	}
	if _, err := os.Lstat(transcriptIn(sessionConfigDir(job, endpoint), folder, sid)); err == nil {
		return
	}
	dir := filepath.Dir(sessionRecordPath(job))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	b, _ := json.Marshal(rec)
	tmp := sessionRecordPath(job) + ".tmp"
	if os.WriteFile(tmp, b, 0o600) == nil {
		_ = os.Rename(tmp, sessionRecordPath(job))
	}
}

// sessionFile: the job's transcript path, checked; "" when it has none yet.
func sessionFile(c *Config, job string) (string, *sessionRecord, error) {
	r, err := readSessionRecord(job)
	if err != nil {
		return "", nil, err
	}
	if !reSid.MatchString(r.SessionID) {
		return "", nil, errors.New("the recorded session id is not a session id")
	}
	folder, err := inRoot(c, r.Folder)
	if err != nil {
		return "", nil, fmt.Errorf("the recorded folder: %v", err)
	}
	cfg := sessionConfigDir(job, r.Endpoint)
	p := transcriptIn(cfg, folder, r.SessionID)
	st, err := os.Lstat(p)
	if errors.Is(err, os.ErrNotExist) {
		// Nothing yet, unless something on the way is a link (checked when there is a file).
		return "", r, nil
	}
	if err != nil {
		return "", nil, err
	}
	if !st.Mode().IsRegular() {
		return "", nil, errors.New("the session file is not a plain file")
	}
	if links(st) > 1 {
		return "", nil, errors.New("the session file has other names (a hard link)")
	}
	realCfg, err := filepath.EvalSymlinks(cfg)
	if err != nil {
		return "", nil, err
	}
	if r.Endpoint {
		// The job's own config folder: no link anywhere from the jobs' root down.
		rs, err := filepath.EvalSymlinks(stateRoot())
		if err != nil || realCfg != filepath.Join(rs, job, "claude-local") {
			return "", nil, errors.New("the job's Claude Code folder leads elsewhere (symlink)")
		}
	}
	rp, err := filepath.EvalSymlinks(p)
	if err != nil {
		return "", nil, err
	}
	if rp != filepath.Join(realCfg, "projects", filepath.Base(filepath.Dir(p)), filepath.Base(p)) {
		return "", nil, errors.New("the session file leads outside the job's session (symlink)")
	}
	return p, r, nil
}

func opWorkerTranscript(c *Config, a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	p, r, err := sessionFile(c, job)
	if err != nil {
		return nil, err
	}
	var off int64
	if n, ok := a["offset"].(float64); ok && n > 0 {
		off = int64(n)
	}
	max := transcriptPage
	if n, ok := a["max"].(float64); ok && n >= 1 {
		max = int(min(n, transcriptMaxPage))
	}
	out := map[string]any{"sessionId": r.SessionID, "exists": p != "", "size": 0, "offset": off, "next": off, "eof": true, "data": "", "skipped": 0}
	if p == "" {
		return out, nil
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	// The file opened is the one checked (not swapped for a link in between).
	if fs, err := f.Stat(); err != nil || !fs.Mode().IsRegular() {
		return nil, errors.New("the session file changed while it was read")
	} else if ls, err := os.Lstat(p); err != nil || !os.SameFile(fs, ls) {
		return nil, errors.New("the session file changed while it was read")
	} else {
		out["size"] = fs.Size()
		if off > fs.Size() {
			off = fs.Size()
			out["offset"], out["next"] = off, off
		}
	}
	size := out["size"].(int64)
	buf := make([]byte, max)
	n, err := f.ReadAt(buf, off)
	if err != nil && err != io.EOF {
		return nil, err
	}
	buf = buf[:n]
	end := lastNewline(buf)
	switch {
	case end >= 0:
		out["data"] = string(buf[:end+1])
		out["next"] = off + int64(end+1)
	case n == max:
		// One line longer than a page (an image, a huge output): skipped whole.
		next, ok := skipLine(f, off+int64(n))
		if !ok {
			out["next"] = off // its end isn't written yet
			break
		}
		out["next"], out["skipped"] = next, 1
	}
	out["eof"] = out["next"].(int64) >= size
	return out, nil
}

func lastNewline(b []byte) int {
	for i := len(b) - 1; i >= 0; i-- {
		if b[i] == '\n' {
			return i
		}
	}
	return -1
}

// skipLine: the offset after the next newline from `from`, if there is one.
func skipLine(f *os.File, from int64) (int64, bool) {
	buf := make([]byte, 64<<10)
	for {
		n, err := f.ReadAt(buf, from)
		for i := 0; i < n; i++ {
			if buf[i] == '\n' {
				return from + int64(i) + 1, true
			}
		}
		from += int64(n)
		if err != nil || n == 0 {
			return 0, false
		}
	}
}
