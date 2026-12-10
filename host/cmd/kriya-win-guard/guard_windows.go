//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

// Pure-stdlib Win32 Job Object + Restricted Token launcher (zero external Go deps).
// Enforces:
//   1. Windows Job Object (CreateJobObjectW + SetInformationJobObject):
//      - JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (0x2000): zero orphan child processes survive guard exit
//      - Optional JOB_OBJECT_LIMIT_JOB_MEMORY (0x0200): hard commit memory cap across the process tree
//      - Optional JOB_OBJECT_LIMIT_ACTIVE_PROCESS (0x0008): active process cap
//      - JobObjectBasicUIRestrictions: blocks desktop hijack, ExitWindows, system/display parameter changes
//   2. Restricted / Low-Privilege Token (advapi32.dll CreateRestrictedToken):
//      - DISABLE_MAX_PRIVILEGE | LUA_TOKEN: strips elevated privileges before spawning child via CreateProcessAsUserW
//   3. Suspended spawn + AssignProcessToJobObject BEFORE ResumeThread (eliminates fork-before-assign race).

var (
	kernel32                     = syscall.NewLazyDLL("kernel32.dll")
	advapi32                     = syscall.NewLazyDLL("advapi32.dll")
	procCreateJobObjectW         = kernel32.NewProc("CreateJobObjectW")
	procSetInformationJobObject  = kernel32.NewProc("SetInformationJobObject")
	procAssignProcessToJobObject = kernel32.NewProc("AssignProcessToJobObject")
	procTerminateJobObject       = kernel32.NewProc("TerminateJobObject")
	procResumeThread             = kernel32.NewProc("ResumeThread")
	procGlobalMemoryStatusEx     = kernel32.NewProc("GlobalMemoryStatusEx")
	procCreateRestrictedToken    = advapi32.NewProc("CreateRestrictedToken")
	procCreateProcessAsUserW     = advapi32.NewProc("CreateProcessAsUserW")
)

const (
	createUnicodeEnvironment = 0x00000400
	createSuspended          = 0x00000004
	startfUseStdHandles      = 0x00000100

	jobObjectBasicUIRestrictions = 4
	jobObjectExtendedLimitInfo   = 9

	jobLimitActiveProcess  = 0x00000008
	jobLimitJobMemory      = 0x00000200
	jobLimitKillOnJobClose = 0x00002000

	jobUILimitHandles          = 0x00000001
	jobUILimitSystemParameters = 0x00000008
	jobUILimitDisplaySettings  = 0x00000010
	jobUILimitGlobalAtoms      = 0x00000020
	jobUILimitDesktop          = 0x00000040
	jobUILimitExitWindows      = 0x00000080

	disableMaxPrivilege = 0x1
	luaToken            = 0x4

	tokenAssignPrimary = 0x0001
	tokenDuplicate     = 0x0002
	tokenQuery         = 0x0008
	tokenAdjustDefault = 0x0080
)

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

type jobUIRestrictions struct {
	UIRestrictionsClass uint32
}

func totalPhysicalMemory() uint64 {
	var m struct {
		Length, MemoryLoad                     uint32
		TotalPhys, AvailPhys, TotalPageFile    uint64
		AvailPageFile, TotalVirtual, AvailVirt uint64
		AvailExtendedVirtual                   uint64
	}
	m.Length = uint32(unsafe.Sizeof(m))
	if r, _, _ := procGlobalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&m))); r == 0 {
		return 0
	}
	return m.TotalPhys
}

