package main

// Cross-platform (pure Go) isolation policy for kriya-win-guard.
//
// Everything in this file is OS-independent so it is exercised by `go test` on Linux/macOS CI:
//   - isolation mode parsing / labels
//   - the fail-closed vs. explicit-unguarded-fallback decision
//   - the ACL grant plan (which directories the AppContainer SID / Low-IL label is applied to)
//   - a tiny binary ACL/SID parser used to make ACL grants idempotent
//   - final probe JSON computation (honest capability reporting)
//
// Security model (audit finding S7):
//   - "restricted" (CreateRestrictedToken DISABLE_MAX_PRIVILEGE|LUA_TOKEN) only strips privileges. The
//     token still carries the user SID, so every file the user can read (SSH keys, browser profiles,
//     the Kriya vault) remains readable. It is NOT a file-isolation boundary.
//   - "lowil" (Low Integrity Level token) enforces mandatory no-write-up: the worker cannot WRITE to
//     medium-IL user files, but default mandatory labels do not restrict READ, so same-user secrets
//     remain readable. It is a write-isolation boundary only.
//   - "appcontainer" (LowBox token via PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES) evaluates every
//     DACL against the AppContainer SID + capabilities. User-profile files that do not grant
//     ALL APPLICATION PACKAGES or the container SID are denied, even though they are owned by the same
//     user. This is the only mode that reports fileIsolation=true.
//   - The argv key-file path scan in policy.go is defence in depth only; it is trivially bypassed by
//     indirection (e.g. `cd %USERPROFILE%\.ssh && type id_rsa`) and is NOT the security boundary.

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"unicode/utf16"
)

// IsolationMode selects the Windows process isolation primitive used for the worker.
type IsolationMode string

const (
	IsolationAppContainer IsolationMode = "appcontainer"
	IsolationLowIL        IsolationMode = "lowil"
	IsolationRestricted   IsolationMode = "restricted"
	// IsolationNone runs the worker with the caller's normal token (Job Object only). It is only ever
	// permitted with the explicit unguarded opt-in.
	IsolationNone IsolationMode = "none"

	DefaultIsolation = IsolationAppContainer
)

// ExitGuardFailure is the exit code used when the guard refuses to run (policy rejection or a failed
// isolation step under fail-closed semantics). Matches the existing "cannot execute" code.
const ExitGuardFailure = 126

// UnguardedEnvName / UnguardedEnvValue is the explicit environment opt-in for an unguarded fallback.
const (
	UnguardedEnvName      = "KRIYA_NATIVE_GUARD"
	UnguardedEnvValue     = "unguarded"
	AllowUnguardedFlag    = "allow-unguarded-fallback"
	AppContainerPrefix    = "kriya.worker."
	CapabilityInternetSID = "S-1-15-3-1" // internetClient
	LowIntegritySID       = "S-1-16-4096"
)

// Windows access-mask / ACE constants (needed by the pure ACL parser and grant plan; values from winnt.h).
const (
	fileGenericRead    = 0x00120089
	fileGenericWrite   = 0x00120116
	fileGenericExecute = 0x001200A0
	accessDelete       = 0x00010000
	fileDeleteChild    = 0x00000040

	// GrantMaskRO / GrantMaskRW are the access masks given to the AppContainer SID.
	GrantMaskRO = fileGenericRead | fileGenericExecute
	GrantMaskRW = fileGenericRead | fileGenericWrite | fileGenericExecute | accessDelete | fileDeleteChild

	aceTypeAccessAllowed  = 0x00
	aceTypeMandatoryLabel = 0x11
	aceFlagObjectInherit  = 0x01
	aceFlagContainerInh   = 0x02
	aceFlagInheritOnly    = 0x08
	aceFlagsInheritable   = aceFlagObjectInherit | aceFlagContainerInh
	mandatoryNoWriteUp    = 0x1

	// Win32 error 203 (0xCB): ERROR_ENVVAR_NOT_FOUND.
	errorEnvVarNotFound = 203
)

// Win32 ABI structures shared with isolation_windows.go and layout-tested across platforms.
type sidAndAttributes struct {
	Sid        *byte
	Attributes uint32
}

