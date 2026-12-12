# Releasing Kriya One

Everything a release needs runs from this repository. Nothing in this document pushes or publishes by itself: the
steps marked **(publish)** are separate, need the maintainers' approval, and are the only ones that leave the machine.

## Where Kriya One is published: `release-identity.json`

```json
{
  "repo": "github.com/trueskillacademy/kriya-one",
  "portal": "https://getkriya.in",
  "website": "https://getkriya.in"
}
```

| Key | What it sets |
|---|---|
| `repo` | the source repository: the GitHub Releases the installers and Settings → Updates read (`latest.json`, `server/oneversion.ts`), SECURITY.md's private vulnerability reporting, the trademark and Code of Conduct contacts |
| `portal` | the download base of the installers, the npx launchers (`npm/kriya-host`, `npm/kriya-clicker`) and Kriya Host's join command (`KRIYA_PORTAL_URL` still overrides it at run time). It is `https://getkriya.in` from 0.4.11 (was `https://kriya-ai.web.app`, in `PORTALS`). The portal's Firebase site answers at both names with the same files: keep serving it there. |
| `website` | the public website the README links to (every line marked `<!-- website -->`). It is `https://getkriya.in` (connected 2026-12). |

`node scripts/release-identity.mjs --write` writes the values into every file; `--check` (part of `npm run lint`,
so of `ci:local` and of `npm run release`) fails when a file says something else. The portal moves the same way
(`"portal"`; add the old URL to `PORTALS` in `scripts/release-identity.mjs` so `--write` finds it).

A release is native only: the installers, the app archive, the native bundles and the release manifest
(`latest.json`) on the GitHub Release. There are no container images.

## Commits

The public history started as one root commit, "Kriya One 0.4.8", authored
`True Skill Academy <noreply@users.noreply.github.com>`. Once the repository exists on GitHub, use the organisation's
own no-reply form for maintainer commits made on its behalf: `True Skill Academy
<ID+trueskillacademy@users.noreply.github.com>` (ID = the numeric id of the GitHub account that pushes, from
`gh api users/<login> --jq .id`). Contributors sign off their own commits (DCO: CONTRIBUTING.md).

## A release, step by step

