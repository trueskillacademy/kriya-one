package main

// EN1: Pi (earendil-works/pi, MIT) and Qwen Code (QwenLM/qwen-code, Apache-2.0) on a machine joined with Kriya Host.
// Both are Node CLIs on npm (@earendil-works/pi-coding-agent, @qwen-code/qwen-code: Install's npm method), and both
// publish standalone builds per platform on their GitHub releases with a SHA256SUMS file (the native method, for a
// machine without Node.js): pi-<os>-<arch>.tar.gz (a single `pi/pi` binary and its assets) and
// qwen-code-<os>-<arch>.tar.gz (`qwen-code/bin/qwen`, a launcher script, with its own Node). The archive's sha256 must
// match the release's SHA256SUMS line for it, or nothing is installed. Kriya sends only {harness, version}: the
// package names, release URLs and file layout are known here.
//
// A turn (engine.go opEngine): the files Kriya wrote in the job's state folder, the prompt on stdin, the endpoint's
// key in the env only:
//   pi   --agent-dir <job>/pi --mode json --model kriya/<model> -na [--session-id <id>]
//        [--append-system-prompt <job>/pi/AGENTS.md]       (models.json, mcp.json, settings.json from Kriya)
//   qwen --auth-type openai --openai-base-url <url> -m <model> -o stream-json --approval-mode yolo [--resume <id>]
//        with QWEN_HOME=<job>/qwen                         (settings.json, QWEN.md from Kriya)

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// ghRelease: a harness's standalone build for this OS and CPU on its GitHub release.
type ghRelease struct {
	URL, Sums, Asset string
	Bin              string // the CLI inside the unpacked archive
}

// ghBase: github.com (KRIYA_HOST_GH_BASE for tests).
func ghBase() string {
	if b := os.Getenv("KRIYA_HOST_GH_BASE"); b != "" {
		return strings.TrimRight(b, "/")
	}
	return "https://github.com"
}

func ghReleaseOf(id, version string) (*ghRelease, error) {
	arch := map[string]string{"amd64": "x64", "arm64": "arm64"}[runtime.GOARCH]
	goos := runtime.GOOS
	// The Windows builds are zip files (not unpacked here): npm there.
	if arch == "" || (goos != "linux" && goos != "darwin") {
		return nil, fmt.Errorf("no standalone build for %s/%s", goos, runtime.GOARCH)
	}
	switch id {
	case "pi":
		base := ghBase() + "/earendil-works/pi/releases/download/v" + version + "/"
		a := "pi-" + goos + "-" + arch + ".tar.gz"
		return &ghRelease{URL: base + a, Sums: base + "SHA256SUMS", Asset: a, Bin: filepath.Join("pi", "pi")}, nil
	case "qwen":
		base := ghBase() + "/QwenLM/qwen-code/releases/download/v" + version + "/"
		a := "qwen-code-" + goos + "-" + arch + ".tar.gz"
		return &ghRelease{URL: base + a, Sums: base + "SHA256SUMS", Asset: a, Bin: filepath.Join("qwen-code", "bin", "qwen")}, nil
	}
	return nil, fmt.Errorf("%s has no standalone build", id)
}

// sumOf: the sha256 the release's SHA256SUMS gives for the asset ("<hex>  <name>" lines).
func sumOf(sums io.Reader, asset string) (string, error) {
	sc := bufio.NewScanner(io.LimitReader(sums, 1<<20))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 && strings.TrimPrefix(f[1], "*") == asset && len(f[0]) == 64 {
			if _, err := hex.DecodeString(f[0]); err == nil {
				return strings.ToLower(f[0]), nil
			}
		}
	}
	return "", fmt.Errorf("SHA256SUMS lists no %s", asset)
}

// ghInstall downloads the build, checks it against SHA256SUMS and unpacks it at dest; it returns the CLI's path.
func ghInstall(id, version, dest string, in *HarnessInstall) (string, error) {
	rel, err := ghReleaseOf(id, version)
	if err != nil {
		return "", err
	}
	tmp, err := os.MkdirTemp(harnessPrefix(), ".dl-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	resp, err := harnessHTTP.Get(rel.Sums)
	if err != nil {
		return "", fmt.Errorf("can't reach the %s release: %v", harnessPkgs[id].Label, err)
	}
	want, err := func() (string, error) {
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return "", fmt.Errorf("the %s %s release has no SHA256SUMS (HTTP %d)", harnessPkgs[id].Label, version, resp.StatusCode)
		}
		return sumOf(resp.Body, rel.Asset)
	}()
	if err != nil {
		return "", err
	}
	tgz := filepath.Join(tmp, rel.Asset)
	if err := download(rel.URL, tgz, in); err != nil {
		return "", err
	}
	f, err := os.Open(tgz)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	_, err = io.Copy(h, f)
	f.Close()
	if err != nil {
		return "", err
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != want {
		return "", fmt.Errorf("%s failed its integrity check (sha256 differs from the release's SHA256SUMS): not installed", rel.Asset)
	}
	out := filepath.Join(tmp, "out")
	if err := untgz(tgz, out); err != nil {
		return "", fmt.Errorf("unpacking %s: %v", rel.Asset, err)
	}
	if st, err := os.Stat(filepath.Join(out, rel.Bin)); err != nil || !st.Mode().IsRegular() {
		return "", fmt.Errorf("%s has no %s", rel.Asset, filepath.ToSlash(rel.Bin))
	}
	_ = os.RemoveAll(dest)
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return "", err
	}
	if err := os.Rename(out, dest); err != nil {
		return "", err
	}
	return filepath.Join(dest, rel.Bin), nil
}