type securityCapabilities struct {
	AppContainerSid *byte
	Capabilities    *sidAndAttributes
	CapabilityCount uint32
	Reserved        uint32
}

type trusteeW struct {
	MultipleTrustee          uintptr
	MultipleTrusteeOperation uint32
	TrusteeForm              uint32
	TrusteeType              uint32
	Name                     *byte
}

type explicitAccessW struct {
	AccessPermissions uint32
	AccessMode        uint32
	Inheritance       uint32
	Trustee           trusteeW
}

type tokenMandatoryLabel struct {
	Label sidAndAttributes
}

// appContainerBaselineEnvKeys are the baseline Windows system and user-profile environment variables
// that CreateProcessW(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES) / BasepAppContainerEnvironmentExtension
// looks up when given a custom lpEnvironment block. Omitting them causes Win32 error 203
// (ERROR_ENVVAR_NOT_FOUND) before the child process is even created.
var appContainerBaselineEnvKeys = []string{
	"SystemRoot",
	"windir",
	"SystemDrive",
	"ComSpec",
	"USERPROFILE",
	"LOCALAPPDATA",
	"APPDATA",
	"TEMP",
	"TMP",
	"PATH",
}

// ensureAppContainerEnv guarantees that baseline Windows system/profile variables (SystemRoot, windir,
// USERPROFILE, LOCALAPPDATA, TEMP, TMP, etc.) are present in a custom environment passed to
// CreateProcessW(AppContainer), filling any missing or empty entries from the current process env.
// Existing non-empty values in env (such as scoped TMP/TEMP from scrubEnv) are preserved case-insensitively.
func ensureAppContainerEnv(env []string) []string {
	return ensureAppContainerEnvFrom(env, os.Environ())
}

func ensureAppContainerEnvFrom(env, parent []string) []string {
	out := make([]string, 0, len(env)+len(appContainerBaselineEnvKeys))
	haveNonEmpty := make(map[string]bool, len(env))
	for _, kv := range env {
		i := strings.IndexByte(kv, '=')
		if i <= 0 {
			continue
		}
		if strings.TrimSpace(kv[i+1:]) != "" {
			haveNonEmpty[strings.ToUpper(kv[:i])] = true
		}
		out = append(out, kv)
	}
	parentVal := make(map[string]string, len(appContainerBaselineEnvKeys))
	for _, kv := range parent {
		i := strings.IndexByte(kv, '=')
		if i <= 0 {
			continue
		}
		if v := kv[i+1:]; strings.TrimSpace(v) != "" {
			up := strings.ToUpper(kv[:i])
			if _, ok := parentVal[up]; !ok {
				parentVal[up] = v
			}
		}
	}
	if parentVal["SYSTEMROOT"] == "" && parentVal["WINDIR"] != "" {
		parentVal["SYSTEMROOT"] = parentVal["WINDIR"]
	}
	if parentVal["WINDIR"] == "" && parentVal["SYSTEMROOT"] != "" {
		parentVal["WINDIR"] = parentVal["SYSTEMROOT"]
	}
	if parentVal["TEMP"] == "" && parentVal["TMP"] != "" {
		parentVal["TEMP"] = parentVal["TMP"]
	}
	if parentVal["TMP"] == "" && parentVal["TEMP"] != "" {
		parentVal["TMP"] = parentVal["TEMP"]
	}

	fill := make(map[string]string)
	for _, k := range appContainerBaselineEnvKeys {
		up := strings.ToUpper(k)
		if haveNonEmpty[up] {
			continue
		}
		if v := parentVal[up]; v != "" {
			fill[up] = k + "=" + v
		}
	}
	if len(fill) == 0 {
		return out
	}
	// Replace any empty placeholder for keys we are about to fill so we never emit duplicate names.
	filtered := out[:0]
	for _, kv := range out {
		if i := strings.IndexByte(kv, '='); i > 0 {
			if _, replacing := fill[strings.ToUpper(kv[:i])]; replacing {
				continue
			}
		}
		filtered = append(filtered, kv)
	}
	out = filtered
	for _, k := range appContainerBaselineEnvKeys {
		if kv, ok := fill[strings.ToUpper(k)]; ok {
			out = append(out, kv)
		}
	}
	return out
}

