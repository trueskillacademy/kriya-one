import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';
import * as bi from '../tools/web-browser/lib/browserinstall.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KRIYA = { path: '/c/ms-playwright/chromium-1248/chrome-linux-arm64/chrome', kind: 'kriya' as const, name: 'Chromium' };

test('NAT-BRRETRY1: automatic retry within FAIL_RETRY_MS says no new attempt was made; force:true always makes a new attempt', async () => {
  const dir = tmpDir('kriya-brretry1-');
  let calls = 0;
  let shouldFail = true;
  let have: typeof KRIYA | null = null;
  let t = 5_000_000;
  const now = () => t;
  const find = () => have;
  const install = async () => {
    calls++;
    if (shouldFail) throw new Error('connect ETIMEDOUT');
    have = KRIYA;
  };

  // First attempt fails
  const r1 = await bi.ensureBrowserInstalled({ stateDir: dir, find, install, now });
  assert.equal(r1.state, 'failed');
  assert.equal(calls, 1);

  // Automatic retry 1 minute later: no new attempt, message says so clearly
  t += 60_000;
  const r2 = await bi.ensureBrowserInstalled({ stateDir: dir, find, install, now });
  assert.equal(r2.state, 'failed');
  assert.equal(calls, 1, 'automatic retry within FAIL_RETRY_MS must wait');
  assert.match(r2.why || '', /no new attempt/i, 'message must say that no new attempt was made');

  // Cause is fixed; user presses Retry (force: true) -> always makes a new attempt and succeeds
  shouldFail = false;
  const r3 = await bi.ensureBrowserInstalled({ stateDir: dir, find, install, now, force: true });
  assert.equal(calls, 2, 'user Retry (force: true) must always make a new attempt');
  assert.equal(r3.state, 'ready');
  assert.equal(bi.readStatus(dir)?.state, 'ready');
});

test('NAT-BRRETRY1: recordBrowserReady writes ready once the browser starts, clearing stale failure state', () => {
  assert.equal(typeof (bi as any).recordBrowserReady, 'function', 'recordBrowserReady must be exported');
  const dir = tmpDir('kriya-brretry1-ready-');
  fs.writeFileSync(bi.statusFile(dir), JSON.stringify({ state: 'failed', why: 'old error', at: Date.now() }));
  assert.equal(bi.readStatus(dir)?.state, 'failed');

  (bi as any).recordBrowserReady(dir, KRIYA);
  const st = bi.readStatus(dir);
  assert.equal(st?.state, 'ready');
  assert.equal(st?.browser?.path, KRIYA.path);

  // Verify browser.mjs calls recordBrowserReady when the browser starts
  const src = fs.readFileSync(path.join(REPO, 'tools/web-browser/lib/browser.mjs'), 'utf8');
  assert.match(src, /recordBrowserReady\(/, 'browser.mjs must call recordBrowserReady when the browser starts');
});
