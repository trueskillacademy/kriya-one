package main

import (
	"os"
	"path/filepath"
	"testing"
)

// Several Kriya Ones on one machine: a second `kriya-host join` to another address gets a Kriya Host of its own.
func TestURLSlug(t *testing.T) {
	for in, want := range map[string]string{
		"http://localhost:8850":                  "localhost-8850",
		"https://Big-Box.tail1.ts.net:18850/x?y": "big-box-18850",
		"http://10.0.0.20:8810":                  "10-0-0-20-8810",
		"https://kriya.example.com":              "kriya",
		"http://[::1]:8810":                      "1-8810",
	} {
		if got := urlSlug(in); got != want {
			t.Errorf("urlSlug(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestJoinInstance(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("KRIYA_HOST_HOME", "")
	t.Setenv("KRIYA_HOST_UNIT", "")
	os.Unsetenv("KRIYA_HOST_HOME")
	os.Unsetenv("KRIYA_HOST_UNIT")
	if s := joinInstance("http://localhost:8850"); s != "" {
		t.Fatalf("a first join: %q", s)
	}
	if err := os.MkdirAll(filepath.Join(h, ".kriya-host"), 0o700); err != nil {
		t.Fatal(err)
	}
	write := func(js string) {
		if err := os.WriteFile(filepath.Join(h, ".kriya-host", "config.json"), []byte(js), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(`{"url":"http://localhost:8810","key":"kh_x"}`)
	if s := joinInstance("http://localhost:8810"); s != "" {
		t.Errorf("a re-join to the same address: %q", s)
	}
	if s := joinInstance("http://localhost:8850"); s != "localhost-8850" {
		t.Errorf("another address: %q", s)
	}
	write(`{"url":"http://localhost:8810","key":"kh_x","revoked":true}`)
	if s := joinInstance("http://localhost:8850"); s != "" {
		t.Errorf("the old join is revoked: %q", s)
	}
	write(`{"url":"http://localhost:8810","key":"kh_x"}`)
	t.Setenv("KRIYA_HOST_UNIT", "kriya-host-mine")
	if s := joinInstance("http://localhost:8850"); s != "" {
		t.Errorf("the user placed it: %q", s)
	}
}
