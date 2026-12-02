// Grounding service lookup (lib/ground.mjs): the `vision` service from Settings → Services (UPA_SERVICE_VISION_*),
// LOCATE_URL as an override, and no probe at all when nothing is configured (the DOM fallback is the default).
//   node tools/web-browser/test/ground-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

for (const k of ['LOCATE_URL', 'LOCATE_TOKEN', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_TOKEN', 'UPA_SERVICE_VISION_TIMEOUT_MS', 'UPA_SERVICE_VISION_LIST']) delete process.env[k];
process.env.WEB_BROWSER_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-ground-')); // the grounding choice lives there
const { locateService, locateUrl, locateVision } = await import('../lib/ground.mjs');

const seen = [];
let fake;
let base = '';
before(async () => {
  fake = http.createServer(async (req, res) => {
    for await (const _ of req);
    seen.push({ url: req.url, auth: req.headers.authorization });
    if (req.headers.authorization !== 'Bearer vision-test-token') return void res.writeHead(401).end();
    if (req.url === '/lm/health') return void res.writeHead(200).end('ok');
    if (req.url === '/lm/v1/locate') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"items":[{"type":"box","box":[10,20,30,40]}]}');
    res.writeHead(404).end();
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${fake.address().port}`;
});
after(() => { fake.close(); fs.rmSync(process.env.WEB_BROWSER_STATE, { recursive: true, force: true }); });

test('nothing configured: no service, no probe (DOM only)', async () => {
  assert.equal(locateService(), null);
  const before = seen.length;
  assert.equal(await locateUrl(true), null);
  assert.equal(await locateVision({ data: Buffer.from('jpeg') }, 'the button'), null);
  assert.equal(seen.length, before);
});

test('the vision service from the agent server, with its token and timeout', async () => {
  process.env.UPA_SERVICE_VISION_URL = `${base}/lm/`;
  process.env.UPA_SERVICE_VISION_TOKEN = 'vision-test-token';
  process.env.UPA_SERVICE_VISION_TIMEOUT_MS = '4000';
  assert.deepEqual(locateService(), { url: `${base}/lm`, headers: { authorization: 'Bearer vision-test-token' }, timeoutMs: 4000 });
  assert.equal(await locateUrl(true), `${base}/lm`);
  const found = await locateVision({ data: Buffer.from('jpeg') }, 'the button');
  assert.deepEqual(found, [{ x: 20, y: 30, box: [10, 20, 30, 40] }]);
  assert.ok(seen.filter((s) => s.url.startsWith('/lm/')).every((s) => s.auth === 'Bearer vision-test-token'));
});

test('LOCATE_URL overrides it (with LOCATE_TOKEN, not the service token)', async () => {
  process.env.LOCATE_URL = 'http://203.0.113.9:1';
  assert.deepEqual(locateService(), { url: 'http://203.0.113.9:1', headers: {}, timeoutMs: 30000 });
  process.env.LOCATE_TOKEN = 'override-token';
  assert.deepEqual(locateService().headers, { authorization: 'Bearer override-token' });
  delete process.env.LOCATE_URL;
  delete process.env.LOCATE_TOKEN;
});

test('an unreachable service: null, so the DOM fallback runs', async () => {
  process.env.UPA_SERVICE_VISION_URL = 'http://127.0.0.1:1';
  assert.equal(await locateUrl(true), null);
});
