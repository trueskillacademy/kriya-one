# Contributing to Kriya One

Thank you for helping. Kriya One is a Node 24 TypeScript server (run directly with `node file.ts`: type stripping, no
build step), a plain-JavaScript web panel, small Go programs (Kriya Host, the Windows guard) and native installers. Keep the runtime
dependencies small: four npm packages today (`@modelcontextprotocol/sdk`, `marked`, `playwright-core`, `zod`), no
native modules.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems: please report them
privately ([SECURITY.md](SECURITY.md)), not in an issue.

## Sign your commits (DCO)

Every commit must be signed off under the Developer Certificate of Origin below: it says you wrote the change, or
otherwise have the right to submit it under the project's licence (Apache-2.0). Add the line with `git commit -s`:

```
Signed-off-by: Your Name <you@example.com>
```

Use your real name (or the name you are known by) and an email address you can be reached at. Pull requests with an
unsigned commit can't be merged; `git commit --amend -s` (or `git rebase --signoff main`) fixes them.

```
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

## Getting started

```sh
npm ci                     # Node 24+
npm run lint               # tsc, node --check, the panel's own rules, shellcheck
npm test                   # unit, browser and tool tests (needs tmux; Chromium for the browser tests)
KRIYA_MODE=one UPA_HOME=/tmp/kriya-dev node server/main.ts   # a dev server on http://127.0.0.1:7800/setup
sh deploy/one/install.sh --name dev --port 8850   # this checkout installed as a native user service (nothing downloaded)
```

Chromium for the browser tests: `CHROMIUM_PATH`, else the newest Playwright Chromium in `~/.cache/ms-playwright`
(`npx playwright-core install chromium`). Kriya Host: `cd host && go test ./...` (Go 1.22+, or `host/build.sh`, which
uses the `golang` image through Docker when there is no local Go).

## Layout

```
server/            the Kriya One server (runs natively as the user; sessions run in the native OS guard)
server/hosts/      Kriya Host's server side: joining machines, their connections, host workers and task jobs on them
web/               the panel (plain JS + CSS); web/app/ its feature modules, web/one/ the setup and Settings pages,
                   web/help/ the in-app help, web/kit/ the UI kit, web/vendor/ and web/pdfview/ bundled libraries
host/              Kriya Host, the Go program a computer runs to join (host/build.sh; host/install/ its install scripts)
tools/<slug>/      the built-in tools: manifest.json + an optional MCP server (mcp.mjs) + an optional app
templates/         the bundled skills and the instructions templates
brands/            kriya (the product theme) and neutral (the fallback)
bin/               upa (the sessions' CLI), upa-hook and host-worker-hook (Claude Code hooks), kriya-native-shell.mjs
deploy/one/        the installers (install.sh, install.ps1) and the service managers (kriya-native.sh, kriya-native.ps1)
npm/               the npx launchers for Kriya Host and Kriya Clicker
scripts/           the test runner, coverage, lint, ci:local, the release
test/              the server and panel tests
docs/              the user and design documentation
```

**Server modules.** Import direction: `config` → `store`/`bus` → `tmux`/`session` → `master`/`workers` →
`verbs`/`mcp` → `http`/`main`. `safeenv.ts` is the only place that decides what child processes inherit: platform
secrets and engine credentials never pass. `one*.ts` are Kriya One's setup and settings; `localwork.ts` routes the
task board, playbooks, vocabulary (`onework.ts`) and the vault (`onevault.ts`) in process. ARCHITECTURE.md has the
whole picture.

## Tests

| Command | Runs |
|---|---|
| `npm test` | `unit`, `browser` and `tools`, files side by side (`scripts/test.mjs`) |
| `npm run test:unit` / `test:browser` / `test:tools` | one suite |
| `npm run test:changed` | only the files the branch's changes reach |
| `npm run test:failed` | only the files that failed last time |
| `npm run test:node22` | the unit suite on Node.js 22.24.0 LTS (what the Intel Mac app bundles); quirks in `scripts/node22-known-failures.txt` |
| `npm run coverage` | the same run under V8 coverage, one report (`coverage/index.html`; [docs/COVERAGE.md](docs/COVERAGE.md)) |
| `npm run ci:local` | the gate before a pull request: lint (with the native copy lint, `scripts/lint-native-copy.mjs`), Go (vet, build for 6 targets, `host/cmd/kriya-win-guard`, test), the Modern Web Guidance scan, the whole suite under coverage with the coverage floor |
| `npm run ci:local -- --security` | adds the advisory vulnerability scan (OSV-Scanner, npm audit, govulncheck): never fails the run (docs/SECURITY-SUPPLY-CHAIN.md) |

**Where tests go:** server code → `test/<module>.test.ts`; a tool → `tools/<slug>/test/*-test.mjs`; anything that
drives Chromium → a `*-browser.test.ts` name. Known environment-dependent failures are listed in
`scripts/ci-known-failures.txt` with the reason; take a line out when it passes.

**Parallel-safe tests.** Many files run at once, so a test file owns nothing outside its own temp folder and ports:
ports from `freePort()` (`test/harness.ts`; an agent server needs two: `freePort(2)` and `agentPorts(PORT)`), folders
from `tmpDir()`, a tmux socket of its own (`` UPA_TMUX_SOCKET: `upa-test-${PORT}` ``), and every process it starts
stopped in `after()` (`spawnTracked`/`killTracked` for helpers). `test/parallel-safe.test.ts` checks for fixed ports,
temp paths and sockets. Shared fixtures: `test/fixtures.ts`, `test/unasked.ts`.

## Pull requests

- One topic per pull request, with tests for what changed and `npm run ci:local` passing (or say what you couldn't
  run and why).
- Commit messages say what changed and why, in plain words; sign off every commit (above).
- Docs change with the code they describe.
- New dependencies, network calls or anything that touches secrets, sign-ins, approvals or the vault: explain why in
  the pull request; they get a closer review.
