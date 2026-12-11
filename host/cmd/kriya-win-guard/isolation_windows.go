//go:build windows

package main

// Windows-only isolation primitives (pure stdlib syscall + lazy DLL procs, no external deps):
//   - AppContainer (LowBox) profile + SID (userenv.dll CreateAppContainerProfile /
//     DeriveAppContainerSidFromAppContainerName), launched via STARTUPINFOEX +
//     PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES with the internetClient capability only.
//   - Explicit inheritable DACL grants for the AppContainer SID on cwd / tmp / rw (RWX) and ro (RX)
//     via GetNamedSecurityInfoW + SetEntriesInAclW + SetNamedSecurityInfoW.
//   - Low Integrity Level token (SetTokenInformation(TokenIntegrityLevel, S-1-16-4096)) plus low
//     mandatory label ACEs (OI|CI, NO_WRITE_UP) on writable dirs.

import (
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"
)

var (
	userenv = syscall.NewLazyDLL("userenv.dll")

	procCreateAppContainerProfile                 = userenv.NewProc("CreateAppContainerProfile")
	procDeriveAppContainerSidFromAppContainerName = userenv.NewProc("DeriveAppContainerSidFromAppContainerName")
	procDeleteAppContainerProfile                 = userenv.NewProc("DeleteAppContainerProfile")

	procFreeSid               = advapi32.NewProc("FreeSid")
	procGetLengthSid          = advapi32.NewProc("GetLengthSid")
	procSetTokenInformation   = advapi32.NewProc("SetTokenInformation")
	procGetNamedSecurityInfoW = advapi32.NewProc("GetNamedSecurityInfoW")
	procSetNamedSecurityInfoW = advapi32.NewProc("SetNamedSecurityInfoW")
	procSetEntriesInAclW      = advapi32.NewProc("SetEntriesInAclW")

	procInitializeProcThreadAttributeList = kernel32.NewProc("InitializeProcThreadAttributeList")
	procUpdateProcThreadAttribute         = kernel32.NewProc("UpdateProcThreadAttribute")
	procDeleteProcThreadAttributeList     = kernel32.NewProc("DeleteProcThreadAttributeList")
)

const (
	extendedStartupInfoPresent            = 0x00080000
	procThreadAttributeSecurityCapability = 0x00020009

	seGroupEnabled   = 0x00000004
	seGroupIntegrity = 0x00000020

	tokenIntegrityLevelClass = 25

	seFileObject              = 1
	daclSecurityInformation   = 0x00000004
	labelSecurityInformation  = 0x00000010
	grantAccessMode           = 1
	trusteeIsSID              = 0
	trusteeIsWellKnownGroup   = 5
	subContainersObjectsInher = 0x3

	hresultAlreadyExists = 0x800700B7
)

type startupInfoEx struct {
	syscall.StartupInfo
	AttributeList *byte
}

// Compile-time Win32 ABI layout verification (64-bit Windows: STARTUPINFOW=104, STARTUPINFOEXW=112,
// SECURITY_CAPABILITIES=24, SID_AND_ATTRIBUTES=16). On 32-bit Windows the pointer fields shrink by 4
// bytes each, so we express the invariant in terms of unsafe.Sizeof(uintptr(0)).
const (
	_ptrSize = unsafe.Sizeof(uintptr(0))
	// STARTUPINFOW: 68 bytes on 32-bit, 104 bytes on 64-bit (104 = 68 + 9*4).
	_wantStartupInfoSize = 68 + 9*(_ptrSize-4)
	_wantStartupInfoEx   = _wantStartupInfoSize + _ptrSize
	_wantSidAndAttr      = 2 * _ptrSize
	_wantSecCaps         = 2*_ptrSize + 8

	_ uintptr = unsafe.Sizeof(syscall.StartupInfo{}) - _wantStartupInfoSize
	_ uintptr = _wantStartupInfoSize - unsafe.Sizeof(syscall.StartupInfo{})
	_ uintptr = unsafe.Sizeof(startupInfoEx{}) - _wantStartupInfoEx
	_ uintptr = _wantStartupInfoEx - unsafe.Sizeof(startupInfoEx{})
	_ uintptr = unsafe.Offsetof(startupInfoEx{}.AttributeList) - _wantStartupInfoSize
	_ uintptr = _wantStartupInfoSize - unsafe.Offsetof(startupInfoEx{}.AttributeList)
	_ uintptr = unsafe.Sizeof(sidAndAttributes{}) - _wantSidAndAttr
	_ uintptr = _wantSidAndAttr - unsafe.Sizeof(sidAndAttributes{})
	_ uintptr = unsafe.Sizeof(securityCapabilities{}) - _wantSecCaps
	_ uintptr = _wantSecCaps - unsafe.Sizeof(securityCapabilities{})
)