func createGuardJob(memBytes uint64, activeProcs uint32) (syscall.Handle, bool, bool, error) {
	h, _, err := procCreateJobObjectW.Call(0, 0)
	if h == 0 {
		return 0, false, false, fmt.Errorf("CreateJobObjectW: %w", err)
	}
	job := syscall.Handle(h)

	var ext jobExtLimit
	ext.Basic.LimitFlags = jobLimitKillOnJobClose
	memSet := false
	if memBytes > 0 {
		ext.Basic.LimitFlags |= jobLimitJobMemory
		ext.JobMemoryLimit = uintptr(memBytes)
		memSet = true
	}
	if activeProcs > 0 {
		ext.Basic.LimitFlags |= jobLimitActiveProcess
		ext.Basic.ActiveProcessLimit = activeProcs
	}
	if r, _, err := procSetInformationJobObject.Call(
		uintptr(job),
		jobObjectExtendedLimitInfo,
		uintptr(unsafe.Pointer(&ext)),
		unsafe.Sizeof(ext),
	); r == 0 {
		syscall.CloseHandle(job)
		return 0, false, false, fmt.Errorf("SetInformationJobObject(ExtendedLimit): %w", err)
	}

	ui := jobUIRestrictions{
		UIRestrictionsClass: jobUILimitDesktop |
			jobUILimitExitWindows |
			jobUILimitSystemParameters |
			jobUILimitDisplaySettings |
			jobUILimitGlobalAtoms |
			jobUILimitHandles,
	}
	uiSet := false
	if r, _, _ := procSetInformationJobObject.Call(
		uintptr(job),
		jobObjectBasicUIRestrictions,
		uintptr(unsafe.Pointer(&ui)),
		unsafe.Sizeof(ui),
	); r != 0 {
		uiSet = true
	}
	return job, memSet, uiSet, nil
}

func createRestrictedUserToken() (syscall.Token, error) {
	self, err := syscall.GetCurrentProcess()
	if err != nil {
		return 0, err
	}
	var cur syscall.Token
	access := uint32(tokenDuplicate | tokenAssignPrimary | tokenQuery | tokenAdjustDefault)
	if err := syscall.OpenProcessToken(self, access, &cur); err != nil {
		return 0, fmt.Errorf("OpenProcessToken: %w", err)
	}
	defer cur.Close()

	var restricted syscall.Token
	// First try DISABLE_MAX_PRIVILEGE | LUA_TOKEN (drops admin privileges to standard user LUA token).
	r, _, err := procCreateRestrictedToken.Call(
		uintptr(cur),
		disableMaxPrivilege|luaToken,
		0, 0,
		0, 0,
		0, 0,
		uintptr(unsafe.Pointer(&restricted)),
	)
	if r == 0 {
		// Fall back to DISABLE_MAX_PRIVILEGE alone (works on non-elevated standard tokens too).
		r, _, err = procCreateRestrictedToken.Call(
			uintptr(cur),
			disableMaxPrivilege,
			0, 0,
			0, 0,
			0, 0,
			uintptr(unsafe.Pointer(&restricted)),
		)
		if r == 0 {
			return 0, fmt.Errorf("CreateRestrictedToken: %w", err)
		}
	}
	return restricted, nil
}

func probeOS() ProbeResult {
	res := ProbeResult{
		Platform: "windows",
		Version:  GuardVersion,
	}
	job, memOK, uiOK, err := createGuardJob(MinMemoryBytes, DefaultActiveProcs)
	if err != nil {
		res.Reason = err.Error()
		return res
	}
	syscall.CloseHandle(job)
	res.JobObject = true
	res.KillOnJobClose = true
	res.JobMemoryLimit = memOK
	res.UIRestrictions = uiOK

	if tok, err := createRestrictedUserToken(); err == nil {
		res.RestrictedToken = true
		tok.Close()
	}
	res.OK = res.JobObject && res.KillOnJobClose
	if !res.OK {
		res.Reason = "Windows Job Object unavailable"
	}
	return res
}

