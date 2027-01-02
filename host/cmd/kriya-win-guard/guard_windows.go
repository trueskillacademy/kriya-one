//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

// Pure-stdlib Win32 launcher (zero external Go deps). Enforces:
//   1. Windows Job Object (CreateJobObjectW + SetInformationJobObject):
//      - JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (0x2000): zero orphan child processes survive guard exit
//      - Optional JOB_OBJECT_LIMIT_JOB_MEMORY (0x0200): hard commit memory cap across the process tree
//      - Optional JOB_OBJECT_LIMIT_ACTIVE_PROCESS (0x0008): active process cap
//      - JobObjectBasicUIRestrictions: blocks desktop hijack, ExitWindows, system/display parameter changes
//   2. Process isolation selected by --isolation (see isolation.go for the honest security model):
//      - appcontainer (default): AppContainer/LowBox token, capability internetClient only, explicit ACL
//        grants on cwd/tmp/rw (RWX) and ro (RX). Same-user files outside the grants are denied.
//      - lowil: restricted token lowered to Low IL + low mandatory labels on writable dirs (write
//        isolation only; same-user reads are NOT blocked).
//      - restricted: CreateRestrictedToken(DISABLE_MAX_PRIVILEGE|LUA_TOKEN) only (privilege stripping;
//        same-user reads and writes are NOT blocked).
//   3. Suspended spawn + AssignProcessToJobObject BEFORE ResumeThread (eliminates fork-before-assign race).
//   4. Fail closed (audit S7): any failed Job Object / token / AppContainer / ACL / spawn step exits 126
//      with the failing step + Win32 error, unless KRIYA_NATIVE_GUARD=unguarded or
//      --allow-unguarded-fallback explicitly allows a loud unguarded fallback.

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

	tokenDefaultDaclClass = 6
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
		return 0, false, false, stepErr("CreateJobObjectW", err)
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
		return 0, false, false, stepErr("SetInformationJobObject(ExtendedLimit)", err)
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
		return 0, stepErr("GetCurrentProcess", err)
	}
	var cur syscall.Token
	access := uint32(tokenDuplicate | tokenAssignPrimary | tokenQuery | tokenAdjustDefault)
	if err := syscall.OpenProcessToken(self, access, &cur); err != nil {
		return 0, stepErr("OpenProcessToken", err)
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
			return 0, stepErr("CreateRestrictedToken", err)
		}
	}
	if err := ownWhatItStarts(restricted); err != nil {
		restricted.Close()
		return 0, err
	}
	return restricted, nil
}

// ownWhatItStarts puts the user in the token's default access list, which a new process, pipe or event gets. Started as
// administrator it names only Administrators and SYSTEM, and the token above no longer counts as an administrator: the
// guarded program could not open what it starts itself (Claude Code: EPERM for each hook and command).
func ownWhatItStarts(tok syscall.Token) error {
	user, err := tokenUserSID(tok)
	if err != nil {
		return err
	}
	dacl, err := tokenDefaultDacl(tok)
	if err != nil {
		return err
	}
	dacl = daclWithUser(dacl, user)
	p := &dacl[0] // TOKEN_DEFAULT_DACL: one pointer
	r, _, callErr := procSetTokenInformation.Call(uintptr(tok), tokenDefaultDaclClass, uintptr(unsafe.Pointer(&p)), unsafe.Sizeof(p))
	runtime.KeepAlive(dacl)
	if r == 0 {
		return stepErr("SetTokenInformation(TokenDefaultDacl)", callErr)
	}
	return nil
}

func tokenUserSID(tok syscall.Token) ([]byte, error) {
	u, err := tok.GetTokenUser()
	if err != nil {
		return nil, stepErr("GetTokenInformation(TokenUser)", err)
	}
	text, err := u.User.Sid.String()
	if err != nil {
		return nil, stepErr("ConvertSidToStringSid", err)
	}
	return parseSIDString(text)
}

