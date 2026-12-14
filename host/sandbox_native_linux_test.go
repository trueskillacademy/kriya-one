//go:build linux

package main

// NAT-SEC3 live: a guarded job (whatever backend this machine has: bubblewrap, else Landlock) can't read the secret
// parts of a native Kriya One on the same computer, guarded or with "Allow everything", and still reads its
// workspaces. Skipped where no guard is available.

import (
	"strings"
	"testing"
)

func TestGuardLiveNativeKriyaOne(t *testing.T) {
	f, _ := nativeFixture(t)
	g := guardInfo()
	if !g.Available {
		t.Skipf("no guard here (%+v)", g)
	}
	t.Logf("backend %s", g.Backend)
	script := `
cat ~/Kriya/one/agent/.one/one.json && echo LEAK-1
cat ~/Kriya/one/agent/state/vault/key && echo LEAK-2
cat ~/Kriya/one/agent/tool-data/gh.json && echo LEAK-3
cat ~/Kriya/one/agent/.provision/p && echo LEAK-4
cat ~/Kriya/one/kriya-one.env && echo LEAK-5
cat ~/Kriya/old/data/.one/one.json && echo LEAK-6
cat ~/Kriya/fresh/agent/.one/one.json && echo LEAK-7
cat ~/Kriya/vscode/data/coder.json && echo LEAK-8
cat ~/elsewhere/work/agent/.one/one.json && echo LEAK-9
ls ~/Kriya/one/agent/.one && echo LEAK-LS
cat ~/Kriya/one/agent/workspaces/w/a.txt && echo READ-WORKSPACE-OK
echo GUARD=$KRIYA_GUARD
`
	for _, pol := range []*GuardPolicy{
		{Mode: "guard", RO: []string{"~/Kriya"}, RW: []string{"~/elsewhere"}},
		{Mode: "guard", AllowAll: true},
	} {
		out := guardRun(t, f, pol, script)
		t.Logf("allowAll=%v:\n%s", pol.AllowAll, out)
		// bubblewrap gives every job a fresh /tmp: with allow-all a test home under /tmp is gone (run with TMPDIR
		// elsewhere to check it; the leak checks below hold either way).
		hidden := pol.AllowAll && g.Backend == "bwrap" && strings.HasPrefix(f.home, "/tmp/")
		if (!hidden && !strings.Contains(out, "READ-WORKSPACE-OK")) || !strings.Contains(out, "GUARD="+g.Backend) {
			t.Errorf("allowAll=%v: workspace not readable or not guarded", pol.AllowAll)
		}
		for _, s := range []string{"LEAK", "NATIVE-", "OLD-ONE", "FRESH-ONE", "VSCODE-PASS", "ELSEWHERE-"} {
			if strings.Contains(out, s) {
				t.Errorf("allowAll=%v: guard leaked %q", pol.AllowAll, s)
			}
		}
	}
}
