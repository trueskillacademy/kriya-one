import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Canvas version backends (a version folder's start.sh) stop after a few idle minutes, and start again on the next
// request, as on the first one. A request still open (a stream) keeps its backend up.

const HOME = tmpDir('upa-appsidle-');
const DIR = path.join(HOME, 'canvas', 'c1', 'v1');
let apps: typeof import('../server/apps.ts');

before(async () => {
  process.env.UPA_HOME = HOME;
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'server.mjs'), `import http from 'node:http';
http.createServer((req, res) => {
  if (req.url === '/stream') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: hi\\n\\n'); return; }
  res.end('pid ' + process.pid);
}).listen(Number(process.env.PORT), '127.0.0.1');
`);
  fs.writeFileSync(path.join(DIR, 'start.sh'), `#!/bin/bash\nnode server.mjs\n`);
  apps = await import('../server/apps.ts');
});

after(() => {
  apps.stopAllApps();
});

const KEY = 'canvas-c1-v1';
const get = (port: number, p = '/') =>
  new Promise<string>((resolve, reject) => {
    // Through the proxy, like the panel's iframe.
    const s = http.createServer((req, res) => apps.proxy(req, res, port, p));
    s.listen(0, '127.0.0.1', () => {
      http.get({ host: '127.0.0.1', port: (s.address() as any).port, path: p }, (r) => {
        let b = '';
        r.on('data', (c) => (b += c));
        r.on('end', () => (s.close(), resolve(b)));
      }).on('error', reject);
    });
  });

test('an idle canvas backend stops, and starts again on demand', async () => {
  const port = await apps.ensureApp(KEY, path.join(DIR, 'start.sh'));
  const first = await get(port);
  assert.match(first, /^pid \d+$/);
  assert.deepEqual(apps.stopIdleApps(Date.now() + 60_000), [], 'used a minute ago: kept');
  assert.deepEqual(apps.stopIdleApps(Date.now() + 6 * 60_000), [KEY], 'nobody for 6 minutes: stopped');
  assert.equal(apps.runningApps().includes(KEY), false);
  const again = await apps.ensureApp(KEY, path.join(DIR, 'start.sh'));
  const second = await get(again);
  assert.match(second, /^pid \d+$/);
  assert.notEqual(second, first, 'a new process');
});

test('an open request keeps it up; tool app backends are not stopped by this', async () => {
  const port = await apps.ensureApp(KEY, path.join(DIR, 'start.sh'));
  const s = http.createServer((req, res) => apps.proxy(req, res, port, '/stream'));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const req = http.get({ host: '127.0.0.1', port: (s.address() as any).port, path: '/stream' });
  await new Promise<void>((r) => req.on('response', (res) => res.once('data', () => r())));
  assert.deepEqual(apps.stopIdleApps(Date.now() + 10 * 60_000), [], 'a stream is open');
  req.destroy();
  s.close();
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(apps.stopIdleApps(Date.now() + 10 * 60_000), [KEY]);
  const tool = await apps.ensureApp('tool-demo', path.join(DIR, 'start.sh'));
  assert.ok(tool > 0);
  assert.deepEqual(apps.stopIdleApps(Date.now() + 60 * 60_000), []);
});
