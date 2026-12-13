//go:build !windows

package main

// Job processes on Linux and macOS for the job supervisor (jobd.go). Interactive jobs there run in tmux, so the "pty"
// kind here is plain pipes (no terminal): what the tests use to exercise the supervisor and the tmux emulation off
// Windows. Each job is its own process group, killed as a whole.

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

type pipeChild struct {
	cmd   *exec.Cmd
	in    io.WriteCloser
	out   io.Reader
	once  sync.Once
	waitc chan struct{}
	unit  string // HW-CAP: transient systemd --user scope unit, if started in one
}

// buildScopedCommand builds an *exec.Cmd wrapped in `systemd-run --user --scope` when sp.ScopeUnit is set
// and systemd-run is available, returning (cmd, usedUnit).
func buildScopedCommand(sp jobSpec) (*exec.Cmd, string) {
	if sp.ScopeUnit != "" {
		if bin := systemdRunBin(); bin != "" {
			lim := JobLimits{TasksMax: defaultTasksMax, MemoryMax: defaultMemoryMax}
			if sp.Limits != nil {
				lim = *sp.Limits
			}
			args := scopeCommandArgs(sp.ScopeUnit, lim, sp.Argv)
			cmd := exec.Command(bin, args...)
			cmd.Dir, cmd.Env = sp.Dir, sp.Env
			cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
			return cmd, sp.ScopeUnit
		}
	}
	cmd := exec.Command(sp.Argv[0], sp.Argv[1:]...)
	cmd.Dir, cmd.Env = sp.Dir, sp.Env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return cmd, ""
}

func startPipes(sp jobSpec, stdin bool) (child, error) {
	if len(sp.Argv) == 0 {
		return nil, errors.New("nothing to run")
	}
	cmd, unit := buildScopedCommand(sp)
	pr, pw, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	cmd.Stdout, cmd.Stderr = pw, pw
	c := &pipeChild{cmd: cmd, out: pr, waitc: make(chan struct{}), unit: unit}
	if stdin {
		if c.in, err = cmd.StdinPipe(); err != nil {
			pr.Close()
			pw.Close()
			return nil, err
		}
	}
	if err := cmd.Start(); err != nil {
		// Clean fallback: if systemd-run itself could not start, retry directly without scope.
		if unit != "" {
			cmd = exec.Command(sp.Argv[0], sp.Argv[1:]...)
			cmd.Dir, cmd.Env = sp.Dir, sp.Env
			cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
			cmd.Stdout, cmd.Stderr = pw, pw
			c = &pipeChild{cmd: cmd, out: pr, waitc: make(chan struct{})}
			if stdin {
				if c.in, err = cmd.StdinPipe(); err != nil {
					pr.Close()
					pw.Close()
					return nil, err
				}
			}
			if err := cmd.Start(); err != nil {
				pr.Close()
				pw.Close()
				return nil, err
			}
			pw.Close()
			return c, nil
		}
		pr.Close()
		pw.Close()
		return nil, err
	}
	// The job has its own copy of the write end: the reader sees EOF once it (and anything it left running) is gone.
	pw.Close()
	return c, nil
}

// startEngine: an engine turn (engine.go), its stdin, stdout and stderr files; its own process group (and systemd scope on Linux).
func startEngine(sp jobSpec) (child, error) {
	if len(sp.Argv) == 0 {
		return nil, errors.New("nothing to run")
	}
	cmd, unit := buildScopedCommand(sp)
	in, err := os.Open(sp.Stdin)
	if err != nil {
		return nil, err
	}
	defer in.Close()
	out, err := os.OpenFile(sp.Stdout, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	defer out.Close()
	errf, err := os.OpenFile(sp.Stderr, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	defer errf.Close()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = in, out, errf
	if err := cmd.Start(); err != nil {
		if unit != "" {
			cmd = exec.Command(sp.Argv[0], sp.Argv[1:]...)
			cmd.Dir, cmd.Env = sp.Dir, sp.Env
			cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
			cmd.Stdin, cmd.Stdout, cmd.Stderr = in, out, errf
			if err := cmd.Start(); err != nil {
				return nil, err
			}
			return &pipeChild{cmd: cmd, out: strings.NewReader(""), waitc: make(chan struct{})}, nil
		}
		return nil, err
	}
	return &pipeChild{cmd: cmd, out: strings.NewReader(""), waitc: make(chan struct{}), unit: unit}, nil
}

func startPTY(sp jobSpec) (child, error)  { return startPipes(sp, true) }
func startTask(sp jobSpec) (child, error) { return startPipes(sp, false) }

func (c *pipeChild) Input(b []byte) error {
	if c.in == nil {
		return errors.New("this job takes no input")
	}
	// Bytes as typed (like a terminal in raw mode): Enter is CR.
	_, err := c.in.Write(b)
	return err
}

func (c *pipeChild) Output() io.Reader { return c.out }
func (c *pipeChild) Pid() int          { return c.cmd.Process.Pid }

func (c *pipeChild) Wait() (int, error) {
	err := c.cmd.Wait()
	close(c.waitc)
	// HW-CAP: tear down any detached/background children left in the cgroup or process group.
	if c.unit != "" {
		reapScope(c.unit)
	}
	if c.cmd.Process != nil {
		_ = syscall.Kill(-c.cmd.Process.Pid, syscall.SIGKILL)
	}
	code := 0
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
			err = nil
		} else {
			code = -1
		}
	}
	return code, err
}

func (c *pipeChild) Kill() {
	pg := -c.cmd.Process.Pid
	_ = syscall.Kill(pg, syscall.SIGTERM)
	if c.unit != "" {
		go reapScope(c.unit)
	}
	go func() {
		select {
		case <-c.waitc:
		case <-time.After(3 * time.Second):
		}
		_ = syscall.Kill(pg, syscall.SIGKILL)
		if c.unit != "" {
			reapScope(c.unit)
		}
	}()
}

func (c *pipeChild) Close() {
	c.once.Do(func() {
		if c.in != nil {
			c.in.Close()
		}
	})
}

// startDetached: the supervisor in its own session, so stopping the service doesn't take the job with it.
func startDetached(mk func() *exec.Cmd) (*exec.Cmd, error) {
	cmd := mk()
	detach(cmd)
	return cmd, cmd.Start()
}

func memoryOS() (total, avail int64) { return 0, 0 }

func taskShell(script string) []string { return []string{"/bin/sh", script} }

const taskScriptName = "task.sh"

func taskScriptBytes(s string) []byte { return []byte(s) }

// pidRunning (NAT-HOST2): is this process still there (a zombie is not)?
func pidRunning(pid int) bool {
	if pid <= 0 {
		return false
	}
	if b, err := os.ReadFile("/proc/" + itoa(pid) + "/stat"); err == nil {
		s := string(b)
		// Z: a zombie; X: dead, being reaped (seen for a moment right after a SIGKILL): neither runs.
		if i := strings.LastIndexByte(s, ')'); i > 0 && i+2 < len(s) && (s[i+2] == 'Z' || s[i+2] == 'X') {
			return false
		}
		return true
	}
	p, err := os.FindProcess(pid)
	return err == nil && p.Signal(syscall.Signal(0)) == nil
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
