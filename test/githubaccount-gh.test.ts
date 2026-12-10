import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { CLIENT_ID, fakeGithub } from './fake-github.ts';
import { tmpDir } from './harness.ts';

// GH2 · Settings → Accounts → GitHub signs in with GitHub CLI's own login (server/githubaccount.ts), not an app of
// Kriya's: the server runs `gh auth login --web` itself, as its own user, with GH_CONFIG_DIR in its private .one/gh
// (0700), reads gh's code and github.com/login/device, presses Enter when gh asks, and sees gh finish. git and gh in a
// jailed command get the token through the broker (credential()), which asks `gh auth token` server-side. Sign out =
// `gh auth logout` + revoked at GitHub. A `gh auth login` the user made in the Developer terminal is offered, and
// copied into the server's folder only on a click. Against test/fake-gh.sh (gh 2.45.0's own output) and a fake GitHub
// for the revoke call. The token is never in a view, the log, the server's JSON, an argv or a session's environment.

const ROOT = tmpDir('github-gh-');
const HOME = path.join(ROOT, 'upa');
const TERM_HOME = path.join(ROOT, 'terminal-home');
const BIN = path.join(ROOT, 'bin');
const CTL = path.join(BIN, 'ctl');
fs.mkdirSync(CTL, { recursive: true });
fs.copyFileSync(path.join(import.meta.dirname, 'fake-gh.sh'), path.join(BIN, 'gh'));
fs.chmodSync(path.join(BIN, 'gh'), 0o755);
const TOKEN = 'gho_FakeDeviceFlowToken0000000000000001';
const TERM_TOKEN = 'gho_FakeTerminalToken00000000000000002';
fs.writeFileSync(path.join(CTL, 'token'), TOKEN);
fs.writeFileSync(path.join(CTL, 'logins'), `${TERM_TOKEN} dev-term\n`);

process.env.KRIYA_MODE = 'one';
process.env.UPA_HOME = HOME;
delete process.env.UPA_LAUNCHPAD_URL;
delete process.env.UPA_SESSION_USER;
delete process.env.KRIYA_GITHUB_CLIENT_ID;
delete process.env.KRIYA_GITHUB_APP;
process.env.GH_TOKEN = 'gho_ServerEnvTokenMustNotReachGh00000003'; // a stray one in the server's env: gh must not get it
const github = await fakeGithub();
process.env.KRIYA_GITHUB_URL = github.url;
process.env.KRIYA_GITHUB_API = github.url;
process.env.KRIYA_GITHUB_POLL_UNIT_MS = '20';
process.env.KRIYA_GH_BIN = path.join(BIN, 'gh');
process.env.KRIYA_TERMINAL_HOME = TERM_HOME;

