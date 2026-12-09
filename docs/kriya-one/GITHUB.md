# Sign in to GitHub

Let the assistant and its workers put what they build on GitHub without pasting a token anywhere. Settings →
**Accounts** → **GitHub** → **Sign in to GitHub**: the card shows a short code and github.com/login/device (a button
and a QR code). You type the code on GitHub, press **Authorize**, choose the repositories, and the card sees the
sign-in finish by itself. It needs no public address: this is GitHub's device flow, the same as `gh auth login --web`.

`server/githubaccount.ts`, `web/one/cards/accounts.js`, `jail/gitcred.go`, `jail/gitcred_linux.go`.

## What the card shows

- **Signed in as** your name and @login.
- **Access**: with Kriya's GitHub App, the repositories you chose ("2 chosen repositories of asha-k", or "All
  repositories of …"); **Choose repositories** opens the app's page on GitHub to change them. With an OAuth app (a
  fork's own Client ID), its scopes.
- **Sign-in**: a GitHub App's sign-in lasts 8 hours and renews by itself (its renewal token lasts 6 months and is
  replaced at every renewal, so a sign-in that is used never runs out). An OAuth app's doesn't run out.
- **Last used**: when a push, fetch or `gh` command last used it.
- **Sign out**: Kriya forgets the sign-in and asks GitHub to cancel both tokens (GitHub's credential revocation API,
  which needs no app secret). If GitHub doesn't answer, remove Kriya on github.com → Settings → Applications.
- **Signed out by GitHub**: GitHub refused to renew it (unused for 6 months, or revoked there). **Sign in again**.

## How the assistant uses it without seeing it

The sign-in is kept by the Kriya One server only: `$UPA_HOME/.one/github.json`, mode 0600, in the server's own folder.
It is never in `secrets.json` (that one reaches the sessions' environment), never in a settings answer, a log line or
the chat; the command jail hides `.one` from every command.

- **git**: the image's git config asks `git-credential-kriya` first for `https://github.com`. It runs inside the
  jailed command and asks the jail's parent (outside the jail, the same broker that stops a session's own processes,
  `KRIYA_JAIL_CTL`). The parent checks **who** asks, from `/proc` (which the command can't fake): the helper must be
  started by git's https transport (`/usr/lib/git-core/git-remote-http`, i.e. a real `git push`, `fetch`, `pull` or
  `clone`), through git's own helper shell, of this session, jailed. It refuses when that git command traces HTTP
  (`GIT_TRACE_CURL`, `GIT_CURL_VERBOSE`, `GIT_TRACE_REDACT=0`), turns off or changes TLS checks, or uses a proxy other
  than the jail's (environment, `-c`, or git config `http.*proxy`, `http.sslVerify`, `http.sslCAInfo`, …). Only then
  does it ask the server (`POST /api/jail/credential`, with the session's token from the engine's environment, which
  the command never has). The server answers for `github.com` only, never to an untrusted worker, and writes each
  answer to the guard’s audit (`state/guard-audit.jsonl`, never the token). git gets the token on a pipe.
- **gh**: `/usr/local/bin/gh` is Kriya's wrapper. For commands that talk to GitHub's API (`pr`, `issue`, `api`,
  `repo view|create`, `release`, `run`, `workflow`, …) it gets the token the same way and runs the real gh with it, its
  editor, browser and pager pinned to harmless programs. `gh auth …`, extensions, aliases and the commands that run
  git with a repository's hooks (`repo clone|fork|sync`, `pr checkout`) run the real gh without Kriya's sign-in: use
  git for those (it has the sign-in).
- `git credential fill`, the helper run by hand, or a script around it get nothing: their parent isn't git's https
  transport. A jailed command can't reach the server's port either.

**Pushes still need your approvals.** A sign-in gives git a credential, not a permission: the engine's approval of
the command and the guard's outward rules apply as before.

What this does not stop (residual risk, kept small by the GitHub App: only the repositories you chose, 8-hour tokens):
a command that runs while a `gh` API command is running could read that gh's environment from `/proc`; and code the
assistant writes could push to the repositories you chose. Choose only the repositories the assistant should work on.

## Which sign-in is used (precedence)

| Where | 1st | 2nd | 3rd |
|---|---|---|---|
| The assistant's and workers' commands (jailed) | a `GH_TOKEN` / `GITHUB_TOKEN` you let commands use (Settings → Secrets → *Commands may use this*) | this sign-in (Accounts → GitHub) | none: the jail hides `~/.config/gh`, so a manual `gh auth login` is never used here |
| The Developer terminal (yours, not jailed) | `GH_TOKEN` if you set one there | your own `gh auth login` (gh's own store) | none: Kriya's helper answers only inside a session's command |

Kriya never writes gh's config, never runs `gh auth setup-git`, and signing out here doesn't touch a manual `gh` login
(nor the other way round). git's helper order for github.com is `git-credential-kriya`, then `gh auth git-credential`.

## For maintainers

- The GitHub App (owned by TrueSkill Academy): **Device flow enabled**; **User-to-server token expiration** on (the
  default; required for new apps from 5 Jan 2027); Repository permissions: Contents read & write, Pull requests read &
  write, Issues read & write, Metadata read, Workflows read & write (optional: pushing `.github/workflows` needs it).
  No callback URL, webhook or client secret is needed. Its slug and Client ID go in `release-identity.json`
  (`github.app`, `github.clientId`); until then `clientId` is `PLACEHOLDER…` and the card says sign-in isn't set up in
  this version (a `GH_TOKEN` secret still works).
- `KRIYA_GITHUB_CLIENT_ID` / `KRIYA_GITHUB_APP` override them (a fork's own app); `KRIYA_GITHUB_URL`,
  `KRIYA_GITHUB_API` and `KRIYA_GITHUB_POLL_UNIT_MS` are for tests (`test/fake-github.ts`).
- Tests: `test/githubaccount.test.ts` (the flow, refresh, revoke, the hand-out rules), `test/githubaccount-browser.test.ts`
  (the card, the routes, light and dark screenshots with `KRIYA_GITHUB_SHOTS=<dir>`), `jail/gitcred_test.go` and
  `jail/gitcred_linux_test.go` (who may ask, a jailed `git credential fill` getting nothing, under the real jail).