func findProc(p *syscall.LazyProc) error {
	if err := p.Find(); err != nil {
		return stepErr("load "+p.Name, err)
	}
	return nil
}

// copySID copies a SID allocated by Windows into Go memory.
func copySID(p *byte) []byte {
	n, _, _ := procGetLengthSid.Call(uintptr(unsafe.Pointer(p)))
	out := make([]byte, n)
	copy(out, unsafe.Slice(p, int(n)))
	return out
}

// ensureAppContainerProfile creates (or derives, if it already exists) the AppContainer profile and
// returns its SID bytes.
func ensureAppContainerProfile(name string) ([]byte, error) {
	for _, p := range []*syscall.LazyProc{procCreateAppContainerProfile, procDeriveAppContainerSidFromAppContainerName, procFreeSid, procGetLengthSid} {
		if err := findProc(p); err != nil {
			return nil, err
		}
	}
	namePtr, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return nil, stepErr("CreateAppContainerProfile", err)
	}
	descPtr, _ := syscall.UTF16PtrFromString("Kriya One isolated worker")
	capSID, err := parseSIDString(CapabilityInternetSID)
	if err != nil {
		return nil, stepErr("CreateAppContainerProfile", err)
	}
	caps := []sidAndAttributes{{Sid: &capSID[0], Attributes: seGroupEnabled}}
	var psid *byte
	hr, _, _ := procCreateAppContainerProfile.Call(
		uintptr(unsafe.Pointer(namePtr)),
		uintptr(unsafe.Pointer(namePtr)),
		uintptr(unsafe.Pointer(descPtr)),
		uintptr(unsafe.Pointer(&caps[0])),
		uintptr(len(caps)),
		uintptr(unsafe.Pointer(&psid)),
	)
	runtime.KeepAlive(capSID)
	runtime.KeepAlive(caps)
	runtime.KeepAlive(descPtr)
	step := "CreateAppContainerProfile(" + name + ")"
	if uint32(hr) == hresultAlreadyExists {
		step = "DeriveAppContainerSidFromAppContainerName(" + name + ")"
		hr, _, _ = procDeriveAppContainerSidFromAppContainerName.Call(
			uintptr(unsafe.Pointer(namePtr)),
			uintptr(unsafe.Pointer(&psid)),
		)
	}
	runtime.KeepAlive(namePtr)
	if err := hresultToError(uint32(hr)); err != nil {
		return nil, stepErr(step, err)
	}
	if psid == nil {
		return nil, stepErr(step, errors.New("no SID returned"))
	}
	defer procFreeSid.Call(uintptr(unsafe.Pointer(psid)))
	return copySID(psid), nil
}

func deleteAppContainerProfile(name string) {
	if procDeleteAppContainerProfile.Find() != nil {
		return
	}
	if p, err := syscall.UTF16PtrFromString(name); err == nil {
		procDeleteAppContainerProfile.Call(uintptr(unsafe.Pointer(p)))
	}
}

