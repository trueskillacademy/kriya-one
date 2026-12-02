// Switching the grounding model at runtime (lib/ground.mjs): two vision services from the agent server
// (UPA_SERVICE_VISION_LIST, the default first), one LocateAnything-like and one Holo-like that advertises a zoom pass;
// the choice per session in state/grounding.json (no restart: read on every call), "+ zoom" only where the service has
// it, "dom", fallbacks when a choice's service is gone, and what the results say.
//   node tools/web-browser/test/grounding-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-grounding-'));
process.env.WEB_BROWSER_STATE = STATE;
for (const k of ['LOCATE_URL', 'LOCATE_TOKEN', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_TOKEN', 'UPA_SERVICE_VISION_TIMEOUT_MS', 'UPA_SERVICE_VISION_LIST']) delete process.env[k];
const G = await import('../lib/ground.mjs');

// Two fake services: "la" (no zoom option) and "holo" (options.zoom in /v1/tasks, a different box when zoom=true).
const calls = [];
function fake(name, zoom) {
  return http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('latin1');
    calls.push({ name, url: req.url, auth: req.headers.authorization, zoom: /name="zoom"\r\n\r\ntrue/.test(body) });
    const send = (v) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (req.url === '/health') return send({ status: 'ok' });
    if (req.url === '/v1/tasks') return send({ tasks: [{ id: 'gui' }], ...(zoom ? { options: { zoom: 'bool: second zoom-in pass' } } : {}) });
    if (req.url === '/v1/locate') return send({ items: [{ type: 'box', box: name === 'holo' && /name="zoom"/.test(body) ? [100, 100, 110, 110] : name === 'holo' ? [50, 50, 70, 70] : [10, 20, 30, 40] }] });
    res.writeHead(404).end();
  });
}
const servers = { la: fake('la', false), holo: fake('holo', true) };
const url = {};
before(async () => {
  for (const [k, s] of Object.entries(servers)) {
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    url[k] = `http://127.0.0.1:${s.address().port}`;
  }
  // As the agent server passes them (safeenv.serviceEnv): the default first.
  process.env.UPA_SERVICE_VISION_LIST = JSON.stringify([
    { id: 'vision', label: 'Holo (vision grounding)', url: url.holo, token: 'holo-test-token', default: true },
    { id: 'locateanything', label: 'LocateAnything', url: `${url.la}/`, timeout_ms: 5000 },
  ]);
  process.env.UPA_SERVICE_VISION_URL = url.holo;
});
after(() => {
  for (const s of Object.values(servers)) s.close();
  fs.rmSync(STATE, { recursive: true, force: true });
});

const shot = { data: Buffer.from('jpeg') };

test('the services from the list, the default first, names without the parenthesis, tokens and timeouts kept', () => {
  const list = G.visionServices();
  assert.deepEqual(list.map((s) => [s.id, s.name, s.url, s.timeoutMs]), [['vision', 'Holo', url.holo, 30000], ['locateanything', 'LocateAnything', url.la, 5000]]);
  assert.deepEqual(list[0].headers, { authorization: 'Bearer holo-test-token' });
  assert.deepEqual(G.locateService(), { url: url.holo, headers: { authorization: 'Bearer holo-test-token' }, timeoutMs: 30000 });
});

test('the dropdown: each service, "+ zoom" only where /v1/tasks offers it, then DOM only', async () => {
  const o = await G.options('main');
  assert.deepEqual(o.map((x) => [x.id, x.name]), [['vision', 'Holo'], ['vision+zoom', 'Holo + zoom'], ['locateanything', 'LocateAnything'], ['dom', 'DOM only']]);
});

test('no choice yet: the default service, no zoom', async () => {
  assert.deepEqual((({ id, name, zoom }) => ({ id, name, zoom }))(G.resolve('main')), { id: 'vision', name: 'Holo', zoom: false });
  calls.length = 0;
  assert.deepEqual(await G.locateVision(shot, 'the button', false, 'main'), [{ x: 60, y: 60, box: [50, 50, 70, 70] }]);
  const loc = calls.find((c) => c.url === '/v1/locate');
  assert.equal(loc.name, 'holo');
  assert.equal(loc.zoom, false);
  assert.equal(loc.auth, 'Bearer holo-test-token');
});

