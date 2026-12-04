# Releasing Kriya One

Everything a release needs runs from this repository. Nothing in this document pushes or publishes by itself: the
steps marked **(publish)** are separate, need the maintainers' approval, and are the only ones that leave the machine.

## Where Kriya One is published: `release-identity.json`

```json
{
  "image": "ghcr.io/trueskillacademy",
  "mirrors": ["ghcr.io/abhishekashokvkumar"],
  "repo": "github.com/trueskillacademy/kriya-one",
  "portal": "https://getkriya.in",
  "website": "https://getkriya.in"
}
```

| Key | What it sets |
|---|---|
| `image` | the registry and owner of the images: `<image>/kriya-one` (the installers' default image, `kriya-one update`'s check in `server/oneversion.ts`, `deploy/one/compose.yaml`, the control app's hint, the README and docs) and `<image>/kriya-caddy` (`reach.sh`'s HTTPS proxy) |
| `mirrors` | owners the release **also** pushes every tag to. `ghcr.io/abhishekashokvkumar/kriya-one` is where Kriya One was published up to the public launch: installs made before then saved that image (`KRIYA_ONE_IMAGE` in their `kriya-one.env`) and update from it, so it is **kept updated as a mirror** (the same digests, every release). A line that says "mirror" keeps its image names when `--write` runs. |
| `repo` | the source repository: the image's `org.opencontainers.image.source` label, the cosign identity the installers check with `KRIYA_ONE_VERIFY=1` (`<repo>/.github/workflows/release.yml`), SECURITY.md's private vulnerability reporting, the trademark and Code of Conduct contacts |
| `portal` | the download base of the installers, the npx launchers (`npm/kriya-host`, `npm/kriya-clicker`), Kriya Host's join command and the update check (`KRIYA_ONE_DOWNLOAD` / `KRIYA_PORTAL_URL` still override it at run time). It is `https://getkriya.in` from 0.4.11 (was `https://kriya-ai.web.app`, in `PORTALS`). The portal's Firebase site answers at both names with the same files, so installs from before 0.4.11, whose update check and saved commands name `kriya-ai.web.app`, keep working: keep serving it there. |
| `website` | the public website the README links to (every line marked `<!-- website -->`). It is `https://getkriya.in` (connected 2026-12). |

`node scripts/release-identity.mjs --write` writes the values into every file; `--check` (part of `npm run lint`,
so of `ci:local` and of `npm run release`) fails when a file says something else. Changing `image` again later is
the same one-line change (keep the old owner in `mirrors` while installs still use it). The portal moves the same way
(`"portal"`; add the old URL to `PORTALS` in `scripts/release-identity.mjs` so `--write` finds it).

### The public launch (0.4.8): what has to exist on the registry

The installers and `kriya-one update` now default to `ghcr.io/trueskillacademy/kriya-one`, so before the portal
serves this release's installers the new home needs the images, public:

- `ghcr.io/trueskillacademy/kriya-one:0.4.8` and `:latest` (both arches), and the mirror
  `ghcr.io/abhishekashokvkumar/kriya-one:0.4.8` / `:latest` pointing at the same digests;
