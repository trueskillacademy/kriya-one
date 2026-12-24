import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';
import { browserView, installBrowser, type Deps } from '../server/browserinstall.ts';
import { statusFile } from '../tools/web-browser/lib/browserinstall.mjs';

const KRIYA = { path: '/c/ms-playwright/chromium-1248/chrome-linux-arm64/chrome', kind: 'kriya' as const, name: 'Chromium' };

function makeDeps(over: Partial<Deps> = {}) {
  let verifyCalls = 0;
  let verifyResult: { ok: boolean; why?: string } = { ok: true };
  let have: typeof KRIYA | null = KRIYA;
  const stateDir = tmpDir('kriya-brhealth1-');
  const deps: Deps = {
    stateDir,
    find: () => have,
    install: async () => {
      have = KRIYA;
    },
    verify: async () => {
      verifyCalls++;
      return verifyResult;
    },
    ...over,
  };
  return {
    deps,
    stateDir,
    get verifyCalls() { return verifyCalls; },
    setVerify(r: { ok: boolean; why?: string }) { verifyResult = r; },
    setHave(b: typeof KRIYA | null) { have = b; },
  };
}

test('NAT-BRHEALTH1: downloaded Chromium with failed browser-install.json shows failed (not ready) and offers install-deps fix', () => {
  const m = makeDeps();
  fs.writeFileSync(
    statusFile(m.stateDir),
    JSON.stringify({
      state: 'failed',
      why: 'Kriya’s own Chromium was downloaded but does not start (error while loading shared libraries: libnss3.so): its system libraries are missing: run `sudo npx playwright-core install-deps chromium`, or install Google Chrome or Chromium',
      at: Date.now(),
    }),
  );
  const v = browserView(m.deps);
  assert.equal(v.state, 'failed', 'must not report ready when browser-install.json says failed');
  assert.match(v.why || '', /libnss3/);
  assert.match((v as any).fixCmd || '', /install-deps chromium/);
});

test('NAT-BRHEALTH1: launch probe catches broken binary, caches result, and Setup Retry recovers once libraries are fixed', async () => {
  const mod = await import('../server/browserinstall.ts');
  assert.equal(typeof (mod as any).probeBrowser, 'function', 'probeBrowser must be exported');
  const probeBrowser = (mod as any).probeBrowser as (d: Deps, now?: number) => Promise<{ ok: boolean; why?: string } | null>;

  const m = makeDeps();
  m.setVerify({ ok: false, why: 'error while loading shared libraries: libnss3.so' });

  // Run the launch probe: must detect missing libraries and cache the failure.
  const t0 = 1_000_000;
  const p = await probeBrowser(m.deps, t0);
  assert.equal(p?.ok, false);
  assert.equal(m.verifyCalls, 1);

  const v1 = browserView(m.deps, t0 + 100);
  assert.equal(v1.state, 'failed', 'browserView must report failed after failed launch probe');
  assert.match(v1.why || '', /libnss3/);
  assert.match((v1 as any).fixCmd || '', /install-deps chromium/);

  // Repeated view within cache TTL does not re-run the launch probe.
  browserView(m.deps, t0 + 500);
  assert.equal(m.verifyCalls, 1, 'cached probe must keep health check fast');

  // Now the user fixes the missing libraries and presses Setup's Retry (force: true).
  m.setVerify({ ok: true });
  const r = await installBrowser({ force: true, deps: m.deps });
  assert.equal(r.state, 'ready', 'Retry must verify and succeed once cause is fixed');
  const v2 = browserView(m.deps, t0 + 1000);
  assert.equal(v2.state, 'ready', 'browserView must now report ready');
  assert.equal(v2.kind, 'kriya');
});
