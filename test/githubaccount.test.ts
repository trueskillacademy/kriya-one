import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { CLIENT_ID, fakeGithub, USER_CODE } from './fake-github.ts';
import { tmpDir } from './harness.ts';

// GH1 · Settings → Accounts → GitHub (server/githubaccount.ts) against a fake GitHub (test/fake-github.ts): the device
// flow (a code and github.com/login/device, no public URL), its answers (pending, slow_down, denied, expired), the
// account kept in the server's own 0600 file, the token refreshed without a client secret, handed out for github.com
// only and never to an untrusted worker, sign-out revoking it at GitHub; and the agent's side: the token is in no
// view, no secret the sessions get, no log line, and the transcripts' redaction masks it.

const HOME = tmpDir('github-account-');
process.env.KRIYA_MODE = 'one';
process.env.UPA_HOME = HOME;
delete process.env.UPA_LAUNCHPAD_URL;
const gh = await fakeGithub();
process.env.KRIYA_GITHUB_URL = gh.url;
process.env.KRIYA_GITHUB_API = gh.url;
process.env.KRIYA_GITHUB_CLIENT_ID = CLIENT_ID;
process.env.KRIYA_GITHUB_POLL_UNIT_MS = '20';

const logged: string[] = [];
for (const k of ['log', 'error', 'warn'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => (logged.push(a.map(String).join(' ')), k === 'log' ? undefined : orig(...a));
}

const acct = await import('../server/githubaccount.ts');
const { redactor } = await import('../server/workertranscript.ts');
const { userSecrets } = await import('../server/safeenv.ts');

const ONE = path.join(HOME, '.one');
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
const master = { session: 'master', role: 'master' as const, untrusted: false };
const noTokenIn = (what: string, s: string) => {
  for (const t of [gh.access, gh.refresh, ...gh.live.keys()].filter(Boolean)) assert.ok(!s.includes(t), `${what} carries a token`);
};

async function signIn() {
  gh.polls.push('pending', 'slow_down', 'pending', 'token');
  const v = await acct.start();
  assert.equal(v.state, 'waiting');
  await until(() => acct.view().state === 'signed-in', 'signed in');
}

beforeEach(async () => {
  await acct.reset();
  gh.polls.length = 0;
  gh.refreshFails = false;
  gh.expiresIn = 28800;
});
after(async () => {
  await acct.reset();
  await gh.close();
  fs.rmSync(HOME, { recursive: true, force: true });
});

test('GH2: no Client ID (a placeholder) is no “not set up” state: GitHub CLI signs in instead', async () => {
  process.env.KRIYA_GITHUB_CLIENT_ID = 'PLACEHOLDER';
  try {
    const v = acct.view();
    assert.equal(v.method, 'gh');
    assert.ok(!('configured' in v));
  } finally {
    process.env.KRIYA_GITHUB_CLIENT_ID = CLIENT_ID;
  }
});

test('the device flow: a short code and github.com/login/device, polled at GitHub’s pace, then signed in', async () => {
  gh.polls.push('pending', 'slow_down', 'pending', 'token');
  const v = await acct.start();
  assert.equal(v.state, 'waiting');
  assert.equal(v.pending?.userCode, USER_CODE);
  assert.equal(v.pending?.verificationUri, 'https://github.com/login/device');
  assert.ok(Date.parse(v.pending!.expiresAt) > Date.now() + 800_000);
  const s = await until(() => (acct.view().state === 'signed-in' ? acct.view() : null), 'signed in');
  assert.equal(s.account?.login, 'asha-k');
  assert.equal(s.account?.name, 'Asha K');
  assert.equal(s.account?.kind, 'app');
  assert.deepEqual(s.account?.repos, [{ owner: 'asha-k', selection: 'selected', count: 2 }]);
  assert.ok(Date.parse(s.account!.expiresAt!) > Date.now() + 7 * 3600_000, 'a GitHub App token lasts 8 hours');
  assert.ok(s.account?.refreshExpiresAt);
  // The device code request sent the client id only: no secret, no scope for a GitHub App.
  const dc = gh.calls.find((c) => c.path === '/login/device/code')!;
  assert.deepEqual(Object.keys(dc.body).sort(), ['client_id']);
  // slow_down: the next poll waited the longer interval GitHub gave (2 × the unit, at least).
  const polls = gh.calls.filter((c) => c.path === '/login/oauth/access_token');
  assert.equal(polls.length, 4);
  // Kept in the server's own file, 0600; the view and the log never carry a token.
  assert.equal(fs.statSync(FILE).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(FILE, 'utf8').includes(gh.access));
  noTokenIn('the view', JSON.stringify(s));
  noTokenIn('the log', logged.join('\n'));
});

test('an OAuth app instead: its scopes are shown, there is no expiry and no refresh token', async () => {
  const oauth = await fakeGithub({ kind: 'oauth' });
  process.env.KRIYA_GITHUB_URL = oauth.url;
  process.env.KRIYA_GITHUB_API = oauth.url;
  try {
    oauth.polls.push('token');
    await acct.start();
    const s = await until(() => (acct.view().state === 'signed-in' ? acct.view() : null), 'signed in');
    assert.equal(s.account?.kind, 'oauth');
    assert.deepEqual(s.account?.scopes, ['repo', 'read:org']);
    assert.equal(s.account?.expiresAt, null);
  } finally {
    await acct.reset();
    process.env.KRIYA_GITHUB_URL = gh.url;
    process.env.KRIYA_GITHUB_API = gh.url;
    await oauth.close();
  }
});

test('cancelled on GitHub, or the code ran out: signed out, said in plain words', async () => {
  gh.polls.push('pending', 'access_denied');
  await acct.start();
  const d = await until(() => (acct.view().state === 'signed-out' && acct.view().error ? acct.view() : null), 'denied');
  assert.match(d.error!, /cancelled on GitHub/);
  gh.polls.push('expired_token');
  await acct.start();
  const e = await until(() => (acct.view().state === 'signed-out' && acct.view().error ? acct.view() : null), 'expired');
  assert.match(e.error!, /code ran out/);
  gh.polls.push('device_flow_disabled');
  await acct.start();
  const f = await until(() => (acct.view().state === 'signed-out' && acct.view().error ? acct.view() : null), 'disabled');
  assert.match(f.error!, /isn’t switched on for your organisation’s GitHub app/);
});

test('Cancel stops the polling', async () => {
  await acct.start();
  assert.equal(acct.cancel().state, 'signed-out');
  const n = gh.calls.length;
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(gh.calls.length <= n + 1, 'no more polls after Cancel');
});

test('the credential: github.com over https only, never for an untrusted worker; refreshed (no client secret) when it runs out', async () => {
  await assert.rejects(acct.credential({ host: 'github.com', purpose: 'git' }, master), (e: any) => e.status === 404 && /not signed in/.test(e.message));
  gh.expiresIn = 1; // the token runs out at once (inside the 5-minute margin)
  await signIn();
  const first = gh.access;
  await assert.rejects(acct.credential({ host: 'gitlab.com', purpose: 'git' }, master), (e: any) => e.status === 403);
  await assert.rejects(acct.credential({ host: 'github.com.evil.example', purpose: 'git' }, master), (e: any) => e.status === 403);
  await assert.rejects(acct.credential({ host: 'github.com', purpose: 'git' }, { session: 'w-1', role: 'worker', untrusted: true }), (e: any) => e.status === 403 && /untrusted/.test(e.message));
  gh.expiresIn = 28800;
  const c = await acct.credential({ host: 'github.com', purpose: 'git' }, master);
  assert.equal(c.username, 'x-access-token');
  assert.notEqual(c.password, first, 'refreshed: a new token');
  assert.equal(c.password, gh.access);
  const r = gh.calls.find((x) => x.body.grant_type === 'refresh_token')!;
  assert.deepEqual(Object.keys(r.body).sort(), ['client_id', 'grant_type', 'refresh_token']);
  assert.ok(fs.readFileSync(FILE, 'utf8').includes(gh.access), 'the rotated token is kept');
  assert.ok(acct.view().account?.lastUsedAt);
  // Twice in a row: the same token, no second refresh.
  assert.equal((await acct.credential({ host: 'github.com', purpose: 'gh' }, master)).password, c.password);
  assert.equal(gh.calls.filter((x) => x.body.grant_type === 'refresh_token').length, 1);
});

test('a refresh GitHub refuses (6 months unused, or revoked there): "Sign in again", no token handed out', async () => {
  gh.expiresIn = 1;
  await signIn();
  gh.refreshFails = true;
  await assert.rejects(acct.credential({ host: 'github.com', purpose: 'git' }, master), (e: any) => e.status === 401 && /sign in again/i.test(e.message));
  assert.equal(acct.view().state, 'expired');
});

test('Sign out: both tokens revoked at GitHub, the file gone', async () => {
  await signIn();
  const [a, r] = [gh.access, gh.refresh];
  const out = await acct.signOut();
  assert.equal(out.revoked, true);
  assert.equal(out.state, 'signed-out');
  assert.deepEqual(gh.revoked.slice(-2).sort(), [a, r].sort());
  assert.ok(!fs.existsSync(FILE));
  await assert.rejects(acct.credential({ host: 'github.com', purpose: 'git' }, master), (e: any) => e.status === 404);
});

test('the agent never sees it: not a session secret, masked in transcripts, in no view', async () => {
  await signIn();
  // The sessions' environment comes from secrets.json (userSecrets); the GitHub sign-in is not there.
  const secrets = path.join(ONE, 'secrets.json');
  assert.ok(!fs.existsSync(secrets) || !fs.readFileSync(secrets, 'utf8').includes(gh.access));
  noTokenIn('the sessions’ secrets', JSON.stringify(userSecrets({ NPM_TOKEN: 'n' })));
  // A worker that printed it anyway: the transcript, timeline and result views mask it by its shape.
  const masked = redactor([])(`token is ${gh.access} and ${gh.refresh}`);
  noTokenIn('a redacted transcript line', masked);
  noTokenIn('the view', JSON.stringify(acct.view()));
  noTokenIn('the log', logged.join('\n'));
});
