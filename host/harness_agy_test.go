package main

import (
	"crypto/sha512"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// EN2: Antigravity CLI native install into ~/.local/bin (sha512-checked tar.gz, progress, Retry, Uninstall).

func fakeAgyServer(t *testing.T, body []byte) *httptest.Server {
	t.Helper()
	spec, err := agySpecFor(runtime.GOOS, runtime.GOARCH, "1.5.16")
	if err != nil {
		t.Skip(err)
	}
	wantPath := "/" + spec.Build + "/" + spec.RelPath
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != wantPath {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Length", fmt.Sprint(len(body)))
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	t.Setenv("KRIYA_HOST_AGY_BASE", srv.URL)
	return srv
}

func TestAgyPlatformSpecs(t *testing.T) {
	for _, tc := range []struct {
		goos, goarch, wantSub string
	}{
		{"linux", "amd64", "linux-x64/cli_linux_x64.tar.gz"},
		{"linux", "arm64", "linux-arm/cli_linux_arm64.tar.gz"},
		{"darwin", "amd64", "darwin-x64/cli_mac_x64.tar.gz"},
		{"darwin", "arm64", "darwin-arm/cli_mac_arm64.tar.gz"},
	} {
		s, err := agySpecFor(tc.goos, tc.goarch, "1.5.16")
		if err != nil {
			t.Fatalf("%s/%s: %v", tc.goos, tc.goarch, err)
		}
		if s.RelPath != tc.wantSub || len(s.SHA512) != 128 {
			t.Fatalf("%s/%s: bad spec %+v", tc.goos, tc.goarch, s)
		}
	}
	if _, err := agySpecFor("windows", "amd64", "1.5.16"); err == nil {
		t.Fatal("expected windows to be unsupported for native agy tar.gz")
	}
	if _, err := agySpecFor("linux", "arm64", "9.9.9"); err == nil {
		t.Fatal("expected unknown agy version to fail")
	}
}

func TestAgyNativeInstallRetryAndUninstall(t *testing.T) {
	c := harnessHost(t)
	body := tgz(t, map[string]string{
		"antigravity": "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 1.5.16; exit 0; fi\nif [ \"$1\" = \"models\" ]; then echo 'Please sign in first' >&2; exit 1; fi\nexit 0\n",
	})
	sum := sha512.Sum512(body)
	goodHex := hex.EncodeToString(sum[:])
	badHex := "0" + goodHex[1:]
	if goodHex[0] == '0' {
		badHex = "1" + goodHex[1:]
	}

	fakeAgyServer(t, body)

	// Reject explicit npm method for agy.
	if _, err := dispatch(c, "harness", []byte(`{"harness":"agy","action":"install","version":"1.5.16","method":"npm"}`)); err == nil {
		t.Fatal("expected npm method to be rejected for agy")
	}

	// First try with mismatched sha512 -> fails cleanly and installs nothing.
	prev := agySHA512Override
	agySHA512Override = badHex
	t.Cleanup(func() { agySHA512Override = prev })

	r := call(t, c, "harness", map[string]any{"harness": "agy", "action": "install", "version": "1.5.16"})
	if r["ok"] != true || r["method"] != "native" {
		t.Fatalf("unexpected start response: %+v", r)
	}
	in := waitInstall(t, "agy")
	if in.State != "failed" || !strings.Contains(in.Error, "sha512") {
		t.Fatalf("expected sha512 failure, got %+v", in)
	}
	localBin := filepath.Join(home(), ".local", "bin", "agy")
	if _, err := os.Lstat(localBin); err == nil {
		t.Fatalf("expected %s not to exist after bad checksum", localBin)
	}

	// Retry with matching sha512 -> succeeds, installs into ~/.local/bin/agy and harnessBinDir, reports progress.
	agySHA512Override = goodHex
	r = call(t, c, "harness", map[string]any{"harness": "agy", "action": "install", "version": "1.5.16"})
	if r["ok"] != true || r["method"] != "native" {
		t.Fatalf("unexpected retry response: %+v", r)
	}
	in = waitInstall(t, "agy")
	if in.State != "done" || in.Method != "native" || in.Bytes != int64(len(body)) || in.Total != int64(len(body)) {
		t.Fatalf("expected done with progress bytes, got %+v", in)
	}
	if _, err := os.Stat(localBin); err != nil {
		t.Fatalf("expected ~/.local/bin/agy to exist: %v", err)
	}
	if by := installedBy(localBin); by != "kriya" {
		t.Fatalf("expected installedBy(%s)=kriya, got %q", localBin, by)
	}
	e := probeAgy("now")
	if !e.Found || e.Version != "1.5.16" || e.SignedIn == nil || *e.SignedIn {
		t.Fatalf("unexpected probeAgy: %+v", e)
	}

	// Uninstall removes ~/.local/bin/agy and Kriya's files.
	call(t, c, "harness", map[string]any{"harness": "agy", "action": "uninstall"})
	in = waitInstall(t, "agy")
	if in.State != "done" || in.Action != "uninstall" {
		t.Fatalf("expected uninstall done, got %+v", in)
	}
	if _, err := os.Lstat(localBin); err == nil {
		t.Fatalf("expected ~/.local/bin/agy removed after uninstall")
	}
	if findCLI("agy") != "" {
		t.Fatalf("expected agy gone after uninstall, found %q", findCLI("agy"))
	}
}

func TestAgyUninstallPreservesUserInstall(t *testing.T) {
	c := harnessHost(t)
	localDir := filepath.Join(home(), ".local", "bin")
	if err := os.MkdirAll(localDir, 0o755); err != nil {
		t.Fatal(err)
	}
	userBin := filepath.Join(localDir, "agy")
	if err := os.WriteFile(userBin, []byte("#!/bin/sh\necho 1.5.27\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if by := installedBy(userBin); by != "user" {
		t.Fatalf("expected user install, got %q", by)
	}
	call(t, c, "harness", map[string]any{"harness": "agy", "action": "uninstall"})
	in := waitInstall(t, "agy")
	if in.State != "failed" {
		t.Fatalf("expected uninstall of user install to fail, got %+v", in)
	}
	if _, err := os.Stat(userBin); err != nil {
		t.Fatalf("user's ~/.local/bin/agy must stay untouched: %v", err)
	}
}