- `ghcr.io/trueskillacademy/kriya-caddy:latest` (used by `reach.sh` for HTTPS with your own domain): this repository
  doesn't build it, so copy it from the mirror: `docker buildx imagetools create -t
  ghcr.io/trueskillacademy/kriya-caddy:latest ghcr.io/abhishekashokvkumar/kriya-caddy:latest`.

## Commits

The public history started as one root commit, "Kriya One 0.4.8", authored
`True Skill Academy <noreply@users.noreply.github.com>`. Once the repository exists on GitHub, use the organisation's
own no-reply form for maintainer commits made on its behalf: `True Skill Academy
<ID+trueskillacademy@users.noreply.github.com>` (ID = the numeric id of the GitHub account that pushes, from
`gh api users/<login> --jq .id`). Contributors sign off their own commits (DCO: CONTRIBUTING.md).

## A release, step by step

| Step | Command | Notes |
|---|---|---|
| 1. Version | `npm run release -- --bump patch` (or `minor`, `major`, `0.4.9-rc.1`) | VERSION, package files, npm launchers, the /healthz test literals, CHANGELOG's `## Unreleased` → `## X.Y.Z (date)` (a pre-release keeps Unreleased). Commit "Kriya One X.Y.Z". |
| 1b. Release notes | write `## X.Y.Z (date)` in docs/WHATS-NEW.md (below, "Release notes"); `node scripts/release-notes.mjs --readme --write`; `node scripts/release-notes.mjs --check` | in the same commit as step 1. `npm run lint` and `npm run release` refuse a release whose notes are missing or whose README section is another version's. |
| 1c. Own-engine pins | `node scripts/engine-pins.mjs` (check; it says when a newer Colima, Lima, docker CLI (macOS) or static Docker (Linux rootless) is out), `-- --bump` to take them | the versions and sha256s at the top of `deploy/one/install.sh`, from each project's own published checksums. After a bump: THIRD_PARTY_LICENSES.md's "Downloaded by the macOS installer", a CHANGELOG line, and the real-machine runs of docs/kriya-one/MAC-TEST.md and LINUX-TEST.md before the release (WINDOWS-TEST.md when install.cmd changed). |
| 2. Gate | `npm run ci:local` | lint (incl. release-identity, shellcheck), Go (kriya-host and kriya-one-panel: vet, 6 targets, test), the Modern Web scan, the whole suite under coverage with the floor. Only the failures in `scripts/ci-known-failures.txt` may fail. On a clean tree it stamps HEAD. |
| 3. arm64 image + assets | `FRESH=1 npm run release` (`-- --dry-run` first) | checks, then `scripts/build-arch.sh` from a clean detached worktree of HEAD (WITH_CLAUDE_CODE=0; `FRESH=1`: the base without the build cache, so it has Ubuntu's current updates) → `kriya-one:X.Y.Z-arm64`; `deploy/one/panel/build.sh` → `dist/panel/`; `scripts/portal-stage.mjs` → `dist/portal/`; `scripts/arch-map.mjs` → `dist/architecture/` (the architecture map of this version; the release stops first when `scripts/arch-map.mjs --check` finds a server file or tool without its words in `scripts/arch-map/content.mjs`); `dist/release/` (install.sh, install.ps1, install.cmd, reach.sh, 6 kriya-one-panel-*, CHANGELOG.md, SHA256SUMS). `--git-tag` adds the local tag. `--sbom` (needs syft) adds the SBOMs of the source and of this image (`scripts/sbom.sh`, docs/SECURITY-SUPPLY-CHAIN.md); `npm run ci:local -- --security-image <image>` scans it (advisory). |
| 4. amd64 image | `FRESH=1 KRIYA_AMD64_SSH="ssh builder" scripts/amd64-builder/remote-build.sh HEAD` | built natively on an x86-64 machine with a persistent buildx cache (`build-amd64.sh`, WITH_CLAUDE_CODE=0), loaded here as `kriya-one:X.Y.Z-<sha8>-amd64`. QEMU is not an option (Node segfaults under it). An existing warm builder: `KRIYA_AMD64_BUILDER=<name>`. |
| 5. Licensing gate | `scripts/layer-scan.sh IMAGE out.txt` for both images; `node scripts/licenses-in-image.mjs <arm64 image> <amd64 image>` | no Claude Code / agy paths, no eSpeak NG, no `.ci-local`/`dist`/`.git` under /opt/upa, ffmpeg is Ubuntu's unmodified package with its copyright file (the decision in THIRD_PARTY_LICENSES.md). Exit 0 = pass. Then regenerate docs/LICENSES-IN-IMAGE.md (every Debian package, version, source package) and commit it if it changed. |
| 6. Sources | `scripts/image-sources.sh kriya-one:X.Y.Z-arm64 dist/sources-X.Y.Z --fetch` (and amd64) | the image's package list, its GPL/LGPL packages and their exact Ubuntu source packages: what NOTICE's written offer points to. |
| 7. Throwaway checks | a fresh install with `deploy/one/install.sh --image kriya-one:X.Y.Z-arm64`, setup and a chat; an upgrade from the published previous version keeps the sign-ins; the control app (`kriya-one panel`) | remove every throwaway container, network and data folder afterwards. |
| 8. **(publish)** Images | `docker tag` the two per-arch images as `<image>/kriya-one:X.Y.Z-{arm64,amd64}`, push them, then `docker buildx imagetools create` with the `--annotation index:…` lines of `dist/release-notes/annotations.txt` (`node scripts/release-notes.mjs --annotations X.Y.Z`: the short description, version, revision, source, url, documentation, licence; this is what the ghcr package page shows) `-t <image>/kriya-one:X.Y.Z -t <image>/kriya-one:latest <…-arm64> <…-amd64>`; then the same index to every mirror: `docker buildx imagetools create -t <mirror>/kriya-one:X.Y.Z -t <mirror>/kriya-one:latest <image>/kriya-one:X.Y.Z` | `docker logout` afterwards. A pre-release never moves `:latest`. |
| 9. **(publish)** Tag and GitHub Release | `git push origin main vX.Y.Z`; `gh release create vX.Y.Z --title "Kriya One X.Y.Z" --notes-file dist/release-notes/github.md dist/release/*` (the plain-words highlights, then the CHANGELOG section folded) plus the sources of step 6 (e.g. one `kriya-one-X.Y.Z-sources.tar` asset) | the installers and the portal take install.sh, install.ps1, install.cmd, reach.sh, the panels and SHA256SUMS from the Release. |
| 10. **(publish)** Portal | in the portal checkout: `scripts/portal.sh fetch vX.Y.Z` (from the GitHub Release) or `scripts/portal.sh stage` (from this checkout), `scripts/portal.sh host` (Kriya Host's launchers and binaries) and `scripts/portal.sh arch` (the architecture map of this version → the portal's `site/docs/architecture/index.html`, committed in the portal with the release's docs) and `scripts/portal.sh notes` (docs/WHATS-NEW.md → the portal's `releases/WHATS-NEW.md`, committed there: `/releases/` and the home page's "New" strip are built from it and the staged CHANGELOG); then the portal's `./build.sh` (checks every checksum, and fails when the CHANGELOG has a version the notes don't) and `./deploy.sh` | `PORTAL_DIR` defaults to `../kriya-portal`. The map is made from this checkout (`scripts/arch-map.mjs`, its VERSION): run `arch` from the release commit, so `/docs/architecture/` says the version that is published. |

## Release notes: one source, four places

docs/WHATS-NEW.md says, per version, what you can now do, in plain words, grouped (Voice, Workers & engines,
Browser & devices, Security, Install), with a one-line summary (`> `, at most 300 characters). **Release notes say
only what shipped: no "Coming next"** (no roadmap, no planned items; `--check` refuses a `## Coming next` section).
CHANGELOG.md keeps every detail. No issue ids, internal names or hostnames: `--check` refuses the obvious ones. `scripts/release-notes.mjs`
turns it into:

| Where | How | When |
|---|---|---|
| README.md, "What's new in X.Y.Z" (5–7 bullets: the bold ones first, then each group's first; links to getkriya.in/releases and the GitHub Release) | `node scripts/release-notes.mjs --readme --write` | step 1b |
| The image: labels `org.opencontainers.image.description` (≤ 512 characters), `.url`, `.documentation` and `one.kriya.notes` (the "Release notes" link Settings → System shows when an update is available) | `scripts/build-arch.sh` and the amd64 builder add them (`--labels`) | steps 3, 4 |
| The ghcr package page: the index annotations (the multi-arch index is what ghcr reads the description from; the package is linked to this repository, so its page also shows this README) | `--annotations X.Y.Z` → `dist/release-notes/annotations.txt` | step 8 |
| The GitHub Release | `--github X.Y.Z` → `dist/release-notes/github.md` | step 9 |
| getkriya.in/releases and the home page's "New · X.Y.Z" strip | `scripts/portal.sh notes`; the portal's build reads it with the staged CHANGELOG | step 10 |

Rollback: `:latest` back to the previous version with `docker buildx imagetools create -t <image>/kriya-one:latest
<image>/kriya-one:<previous>`; the portal by re-staging the previous tag (`scripts/portal.sh fetch v<previous>`) and
deploying. Users roll an install back with `kriya-one rollback`.

## Known gaps

- Releases are not signed yet (cosign is opt-in in the installers, `KRIYA_ONE_VERIFY=1`, and expects a keyless
  signature from a release workflow). The plan without GitHub Actions: a cosign key pair on the release machine, the
  exact commands after step 8, and the installers' check by that public key: docs/SECURITY-SUPPLY-CHAIN.md.
- The control app (kriya-one-panel) is unsigned on macOS and Windows (Gatekeeper and SmartScreen warn).
