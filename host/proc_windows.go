//go:build windows

package main

// Job processes on Windows for the job supervisor (jobd.go), with the standard library only (no x/sys):
//   - interactive jobs (Claude Code) in a pseudo-console (ConPTY: CreatePseudoConsole, Windows 10 1809 or later),
//   - tasks with their output on a pipe, no console window.
// Each job is created suspended and put in its own job object before it runs, so stopping it ends the whole tree
// (TerminateJobObject; KILL_ON_JOB_CLOSE if the supervisor itself dies). The supervisor is started detached from the
// service (its own process group, no window, out of the service's job object where Windows allows breakaway), so a
// restart of kriya-host leaves the job running.

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

var (
	kernel32                      = syscall.NewLazyDLL("kernel32.dll")
	procCreatePseudoConsole       = kernel32.NewProc("CreatePseudoConsole")
	procClosePseudoConsole        = kernel32.NewProc("ClosePseudoConsole")
	procInitializeProcThreadAttrs = kernel32.NewProc("InitializeProcThreadAttributeList")
	procUpdateProcThreadAttribute = kernel32.NewProc("UpdateProcThreadAttribute")
	procDeleteProcThreadAttrs     = kernel32.NewProc("DeleteProcThreadAttributeList")
	procCreateJobObjectW          = kernel32.NewProc("CreateJobObjectW")
	procSetInformationJobObject   = kernel32.NewProc("SetInformationJobObject")
	procAssignProcessToJobObject  = kernel32.NewProc("AssignProcessToJobObject")
	procTerminateJobObject        = kernel32.NewProc("TerminateJobObject")
	procResumeThread              = kernel32.NewProc("ResumeThread")
	procGetDiskFreeSpaceExW       = kernel32.NewProc("GetDiskFreeSpaceExW")
	procGlobalMemoryStatusEx      = kernel32.NewProc("GlobalMemoryStatusEx")
)

const (
	extendedStartupInfoPresent  = 0x00080000
	createUnicodeEnvironment    = 0x00000400
	createSuspended             = 0x00000004
	createNoWindow              = 0x08000000
	createNewProcessGroup       = 0x00000200
	createBreakawayFromJob      = 0x01000000
	procThreadAttrPseudoConsole = 0x00020016
	startfUseStdHandles         = 0x00000100
	jobObjectExtendedLimitInfo  = 9
	jobLimitKillOnJobClose      = 0x00002000
)

type startupInfoEx struct {
	syscall.StartupInfo
	AttributeList uintptr
}

type jobBasicLimit struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}

type jobExtLimit struct {
	Basic                 jobBasicLimit
	IO                    [6]uint64
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

func newJobObject() (syscall.Handle, error) {
	h, _, err := procCreateJobObjectW.Call(0, 0)
	if h == 0 {
		return 0, fmt.Errorf("CreateJobObject: %v", err)
	}
	var info jobExtLimit
	info.Basic.LimitFlags = jobLimitKillOnJobClose
	r, _, err := procSetInformationJobObject.Call(h, jobObjectExtendedLimitInfo, uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info))
	if r == 0 {
		syscall.CloseHandle(syscall.Handle(h))
		return 0, fmt.Errorf("SetInformationJobObject: %v", err)
	}
	return syscall.Handle(h), nil
}

// envBlock: "k=v\0…\0\0" in UTF-16, sorted the way Windows expects.
func envBlock(env []string) *uint16 {
	if len(env) == 0 {
		return nil
	}
	e := append([]string{}, env...)
	sort.Slice(e, func(i, j int) bool { return strings.ToUpper(e[i]) < strings.ToUpper(e[j]) })
	var b []uint16
	for _, kv := range e {
		if strings.ContainsRune(kv, 0) {
			continue
		}
		b = append(b, utf16.Encode([]rune(kv))...)
		b = append(b, 0)
	}
	b = append(b, 0)
	return &b[0]
}

