import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// KH1 (founder 7 Dec): Kriya Host updates itself along with Kriya One. When the server is newer than a joined machine's
// Kriya Host, the machine is updated: only when it is idle, one machine at a time, the first one a canary (a failure
// pauses the rest and says why), from the Kriya portal's binary for the server's version, checked against the portal's
// SHA256SUMS; after it, the machine must come back with the new version within a timeout, else install.sh puts the old
// binary back and the machine shows "update failed: <reason>". Offline machines update when they reconnect. A platform
// that can't update itself from here shows "update by hand" with the command. One audit entry per update; the master's
// inbox only hears about failures.

const root = tmpDir('kriya-kh1-');
process.env.HOSTS_ROOT = root;
const state = path.join(root, '_launchpad');
fs.mkdirSync(state, { recursive: true });
const file = path.join(state, 'host-machines.json');
const audit = path.join(state, 'audit.jsonl');

// The fake Kriya portal: host/latest.json and host/<version>/SHA256SUMS.
const BIN = 'kriya-host-linux-arm64';
const SUM = crypto.createHash('sha256').update('fake kriya-host 0.4.14').digest('hex');
let portalHits: string[] = [];
let portalDown = false;
const portal = http.createServer((req, res) => {
  portalHits.push(req.url!);
  if (portalDown) return res.writeHead(503).end('down');
  if (req.url === '/host/latest.json') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"version":"0.4.14"}\n');
  if (req.url === '/host/0.4.14/SHA256SUMS') return res.writeHead(200).end(`${SUM}  ${BIN}\n${'b'.repeat(64)}  kriya-host-darwin-arm64\n${'d'.repeat(64)}  kriya-host-windows-arm64.exe\n`);
  res.writeHead(404).end('not found');
});
await new Promise<void>((r) => portal.listen(0, '127.0.0.1', () => r()));
process.env.KRIYA_PORTAL_URL = `http://127.0.0.1:${(portal.address() as any).port}`;
after(() => portal.close());

const mk = (id: string, version: string, o: { os?: string; jobs?: string[] } = {}) => ({
  id, label: id, owner: 'u1', users: [], keyHash: 'sha256:x', createdAt: '2026-12-01T10:00:00.000Z', revokedAt: null, sudo: false,
  info: { version, hostname: id, os: o.os ?? 'linux', arch: 'arm64', user: 'a', home: '/home/a', exe: '/home/a/.kriya-host/bin/kriya-host', root: '/home/a/kriya-jobs', stateRoot: '', url: 'https://kriya.example.ts.net:18814/' },
  caps: { jobs: o.jobs ?? ['claude', 'task'] }, lastSeen: null,
  guard: { allowAll: false, rw: [], ro: [], blocked: [], network: 'full', unguarded: false, updatedAt: '2026-12-01T10:00:00.000Z' },
});
fs.writeFileSync(file, JSON.stringify({ machines: [mk('alpha', '0.4.12'), mk('beta', '0.4.11'), mk('gamma', '0.4.12'), mk('current', '0.4.14'), mk('winbox', '0.4.12', { os: 'windows' }), mk('oldbox', '0.4.5', { jobs: ['claude'] })], codes: [] }));

const hostlink = await import('../server/hosts/hostlink.ts');
const hu = await import('../server/hosts/hostupdate.ts');

// The world around the rollout: which machines are online, their jobs, what they were asked to run, the inbox.
const online = new Set(['alpha', 'beta', 'gamma', 'current', 'winbox', 'oldbox']);
const jobs = new Map<string, number>();
const calls: { id: string; op: string; args: any }[] = [];
const inbox: string[] = [];
let clock = Date.parse('2026-12-07T09:00:00Z');
let enabled = true;
hu.configure({
  version: () => '0.4.14',
  enabled: () => enabled,
  online: (id) => online.has(id),
  jobsOn: (id) => jobs.get(id) ?? 0,
  // jobstate (HOST-UPD1: how did the update's job end?) starts nothing and is not counted.
  call: async (id, op, args) => (op === 'jobstate' ? { exists: true, running: true } : (calls.push({ id, op, args }), { ok: true })),
  notify: (text) => void inbox.push(text),
  now: () => clock,
  schedule: () => {}, // the test drives the ticks
});
const auditOf = (action: string) => (fs.existsSync(audit) ? fs.readFileSync(audit, 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.action === action);
const view = (id: string) => hu.view(hostlink.find(id)!);
/** Another machine joined (written as the CLI would: the module re-reads the file). */
const addMachine = (m: ReturnType<typeof mk>) => {
  fs.writeFileSync(file, JSON.stringify({ machines: [...hostlink.all(), m], codes: [] }));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 10_000 * (hostlink.all().length + 1)));
};
/** The machine came back (its Kriya Host said hello) with this version. */
const hello = (id: string, version: string) => {
  const m = hostlink.find(id)!;
  m.info = { ...m.info!, version };
  hu.onHello(m);
};