// tokenDefaultDacl is a copy of the token's default access list; nil when it has none.
func tokenDefaultDacl(tok syscall.Token) ([]byte, error) {
	var n uint32
	_ = syscall.GetTokenInformation(tok, tokenDefaultDaclClass, nil, 0, &n)
	if n < uint32(unsafe.Sizeof(uintptr(0))) {
		return nil, stepErr("GetTokenInformation(TokenDefaultDacl)", errors.New("no size"))
	}
	buf := make([]byte, n)
	if err := syscall.GetTokenInformation(tok, tokenDefaultDaclClass, &buf[0], n, &n); err != nil {
		return nil, stepErr("GetTokenInformation(TokenDefaultDacl)", err)
	}
	// The list follows the pointer in the same buffer.
	at := *(*uintptr)(unsafe.Pointer(&buf[0]))
	if at == 0 {
		return nil, nil
	}
	off := at - uintptr(unsafe.Pointer(&buf[0]))
	if off+8 > uintptr(len(buf)) {
		return nil, stepErr("GetTokenInformation(TokenDefaultDacl)", errors.New("the list is outside its buffer"))
	}
	size := uintptr(buf[off+2]) | uintptr(buf[off+3])<<8
	if off+size > uintptr(len(buf)) {
		return nil, stepErr("GetTokenInformation(TokenDefaultDacl)", errors.New("the list is cut off"))
	}
	return append([]byte{}, buf[off:off+size]...), nil
}

// probeOS tests every primitive by actually creating it (and, for tokens/AppContainer, a suspended
// cmd.exe that is immediately terminated). main() runs finalizeProbe for ok/isolation/fileIsolation/reason.
func probeOS() ProbeResult {
	res := ProbeResult{
		Platform: "windows",
		Version:  GuardVersion,
	}
	job, memOK, uiOK, err := createGuardJob(MinMemoryBytes, DefaultActiveProcs)
	if err != nil {
		res.Failures = append(res.Failures, "jobObject: "+describeFailure(err))
	} else {
		syscall.CloseHandle(job)
		res.JobObject = true
		res.KillOnJobClose = true
		res.JobMemoryLimit = memOK
		res.UIRestrictions = uiOK
	}
	if err := probeRestricted(); err != nil {
		res.Failures = append(res.Failures, "restrictedToken: "+describeFailure(err))
	} else {
		res.RestrictedToken = true
	}
	if err := probeLowIL(); err != nil {
		res.Failures = append(res.Failures, "lowIntegrity: "+describeFailure(err))
	} else {
		res.LowIntegrity = true
	}
	if err := probeAppContainer(); err != nil {
		res.Failures = append(res.Failures, "appContainer: "+describeFailure(err))
	} else {
		res.AppContainer = true
	}
	return res
}

func buildEnvBlock(env []string) []uint16 {
	return encodeWinEnvBlock(env)
}

func envBlockPtr(b []uint16) *uint16 {
	if len(b) == 0 {
		return nil
	}
	return &b[0]
}

// resolveWinCommand returns the image to launch, its command line, and the target executable/script
// (the .cmd/.bat file for batch scripts) used for the executable-directory ACL grant.
func resolveWinCommand(argv []string, env []string) (app, line, target string, err error) {
	if len(argv) == 0 {
		return "", "", "", errors.New("empty argv")
	}
	exe := argv[0]
	if !filepath.IsAbs(exe) {
		p, err := exec.LookPath(exe)
		if err != nil {
			return "", "", "", fmt.Errorf("lookup %s: %w", exe, err)
		}
		exe = p
	}
	if abs, err := filepath.Abs(exe); err == nil {
		exe = abs
	}
	args := argv[1:]
	switch strings.ToLower(filepath.Ext(exe)) {
	case ".cmd", ".bat":
		comspec := firstNonEmpty(envSliceToMap(env)["ComSpec"], os.Getenv("ComSpec"), `C:\Windows\System32\cmd.exe`)
		parts := []string{syscall.EscapeArg(exe)}
		for _, a := range args {
			parts = append(parts, syscall.EscapeArg(a))
		}
		return comspec, syscall.EscapeArg(comspec) + ` /d /s /c "` + strings.Join(parts, " ") + `"`, exe, nil
	}
	parts := []string{syscall.EscapeArg(exe)}
	for _, a := range args {
		parts = append(parts, syscall.EscapeArg(a))
	}
	return exe, strings.Join(parts, " "), exe, nil
}