// encodeWinEnvBlock builds a Windows CREATE_UNICODE_ENVIRONMENT block: UTF-16LE NUL-terminated
// KEY=VALUE strings sorted case-insensitively by key name, followed by a trailing NUL terminator.
// Callers must pass runtime.KeepAlive(block) after any Win32 CreateProcess* call that uses &block[0].
func encodeWinEnvBlock(env []string) []uint16 {
	if len(env) == 0 {
		return nil
	}
	e := make([]string, 0, len(env))
	for _, kv := range env {
		if strings.ContainsRune(kv, 0) || strings.IndexByte(kv, '=') <= 0 {
			continue
		}
		e = append(e, kv)
	}
	if len(e) == 0 {
		return nil
	}
	keyUpper := func(kv string) string {
		return strings.ToUpper(kv[:strings.IndexByte(kv, '=')])
	}
	sort.SliceStable(e, func(i, j int) bool { return keyUpper(e[i]) < keyUpper(e[j]) })
	var b []uint16
	for _, kv := range e {
		b = append(b, utf16.Encode([]rune(kv))...)
		b = append(b, 0)
	}
	b = append(b, 0)
	return b
}

// parseIsolationMode validates an --isolation value. Empty selects the default (appcontainer).
func parseIsolationMode(s string) (IsolationMode, error) {
	switch IsolationMode(strings.ToLower(strings.TrimSpace(s))) {
	case "":
		return DefaultIsolation, nil
	case IsolationAppContainer:
		return IsolationAppContainer, nil
	case IsolationLowIL:
		return IsolationLowIL, nil
	case IsolationRestricted:
		return IsolationRestricted, nil
	case IsolationNone:
		return IsolationNone, nil
	}
	return "", fmt.Errorf("invalid --isolation %q (use appcontainer, lowil, or restricted)", s)
}

// guardLabel is the honest KRIYA_NATIVE_GUARD value exported to the worker for the mode actually in force.
// Never "unguarded" (that value is the opt-in switch and must not propagate to nested launches).
func guardLabel(m IsolationMode) string {
	switch m {
	case IsolationAppContainer:
		return "appcontainer"
	case IsolationLowIL:
		return "win-lowil"
	case IsolationRestricted:
		return "win-restricted"
	}
	return "win-unguarded"
}

// fileIsolationFor reports whether a mode actually denies same-user reads of non-granted user files.
func fileIsolationFor(m IsolationMode) bool { return m == IsolationAppContainer }

// writeIsolationFor reports whether a mode denies writes to non-granted same-user files.
func writeIsolationFor(m IsolationMode) bool {
	return m == IsolationAppContainer || m == IsolationLowIL
}

// unguardedOptIn reports whether the caller explicitly allowed an unguarded fallback and from where.
func unguardedOptIn(flag bool, envVal string) (bool, string) {
	if flag {
		return true, "--" + AllowUnguardedFlag
	}
	if strings.EqualFold(strings.TrimSpace(envVal), UnguardedEnvValue) {
		return true, UnguardedEnvName + "=" + UnguardedEnvValue
	}
	return false, ""
}

// appContainerNameFor derives a stable AppContainer profile name (<= 64 chars) from a seed (workspace).
func appContainerNameFor(seed string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(seed))))
	return AppContainerPrefix + hex.EncodeToString(sum[:])[:16]
}

// appContainerSeed builds the profile seed from the normalized home + worker cwd, so each workspace gets
// its own container SID and ACL grants for one workspace never leak into another workspace's container.
func appContainerSeed(home, cwd string) string {
	return normWinPath(home) + "|" + normWinPath(cwd)
}

// StepError records which Win32 isolation step failed.
type StepError struct {
	Step string
	Err  error
}

func (e *StepError) Error() string { return e.Step + ": " + e.Err.Error() }
func (e *StepError) Unwrap() error { return e.Err }

