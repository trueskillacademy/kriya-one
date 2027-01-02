//go:build windows

package main

// `kriya-win-guard pty [--cols N] [--rows N] -- argv…`: what script(1) is on Linux and macOS for Kriya's direct session
// host (server/sessionhost.ts ptyCommand). It runs argv on a new pseudo-console (ConPTY, Windows 10 1809 or later), with
// this process's stdin and stdout passed through, and exits with the program's code. Like host/proc_windows.go it is
// standard library only. It isolates nothing by itself: the argv Kriya gives it is the guarded one (kriya-win-guard
// again, inside this terminal), or the plain program when the user turned the guard off.
//
// Nothing is left behind: the program is in a job object that ends with this process, so the whole tree goes when the
// program exits, when Kriya ends this process, and when Kriya itself is gone (its end of stdin closes).

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"runtime"
	"syscall"
	"unsafe"
)

const exitPtyNotFound = 127 // as a shell says it (sessionhost.ts GUARD_EXIT_NOT_FOUND)

var (
	procCreatePseudoConsole     = kernel32.NewProc("CreatePseudoConsole")
	procClosePseudoConsole      = kernel32.NewProc("ClosePseudoConsole")
	procInitializeProcAttrs     = kernel32.NewProc("InitializeProcThreadAttributeList")
	procUpdateProcAttr          = kernel32.NewProc("UpdateProcThreadAttribute")
	procThreadAttrPseudoConsole = uintptr(0x00020016)
)

type ptyStartupInfo struct {
	syscall.StartupInfo
	AttributeList uintptr
}

func ptyMain(args []string) int {
	fs := flag.NewFlagSet("kriya-win-guard pty", flag.ContinueOnError)
	cols := fs.Int("cols", 200, "columns")
	rows := fs.Int("rows", 50, "rows")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	code, err := runPty(fs.Args(), *cols, *rows)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kriya-win-guard pty: %v\r\n", err)
	}
	return code
}

