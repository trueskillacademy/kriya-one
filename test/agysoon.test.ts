import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.5.10: Settings opens while Antigravity is still being asked. Installed but signed out, `agy models` can take ten seconds
// after a start, and the first look at Settings (GET /api/one/state) stayed on "Loading…" for as long.

const HOME = tmpDir('upa-agysoon-');
const AGY = path.join(HOME, 'agy');
fs.writeFileSync(AGY, "#!/bin/sh\nsleep 4\necho 'You are not signed in. Run agy to sign in.'; exit 1\n", { mode: 0o755 });
Object.assign(process.env, { UPA_HOME: HOME, KRIYA_MODE: 'one', UPA_AGY_BIN: AGY, UPA_AGY_HOME: path.join(HOME, 'agy-home'), UPA_CLAUDE_BIN: '/bin/false', UPA_CODEX_BIN: '/bin/false' });
fs.mkdirSync(path.join(HOME, 'agy-home'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'master'), { recursive: true });
const engines = await import('../server/enginelogin.ts');

test('a page waits only a moment for a slow agy: not known yet; the answer is there when it comes', async () => {
  const t = performance.now();
  assert.equal(await engines.agySoon(), null, 'not checked yet');
  assert.ok(performance.now() - t < 3500, `${Math.round(performance.now() - t)} ms`);
  for (const end = Date.now() + 15_000; Date.now() < end && engines.agyKnown() === null; ) await new Promise((r) => setTimeout(r, 100));
  assert.equal(engines.agyKnown(), false, 'the same ask went on');
  assert.equal(await engines.agySoon(), false);
});
