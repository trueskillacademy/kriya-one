package main

import (
	"strings"
	"testing"
)

func TestNormAndWithinWinPath(t *testing.T) {
	cases := []struct {
		target string
		base   string
		want   bool
	}{
		{`C:\Users\Alice\.ssh\id_ed25519`, `c:/users/alice/.ssh`, true},
		{`\\?\C:\Users\Alice\.ssh\config`, `C:\Users\Alice\.ssh`, true},
		{`C:\Users\Alice\work\..\.ssh\id_rsa`, `C:\Users\Alice\.ssh`, true},
		{`C:\Users\Alice\.ssh2\file`, `C:\Users\Alice\.ssh`, false},
		{`C:\Users\Alice\AppData\Local\Google\Chrome\User Data\Default\Cookies`, `C:\Users\Alice\AppData\Local\Google\Chrome`, true},
		{`C:\Users\Alice\Kriya\assistant\agent\state\secrets.env`, `C:\Users\Alice\Kriya\assistant\agent\state`, true},
		{`C:\Users\Alice\Kriya\assistant\shared\notes.txt`, `C:\Users\Alice\Kriya\assistant\agent\state`, false},
	}
	for _, c := range cases {
		if got := withinWinPath(c.target, c.base); got != c.want {
			t.Errorf("withinWinPath(%q, %q) = %v, want %v", c.target, c.base, got, c.want)
		}
	}
}

func TestDefaultBlockedWinPathsAndLaunchValidation(t *testing.T) {
	home := `C:\Users\Alice`
	env := map[string]string{
		"USERPROFILE":  home,
		"LOCALAPPDATA": `C:\Users\Alice\AppData\Local`,
		"APPDATA":      `C:\Users\Alice\AppData\Roaming`,
		"UPA_HOME":     `C:\Users\Alice\Kriya\assistant\agent`,
	}
	plan := Plan{
		Home: home,
		Cwd:  `C:\Users\Alice\Kriya\assistant\shared`,
	}

	mustBlock := [][]string{
		{"type", `C:\Users\Alice\.ssh\id_ed25519`},
		{"type", `%USERPROFILE%\.gnupg\secring.gpg`},
		{"type", `C:\Users\Alice\.aws\credentials`},
		{"type", `C:\Users\Alice\.kube\config`},
		{"type", `C:\Users\Alice\.netrc`},
		{"type", `C:\Users\Alice\.git-credentials`},
		{"type", `C:\Users\Alice\AppData\Local\Google\Chrome\User Data\Local State`},
		{"type", `C:\Users\Alice\AppData\Local\Microsoft\Edge\User Data\Default\Login Data`},
		{"type", `C:\Users\Alice\AppData\Roaming\Mozilla\Firefox\Profiles\abc\logins.json`},
		{"type", `C:\Users\Alice\Kriya\assistant\agent\state\vault\master.key`},
		{"type", `C:\Users\Alice\Kriya\assistant\agent\state\secrets.env`},
		{"type", `C:\Users\Alice\Kriya\assistant\agent\state\auth.json`},
		{"cmd.exe", "/c", `type C:\Users\Alice\.ssh\id_rsa`},
		{"node.exe", `--file=C:\Users\Alice\Kriya\assistant\kriya-one.env`},
	}
	for _, argv := range mustBlock {
		if _, err := validateLaunch(plan, argv, env); err == nil {
			t.Errorf("expected validateLaunch to reject %v, but it succeeded", argv)
		}
	}

	// Blocked cwd must be rejected
	badCwdPlan := plan
	badCwdPlan.Cwd = `C:\Users\Alice\.ssh`
	if _, err := validateLaunch(badCwdPlan, []string{"cmd.exe", "/c", "dir"}, env); err == nil {
		t.Fatalf("expected blocked cwd to be rejected")
	}

	// Blocked RW/RO grant must be rejected
	badGrantPlan := plan
	badGrantPlan.RO = []string{`C:\Users\Alice\AppData\Local\Google\Chrome`}
	if _, err := validateLaunch(badGrantPlan, []string{"cmd.exe", "/c", "dir"}, env); err == nil {
		t.Fatalf("expected blocked RO grant to be rejected")
	}

	// Normal workspace command must be allowed
	if _, err := validateLaunch(plan, []string{"node.exe", "-e", "console.log('ok')"}, env); err != nil {
		t.Fatalf("expected normal workspace command to be allowed, got: %v", err)
	}
}

