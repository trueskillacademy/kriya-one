package main

import "testing"

// reexecRefusal (jobs_test.go's TestMain), every OS; reexec_guard_test.go runs the real children (not Windows).
func TestReexecRefusalRules(t *testing.T) {
	for _, c := range []struct {
		args   []string
		marker string
		refuse bool
	}{
		{nil, "", false},
		{[]string{"-test.v", "-test.run", "X"}, "", false},
		{[]string{"run"}, "", true},
		{[]string{"run"}, "1", true},
		{nil, "1", true},
		{[]string{"-test.v"}, "1", true},
		{[]string{"-test.run=^TestX$"}, "1", false},
		{[]string{"-test.run", "^TestX$"}, "1", false},
		{[]string{"--test.run=^TestX$"}, "1", false},
	} {
		if got := reexecRefusal(c.args, c.marker) != ""; got != c.refuse {
			t.Errorf("%v marker %q: refuse %v, want %v", c.args, c.marker, got, c.refuse)
		}
	}
}
