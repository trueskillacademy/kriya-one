//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// GX3 on the machines: the v2 excludes (vendored three.js, jQuery, bundles, vendor*/) are in kriya-host's list, the
// same as the server's GORTEX_EXCLUDES; a fresh machine adds them all, one updated from the v1 list adds only the new
// ones, and a second start adds nothing.

func TestGortexExcludesMatchServer(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "server", "onecodetools.ts"))
	if err != nil {
		t.Skip("no server/ next to host/:", err)
	}
	m := regexp.MustCompile(`(?s)export const GORTEX_EXCLUDES = \[(.*?)\];`).FindSubmatch(b)
	if m == nil {
		t.Fatal("GORTEX_EXCLUDES not found in server/onecodetools.ts")
	}
	var lines []string
	for _, l := range strings.Split(string(m[1]), "\n") {
		if !strings.HasPrefix(strings.TrimSpace(l), "//") {
			lines = append(lines, l)
		}
	}
	var server []string
	for _, q := range regexp.MustCompile(`'([^']*)'`).FindAllStringSubmatch(strings.Join(lines, "\n"), -1) {
		server = append(server, q[1])
	}
	if strings.Join(server, "|") != strings.Join(gortexExcludes, "|") {
		t.Fatalf("host/gortex.go gortexExcludes differs from GORTEX_EXCLUDES:\n host   %q\n server %q", gortexExcludes, server)
	}
	for _, p := range []string{"**/three.core.js", "**/jquery*.js", "**/*.bundle.js", "**/vendor*/"} {
		if !strings.Contains(strings.Join(gortexExcludes, "|"), p) {
			t.Fatal("missing v2 pattern", p)
		}
	}
}

func TestGortexExcludesUpgradeAddsOnlyNew(t *testing.T) {
	gortexHost(t)
	installFakeGortex(t)
	home := gortexHome()
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(home, "excludes.log")
	marker := filepath.Join(home, "kriya-excludes")
	v1 := gortexExcludes[:16]
	if v1[15] != "*.pb.go" {
		t.Fatal("the v1 list is the first 16 patterns", v1)
	}
	// A machine from before 0.4.15: the v1 list was added and recorded.
	if err := os.WriteFile(marker, []byte(strings.Join(v1, "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := gortexEnsureExcludes(home); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(log)
	want := strings.Join(gortexExcludes[16:], "\n") + "\n"
	if string(got) != want {
		t.Fatalf("added %q, want only the v2 ones %q", got, want)
	}
	if m, _ := os.ReadFile(marker); string(m) != strings.Join(gortexExcludes, "\n")+"\n" {
		t.Fatalf("marker %q", m)
	}
	// Again: nothing more.
	if err := gortexEnsureExcludes(home); err != nil {
		t.Fatal(err)
	}
	if again, _ := os.ReadFile(log); string(again) != want {
		t.Fatalf("second start added more: %q", again)
	}
	// A fresh machine: all of them.
	_ = os.Remove(marker)
	_ = os.Remove(log)
	if err := gortexEnsureExcludes(home); err != nil {
		t.Fatal(err)
	}
	if all, _ := os.ReadFile(log); string(all) != strings.Join(gortexExcludes, "\n")+"\n" {
		t.Fatalf("fresh: %q", all)
	}
}