func TestMemoryLimitAndActiveProcsAndScrubEnv(t *testing.T) {
	if b, err := parseMemoryLimit("off", 16<<30); err != nil || b != 0 {
		t.Fatalf("off: got %d, %v", b, err)
	}
	if b, err := parseMemoryLimit("2G", 16<<30); err != nil || b != 2<<30 {
		t.Fatalf("2G: got %d, %v", b, err)
	}
	if b, err := parseMemoryLimit("50%", 16<<30); err != nil || b != 8<<30 {
		t.Fatalf("50%%: got %d, %v", b, err)
	}
	if _, err := parseMemoryLimit("64M", 16<<30); err == nil {
		t.Fatalf("expected 64M to fail minimum check")
	}
	if _, err := parseMemoryLimit("5%", 16<<30); err == nil {
		t.Fatalf("expected 5%% to fail range check")
	}

	if p, err := clampActiveProcesses(0); err != nil || p != DefaultActiveProcs {
		t.Fatalf("default active procs: got %d, %v", p, err)
	}
	if _, err := clampActiveProcesses(10); err == nil {
		t.Fatalf("expected 10 active procs to fail")
	}

	scrubbed := scrubEnv([]string{
		"PATH=C:\\Windows\\System32",
		"AWS_SECRET_ACCESS_KEY=super-secret",
		"SSH_AUTH_SOCK=\\\\.\\pipe\\openssh-ssh-agent",
		"UPA_PASSWORD=pw",
		"TMP=C:\\Windows\\Temp",
		"KRIYA_NATIVE_GUARD=unguarded",
	}, `C:\Users\Alice\Kriya\tmp\w1`, guardLabel(IsolationAppContainer))
	joined := strings.Join(scrubbed, "\n")
	for _, leak := range []string{"super-secret", "openssh-ssh-agent", "UPA_PASSWORD"} {
		if strings.Contains(joined, leak) {
			t.Errorf("scrubEnv leaked %q:\n%s", leak, joined)
		}
	}
	if !strings.Contains(joined, `TMP=C:\Users\Alice\Kriya\tmp\w1`) || !strings.Contains(joined, `TEMP=C:\Users\Alice\Kriya\tmp\w1`) {
		t.Errorf("scrubEnv did not scope TMP/TEMP:\n%s", joined)
	}
	if !strings.Contains(joined, "KRIYA_NATIVE_GUARD=appcontainer") {
		t.Errorf("scrubEnv missing KRIYA_NATIVE_GUARD:\n%s", joined)
	}
	if strings.Contains(joined, "KRIYA_NATIVE_GUARD=unguarded") {
		t.Errorf("scrubEnv propagated the unguarded opt-in to the worker:\n%s", joined)
	}
	// Honest labels: restricted / lowil must not claim appcontainer.
	for mode, want := range map[IsolationMode]string{IsolationRestricted: "win-restricted", IsolationLowIL: "win-lowil", IsolationNone: "win-unguarded"} {
		env := strings.Join(scrubEnv([]string{"PATH=x"}, "", guardLabel(mode)), "\n")
		if !strings.Contains(env, "KRIYA_NATIVE_GUARD="+want) || strings.Contains(env, "=appcontainer") {
			t.Errorf("mode %s: wrong label in %q", mode, env)
		}
	}
}

// NAT-WIN3 (oldwindows, 752c2be): every guarded session failed with `blocked secret path: grant
// "…\agent\state\native-tmp\master" is inside "c:\users\admin\kriya\assistant\agent\state"`. The server now keeps
// tmp outside state; what a session still needs inside state is its own session folder (Claude Code's --settings and
// --mcp-config), which the plan declares as a runtime grant: allowed there, as Linux's bwrap and macOS's Seatbelt
// allow it, and nothing else of state is.
func TestRuntimeGrantInsideBlockedState(t *testing.T) {
	home := `C:\Users\Admin`
	agent := `C:\Users\Admin\Kriya\assistant\agent`
	env := map[string]string{"USERPROFILE": home, "UPA_HOME": agent}
	sess := agent + `\state\sessions\master`
	plan := Plan{Home: home, Cwd: agent + `\master`, TmpDir: agent + `\native-tmp\master`, RW: []string{agent + `\native-tmp\master`}}
	argv := []string{"claude.exe", "--settings", sess + `\conf\settings.json`, "--mcp-config", sess + `\conf\mcp.json`}

	if _, err := validateLaunch(plan, argv, env); err == nil {
		t.Fatalf("without a runtime grant, a session file inside state must be refused")
	}
	withRuntime := plan
	withRuntime.RuntimeRW = []string{strings.ToLower(sess)}
	if _, err := validateLaunch(withRuntime, argv, env); err != nil {
		t.Fatalf("a session's own folder (a runtime grant) must be allowed: %v", err)
	}
	// Still refused: the rest of state, the vault, a grant of state itself, a runtime grant that is state itself.
	for _, bad := range [][]string{
		{"type", agent + `\state\vault\master.key`},
		{"type", agent + `\state\secrets.env`},
		{"type", agent + `\state\sessions\other\conf\mcp.json`},
		{"type", sess + `\..\..\auth.json`},
	} {
		if _, err := validateLaunch(withRuntime, bad, env); err == nil {
			t.Errorf("expected %v to stay refused", bad)
		}
	}
	broad := plan
	broad.RuntimeRW = []string{agent + `\state`}
	if _, err := validateLaunch(broad, []string{"type", agent + `\state\vault\master.key`}, env); err == nil {
		t.Errorf("a runtime grant of state itself must not open it")
	}
	vaultGrant := plan
	vaultGrant.RuntimeRW = []string{agent + `\state\vault`}
	if _, err := validateLaunch(vaultGrant, []string{"type", agent + `\state\vault\master.key`}, env); err == nil {
		t.Errorf("a runtime grant inside a more specific blocked path (the vault) must not open it")
	}
	grantInState := plan
	grantInState.RW = []string{agent + `\state\native-tmp\master`}
	if _, err := validateLaunch(grantInState, []string{"node.exe"}, env); err == nil {
		t.Errorf("an rw grant inside state (the old tmp) stays refused")
	}
}
