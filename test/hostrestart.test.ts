import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya starts again, and its joined machines connect again a few seconds later. A host worker that had finished and had
// one more message waiting was reported "stalled, <machine> is offline" in those seconds. Now a machine gets a fair time
// after a start; one that stays away is still reported, and a finished worker is never called stalled for it.
// The machine is played: a WebSocket with its key that answers what it is asked.

const ROOT = tmpDir('kriya-hostrestart-');
process.env.UPA_HOME = path.join(ROOT, 'home');
process.env.HOSTS_ROOT = path.join(ROOT, 'hosts');
process.env.LP_RECONNECT_MS = '1500';
const KEYS = { desk: 'kh_test-key-of-the-desk', gone: 'kh_test-key-of-the-one-that-stays-away' };
const sha = (s: string) => `sha256:${crypto.createHash('sha256').update(s).digest('hex')}`;
const at = new Date(Date.now() - 5 * 60_000).toISOString();
const machine = (id: keyof typeof KEYS) => ({ id, label: id, owner: 'u1', users: [], keyHash: sha(KEYS[id]), createdAt: at, revokedAt: null, sudo: false, guard: { unguarded: true }, info: { version: '0.5.16', hostname: id, os: 'linux', arch: 'arm64', user: 'a', home: '/home/a', root: '/home/a/kriya-jobs', stateRoot: '/home/a/.kriya-host/jobs', url: 'http://127.0.0.1:1/' }, caps: { jobs: ['claude', 'task'], tmux: true, claude: { found: true, login: 'ok', path: 'claude', version: '2.1.358' } }, lastSeen: at });
const worker = (id: string, on: string, more: object) => ({
  id, agent: 'one', approvalId: '', name: id, task: 't', approach: '', verification: '', folder: path.join(ROOT, 'job'), remoteFolder: '/home/a/kriya-jobs/job', machine: on, synced: true, extraDirs: [], model: 'sonnet', effort: 'low', allow: [],
  status: 'done', progress: [], result: { status: 'done', summary: 'built', verification: 'ran it', outputs: [] }, pending: ['[master] One more thing.'], briefSent: true, nudges: 0, awaitingAnswer: false, finishedThisTurn: true,
  turn: null, sessionId: 's', token: `t-${id}`, createdAt: at, finishedAt: at, ...more,
});
fs.mkdirSync(path.join(process.env.HOSTS_ROOT, '_launchpad'), { recursive: true });
fs.writeFileSync(path.join(process.env.HOSTS_ROOT, '_launchpad', 'host-machines.json'), JSON.stringify({ machines: [machine('desk'), machine('gone')], codes: [] }));

const { paths } = await import('../server/hosts/config.ts');
const hostlink = await import('../server/hosts/hostlink.ts');
const hw = await import('../server/hosts/hostworkers.ts');
const server = http.createServer();
server.on('upgrade', hostlink.upgrade);
const asked: string[] = [];
let ws: WebSocket | null = null;
const connect = (id: keyof typeof KEYS) =>
  new Promise<void>((ok, no) => {
    ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/host/connect`, { headers: { authorization: `Bearer ${KEYS[id]}` } } as any);
    ws.onopen = () => ok();
    ws.onerror = () => no(new Error('the played machine could not connect'));
    ws.onmessage = (m) => {
      const c = JSON.parse(String(m.data));
      if (c.t === 'call') asked.push(`${c.op} ${JSON.stringify(c.args)}`); // never answered: the turn only has to begin
    };
  });
const news = () => hw.pendingRelays().map((r) => r.from);
const until = async (what: string, f: () => unknown, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (await f()) return;
  assert.fail(`never: ${what}; news: ${JSON.stringify(news())}; asked: ${JSON.stringify(asked)}`);
};
/** What the file says when Kriya starts. */
const start = (workers: object[]) => {
  hw.shutdown();
  fs.writeFileSync(paths.hostWorkers, JSON.stringify({ workers, relays: [], usedApprovals: [] }));
  hw.init();
};

before(async () => {
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  // The agent is there, but takes nothing (not linked): its news waits where the test can read it.
  fs.mkdirSync(paths.agent('one'), { recursive: true });
  fs.writeFileSync(path.join(paths.agent('one'), 'agent.json'), JSON.stringify({ id: 'one', name: 'one' }));
});
after(() => {
  hw.shutdown();
  ws?.close();
  server.closeAllConnections();
  server.close();
  setTimeout(() => process.exit(), 200).unref(); // the call that is never answered
});

test('a finished worker with one more message: its machine is back a moment after the start, and it gets the message', async () => {
  start([worker('hwdone01', 'desk', {})]);
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual([hw.find('hwdone01')!.status, news()], ['done', []], 'nothing is said while the machine may still come');
  assert.equal(hw.find('hwdone01')!.pending.length, 1);
  await connect('desk');
  await until('its session is asked for', () => asked.some((a) => a.includes('hwdone01')));
  assert.equal(hw.find('hwdone01')!.status, 'working');
  assert.deepEqual(news(), []);
});

test('the machine stays away: said once, the finished worker stays finished and keeps the message; one at work has stalled', async () => {
  start([worker('hwdone02', 'gone', {}), worker('hwwork02', 'gone', { status: 'working', result: null, finishedThisTurn: false, finishedAt: null })]);
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(news(), [], 'not before its time is over');
  await until('both are reported', () => news().length === 2);
  assert.deepEqual(news().sort(), ['host worker "hwdone02" (hwdone02) has a message waiting', 'host worker "hwwork02" (hwwork02) stalled']);
  const w = hw.find('hwdone02')!;
  assert.deepEqual([w.status, w.result!.summary, w.pending, w.finishedAt], ['done', 'built', ['[master] One more thing.'], at]);
  assert.equal(hw.find('hwwork02')!.status, 'stalled');
  assert.match(JSON.parse(fs.readFileSync(paths.hostWorkers, 'utf8')).relays.find((r: any) => r.worker === 'hwdone02').text, /gone is offline.*Its result stands/s);
});

test('long after the start an outage is reported at once', async () => {
  const t = Date.now();
  await hw.message('hwwork02', 'one', 'Go on.');
  await until('it is reported', () => news().filter((n) => /hwwork02.*stalled/.test(n)).length === 2);
  assert.ok(Date.now() - t < 1000, 'no waiting');
});