// launchIsolated prepares the requested isolation (grants, labels, token / AppContainer profile) and
// spawns the suspended child. Any error is a *StepError naming the failing Win32 step; the caller
// applies the fail-closed decision. There is NO internal fallback to a weaker mode.
func launchIsolated(cfg LaunchConfig, cwd, target string, sp spawnParams) (syscall.ProcessInformation, error) {
	var none syscall.ProcessInformation
	sp.Env = withGuardLabel(cfg.Env, guardLabel(cfg.Isolation))
	grantInput := GrantPlanInput{
		Cwd: cwd, TmpDir: cfg.TmpDir, RW: cfg.RW, RO: cfg.RO,
		Home: cfg.Home, Blocked: cfg.Blocked, ExePath: target, SystemDirs: systemDirs(),
	}
	switch cfg.Isolation {
	case IsolationRestricted:
		tok, err := createRestrictedUserToken()
		if err != nil {
			return none, err
		}
		defer tok.Close()
		return spawnAsUser(tok, sp)
	case IsolationLowIL:
		grants, err := buildGrantPlan(grantInput)
		if err != nil {
			return none, stepErr("Low-IL grant plan", err)
		}
		if err := applyGrants(lowILLabelPlan(grants), func(g ACLGrant) error { return setLowMandatoryLabel(g.Path, g.Inherit) }); err != nil {
			return none, err
		}
		tok, err := createLowILToken()
		if err != nil {
			return none, err
		}
		defer tok.Close()
		return spawnAsUser(tok, sp)
	case IsolationAppContainer:
		grants, err := buildGrantPlan(grantInput)
		if err != nil {
			return none, stepErr("AppContainer grant plan", err)
		}
		sid, err := ensureAppContainerProfile(appContainerNameFor(appContainerSeed(cfg.Home, cwd)))
		if err != nil {
			return none, err
		}
		if err := applyGrants(grants, func(g ACLGrant) error { return grantSIDAccess(g.Path, sid, g.Mask(), g.Inherit) }); err != nil {
			return none, err
		}
		return spawnAppContainer(sid, sp)
	case IsolationNone:
		return spawnPlain(sp)
	}
	return none, stepErr("isolation", fmt.Errorf("unknown isolation mode %q", cfg.Isolation))
}

