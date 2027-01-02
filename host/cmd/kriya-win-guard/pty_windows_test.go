//go:build windows

package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

// The test binary stands in for both sides: `pty …` is the helper itself, KRIYA_PTY_CHILD the program it runs.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "pty" {
		os.Exit(ptyMain(os.Args[2:]))
	}
	switch os.Getenv("KRIYA_PTY_CHILD") {
	case "":
		os.Exit(m.Run())
	case "sleep":
		time.Sleep(60 * time.Second)
		os.Exit(0)
	}
	ptyTestChild()
}

func ptyTestChild() {
	var mode uint32
	in := syscall.Handle(os.Stdin.Fd())
	if err := syscall.GetConsoleMode(in, &mode); err != nil {
		fmt.Println("NOT A TERMINAL")
		os.Exit(9)
	}
	var info struct {
		SizeX, SizeY, CurX, CurY int16
		Attr                     uint16
		Win                      [4]int16
		MaxX, MaxY               int16
	}
	kernel32.NewProc("GetConsoleScreenBufferInfo").Call(os.Stdout.Fd(), uintptr(unsafe.Pointer(&info)))
	// Raw, with the keys as VT sequences, as Claude Code (Node) reads them.
	kernel32.NewProc("SetConsoleMode").Call(uintptr(in), 0x0200)
	args := strings.Join(os.Args[1:], "|")
	// Something it started itself: must end with it.
	kid := exec.Command(os.Args[0])
	kid.Env = append(os.Environ(), "KRIYA_PTY_CHILD=sleep")
	if err := kid.Start(); err != nil {
		fmt.Println("no child:", err)
	}
	fmt.Printf("TTY %dx%d args[%s] pid=%d kid=%d.\r\n", info.SizeX, info.SizeY, args, os.Getpid(), kid.Process.Pid)
	b := make([]byte, 4096)
	for {
		n, err := os.Stdin.Read(b)
		if err != nil {
			os.Exit(8)
		}
		fmt.Printf("got%q\r\n", b[:n])
		if strings.Contains(string(b[:n]), "q") {
			os.Exit(7)
		}
	}
}

type ptyRun struct {
	cmd *exec.Cmd
	in  io.WriteCloser
	mu  sync.Mutex
	out strings.Builder
}

func startPtyRun(t *testing.T) *ptyRun {
	t.Helper()
	r := &ptyRun{cmd: exec.Command(os.Args[0], "pty", "--cols", "120", "--rows", "40", "--", os.Args[0], "two words", `a "quoted" one`, `back\`)}
	r.cmd.Env = append(os.Environ(), "KRIYA_PTY_CHILD=1")
	r.in, _ = r.cmd.StdinPipe()
	out, _ := r.cmd.StdoutPipe()
	if err := r.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() {
		rd := bufio.NewReader(out)
		b := make([]byte, 4096)
		for {
			n, err := rd.Read(b)
			r.mu.Lock()
			r.out.Write(b[:n])
			r.mu.Unlock()
			if err != nil {
				return
			}
		}
	}()
	t.Cleanup(func() { r.cmd.Process.Kill() })
	return r
}

func (r *ptyRun) text() string { r.mu.Lock(); defer r.mu.Unlock(); return r.out.String() }

func (r *ptyRun) wait(t *testing.T, want string) string {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if s := r.text(); strings.Contains(s, want) {
			return s
		}
	}
	t.Fatalf("never saw %q in %q", want, r.text())
	return ""
}

func pidAfter(t *testing.T, s, key string) int {
	t.Helper()
	i := strings.Index(s, key)
	if i < 0 {
		t.Fatalf("no %s in %q", key, s)
	}
	n, _ := strconv.Atoi(strings.FieldsFunc(s[i+len(key):], func(r rune) bool { return r < '0' || r > '9' })[0])
	return n
}

func goneSoon(pid int) bool {
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		h, err := syscall.OpenProcess(0x1000, false, uint32(pid))
		if err != nil {
			return true
		}
		var code uint32
		syscall.GetExitCodeProcess(h, &code)
		syscall.CloseHandle(h)
		if code != 259 {
			return true
		}
	}
	return false
}

func TestPtyRunsOnATerminal(t *testing.T) {
	r := startPtyRun(t)
	s := r.wait(t, "kid=")
	s = r.wait(t, ".")
	if !strings.Contains(s, "TTY 120x40") || !strings.Contains(s, `args[two words|a "quoted" one|back\]`) {
		t.Fatalf("size or arguments wrong: %q", s)
	}
	kid := pidAfter(t, s, "kid=")
	// The keys Kriya sends: Escape (Stop), ^C, Enter.
	io.WriteString(r.in, "\x1b")
	r.wait(t, `got"\x1b"`)
	io.WriteString(r.in, "\x03")
	r.wait(t, `got"\x03"`)
	io.WriteString(r.in, "h\u00e9llo \u4f60\r")
	r.wait(t, `\r"`)
	io.WriteString(r.in, "q")
	err := r.cmd.Wait()
	if c := r.cmd.ProcessState.ExitCode(); c != 7 {
		t.Fatalf("exit code %d (%v), want the program's 7", c, err)
	}
	if !goneSoon(kid) {
		t.Fatal("what the program started outlived it")
	}
}

func TestPtyEndsWithItsInputAndWhenKilled(t *testing.T) {
	for _, how := range []string{"stdin closed", "killed"} {
		r := startPtyRun(t)
		r.wait(t, "kid=")
		s := r.wait(t, ".")
		pid, kid := pidAfter(t, s, "pid="), pidAfter(t, s, "kid=")
		if how == "killed" {
			r.cmd.Process.Kill()
		} else {
			r.in.Close()
		}
		if !goneSoon(pid) || !goneSoon(kid) {
			t.Fatalf("%s: the program or its child is still there", how)
		}
		r.cmd.Wait()
	}
}

func TestPtyProgramMissing(t *testing.T) {
	c := exec.Command(os.Args[0], "pty", "--", `C:\no\such\program.exe`)
	out, _ := c.CombinedOutput()
	if c.ProcessState.ExitCode() != 127 || !strings.Contains(string(out), "program.exe") {
		t.Fatalf("exit %d, said %q", c.ProcessState.ExitCode(), out)
	}
}