func buildEnvBlock(env []string) *uint16 {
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

func resolveWinCommand(argv []string, env []string) (app, line string, err error) {
	if len(argv) == 0 {
		return "", "", errors.New("empty argv")
	}
	exe := argv[0]
	if !filepath.IsAbs(exe) {
		p, err := exec.LookPath(exe)
		if err != nil {
			return "", "", fmt.Errorf("lookup %s: %w", exe, err)
		}
		exe = p
	}
	args := argv[1:]
	switch strings.ToLower(filepath.Ext(exe)) {
	case ".cmd", ".bat":
		comspec := firstNonEmpty(envSliceToMap(env)["ComSpec"], os.Getenv("ComSpec"), `C:\Windows\System32\cmd.exe`)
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

func runGuarded(cfg LaunchConfig) (int, error) {
	if cfg.TmpDir != "" {
		if err := os.MkdirAll(cfg.TmpDir, 0o700); err != nil {
			return 126, fmt.Errorf("mkdir tmpDir: %w", err)
		}
	}
	app, line, err := resolveWinCommand(cfg.Argv, cfg.Env)
	if err != nil {
		return 126, err
	}
	appPtr, err := syscall.UTF16PtrFromString(app)
	if err != nil {
		return 126, err
	}
	linePtr, err := syscall.UTF16PtrFromString(line)
	if err != nil {
		return 126, err
	}
	var dirPtr *uint16
	if cfg.Cwd != "" {
		dirPtr, err = syscall.UTF16PtrFromString(cfg.Cwd)
		if err != nil {
			return 126, err
		}
	}

	job, _, _, err := createGuardJob(cfg.MemoryMaxBytes, cfg.ActiveProcessLimit)
	if err != nil {
		return 126, err
	}
	defer syscall.CloseHandle(job)

	var si syscall.StartupInfo
	si.Cb = uint32(unsafe.Sizeof(si))
	si.Flags = startfUseStdHandles
	si.StdInput = syscall.Handle(os.Stdin.Fd())
	si.StdOutput = syscall.Handle(os.Stdout.Fd())
	si.StdErr = syscall.Handle(os.Stderr.Fd())

	// Ensure standard handles are inheritable by the child.
	for _, h := range []syscall.Handle{si.StdInput, si.StdOutput, si.StdErr} {
		if h != 0 && h != syscall.InvalidHandle {
			_ = syscall.SetHandleInformation(h, syscall.HANDLE_FLAG_INHERIT, syscall.HANDLE_FLAG_INHERIT)
		}
	}

	var pi syscall.ProcessInformation
	flags := uint32(createUnicodeEnvironment | createSuspended)
	envPtr := buildEnvBlock(cfg.Env)

	started := false
	if cfg.UseRestrictedToken {
		if tok, tokErr := createRestrictedUserToken(); tokErr == nil {
			defer tok.Close()
			r, _, callErr := procCreateProcessAsUserW.Call(
				uintptr(tok),
				uintptr(unsafe.Pointer(appPtr)),
				uintptr(unsafe.Pointer(linePtr)),
				0,
				0,
				1, // bInheritHandles = TRUE
				uintptr(flags),
				uintptr(unsafe.Pointer(envPtr)),
				uintptr(unsafe.Pointer(dirPtr)),
				uintptr(unsafe.Pointer(&si)),
				uintptr(unsafe.Pointer(&pi)),
			)
			if r != 0 {
				started = true
			} else if !errors.Is(callErr, syscall.Errno(1314)) && !errors.Is(callErr, syscall.ERROR_ACCESS_DENIED) {
				// Unexpected error other than ERROR_PRIVILEGE_NOT_HELD (1314) / ACCESS_DENIED.
				return 126, fmt.Errorf("CreateProcessAsUserW %s: %w", app, callErr)
			}
		}
	}
	if !started {
		if err := syscall.CreateProcess(appPtr, linePtr, nil, nil, true, flags, envPtr, dirPtr, &si, &pi); err != nil {
			return 126, fmt.Errorf("CreateProcess %s: %w", app, err)
		}
	}

	defer syscall.CloseHandle(pi.Process)
	defer syscall.CloseHandle(pi.Thread)

	// Assign suspended child to Job Object BEFORE resuming its main thread.
	if r, _, assignErr := procAssignProcessToJobObject.Call(uintptr(job), uintptr(pi.Process)); r == 0 {
		_ = syscall.TerminateProcess(pi.Process, 1)
		return 126, fmt.Errorf("AssignProcessToJobObject: %w", assignErr)
	}
	procResumeThread.Call(uintptr(pi.Thread))

	// Forward termination signals to TerminateJobObject so the entire process tree is reaped.
	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	doneCh := make(chan struct{})
	go func() {
		select {
		case <-sigCh:
			procTerminateJobObject.Call(uintptr(job), 130)
		case <-doneCh:
		}
	}()

	_, waitErr := syscall.WaitForSingleObject(pi.Process, syscall.INFINITE)
	close(doneCh)
	signal.Stop(sigCh)
	if waitErr != nil {
		procTerminateJobObject.Call(uintptr(job), 1)
		return 1, fmt.Errorf("WaitForSingleObject: %w", waitErr)
	}

	var exitCode uint32
	if err := syscall.GetExitCodeProcess(pi.Process, &exitCode); err != nil {
		return 1, err
	}
	// Terminate any surviving detached grandchildren in the Job Object before returning.
	procTerminateJobObject.Call(uintptr(job), uintptr(exitCode))
	return int(int32(exitCode)), nil
}