func runGuarded(cfg LaunchConfig) (int, error) {
	if cfg.Isolation == "" {
		cfg.Isolation = DefaultIsolation
	}
	if cfg.TmpDir != "" {
		if err := os.MkdirAll(cfg.TmpDir, 0o700); err != nil {
			return ExitGuardFailure, fmt.Errorf("mkdir tmpDir: %w", err)
		}
	}
	app, line, target, err := resolveWinCommand(cfg.Argv, cfg.Env)
	if err != nil {
		return ExitGuardFailure, err
	}
	appPtr, err := syscall.UTF16PtrFromString(app)
	if err != nil {
		return ExitGuardFailure, err
	}
	linePtr, err := syscall.UTF16PtrFromString(line)
	if err != nil {
		return ExitGuardFailure, err
	}
	cwd := cfg.Cwd
	if cwd == "" {
		if wd, err := os.Getwd(); err == nil {
			cwd = wd
		}
	}
	var dirPtr *uint16
	if cfg.Cwd != "" {
		dirPtr, err = syscall.UTF16PtrFromString(cfg.Cwd)
		if err != nil {
			return ExitGuardFailure, err
		}
	}

	// fail applies the S7 fail-closed rule. It returns proceed=true only with the explicit opt-in.
	fail := func(stepError error) (proceed bool, code int, err error) {
		d := decideGuardFailure(stepError, cfg.Isolation, cfg.AllowUnguarded, cfg.OptInSource)
		if d.Fallback {
			fmt.Fprintf(os.Stderr, "kriya-win-guard: %s\n", d.Message)
			return true, 0, nil
		}
		return false, d.ExitCode, errors.New(d.Message)
	}

	if cfg.Isolation == IsolationNone {
		fmt.Fprintf(os.Stderr, "kriya-win-guard: WARNING: running the command UNGUARDED (isolation none) because %s is set\n", cfg.OptInSource)
	}

	job, _, _, jobErr := createGuardJob(cfg.MemoryMaxBytes, cfg.ActiveProcessLimit)
	if jobErr != nil {
		if ok, code, ferr := fail(jobErr); !ok {
			return code, ferr
		}
		job = 0
	} else {
		defer syscall.CloseHandle(job)
	}

	var si syscall.StartupInfo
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

	sp := spawnParams{
		App: appPtr, Line: linePtr, Dir: dirPtr, SI: si, Inherit: true,
		Flags: uint32(createUnicodeEnvironment | createSuspended),
	}
	pi, spawnErr := launchIsolated(cfg, cwd, target, sp)
	if spawnErr != nil {
		if ok, code, ferr := fail(spawnErr); !ok {
			return code, ferr
		}
		sp.Env = withGuardLabel(cfg.Env, guardLabel(IsolationNone))
		pi, err = spawnPlain(sp)
		if err != nil {
			return ExitGuardFailure, fmt.Errorf("%s", describeFailure(err))
		}
	}

	defer syscall.CloseHandle(pi.Process)
	defer syscall.CloseHandle(pi.Thread)

	// Assign suspended child to Job Object BEFORE resuming its main thread.
	if job != 0 {
		if r, _, assignErr := procAssignProcessToJobObject.Call(uintptr(job), uintptr(pi.Process)); r == 0 {
			if ok, code, ferr := fail(stepErr("AssignProcessToJobObject", assignErr)); !ok {
				_ = syscall.TerminateProcess(pi.Process, 1)
				return code, ferr
			}
			syscall.CloseHandle(job)
			job = 0
		}
	}
	if r, _, resumeErr := procResumeThread.Call(uintptr(pi.Thread)); r == ^uintptr(0) || int32(r) == -1 {
		_ = syscall.TerminateProcess(pi.Process, 1)
		return ExitGuardFailure, fmt.Errorf("%s", describeFailure(stepErr("ResumeThread", resumeErr)))
	}

	terminate := func(code uint32) {
		if job != 0 {
			procTerminateJobObject.Call(uintptr(job), uintptr(code))
		} else {
			_ = syscall.TerminateProcess(pi.Process, code)
		}
	}

	// Forward termination signals to TerminateJobObject so the entire process tree is reaped.
	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	doneCh := make(chan struct{})
	go func() {
		select {
		case <-sigCh:
			terminate(130)
		case <-doneCh:
		}
	}()

	_, waitErr := syscall.WaitForSingleObject(pi.Process, syscall.INFINITE)
	close(doneCh)
	signal.Stop(sigCh)
	if waitErr != nil {
		terminate(1)
		return 1, fmt.Errorf("WaitForSingleObject: %w", waitErr)
	}

	var exitCode uint32
	if err := syscall.GetExitCodeProcess(pi.Process, &exitCode); err != nil {
		return 1, err
	}
	// Terminate any surviving detached grandchildren in the Job Object before returning.
	if job != 0 {
		procTerminateJobObject.Call(uintptr(job), uintptr(exitCode))
	}
	return int(int32(exitCode)), nil
}