| Step | Command | Notes |
|---|---|---|
| 1. Version | `npm run release -- --bump patch` (or `minor`, `major`, `0.4.9-rc.1`) | VERSION, package files, npm launchers, the README's version badge, the /healthz test literals, CHANGELOG's `## Unreleased` → `## X.Y.Z (date)` (a pre-release keeps Unreleased). Commit "Kriya One X.Y.Z". |
| 1b. Release notes | write `## X.Y.Z (date)` in docs/WHATS-NEW.md (below, "Release notes"); `node scripts/release-notes.mjs --readme --write`; `node scripts/release-notes.mjs --check` | in the same commit as step 1. `npm run lint` and `npm run release` refuse a release whose notes are missing or whose README section is another version's. |
| 1c. Pins | `node scripts/release-pins.mjs --check` | no placeholder pin left (`REPLACE_WITH_…`, e.g. a model's Hugging Face commit SHA in `server/voicemodels.ts` before its upload). `npm run release` (not `--dry-run`) and the pre-push guard for main and tags (`scripts/install-hooks.sh`) refuse one; ci:local doesn't, so the gates can run before the upload. |
| 2. Gate | `npm run ci:local` | lint (incl. release-identity, the native copy lint `scripts/lint-native-copy.mjs`, shellcheck), the architecture map check, Go (host/: vet, build for linux, darwin, windows × amd64, arm64, test; `host/cmd/kriya-win-guard` built for Windows and tested), the Modern Web scan, the whole suite under coverage with the floor. `.github/workflows/ci.yml` runs the unit and browser tests on Linux, macOS and Windows. Only the failures in `scripts/ci-known-failures.txt` may fail. On a clean tree it stamps HEAD. |
| 3. Native bundles | the Windows setup: `.github/workflows/build-windows-native.yml` (`scripts/package-windows-native.ps1`) → `dist/windows-native/`; the macOS `.app` and `.dmg`: `scripts/package-macos-native.sh` on a Mac (or `npm run release -- --mac`) → `dist/macos-native/` | optional per release: `npm run release` lists the ones that are there for this version. |
| 4. Assets | `npm run release` (`-- --dry-run` first) | checks (versions agree, the CHANGELOG section, a clean tree, release-identity, `scripts/arch-map.mjs --check`, the release notes, no placeholder pins), then `scripts/portal-stage.mjs` → `dist/portal/`; `scripts/arch-map.mjs` → `dist/architecture/`; `dist/release/`: install.sh, install.ps1, kriya-native.sh, kriya-native.ps1, the native bundles, CHANGELOG.md, the app `kriya-one-X.Y.Z-source.tar.gz`, `latest.json` and SHA256SUMS. The app is `git archive` of the tag vX.Y.Z (`kriya-one-X.Y.Z/` inside, gzipped by git: the same tag gives the same bytes; without the tag yet, of HEAD, the commit it goes on; a tag on another commit stops the release; `scripts/release-source.mjs`). `latest.json` is the release manifest the installers and Settings → Updates read: the version, the revision, the notes and, per platform (`darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-x64`), the archive's URL, SHA-256 and size. `--git-tag` adds the local tag first. `--sbom` (needs syft) adds the source SBOMs (`scripts/sbom.sh`, docs/SECURITY-SUPPLY-CHAIN.md). |
| 5. Throwaway checks | from the release commit: `sh deploy/one/install.sh --name relcheck --port 8850` (a checkout installs itself, nothing is downloaded), setup and a chat; Windows: `install.ps1 -Name relcheck` | the native guard on (Settings → Security), a real chat turn (below). Remove each throwaway afterwards: `--uninstall --purge`. |
| 5b. Browser walkthrough (**mandatory**, real devices) | on a real Mac, Windows PC and Linux computer, each with the release installed: `node scripts/e2e-browser-walkthrough.mjs --instance <install folder> --out <report dir>` | for **every master engine signed in there** (Claude Code, Codex, Antigravity): the assistant opens example.com in the web browser, clicks a link and names the page. Below, "The browser walkthrough". A FAIL stops the release; a SKIP (engine not signed in) is said in the report. |
| 6. **(publish)** Tag and GitHub Release | `git push origin main vX.Y.Z`; `gh release create vX.Y.Z --title "Kriya One X.Y.Z" --notes-file dist/release-notes/github.md dist/release/*` (the plain-words highlights, then the CHANGELOG section folded), with `latest.json` uploaded last: installed Kriya Ones update from it | its assets include Kriya One's own sources, `kriya-one-X.Y.Z-source.tar.gz`, checked by SHA256SUMS. A pre-release is marked as one and never becomes `releases/latest`. |
| 7. **(publish)** Portal | in the portal checkout: `scripts/portal.sh fetch vX.Y.Z` (from the GitHub Release) or `scripts/portal.sh stage` (from this checkout: install.sh, install.ps1 and the CHANGELOG), `scripts/portal.sh host` (Kriya Host's launchers and binaries) and `scripts/portal.sh arch` (the architecture map of this version → the portal's `site/docs/architecture/index.html`, committed in the portal with the release's docs) and `scripts/portal.sh notes` (docs/WHATS-NEW.md → the portal's `releases/WHATS-NEW.md`, committed there: `/releases/` and the home page's "New" strip are built from it and the staged CHANGELOG); then the portal's `./build.sh` (checks every checksum, and fails when the CHANGELOG has a version the notes don't) and `./deploy.sh` | `PORTAL_DIR` defaults to `../kriya-portal`. The map is made from this checkout (`scripts/arch-map.mjs`, its VERSION): run `arch` from the release commit, so `/docs/architecture/` says the version that is published. |
| 8. Live checks | on throwaways: a fresh install from the portal (`curl -fsSL https://getkriya.in/install.sh \| sh -s -- --name relcheck --port 8850`, its install.sh checked against SHA256SUMS), setup without a code, sign-in, a chat turn; an install of the previous native release (`--version <previous>`) updated through Settings → Updates keeps its data, password and setup | uninstall every throwaway with `--purge` at the end, and say each result in the release report. |

### Code graph savings in the release report

Since 0.4.14 the report says what the code graph saved during the release's work: save Settings → Assistant → Code
graph savings as JSON (`GET /api/one/codetools/savings` while signed in) from the Kriya that did the work, then
`node scripts/gortex-savings.mjs --since <previous release date> savings.json` (or gortex homes directly) and paste
its table (repo, where, tokens saved, $, calls).

### The chat turn

A release is not checked until the assistant has answered one message: set the throwaway up with a model (a local
model, Settings → Models & services, needs no account; or a Claude test account, never a maintainer's own login),
send "Reply with exactly the words: release check ok" and wait for the answer. With no model, say in the report that
the chat turn was skipped and why, never a silent pass.

### The browser walkthrough (every engine, every OS)

0.5.0 shipped with the web browser broken whenever Antigravity was the assistant's engine on a Mac (NAT-TD1: the
tool ran inside the engine's sandbox, which hides the tools' data folder): no release step had a guarded engine drive
one of Kriya's own tools. `scripts/e2e-browser-walkthrough.mjs` is that step. Against a running install it, for each
master engine signed in there (claude, codex, agy; the others are reported as `SKIP: not signed in`), switches the
master to it (as Settings does, restarting Kriya when needed), starts a fresh conversation and asks:

> Open https://example.com in the web browser, click the 'More information' link, and tell me the page title and the
> first heading.

PASS for an engine when, within 3 minutes, the turn shows `browser_open` and a click (`browser_act`) that returned
without an error, the reply names the IANA page (`/IANA|Example Domains/i`), and the tool wrote its data folder
(`agent/tool-data/web-browser`: `browserd.log` when the browser started during the run, else the files it writes on
every page). The engine chosen before is put back at the end. It writes `e2e-browser-<time>.json` and `.md` (on a FAIL:
the turn's tool steps, the error events, the engine's own tool errors and the console's tail): attach the `.md` to the
release report.

- **Mandatory on macOS, Windows and Linux**, on real machines (not CI: it needs the engines' real sign-ins), for every
  engine signed in on that machine. Sign in the engines you can on each machine first; Claude Code on a Mac is not
  enough, since it is the one engine whose process is not sandboxed there.
- `--list` first: the plan and which engines would run, nothing changed. Run it as the install's user: `--instance`
  signs in with the install's settings key (`agent/.one/one.json`); elsewhere `--url … --password … --home <agent>`.
- It clears the assistant's conversation once per engine (the memory files stay): use the release's throwaway install
  (step 5), not someone's daily one.
- The deterministic side of the same bug class runs in CI on every commit: `test/nat-td1-tool-data.test.ts` checks
  that each Kriya tool, started the way sessions start it, can write `tool-data/<slug>` for every engine's guard plan
  on darwin, linux and win32 (live under the real Seatbelt guard on a Mac), and that the engine still can't read it.

## Release notes: one source, four places

docs/WHATS-NEW.md says, per version, what you can now do, in plain words, grouped (Voice, Workers & engines,
Browser & devices, Security, Install), with a one-line summary (`> `, at most 300 characters). **Release notes say
only what shipped: no "Coming next"** (no roadmap, no planned items; `--check` refuses a `## Coming next` section).
CHANGELOG.md keeps every detail. No issue ids, internal names or hostnames: `--check` refuses the obvious ones. `scripts/release-notes.mjs`
turns it into:

| Where | How | When |
|---|---|---|
| README.md, "What's new in X.Y.Z" (5–7 bullets: the bold ones first, then each group's first; links to getkriya.in/releases and the GitHub Release) | `node scripts/release-notes.mjs --readme --write` | step 1b |
| `latest.json`'s `notes` (the summary Settings → Updates shows when an update is available) | `npm run release` (`--summary X.Y.Z`) | step 4 |
| The GitHub Release | `--github X.Y.Z` → `dist/release-notes/github.md` | step 6 |
| getkriya.in/releases and the home page's "New · X.Y.Z" strip | `scripts/portal.sh notes`; the portal's build reads it with the staged CHANGELOG | step 7 |

Rollback: mark the previous release as the latest on GitHub (or upload its `latest.json` again), so installs stop
offering the bad one; the portal by re-staging the previous tag (`scripts/portal.sh fetch v<previous>`) and
deploying. An install that took an update keeps the previous version and goes back to it by itself when the new one
fails to start (`server/nativeupdater.ts`).

## Known gaps

- Releases are not signed yet: the installers and the updater check the SHA-256 that `latest.json` names, which
  proves the download matches the Release, not who made it. The plan: docs/SECURITY-SUPPLY-CHAIN.md.
- The native bundles (the macOS .app/.dmg, the Windows setup .exe) are unsigned (Gatekeeper and SmartScreen warn).
