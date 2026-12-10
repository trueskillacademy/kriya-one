# Supply chain: SBOMs, vulnerability scanning, signed images

What Kriya One ships is listed (SBOMs), scanned (before a release and every night), and, from the release that has
the signing key, signed. Everything here is free and open source and runs on the release machine; nothing needs
GitHub Actions. Reporting a vulnerability in Kriya One itself: [SECURITY.md](../SECURITY.md).

## The tools (user space, no sudo)

| tool | what for | install |
|---|---|---|
| [syft](https://github.com/anchore/syft) (Apache-2.0) | SBOMs (CycloneDX 1.6, SPDX 2.3) | release binary `syft_<v>_linux_<arch>.tar.gz`, checked against `syft_<v>_checksums.txt` |
| [OSV-Scanner](https://github.com/google/osv-scanner) (Apache-2.0) | the lock file and the Go modules against osv.dev | `osv-scanner_linux_<arch>`, checked against `osv-scanner_SHA256SUMS` |
| [Trivy](https://github.com/aquasecurity/trivy) (Apache-2.0) | the image: Ubuntu packages and every app dependency in it (npm, Go binaries, Rust binaries, Python) | `trivy_<v>_Linux-<ARCH>.tar.gz`, checked against `trivy_<v>_checksums.txt` |
| [govulncheck](https://pkg.go.dev/golang.org/x/vuln/cmd/govulncheck) (BSD-3) | host/ and deploy/one/panel: only the advisories whose code is reachable | `go install golang.org/x/vuln/cmd/govulncheck@latest` |
| [cosign](https://github.com/sigstore/cosign) (Apache-2.0) | signing (below) | `cosign-linux-<arch>`, checked against `cosign_checksums.txt` |
| [Grype](https://github.com/anchore/grype) (Apache-2.0), optional | a second opinion on the image, from its SBOM: `grype sbom:<file>` | as syft |

Put them in one folder (e.g. `~/.local/opt/kriya-security/bin`) and pass it as `KRIYA_SECURITY_BIN`, or put it on
PATH. Their databases (osv.dev, Trivy's, Go's vulndb) are data downloaded on each run.

## SBOMs

`scripts/sbom.sh` writes `kriya-one-<version>-source.{cdx,spdx}.json` (the repository's dependencies:
package-lock.json, every package.json, the Go modules of host/ and deploy/one/panel/, the jar in host/assets/) and,
per `--image`, `kriya-one-<version>-image-<arch>.{cdx,spdx}.json` (everything in that image: Ubuntu packages, npm
packages, Go and Rust binaries, Python packages), plus `SBOM-SHA256SUMS`.

```sh
scripts/sbom.sh --out dist/sbom                                    # the source only
scripts/sbom.sh --out dist/sbom --image docker:ghcr.io/trueskillacademy/kriya-one:X.Y.Z-arm64
scripts/sbom.sh --out dist/sbom --no-source --image docker-archive:/path/kriya-one-amd64.tar   # docker save
```

In a release: `npm run release -- --sbom` adds the source SBOM and the SBOM of the image it built (this arch) to
`dist/release/` and to its SHA256SUMS, so they go up with the GitHub Release's assets. The other arch's image, once
it is loaded here (docs/RELEASING.md step 4):
`scripts/sbom.sh --out dist/release --no-source --image docker:<image>/kriya-one:X.Y.Z-<sha8>-amd64`, then
`(cd dist/release && sha256sum kriya-one-X.Y.Z-image-amd64.*.json >> SHA256SUMS)`. Without `--sbom` the release
is as before.

## Vulnerability scanning

Before a release (advisory: it never fails the run and never stops the stamp):

```sh
KRIYA_SECURITY_BIN=~/.local/opt/kriya-security/bin npm run ci:local -- --security
KRIYA_SECURITY_BIN=… npm run ci:local -- --security-image ghcr.io/trueskillacademy/kriya-one:X.Y.Z-arm64   # + Trivy on the image
```

The `security` line in the report counts what OSV-Scanner, `npm audit --omit=dev`, govulncheck and Trivy found; the
JSON is in `.ci-local/logs/security-*.json`. govulncheck checks the standard library of the Go it runs with: run it
with the version docker/one.Dockerfile builds with (`GO_IMAGE`), as the nightly watch does.

What to do with a finding:

| where | what to do |
|---|---|
| package-lock.json, a production dependency (server/, tools/) | bump it (`npm update <pkg>` within the range, or the parent), with the tests that reach it; `test/supplychain.test.ts` keeps the lock file past the advisories already fixed |
| Go standard library, reachable (govulncheck) | the newest patch of a supported Go in `GO_IMAGE`, host/build.sh, deploy/one/panel/build.sh, ci-local and the Windows workflow |
| in the image: Ubuntu packages | rebuild with `FRESH=1` (Ubuntu's current updates); with no fixed package, accept with the reason |
| in the image: an npm package bundled in code-server | its next release if it has the fix (bump `CODE_SERVER_VERSION` and its sha256); if none does, pin the fixed version of the package in `docker/vscode/dep-pins.json` (its sha512; the same major version, unless the pin has `major`: the reason the new major works there, checked by a test): the build replaces every older copy and stops if one is left (`docker/vscode/deps.mjs`, `test/sec2-codeserver-deps.test.ts`) |
| in the image: an npm package bundled in the image's own npm (`/usr/local/lib/node_modules/npm`) or Firebase CLI (`/usr/local/lib/node_modules/firebase-tools`) | the same pin file: add `"npm"` or `"firebase-tools"` to the pin's `in` list (default: code-server only); a part `"npm": { min, version, sha512, why }` in the pin gives a target its own version. `docker/agent.Dockerfile` patches and checks npm's folder after the repo is copied in; `docker/one.Dockerfile` patches and checks `firebase-tools` right after installing its sha512-verified tarball (`--ignore-scripts`). Example: tar is 8.1.5 in code-server and `firebase-tools`, and 7.5.24 in npm |
| in the image: npm, uv, the Codex CLI, Firebase CLI (`firebase-tools`) | their next release (bump the pinned version and sha512); until then, accept with the reason |
| reachable only on another OS (e.g. Windows-only), or a feature not used | accept with the reason |

Accepted with the reason, as of 0.4.16:

- **tar 7.5.24 in the image's npm only** (`/usr/local/lib/node_modules/npm`): CVE-2026-140118 and CVE-2026-140119
  (High, 7 Dec 2026) and the other advisories fixed only in tar 8 (CVE-2026-140229 to CVE-2026-140252; 19 High and
  1 Medium) are still listed for this copy. npm 11 (and 12, its newest) needs tar 7: pacote, node-gyp and libnpmdiff
  use tar 7's stream API, and `npm install` fails with tar 8 (tested). npm unpacks only packages from the npm
  registry, each checked against its published sha512, for example the engines (Claude Code, Codex, Antigravity) on
  first use; it runs as the assistant's user, never as root. The advisories are about crashing tar (out of memory,
  denial of service), not about running code. Fixed when npm ships tar 8 (npm/pacote PRs #549 and #550); the nightly
  scan keeps watching it. docs/LICENSES-IN-IMAGE.md lists it under "Known security advisories not fixed yet".
- code-server's and `firebase-tools`'s copies are tar 8.1.5 (at least 8.0.2, for CVE-2026-140240): code-server's one use,
  the agent host's `tar.x({file, cwd})`, and `firebase-tools`'s one use (`lib/deploy/apphosting/util.js`
  `tar.create({gzip, file, cwd, portable}, allFiles)`) work the same on tar 8 (`test/image/tar-copies.image.ts`,
  `test/image/firebase-tools.image.ts`).
- `firebase-tools` 15.38.1 transitive Medium advisories (no High/Critical once `tar` is 8.1.5): `@opentelemetry/core` 1.30.1
  (CVE-2026-54285, fixed in 2.x), `glob` 10.5.0 (CVE-2026-118773, CVE-2026-144291, fixed in 13/14), `minimatch` 9.0.9
  (CVE-2026-118764, CVE-2026-140006, fixed in 11.x), and `uuid` 9.0.1 (CVE-2026-41907, fixed in 11.x). All four require
  breaking upstream major upgrades in `firebase-tools`; Kriya One only runs `firebase login --no-localhost` as the server
  (and `emulators:start --only hosting` as `agent`). Tracked for future `FIREBASE_TOOLS_VERSION` bumps.
- linux-libc-dev (kernel headers only; the container runs the host's kernel) and gh 2.45.0 (Ubuntu's package), as in
  0.4.13.

## The nightly watch (on the release machine)

A systemd --user timer, `kriya-security-nightly.timer` (05:15 IST), runs `kriya-security-nightly.py`: OSV-Scanner,
`npm audit` and govulncheck (in the golang image of `GO_IMAGE`) on origin/main of its own clone of this repository,
and Trivy on `ghcr.io/trueskillacademy/kriya-one:latest` (linux/arm64) straight from the registry (nothing is pulled
into Docker). It writes `latest.md`, `status.json` and, only when a High or Critical appears that no earlier night
saw and that isn't accepted (`accept.json`), `alert.md`: a short summary for the assistant to message about. Nothing
listens on a port.

## Signed images and releases (from the next release that has the key)

Keyless signing (Fulcio certificates from GitHub's OIDC) needs the release to run in GitHub Actions, which it
doesn't, so the releases are signed with a **cosign key pair** that lives on the release machine. The signatures and
the SBOM attestations go to the registry next to the image; the public key is published (the repository and
getkriya.in) and built into the installers.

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

### Each release (after docs/RELEASING.md step 8 pushes the images; before step 9)

```sh
V=X.Y.Z; IMG=ghcr.io/trueskillacademy/kriya-one
IDX=$(docker buildx imagetools inspect $IMG:$V --format '{{json .Manifest}}' | jq -r .digest)            # the multi-arch index
ARM=$(docker buildx imagetools inspect $IMG:$V --format '{{json .Manifest}}' | jq -r '.manifests[] | select(.platform.architecture=="arm64") | .digest')
AMD=$(docker buildx imagetools inspect $IMG:$V --format '{{json .Manifest}}' | jq -r '.manifests[] | select(.platform.architecture=="amd64") | .digest')
export COSIGN_PASSWORD=…   # from the password manager, for this shell only
K=~/.config/kriya-release/cosign.key
cosign sign --yes --key $K --recursive $IMG@$IDX                                   # the index and each image in it
cosign attest --yes --key $K --type cyclonedx --predicate dist/release/kriya-one-$V-image-arm64.cdx.json $IMG@$ARM
cosign attest --yes --key $K --type cyclonedx --predicate dist/release/kriya-one-$V-image-amd64.cdx.json $IMG@$AMD
cosign sign-blob --yes --key $K --bundle dist/release/SHA256SUMS.sigstore.json dist/release/SHA256SUMS   # the release assets
unset COSIGN_PASSWORD
# check, as a user would:
cosign verify --key cosign.pub $IMG:$V >/dev/null && echo image ok
cosign verify-attestation --key cosign.pub --type cyclonedx $IMG@$ARM >/dev/null && echo sbom ok
cosign verify-blob --key cosign.pub --bundle dist/release/SHA256SUMS.sigstore.json dist/release/SHA256SUMS
```

Sign by digest (never by tag), after the push and before the tag moves anywhere. By default cosign 3 also records
each signature in Sigstore's public transparency log (Rekor) with a timestamp: a public record of what was signed
and when (the image is public anyway). The mirror (`ghcr.io/abhishekashokvkumar/kriya-one`) has the same index
digest: sign `$MIRROR@$IDX` the same way (`cosign copy` is deprecated in cosign 3). The SBOM attestation of a large
image is a few MB; if the public log refuses its size, attest with a signing config that leaves the log out (a JSON
file with only `{"mediaType":"application/vnd.dev.sigstore.signingconfig.v0.2+json"}`, `--signing-config FILE`) and
verify it with `--insecure-ignore-tlog`; the image signature itself stays in the log.

### The installers

`deploy/one/install.sh` and `install.ps1` check signatures today only with `KRIYA_ONE_VERIFY=1` and expect a keyless
signature from a release workflow. With the key pair they change to the published key (built into the script, so
nothing is fetched to check against):

```sh
_pub=$(mktemp); printf '%s\n' "$COSIGN_PUB" > "$_pub"     # install.sh is POSIX sh: a file, not <(…)
cosign verify --key "$_pub" "$IMAGE" >/dev/null || { rm -f "$_pub"; die "cosign: $IMAGE is not signed with Kriya One's release key"; }
rm -f "$_pub"
```

Make it the default (opt-out) a release after the first signed one, once `:latest` is signed. Rotation: a new key
pair, its public key next to the old one in the installers for a release, then the old one out.

## OWASP Dependency-Track (not set up)

Dependency-Track (Apache-2.0) keeps every release's SBOM and re-checks them as advisories appear, with a dashboard.
Its API server needs about 4.5 GB of RAM at the minimum (8–16 GB recommended) plus the frontend and a database:
too heavy to keep running beside the assistants on the release machine. The nightly watch covers the same need for the
current release; if a dashboard of every release is wanted later: `docker compose` of `dependencytrack/apiserver`
and `dependencytrack/frontend` on 127.0.0.1 only, fed with `kriya-one-<version>-*.cdx.json` through its
`/api/v1/bom` endpoint.
