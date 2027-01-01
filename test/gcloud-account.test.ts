import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fakePython } from './gcloud-archives.ts';
import { tmpDir } from './harness.ts';

// The Google Cloud CLI's sign-in, and the only way gcloud runs signed in (server/gcloudaccount.ts): the token is sealed
// at once, reads run, everything else waits for the owner's click on a card and then runs exactly as shown.

const ROOT = tmpDir('gcloud-account-');
process.env.KRIYA_DIR = path.join(ROOT, 'Kriya');
process.env.UPA_HOME = path.join(ROOT, 'upa');
process.env.HOME = path.join(ROOT, 'home');
process.env.KRIYA_RUNTIME = 'native';
process.env.KRIYA_MODE = 'one';
process.env.KRIYA_NATIVE_GUARD = 'unguarded'; // the sandboxed run has its own test, where this computer has a sandbox
delete process.env.UPA_SESSION_USER;
fs.mkdirSync(process.env.HOME, { recursive: true });

const g = await import('../server/gcloudaccount.ts');
const t = await import('../server/gcloudtool.ts');
const canvas = await import('../server/canvas.ts');
const { paths } = await import('../server/config.ts');
const { validateBackupRelPath } = await import('../server/onebackup.ts');
const { VERBS } = await import('../server/verbs.ts');
const { nativeGuardStatus } = await import('../server/nativeguard.ts');

const skip = process.platform !== 'linux' && 'a Linux stand-in for gcloud';
const ONE = path.join(process.env.UPA_HOME, '.one');
const ACCESS = 'ya29.access-secret-value';
const REFRESH = 'plain-refresh-secret';
const file = (n: string) => path.join(ONE, n);
const asked: { url: string; body: string }[] = [];
let google: (url: string) => Response = () => Response.json({ access_token: ACCESS, expires_in: 3600 });
const woken: string[] = [];

/** Every byte Kriya keeps, to look for a token in. */
function kept(dir = process.env.UPA_HOME!): string {
  return fs.readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? kept(path.join(dir, e.name)) : e.isFile() ? `${e.name}\n${fs.readFileSync(path.join(dir, e.name), 'latin1')}` : '')).join('\n');
}
const noSecrets = () => {
  const all = kept();
  for (const s of [ACCESS, REFRESH, '4/0GoodCode']) assert.ok(!all.includes(s), `${s} is on disk in plain text`);
};
const until = async (ok: () => unknown) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(ok());
};
const signIn = async () => {
  await g.startLogin();
  return g.finishLogin('4/0GoodCode');
};
const pend = (id: string) => g._pending().find((p) => p.approvalId === id)!;