// aclBytesAt views a Windows ACL as a byte slice using its AclSize header.
func aclBytesAt(p *byte) []byte {
	if p == nil {
		return nil
	}
	hdr := unsafe.Slice(p, 8)
	size := int(binary.LittleEndian.Uint16(hdr[2:4]))
	if size < 8 {
		return nil
	}
	return unsafe.Slice(p, size)
}

// grantSIDAccess adds an ACCESS_ALLOWED ACE for sid on path (idempotent: skipped if an equivalent
// effective ACE is already present, which avoids re-propagating inheritance over big workspaces).
func grantSIDAccess(path string, sid []byte, mask uint32, inherit bool) error {
	for _, p := range []*syscall.LazyProc{procGetNamedSecurityInfoW, procSetNamedSecurityInfoW, procSetEntriesInAclW} {
		if err := findProc(p); err != nil {
			return err
		}
	}
	pathPtr, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return stepErr("GetNamedSecurityInfoW("+path+")", err)
	}
	var dacl *byte
	var sd *byte
	r, _, _ := procGetNamedSecurityInfoW.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		seFileObject,
		daclSecurityInformation,
		0, 0,
		uintptr(unsafe.Pointer(&dacl)),
		0,
		uintptr(unsafe.Pointer(&sd)),
	)
	if r != 0 {
		return stepErr("GetNamedSecurityInfoW("+path+")", syscall.Errno(r))
	}
	defer syscall.LocalFree(syscall.Handle(unsafe.Pointer(sd)))

	var flags byte
	inh := uint32(0)
	if inherit {
		flags = aceFlagsInheritable
		inh = subContainersObjectsInher
	}
	if dacl != nil && aclHasAce(aclBytesAt(dacl), aceTypeAccessAllowed, sid, mask, flags) {
		return nil
	}
	ea := explicitAccessW{
		AccessPermissions: mask,
		AccessMode:        grantAccessMode,
		Inheritance:       inh,
		Trustee: trusteeW{
			TrusteeForm: trusteeIsSID,
			TrusteeType: trusteeIsWellKnownGroup,
			Name:        &sid[0],
		},
	}
	var newACL *byte
	r, _, _ = procSetEntriesInAclW.Call(1, uintptr(unsafe.Pointer(&ea)), uintptr(unsafe.Pointer(dacl)), uintptr(unsafe.Pointer(&newACL)))
	runtime.KeepAlive(ea)
	runtime.KeepAlive(sid)
	if r != 0 {
		return stepErr("SetEntriesInAclW("+path+")", syscall.Errno(r))
	}
	defer syscall.LocalFree(syscall.Handle(unsafe.Pointer(newACL)))
	r, _, _ = procSetNamedSecurityInfoW.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		seFileObject,
		daclSecurityInformation,
		0, 0,
		uintptr(unsafe.Pointer(newACL)),
		0,
	)
	runtime.KeepAlive(pathPtr)
	if r != 0 {
		return stepErr("SetNamedSecurityInfoW(DACL, "+path+")", syscall.Errno(r))
	}
	return nil
}

