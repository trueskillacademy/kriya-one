import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { after, test } from 'node:test';
import { makeHome, record, rssMb, sampleHealthProcess, startServer, type Server } from './harness.ts';

// "/healthz stays under 200 ms while the state is saved with a big canvas history, and while big files are
// uploaded" (0.4.13 audit B1: each state.json flush blocked 242–325 ms at 69 MB; B4: a 190 MB upload was buffered,
// concatenated and written synchronously, 147 ms lag and +160 MB RSS each). Sizes: KRIYA_RESP_CANVAS_ITEMS items ×
// KRIYA_RESP_CANVAS_KB of state (default 80 × 400 KB), uploads of KRIYA_RESP_UPLOAD_MB (default 3 × 190 MB at once).
// /healthz is sampled from a separate process (0.4.15): this process pushes the uploads, and its own timers ran late
// while it did (0.4.14: one ~360 ms sample here while a separate sampler saw 6 ms max and the server's lag was 37 ms).

const ITEMS = Number(process.env.KRIYA_RESP_CANVAS_ITEMS || 80);
const KB = Number(process.env.KRIYA_RESP_CANVAS_KB || 400);
const UPLOAD_MB = Number(process.env.KRIYA_RESP_UPLOAD_MB || 190);
let server: Server | null = null;

/** POST /api/upload saying 300 MB and sending nothing: the status the server answers within 5 s (0: none). */
async function tooBig(s: Server): Promise<number> {
  const auth = await s.api('GET', '/api/one/state');
  void auth;
  return new Promise((resolve) => {
    const u = new URL('/api/upload', s.base);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { ...s.authHeaders(), 'content-type': 'application/octet-stream', 'content-length': String(300 * 1024 * 1024) } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
      req.destroy();
    });
    req.on('error', () => resolve(0));
    req.setTimeout(5000, () => (req.destroy(), resolve(0)));
    req.flushHeaders();
  });
}
after(async () => server?.stop('SIGKILL'));

test(`state.json with ${ITEMS} canvas items × ${KB} KB of state: 20 canvas_set_state calls, /healthz max < 200 ms`, { timeout: 900_000 }, async () => {
  const h = makeHome();
  server = await startServer(h);
  const s = server;
  const rows = Array.from({ length: Math.round((KB * 1024) / 60) }, (_, i) => ({ i, t: `row of canvas history text ${i}`, v: i * 1.5 }));
  const ids: string[] = [];
  for (let k = 0; k < ITEMS; k++) {
    const r = await s.verb('canvas_show', { html: `<h1>${k}</h1>`, title: `big ${k}` });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    ids.push(r.body.item_id);
    assert.equal((await s.verb('canvas_set_state', { item_id: r.body.item_id, state: { rows } })).status, 200);
  }
  await new Promise((r) => setTimeout(r, 1500)); // the last flush
  const hz = await sampleHealthProcess(s.base);
  await hz.resetLag();
  const calls: number[] = [];
  for (let k = 0; k < 20; k++) {
    const r = await s.verb('canvas_set_state', { item_id: ids[k % ids.length], state: { rows, k } });
    assert.equal(r.status, 200);
    calls.push(Math.round(r.ms));
    await new Promise((r2) => setTimeout(r2, 300)); // each change gets its own flush (150 ms debounce)
  }
  await new Promise((r) => setTimeout(r, 1000));
  const sum = await hz.stop();
  const stateMb = Math.round(fs.statSync(path.join(h, 'state', 'state.json')).size / 1e5) / 10;
  record('state-big-canvas', { items: ITEMS, kb: KB, stateJsonMb: stateMb, setStateMs: calls, health: sum });
  assert.ok(sum.max < 200, `healthz max ${sum.max} ms (${JSON.stringify(sum)})`);
  assert.ok(sum.p99 < 100, `healthz p99 ${sum.p99} ms`);
  if (sum.serverLagMaxMs !== null) assert.ok(sum.serverLagMaxMs < 200, `server lag max ${sum.serverLagMaxMs} ms`);
  // The state survives a restart (whatever file it is kept in).
  await s.stop();
  server = await startServer(h);
  const r = await server.verb('canvas_get_state', { item_id: ids[3] });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.equal(JSON.stringify(r.body).includes('row of canvas history text 100'), true, 'the state came back after a restart');
  await server.stop();
  server = null;
});

test(`3 uploads of ${UPLOAD_MB} MB at once: /healthz max < 200 ms, the server's memory doesn't grow by the uploads`, { timeout: 600_000 }, async () => {
  const h = makeHome();
  server = await startServer(h);
  const s = server;
  await s.api('GET', '/api/one/state'); // sign in
  const buf = Buffer.alloc(UPLOAD_MB * 1024 * 1024, 7);
  const rss0 = rssMb(s.proc.pid!)!;
  let rssMax = rss0;
  const rssT = setInterval(() => (rssMax = Math.max(rssMax, rssMb(s.proc.pid!) ?? 0)), 50);
  const hz = await sampleHealthProcess(s.base);
  assert.notEqual(hz.pid, process.pid);
  await hz.resetLag();
  const t0 = performance.now();
  const rs = await Promise.all([1, 2, 3].map((i) => s.api('POST', '/api/upload', undefined, buf, { 'x-filename': `big-${i}.bin` })));
  clearInterval(rssT);
  const sum = await hz.stop();
  const pushMs = performance.now() - t0;
  for (const r of rs) assert.equal(r.status, 200, JSON.stringify(r.body));
  for (const r of rs) assert.equal(fs.statSync(r.body.path).size, buf.length, 'the whole file is there');
  // Too big: refused at once from its Content-Length, before any of the body is read.
  const big = await tooBig(s);
  record('upload-200mb', { mb: UPLOAD_MB, parallel: 3, ms: rs.map((r) => Math.round(r.ms)), rssStartMb: rss0, rssPeakMb: rssMax, health: sum });
  // The sampler kept its pace (one every 50 ms, 70 % of that at least) while this process pushed the uploads: it was
  // not held up by them (in this process it got about half: 10 samples in 950 ms).
  assert.ok(sum.n >= Math.floor((pushMs / 50) * 0.7), `${sum.n} /healthz samples in ${Math.round(pushMs)} ms`);
  assert.ok(sum.max < 200, `healthz max ${sum.max} ms (${JSON.stringify(sum)})`);
  if (sum.serverLagMaxMs !== null) assert.ok(sum.serverLagMaxMs < 200, `server lag max ${sum.serverLagMaxMs} ms`);
  assert.ok(rssMax - rss0 < 150, `RSS grew ${rssMax - rss0} MB for 3 × ${UPLOAD_MB} MB`);
  assert.equal(big, 413, 'a body over 200 MB is refused from its Content-Length');
  await s.stop();
  server = null;
});
