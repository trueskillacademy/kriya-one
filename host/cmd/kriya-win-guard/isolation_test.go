package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"syscall"
	"testing"
	"unicode/utf16"
	"unsafe"
)

func TestParseIsolationMode(t *testing.T) {
	cases := map[string]IsolationMode{
		"":              IsolationAppContainer,
		"appcontainer":  IsolationAppContainer,
		" AppContainer": IsolationAppContainer,
		"lowil":         IsolationLowIL,
		"restricted":    IsolationRestricted,
		"none":          IsolationNone,
	}
	for in, want := range cases {
		got, err := parseIsolationMode(in)
		if err != nil || got != want {
			t.Errorf("parseIsolationMode(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"sandbox", "low", "unguarded"} {
		if _, err := parseIsolationMode(bad); err == nil {
			t.Errorf("parseIsolationMode(%q) should fail", bad)
		}
	}
	if DefaultIsolation != IsolationAppContainer {
		t.Fatalf("default isolation must be appcontainer")
	}
}

func TestUnguardedOptIn(t *testing.T) {
	if ok, _ := unguardedOptIn(false, ""); ok {
		t.Fatal("no opt-in expected")
	}
	if ok, _ := unguardedOptIn(false, "appcontainer"); ok {
		t.Fatal("KRIYA_NATIVE_GUARD=appcontainer must not opt in")
	}
	if ok, src := unguardedOptIn(false, " Unguarded "); !ok || src != "KRIYA_NATIVE_GUARD=unguarded" {
		t.Fatalf("env opt-in: %v %q", ok, src)
	}
	if ok, src := unguardedOptIn(true, ""); !ok || src != "--allow-unguarded-fallback" {
		t.Fatalf("flag opt-in: %v %q", ok, src)
	}
}

func TestDecideGuardFailureFailsClosed(t *testing.T) {
	// ERROR_PRIVILEGE_NOT_HELD from CreateProcessAsUserW used to silently fall back to CreateProcess.
	err := stepErr("CreateProcessAsUserW", syscall.Errno(1314))
	d := decideGuardFailure(err, IsolationRestricted, false, "")
	if d.Fallback || d.ExitCode != ExitGuardFailure {
		t.Fatalf("expected fail closed, got %+v", d)
	}
	for _, want := range []string{"FAIL-CLOSED", "CreateProcessAsUserW failed", "Win32 error 1314", "KRIYA_NATIVE_GUARD=unguarded", "--allow-unguarded-fallback", `"restricted"`} {
		if !strings.Contains(d.Message, want) {
			t.Errorf("message %q missing %q", d.Message, want)
		}
	}
	// ACCESS_DENIED during AppContainer creation: also fail closed.
	d = decideGuardFailure(stepErr("CreateAppContainerProfile(kriya.worker.x)", hresultToError(0x80070005)), IsolationAppContainer, false, "")
	if d.Fallback || !strings.Contains(d.Message, "Win32 error 5 ") {
		t.Fatalf("expected fail closed w/ errno 5: %+v", d)
	}
	// Wrapped non-step errors still fail closed.
	d = decideGuardFailure(fmt.Errorf("wrapped: %w", errors.New("boom")), IsolationLowIL, false, "")
	if d.Fallback || !strings.Contains(d.Message, "isolation setup failed") {
		t.Fatalf("unexpected: %+v", d)
	}
	// Explicit opt-in: loud fallback.
	d = decideGuardFailure(err, IsolationAppContainer, true, "KRIYA_NATIVE_GUARD=unguarded")
	if !d.Fallback || !strings.Contains(d.Message, "UNGUARDED") || !strings.Contains(d.Message, "KRIYA_NATIVE_GUARD=unguarded") {
		t.Fatalf("expected loud fallback: %+v", d)
	}
}

func TestHresultToError(t *testing.T) {
	if hresultToError(0) != nil {
		t.Fatal("S_OK must be nil")
	}
	if e := hresultToError(0x800700B7); !errors.Is(e, syscall.Errno(183)) {
		t.Fatalf("ALREADY_EXISTS -> %v", e)
	}
	if code, ok := win32Code(hresultToError(0x80004005)); !ok || code != 0x80004005 {
		t.Fatalf("E_FAIL -> %x %v", code, ok)
	}
}

func TestAppContainerName(t *testing.T) {
	a := appContainerNameFor(appContainerSeed(`C:\Users\Alice`, `C:\Users\Alice\Kriya\ws1`))
	b := appContainerNameFor(appContainerSeed(`c:/users/alice`, `C:\USERS\ALICE\KRIYA\WS1\`))
	c := appContainerNameFor(appContainerSeed(`C:\Users\Alice`, `C:\Users\Alice\Kriya\ws2`))
	if a != b {
		t.Errorf("name must be stable across path spelling: %s vs %s", a, b)
	}
	if a == c {
		t.Errorf("different workspaces must get different containers")
	}
	if !strings.HasPrefix(a, "kriya.worker.") || len(a) > 64 || len(a) != len("kriya.worker.")+16 {
		t.Errorf("bad name %q", a)
	}
}

func grantInputFixture() GrantPlanInput {
	return GrantPlanInput{
		Cwd:    `C:\Users\Alice\Kriya\assistant\shared`,
		TmpDir: `C:\Users\Alice\Kriya\tmp\w1`,
		RW:     []string{`C:\Users\Alice\Kriya\assistant\shared\out`, `D:\scratch`},
		RO:     []string{`C:\Users\Alice\Kriya\assistant\shared`, `C:\tools\bin`},
		Home:   `C:\Users\Alice`,
		Blocked: []string{
			`C:\Users\Alice\.ssh`,
			`C:\Users\Alice\Kriya\assistant\agent\state`,
			`C:\Users\Alice\AppData\Local\Google\Chrome`,
		},
		ExePath:    `C:\Program Files\nodejs\node.exe`,
		SystemDirs: []string{`C:\Windows`, `C:\Program Files`, `C:\Program Files (x86)`},
	}
}

func TestBuildGrantPlan(t *testing.T) {
	plan, err := buildGrantPlan(grantInputFixture())
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]ACLGrant{}
	for _, g := range plan {
		got[normWinPath(g.Path)] = g
	}
	cwd := got[normWinPath(`C:\Users\Alice\Kriya\assistant\shared`)]
	if !cwd.Write || !cwd.Required || !cwd.Inherit || cwd.Mask() != GrantMaskRW {
		t.Errorf("cwd must be required RW inheritable (rw wins over ro): %+v", cwd)
	}
	if g := got[normWinPath(`C:\Users\Alice\Kriya\tmp\w1`)]; !g.Write || !g.Required {
		t.Errorf("tmp must be required RW: %+v", g)
	}
	if g, ok := got[normWinPath(`C:\tools\bin`)]; !ok || g.Write || g.Mask() != GrantMaskRO {
		t.Errorf("ro grant wrong: %+v", g)
	}
	if g := got[normWinPath(`D:\scratch`)]; !g.Write || g.Required {
		t.Errorf("rw grant wrong: %+v", g)
	}
	if _, ok := got[normWinPath(`C:\Program Files\nodejs`)]; ok {
		t.Errorf("system dir executable must not be ACL-modified")
	}
	if GrantMaskRO&0x00120116 == 0x00120116 {
		t.Errorf("RO mask must not include FILE_GENERIC_WRITE")
	}
	// Parent-first ordering so children inherit and idempotency skips them.
	for i := 1; i < len(plan); i++ {
		if !plan[i].BestEffort && normWinPath(plan[i-1].Path) > normWinPath(plan[i].Path) {
			t.Errorf("plan not sorted: %v", plan)
		}
	}
	// Low-IL labels only on writable entries.
	for _, g := range lowILLabelPlan(plan) {
		if !g.Write {
			t.Errorf("lowil label plan contains RO entry %+v", g)
		}
	}
}

func TestBuildGrantPlanRejectsSecretExposure(t *testing.T) {
	bad := []struct {
		name   string
		mutate func(*GrantPlanInput)
	}{
		{"cwd is home", func(in *GrantPlanInput) { in.Cwd = `C:\Users\Alice` }},
		{"ro ancestor of home", func(in *GrantPlanInput) { in.RO = []string{`C:\Users`} }},
		{"rw drive root", func(in *GrantPlanInput) { in.RW = []string{`D:\`} }},
		{"rw unc share root", func(in *GrantPlanInput) { in.RW = []string{`\\server\share`} }},
		{"ro inside .ssh", func(in *GrantPlanInput) { in.RO = []string{`C:\Users\Alice\.ssh\keys`} }},
		{"cwd ancestor of vault", func(in *GrantPlanInput) { in.Cwd = `C:\Users\Alice\Kriya\assistant` }},
		{"tmp inside chrome", func(in *GrantPlanInput) { in.TmpDir = `C:\Users\Alice\AppData\Local\Google\Chrome\tmp` }},
		{"relative", func(in *GrantPlanInput) { in.RW = []string{`work\dir`} }},
	}
	for _, c := range bad {
		in := grantInputFixture()
		c.mutate(&in)
		if _, err := buildGrantPlan(in); err == nil {
			t.Errorf("%s: expected grant plan rejection", c.name)
		}
	}
}

func TestBuildGrantPlanExecutable(t *testing.T) {
	in := grantInputFixture()
	in.ExePath = `C:\Users\Alice\AppData\Local\Programs\nodejs\node.exe`
	plan, err := buildGrantPlan(in)
	if err != nil {
		t.Fatal(err)
	}
	last := plan[len(plan)-1]
	if !last.BestEffort || last.Write || !last.Inherit || normWinPath(last.Path) != normWinPath(`C:\Users\Alice\AppData\Local\Programs\nodejs`) {
		t.Errorf("expected best-effort RX dir grant, got %+v", last)
	}
	// Executable directly in home: grant only the file, never the home directory.
	in.ExePath = `C:\Users\Alice\tool.exe`
	plan, _ = buildGrantPlan(in)
	last = plan[len(plan)-1]
	if last.Inherit || normWinPath(last.Path) != normWinPath(`C:\Users\Alice\tool.exe`) {
		t.Errorf("expected file-only grant, got %+v", last)
	}
	// Executable already under a granted inheritable dir: no extra grant.
	in.ExePath = `C:\Users\Alice\Kriya\assistant\shared\node_modules\.bin\x.cmd`
	n := len(plan)
	plan, _ = buildGrantPlan(in)
	if len(plan) != n-1 {
		t.Errorf("expected no exe grant when covered, got %v", plan)
	}
	// Executable inside a blocked path: never granted.
	in.ExePath = `C:\Users\Alice\.ssh\evil.exe`
	plan, _ = buildGrantPlan(in)
	for _, g := range plan {
		if g.Source == "exe" {
			t.Errorf("blocked exe granted: %+v", g)
		}
	}
}

func TestSIDAndACLParsing(t *testing.T) {
	low, err := parseSIDString("S-1-16-4096")
	if err != nil {
		t.Fatal(err)
	}
	wantLow := []byte{1, 1, 0, 0, 0, 0, 0, 16, 0x00, 0x10, 0, 0}
	if string(low) != string(wantLow) {
		t.Fatalf("S-1-16-4096 = %v", low)
	}
	inet, _ := parseSIDString(CapabilityInternetSID)
	if len(inet) != 16 || inet[7] != 15 || inet[1] != 2 {
		t.Fatalf("internetClient SID = %v", inet)
	}
	if _, err := parseSIDString("X-1-2"); err == nil {
		t.Fatal("bad SID accepted")
	}

	acl := buildSingleAceACL(aceTypeMandatoryLabel, aceFlagsInheritable, mandatoryNoWriteUp, low)
	if len(acl) != 28 || acl[0] != 2 {
		t.Fatalf("label ACL = %v", acl)
	}
	if !aclHasAce(acl, aceTypeMandatoryLabel, low, mandatoryNoWriteUp, aceFlagsInheritable) {
		t.Fatal("label ACE not found")
	}
	if aclHasAce(acl, aceTypeAccessAllowed, low, mandatoryNoWriteUp, 0) {
		t.Fatal("wrong ACE type matched")
	}
	if aclHasAce(acl, aceTypeMandatoryLabel, inet, mandatoryNoWriteUp, 0) {
		t.Fatal("wrong SID matched")
	}

	appSID, _ := parseSIDString("S-1-15-2-1-2-3-4-5-6-7")
	allow := buildSingleAceACL(aceTypeAccessAllowed, aceFlagsInheritable, GrantMaskRO, appSID)
	if !aclHasAce(allow, aceTypeAccessAllowed, appSID, GrantMaskRO, aceFlagsInheritable) {
		t.Fatal("RO ACE not found")
	}
	if aclHasAce(allow, aceTypeAccessAllowed, appSID, GrantMaskRW, aceFlagsInheritable) {
		t.Fatal("RO ACE must not satisfy RW")
	}
	inheritOnly := buildSingleAceACL(aceTypeAccessAllowed, aceFlagsInheritable|aceFlagInheritOnly, GrantMaskRW, appSID)
	if aclHasAce(inheritOnly, aceTypeAccessAllowed, appSID, GrantMaskRO, 0) {
		t.Fatal("inherit-only ACE must not count")
	}
	if aclHasAce(allow[:10], aceTypeAccessAllowed, appSID, GrantMaskRO, 0) {
		t.Fatal("truncated ACL must not match")
	}
}

func TestFinalizeProbeHonesty(t *testing.T) {
	base := ProbeResult{Platform: "windows", Version: GuardVersion, JobObject: true, KillOnJobClose: true, JobMemoryLimit: true, RestrictedToken: true, LowIntegrity: true, AppContainer: true}

	r := finalizeProbe(base, IsolationAppContainer)
	if !r.OK || r.Isolation != "appcontainer" || !r.FileIsolation || !r.WriteIsolation {
		t.Errorf("appcontainer probe: %+v", r)
	}

	r = finalizeProbe(base, IsolationLowIL)
	if !r.OK || r.FileIsolation || !r.WriteIsolation || !strings.Contains(r.Reason, "NOT blocked") {
		t.Errorf("lowil must not claim file isolation: %+v", r)
	}

	r = finalizeProbe(base, IsolationRestricted)
	if !r.OK || r.FileIsolation || r.WriteIsolation || !strings.Contains(r.Reason, "does NOT block") {
		t.Errorf("restricted must not claim isolation: %+v", r)
	}

	noAC := base
	noAC.AppContainer = false
	noAC.Failures = []string{"appContainer: CreateAppContainerProfile failed (Win32 error 5 (0x5): Access is denied.)"}
	r = finalizeProbe(noAC, IsolationAppContainer)
	if r.OK || r.FileIsolation || r.Isolation != "lowil" || !strings.Contains(r.Reason, "CreateAppContainerProfile") {
		t.Errorf("unusable default appcontainer must be ok=false with reason: %+v", r)
	}

	noJob := base
	noJob.JobObject, noJob.KillOnJobClose = false, false
	if r = finalizeProbe(noJob, IsolationAppContainer); r.OK {
		t.Errorf("no job object must not be ok: %+v", r)
	}

	none := ProbeResult{Platform: "linux", Reason: "requires Windows"}
	r = finalizeProbe(none, IsolationAppContainer)
	if r.OK || r.Isolation != "none" || !strings.HasPrefix(r.Reason, "requires Windows") {
		t.Errorf("non-windows probe: %+v", r)
	}

	// JSON shape: Node reads ok/jobObject/killOnJobClose/jobMemoryLimit/restrictedToken/reason.
	b, _ := json.Marshal(finalizeProbe(base, IsolationAppContainer))
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"ok", "platform", "version", "jobObject", "killOnJobClose", "jobMemoryLimit", "restrictedToken", "lowIntegrity", "appContainer", "isolation", "requestedIsolation", "fileIsolation", "writeIsolation", "reason"} {
		if _, ok := m[k]; !ok {
			t.Errorf("probe JSON missing %q: %s", k, b)
		}
	}
}

func TestWithGuardLabelNeverPropagatesOptIn(t *testing.T) {
	env := withGuardLabel([]string{"kriya_native_guard=unguarded", "A=1"}, "unguarded")
	j := strings.Join(env, "\n")
	if strings.Contains(strings.ToLower(j), "=unguarded") || !strings.Contains(j, "KRIYA_NATIVE_GUARD=win-unguarded") {
		t.Fatalf("withGuardLabel: %q", j)
	}
}

func TestEnsureAppContainerEnv(t *testing.T) {
	parent := []string{
		"SystemRoot=C:\\Windows",
		"windir=C:\\Windows",
		"SystemDrive=C:",
		"ComSpec=C:\\Windows\\System32\\cmd.exe",
		"USERPROFILE=C:\\Users\\runneradmin",
		"LOCALAPPDATA=C:\\Users\\runneradmin\\AppData\\Local",
		"APPDATA=C:\\Users\\runneradmin\\AppData\\Roaming",
		"TEMP=C:\\Users\\runneradmin\\AppData\\Local\\Temp",
		"TMP=C:\\Users\\runneradmin\\AppData\\Local\\Temp",
		"PATH=C:\\Windows\\System32",
		"AWS_SECRET_ACCESS_KEY=must-not-copy",
		"GITHUB_TOKEN=must-not-copy-gh",
	}

	// Minimal probe env (the exact trigger for Win32 error 203 ERROR_ENVVAR_NOT_FOUND) must gain all
	// baseline system/profile vars without pulling secrets from parent.
	probeIn := withGuardLabel(nil, "probe")
	origCopy := append([]string{}, probeIn...)
	got := ensureAppContainerEnvFrom(probeIn, parent)
	if len(probeIn) != len(origCopy) || probeIn[0] != origCopy[0] {
		t.Fatalf("ensureAppContainerEnvFrom mutated input slice: %v", probeIn)
	}
	gotMap := map[string]string{}
	for _, kv := range got {
		k, v, ok := strings.Cut(kv, "=")
		if !ok {
			t.Fatalf("malformed env entry %q", kv)
		}
		gotMap[strings.ToUpper(k)] = v
	}
	for _, want := range []string{"SYSTEMROOT", "WINDIR", "USERPROFILE", "LOCALAPPDATA", "TEMP", "TMP", "PATH", "KRIYA_NATIVE_GUARD"} {
		if gotMap[want] == "" {
			t.Errorf("missing %s in %v", want, got)
		}
	}
	if gotMap["KRIYA_NATIVE_GUARD"] != "probe" {
		t.Errorf("guard label lost: %q", gotMap["KRIYA_NATIVE_GUARD"])
	}
	for _, secret := range []string{"AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN"} {
		if _, leaked := gotMap[secret]; leaked {
			t.Errorf("non-baseline secret %s leaked into AppContainer env", secret)
		}
	}

	// Existing non-empty values (case-insensitive) must be preserved; empty placeholders replaced without duplicates.
	custom := []string{
		"temp=C:\\Kriya\\tmp\\w1",
		"tmp=C:\\Kriya\\tmp\\w1",
		"systemroot=D:\\Windows",
		"LOCALAPPDATA=",
		"KRIYA_NATIVE_GUARD=appcontainer",
	}
	got2 := ensureAppContainerEnvFrom(custom, parent)
	seen := map[string]int{}
	vals := map[string]string{}
	for _, kv := range got2 {
		k, v, _ := strings.Cut(kv, "=")
		up := strings.ToUpper(k)
		seen[up]++
		vals[up] = v
	}
	for k, n := range seen {
		if n != 1 {
			t.Errorf("duplicate key %s (%d times) in %v", k, n, got2)
		}
	}
	if vals["TEMP"] != `C:\Kriya\tmp\w1` || vals["TMP"] != `C:\Kriya\tmp\w1` {
		t.Errorf("scoped TEMP/TMP overwritten: %v", vals)
	}
	if vals["SYSTEMROOT"] != `D:\Windows` {
		t.Errorf("explicit systemroot overwritten: %q", vals["SYSTEMROOT"])
	}
	if vals["LOCALAPPDATA"] != `C:\Users\runneradmin\AppData\Local` {
		t.Errorf("empty LOCALAPPDATA was not filled: %q", vals["LOCALAPPDATA"])
	}

	// Cross-fallback between SystemRoot<->windir and TEMP<->TMP when parent only has one of each.
	sparseParent := []string{"SystemRoot=C:\\Windows", "TEMP=C:\\Temp"}
	gotSparse := ensureAppContainerEnvFrom(nil, sparseParent)
	sparseMap := envSliceToMap(gotSparse)
	if sparseMap["windir"] != `C:\Windows` || sparseMap["TMP"] != `C:\Temp` {
		t.Errorf("expected SystemRoot->windir and TEMP->TMP fallback, got %v", sparseMap)
	}

	// Direct ensureAppContainerEnv reads current process os.Environ().
	t.Setenv("SystemRoot", `C:\Windows`)
	t.Setenv("LOCALAPPDATA", `C:\Users\Alice\AppData\Local`)
	t.Setenv("USERPROFILE", `C:\Users\Alice`)
	t.Setenv("TEMP", `C:\Users\Alice\AppData\Local\Temp`)
	t.Setenv("TMP", "")
	direct := envSliceToMap(ensureAppContainerEnv(withGuardLabel(nil, "probe")))
	if direct["SystemRoot"] != `C:\Windows` || direct["LOCALAPPDATA"] != `C:\Users\Alice\AppData\Local` || direct["USERPROFILE"] != `C:\Users\Alice` || direct["TMP"] != `C:\Users\Alice\AppData\Local\Temp` {
		t.Errorf("ensureAppContainerEnv did not read process env: %v", direct)
	}
}

func TestEncodeWinEnvBlock(t *testing.T) {
	if b := encodeWinEnvBlock(nil); b != nil {
		t.Fatalf("nil env should yield nil block, got %v", b)
	}
	if b := encodeWinEnvBlock([]string{"NOEQUALS", "=EMPTYKEY", "BAD=a\x00b"}); b != nil {
		t.Fatalf("only-invalid env should yield nil block, got %v", b)
	}
	b := encodeWinEnvBlock([]string{"z=1", "A=2", "foo_bar=3", "FOO=4", "BAD=x\x00y"})
	if len(b) < 2 || b[len(b)-1] != 0 || b[len(b)-2] != 0 {
		t.Fatalf("env block must be double-NUL terminated: %v", b)
	}
	decoded := string(utf16.Decode(b[:len(b)-2]))
	parts := strings.Split(decoded, "\x00")
	want := []string{"A=2", "FOO=4", "foo_bar=3", "z=1"}
	if strings.Join(parts, "|") != strings.Join(want, "|") {
		t.Fatalf("encoded order = %v, want %v", parts, want)
	}
}

func TestWin32StructSizes(t *testing.T) {
	ptrSize := unsafe.Sizeof(uintptr(0))
	if ptrSize != 8 {
		t.Skipf("64-bit Windows ABI layout test (ptrSize=%d)", ptrSize)
	}
	if got := unsafe.Sizeof(sidAndAttributes{}); got != 16 {
		t.Errorf("sizeof(sidAndAttributes) = %d, want 16", got)
	}
	if got := unsafe.Offsetof(sidAndAttributes{}.Attributes); got != 8 {
		t.Errorf("offsetof(sidAndAttributes.Attributes) = %d, want 8", got)
	}
	if got := unsafe.Sizeof(securityCapabilities{}); got != 24 {
		t.Errorf("sizeof(securityCapabilities) = %d, want 24", got)
	}
	if got := unsafe.Offsetof(securityCapabilities{}.Capabilities); got != 8 {
		t.Errorf("offsetof(securityCapabilities.Capabilities) = %d, want 8", got)
	}
	if got := unsafe.Offsetof(securityCapabilities{}.CapabilityCount); got != 16 {
		t.Errorf("offsetof(securityCapabilities.CapabilityCount) = %d, want 16", got)
	}
	if got := unsafe.Offsetof(securityCapabilities{}.Reserved); got != 20 {
		t.Errorf("offsetof(securityCapabilities.Reserved) = %d, want 20", got)
	}
	if got := unsafe.Sizeof(trusteeW{}); got != 32 {
		t.Errorf("sizeof(trusteeW) = %d, want 32", got)
	}
	if got := unsafe.Offsetof(trusteeW{}.Name); got != 24 {
		t.Errorf("offsetof(trusteeW.Name) = %d, want 24", got)
	}
	if got := unsafe.Sizeof(explicitAccessW{}); got != 48 {
		t.Errorf("sizeof(explicitAccessW) = %d, want 48", got)
	}
	if got := unsafe.Offsetof(explicitAccessW{}.Trustee); got != 16 {
		t.Errorf("offsetof(explicitAccessW.Trustee) = %d, want 16", got)
	}
	if got := unsafe.Sizeof(tokenMandatoryLabel{}); got != 16 {
		t.Errorf("sizeof(tokenMandatoryLabel) = %d, want 16", got)
	}
}

// Started as administrator, a token gives its new processes to Administrators and SYSTEM only. The guard takes the
// administrator away, and then the program could not use what it starts itself: the user has to be in that list.
func TestDaclWithUser(t *testing.T) {
	sid := func(s string) []byte {
		b, err := parseSIDString(s)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	user, admins, system := sid("S-1-5-21-1-2-3-500"), sid("S-1-5-32-544"), sid("S-1-5-18")
	elevated := daclWithUser(daclWithUser(nil, admins), system)
	got := daclWithUser(elevated, user)
	for name, who := range map[string][]byte{"the user": user, "Administrators": admins, "SYSTEM": system} {
		if !aclHasAce(got, aceTypeAccessAllowed, who, genericAll, 0) {
			t.Errorf("%s is missing in %x", name, got)
		}
	}
	if n := int(got[2]) | int(got[3])<<8; n != len(got) {
		t.Errorf("the list says %d bytes and has %d", n, len(got))
	}
	if again := daclWithUser(got, user); string(again) != string(got) {
		t.Errorf("a list that has the user was changed: %x", again)
	}
}
