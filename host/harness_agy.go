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
	agyPinnedVersion = "1.5.16"
	agyPinnedBuild   = "1.5.16-5250855658717184"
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
		SHA512:  "3dee9f26e298156db673f6ce2a0f5dfed5b30006e04ceb9809c68070e7b717587b33a3da0f8bc2eda45af81a50bc8b14c82b28ae5832bcfe3e7fd49397117b31",
	},
	"linux/arm64": {
		Version: agyPinnedVersion,
		Build:   agyPinnedBuild,
		RelPath: "linux-arm/cli_linux_arm64.tar.gz",
		SHA512:  "23c193151499a4986fd5fa0d8132665cc8ffbad6cc0b3ff4fd53a2cb68abb76b149a992b836d53063443cd89add335f14d8134fb02abdcecbf6e1eaef6c53d33",
	},
	"darwin/amd64": {
		Version: agyPinnedVersion,
		Build:   agyPinnedBuild,
		RelPath: "darwin-x64/cli_mac_x64.tar.gz",
		SHA512:  "b3eae073ee633032e9d473cdc7725c30bdfe2e09436bc36cfb3422e7e5fa3733de9591a7f78d02362294e7bf87e345d70e5d839689e526129a6f3fc041857a05",
	},
	"darwin/arm64": {
		Version: agyPinnedVersion,
		Build:   agyPinnedBuild,
		RelPath: "darwin-arm/cli_mac_arm64.tar.gz",
		SHA512:  "33f5617dc74fea606d47b2483c6d271c850c9f3c9c55b724c664c3c0d4b82100d819fbcf55714f851765f6628d4296883ac8939b4fdeb55d5e6b9ce923135d18",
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
