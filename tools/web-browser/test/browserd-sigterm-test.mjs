// NAT-TESTSAFE2 (upg4 leak): on a Mac the upg4 browser test left headless Chromes running: browserd, told to stop,
// sent its Chromium SIGTERM and exited 3 s later whatever Chromium did, and a headless Chrome that ignores SIGTERM
// outlived it. browserd now SIGKILLs a Chromium that is still there when it quits. Tested with a fake Chromium that
// ignores SIGTERM (no real browser needed).
// Usage: node --test test/browserd-sigterm-test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { jsonRequest, placement } from '../lib/sockcdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BROWSERD = path.join(HERE, '..', 'lib', 'browserd.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-term-'));
const pids = [];
after(() => {
  for (const p of pids) try { process.kill(p, 'SIGKILL'); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('browserd stopped with SIGTERM leaves no Chromium behind, even one that ignores SIGTERM', { timeout: 30_000 }, async () => {
  const fake = path.join(tmp, 'stubborn-chromium.mjs');
  fs.writeFileSync(fake, `#!${process.execPath}
import fs from 'node:fs';
process.on('SIGTERM', () => {}); // a headless Chrome that ignores SIGTERM
const out = fs.createWriteStream(null, { fd: 4 });
let buf = '';
fs.createReadStream(null, { fd: 3 }).on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\\0')) >= 0) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    out.write(JSON.stringify({ id: m.id, result: m.method === 'Browser.getVersion' ? { product: 'Stubborn/1.0' } : {} }) + '\\0');
  }
}).on('end', () => {}); // keeps running when browserd is gone (its pipe closes)
setInterval(() => {}, 1 << 30);
`, { mode: 0o755 });
  const state = path.join(tmp, 's');
  const env = { ...process.env, KRIYA_RUNTIME: 'native', KRIYA_CHROMIUM_NO_SANDBOX: '1' };
  delete env.WEB_BROWSER_RUN;
  delete env.WEB_BROWSER_TRANSPORT;
  const p = placement(state, env);
  const bd = spawn(process.execPath, [BROWSERD, JSON.stringify({ state, exe: fake })], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  pids.push(bd.pid);
  let err = '';
  bd.stderr.on('data', (d) => { err += d; });
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { await sleep(100); up = await jsonRequest(p.socket, '/json/version', 1000).then(() => true, () => false); }
  assert.ok(up, `browserd did not come up\n${err}`);
  const { chromePid } = JSON.parse(fs.readFileSync(path.join(p.run, 'browserd.json'), 'utf8'));
  pids.push(chromePid);
  assert.ok(alive(chromePid));

  const exited = new Promise((r) => bd.once('exit', r));
  bd.kill('SIGTERM');
  await Promise.race([exited, sleep(10_000)]);
  for (let i = 0; i < 30 && alive(chromePid); i++) await sleep(100);
  assert.equal(alive(chromePid), false, `the fake Chromium (pid ${chromePid}) that ignores SIGTERM outlived browserd\n${err}`);
});