func envLookup(env []string, k string) string {
	for _, kv := range env {
		if i := strings.IndexByte(kv, '='); i > 0 && strings.EqualFold(kv[:i], k) {
			return kv[i+1:]
		}
	}
	return ""
}

// commandLine: argv as one Windows command line; a .cmd/.bat runs through cmd.exe.
func commandLine(argv []string, env []string) (app string, line string, err error) {
	exe := argv[0]
	if !filepath.IsAbs(exe) {
		if p, e := exec.LookPath(exe); e == nil {
			exe = p
		} else {
			return "", "", fmt.Errorf("%s: %v", argv[0], e)
		}
	}
	args := argv[1:]
	switch strings.ToLower(filepath.Ext(exe)) {
	case ".cmd", ".bat":
		comspec := firstNonEmpty(envLookup(env, "ComSpec"), os.Getenv("ComSpec"), `C:\Windows\System32\cmd.exe`)
		parts := []string{syscall.EscapeArg(exe)}
		for _, a := range args {
			parts = append(parts, syscall.EscapeArg(a))
		}
		return comspec, syscall.EscapeArg(comspec) + ` /d /s /c "` + strings.Join(parts, " ") + `"`, nil
	}
	parts := []string{syscall.EscapeArg(exe)}
	for _, a := range args {
		parts = append(parts, syscall.EscapeArg(a))
	}
	return exe, strings.Join(parts, " "), nil
}

type winChild struct {
	proc, thread syscall.Handle
	job          syscall.Handle
	pid          int
	hpc          uintptr // the pseudo-console, or 0
	in           *os.File
	out          *os.File
	closeOnce    sync.Once
}

// spawn: the process, suspended, in a new job object, then resumed. attr: a prepared attribute list, or 0.
func spawn(sp jobSpec, flags uint32, si *startupInfoEx, inherit bool) (*winChild, error) {
	if len(sp.Argv) == 0 {
		return nil, errors.New("nothing to run")
	}
	app, line, err := commandLine(sp.Argv, sp.Env)
	if err != nil {
		return nil, err
	}
	appp, _ := syscall.UTF16PtrFromString(app)
	linep, _ := syscall.UTF16PtrFromString(line)
	var dirp *uint16
	if sp.Dir != "" {
		dirp, _ = syscall.UTF16PtrFromString(sp.Dir)
	}
	job, err := newJobObject()
	if err != nil {
		return nil, err
	}
	var pi syscall.ProcessInformation
	err = syscall.CreateProcess(appp, linep, nil, nil, inherit, flags|createUnicodeEnvironment|createSuspended, envBlock(sp.Env), dirp, &si.StartupInfo, &pi)
	if err != nil {
		syscall.CloseHandle(job)
		return nil, fmt.Errorf("CreateProcess %s: %v", app, err)
	}
	if r, _, e := procAssignProcessToJobObject.Call(uintptr(job), uintptr(pi.Process)); r == 0 {
		syscall.TerminateProcess(pi.Process, 1)
		syscall.CloseHandle(pi.Process)
		syscall.CloseHandle(pi.Thread)
		syscall.CloseHandle(job)
		return nil, fmt.Errorf("AssignProcessToJobObject: %v", e)
	}
	procResumeThread.Call(uintptr(pi.Thread))
	return &winChild{proc: pi.Process, thread: pi.Thread, job: job, pid: int(pi.ProcessId)}, nil
}