test('switch a session at runtime: zoom=true goes to Holo, persisted in state/grounding.json', async () => {
  const r = await G.setChoice('main', 'vision+zoom');
  assert.equal(r.name, 'Holo + zoom');
  calls.length = 0;
  assert.deepEqual(await G.locateVision(shot, 'the button', false, 'main'), [{ x: 105, y: 105, box: [100, 100, 110, 110] }]);
  assert.equal(calls.find((c) => c.url === '/v1/locate').zoom, true);
  const saved = JSON.parse(fs.readFileSync(path.join(STATE, 'grounding.json'), 'utf8'));
  assert.equal(saved.sessions.main, 'vision+zoom');
  assert.equal(saved.default, 'vision+zoom', 'the agent\'s default for sessions that never chose');
  assert.equal(await G.groundingLine('main'), 'Holo + zoom');
  const st = await G.groundingState('main');
  assert.deepEqual([st.choice, st.name, st.vision, st.reachable], ['vision+zoom', 'Holo + zoom', true, true]);
});

test('sessions are independent: a worker on LocateAnything, main stays on Holo + zoom', async () => {
  await G.setChoice('w-a', 'locateanything');
  calls.length = 0;
  assert.deepEqual(await G.locateVision(shot, 'x', false, 'w-a'), [{ x: 20, y: 30, box: [10, 20, 30, 40] }]);
  assert.deepEqual(calls.filter((c) => c.url === '/v1/locate').map((c) => [c.name, c.zoom, c.auth]), [['la', false, undefined]]);
  assert.equal(G.resolve('main').id, 'vision+zoom');
  // A session that never chose follows the last choice made.
  assert.equal(G.resolve('w-new').id, 'locateanything');
});

test('DOM only: no vision call at all; the results say so', async () => {
  await G.setChoice('w-a', 'dom');
  calls.length = 0;
  assert.equal(await G.locateVision(shot, 'x', false, 'w-a'), null);
  assert.equal(await G.locateUrl(false, 'w-a'), null);
  assert.equal(calls.length, 0);
  assert.equal(await G.groundingLine('w-a'), 'DOM only');
});

test('a choice that isn\'t offered is refused; a service that went away falls back to the default', async () => {
  await assert.rejects(G.setChoice('main', 'locateanything+zoom'), /unknown grounding/);
  await assert.rejects(G.setChoice('main', 'nope'), /unknown grounding/);
  await G.setChoice('w-b', 'locateanything');
  const saved = process.env.UPA_SERVICE_VISION_LIST;
  process.env.UPA_SERVICE_VISION_LIST = JSON.stringify([JSON.parse(saved)[0]]); // LocateAnything removed in Settings → Services
  try {
    assert.equal(G.resolve('w-b').id, 'vision');
  } finally {
    process.env.UPA_SERVICE_VISION_LIST = saved;
  }
  G.dropChoice('w-b');
  assert.equal(JSON.parse(fs.readFileSync(path.join(STATE, 'grounding.json'), 'utf8')).sessions['w-b'], undefined);
});

test('an unreachable choice: the line says DOM fallback, the state says not reachable', async () => {
  const saved = process.env.UPA_SERVICE_VISION_LIST;
  process.env.UPA_SERVICE_VISION_LIST = JSON.stringify([...JSON.parse(saved), { id: 'gone', label: 'Gone', url: 'http://127.0.0.1:1' }]);
  try {
    await G.setChoice('w-c', 'gone');
    assert.equal(await G.groundingLine('w-c'), 'Gone (unreachable: DOM fallback)');
    assert.equal((await G.groundingState('w-c')).reachable, false);
    assert.equal(await G.locateVision(shot, 'x', false, 'w-c'), null);
  } finally {
    process.env.UPA_SERVICE_VISION_LIST = saved;
  }
});

test('an older agent server (only UPA_SERVICE_VISION_URL): one service, still switchable to DOM only', async () => {
  const saved = process.env.UPA_SERVICE_VISION_LIST;
  delete process.env.UPA_SERVICE_VISION_LIST;
  try {
    const o = await G.options('w-d');
    assert.deepEqual(o.map((x) => x.id), ['vision', 'vision+zoom', 'dom']);
  } finally {
    process.env.UPA_SERVICE_VISION_LIST = saved;
  }
});
