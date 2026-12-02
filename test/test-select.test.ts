import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
// @ts-expect-error a plain .mjs script without types
import { select } from '../scripts/test-select.mjs';

// `npm run test:changed` (scripts/test-select.mjs) on this repository's own files: which test files a change picks.

const REPO = path.resolve(import.meta.dirname, '..');
const files = spawnSync(process.execPath, ['scripts/test.mjs', '--list'], { cwd: REPO, encoding: 'utf8' }).stdout.trim().split('\n');
const kind = (f: string) => (/-browser\.test\.ts$|\.browser\.mjs$/.test(f) ? 'browser' : /-test\.mjs$/.test(f) ? 'tools' : 'unit');
const jobs = files.map((f) => ({ file: path.join(REPO, f), kind: kind(f) }));
const pick = (...changed: string[]) => {
  const { picked, uncovered } = select(REPO, jobs, changed, null) as { picked: Map<{ file: string }, string>; uncovered: string[] };
  return { files: [...picked.keys()].map((j) => path.relative(REPO, j.file)), uncovered };
};

test('the runner lists the suite', () => {
  assert.ok(files.length > 150, `${files.length} files`);
  assert.ok(files.includes('test/test-select.test.ts'));
});

test('a test file picks itself; a shared rig or fixture picks the files that import it', () => {
  assert.deepEqual(pick('test/brand.test.ts').files, ['test/brand.test.ts']);
  assert.deepEqual(pick('test/pdf-fixture.ts').files.sort(), ['test/framepolicy-browser.test.ts', 'test/pdfview-browser.test.ts']);
  const fx = pick('test/fixtures.ts').files;
  assert.ok(fx.includes('test/reviewmode.test.ts') && fx.includes('test/voiceapprove-browser.test.ts'), fx.join(' '));
  assert.ok(!fx.includes('test/brand.test.ts'));
});

test('server code picks the tests that run the server, not a tool\'s own tests', () => {
  const p = pick('server/canvas.ts').files;
  assert.ok(p.includes('test/reviewmode.test.ts') && p.includes('test/reviewmode-browser.test.ts'));
  assert.ok(!p.some((f) => f.startsWith('tools/music-player/')), 'the harness names no server code');
  assert.ok(p.length < files.length);
});

test('a tool\'s code picks its own tests and the tests that name the tool', () => {
  const p = pick('tools/music-player/app/app.js').files;
  assert.ok(p.includes('test/clickervolume-browser.test.ts'), p.join(' '));
  assert.ok(!p.includes('test/reviewmode-browser.test.ts'));
  assert.ok(pick('tools/web-browser/lib/guard.mjs').files.some((f) => f.startsWith('tools/web-browser/test/')));
});

test('the panel\'s code picks the agent UI\'s browser tests; docs pick nothing and are named', () => {
  const p = pick('web/app/review-mode.js').files;
  assert.ok(p.includes('test/reviewmode-browser.test.ts'));
  assert.ok(!p.includes('test/reviewmode.test.ts'));
  assert.deepEqual(pick('docs/HOST.md'), { files: [], uncovered: ['docs/HOST.md'] });
});

test('the runner itself, package.json or a tsconfig pick everything', () => {
  for (const f of ['scripts/test.mjs', 'package.json', 'tsconfig.json']) assert.equal(pick(f).files.length, files.length, f);
});
