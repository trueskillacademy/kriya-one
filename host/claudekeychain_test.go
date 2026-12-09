package main

// Guarded Claude Code on a Mac (found on a Mac, 4 Dec: "Not logged in · Please run /login"): Claude Code keeps its
// claude.ai login in the macOS Keychain, and the guard denies the Keychains (always blocked; Seatbelt). Kriya Host
// reads that login outside the sandbox and hands the job its access token as CLAUDE_CODE_OAUTH_TOKEN, through a 0600
// token file beside the job's state (never in the job's folders, on a command line or in a log); the Keychains stay
// blocked inside. A token file the owner set up (item 82) still wins. Fake keychain output only.

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGuardClaudeKeychainLogin(t *testing.T) {
	f := newGuardFixture(t)
	t.Setenv("KRIYA_HOST_CLAUDE_TOKEN_FILE", "")
	exp := time.Now().Add(6 * time.Hour).UnixMilli()
	keychainClaude = func() ([]byte, error) {
		return []byte(fmt.Sprintf(`{"claudeAiOauth":{"accessToken":"%s","refreshToken":"r-secret","expiresAt":%d,"scopes":["user:inference"]}}`, fakeTok, exp)), nil
	}
	t.Cleanup(func() { keychainClaude = readKeychainClaude })
	guarded := &GuardPolicy{Mode: "guard", AllowAll: true}

	// A Mac, guarded, on the claude.ai login, no token file: the Keychain's access token, in a private file outside the job.
	tf, err := claudeJobTokenFile(f.c, "hwg1", guarded, false, "darwin")
	if err != nil || tf == "" {
		t.Fatalf("mac guarded: %q %v", tf, err)
	}
	if within(tf, f.state) || within(tf, f.folder) {
		t.Errorf("token file %s is inside the job's own folders", tf)
	}
	if st, _ := os.Stat(tf); st == nil || st.Mode().Perm() != 0o600 {
		t.Errorf("token file mode %v", st)
	}
	if tok, err := readClaudeToken(tf); err != nil || tok != fakeTok {
		t.Fatalf("token file holds %q %v", tok, err)
	}
	b, _ := os.ReadFile(tf)
	if strings.Contains(string(b), "r-secret") {
		t.Error("the refresh token left the Keychain")
	}
	// The job gets it through claude-exec (outside the guard), which runs the guarded command.
	if argv := tokenArgvFile(tf, []string{"/x/kriya-host", "guard", "plan", "--", "claude"}); argv[1] != "claude-exec" || argv[2] != tf || argv[4] != "/x/kriya-host" {
		t.Errorf("argv %v", argv)
	}

	// Not unguarded, not on an endpoint, not on Linux without a credentials file (signed in with an API key); Linux
	// with one: sandbox_open_test.go (9 Dec 2026: Claude Code's credentials are a key file there too).
	for name, c := range map[string]struct {
		pol  *GuardPolicy
		ep   bool
		goos string
	}{"linux, no credentials file": {guarded, false, "linux"}, "windows": {guarded, false, "windows"}, "unguarded": {&GuardPolicy{Mode: "unguarded"}, false, "darwin"}, "no policy": {nil, false, "darwin"}, "endpoint": {guarded, true, "darwin"}} {
		if tf, err := claudeJobTokenFile(f.c, "hwg1", c.pol, c.ep, c.goos); err != nil || tf != "" {
			t.Errorf("%s: %q %v", name, tf, err)
		}
	}
	// The owner's token file (item 82) wins.
	own := filepath.Join(f.home, ".config", "claude-token.env")
	writeTok(t, own, "CLAUDE_CODE_OAUTH_TOKEN="+fakeTok+"\n", 0o600)
	if tf, _ := claudeJobTokenFile(f.c, "hwg1", guarded, false, "darwin"); tf != own {
		t.Errorf("owner's token file not used: %q", tf)
	}
	os.Remove(own)
	// An expired login, or none: a clear error, naming the way out.
	keychainClaude = func() ([]byte, error) {
		return []byte(fmt.Sprintf(`{"claudeAiOauth":{"accessToken":"x","expiresAt":%d}}`, time.Now().Add(-time.Minute).UnixMilli())), nil
	}
	if _, err := claudeJobTokenFile(f.c, "hwg1", guarded, false, "darwin"); err == nil || !strings.Contains(err.Error(), "setup-token") {
		t.Errorf("expired: %v", err)
	}
	keychainClaude = func() ([]byte, error) { return nil, fmt.Errorf("security: item not found") }
	if _, err := claudeJobTokenFile(f.c, "hwg1", guarded, false, "darwin"); err == nil || !strings.Contains(err.Error(), "Keychain") {
		t.Errorf("none: %v", err)
	}
	// The Seatbelt profile keeps the Keychains denied (the job never reads them itself).
	pl, _ := resolveGuard(f.c, &GuardPolicy{Mode: "guard", Blocked: []string{"~/Library/Keychains"}}, f.job(), "seatbelt")
	if p := seatbeltProfile(pl); !strings.Contains(p, `(deny file-read* file-write* (subpath "`+filepath.Join(f.home, "Library", "Keychains")+`"))`) {
		t.Errorf("profile lets the job read the Keychains:\n%s", p)
	}
}
