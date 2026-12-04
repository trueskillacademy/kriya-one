package main

// Red team 0.4.11 M4, live under Landlock: symlinks are no way into a blocked folder (see sandbox_symlink_test.go).

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestGuardLandlockSymlinks(t *testing.T) {
	f := symlinkFixture(t)
	needLandlock(t)
	// Allow everything / the whole home read-only: carve opens the home up around ~/.ssh, ~/.aws…, and meets
	// ~/sshlink (→ ~/.ssh) and ~/vault/aws (the target of the blocked ~/.aws link) on the way.
	for _, pol := range []*GuardPolicy{{Mode: "guard", Network: "off", AllowAll: true}, {Mode: "guard", Network: "off", RO: []string{"~"}}} {
		out := guardRun(t, f, pol, `
cat ~/sshlink/id_test && echo LEAK-SSHLINK
cat ~/.ssh/id_test && echo LEAK-SSH
cat ~/work/link/id_test && echo LEAK-WORKLINK
cat ~/vault/aws/credentials && echo LEAK-AWS-TARGET
cat ~/.aws/credentials && echo LEAK-AWS
cat ~/notes/n.txt && echo READ-NOTES-OK
`)
		t.Logf("allowAll %v ro %v:\n%s", pol.AllowAll, pol.RO, out)
		if !strings.Contains(out, "READ-NOTES-OK") {
			t.Errorf("allowAll %v ro %v: the allowed notes unreadable", pol.AllowAll, pol.RO)
		}
		if strings.Contains(out, "LEAK") || strings.Contains(out, "SECRET-KEY") || strings.Contains(out, "AWS-SECRET") {
			t.Errorf("allowAll %v ro %v: a symlink reached a blocked folder:\n%s", pol.AllowAll, pol.RO, out)
		}
	}
	// The Landlock rules, built when the job starts, from a plan whose allowed folder became a link to ~/.ssh since.
	pl, err := resolveGuard(f.c, &GuardPolicy{Mode: "guard"}, f.job(), "landlock")
	if err != nil {
		t.Fatal(err)
	}
	pl.RO = append(pl.RO, filepath.Join(f.home, "work", "link"))
	for _, r := range landlockRules(pl) {
		if real, _ := filepath.EvalSymlinks(r.Path); isBlocked(real, pl.Blocked) && !contains(pl.Runtime, r.Path) && !contains(pl.RuntimeRO, r.Path) && r.Path != pl.Tmp {
			t.Errorf("landlock rule %s reaches the blocked %s", r.Path, real)
		}
	}
	// An allowed folder that is a link to ~/.ssh: the job doesn't start (refused at plan time), or reads nothing.
	argv, _, err := guardWrap(f.c, &GuardPolicy{Mode: "guard", Network: "off", RW: []string{"~/work/link"}}, f.job(), []string{"/bin/true"}, nil)
	if err == nil {
		out := guardRun(t, f, &GuardPolicy{Mode: "guard", Network: "off", RW: []string{"~/work/link"}}, `cat ~/work/link/id_test && echo LEAK-LINK; cat ~/.ssh/id_test && echo LEAK-SSH`)
		t.Errorf("the plan allowed a link to ~/.ssh (%v); the job ran:\n%s", argv, out)
	} else if !strings.Contains(err.Error(), "blocked") {
		t.Errorf("refused, but not as blocked: %v", err)
	}
}