func startPTY(sp jobSpec) (child, error) {
	if err := procCreatePseudoConsole.Find(); err != nil {
		return nil, errors.New("this Windows has no pseudo-console (ConPTY needs Windows 10 1809 or later)")
	}
	// in: we write, the console reads. out: the console writes, we read.
	var inR, inW, outR, outW syscall.Handle
	if err := syscall.CreatePipe(&inR, &inW, nil, 0); err != nil {
		return nil, err
	}
	if err := syscall.CreatePipe(&outR, &outW, nil, 0); err != nil {
		syscall.CloseHandle(inR)
		syscall.CloseHandle(inW)
		return nil, err
	}
	size := uintptr(uint32(sp.Cols) | uint32(sp.Rows)<<16)
	var hpc uintptr
	if r, _, _ := procCreatePseudoConsole.Call(size, uintptr(inR), uintptr(outW), 0, uintptr(unsafe.Pointer(&hpc))); r != 0 {
		for _, h := range []syscall.Handle{inR, inW, outR, outW} {
			syscall.CloseHandle(h)
		}
		return nil, fmt.Errorf("CreatePseudoConsole: HRESULT 0x%x", r)
	}
	// The console has its own copies now.
	syscall.CloseHandle(inR)
	syscall.CloseHandle(outW)
	in, out := os.NewFile(uintptr(inW), "conpty-in"), os.NewFile(uintptr(outR), "conpty-out")
	fail := func(err error) (child, error) {
		procClosePseudoConsole.Call(hpc)
		in.Close()
		out.Close()
		return nil, err
	}
	var n uintptr
	procInitializeProcThreadAttrs.Call(0, 1, 0, uintptr(unsafe.Pointer(&n)))
	list := make([]byte, n)
	if r, _, e := procInitializeProcThreadAttrs.Call(uintptr(unsafe.Pointer(&list[0])), 1, 0, uintptr(unsafe.Pointer(&n))); r == 0 {
		return fail(fmt.Errorf("InitializeProcThreadAttributeList: %v", e))
	}
	defer procDeleteProcThreadAttrs.Call(uintptr(unsafe.Pointer(&list[0])))
	if r, _, e := procUpdateProcThreadAttribute.Call(uintptr(unsafe.Pointer(&list[0])), 0, procThreadAttrPseudoConsole, hpc, unsafe.Sizeof(hpc), 0, 0); r == 0 {
		return fail(fmt.Errorf("UpdateProcThreadAttribute: %v", e))
	}
	si := &startupInfoEx{}
	si.Cb = uint32(unsafe.Sizeof(*si))
	// No std handles of ours: the program gets the pseudo-console's.
	si.Flags = startfUseStdHandles
	si.AttributeList = uintptr(unsafe.Pointer(&list[0]))
	c, err := spawn(sp, extendedStartupInfoPresent, si, false)
	if err != nil {
		return fail(err)
	}
	c.hpc, c.in, c.out = hpc, in, out
	return c, nil
}

// startEngine: engine jobs (engine.go) don't run on Windows yet (opEngine refuses them before this).
func startEngine(sp jobSpec) (child, error) { return nil, errors.New(engineWindows) }

func startTask(sp jobSpec) (child, error) {
	sa := &syscall.SecurityAttributes{InheritHandle: 1}
	sa.Length = uint32(unsafe.Sizeof(*sa))
	var outR, outW syscall.Handle
	if err := syscall.CreatePipe(&outR, &outW, sa, 0); err != nil {
		return nil, err
	}
	// Only the write end goes to the task.
	syscall.SetHandleInformation(outR, syscall.HANDLE_FLAG_INHERIT, 0)
	nul, err := syscall.CreateFile(syscall.StringToUTF16Ptr("NUL"), syscall.GENERIC_READ, syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE, sa, syscall.OPEN_EXISTING, 0, 0)
	if err != nil {
		syscall.CloseHandle(outR)
		syscall.CloseHandle(outW)
		return nil, err
	}
	si := &startupInfoEx{}
	si.Cb = uint32(unsafe.Sizeof(si.StartupInfo))
	si.Flags = startfUseStdHandles
	si.StdInput, si.StdOutput, si.StdErr = nul, outW, outW
	c, err := spawn(sp, createNoWindow, si, true)
	syscall.CloseHandle(outW)
	syscall.CloseHandle(nul)
	if err != nil {
		syscall.CloseHandle(outR)
		return nil, err
	}
	c.out = os.NewFile(uintptr(outR), "task-out")
	return c, nil
}

func (c *winChild) Input(b []byte) error {
	if c.in == nil {
		return errors.New("this job takes no input")
	}
	_, err := c.in.Write(b)
	return err
}

