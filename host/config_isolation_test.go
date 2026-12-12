package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// HT1: `go test ./host` run by a host worker inherits the worker's KRIYA_HOST_HOME, the machine's LIVE Kriya Host
// folder. testHost set HOME but not KRIYA_HOST_HOME, so TestOpLimitsPersistsConfig's saveConfig overwrote the live
// config.json (root=/tmp/TestOpLimitsPersistsConfig…, url and key empty) and the machine dropped off Kriya.

// fakeLive makes a stand-in for a live Kriya Host folder, with a config.json in it, and returns the folder, the
// config's bytes and its mtime.
func fakeLive(t *testing.T, dir string) (string, []byte, time.Time) {
	t.Helper()
	live := filepath.Join(dir, "live-kriya-host")
	if err := os.MkdirAll(live, 0o700); err != nil {
		t.Fatal(err)
	}
	want := []byte(`{"url":"https://kriya.example","machine":"live","key":"kh_live","root":"/live/kriya-jobs"}`)
	cfg := filepath.Join(live, "config.json")
	if err := os.WriteFile(cfg, want, 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour).Truncate(time.Second)
	if err := os.Chtimes(cfg, old, old); err != nil {
		t.Fatal(err)
	}
	return live, want, old
}

func assertUntouched(t *testing.T, live string, want []byte, mtime time.Time) {
	t.Helper()
	cfg := filepath.Join(live, "config.json")
	got, err := os.ReadFile(cfg)
	if err != nil {
		t.Fatalf("the live config.json is gone: %v", err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("the live config.json was overwritten:\n%s", got)
	}
	st, _ := os.Stat(cfg)
	if !st.ModTime().Equal(mtime) {
		t.Fatalf("the live config.json was rewritten (mtime %v, was %v)", st.ModTime(), mtime)
	}
	if _, err := os.Stat(cfg + ".tmp"); err == nil {
		t.Fatalf("a config.json.tmp was written into the live folder")
	}
}

// The host worker's case: KRIYA_HOST_HOME names the live folder when the tests start. Every helper that ends in
// saveConfig must write into its own temp folder instead.
func TestHT1TestHostNeverWritesTheInheritedKriyaHostHome(t *testing.T) {
	live, want, mtime := fakeLive(t, t.TempDir())
	t.Setenv("KRIYA_HOST_HOME", live)

	t.Run("testHost+saveConfig+opLimits", func(t *testing.T) {
		c := testHost(t)
		if sameDir(baseDir(), live) {
			t.Fatalf("testHost kept the inherited KRIYA_HOST_HOME %s", live)
		}
		if err := saveConfig(c); err != nil {
			t.Fatal(err)
		}
		if _, err := opLimits(c, map[string]any{"tasksMax": float64(1024), "memoryMax": "24g"}); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(cfgPath()); err != nil {
			t.Fatalf("the test's own config.json was not written: %v", err)
		}
	})
	t.Run("the limits test itself", TestOpLimitsPersistsConfig)
	t.Run("harnessHost", func(t *testing.T) {
		if _, err := os.Stat("/bin/sh"); err != nil {
			t.Skip("no /bin/sh")
		}
		c := harnessHost(t)
		if sameDir(baseDir(), live) {
			t.Fatalf("harnessHost kept the inherited KRIYA_HOST_HOME %s", live)
		}
		if err := saveConfig(c); err != nil {
			t.Fatal(err)
		}
	})
	if os.Getenv("KRIYA_HOST_HOME") != live {
		t.Fatalf("KRIYA_HOST_HOME was not restored")
	}
	assertUntouched(t, live, want, mtime)
}

// The guard: under `go test`, saveConfig refuses a config.json outside os.TempDir(), whatever a test forgot to set.
// The "live" folder sits beside a TMPDIR of its own, so it is outside the temp dir without touching anything real.
func TestHT1SaveConfigRefusesOutsideTempDir(t *testing.T) {
	parent := t.TempDir()
	tmp := filepath.Join(parent, "tmp")
	if err := os.MkdirAll(tmp, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(k, tmp)
	}
	live, want, mtime := fakeLive(t, parent)
	t.Setenv("KRIYA_HOST_HOME", live)

	err := saveConfig(&Config{Root: filepath.Join(tmp, "kriya-jobs")})
	if err == nil {
		t.Fatalf("saveConfig wrote %s under go test, outside the temp dir %s", cfgPath(), tmp)
	}
	assertUntouched(t, live, want, mtime)

	// Inside the temp dir it still writes.
	inside := filepath.Join(tmp, "kh")
	t.Setenv("KRIYA_HOST_HOME", inside)
	if err := saveConfig(&Config{Root: filepath.Join(tmp, "kriya-jobs")}); err != nil {
		t.Fatalf("saveConfig inside the temp dir: %v", err)
	}
	if _, err := os.Stat(filepath.Join(inside, "config.json")); err != nil {
		t.Fatal(err)
	}
}
