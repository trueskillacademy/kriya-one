import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';
import { KEY_BOX, S1, S2, SECRET_VALUE, SESSION_DONE, startServer, type Server } from './fixtures/host-timeline-server.ts';

// 0.4.15 (JAIL3e), end to end: a real kriya-host of this tree (KRIYA_HOST_BIN, built from host/) in a temp HOME and
// KRIYA_HOST_HOME, joined as "box" to a real Kriya One server, answering worker.transcript from a session recorded as
// prepare records it. The panel's Transcript and How it was done come from it; the owner's own sessions there and a
// record pointing outside the job root are refused by the machine itself; once read, a finished worker's session
// still shows with the machine gone.

const BIN = process.env.KRIYA_HOST_BIN ?? '';
const skip = !BIN || !fs.existsSync(BIN) ? 'needs a kriya-host binary (KRIYA_HOST_BIN)' : false;
const ROOT = tmpDir('kriya-host-e2e-');
const H = path.join(ROOT, 'home');
const KH = path.join(H, '.kriya-host-test');
const JOBS = path.join(H, 'kriya-jobs');
const slug = (p: string) => path.resolve(p).replace(/[^a-zA-Z0-9]/g, '-');
let s: Server;
let kh: ChildProcess | null = null;
let khOut = '';

before(async () => {
  if (skip) return;
  s = await startServer({ remoteRoot: JOBS, fakeBox: false });
  fs.mkdirSync(KH, { recursive: true, mode: 0o700 });
  fs.mkdirSync(JOBS, { recursive: true });
  fs.writeFileSync(path.join(KH, 'config.json'), JSON.stringify({ url: s.base, machine: 'box', label: 'box', key: KEY_BOX, root: JOBS, launchpadHeal: { off: true } }), { mode: 0o600 });
  // As prepare records them (host/transcript.go recordSession): hwdone01's session, and hwlive01's pointing outside.
  fs.mkdirSync(path.join(KH, 'sessions'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(KH, 'sessions', 'hwdone01.json'), JSON.stringify({ sessionId: S1, folder: path.join(JOBS, 'vllm-1') }), { mode: 0o600 });
  fs.writeFileSync(path.join(KH, 'sessions', 'hwlive01.json'), JSON.stringify({ sessionId: S2, folder: path.join(H, 'private-project') }), { mode: 0o600 });
  const projects = path.join(H, '.claude', 'projects');
  fs.mkdirSync(path.join(projects, slug(path.join(JOBS, 'vllm-1'))), { recursive: true });
  fs.writeFileSync(path.join(projects, slug(path.join(JOBS, 'vllm-1')), `${S1}.jsonl`), SESSION_DONE);
  // The machine owner's own Claude Code session, in a project outside the job root.
  fs.mkdirSync(path.join(projects, slug(path.join(H, 'private-project'))), { recursive: true });
  fs.writeFileSync(path.join(projects, slug(path.join(H, 'private-project')), `${S2}.jsonl`), JSON.stringify({ type: 'user', message: { content: 'OWNER PRIVATE SESSION' } }) + '\n');
  kh = spawn(BIN, ['run'], { env: { PATH: process.env.PATH, HOME: H, KRIYA_HOST_HOME: KH, KRIYA_HOST_TMUX_SOCKET: `kh-e2e-${process.pid}`, KRIYA_HOST_LAUNCHPAD_HEAL: 'off', LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
  kh.stdout!.on('data', (d) => (khOut += d));
  kh.stderr!.on('data', (d) => (khOut += d));
});
after(async () => {
  if (kh && kh.exitCode === null && kh.signalCode === null) await new Promise<void>((r) => (kh!.once('exit', () => r()), kh!.kill()));
  await s?.stop();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function until<T>(what: string, fn: () => Promise<T>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    last = await fn().catch((e) => e);
    if (last && !(last instanceof Error)) return last as T;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}: ${String(last)}\n--- kriya-host ---\n${khOut.slice(-2000)}`);
}

test('a real Kriya Host sends a host worker its own session, and nothing else', { skip }, async () => {
  const t = await until('the transcript from box', async () => {
    const r = await s.api('/api/workers/hwdone01/transcript?full=1&limit=200');
    return r.body?.host?.source === 'live' ? r.body : null;
  });
  assert.equal(t.total, 15);
  assert.deepEqual(t.counts, { tools: 7, results: 6, denied: 1, errors: 0 });
  assert.ok(!JSON.stringify(t).includes(SECRET_VALUE));
  const how = await s.api('/api/workers/hwdone01/timeline');
  assert.equal(how.body.counts.denied, 1);
  assert.match(how.body.engine, /on box/);

  // hwlive01's record names a folder outside the job root: the machine refuses, nothing of the owner's shows.
  const x = await s.api('/api/workers/hwlive01/transcript?full=1');
  assert.equal(x.status, 200);
  assert.equal(x.body.total, 0);
  assert.ok(!JSON.stringify(x.body).includes('OWNER PRIVATE'), JSON.stringify(x.body));
  assert.match(x.body.note, /outside this machine's job root/);

  // The machine goes away: the finished worker's session is still there.
  await new Promise<void>((r) => (kh!.once('exit', () => r()), kh!.kill()));
  await until('box offline', async () => ((await s.api('/api/workers/hwlive01/timeline')).body?.note?.includes('offline') ? true : null));
  const again = await s.api('/api/workers/hwdone01/timeline');
  assert.equal(again.body.counts.denied, 1);
  assert.equal(again.body.host.source, 'cache');
});
