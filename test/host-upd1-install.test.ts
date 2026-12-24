import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// HOST-UPD1: the Kriya Host update cut off at every step. Every ending is "finished" or "rolled back", and reported.
// A fake portal and Kriya One, the real sh and curl, and fake kriya-host programs in a temp HOME.

const SCRIPT = path.resolve(import.meta.dirname, '..', 'host', 'install', 'install.sh');
const os = process.platform === 'darwin' ? 'darwin' : 'linux';
const BIN = `kriya-host-${os}-${process.arch === 'arm64' ? 'arm64' : 'amd64'}`;
const TOKEN = 'c'.repeat(32);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type World = { dir: string; khome: string; url: string; port: number; posts: string[]; gets: number; rejoin: boolean; download: 'ok' | 'cut' | 'cut-once' | 'stall'; srv: http.Server; bin: string; old: string; close(): void };
async function world(o: { startFails?: number; oldStartFails?: boolean; statusFails?: boolean } = {}): Promise<World> {
  const dir = tmpDir('kriya-hostupd1-');
  const khome = path.join(dir, '.kriya-host');
  fs.mkdirSync(path.join(khome, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(khome, 'config.json'), '{}');
  const log = path.join(dir, 'calls.log');
  const prog = (v: string, fails: number, status = 0) => `#!/bin/sh
echo "${v} $*" >>"${log}"
case "$1" in
  version) echo ${v} ;;
  install-service) [ "$(grep -c "^${v} install-service" "${log}")" -gt ${fails} ] || { echo "launchctl bootstrap: 5: Input/output error" >&2; exit 1; } ;;
  status) exit ${status} ;;
esac
exit 0
`;
  const w = { dir, khome, posts: [], gets: 0, rejoin: true, download: 'ok', old: prog('0.4.12', o.oldStartFails ? 99 : 0), bin: prog('0.4.14', o.startFails ?? 0, o.statusFails ? 1 : 0) } as unknown as World;
  fs.writeFileSync(path.join(khome, 'bin', 'kriya-host'), w.old, { mode: 0o755 });
  w.srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url!.endsWith(BIN)) {
        const mode = w.download;
        if (mode === 'ok') return void res.writeHead(200).end(w.bin);
        if (mode === 'cut-once') w.download = 'ok';
        res.writeHead(200, { 'content-length': Buffer.byteLength(w.bin) });
        res.write(w.bin.slice(0, 40));
        if (mode !== 'stall') setTimeout(() => res.destroy(), 30);
        return;
      }
      if (req.method === 'POST') return void (w.posts.push(JSON.parse(body).failed), res.end('{}'));
      w.gets++;
      res.writeHead(w.rejoin ? 200 : 202).end('{}');
    });
  });
  await new Promise<void>((r) => w.srv.listen(0, '127.0.0.1', () => r()));
  w.port = (w.srv.address() as any).port;
  w.url = `http://127.0.0.1:${w.port}`;
  w.close = () => (w.srv.close(), w.srv.closeAllConnections());
  after(() => w.close());
  return w;
}
function start(w: World, env: Record<string, string> = {}, script = SCRIPT) {
  const sha = crypto.createHash('sha256').update(w.bin).digest('hex');
  const c = spawn('sh', [script, '--url', w.url, '--portal', w.url, '--version', '0.4.14', '--sha256', sha, '--check-token', TOKEN, '--wait', '2'], { env: { PATH: '/usr/bin:/bin', HOME: w.dir, KRIYA_HOST_HOME: w.khome, KRIYA_UPDATE_POLL_S: '1', KRIYA_STALL_S: '2', ...env } });
  let out = '';
  c.stdout.on('data', (d) => (out += d));
  c.stderr.on('data', (d) => (out += d));
  const done = new Promise<{ status: number | null; out: string }>((r) => c.on('close', (status) => r({ status, out })));
  return { c, done };
}
const has = (w: World, f: string) => fs.existsSync(path.join(w.khome, f));
const read = (w: World, f: string) => fs.readFileSync(path.join(w.khome, f), 'utf8');
const isOld = (w: World) => assert.equal(read(w, 'bin/kriya-host'), w.old, 'the old program is in place');
const isNew = (w: World) => assert.equal(read(w, 'bin/kriya-host'), w.bin, 'the new program is in place');
const clean = (w: World) => assert.equal(has(w, 'update.json'), false, 'nothing is left open');
const until = async (f: () => boolean, what: string) => { for (let i = 0; i < 150; i++) { if (f()) return; await sleep(100); } assert.fail(`timed out: ${what}`); };
const T = { timeout: 40_000 };