func (c *winChild) Output() io.Reader { return c.out }
func (c *winChild) Pid() int          { return c.pid }

func (c *winChild) Wait() (int, error) {
	if _, err := syscall.WaitForSingleObject(c.proc, syscall.INFINITE); err != nil {
		return -1, err
	}
	var code uint32
	if err := syscall.GetExitCodeProcess(c.proc, &code); err != nil {
		return -1, err
	}
	return int(int32(code)), nil
}

func (c *winChild) Kill() { procTerminateJobObject.Call(uintptr(c.job), 1) }

// Close: the pseudo-console goes (its output pipe then ends), and anything left in the job with it.
func (c *winChild) Close() {
	c.closeOnce.Do(func() {
		if c.hpc != 0 {
			procClosePseudoConsole.Call(c.hpc)
		}
		if c.in != nil {
			c.in.Close()
		}
		procTerminateJobObject.Call(uintptr(c.job), 1)
		syscall.CloseHandle(c.thread)
	})
}

// startDetached: the supervisor in its own process group, without a window, out of the service's job object when
// that job allows it (else inside it: then it ends with the service's job, e.g. when the logon task is ended).
func startDetached(mk func() *exec.Cmd) (*exec.Cmd, error) {
	cmd := mk()
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow | createNewProcessGroup | createBreakawayFromJob}
	if err := cmd.Start(); err == nil {
		return cmd, nil
	}
	cmd = mk()
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow | createNewProcessGroup}
	return cmd, cmd.Start()
}

// disk: the job root's drive.
func disk(p string) *DiskInfo {
	pp, err := syscall.UTF16PtrFromString(p)
	if err != nil {
		return nil
	}
	var avail, total, free uint64
	if r, _, _ := procGetDiskFreeSpaceExW.Call(uintptr(unsafe.Pointer(pp)), uintptr(unsafe.Pointer(&avail)), uintptr(unsafe.Pointer(&total)), uintptr(unsafe.Pointer(&free))); r == 0 {
		return nil
	}
	return &DiskInfo{Total: int64(total), Avail: int64(avail)}
}

func memoryOS() (total, avail int64) {
	var m struct {
		Length, MemoryLoad                     uint32
		TotalPhys, AvailPhys, TotalPageFile    uint64
		AvailPageFile, TotalVirtual, AvailVirt uint64
		AvailExtendedVirtual                   uint64
	}
	m.Length = uint32(unsafe.Sizeof(m))
	if r, _, _ := procGlobalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&m))); r == 0 {
		return 0, 0
	}
	return int64(m.TotalPhys), int64(m.AvailPhys)
}

func powershell() string {
	if p, err := exec.LookPath("powershell.exe"); err == nil {
		return p
	}
	return filepath.Join(firstNonEmpty(os.Getenv("SystemRoot"), `C:\Windows`), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
}

func taskShell(script string) []string {
	return []string{powershell(), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script}
}

const taskScriptName = "task.ps1"

// taskScriptBytes: UTF-8 with a BOM (Windows PowerShell 5.1 reads a file without one as the ANSI code page), the
// output as UTF-8 too.
func taskScriptBytes(s string) []byte {
	pre := "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\r\n$OutputEncoding = [System.Text.Encoding]::UTF8\r\n"
	return append([]byte{0xEF, 0xBB, 0xBF}, []byte(pre+s)...)
}

// pidRunning (NAT-HOST2): is this process still there? (Signal(0) does not work on Windows.)
func pidRunning(pid int) bool {
	if pid <= 0 {
		return false
	}
	const processQueryLimitedInformation = 0x1000
	h, err := syscall.OpenProcess(processQueryLimitedInformation, false, uint32(pid))
	if err != nil {
		return false
	}
	defer syscall.CloseHandle(h)
	var code uint32
	if err := syscall.GetExitCodeProcess(h, &code); err != nil {
		return false
	}
	return code == 259 // STILL_ACTIVE
}