// linkScript: prefix/bin/<bin> as a script that runs target (Qwen Code's launcher finds its Node from its own path,
// which a symlink would hide).
func linkScript(bin, target string) error {
	p := filepath.Join(harnessBinDir(), binName(bin))
	_ = os.Remove(p)
	return os.WriteFile(p, []byte("#!/bin/sh\nexec '"+strings.ReplaceAll(target, "'", `'\''`)+"' \"$@\"\n"), 0o755)
}

// probeHeadless: Pi or Qwen Code here. No account of their own (they run on Kriya's model endpoint): signedIn stays
// unknown. Kriya's own install first ("pi" is a short name another program may have on the PATH), and only a CLI that
// answers --version with a version counts.
func probeHeadless(id, label, now string) EngineInfo {
	e := EngineInfo{ID: id, Label: label, CheckedAt: now}
	p := filepath.Join(harnessBinDir(), binName(id))
	if st, err := os.Stat(p); err != nil || st.IsDir() {
		p = findCLI(id)
	}
	if p != "" {
		if v := cliVersion(p); v != "" {
			e.Path, e.Found, e.Version = p, true, v
		}
	}
	return e
}

// headlessTurn: the argv (after the binary) and env of one Pi or Qwen Code turn; dir is the job's state folder.
func headlessTurn(eng, dir, thread, token string, ep *engineEndpoint, piTools string) ([]string, []string, error) {
	if ep == nil {
		return nil, nil, fmt.Errorf("%s runs on a model endpoint: the engine names none", harnessPkgs[eng].Label)
	}
	if thread != "" && !reThread.MatchString(thread) {
		return nil, nil, errors.New("bad thread id")
	}
	key := ep.Key
	if key == "" {
		key = "none" // a keyless endpoint: the CLIs want some key
	}
	env := []string{"HW_TOKEN=" + token, "KRIYA_ENGINE_KEY=" + key}
	switch eng {
	case "pi":
		ad := filepath.Join(dir, "pi")
		if err := os.MkdirAll(ad, 0o700); err != nil {
			return nil, nil, err
		}
		argv := []string{"--agent-dir", ad, "--mode", "json", "--model", "kriya/" + ep.Model, "-na"}
		if piTools != "" {
			argv = append(argv, "--tools", piTools, "-ns", "-nc")
		}
		if thread != "" {
			argv = append(argv, "--session-id", thread)
		}
		if nonEmptyFile(filepath.Join(ad, "AGENTS.md")) {
			argv = append(argv, "--append-system-prompt", filepath.Join(ad, "AGENTS.md"))
		}
		return argv, append(env, "PI_CODING_AGENT_DIR="+ad, "PI_OFFLINE=1", "PI_SKIP_VERSION_CHECK=1"), nil
	case "qwen":
		qh := filepath.Join(dir, "qwen")
		if err := os.MkdirAll(qh, 0o700); err != nil {
			return nil, nil, err
		}
		argv := []string{"--auth-type", "openai", "--openai-base-url", strings.TrimRight(ep.URL, "/")}
		env = append(env, "QWEN_HOME="+qh, "QWEN_CODE_SUPPRESS_YOLO_WARNING=1", "QWEN_USAGE_STATISTICS_ENABLED=false", "NO_UPDATE_NOTIFIER=1")
		if ep.API == "anthropic" {
			argv = []string{"--auth-type", "anthropic"}
			env = append(env, "ANTHROPIC_API_KEY="+key, "ANTHROPIC_BASE_URL="+strings.TrimRight(ep.URL, "/"))
		} else {
			env = append(env, "OPENAI_API_KEY="+key)
		}
		argv = append(argv, "-m", ep.Model, "-o", "stream-json", "--approval-mode", "yolo")
		if thread != "" {
			argv = append(argv, "--resume", thread)
		}
		return argv, env, nil
	}
	return nil, nil, fmt.Errorf("not a headless harness: %q", eng)
}
