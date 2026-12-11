# Supply chain: SBOMs, vulnerability scanning, signed releases

What Kriya One ships is listed (SBOMs), scanned (before a release and every night), and, from the release that has
the signing key, signed. Everything here is free and open source and runs on the release machine; nothing needs
GitHub Actions. Reporting a vulnerability in Kriya One itself: [SECURITY.md](../SECURITY.md).

## The tools (user space, no sudo)

| tool | what for | install |
|---|---|---|
| [syft](https://github.com/anchore/syft) (Apache-2.0) | SBOMs (CycloneDX 1.6, SPDX 2.3) | release binary `syft_<v>_linux_<arch>.tar.gz`, checked against `syft_<v>_checksums.txt` |
| [OSV-Scanner](https://github.com/google/osv-scanner) (Apache-2.0) | the lock file and the Go modules against osv.dev | `osv-scanner_linux_<arch>`, checked against `osv-scanner_SHA256SUMS` |
| [govulncheck](https://pkg.go.dev/golang.org/x/vuln/cmd/govulncheck) (BSD-3) | host/ (kriya-host, kriya-win-guard): only the advisories whose code is reachable | `go install golang.org/x/vuln/cmd/govulncheck@latest` |
| [cosign](https://github.com/sigstore/cosign) (Apache-2.0) | signing (below) | `cosign-linux-<arch>`, checked against `cosign_checksums.txt` |
| [Grype](https://github.com/anchore/grype) (Apache-2.0), optional | a second opinion, from the SBOM: `grype sbom:<file>` | as syft |

Put them in one folder (e.g. `~/.local/opt/kriya-security/bin`) and pass it as `KRIYA_SECURITY_BIN`, or put it on
PATH. Their databases (osv.dev, Go's vulndb) are data downloaded on each run.

## SBOMs

`scripts/sbom.sh` writes `kriya-one-<version>-source.{cdx,spdx}.json` (the repository's dependencies:
package-lock.json, every package.json, the Go module of host/ with `host/cmd/kriya-win-guard`, the jar in
host/assets/), which are what the native release carries, plus `SBOM-SHA256SUMS`.

```sh
scripts/sbom.sh --out dist/sbom
```

In a release: `npm run release -- --sbom` adds the source SBOM to `dist/release/` and to its SHA256SUMS, so it goes
up with the GitHub Release's assets. Without `--sbom` the release is as before.

## Vulnerability scanning

Before a release (advisory: it never fails the run and never stops the stamp):

```sh
KRIYA_SECURITY_BIN=~/.local/opt/kriya-security/bin npm run ci:local -- --security
```

The `security` line in the report counts what OSV-Scanner, `npm audit --omit=dev` and govulncheck found; the JSON is
in `.ci-local/logs/security-*.json`. govulncheck checks the standard library of the Go it runs with: run it with the
Go the release builds kriya-host and kriya-win-guard with.

What to do with a finding:

| where | what to do |
|---|---|
| package-lock.json, a production dependency (server/, tools/) | bump it (`npm update <pkg>` within the range, or the parent), with the tests that reach it; `test/supplychain.test.ts` keeps the lock file past the advisories already fixed |
| Go standard library, reachable (govulncheck) | the newest patch of a supported Go in host/build.sh, ci-local and the Windows workflow |
| Node.js (the one the installers fetch, and the native bundles') | the newest Node.js 24 patch: the default version in `deploy/one/kriya-native.sh` and `.ps1` (`NODE_VERSION`, `KRIYA_NODE_VERSION` overrides it) and the packagers' `--node-version` |
| reachable only on another OS (e.g. Windows-only), or a feature not used | accept with the reason |

Accepted with the reason: none open. Known advisories with no fixed version are listed in `scripts/advisories.mjs`
(`OPEN_ADVISORIES`), which `scripts/release-notes.mjs` puts in the release notes. The image-only advisories of 0.4.16
to 0.4.19 (the image's npm, code-server's and Firebase CLI's copies, Ubuntu packages) went with the image.

## The nightly watch (on the release machine)

A systemd --user timer, `kriya-security-nightly.timer` (05:15 IST), runs `kriya-security-nightly.py`: OSV-Scanner,
`npm audit` and govulncheck on origin/main of its own clone of this repository. It writes `latest.md`, `status.json` and, only when a High or Critical appears that no earlier night
saw and that isn't accepted (`accept.json`), `alert.md`: a short summary for the assistant to message about. Nothing
listens on a port.

## Signed releases (from the next release that has the key)

Today the installers and Settings → Updates check each download against the SHA-256 that the release's `latest.json`
names: that proves the archive is the one on the GitHub Release, not who made it. Keyless signing (Fulcio
certificates from GitHub's OIDC) needs the release to run in GitHub Actions, which it doesn't, so the releases are to
be signed with a **cosign key pair** that lives on the release machine; the public key is published (the repository
and getkriya.in) and built into the installers and the updater.

### Once: the key

```sh
umask 077; mkdir -p ~/.config/kriya-release
cosign generate-key-pair --output-key-prefix ~/.config/kriya-release/cosign   # asks for a password: keep it in a password manager
cp ~/.config/kriya-release/cosign.pub cosign.pub                              # commit it (the repository root)
```

`cosign.key` is encrypted with that password. Keep an offline copy (an encrypted USB stick) of `cosign.key`: losing
it means a new key and a new public key in the installers. A hardware key (YubiKey PIV: `cosign piv-tool
generate-key`, then `cosign sign --sk`) keeps the key off the disk, but the cosign release binaries are built without
PIV support ("This cosign was not built with piv-tool support!"): it needs cosign built with `-tags=pivkey` (cgo,
libpcsclite). The file key first.

### Each release (after docs/RELEASING.md step 4 builds the assets; before step 6 publishes them)

```sh
export COSIGN_PASSWORD=…   # from the password manager, for this shell only
K=~/.config/kriya-release/cosign.key
cosign sign-blob --yes --key $K --bundle dist/release/SHA256SUMS.sigstore.json dist/release/SHA256SUMS
cosign sign-blob --yes --key $K --bundle dist/release/latest.json.sigstore.json dist/release/latest.json
unset COSIGN_PASSWORD
# check, as a user would:
cosign verify-blob --key cosign.pub --bundle dist/release/SHA256SUMS.sigstore.json dist/release/SHA256SUMS
cosign verify-blob --key cosign.pub --bundle dist/release/latest.json.sigstore.json dist/release/latest.json
```

By default cosign 3 also records each signature in Sigstore's public transparency log (Rekor) with a timestamp: a
public record of what was signed and when. Upload the `.sigstore.json` bundles with the other assets.

### The installers and the updater

Once releases are signed, `install.sh`, `install.ps1` and `server/nativeupdater.ts` check `latest.json`'s bundle
against the published key (built in, so nothing is fetched to check against) before they trust its SHA-256s. Make it
the default a release after the first signed one. Rotation: a new key pair, its public key next to the old one for a
release, then the old one out.

## OWASP Dependency-Track (not set up)

Dependency-Track (Apache-2.0) keeps every release's SBOM and re-checks them as advisories appear, with a dashboard.
Its API server needs about 4.5 GB of RAM at the minimum (8–16 GB recommended) plus the frontend and a database:
too heavy to keep running beside the assistants on the release machine. The nightly watch covers the same need for the
current release; if a dashboard of every release is wanted later: Dependency-Track's API server and frontend on
127.0.0.1 only, fed with `kriya-one-<version>-source.cdx.json` through its `/api/v1/bom` endpoint.