test('versions: newer, older, equal; unparseable ("dev") is never "older"', () => {
  assert.equal(hu.cmpVersion('0.4.14', '0.4.12'), 1);
  assert.equal(hu.cmpVersion('0.4.9', '0.4.12'), -1);
  assert.equal(hu.cmpVersion('0.4.14', '0.4.14'), 0);
  assert.equal(hu.cmpVersion('1.0.0', '0.99.99'), 1);
  assert.equal(hu.cmpVersion('dev', '0.4.14'), null);
});

test('the panel before the rollout: version, latest, status per machine; Windows and a too-old host: update by hand', async () => {
  await hu.refreshPortal();
  assert.equal(hu.rolloutView().portalLatest, '0.4.14');
  const a = view('alpha');
  assert.equal(a.version, '0.4.12');
  assert.equal(a.latest, '0.4.14');
  assert.equal(a.state, 'queued');
  assert.equal(view('current').state, 'up-to-date');
  const w = view('winbox');
  assert.equal(w.state, 'manual');
  assert.match(w.reason!, /Windows/);
  assert.match(w.command!, /install\.ps1\)\)\) -Portal http:\/\/127\.0\.0\.1:\d+ -Version 0\.4\.14 -Sha256 d{64}$/);
  const o = view('oldbox');
  assert.equal(o.state, 'manual');
  assert.match(o.reason!, /too old to update itself/);
  assert.match(o.command!, /^curl -fsSL https:\/\/kriya\.example\.ts\.net:18814\/host\/install\.sh \| sh -s -- --portal http:\/\/127\.0\.0\.1:\d+ --version 0\.4\.14 --sha256 [0-9a-f]{64}$/);
  // Below the minimum Kriya Host for the guard fix (0.4.13): a warning.
  assert.equal(a.minimum, '0.4.13');
  assert.match(a.warning!, /older than 0\.4\.13/);
  assert.equal(view('current').warning, null);
});

test('busy machines wait for idle; one machine at a time; the first is the canary; checksum from the portal', async () => {
  jobs.set('alpha', 2); // a host worker and a task job running there
  await hu.tick();
  assert.equal(view('alpha').state, 'waiting-idle');
  assert.match(view('alpha').reason!, /2 jobs running/);
  // Not alpha: the next idle one (beta) is started, and it is the canary.
  assert.equal(calls.length, 1);
  const c = calls[0]!;
  assert.equal(c.id, 'beta');
  assert.equal(c.op, 'task');
  assert.equal(c.args.folder, '/home/a/kriya-jobs/.kriya-host-update');
  const sha = crypto.createHash('sha256').update('fake kriya-host 0.4.14').digest('hex');
  assert.match(c.args.script, new RegExp(`^curl -fsSL https://kriya\\.example\\.ts\\.net:18814/host/install\\.sh \\| sh -s -- --url https://kriya\\.example\\.ts\\.net:18814 --portal http://127\\.0\\.0\\.1:\\d+ --version 0\\.4\\.14 --sha256 ${sha} --check-token [0-9a-f]{32} --wait \\d+$`));
  assert.ok(portalHits.includes('/host/0.4.14/SHA256SUMS'));
  const b = view('beta');
  assert.equal(b.state, 'updating');
  assert.equal(b.canary, true);
  assert.equal(hu.rolloutView().canary, 'beta');
  // While beta updates, nothing else starts.
  jobs.set('alpha', 0);
  await hu.tick();
  assert.equal(calls.length, 1);
  assert.equal(view('alpha').state, 'queued');
  assert.match(view('alpha').reason!, /one machine at a time|after beta/);
  // Audit: one entry for the start.
  const st = auditOf('host.autoupdate.start');
  assert.equal(st.length, 1);
  assert.deepEqual([st[0].machine, st[0].from, st[0].to, st[0].canary, st[0].by], ['beta', '0.4.11', '0.4.14', true, 'auto']);
});