func stepErr(step string, err error) error {
	if err == nil {
		err = errors.New("unknown error")
	}
	return &StepError{Step: step, Err: err}
}

// hresultError is a non-Win32-facility HRESULT failure.
type hresultError uint32

func (h hresultError) Error() string { return fmt.Sprintf("HRESULT 0x%08X", uint32(h)) }

// hresultToError converts an HRESULT into an error (nil on success). FACILITY_WIN32 values are mapped
// back to syscall.Errno so the Win32 error number is reported.
func hresultToError(hr uint32) error {
	if int32(hr) >= 0 {
		return nil
	}
	if hr&0xFFFF0000 == 0x80070000 {
		return syscall.Errno(hr & 0xFFFF)
	}
	return hresultError(hr)
}

// win32Code extracts a Win32 error number from an error chain.
func win32Code(err error) (uint32, bool) {
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return uint32(errno), true
	}
	var hr hresultError
	if errors.As(err, &hr) {
		return uint32(hr), true
	}
	return 0, false
}

// describeFailure renders "<step> failed (Win32 error N (0xN): text)".
func describeFailure(err error) string {
	step := "isolation setup"
	inner := err
	var se *StepError
	if errors.As(err, &se) {
		step = se.Step
		inner = se.Err
	}
	if code, ok := win32Code(inner); ok {
		return fmt.Sprintf("%s failed (Win32 error %d (0x%X): %v)", step, code, code, inner)
	}
	return fmt.Sprintf("%s failed (%v)", step, inner)
}

// FailureDecision is the result of the fail-closed policy for a failed isolation step.
type FailureDecision struct {
	Fallback bool   // true only with explicit opt-in: continue unguarded
	ExitCode int    // exit code when !Fallback
	Message  string // stderr text (without the "kriya-win-guard: " prefix)
}

// decideGuardFailure implements the S7 fail-closed rule: a failed Job Object / token / AppContainer /
// ACL step NEVER silently degrades. Without an explicit opt-in the guard exits ExitGuardFailure.
func decideGuardFailure(err error, mode IsolationMode, allowUnguarded bool, optInSource string) FailureDecision {
	what := describeFailure(err)
	if allowUnguarded {
		return FailureDecision{
			Fallback: true,
			Message: fmt.Sprintf("WARNING: %s; running the command UNGUARDED (no %q isolation) because %s is set",
				what, string(mode), optInSource),
		}
	}
	return FailureDecision{
		Fallback: false,
		ExitCode: ExitGuardFailure,
		Message: fmt.Sprintf("FAIL-CLOSED: %s; refusing to run the command without %q isolation "+
			"(set %s=%s or pass --%s to explicitly allow an unguarded fallback)",
			what, string(mode), UnguardedEnvName, UnguardedEnvValue, AllowUnguardedFlag),
	}
}

// ACLGrant is one entry of the AppContainer / Low-IL grant plan.
type ACLGrant struct {
	Path       string // original (cleaned, backslash) path
	Write      bool   // RW (true) or RO (false)
	Inherit    bool   // OI|CI inheritable ACE (directories)
	Required   bool   // cwd / tmp: must exist and be granted
	BestEffort bool   // failure is only a warning (executable directory)
	Source     string // cwd | tmp | rw | ro | exe
}

// Mask returns the access mask granted to the AppContainer SID for this entry.
func (g ACLGrant) Mask() uint32 {
	if g.Write {
		return GrantMaskRW
	}
	return GrantMaskRO
}

