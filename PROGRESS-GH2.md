# GH2 progress (worker gh2-ghcli-signin-cc, continuing gh2-ghcli-signin-agy)

## Done by the previous worker (uncommitted when I took over)
- server/githubaccount.ts rewritten: gh CLI device flow via private pty (startGh/parseGhLogin), GH_CONFIG_DIR=.one/gh 0700,
  credential() via `gh auth token`, sign out (logout+revoke+rm), importTerminal/probeTerminal (Part 2), org app optional (setOrgApp).
- test/fake-gh.sh, test/githubaccount-gh.test.ts (unit tests for Parts 1+2).
- Real gh 2.45.0 output captured (agy logs/real-gh-login-image.log).

## Left
- [ ] run unit test (red on base / green now)
- [ ] one.ts: ghDir in init, routes start{workflow}/import/org; http.ts unchanged checks
- [ ] UI card (web/one/cards/accounts.js): gh copy, Copy, Open GitHub, QR, fewer permissions, import offer, sign-out link, org app setting, machine switch
- [ ] Part 3: Kriya Host `git-credential` helper + gh wrapper + job env; server endpoint for host credential; per-machine switch
- [ ] Go tests (golang:1.26), real push via mock TLS github.com
- [ ] browser test + screenshots, docs, lint, REPORT.md
