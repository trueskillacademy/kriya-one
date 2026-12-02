package main

// The desktop helper process (assets/desk_helper.py, embedded): started on the first desktop call, kept running (its
// RemoteDesktop session lives in it), started again if it dies. One request at a time, JSON lines with ids.
// KRIYA_HOST_DESK_HELPER: another command line for it (tests).

import (
	"bufio"
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

//go:embed assets/desk_helper.py
var deskHelperPy []byte

type helperConn interface {
	call(op string, args map[string]any, timeout time.Duration) (map[string]any, error)
}

// codedErr: a refusal with a code the tool understands (stale, password, locked, user_control, needs_approval…).
type codedErr struct {
	Code string
	Msg  string
}

func (e *codedErr) Error() string { return e.Msg }

type procHelper struct {
	mu    sync.Mutex
	cmd   *exec.Cmd
	in    io.WriteCloser
	lines chan string
	seq   int
	argv  func() ([]string, error)
}

func newProcHelper() *procHelper {
	return &procHelper{argv: func() ([]string, error) {
		if c := os.Getenv("KRIYA_HOST_DESK_HELPER"); c != "" {
			return strings.Fields(c), nil
		}
		dir := deskDir()
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
		p := filepath.Join(dir, "desk_helper.py")
		if old, err := os.ReadFile(p); err != nil || !bytes.Equal(old, deskHelperPy) {
			if err := os.WriteFile(p, deskHelperPy, 0o600); err != nil {
				return nil, err
			}
		}
		py, err := exec.LookPath("python3")
		if err != nil {
			return nil, &codedErr{"no_helper", "desktop control needs python3 with python3-gi (AT-SPI, Gio) on this machine"}
		}
		return []string{py, "-I", p}, nil
	}}
}

func (h *procHelper) start() error {
	if h.cmd != nil && h.cmd.ProcessState == nil {
		return nil
	}
	argv, err := h.argv()
	if err != nil {
		return err
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env = defaultProbe().environ(nil) // the session's bus and display, even when the service started first
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("desktop helper: %v", err)
	}
	lines := make(chan string, 16)
	go func() {
		sc := bufio.NewScanner(out)
		sc.Buffer(make([]byte, 64<<10), 32<<20) // a screenshot comes back in one line
		for sc.Scan() {
			lines <- sc.Text()
		}
		close(lines)
		_ = cmd.Wait()
	}()
	h.cmd, h.in, h.lines = cmd, in, lines
	return nil
}

func (h *procHelper) stopLocked() {
	if h.cmd != nil && h.cmd.Process != nil {
		_ = h.in.Close()
		_ = h.cmd.Process.Kill()
	}
	h.cmd = nil
}

func (h *procHelper) call(op string, args map[string]any, timeout time.Duration) (map[string]any, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for attempt := 0; attempt < 2; attempt++ {
		if err := h.start(); err != nil {
			return nil, err
		}
		h.seq++
		id := h.seq
		b, _ := json.Marshal(map[string]any{"id": id, "op": op, "args": args})
		if _, err := h.in.Write(append(b, '\n')); err != nil {
			h.stopLocked()
			continue // it died: once more with a new one
		}
		deadline := time.After(timeout)
		for {
			select {
			case l, ok := <-h.lines:
				if !ok {
					h.cmd = nil
					if attempt == 0 && (op == "hello" || op == "tree" || op == "windows" || op == "locked" || op == "idle" || op == "focused") {
						goto again // a read is safe to ask again
					}
					return nil, fmt.Errorf("the desktop helper stopped during %s", op)
				}
				var m struct {
					ID     int            `json:"id"`
					OK     bool           `json:"ok"`
					Result map[string]any `json:"result"`
					Error  string         `json:"error"`
					Code   string         `json:"code"`
				}
				if json.Unmarshal([]byte(l), &m) != nil || m.ID != id {
					continue
				}
				if !m.OK {
					if m.Code != "" {
						return nil, &codedErr{m.Code, m.Error}
					}
					return nil, fmt.Errorf("%s", m.Error)
				}
				if m.Result == nil {
					m.Result = map[string]any{}
				}
				return m.Result, nil
			case <-deadline:
				h.stopLocked() // a stuck helper is replaced (its portal session goes with it)
				return nil, fmt.Errorf("the desktop helper did not answer %s within %s", op, timeout)
			}
		}
	again:
	}
	return nil, fmt.Errorf("the desktop helper could not be started")
}

func (h *procHelper) close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.stopLocked()
}