test('faults of the Kriya Host update', { concurrency: 8 }, async (t) => {
  const all = [
    t.test('the download is cut off once: tried again, finished', T, async () => {
      const w = await world(); w.download = 'cut-once';
      const r = await start(w).done;
      assert.equal(r.status, 0, r.out); isNew(w); clean(w); assert.deepEqual(w.posts, []);
    }),
    t.test('the download is cut off every time: nothing changed, reported', T, async () => {
      const w = await world(); w.download = 'cut';
      const r = await start(w).done;
      assert.notEqual(r.status, 0); isOld(w); clean(w);
      assert.match(w.posts.join(), /failed; nothing was changed/);
    }),
    t.test('the download stalls: not waited for forever, reported', T, async () => {
      const w = await world(); w.download = 'stall';
      const r = await start(w).done;
      assert.notEqual(r.status, 0); isOld(w); clean(w); assert.equal(w.posts.length, 1);
    }),
    t.test('the script itself arrives only in part: nothing runs', T, async () => {
      const w = await world();
      const s = fs.readFileSync(SCRIPT, 'utf8');
      for (const part of [0.5, 0.8, 0.98]) {
        const f = path.join(w.dir, 'part.sh');
        fs.writeFileSync(f, s.slice(0, Math.floor(s.length * part)));
        const r = await start(w, {}, f).done;
        assert.notEqual(r.status, 0, `${part}`);
      }
      isOld(w); clean(w); assert.equal(has(w, 'bin/kriya-host.new'), false);
    }),
    t.test('the service does not start at first: tried again, finished', T, async () => {
      const w = await world({ startFails: 2 });
      const r = await start(w).done;
      assert.equal(r.status, 0, r.out); isNew(w); clean(w);
    }),
    t.test('the service never starts with the new one (the unguarded step of 0.5.8): rolled back, reported', T, async () => {
      const w = await world({ startFails: 99 });
      const r = await start(w).done;
      assert.notEqual(r.status, 0); isOld(w); clean(w);
      assert.match(w.posts.join(), /service did not start with kriya-host 0\.4\.14; rolled back/);
    }),
    t.test('neither service starts: the old program is in place and the report says what to run', T, async () => {
      const w = await world({ startFails: 99, oldStartFails: true });
      await start(w).done;
      isOld(w); clean(w); assert.match(w.posts.join(), /its service did not start: run this on that computer: .*kriya-host start/);
    }),
    t.test('kriya-host status fails: the update still gets its verdict from Kriya One', T, async () => {
      const w = await world({ statusFails: true });
      const r = await start(w).done;
      assert.equal(r.status, 0, r.out); isNew(w); clean(w);
    }),
    t.test('stopped (TERM) while it waits: rolled back, reported', T, async () => {
      const w = await world(); w.rejoin = false;
      const s = start(w, {});
      await until(() => w.gets > 0, 'waiting');
      s.c.kill('SIGTERM');
      const r = await s.done;
      assert.notEqual(r.status, 0); isOld(w); clean(w); assert.match(w.posts.join(), /was interrupted; rolled back/);
    }),
    t.test('no network while it waits: that time does not count; finished once Kriya One is back', T, async () => {
      const w = await world(); w.rejoin = false;
      const s = start(w);
      await until(() => w.gets > 0, 'waiting');
      w.close();
      await sleep(5000); // longer than --wait 2
      isNew(w);
      w.rejoin = true;
      await new Promise<void>((r) => w.srv.listen(w.port, '127.0.0.1', () => r()));
      const r = await s.done;
      assert.equal(r.status, 0, r.out); isNew(w); clean(w); assert.deepEqual(w.posts, []);
    }),
    t.test('no network for too long: rolled back; the report is sent when the network is back', T, async () => {
      const w = await world(); w.rejoin = false;
      const s = start(w, { KRIYA_UPDATE_OFFLINE_S: '2' });
      await until(() => w.gets > 0, 'waiting');
      w.close();
      await until(() => has(w, 'update.json') && /"state":"failed"/.test(read(w, 'update.json')), 'failed');
      isOld(w);
      await new Promise<void>((r) => w.srv.listen(w.port, '127.0.0.1', () => r()));
      await s.done;
      clean(w); assert.match(w.posts.join(), /could not be reached for .*rolled back/);
    }),
    t.test('the report never gets through: it stays in update.json (0600) for Kriya Host to send', T, async () => {
      const w = await world(); w.rejoin = false;
      const s = start(w, { KRIYA_UPDATE_OFFLINE_S: '1', KRIYA_UPDATE_REPORT_S: '2' });
      await until(() => w.gets > 0, 'waiting');
      w.close();
      await s.done;
      isOld(w);
      const j = JSON.parse(read(w, 'update.json'));
      assert.equal(j.state, 'failed'); assert.equal(j.token, TOKEN); assert.match(j.reason, /rolled back/);
      assert.equal(fs.statSync(path.join(w.khome, 'update.json')).mode & 0o777, 0o600);
    }),
    t.test('killed (-9) while it waits: update.json says what is open; the next try keeps the good old program', T, async () => {
      const w = await world(); w.rejoin = false;
      const s = start(w);
      await until(() => w.gets > 0, 'waiting');
      s.c.kill('SIGKILL');
      await s.done;
      const j = JSON.parse(read(w, 'update.json'));
      assert.equal(j.state, 'waiting'); assert.equal(j.from, '0.4.12'); assert.equal(j.to, '0.4.14');
      const r = await start(w).done; // it does not come back this time either
      assert.notEqual(r.status, 0);
      isOld(w); // 0.5.8's script had overwritten .prev with the unproven new one here
      clean(w);
    }),
    t.test('two updates at once: the second one ends without touching the first', T, async () => {
      const w = await world(); w.rejoin = false;
      const a = start(w);
      await until(() => w.gets > 0, 'waiting');
      const b = await start(w).done;
      assert.notEqual(b.status, 0); assert.match(b.out, /another update of this Kriya Host is running/);
      w.rejoin = true;
      assert.equal((await a.done).status, 0); isNew(w); clean(w);
    }),
  ];
  await Promise.all(all);
});