// setLowMandatoryLabel puts a low-IL NO_WRITE_UP label (OI|CI for directories) on path, if absent.
func setLowMandatoryLabel(path string, inherit bool) error {
	for _, p := range []*syscall.LazyProc{procGetNamedSecurityInfoW, procSetNamedSecurityInfoW} {
		if err := findProc(p); err != nil {
			return err
		}
	}
	lowSID, err := parseSIDString(LowIntegritySID)
	if err != nil {
		return stepErr("SetNamedSecurityInfoW(LABEL, "+path+")", err)
	}
	pathPtr, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return stepErr("SetNamedSecurityInfoW(LABEL, "+path+")", err)
	}
	var flags byte
	if inherit {
		flags = aceFlagsInheritable
	}
	var sacl, sd *byte
	if r, _, _ := procGetNamedSecurityInfoW.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		seFileObject,
		labelSecurityInformation,
		0, 0, 0,
		uintptr(unsafe.Pointer(&sacl)),
		uintptr(unsafe.Pointer(&sd)),
	); r == 0 {
		has := sacl != nil && aclHasAce(aclBytesAt(sacl), aceTypeMandatoryLabel, lowSID, mandatoryNoWriteUp, flags)
		syscall.LocalFree(syscall.Handle(unsafe.Pointer(sd)))
		if has {
			return nil
		}
	}
	acl := buildSingleAceACL(aceTypeMandatoryLabel, flags, mandatoryNoWriteUp, lowSID)
	r, _, _ := procSetNamedSecurityInfoW.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		seFileObject,
		labelSecurityInformation,
		0, 0, 0,
		uintptr(unsafe.Pointer(&acl[0])),
	)
	runtime.KeepAlive(acl)
	runtime.KeepAlive(pathPtr)
	if r != 0 {
		return stepErr("SetNamedSecurityInfoW(LABEL, "+path+")", syscall.Errno(r))
	}
	return nil
}

// applyGrants applies a grant plan with fn. Missing optional paths are skipped; best-effort entries
// only warn; every other failure is returned (fail closed).
func applyGrants(grants []ACLGrant, fn func(ACLGrant) error) error {
	for _, g := range grants {
		if _, err := os.Stat(g.Path); err != nil {
			if g.Required {
				return stepErr("stat "+g.Source+" "+g.Path, err)
			}
			continue
		}
		if err := fn(g); err != nil {
			if g.BestEffort {
				fmt.Fprintf(os.Stderr, "kriya-win-guard: warning: %s (%s grant skipped)\n", describeFailure(err), g.Source)
				continue
			}
			return err
		}
	}
	return nil
}

// createLowILToken returns a restricted (DISABLE_MAX_PRIVILEGE) primary token lowered to Low IL.
func createLowILToken() (syscall.Token, error) {
	if err := findProc(procSetTokenInformation); err != nil {
		return 0, err
	}
	tok, err := createRestrictedUserToken()
	if err != nil {
		return 0, err
	}
	lowSID, err := parseSIDString(LowIntegritySID)
	if err != nil {
		tok.Close()
		return 0, stepErr("SetTokenInformation(TokenIntegrityLevel)", err)
	}
	tml := tokenMandatoryLabel{Label: sidAndAttributes{Sid: &lowSID[0], Attributes: seGroupIntegrity}}
	r, _, callErr := procSetTokenInformation.Call(
		uintptr(tok),
		tokenIntegrityLevelClass,
		uintptr(unsafe.Pointer(&tml)),
		unsafe.Sizeof(tml)+uintptr(len(lowSID)),
	)
	runtime.KeepAlive(tml)
	runtime.KeepAlive(lowSID)
	if r == 0 {
		tok.Close()
		return 0, stepErr("SetTokenInformation(TokenIntegrityLevel, "+LowIntegritySID+")", callErr)
	}
	return tok, nil
}

// spawnParams are the CreateProcess* inputs common to all launch modes.
type spawnParams struct {
	App, Line, Dir *uint16
	SI             syscall.StartupInfo
	Inherit        bool
	Flags          uint32
	Env            []string
}

func boolArg(b bool) uintptr {
	if b {
		return 1
	}
	return 0
}

func spawnPlain(sp spawnParams) (syscall.ProcessInformation, error) {
	var pi syscall.ProcessInformation
	si := sp.SI
	si.Cb = uint32(unsafe.Sizeof(si))
	envBlock := buildEnvBlock(sp.Env)
	flags := sp.Flags
	if len(envBlock) > 0 {
		flags |= createUnicodeEnvironment
	}
	err := syscall.CreateProcess(sp.App, sp.Line, nil, nil, sp.Inherit, flags, envBlockPtr(envBlock), sp.Dir, &si, &pi)
	runtime.KeepAlive(envBlock)
	if err != nil {
		return pi, stepErr("CreateProcessW", err)
	}
	return pi, nil
}