const logged: string[] = [];
for (const k of ['log', 'error', 'warn'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => (logged.push(a.map(String).join(' ')), k === 'log' ? undefined : orig(...a));
}

const acct = await import('../server/githubaccount.ts');
const { userSecrets } = await import('../server/safeenv.ts');

const ONE = path.join(HOME, '.one');
const GHDIR = path.join(ONE, 'gh');
fs.mkdirSync(ONE, { recursive: true, mode: 0o700 });
const FILE = path.join(ONE, 'github.json');
acct.init({
  read: <T>(n: string): T | null => {
    try {
      return JSON.parse(fs.readFileSync(path.join(ONE, n), 'utf8')) as T;
    } catch {
      return null;
    }
  },
  write: (n: string, d: unknown) => fs.writeFileSync(path.join(ONE, n), JSON.stringify(d), { mode: 0o600 }),
  remove: (n: string) => fs.rmSync(path.join(ONE, n), { force: true }),
  ghDir: GHDIR,
});

async function until<T>(fn: () => T | undefined | null | false, what: string, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const calls = () => (fs.existsSync(path.join(CTL, 'calls.log')) ? fs.readFileSync(path.join(CTL, 'calls.log'), 'utf8') : '');
const master = { session: 'master', role: 'master' as const, untrusted: false };
const noTokenIn = (what: string, s: string) => {
  for (const t of [TOKEN, TERM_TOKEN]) assert.ok(!s.includes(t), `${what} carries a token`);
};
const hosts = () => path.join(GHDIR, 'hosts.yml');
const terminalHosts = path.join(TERM_HOME, '.config', 'gh', 'hosts.yml');

async function signIn() {
  const v = await acct.start();
  assert.equal(v.state, 'waiting');
  fs.writeFileSync(path.join(CTL, 'approve'), '');
  return until(() => (acct.view().state === 'signed-in' ? acct.view() : null), 'signed in');
}

beforeEach(async () => {
  await acct.reset();
  for (const f of ['approve', 'deny', 'mode', 'calls.log']) fs.rmSync(path.join(CTL, f), { force: true });
  fs.rmSync(TERM_HOME, { recursive: true, force: true });
  await acct.probeTerminal(true);
});
after(async () => {
  await acct.reset();
  await github.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// gh 2.45.0's real output, captured on a Linux host (`gh auth login --hostname github.com --git-protocol https --web
// --insecure-storage`, the code replaced): to a pipe, and in a terminal (where it asks for Enter, with colours).
const REAL_PIPE = '\n! First copy your one-time code: 3F2A-9C1B\nOpen this URL to continue in your web browser: https://github.com/login/device\n';
const REAL_TTY = '\x1b[0;33m!\x1b[0m First copy your one-time code: \x1b[0;1;39m3F2A-9C1B\x1b[0m\r\nPress Enter to open github.com in your browser... ';

test('the parser reads gh 2.45’s code and link, to a pipe and in a terminal', () => {
  assert.deepEqual(acct.parseGhLogin(REAL_PIPE), { code: '3F2A-9C1B', url: 'https://github.com/login/device', pressEnter: false, askGit: false });
  assert.deepEqual(acct.parseGhLogin(REAL_TTY), { code: '3F2A-9C1B', url: null, pressEnter: true, askGit: false });
  assert.deepEqual(acct.parseGhLogin('! First copy your one-time code: 3F2A'), { code: null, url: null, pressEnter: false, askGit: false }, 'half a code is no code');
  assert.equal(acct.parseGhLogin('Open this URL: https://github.com.evil.example/login/device').url, null, 'only github.com’s own page');
});

test('the default is GitHub CLI: no app of Kriya’s, nothing to set up', () => {
  const v = acct.view();
  assert.equal(v.method, 'gh');
  assert.equal(v.state, 'signed-out');
  assert.equal(v.org, null);
  assert.ok(!('configured' in v), 'no “not set up yet” state');
});

test('sign in: gh’s own device flow, run by the server in its private folder; the code and link on the card', async () => {
  const v = await acct.start();
  assert.equal(v.state, 'waiting');
  assert.equal(v.pending?.userCode, 'WDJB-MJHT');
  assert.equal(v.pending?.verificationUri, 'https://github.com/login/device');
  assert.ok(Date.parse(v.pending!.expiresAt) > Date.now() + 800_000);
  const run = calls().trim().split('\n').at(-1)!;
  assert.match(run, /:: auth login --hostname github\.com --git-protocol https --web --insecure-storage$/);
  assert.ok(run.startsWith(`${process.getuid!()} GH_CONFIG_DIR=${GHDIR} HOME=${GHDIR} GH_TOKEN= `), `gh ran as the server, in its folder, without GH_TOKEN: ${run}`);
  assert.equal(fs.statSync(GHDIR).mode & 0o777, 0o700, 'the folder is the server’s alone');
  fs.writeFileSync(path.join(CTL, 'approve'), '');
  const s = await until(() => (acct.view().state === 'signed-in' ? acct.view() : null), 'signed in');
  assert.equal(s.account?.kind, 'gh');
  assert.equal(s.account?.login, 'asha-k');
  assert.equal(s.account?.name, 'Asha K');
  assert.deepEqual(s.account?.scopes, ['gist', 'read:org', 'repo']);
  assert.equal(s.account?.source, 'login');
  assert.equal(s.account?.expiresAt, null, 'gh’s tokens don’t run out');
  assert.equal(s.manageUrl, 'https://github.com/settings/applications');
  // The token is in gh's hosts.yml (0600, in the 0700 folder), nowhere else of Kriya's.
  assert.equal(fs.statSync(hosts()).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(hosts(), 'utf8').includes(TOKEN));
  noTokenIn('github.json', fs.readFileSync(FILE, 'utf8'));
  noTokenIn('the view', JSON.stringify(s));
  noTokenIn('the log', logged.join('\n'));
  noTokenIn('gh’s argv', calls());
  assert.ok(!calls().includes('GH_TOKEN=set'), 'no gh run ever got GH_TOKEN');
});

test('gh asks for Enter (as in a terminal): the server presses it', async () => {
  fs.writeFileSync(path.join(CTL, 'mode'), 'enter');
  const v = await acct.start();
  assert.equal(v.pending?.userCode, 'WDJB-MJHT');
  assert.equal(v.pending?.verificationUri, 'https://github.com/login/device', 'the device page even when gh didn’t print it');
  await until(() => calls().includes('enter pressed'), 'Enter pressed');
  fs.writeFileSync(path.join(CTL, 'approve'), '');
  await until(() => acct.view().state === 'signed-in', 'signed in');
});

// gh 2.45's real first screen on build-box (git not set up for gh): a cursor query, then the Authenticate Git prompt.
const REAL_GITPROMPT = '\x1b[0G\x1b[2K\x1b[0;1;92m? \x1b[0m\x1b[0;1;99mAuthenticate Git with your GitHub credentials? \x1b[0m\x1b[0;39m(Y/n) \x1b[0m\x1b[?25l\x1b7\x1b[999;999f\x1b[6n';

test('gh asks “Authenticate Git with your GitHub credentials?” (and where the cursor is): the server answers both', async () => {
  assert.equal(acct.parseGhLogin(REAL_GITPROMPT).askGit, true);
  fs.writeFileSync(path.join(CTL, 'mode'), 'gitprompt');
  const v = await acct.start();
  assert.equal(v.pending?.userCode, 'WDJB-MJHT');
  assert.match(calls(), /cursor answered/);
  assert.match(calls(), /git prompt answered: n$/m, 'no: Kriya hands git the sign-in itself');
  fs.writeFileSync(path.join(CTL, 'approve'), '');
  await until(() => acct.view().state === 'signed-in', 'signed in');
});

test('“Also allow changes to GitHub Actions workflows” adds gh’s workflow scope', async () => {
  await acct.start({ workflow: true });
  assert.match(calls(), /--web --insecure-storage --scopes workflow$/m);
  fs.writeFileSync(path.join(CTL, 'approve'), '');
  const s = await until(() => (acct.view().state === 'signed-in' ? acct.view() : null), 'signed in');
  assert.deepEqual(s.account?.scopes, ['gist', 'read:org', 'repo', 'workflow']);
});

test('cancelled on GitHub: signed out, said in plain words; Cancel stops gh', async () => {
  await acct.start();
  fs.writeFileSync(path.join(CTL, 'deny'), '');
  const d = await until(() => (acct.view().state === 'signed-out' && acct.view().error ? acct.view() : null), 'denied');
  assert.match(d.error!, /cancelled on GitHub/);
  fs.rmSync(path.join(CTL, 'deny'));
  await acct.start();
  assert.equal(acct.cancel().state, 'signed-out');
  await until(() => calls().includes('killed'), 'gh stopped');
  assert.ok(!fs.existsSync(hosts()), 'nothing signed in');
  await assert.rejects(acct.credential({ host: 'github.com' }, master), (e: any) => e.status === 404);
});

test('the broker’s credential is gh’s token (gh auth token, server-side): github.com only, never an untrusted worker', async () => {
  await assert.rejects(acct.credential({ host: 'github.com', purpose: 'git' }, master), (e: any) => e.status === 404 && /not signed in/.test(e.message));
  await signIn();
  await assert.rejects(acct.credential({ host: 'gitlab.com', purpose: 'git' }, master), (e: any) => e.status === 403);
  await assert.rejects(acct.credential({ host: 'github.com', purpose: 'git' }, { session: 'w-1', role: 'worker', untrusted: true }), (e: any) => e.status === 403 && /untrusted/.test(e.message));
  const c = await acct.credential({ host: 'github.com', purpose: 'git' }, master);
  assert.deepEqual(c, { username: 'x-access-token', password: TOKEN, login: 'asha-k' });
  assert.match(calls(), /GH_CONFIG_DIR=\S+\/\.one\/gh .*:: auth token --hostname github\.com$/m);
  assert.ok(acct.view().account?.lastUsedAt);
  noTokenIn('the log', logged.join('\n'));
});

test('Sign out: gh auth logout, the token revoked at GitHub, nothing left; the link to GitHub CLI’s grant', async () => {
  await signIn();
  const out = await acct.signOut();
  assert.equal(out.state, 'signed-out');
  assert.equal(out.revoked, true);
  assert.equal(out.loggedOut, true);
  assert.equal(out.revokeUrl, 'https://github.com/settings/applications');
  assert.match(calls(), /:: auth logout --hostname github\.com$/m);
  assert.ok(github.revoked.includes(TOKEN), 'revoked at GitHub');
  assert.ok(!fs.existsSync(hosts()));
  assert.ok(!fs.existsSync(FILE));
  await assert.rejects(acct.credential({ host: 'github.com', purpose: 'git' }, master), (e: any) => e.status === 404);
});

test('a gh sign-in from the Developer terminal: offered, copied into the server’s folder only on a click', async () => {
  assert.equal(acct.view().terminal, undefined, 'nothing to offer');
  await assert.rejects(acct.importTerminal(), (e: any) => e.status === 404);
  // The user ran `gh auth login` in the Developer terminal (the agent user's ~/.config/gh).
  fs.mkdirSync(path.dirname(terminalHosts), { recursive: true });
  fs.writeFileSync(terminalHosts, `github.com:\n    oauth_token: ${TERM_TOKEN}\n    user: dev-term\n    git_protocol: https\n    scopes: 'gist', 'read:org', 'repo'\n`, { mode: 0o600 });
  await acct.probeTerminal(true);
  const offered = acct.view();
  assert.deepEqual(offered.terminal, { login: 'dev-term' });
  assert.equal(offered.state, 'signed-out', 'detecting it signs nothing in');
  assert.ok(!fs.existsSync(hosts()));
  await assert.rejects(acct.credential({ host: 'github.com' }, master), (e: any) => e.status === 404, 'workers get nothing before the click');
  noTokenIn('the offer', JSON.stringify(offered));
  // The click.
  const v = await acct.importTerminal();
  assert.equal(v.state, 'signed-in');
  assert.equal(v.account?.login, 'dev-term');
  assert.equal(v.account?.source, 'terminal');
  assert.equal(v.terminal, undefined);
  assert.ok(fs.readFileSync(hosts(), 'utf8').includes(TERM_TOKEN), 'now in the server’s own gh folder');
  assert.ok(fs.readFileSync(terminalHosts, 'utf8').includes(TERM_TOKEN), 'copied: the terminal keeps its own');
  assert.equal((await acct.credential({ host: 'github.com', purpose: 'git' }, master)).password, TERM_TOKEN);
  // How it got there: read by gh as the terminal's user (HOME = its home), handed to the server's gh on stdin.
  assert.match(calls(), new RegExp(`GH_CONFIG_DIR= HOME=${TERM_HOME} GH_TOKEN= :: auth token --hostname github\\.com$`, 'm'));
  assert.match(calls(), /GH_CONFIG_DIR=\S+\/\.one\/gh .*:: auth login --hostname github\.com --git-protocol https --insecure-storage --with-token$/m);
  noTokenIn('gh’s argv', calls());
  noTokenIn('the view', JSON.stringify(v));
  noTokenIn('github.json', fs.readFileSync(FILE, 'utf8'));
  noTokenIn('the log', logged.join('\n'));
  await assert.rejects(acct.importTerminal(), (e: any) => e.status === 409, 'already signed in');
});

test('the agent never sees it: not a session secret, not in its environment, behind the jail’s hidden .one', async () => {
  await signIn();
  noTokenIn('the sessions’ secrets', JSON.stringify(userSecrets({ NPM_TOKEN: 'n' })));
  const policy = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'docker', 'jail', 'policy.json'), 'utf8'));
  assert.ok(policy.hide.includes('${UPA_HOME}/.one'), 'the jail hides the server’s folder, and with it GH_CONFIG_DIR');
  assert.ok(GHDIR.startsWith(ONE + path.sep));
  noTokenIn('the view', JSON.stringify(acct.view()));
});

test('an organisation’s own GitHub App (its Client ID in Settings) instead of GitHub CLI; removing it goes back', async () => {
  await assert.rejects(async () => acct.setOrgApp({ clientId: 'not a client id!' }), (e: any) => e.status === 400);
  const v = acct.setOrgApp({ clientId: CLIENT_ID, app: 'acme-kriya' });
  assert.equal(v.method, 'app');
  assert.deepEqual(v.org, { clientId: CLIENT_ID, app: 'acme-kriya' });
  assert.equal(v.manageUrl, 'https://github.com/apps/acme-kriya/installations/new');
  github.polls.push('token');
  const w = await acct.start();
  assert.equal(w.state, 'waiting');
  assert.equal(github.calls.find((c) => c.path === '/login/device/code')?.body.client_id, CLIENT_ID);
  await until(() => acct.view().state === 'signed-in', 'signed in with the org app');
  assert.equal(acct.view().account?.kind, 'app');
  assert.throws(() => acct.setOrgApp({ clientId: '' }), (e: any) => e.status === 409, 'sign out first');
  await acct.signOut();
  assert.equal(acct.setOrgApp({ clientId: '' }).method, 'gh');
});

// GH2 review (dev.7): the terminal's hosts.yml is the assistant's user's file. In the container the server (upa, with
// CAP_DAC_READ_SEARCH) read it itself, following whatever it was: a FIFO there hung the whole server (the GitHub card
// asks on every view), a link to /dev/zero filled its memory. Now, when the sessions are another user, it is read as
// that user (a stand-in sudo here), with a time and size limit.
test('the terminal’s hosts.yml is read as the terminal’s user: a FIFO there can’t hang the server', { skip: process.platform === 'win32' }, async () => {
  const { execFileSync } = await import('node:child_process');
  const sudoLog = path.join(ROOT, 'sudo.log');
  const sudo = path.join(ROOT, 'sudo-standin');
  fs.writeFileSync(sudo, `#!/bin/sh\necho "$@" >> ${JSON.stringify(sudoLog)}\nwhile [ "$1" != "--" ]; do shift; done; shift\nexec "$@"\n`, { mode: 0o755 });
  const saved = { U: process.env.UPA_SESSION_USER, S: process.env.UPA_SUDO_BIN };
  process.env.UPA_SESSION_USER = 'kriya-test-terminal-user';
  process.env.UPA_SUDO_BIN = sudo;
  try {
    fs.mkdirSync(path.dirname(terminalHosts), { recursive: true });
    fs.writeFileSync(terminalHosts, `github.com:\n    oauth_token: ${TERM_TOKEN}\n    user: dev-term\n`, { mode: 0o600 });
    assert.deepEqual(await acct.probeTerminal(true), { login: 'dev-term' });
    assert.match(fs.readFileSync(sudoLog, 'utf8'), /-u kriya-test-terminal-user -- \/usr\/bin\/env .*\/bin\/cat -- \S+hosts\.yml/, 'read as the terminal’s user');
    fs.rmSync(terminalHosts);
    execFileSync('mkfifo', [terminalHosts]);
    const t0 = Date.now();
    let ticks = 0;
    const tick = setInterval(() => ticks++, 100);
    const seen = await acct.probeTerminal(true);
    clearInterval(tick);
    assert.equal(seen, null);
    assert.ok(Date.now() - t0 < 8_000, 'answered in time');
    assert.ok(ticks >= 3 || Date.now() - t0 < 300, `the event loop kept running (${ticks} ticks in ${Date.now() - t0} ms)`);
  } finally {
    fs.rmSync(terminalHosts, { force: true });
    if (saved.U === undefined) delete process.env.UPA_SESSION_USER;
    else process.env.UPA_SESSION_USER = saved.U;
    if (saved.S === undefined) delete process.env.UPA_SUDO_BIN;
    else process.env.UPA_SUDO_BIN = saved.S;
  }
});
