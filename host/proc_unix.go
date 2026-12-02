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
}

func startPipes(sp jobSpec, stdin bool) (child, error) {
	if len(sp.Argv) == 0 {
		return nil, errors.New("nothing to run")
	}
	cmd := exec.Command(sp.Argv[0], sp.Argv[1:]...)
	cmd.Dir, cmd.Env = sp.Dir, sp.Env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	pr, pw, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	cmd.Stdout, cmd.Stderr = pw, pw
	c := &pipeChild{cmd: cmd, out: pr, waitc: make(chan struct{})}
	if stdin {
		if c.in, err = cmd.StdinPipe(); err != nil {
			return nil, err
		}
	}
	if err := cmd.Start(); err != nil {
		pr.Close()
		pw.Close()
		return nil, err
	}
	// The job has its own copy of the write end: the reader sees EOF once it (and anything it left running) is gone.
	pw.Close()
	return c, nil
}

// startEngine: an engine turn (engine.go), its stdin, stdout and stderr files; its own process group.
func startEngine(sp jobSpec) (child, error) {
	if len(sp.Argv) == 0 {
		return nil, errors.New("nothing to run")
	}
	cmd := exec.Command(sp.Argv[0], sp.Argv[1:]...)
	cmd.Dir, cmd.Env = sp.Dir, sp.Env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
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
		return nil, err
	}
	return &pipeChild{cmd: cmd, out: strings.NewReader(""), waitc: make(chan struct{})}, nil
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
	go func() {
		select {
		case <-c.waitc:
		case <-time.After(3 * time.Second):
		}
		_ = syscall.Kill(pg, syscall.SIGKILL)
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
