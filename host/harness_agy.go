package main

// EN2: Antigravity CLI (`agy`) native install on joined machines (Linux + macOS, arm64/x64).
// Uses the same pinned Google tar.gz build and sha512 checksums as Kriya One's container (server/agyproto.ts),
// unpacks into <harnessPrefix>/agy/<version>/antigravity, links <harnessBinDir>/agy and ~/.local/bin/agy,
// and removes only Kriya's own install on Uninstall (a user's own ~/.local/bin/agy is never overwritten or removed).

import (
	"crypto/sha512"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	agyPinnedVersion = "1.5.30"
	agyPinnedBuild   = "1.5.30-6546581994995712"
)

type agyDownloadSpec struct {
	Version string
	Build   string
	RelPath string
	SHA512  string // lowercase hex (128 chars)
}

// Pinned official Antigravity CLI tarballs (checked against server/agyproto.ts by test/en23-engines.test.ts).
var agyPinnedSpecs = map[string]agyDownloadSpec{
	"linux/amd64": {
		Version: agyPinnedVersion,
		Build:   agyPinnedBuild,
		RelPath: "linux-x64/cli_linux_x64.tar.gz",
		SHA512:  "de52a594377781005cf96e28736e15f9e198abec6c473a366ada3c96072798d37a6327c8af4e6297e9bada5f3a1419c686588d85d09ac59a38335525d99dc868",
	},
	"linux/arm64": {
		Version: agyPinnedVersion,
		Build:   agyPinnedBuild,
		RelPath: "linux-arm/cli_linux_arm64.tar.gz",
		SHA512:  "9d8cd240217558b6bfd78d1128f61972266e2da8461f1c0a099e211042847863c50bc9873232f3927b123901585faa8513375b614cd4318817452b41562f0e83",
	},
	"darwin/amd64": {
		Version: agyPinnedVersion,
		Build:   agyPinnedBuild,
		RelPath: "darwin-x64/cli_mac_x64.tar.gz",
		SHA512:  "8ac994f0f24e0817e5641ebfd51517d392f629570f8462cbdbc08a26df79609bdc939806670ce1e10fa0dd44d1e26f528b85f4fffd3b5812088cca99cbfadfec",
	},
	"darwin/arm64": {
		Version: agyPinnedVersion,
		Build:   agyPinnedBuild,
		RelPath: "darwin-arm/cli_mac_arm64.tar.gz",
		SHA512:  "e6fcb2c45c73fb3865dd7e15c41a42d93c2d20133dd99899f74e369f9e2580a40cd42b231c047948e2d41aef7400808a6a64b65002a321a5ae330f6c64c039c6",
	},
}

// Tests override the expected sha512 when serving a fake tarball.
var agySHA512Override string

func agyBaseURL() string {
	if b := os.Getenv("KRIYA_HOST_AGY_BASE"); b != "" {
		return strings.TrimRight(b, "/")
	}
	return "https://storage.googleapis.com/antigravity-public/antigravity-cli"
}

func agySpecFor(goos, goarch, version string) (agyDownloadSpec, error) {
	if version != agyPinnedVersion {
		return agyDownloadSpec{}, fmt.Errorf("Antigravity CLI %s is not a pinned build here (pinned: %s)", version, agyPinnedVersion)
	}
	spec, ok := agyPinnedSpecs[goos+"/"+goarch]
	if !ok {
		return agyDownloadSpec{}, fmt.Errorf("Antigravity CLI has no native download for %s/%s (Linux and macOS arm64/x64 only)", goos, goarch)
	}
	return spec, nil
}

func agyLocalBinPath() string {
	return filepath.Join(home(), ".local", "bin", "agy")
}

// agyInstall downloads Google's pinned tar.gz, verifies its sha512, unpacks `antigravity`, and links ~/.local/bin/agy.
func agyInstall(version, dest string, in *HarnessInstall) (string, error) {
	spec, err := agySpecFor(runtime.GOOS, runtime.GOARCH, version)
	if err != nil {
		return "", err
	}
	want := spec.SHA512
	if agySHA512Override != "" {
		want = strings.ToLower(agySHA512Override)
	}
	tmp, err := os.MkdirTemp(harnessPrefix(), ".dl-agy-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	tgz := filepath.Join(tmp, "agy.tar.gz")
	u := agyBaseURL() + "/" + spec.Build + "/" + spec.RelPath
	if err := download(u, tgz, in); err != nil {
		return "", err
	}
	f, err := os.Open(tgz)
	if err != nil {
		return "", err
	}
	h := sha512.New()
	_, err = io.Copy(h, f)
	f.Close()
	if err != nil {
		return "", err
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != want {
		return "", fmt.Errorf("Antigravity CLI %s failed its integrity check (sha512 differs from the pinned checksum): not installed", version)
	}
	out := filepath.Join(tmp, "out")
	if err := untgz(tgz, out); err != nil {
		return "", fmt.Errorf("unpacking Antigravity CLI %s: %v", version, err)
	}
	extracted := filepath.Join(out, "antigravity")
	st, err := os.Stat(extracted)
	if err != nil || !st.Mode().IsRegular() {
		return "", fmt.Errorf("Antigravity CLI %s archive has no antigravity binary", version)
	}
	if err := os.Chmod(extracted, 0o755); err != nil {
		return "", err
	}
	_ = os.RemoveAll(dest)
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return "", err
	}
	if err := os.Rename(out, dest); err != nil {
		return "", err
	}
	target := filepath.Join(dest, "antigravity")
	if runtime.GOOS == "darwin" {
		_ = run(10*time.Second, "", "xattr", "-d", "com.apple.quarantine", target)
	}
	// Put `agy` in ~/.local/bin (matching Google's official installer) when that slot is free or already Kriya's symlink.
	localBin := agyLocalBinPath()
	if err := os.MkdirAll(filepath.Dir(localBin), 0o755); err == nil {
		if lst, lerr := os.Lstat(localBin); os.IsNotExist(lerr) {
			_ = os.Symlink(target, localBin)
		} else if lerr == nil && lst.Mode()&os.ModeSymlink != 0 && installedBy(localBin) == "kriya" {
			_ = os.Remove(localBin)
			_ = os.Symlink(target, localBin)
		}
	}
	return target, nil
}

// agyUninstallLocal removes ~/.local/bin/agy only when it is a symlink pointing into Kriya Host's own harness folder.
func agyUninstallLocal() {
	localBin := agyLocalBinPath()
	lst, err := os.Lstat(localBin)
	if err != nil || lst.Mode()&os.ModeSymlink == 0 {
		return
	}
	if installedBy(localBin) == "kriya" {
		_ = os.Remove(localBin)
	}
}
