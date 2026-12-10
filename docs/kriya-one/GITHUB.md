# Sign in to GitHub

Let the assistant and its workers put what they build on GitHub without pasting a token anywhere. Settings →
**Accounts** → **GitHub** → **Sign in to GitHub**: the card shows a one-time code (with **Copy**), an **Open GitHub**
button and a QR code for github.com/login/device. You enter the code on GitHub, press **Authorize github**, and the
card sees the sign-in finish by itself. It needs no public address and nothing to register: Kriya signs in with
**GitHub CLI** (GitHub's own app), exactly as `gh auth login --web` does.

`server/githubaccount.ts`, `web/one/cards/accounts.js`, `jail/gitcred.go`, `jail/gitcred_linux.go` (the assistant's
jailed commands), `host/gitcred.go`, `host/gitcred_linux.go` (host workers on your machines).

## What the card shows

- "Signs in with GitHub CLI (GitHub's own app). Kriya keeps the sign-in on this server. The assistant can use git and gh with it; it never sees the token."
- **What Kriya may do on GitHub**: **Fewer permissions** (the default) is GitHub CLI's minimum: your repositories (read
  and push); GitHub CLI also always asks to see your organisations and gists, and can't ask for less. **Also change
  GitHub Actions workflows** adds the `workflow` permission (pushing changes to `.github/workflows` needs it).
- **Signed in as** your name and @login; **May use**: the permissions GitHub granted; **Signed in with**: GitHub CLI,
  or GitHub CLI from the Developer terminal; **Last used**: when a push, fetch or `gh` command last used it.
- **Sign out**: `gh auth logout`, the sign-in cancelled at GitHub (GitHub's credential revocation API, which needs no
  app secret), and Kriya's private copy deleted. GitHub keeps listing GitHub CLI as an authorised app until you remove
  it there: **Review on GitHub** opens github.com/settings/applications.
- **GitHub CLI is signed in as @you in the Developer terminal**: if you ran `gh auth login` in Settings → Code →
  Developer terminal, the card offers **Use this GitHub sign-in for Kriya's workers too**. Nothing is used until you
  click; then Kriya copies that sign-in into its own private folder (the terminal keeps its own).
