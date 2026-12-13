//go:build linux

package main

import (
	"strings"
	"testing"
)

// NAT-HOST5 live: under real bubblewrap (where it works here: guardInfo says bwrap), a guarded job whose PATH reaches
// node through ~/.local/bin/node → ~/.local/node-v99/bin/node runs `env node` (what `#!/usr/bin/env node` does).
// (~/bin/node2 is not a program of this job: it stays out; the unit test covers a second hop.)
func TestGuardBwrapSymlinkedNodeLive(t *testing.T) {
	f, _ := nodeLinkFixture(t)
	if g := guardInfo(); !g.Available || g.Backend != "bwrap" {
		t.Skipf("needs the bubblewrap guard here (have %+v)", g)
	}
	out := guardRun(t, f, &GuardPolicy{Mode: "guard"}, `env node one; ls ~/.local/bin; cat ~/.ssh/bin/sshnode >/dev/null 2>&1 && echo LEAK-SSH; echo SCRIPT-RAN`)
	t.Log(out)
	for _, want := range []string{"NODE-RAN one", "SCRIPT-RAN"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "No such file") || strings.Contains(out, "LEAK") {
		t.Errorf("node not found or a leak:\n%s", out)
	}
}