test('the update-check route: waiting until the machine rejoined with the new version, then ok (token only)', async () => {
  const token = calls[0]!.args.script.match(/--check-token ([0-9a-f]{32})/)[1];
  assert.deepEqual(await hu.checkRoute(token, 'GET'), { status: 202, body: { state: 'waiting' } });
  assert.equal((await hu.checkRoute('f'.repeat(32), 'GET')).status, 404);
  assert.equal((await hu.checkRoute('../../etc', 'GET')).status, 404);
  hello('beta', '0.4.14');
  assert.deepEqual(await hu.checkRoute(token, 'GET'), { status: 200, body: { state: 'ok' } });
  assert.equal(view('beta').state, 'up-to-date');
  assert.equal(hu.rolloutView().canaryOk, true);
  assert.equal(auditOf('host.autoupdate.ok').length, 1);
  assert.equal(inbox.length, 0, 'success: nothing in the inbox');
});

test('a failed update (install.sh rolled back) pauses the rest; the reason shows; the inbox hears it once', async () => {
  await hu.tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.id, 'alpha');
  const token = calls[1]!.args.script.match(/--check-token ([0-9a-f]{32})/)[1];
  // install.sh says the new binary didn't come back, and it put the old one back.
  const r = await hu.checkRoute(token, 'POST', { failed: 'kriya-host 0.4.14 did not rejoin within 180 s; rolled back to the previous binary' });
  assert.equal(r.status, 200);
  const a = view('alpha');
  assert.equal(a.state, 'failed');
  assert.match(a.reason!, /did not rejoin within 180 s; rolled back/);
  const ro = hu.rolloutView();
  assert.equal(ro.paused?.machine, 'alpha');
  assert.match(ro.paused!.reason, /did not rejoin/);
  assert.equal(view('gamma').state, 'paused');
  assert.match(view('gamma').reason!, /alpha/);
  await hu.tick();
  assert.equal(calls.length, 2, 'paused: nothing else starts');
  assert.equal(inbox.length, 1);
  assert.match(inbox[0]!, /Kriya Host update failed on alpha \(0\.4\.12 → 0\.4\.14\)/);
  assert.equal(auditOf('host.autoupdate.failed').length, 1);
  // alpha reconnects with its old binary (rolled back): still failed, not retried by itself.
  hello('alpha', '0.4.12');
  assert.equal(view('alpha').state, 'failed');
});

test('resume: the rollout goes on; a machine that never comes back fails at the timeout', async () => {
  hu.resume('cli');
  assert.equal(hu.rolloutView().paused, null);
  await hu.tick();
  assert.equal(calls.length, 3);
  assert.equal(calls[2]!.id, 'gamma', 'the failed one is not retried by itself');
  clock += 11 * 60_000;
  await hu.tick();
  const g = view('gamma');
  assert.equal(g.state, 'failed');
  assert.match(g.reason!, /did not come back with Kriya Host 0\.4\.14 within 10 min/);
  assert.equal(hu.rolloutView().paused?.machine, 'gamma');
  assert.equal(inbox.length, 2);
});

test('Update now (the owner): works while paused and on a failed machine; a success clears the pause', async () => {
  const r = await hu.updateNow('cli', 'alpha');
  assert.equal(r.ok, true);
  assert.equal(calls.length, 4);
  assert.equal(calls[3]!.id, 'alpha');
  assert.equal(auditOf('host.autoupdate.start').at(-1).by, 'owner');
  hello('alpha', '0.4.14');
  assert.equal(view('alpha').state, 'up-to-date');
  // gamma's failure still pauses.
  assert.equal(hu.rolloutView().paused?.machine, 'gamma');
  await hu.updateNow('cli', 'gamma');
  hello('gamma', '0.4.14');
  assert.equal(hu.rolloutView().paused, null);
});

test('offline machines update when they reconnect; the setting off: nothing automatic, Update now still works', async () => {
  // A machine that was offline comes back, older.
  addMachine(mk('laptop', '0.4.12'));
  assert.equal(view('laptop').state, 'waiting-online');
  assert.match(view('laptop').reason!, /when it reconnects/);
  online.add('laptop');
  enabled = false;
  hello('laptop', '0.4.12');
  await hu.tick();
  const n = calls.length;
  assert.equal(view('laptop').state, 'off');
  enabled = true;
  hello('laptop', '0.4.12'); // a rejoin schedules a check
  await hu.tick();
  assert.equal(calls.length, n + 1);
  assert.equal(calls.at(-1)!.id, 'laptop');
});