func spawnAsUser(tok syscall.Token, sp spawnParams) (syscall.ProcessInformation, error) {
	var pi syscall.ProcessInformation
	si := sp.SI
	si.Cb = uint32(unsafe.Sizeof(si))
	envBlock := buildEnvBlock(sp.Env)
	flags := sp.Flags
	if len(envBlock) > 0 {
		flags |= createUnicodeEnvironment
	}
	r, _, callErr := procCreateProcessAsUserW.Call(
		uintptr(tok),
		uintptr(unsafe.Pointer(sp.App)),
		uintptr(unsafe.Pointer(sp.Line)),
		0, 0,
		boolArg(sp.Inherit),
		uintptr(flags),
		uintptr(unsafe.Pointer(envBlockPtr(envBlock))),
		uintptr(unsafe.Pointer(sp.Dir)),
		uintptr(unsafe.Pointer(&si)),
		uintptr(unsafe.Pointer(&pi)),
	)
	runtime.KeepAlive(envBlock)
	runtime.KeepAlive(sp)
	if r == 0 {
		// No fallback here (audit S7): ERROR_PRIVILEGE_NOT_HELD (1314) / ACCESS_DENIED fail closed upstream.
		return pi, stepErr("CreateProcessAsUserW", callErr)
	}
	return pi, nil
}

func spawnAppContainer(sid []byte, sp spawnParams) (syscall.ProcessInformation, error) {
	var pi syscall.ProcessInformation
	for _, p := range []*syscall.LazyProc{procInitializeProcThreadAttributeList, procUpdateProcThreadAttribute, procDeleteProcThreadAttributeList} {
		if err := findProc(p); err != nil {
			return pi, err
		}
	}
	var size uintptr
	procInitializeProcThreadAttributeList.Call(0, 1, 0, uintptr(unsafe.Pointer(&size)))
	if size == 0 {
		return pi, stepErr("InitializeProcThreadAttributeList", errors.New("zero attribute list size"))
	}
	// Pointer-aligned buffer for the opaque PROC_THREAD_ATTRIBUTE_LIST.
	wordSize := unsafe.Sizeof(uintptr(0))
	attr := make([]uintptr, (size+wordSize-1)/wordSize)
	if r, _, e := procInitializeProcThreadAttributeList.Call(uintptr(unsafe.Pointer(&attr[0])), 1, 0, uintptr(unsafe.Pointer(&size))); r == 0 {
		return pi, stepErr("InitializeProcThreadAttributeList", e)
	}
	defer procDeleteProcThreadAttributeList.Call(uintptr(unsafe.Pointer(&attr[0])))

	capSID, err := parseSIDString(CapabilityInternetSID)
	if err != nil {
		return pi, stepErr("UpdateProcThreadAttribute(SECURITY_CAPABILITIES)", err)
	}
	caps := []sidAndAttributes{{Sid: &capSID[0], Attributes: seGroupEnabled}}
	sc := securityCapabilities{AppContainerSid: &sid[0], Capabilities: &caps[0], CapabilityCount: uint32(len(caps))}
	if r, _, e := procUpdateProcThreadAttribute.Call(
		uintptr(unsafe.Pointer(&attr[0])),
		0,
		procThreadAttributeSecurityCapability,
		uintptr(unsafe.Pointer(&sc)),
		unsafe.Sizeof(sc),
		0, 0,
	); r == 0 {
		return pi, stepErr("UpdateProcThreadAttribute(SECURITY_CAPABILITIES)", e)
	}

	var six startupInfoEx
	six.StartupInfo = sp.SI
	six.Cb = uint32(unsafe.Sizeof(six))
	six.AttributeList = (*byte)(unsafe.Pointer(&attr[0]))
	var envBlock []uint16
	if len(sp.Env) > 0 {
		envBlock = buildEnvBlock(ensureAppContainerEnv(sp.Env))
	}
	flags := sp.Flags | extendedStartupInfoPresent
	if len(envBlock) > 0 {
		flags |= createUnicodeEnvironment
	}
	err = syscall.CreateProcess(sp.App, sp.Line, nil, nil, sp.Inherit, flags, envBlockPtr(envBlock), sp.Dir, &six.StartupInfo, &pi)
	runtime.KeepAlive(&six)
	runtime.KeepAlive(envBlock)
	runtime.KeepAlive(attr)
	runtime.KeepAlive(sc)
	runtime.KeepAlive(caps)
	runtime.KeepAlive(capSID)
	runtime.KeepAlive(sid)
	if err != nil {
		return pi, stepErr("CreateProcessW(AppContainer)", err)
	}
	return pi, nil
}

