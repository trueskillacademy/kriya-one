package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"syscall"
	"testing"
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