test('the portal is down or lacks the version: waits (not a failure), nothing runs', async () => {
  hello('laptop', '0.4.14');
  addMachine(mk('newbie', '0.4.12'));
  online.add('newbie');
  hu._resetPortalCache();
  portalDown = true;
  const n = calls.length;
  await hu.tick();
  assert.equal(calls.length, n);
  assert.equal(view('newbie').state, 'queued');
  assert.match(view('newbie').reason!, /portal/);
  assert.equal(hu.rolloutView().paused, null);
  portalDown = false;
  hu._resetPortalCache();
});

test('red team: a checksum the portal does not list is refused; Update now takes no URL; offline refused', async () => {
  // A machine on an arch the portal doesn't list: refused, nothing runs there.
  addMachine({ ...mk('riscy', '0.4.12'), info: { ...mk('riscy', '0.4.12').info, arch: 'amd64' } });
  online.add('riscy');
  const n = calls.length;
  await assert.rejects(hu.updateNow('cli', 'riscy'), /SHA256SUMS doesn.t list kriya-host-linux-amd64/);
  assert.equal(calls.length, n);
  // Only the portal's address ever reaches the command (the request body is never read for it).
  await hu.updateNow('cli', 'newbie', { url: 'https://evil.example', portal: 'https://evil.example', sha256: 'a'.repeat(64) } as any);
  assert.doesNotMatch(calls.at(-1)!.args.script, /evil|a{64}/);
  online.delete('riscy');
  await assert.rejects(hu.updateNow('cli', 'riscy'), /offline/);
});

test('Windows: not automatic, but Update now runs the checked install.ps1 there (the route it had)', async () => {
  assert.equal(view('winbox').canUpdateNow, true);
  assert.equal(view('oldbox').canUpdateNow, false);
  await hu.updateNow('cli', 'winbox');
  const c = calls.at(-1)!;
  assert.equal(c.id, 'winbox');
  assert.match(c.args.script, /install\.ps1\)\)\) -Url https:\/\/kriya\.example\.ts\.net:18814 -Portal http:\/\/127\.0\.0\.1:\d+ -Version 0\.4\.14 -Sha256 d{64} -CheckToken [0-9a-f]{32} -Wait 180$/);
  assert.equal(c.args.folder, '/home/a/kriya-jobs\\.kriya-host-update');
  // A Kriya Host without task jobs: Update now says what to run instead.
  await assert.rejects(hu.updateNow('cli', 'oldbox'), /too old to update itself from here\. Run this on oldbox: curl -fsSL/);
});

test('a machine removed while it updates neither blocks nor pauses the rest', async () => {
  hello('winbox', '0.4.14'); // the Windows update and newbie's came back
  hello('newbie', '0.4.14');
  addMachine(mk('gone', '0.4.12'));
  online.add('gone');
  await hu.tick();
  assert.equal(view('gone').state, 'updating');
  fs.writeFileSync(file, JSON.stringify({ machines: hostlink.all().filter((m) => m.id !== 'gone'), codes: [] }));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 900_000));
  clock += 11 * 60_000;
  const n = inbox.length;
  await hu.tick();
  assert.equal(inbox.length, n, 'no failure reported for a removed machine');
  assert.equal(hu.rolloutView().paused, null);
});

test('min host version: a 0.4.12 Kriya Host on bubblewrap is refused guarded jobs with a clear message', async () => {
  const g = await import('../server/hosts/guard.ts');
  const caps = { available: true, backend: 'bwrap', reason: '', hint: '', network: true, landlockAbi: null, bwrap: '0.11.0', wsl: false, blocked: [] };
  const m = { label: 'deb', info: { os: 'linux', version: '0.4.12' }, caps: { guard: caps }, guard: { allowAll: false, rw: [], ro: [], blocked: [], network: 'full', unguarded: false, updatedAt: '' } } as any;
  const st = g.guardStatus(m);
  assert.equal(st.state, 'outdated');
  assert.match(st.line, /0\.4\.13/);
  assert.throws(() => g.policyFor(m), /Kriya Host 0\.4\.12 on deb is too old for the guard on bubblewrap \(it needs 0\.4\.13 or newer\): update Kriya Host there/);
  // 0.4.13+ and Landlock are fine; "Run unguarded" is the owner's choice and stays allowed.
  assert.equal(g.policyFor({ ...m, info: { os: 'linux', version: '0.4.13' } }).mode, 'guard');
  assert.equal(g.policyFor({ ...m, caps: { guard: { ...caps, backend: 'landlock' } } }).mode, 'guard');
  assert.equal(g.policyFor({ ...m, guard: { ...m.guard, unguarded: true } }).mode, 'unguarded');
});