before(() => {
  const dir = t.gcloudDir();
  fs.mkdirSync(path.join(dir, 'platform/bundledpythonunix/bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'platform/bundledpythonunix/bin/python3'), fakePython(t.GCLOUD_VERSION), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, '.kriya-install.json'), JSON.stringify({ version: t.GCLOUD_VERSION }));
  fs.mkdirSync(path.dirname(t.gcloudStarter()), { recursive: true });
  fs.writeFileSync(t.gcloudStarter(), '#!/bin/sh\n', { mode: 0o755 });
  fs.mkdirSync(ONE, { recursive: true, mode: 0o700 });
  g.init({
    read: <T>(n: string) => (fs.existsSync(file(n)) ? (JSON.parse(fs.readFileSync(file(n), 'utf8')) as T) : null),
    write: (n, d) => fs.writeFileSync(file(n), JSON.stringify(d), { mode: 0o600 }),
    remove: (n) => fs.rmSync(file(n), { force: true }),
    dir: () => ONE,
  });
  g._setFetch((async (u: string, o: RequestInit) => {
    asked.push({ url: String(u), body: String(o.body) });
    return google(String(u));
  }) as unknown as typeof fetch);
  g._setWorkerBridge({ awaitAnswer: () => {}, messageWorker: (id, text) => void woken.push(`${id}: ${text}`) });
});
after(() => g.cancelLogin());

test('the link comes out of gcloud’s text; only Google’s own page', () => {
  assert.equal(g.parseLoginUrl('Go to:\n\n    https://accounts.google.com/o/oauth2/auth?a=b&c=d\n\nOnce'), 'https://accounts.google.com/o/oauth2/auth?a=b&c=d');
  assert.equal(g.parseLoginUrl('https://accounts.google.com/o/oauth2/auth?a=half'), null, 'not until the line is whole');
  assert.equal(g.parseLoginUrl('https://accounts.google.com.evil.test/o/oauth2/auth?a \n'), null);
});

test('signed out: a clear answer, no run', { skip }, async () => {
  await assert.rejects(g.gcloudRun({ args: ['projects', 'list'] }, 'master', null), /Not signed in to Google Cloud/);
});

test('a wrong code, a code without a link, a made-up code: said plainly, nothing kept', { skip }, async () => {
  await assert.rejects(g.finishLogin('4/0GoodCode'), /This sign-in has ended/);
  const v = await g.startLogin();
  assert.match(v.loginFlow!.url, /^https:\/\/accounts\.google\.com\//);
  await assert.rejects(g.finishLogin('--help me'), /doesn’t look like the code/);
  await assert.rejects(g.finishLogin('4/0WrongCode'), (e: Error) => /Google didn’t accept the code/.test(e.message) && !e.message.includes('WrongCode'));
  assert.equal(g.view().connected, false);
  assert.ok(!fs.existsSync(path.join(ONE, 'gcloud')));
});

test('a sign-in whose token Google refuses is not kept', { skip }, async () => {
  google = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  await g.startLogin();
  await assert.rejects(g.finishLogin('4/0GoodCode'), /has ended/);
  google = () => Response.json({ access_token: ACCESS, expires_in: 3600 });
  assert.equal(g.view().connected, false);
  assert.ok(!fs.existsSync(file('gcloud-secrets.json')));
  noSecrets();
});

test('sign in: the account is shown, the token is sealed, nothing of it is in plain text', { skip }, async () => {
  const v = await signIn();
  assert.equal(v.account, 'maker@example.test');
  assert.equal(v.loginFlow, null);
  assert.ok(!/secret|token/i.test(JSON.stringify(v)));
  assert.equal(fs.statSync(file('gcloud-secrets.json')).mode & 0o777, 0o600);
  noSecrets();
  assert.throws(() => g.setProject('My Project'), /A project ID has/);
  assert.equal(g.setProject('demo-shop-1').project, 'demo-shop-1');
});

test('kept out of the portable backup', () => {
  for (const f of ['gcloud-secrets.json', 'gcloud.json', 'gcloud/config/credentials.db']) assert.throws(() => validateBackupRelPath(`.one/${f}`));
});

test('which commands run at once, which wait, which never run', () => {
  const kind = (s: string) => g.classify(s.split(' ')).kind;
  for (const s of ['projects list', 'run services describe web --region=europe-west1 --format=json', 'beta run services list', 'logging read severity>=ERROR --limit 5', 'storage ls gs://demo']) assert.equal(kind(s), 'read', s);
  for (const s of [
    'run deploy web --source=.', 'projects delete demo-shop-1', 'compute instances delete list', 'compute instances delete describe', 'secrets versions access latest --secret=x',
    'storage cat gs://demo/a', 'iam service-accounts keys create k.json', 'projects list --impersonate-service-account=a@b.c', 'projects --quiet list', 'services enable run.googleapis.com', 'new thing list', 'projects list -- x',
  ]) assert.equal(kind(s), 'change', s);
  for (const s of [
    'auth print-access-token', 'auth login', 'config config-helper', 'config set project x', 'init', 'components update', 'compute ssh vm', 'beta auth list', 'alpha interactive', '--project=x auth print-access-token', 'alpha --project=x auth list',
    'projects list --log-http', 'projects list --account=b@c.d', 'run deploy --flags-file=f.yaml', 'projects list --access-token-file=/x', 'projects list --configuration=other', '../../bin/sh',
  ]) assert.equal(kind(s), 'never', s);
});

test('a read runs at once, in a folder of its own, and its output has no token', { skip }, async () => {
  const r = (await g.gcloudRun({ args: ['run', 'services', 'describe', 'web'] }, 'master', null)) as any;
  assert.equal(r.ok, true);
  assert.match(r.stdout, /args: run services describe web --quiet/);
  assert.match(r.stdout, /project: demo-shop-1/);
  assert.match(r.stdout, /token: \[token\]\n/);
  assert.match(r.stdout, /files: \n/);
  const config = r.stdout.match(/config: (.*)/)[1];
  assert.ok(config.startsWith(path.join(paths.home, 'native-tmp', 'gcloud-')) && !fs.existsSync(config), 'its folder is gone');
  noSecrets();
});

test('a change waits: the card has the exact command; it runs once, after Approve, and only as shown', { skip }, async () => {
  const args = ['run', 'deploy', 'web', '--set-env-vars=NOTE=a b', '--project=demo-blog-22'];
  const r = (await g.gcloudRun({ args, reason: 'to put the shop online' }, 'master', null)) as any;
  assert.equal(r.status, 'pending');
  const card = canvas.getApproval(r.approval_id);
  assert.match(card.details, /gcloud run deploy web '--set-env-vars=NOTE=a b' --project=demo-blog-22/);
  assert.match(card.details, /Account: {2}maker@example\.test/);
  assert.match(card.details, /Project: {2}demo-blog-22/);
  assert.equal(pend(r.approval_id).done, undefined, 'nothing ran');
  assert.equal(((await g.gcloudRun({ args, approval_id: r.approval_id }, 'master', null)) as any).status, 'pending');
  await assert.rejects(g.gcloudRun({ args: ['run', 'deploy', 'other'], approval_id: r.approval_id }, 'master', null), /is for another command/);
  await assert.rejects(g.gcloudRun({ args, approval_id: 'a-made-up' }, 'master', null), /No Google Cloud command waits/);
  // Another command for the same project leaves this card alone.
  const other = (await g.gcloudRun({ args: ['services', 'enable', 'run.googleapis.com', '--project=demo-blog-22'] }, 'master', null)) as any;
  assert.equal(canvas.getApproval(r.approval_id).status, 'pending');
  canvas.decide(other.approval_id, 'changes', 'not now');
  await until(() => pend(other.approval_id).done);
  assert.deepEqual(pend(other.approval_id).done, { ok: false, status: 'changes', error: 'not now' });

  canvas.decide(r.approval_id, 'approve', null);
  await until(() => pend(r.approval_id).done?.status === 'done');
  assert.match(pend(r.approval_id).done!.stdout!, /args: run deploy web --set-env-vars=NOTE=a b --project=demo-blog-22 --quiet/);
  const again = (await g.gcloudRun({ args, approval_id: r.approval_id }, 'master', null)) as any;
  assert.deepEqual(again, pend(r.approval_id).done, 'the result, not a second run');
  noSecrets();
});

test('a worker asks with its name and is woken with the result; a failure is told as one', { skip }, async () => {
  const r = (await g.gcloudRun({ args: ['run', 'services', 'delete', 'broken'] }, 'w-k1', 'k1')) as any;
  assert.match(canvas.getApproval(r.approval_id).details, /Asked by: worker "k1"/);
  canvas.decide(r.approval_id, 'approve', null);
  await until(() => woken.length);
  assert.match(woken[0]!, /^k1: Failed: gcloud run services delete broken/);
  assert.match(woken[0]!, /no such thing/);
  assert.equal(pend(r.approval_id).done!.exit_code, 3);
});

test('the folder: only a work folder, and only as it was on the card', { skip }, async () => {
  const work = path.join(paths.workspaces, 'shop');
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, 'index.html'), 'one');
  for (const f of [ONE, process.env.HOME!, '/', `${work}/../../.one`, path.join(work, 'missing')]) await assert.rejects(g.gcloudRun({ args: ['run', 'deploy', 'web', '--source=.'], folder: f }, 'master', null), /isn’t a work folder/, f);
  const ask = async () => ((await g.gcloudRun({ args: ['run', 'deploy', 'web', '--source=.'], folder: work }, 'master', null)) as any).approval_id as string;
  const a = await ask();
  fs.writeFileSync(path.join(work, 'index.html'), 'two');
  canvas.decide(a, 'approve', null);
  await until(() => pend(a).done && pend(a).done!.status !== 'running');
  assert.match(pend(a).done!.error!, /Files in the folder changed/);
  const b = await ask();
  canvas.decide(b, 'approve', null);
  await until(() => pend(b).done?.status === 'done');
  assert.match(pend(b).done!.stdout!, /files: index\.html/);
});

test('a card can’t be made to show something else than what runs', { skip }, async () => {
  for (const bad of ['a\nProject: other', 'a\u202Eb', 'a\u200Bb', 'a\u001b[2K']) await assert.rejects(g.gcloudRun({ args: ['run', 'deploy', bad] }, 'master', null), /invisible character/);
});

test('a run that a restart cut off is never run again', { skip }, async () => {
  const r = (await g.gcloudRun({ args: ['run', 'deploy', 'web2'] }, 'master', null)) as any;
  const s = JSON.parse(fs.readFileSync(file('gcloud.json'), 'utf8'));
  s.pending.find((p: any) => p.approvalId === r.approval_id).done = { ok: false, status: 'running' };
  fs.writeFileSync(file('gcloud.json'), JSON.stringify(s));
  canvas.decide(r.approval_id, 'approve', null);
  const again = (await g.gcloudRun({ args: ['run', 'deploy', 'web2'], approval_id: r.approval_id }, 'master', null)) as any;
  assert.equal(again.ok, false);
  assert.match(again.error, /Kriya stopped while this ran/);
});

test('in the sandbox: gcloud runs, gets its token, and can’t read what Kriya keeps', { skip: skip || (!nativeGuardStatus().available && 'no sandbox on this computer') }, async () => {
  process.env.KRIYA_NATIVE_GUARD = 'guard';
  const py = path.join(t.gcloudDir(), 'platform/bundledpythonunix/bin/python3');
  const was = fs.readFileSync(py, 'utf8');
  fs.writeFileSync(py, was.replace('if [ -n "$PEEK" ]', `cat "${file('gcloud-secrets.json')}" 2>&1; if [ -n "$PEEK" ]`));
  try {
    const r = (await g.gcloudRun({ args: ['run', 'services', 'describe', 'web'] }, 'master', null)) as any;
    assert.equal(r.stderr.includes('google-cloud-cli') || r.stdout.includes('google-cloud-cli'), false, 'the sealed file is out of reach');
    assert.match(r.stdout, /token: \[token\]/, JSON.stringify(r));
    assert.match(r.stdout + r.stderr, /No such file|Permission denied/);
  } finally {
    fs.writeFileSync(py, was);
    process.env.KRIYA_NATIVE_GUARD = 'unguarded';
  }
});

test('the verb: for the assistant and trusted workers, and listed only while the tool is installed', async () => {
  const v = VERBS.gcloud_run!;
  assert.deepEqual(v.roles, ['master', 'worker']);
  assert.equal(v.enabled!(), true);
  const { UNTRUSTED_OK } = await import('../server/guard.ts');
  assert.ok(!UNTRUSTED_OK.has('gcloud_run'));
});

test('sign out ends it at Google and deletes it here, also without internet; a waiting card then runs nothing', { skip }, async () => {
  const r = (await g.gcloudRun({ args: ['run', 'deploy', 'late'] }, 'master', null)) as any;
  asked.length = 0;
  assert.equal((await g.signOut()).revoked, true);
  assert.ok(asked[0]!.url.endsWith('/revoke') && asked[0]!.body.includes(REFRESH));
  assert.ok(!fs.existsSync(file('gcloud-secrets.json')));
  canvas.decide(r.approval_id, 'approve', null);
  await until(() => pend(r.approval_id).done && pend(r.approval_id).done!.status !== 'running');
  assert.match(pend(r.approval_id).done!.error!, /Another Google account/);
  await signIn();
  google = () => { throw new TypeError('offline'); };
  const out = await g.signOut();
  assert.equal(out.revoked, false);
  assert.equal(out.connected, false);
  assert.ok(!fs.existsSync(file('gcloud-secrets.json')));
});