func cleanWinPath(p string) string {
	s := strings.ReplaceAll(strings.TrimSpace(p), "/", `\`)
	if len(s) > 3 && strings.HasSuffix(s, `\`) {
		s = strings.TrimRight(s, `\`)
	}
	return s
}

// isWinVolumeRoot reports drive roots (C:\), bare rooted (\) and UNC share roots (\\server\share).
func isWinVolumeRoot(p string) bool {
	n := normWinPath(p)
	if n == "" || n == `\` {
		return true
	}
	if len(n) <= 3 && len(n) >= 2 && n[1] == ':' {
		return true
	}
	if strings.HasPrefix(n, `\\`) {
		parts := strings.Split(strings.TrimPrefix(n, `\\`), `\`)
		return len(parts) <= 2
	}
	return false
}

func withinAnyWin(p string, bases []string) bool {
	for _, b := range bases {
		if strings.TrimSpace(b) != "" && withinWinPath(p, b) {
			return true
		}
	}
	return false
}

// checkGrantSafe refuses grants that would re-expose user secrets to the isolated worker: volume roots,
// the user's home (or any ancestor of it), anything inside a blocked path, or any ancestor of a blocked
// path (an inheritable ACE there would flow down into ~/.ssh, browser profiles or the vault).
func checkGrantSafe(p, home string, blocked []string) error {
	if !isWinAbs(p) {
		return fmt.Errorf("grant %q is not an absolute Windows path", p)
	}
	candidates := []string{p}
	if r := resolveRealPath(p); r != "" && normWinPath(r) != normWinPath(p) {
		candidates = append(candidates, r)
	}
	for _, c := range candidates {
		if isWinVolumeRoot(c) {
			return fmt.Errorf("grant %q is a volume root", p)
		}
		if home != "" && withinWinPath(home, c) {
			return fmt.Errorf("grant %q is the user home or an ancestor of it", p)
		}
		for _, b := range blocked {
			if strings.TrimSpace(b) == "" {
				continue
			}
			if withinWinPath(c, b) {
				return fmt.Errorf("grant %q is inside blocked secret path %q", p, b)
			}
			if withinWinPath(b, c) {
				return fmt.Errorf("grant %q is an ancestor of blocked secret path %q", p, b)
			}
		}
	}
	return nil
}

// GrantPlanInput is everything needed to compute the grant plan.
type GrantPlanInput struct {
	Cwd, TmpDir string
	RW, RO      []string
	Home        string
	Blocked     []string
	// ExePath is the resolved executable (or .cmd/.bat script). Its directory is granted RX on a
	// best-effort basis unless it lives under a system directory already readable by
	// ALL APPLICATION PACKAGES (SystemDirs).
	ExePath    string
	SystemDirs []string
}

// buildGrantPlan computes the ordered (parent-first) list of ACL grants. Any unsafe cwd/tmp/rw/ro grant
// is a hard error (fail closed): we never widen the container's view to include user secrets.
func buildGrantPlan(in GrantPlanInput) ([]ACLGrant, error) {
	type entry struct {
		g   ACLGrant
		key string
	}
	byKey := map[string]*entry{}
	var order []string
	add := func(p string, write, required bool, src string) error {
		c := cleanWinPath(p)
		if c == "" {
			return nil
		}
		if err := checkGrantSafe(c, in.Home, in.Blocked); err != nil {
			return fmt.Errorf("%s: %w", src, err)
		}
		k := normWinPath(c)
		if e, ok := byKey[k]; ok {
			e.g.Write = e.g.Write || write
			e.g.Required = e.g.Required || required
			return nil
		}
		byKey[k] = &entry{key: k, g: ACLGrant{Path: c, Write: write, Inherit: true, Required: required, Source: src}}
		order = append(order, k)
		return nil
	}
	if in.Cwd != "" {
		if err := add(in.Cwd, true, true, "cwd"); err != nil {
			return nil, err
		}
	}
	if in.TmpDir != "" {
		if err := add(in.TmpDir, true, true, "tmp"); err != nil {
			return nil, err
		}
	}
	for _, p := range in.RW {
		if err := add(p, true, false, "rw"); err != nil {
			return nil, err
		}
	}
	for _, p := range in.RO {
		if err := add(p, false, false, "ro"); err != nil {
			return nil, err
		}
	}

	out := make([]ACLGrant, 0, len(order)+1)
	sort.Strings(order)
	for _, k := range order {
		out = append(out, byKey[k].g)
	}

	// Executable: best effort, never fatal, never widens beyond a safe directory.
	if exe := cleanWinPath(in.ExePath); exe != "" && isWinAbs(exe) && !withinAnyWin(exe, in.SystemDirs) {
		covered := false
		for _, g := range out {
			if g.Inherit && withinWinPath(exe, g.Path) {
				covered = true
				break
			}
		}
		if !covered {
			if dir := winParent(exe); dir != "" && checkGrantSafe(dir, in.Home, in.Blocked) == nil {
				out = append(out, ACLGrant{Path: dir, Inherit: true, BestEffort: true, Source: "exe"})
			} else if checkGrantSafe(exe, in.Home, in.Blocked) == nil {
				out = append(out, ACLGrant{Path: exe, Inherit: false, BestEffort: true, Source: "exe"})
			}
		}
	}
	return out, nil
}

// lowILLabelPlan returns only the writable grants (Low-IL needs a low mandatory label to write there;
// reads are already permitted by the default no-write-up policy).
func lowILLabelPlan(grants []ACLGrant) []ACLGrant {
	var out []ACLGrant
	for _, g := range grants {
		if g.Write {
			out = append(out, g)
		}
	}
	return out
}

// parseSIDString converts "S-1-<auth>-<sub>..." into its binary SID representation.
func parseSIDString(s string) ([]byte, error) {
	parts := strings.Split(strings.ToUpper(strings.TrimSpace(s)), "-")
	if len(parts) < 3 || parts[0] != "S" || parts[1] != "1" {
		return nil, fmt.Errorf("invalid SID %q", s)
	}
	auth, err := strconv.ParseUint(parts[2], 10, 48)
	if err != nil {
		return nil, fmt.Errorf("invalid SID authority in %q", s)
	}
	subs := parts[3:]
	if len(subs) > 15 {
		return nil, fmt.Errorf("too many SID sub-authorities in %q", s)
	}
	b := make([]byte, 8+4*len(subs))
	b[0] = 1
	b[1] = byte(len(subs))
	for i := 0; i < 6; i++ {
		b[2+i] = byte(auth >> (8 * (5 - i)))
	}
	for i, sub := range subs {
		v, err := strconv.ParseUint(sub, 10, 32)
		if err != nil {
			return nil, fmt.Errorf("invalid SID sub-authority in %q", s)
		}
		binary.LittleEndian.PutUint32(b[8+4*i:], uint32(v))
	}
	return b, nil
}

func sidLen(b []byte) int {
	if len(b) < 8 {
		return 0
	}
	return 8 + 4*int(b[1])
}

// aclHasAce reports whether a binary ACL already contains an effective (non inherit-only) ACE of
// aceType for sid whose mask is a superset of mask and whose flags include requireFlags. Used to make
// the ACL grants idempotent so repeated launches don't re-propagate inheritance over the workspace.
func aclHasAce(acl []byte, aceType byte, sid []byte, mask uint32, requireFlags byte) bool {
	if len(acl) < 8 || sidLen(sid) == 0 || len(sid) < sidLen(sid) {
		return false
	}
	want := sid[:sidLen(sid)]
	size := int(binary.LittleEndian.Uint16(acl[2:4]))
	if size > len(acl) {
		size = len(acl)
	}
	count := int(binary.LittleEndian.Uint16(acl[4:6]))
	off := 8
	for i := 0; i < count && off+8 <= size; i++ {
		typ := acl[off]
		flags := acl[off+1]
		aceSize := int(binary.LittleEndian.Uint16(acl[off+2 : off+4]))
		if aceSize < 8 || off+aceSize > size {
			return false
		}
		if typ == aceType && flags&aceFlagInheritOnly == 0 && flags&requireFlags == requireFlags {
			m := binary.LittleEndian.Uint32(acl[off+4 : off+8])
			sidBytes := acl[off+8 : off+aceSize]
			if m&mask == mask && len(sidBytes) >= len(want) && string(sidBytes[:len(want)]) == string(want) {
				return true
			}
		}
		off += aceSize
	}
	return false
}

// genericAll as a token's default access list has it: everything, for whatever kind of object it is.
const genericAll uint32 = 0x10000000

// daclWithUser returns the access list (nil: an empty one) with full access for sid added at its end, or as it is when
// sid has that already.
func daclWithUser(acl, sid []byte) []byte {
	if aclHasAce(acl, aceTypeAccessAllowed, sid, genericAll, 0) {
		return acl
	}
	one := buildSingleAceACL(aceTypeAccessAllowed, 0, genericAll, sid)
	if len(acl) < 8 {
		return one
	}
	size := min(int(binary.LittleEndian.Uint16(acl[2:4])), len(acl))
	out := append(append([]byte{}, acl[:size]...), one[8:]...)
	binary.LittleEndian.PutUint16(out[2:4], uint16(len(out)))
	binary.LittleEndian.PutUint16(out[4:6], binary.LittleEndian.Uint16(acl[4:6])+1)
	return out
}

// modeStrength orders modes from strongest to weakest.
var modeStrength = []IsolationMode{IsolationAppContainer, IsolationLowIL, IsolationRestricted}

func modeUsable(res ProbeResult, m IsolationMode) bool {
	switch m {
	case IsolationAppContainer:
		return res.AppContainer
	case IsolationLowIL:
		return res.LowIntegrity
	case IsolationRestricted:
		return res.RestrictedToken
	case IsolationNone:
		return true
	}
	return false
}

// finalizeProbe computes the derived probe fields honestly: isolation (strongest usable mode),
// fileIsolation/writeIsolation (for the requested mode, only if it is usable), ok and reason.
func finalizeProbe(res ProbeResult, requested IsolationMode) ProbeResult {
	res.RequestedIsolation = string(requested)
	res.Isolation = "none"
	for _, m := range modeStrength {
		if modeUsable(res, m) {
			res.Isolation = string(m)
			break
		}
	}
	reqOK := requested != IsolationNone && modeUsable(res, requested)
	res.FileIsolation = reqOK && fileIsolationFor(requested)
	res.WriteIsolation = reqOK && writeIsolationFor(requested)
	jobOK := res.JobObject && res.KillOnJobClose
	res.OK = jobOK && reqOK

	var why []string
	if !jobOK {
		why = append(why, "Windows Job Object (KILL_ON_JOB_CLOSE) unavailable")
	}
	if !reqOK {
		if requested == IsolationNone {
			why = append(why, "isolation \"none\" is never reported as usable")
		} else {
			why = append(why, fmt.Sprintf("requested isolation %q unavailable (strongest usable: %s)", requested, res.Isolation))
		}
	}
	if len(res.Failures) > 0 {
		why = append(why, strings.Join(res.Failures, "; "))
	}
	switch {
	case !res.OK:
		if res.Reason != "" {
			why = append([]string{res.Reason}, why...)
		}
		res.Reason = strings.Join(why, "; ")
	case requested == IsolationAppContainer:
		res.Reason = "AppContainer (LowBox, capability internetClient only) + Job Object: same-user files outside granted directories are denied"
	case requested == IsolationLowIL:
		res.Reason = "Low Integrity token + Job Object: writes outside labelled directories denied, but same-user file READS (SSH keys, browser profiles, vault) are NOT blocked"
	default:
		res.Reason = "Restricted Token + Job Object only: does NOT block reads or writes of same-user files (SSH keys, browser profiles, vault); argv path scan is defence in depth only"
	}
	return res
}

// buildSingleAceACL builds a binary ACL (ACL_REVISION 2) holding exactly one ACE with the
// ACCESS_ALLOWED / SYSTEM_MANDATORY_LABEL layout (header, mask, SID). Used for the Low-IL label SACL.
func buildSingleAceACL(aceType, flags byte, mask uint32, sid []byte) []byte {
	sl := sidLen(sid)
	aceSize := 8 + sl
	aceSize = (aceSize + 3) &^ 3
	total := 8 + aceSize
	b := make([]byte, total)
	b[0] = 2 // ACL_REVISION
	binary.LittleEndian.PutUint16(b[2:4], uint16(total))
	binary.LittleEndian.PutUint16(b[4:6], 1)
	b[8] = aceType
	b[9] = flags
	binary.LittleEndian.PutUint16(b[10:12], uint16(aceSize))
	binary.LittleEndian.PutUint32(b[12:16], mask)
	copy(b[16:], sid[:sl])
	return b
}