func systemDirs() []string {
	var out []string
	for _, k := range []string{"SystemRoot", "windir", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"} {
		if v := os.Getenv(k); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func system32Cmd() string {
	root := firstNonEmpty(os.Getenv("SystemRoot"), os.Getenv("windir"), `C:\Windows`)
	return filepath.Join(root, "System32", "cmd.exe")
}

// probeSpawn starts `cmd.exe /c exit 0` suspended with the given launcher and terminates it, proving
// that the isolation mode can actually create processes on this machine.
func probeSpawn(launch func(spawnParams) (syscall.ProcessInformation, error)) error {
	cmd := system32Cmd()
	app, err := syscall.UTF16PtrFromString(cmd)
	if err != nil {
		return err
	}
	line, _ := syscall.UTF16PtrFromString(syscall.EscapeArg(cmd) + " /d /c exit 0")
	dir, _ := syscall.UTF16PtrFromString(filepath.Dir(cmd))
	sp := spawnParams{
		App:   app,
		Line:  line,
		Dir:   dir,
		Flags: createUnicodeEnvironment | createSuspended,
		Env:   ensureAppContainerEnv(withGuardLabel(nil, "probe")),
	}
	pi, err := launch(sp)
	if err != nil {
		// If a stripped host environment still triggers ERROR_ENVVAR_NOT_FOUND (203) with a custom
		// lpEnvironment block, retry once with nil Env so CreateProcessW inherits the parent block.
		if code, ok := win32Code(err); ok && code == errorEnvVarNotFound {
			sp.Env = nil
			sp.Flags = createSuspended
			pi, err = launch(sp)
		}
	}
	runtime.KeepAlive(app)
	runtime.KeepAlive(line)
	runtime.KeepAlive(dir)
	if err != nil {
		return err
	}
	_ = syscall.TerminateProcess(pi.Process, 0)
	_, _ = syscall.WaitForSingleObject(pi.Process, 1000)
	syscall.CloseHandle(pi.Thread)
	syscall.CloseHandle(pi.Process)
	return nil
}

func probeRestricted() error {
	tok, err := createRestrictedUserToken()
	if err != nil {
		return err
	}
	defer tok.Close()
	return probeSpawn(func(sp spawnParams) (syscall.ProcessInformation, error) { return spawnAsUser(tok, sp) })
}

func probeLowIL() error {
	tok, err := createLowILToken()
	if err != nil {
		return err
	}
	defer tok.Close()
	return probeSpawn(func(sp spawnParams) (syscall.ProcessInformation, error) { return spawnAsUser(tok, sp) })
}

func probeAppContainer() error {
	name := AppContainerPrefix + "probe"
	sid, err := ensureAppContainerProfile(name)
	if err != nil {
		return err
	}
	defer deleteAppContainerProfile(name)
	return probeSpawn(func(sp spawnParams) (syscall.ProcessInformation, error) { return spawnAppContainer(sid, sp) })
}
