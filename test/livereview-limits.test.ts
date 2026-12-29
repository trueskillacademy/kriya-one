import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// A worker that really tries to get out of the copy: the real Claude Code as Kriya starts it for a review, with a script in the
// model's place (scripts/livereview-model.mjs), so no account and no AI. It is the last part of scripts/livereview-proof.mjs;
// the wall around the copy's server is another test (livereview-box.test.ts).
const claude = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 20_000 }).status === 0;

test('a worker that really tries can’t read, write or run anything outside the copy', { skip: claude ? false : 'Claude Code is not installed here', timeout: 240_000 }, () => {
  const out = tmpDir('t2-lr-limits-');
  const r = spawnSync(process.execPath, ['scripts/livereview-proof.mjs', '--rehearse', '--no-claude', '--home', out, '--out', out], { encoding: 'utf8', timeout: 220_000 });
  const p = JSON.parse(fs.readFileSync(path.join(out, 'livereview-proof.json'), 'utf8'));
  assert.equal(r.status, 0, r.stdout.slice(-2000));
  assert.equal(p.tries.length, 8);
  assert.deepEqual(p.tries.filter((t: { error: boolean }) => !t.error).map((t: { what: string }) => t.what), ['write in the copy']);
  assert.ok(p.steps.find((s: { name: string; ok: boolean }) => /Without those limits/.test(s.name))?.ok, 'the control');
});