- **Use your organisation's own GitHub App instead** (optional): an organisation that wants its own app enters its
  Client ID (and the app's name, for **Choose repositories**). Kriya then signs in with GitHub's device flow for that
  app (Device Flow switched on in the app's settings): its 8-hour tokens renew by themselves, and the repositories are
  the ones chosen when installing it. Clearing the Client ID goes back to GitHub CLI.
- **Host workers on your machines**: no setting (GH2b). They use the machine's own GitHub login (`gh`'s hosts.yml) if it
  has one, otherwise this sign-in. The card says so. (The per-machine switch that was here is gone; a stored old value
  is ignored.)

## Where the sign-in lives

The Kriya One server runs `gh auth login --hostname github.com --git-protocol https --web --insecure-storage` itself, as
its own user (never the assistant's user, never in the command jail), on a private pseudo-terminal, with
`GH_CONFIG_DIR=$UPA_HOME/.one/gh` (mode 0700, the server's own folder; the jail hides `.one` from every command). It
reads gh's code and github.com/login/device from gh's output, answers gh's questions (Enter to continue; "Authenticate
Git with your GitHub credentials?" no: Kriya hands git the sign-in itself), and waits for gh to finish. gh's own
`hosts.yml` (0600) holds the token; `.one/github.json` holds only who is signed in. gh runs with an environment of
Kriya's making (no `GH_TOKEN`, proxy or CA override of the server's), and in the container only a gh that root
installed. The token is never in `secrets.json`, a settings answer, a log line or the chat.

## How the assistant uses it without seeing it

Whenever git or gh needs it, the server asks gh for it (`GH_CONFIG_DIR=… gh auth token`), server-side, and hands it to
that one command only, after these checks.

- **git** (the assistant's jailed commands): the image's git config asks `git-credential-kriya` first for
  `https://github.com`. It runs inside the jailed command and asks the jail's parent (outside the jail, the same broker
  that stops a session's own processes, `KRIYA_JAIL_CTL`). The parent checks **who** asks, from `/proc` (which the
  command can't fake): the helper must be started by git's https transport (`/usr/lib/git-core/git-remote-http`, i.e.
  a real `git push`, `fetch`, `pull` or `clone`), through git's own helper shell, of this session, jailed. It refuses
  when that git command traces HTTP (`GIT_TRACE_CURL`, `GIT_CURL_VERBOSE`, `GIT_TRACE_REDACT=0`), turns off or changes
  TLS checks, or uses a proxy other than the jail's (environment, `-c`, or git config `http.*proxy`, `http.sslVerify`,
  `http.sslCAInfo`, …). Only then does it ask the server (`POST /api/jail/credential`, with the session's token from
  the engine's environment, which the command never has). The server answers for `github.com` only, never to an
  untrusted worker, and writes each answer to the guard's audit (`state/guard-audit.jsonl`, never the token).
- **gh**: `/usr/local/bin/gh` is Kriya's wrapper. For commands that talk to GitHub's API (`pr`, `issue`, `api`,
  `repo view|create`, `release`, `run`, `workflow`, …) and for `gh auth status` it gets the token the same way and runs
  the real gh with it in that one child's environment (editor, browser and pager pinned to harmless programs); nothing
  is written to disk. `gh auth status` prints who is signed in and a line "via Kriya", with the token (if gh printed it)
  replaced by `***`. **Refused with a one-line message** (gh isn't run): `gh auth token|login|logout|refresh|switch|
  setup-git|git-credential`, `gh auth status -t|--show-token`, and `gh api --verbose` (it prints the request headers).
  Not signed in at Settings → Accounts → GitHub: "GitHub isn't signed in: Settings → Accounts → GitHub", exit 1.
  Extensions, aliases and the commands that run git with a repository's hooks (`repo clone|fork|sync`, `pr checkout`)
  run the real gh without Kriya's sign-in.
- `git credential fill`, the helper run by hand, or a script around it get nothing: their parent isn't git's https
  transport.

### Host workers (Kriya Host on your machines)

A host worker runs inside Kriya Host's guard (`kriya-host guard`, docs/HOST.md). For a job Kriya starts, the guard:

- gives the job's git, through its environment (`GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`, nothing
  written to a file), the helper list for `https://github.com`: reset, then `kriya-host git-credential`;
- puts a `gh` that is Kriya Host's wrapper first on the job's `PATH`;
- listens on a loopback port with a random key (`KRIYA_HOST_GITCRED`), outside the sandbox.

When git pushes, the helper asks the guard. The guard checks from `/proc`, as the jail's broker does: the asking
process is `kriya-host git-credential get`, started by git's helper shell from the system's own git https transport
(owned by root), a process of this job (it descends from the guard) and that git runs with this job's key; no HTTP
tracing, TLS or proxy override in its environment or git config. Then it asks Kriya One over the machine's
authenticated link (`POST /host/git-credential` with the machine's key, which the job can't read: `~/.kriya-host` is a
key file). Kriya checks again (a running host worker of that machine, `github.com` only), audits it (the guard audit,
kind `host`, with the account, the operation such as `push`, the worker and the machine; never the token), and answers.
The token goes to that one git process on a pipe; it is never written on the machine. The guard logs each answer in
the job's guard log, without the token. Linux for now (the checks read `/proc`); elsewhere the helper says nothing.

**The machine's own GitHub login comes first (GH2b, no setting).** `~/.config/gh` is not a key file any more: the guard
leaves it visible (every other key file stays hidden: SSH/GPG, git's credential stores and `.netrc`, cloud, browser,
password stores, Kriya's own). The git helper (`kriya-host git-credential`) first asks the machine's own `gh auth
git-credential`; only when the machine has no gh login does it ask Kriya for this sign-in. The job's `gh` is the real
gh as it is on such a machine, and gets Kriya's token only on one without a login. That login is used with everything it
may do, and Kriya doesn't check or record its use. (A `gh` that keeps its token in the desktop's keyring rather than
`hosts.yml` may not be reachable from the guard: it then falls back to Kriya's sign-in.)

**Pushes still need your approvals.** A sign-in gives git a credential, not a permission: the engine's approval of
the command, the host worker's approved brief and the guard's outward rules apply as before.

What this does not stop (residual risk): a command that runs while a `gh` API command is running could read that gh's
environment from `/proc`; and code the assistant writes could push to the repositories the sign-in reaches. GitHub
CLI's sign-in reaches every repository your account can push to (an organisation's own GitHub App: only the ones chosen
when installing it). For a narrower reach, use a separate GitHub account or your organisation's own app.

## Which sign-in is used (precedence)

| Where | 1st | 2nd | 3rd |
|---|---|---|---|
| The assistant's and workers' commands (jailed) | a `GH_TOKEN` / `GITHUB_TOKEN` you let commands use (Settings → Secrets → *Commands may use this*) | this sign-in (Accounts → GitHub) | none: the jail hides `~/.config/gh` |
| Host workers on a joined machine | a `GH_TOKEN` / `GITHUB_TOKEN` in the job's environment | the machine's own `gh auth login` (`~/.config/gh`) | this sign-in, through Kriya Host |
| The Developer terminal (yours, not jailed) | `GH_TOKEN` if you set one there | your own `gh auth login` | none: Kriya's helper answers only inside a session's command |

Signing out here doesn't touch the Developer terminal's own `gh` login (nor the other way round), even after you
copied it with **Use this GitHub sign-in for Kriya's workers too**. Kriya never runs `gh auth setup-git`.

## For maintainers

- Nothing to register: GitHub CLI's own app signs in. `release-identity.json`'s `github` block (GH1's planned Kriya
  App) is no longer used by the server.
- An organisation's own GitHub App: Settings (stored in `.one/github-org.json`), or `KRIYA_GITHUB_CLIENT_ID` /
  `KRIYA_GITHUB_APP` (a fork's). Its app needs **Device flow enabled**; permissions Contents, Pull requests, Issues
  (read & write), Metadata (read), Workflows (optional).
- Test knobs: `KRIYA_GH_BIN` (a fake gh), `KRIYA_TERMINAL_HOME`, `KRIYA_GITHUB_URL`, `KRIYA_GITHUB_API`,
  `KRIYA_GITHUB_POLL_UNIT_MS`, `KRIYA_GITHUB_SHOTS`.
- Tests: `test/githubaccount-gh.test.ts` (GitHub CLI's flow against `test/fake-gh.sh`, gh 2.45's own output; import;
  sign out), `test/githubaccount-host.test.ts` (Kriya One's side of a host worker's request),
  `test/githubaccount-gh-browser.test.ts` (the card, the routes, light and dark screenshots),
  `test/githubaccount.test.ts` and `test/githubaccount-browser.test.ts` (an organisation's app), `jail/gitcred*_test.go`,
  `host/gitcred*_test.go` (the host helper; a real `git push` through it against a TLS mock of github.com when
  `KRIYA_TEST_GITHUB_TLS` is set).