func runPty(argv []string, cols, rows int) (int, error) {
	if len(argv) == 0 || cols < 1 || rows < 1 || cols > 9999 || rows > 9999 {
		return 2, errors.New("usage: pty [--cols N] [--rows N] -- program [arguments]")
	}
	if err := procCreatePseudoConsole.Find(); err != nil {
		return ExitGuardFailure, errors.New("this Windows has no pseudo-console (it needs Windows 10 version 1809 or later)")
	}
	env := os.Environ()
	app, line, target, err := resolveWinCommand(argv, env)
	if err != nil {
		return exitPtyNotFound, err
	}
	if _, err := os.Stat(target); err != nil {
		return exitPtyNotFound, err
	}
	appp, err := syscall.UTF16PtrFromString(app)
	if err != nil {
		return 2, err
	}
	linep, err := syscall.UTF16PtrFromString(line)
	if err != nil {
		return 2, err
	}

	// in: we write, the console reads. out: the console writes, we read.
	var inR, inW, outR, outW syscall.Handle
	if err := syscall.CreatePipe(&inR, &inW, nil, 0); err != nil {
		return ExitGuardFailure, err
	}
	if err := syscall.CreatePipe(&outR, &outW, nil, 0); err != nil {
		return ExitGuardFailure, err
	}
	var hpc uintptr
	size := uintptr(uint32(cols) | uint32(rows)<<16)
	r, _, _ := procCreatePseudoConsole.Call(size, uintptr(inR), uintptr(outW), 0, uintptr(unsafe.Pointer(&hpc)))
	syscall.CloseHandle(inR) // the console has its own copies
	syscall.CloseHandle(outW)
	if r != 0 {
		return ExitGuardFailure, fmt.Errorf("CreatePseudoConsole: HRESULT 0x%x", r)
	}
	conIn, conOut := os.NewFile(uintptr(inW), "conpty-in"), os.NewFile(uintptr(outR), "conpty-out")

	// From here the output is always read: closing the console may wait for that.
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		copyPtyOutput(os.Stdout, conOut, conIn)
	}()
	closeConsole := func() {
		procClosePseudoConsole.Call(hpc)
		<-drained
	}

	job, err := newPtyJob()
	if err != nil {
		closeConsole()
		return ExitGuardFailure, err
	}
	var n uintptr
	procInitializeProcAttrs.Call(0, 1, 0, uintptr(unsafe.Pointer(&n)))
	list := make([]byte, n)
	if r, _, e := procInitializeProcAttrs.Call(uintptr(unsafe.Pointer(&list[0])), 1, 0, uintptr(unsafe.Pointer(&n))); r == 0 {
		closeConsole()
		return ExitGuardFailure, stepErr("InitializeProcThreadAttributeList", e)
	}
	if r, _, e := procUpdateProcAttr.Call(uintptr(unsafe.Pointer(&list[0])), 0, procThreadAttrPseudoConsole, hpc, unsafe.Sizeof(hpc), 0, 0); r == 0 {
		closeConsole()
		return ExitGuardFailure, stepErr("UpdateProcThreadAttribute", e)
	}
	si := &ptyStartupInfo{AttributeList: uintptr(unsafe.Pointer(&list[0]))}
	si.Cb = uint32(unsafe.Sizeof(*si))
	si.Flags = startfUseStdHandles // none of ours (they are pipes): the program gets the pseudo-console's
	envBlock := buildEnvBlock(env)
	var pi syscall.ProcessInformation
	const extendedStartupInfoPresent = 0x00080000
	err = syscall.CreateProcess(appp, linep, nil, nil, false, extendedStartupInfoPresent|createUnicodeEnvironment|createSuspended, envBlockPtr(envBlock), nil, &si.StartupInfo, &pi)
	runtime.KeepAlive(list) // si holds its address as a number only
	runtime.KeepAlive(si)
	runtime.KeepAlive(envBlock)
	if err != nil {
		closeConsole()
		if errors.Is(err, syscall.ERROR_FILE_NOT_FOUND) || errors.Is(err, syscall.ERROR_PATH_NOT_FOUND) {
			return exitPtyNotFound, fmt.Errorf("%s: %w", app, err)
		}
		return ExitGuardFailure, fmt.Errorf("could not start %s: %w", app, err)
	}
	if r, _, e := procAssignProcessToJobObject.Call(uintptr(job), uintptr(pi.Process)); r == 0 {
		_ = syscall.TerminateProcess(pi.Process, 1)
		closeConsole()
		return ExitGuardFailure, stepErr("AssignProcessToJobObject", e)
	}
	procResumeThread.Call(uintptr(pi.Thread))

	go func() {
		_, _ = io.Copy(conIn, os.Stdin)
		// Kriya closed its end, or is gone.
		procTerminateJobObject.Call(uintptr(job), 1)
	}()

	_, err = syscall.WaitForSingleObject(pi.Process, syscall.INFINITE)
	var code uint32 = 1
	if err == nil {
		err = syscall.GetExitCodeProcess(pi.Process, &code)
	}
	procTerminateJobObject.Call(uintptr(job), 1) // what it left running
	closeConsole()
	return int(int32(code)), err
}

func newPtyJob() (syscall.Handle, error) {
	h, _, e := procCreateJobObjectW.Call(0, 0)
	if h == 0 {
		return 0, stepErr("CreateJobObjectW", e)
	}
	var ext jobExtLimit
	ext.Basic.LimitFlags = jobLimitKillOnJobClose
	if r, _, e := procSetInformationJobObject.Call(h, jobObjectExtendedLimitInfo, uintptr(unsafe.Pointer(&ext)), unsafe.Sizeof(ext)); r == 0 {
		return 0, stepErr("SetInformationJobObject", e)
	}
	return syscall.Handle(h), nil
}

// copyPtyOutput: the console's output to ours, to its end even when ours is gone. Newer Windows asks the terminal once,
// at the start, what it is (ESC [ c) and holds the program back up to 3 s for the answer: answered here, as nothing
// behind our stdout does.
func copyPtyOutput(out io.Writer, con io.Reader, answer io.Writer) {
	ask, asked := []byte("\x1b[c"), false
	b := make([]byte, 32<<10)
	broken := false
	for {
		n, err := con.Read(b)
		if n > 0 {
			if !asked && bytes.Contains(b[:n], ask) {
				asked = true
				_, _ = io.WriteString(answer, "\x1b[?61c")
			}
			if !broken {
				if _, e := out.Write(b[:n]); e != nil {
					broken = true
				}
			}
		}
		if err != nil {
			return
		}
	}
}
