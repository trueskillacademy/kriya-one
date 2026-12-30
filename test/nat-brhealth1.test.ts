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
    fix: async (why) => (/shared libraries/.test(why) ? { missingLibs: true, fixCmd: 'sudo apt-get install -y --no-install-recommends libnss3' } : { missingLibs: false, fixCmd: null }),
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

test('NAT-BRHEALTH1: downloaded Chromium with failed browser-install.json shows failed (not ready) and offers the command that fixes it', () => {
  const m = makeDeps();
  fs.writeFileSync(
    statusFile(m.stateDir),
    JSON.stringify({
      state: 'failed',
      why: 'Kriya’s own Chromium was downloaded but can’t start: some system libraries are missing on this computer.',
      detail: 'error while loading shared libraries: libnss3.so',
      fixCmd: 'sudo apt-get install -y --no-install-recommends libnss3',
      at: Date.now(),
    }),
  );
  const v = browserView(m.deps);
  assert.equal(v.state, 'failed', 'must not report ready when browser-install.json says failed');
  assert.match(v.detail || '', /libnss3/);
  assert.match(v.fixCmd || '', /apt-get install .*libnss3/);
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
  assert.match(v1.detail || '', /libnss3/);
  assert.equal(v1.fixCmd, 'sudo apt-get install -y --no-install-recommends libnss3');
  assert.doesNotMatch(v1.why || '', /apt-get|npx|`/, 'the command is in its box, not in the sentence too');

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

test('NAT-BRHEALTH1: any other start failure is not called "missing libraries" and gives no command', async () => {
  const { probeBrowser } = await import('../server/browserinstall.ts');
  const m = makeDeps();
  m.setVerify({ ok: false, why: 'spawn EACCES' });
  await probeBrowser(m.deps, 1_000_000);
  const v = browserView(m.deps, 1_000_100);
  assert.equal(v.state, 'failed');
  assert.equal(v.fixCmd, null);
  assert.equal(v.detail, 'spawn EACCES');
  assert.doesNotMatch(v.why || '', /librar/);
});

test('NAT-BRHEALTH1: a browser that breaks after it was ready is not ready at the next check; the view never waits for the check', async () => {
  const { probeBrowser, PROBE_TTL_MS } = await import('../server/browserinstall.ts');
  let release = () => {};
  let hang = false;
  const m = makeDeps();
  const verify = m.deps.verify;
  m.deps.verify = async (exe) => {
    if (hang) await new Promise<void>((ok) => (release = ok));
    return verify(exe);
  };
  const t0 = 1_000_000;
  await probeBrowser(m.deps, t0);
  assert.equal(browserView(m.deps, t0 + 100).state, 'ready');
  m.setVerify({ ok: false, why: 'error while loading shared libraries: libnss3.so' });
  hang = true;
  const t1 = t0 + PROBE_TTL_MS + 1;
  assert.equal(browserView(m.deps, t1).state, 'ready', 'answers at once from the last check');
  await new Promise((r) => setTimeout(r, 5));
  const again = probeBrowser(m.deps, t1); // the check already running
  release();
  await again;
  assert.equal(browserView(m.deps, t1 + 10).state, 'failed');
});

test('NAT-BRHEALTH1: a reason written by 0.5.8 loses its command that does not work', () => {
  const m = makeDeps();
  m.setHave(null);
  fs.writeFileSync(statusFile(m.stateDir), JSON.stringify({ state: 'failed', at: 1, why: 'Kriya’s own Chromium was downloaded but does not start (x): its system libraries are missing: run `sudo npx playwright-core install-deps chromium`, or install Google Chrome or Chromium' }));
  const v = browserView(m.deps);
  assert.doesNotMatch(v.why || '', /npx/);
  assert.equal(v.fixCmd, null);
});

test('LOWMEM1: /healthz keeps a browser that started for half an hour, one that failed only for a minute', async () => {
  const { probeBrowser, PROBE_TTL_MS, PROBE_OK_TTL_MS } = await import('../server/browserinstall.ts');
  const soon = () => new Promise((r) => setTimeout(r, 5)); // the check starts beside the view
  const m = makeDeps();
  const t0 = 1_000_000;
  await probeBrowser(m.deps, t0);
  browserView(m.deps, t0 + PROBE_OK_TTL_MS - 1, PROBE_OK_TTL_MS);
  await soon();
  assert.equal(m.verifyCalls, 1, 'not started again');
  browserView(m.deps, t0 + PROBE_OK_TTL_MS + 1, PROBE_OK_TTL_MS);
  await soon();
  assert.equal(m.verifyCalls, 2);
  const bad = makeDeps();
  bad.setVerify({ ok: false, why: 'spawn EACCES' });
  await probeBrowser(bad.deps, t0);
  browserView(bad.deps, t0 + PROBE_TTL_MS + 1, PROBE_OK_TTL_MS);
  await soon();
  assert.equal(bad.verifyCalls, 2);
});
