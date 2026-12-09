import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fakeGithub } from './fake-github.ts';
import { tmpDir } from './harness.ts';

// GH2 · part 3, Kriya One's side: a host worker's git or gh asks for the GitHub sign-in over its machine's link (POST
// /host/git-credential → onehosts.ts hostGitCredential; host/gitcred.go checked the asking process on the machine).
// Kriya checks again: a host worker of THAT machine, still running, github.com only; GitHub CLI's token from the
// server's private gh folder; every answer in the guard audit, never the token. And the job's guard policy carries
// "github" (Kriya's helper; the machine's own-login switch only when it is on).

const ROOT = tmpDir('github-host-');
const HOME = path.join(ROOT, 'upa');
const BIN = path.join(ROOT, 'bin');
const CTL = path.join(BIN, 'ctl');
fs.mkdirSync(CTL, { recursive: true });
fs.copyFileSync(path.join(import.meta.dirname, 'fake-gh.sh'), path.join(BIN, 'gh'));
fs.chmodSync(path.join(BIN, 'gh'), 0o755);
const TOKEN = 'gho_FakeHostWorkerToken000000000000000001';
fs.writeFileSync(path.join(CTL, 'token'), TOKEN);

process.env.KRIYA_MODE = 'one';
process.env.UPA_HOME = HOME;
delete process.env.UPA_SESSION_USER;
delete process.env.KRIYA_GITHUB_CLIENT_ID;
const github = await fakeGithub();
process.env.KRIYA_GITHUB_URL = github.url;
process.env.KRIYA_GITHUB_API = github.url;
process.env.KRIYA_GH_BIN = path.join(BIN, 'gh');
process.env.KRIYA_TERMINAL_HOME = path.join(ROOT, 'terminal');

const logged: string[] = [];
for (const k of ['log', 'error', 'warn'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => (logged.push(a.map(String).join(' ')), k === 'log' ? undefined : orig(...a));
}

const acct = await import('../server/githubaccount.ts');
const oneHosts = await import('../server/onehosts.ts');
const { auditLog } = await import('../server/guard.ts');

const ONE = path.join(HOME, '.one');
fs.mkdirSync(ONE, { recursive: true, mode: 0o700 });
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
  ghDir: path.join(ONE, 'gh'),
});

const workers: Record<string, { id: string; name: string; machine?: string; status: string }> = {
  'hw-a1': { id: 'hw-a1', name: 'site-build', machine: 'm-build', status: 'working' },
  'hw-b2': { id: 'hw-b2', name: 'elsewhere', machine: 'm-other', status: 'working' },
  'hw-c3': { id: 'hw-c3', name: 'finished', machine: 'm-build', status: 'done' },
};
const hw = { find: (id: string) => workers[id] ?? null } as any;
const box = { id: 'm-build', label: 'build-box' };
const ask = (body: Record<string, unknown>) => oneHosts.hostGitCredential(hw, box, body);

before(async () => {
  await acct.reset();
  await acct.start();
  fs.writeFileSync(path.join(CTL, 'approve'), '');
  const end = Date.now() + 10_000;
  while (acct.view().state !== 'signed-in') {
    if (Date.now() > end) throw new Error('not signed in');
    await new Promise((r) => setTimeout(r, 20));
  }
});
after(async () => {
  await acct.reset();
  await github.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('a running host worker of this machine gets GitHub CLI’s token for git push; audited without it', async () => {
  const r = await ask({ job: 'hw-a1', host: 'github.com', purpose: 'git', op: 'push' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { username: 'x-access-token', password: TOKEN });
  const a = auditLog(20).find((e: any) => e.action === 'github.credential.host.git' && e.result === 'allowed') as any;
  assert.ok(a, 'audited');
  assert.equal(a.kind, 'host');
  assert.match(a.target, /asha-k: push by host worker "site-build" on build-box/);
  assert.equal(a.session, 'hw:hw-a1');
  const g = await ask({ job: 'hw-a1', host: 'github.com', purpose: 'gh' });
  assert.equal(g.status, 200, 'the gh wrapper too');
});

test('refused: another machine’s worker, a finished one, an unknown job, another host', async () => {
  for (const [body, status, why] of [
    [{ job: 'hw-b2', host: 'github.com', purpose: 'git' }, 403, /not a host worker of build-box/],
    [{ job: 'hw-c3', host: 'github.com', purpose: 'git' }, 403, /isn't running/],
    [{ job: 'nope', host: 'github.com', purpose: 'git' }, 403, /not a host worker/],
    [{ host: 'github.com', purpose: 'git' }, 403, /not a host worker/],
    [{ job: 'hw-a1', host: 'gitlab.com', purpose: 'git' }, 403, /github\.com only/],
  ] as const) {
    const r = await ask(body);
    assert.equal(r.status, status, JSON.stringify(body));
    assert.match(String(r.body.error), why);
    assert.equal(r.body.password, undefined);
  }
  assert.ok(auditLog(50).filter((e: any) => e.action?.startsWith('github.credential.host.') && e.result === 'refused').length >= 5, 'each refusal audited');
});

test('signed out: nothing (404), and the token is nowhere in the audit, the log or the view', async () => {
  const audit = JSON.stringify(auditLog(200));
  assert.ok(!audit.includes(TOKEN), 'not in the audit');
  assert.ok(!logged.join('\n').includes(TOKEN), 'not in the log');
  assert.ok(!JSON.stringify(acct.view()).includes(TOKEN), 'not in the view');
  await acct.signOut();
  const r = await ask({ job: 'hw-a1', host: 'github.com', purpose: 'git', op: 'push' });
  assert.equal(r.status, 404);
  assert.match(String(r.body.error), /not signed in/);
});

test('the job’s guard policy carries "github": Kriya’s helper always, the machine’s own login is used first by Kriya Host, no setting (GH2b)', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'hosts', 'hostworkers.ts'), 'utf8');
  assert.match(src, /github: \{ kriya: true \}/);
  assert.doesNotMatch(src, /githubOwnLogin|ownLogin/, 'the per-machine switch is gone');
  const link = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'hosts', 'hostlink.ts'), 'utf8');
  assert.match(link, /p === '\/host\/git-credential' && method === 'POST'/);
  assert.match(link, /machineForKey\(req\.headers\.authorization/, 'the machine’s key, nothing else');
});
