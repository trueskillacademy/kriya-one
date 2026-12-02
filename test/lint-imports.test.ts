import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

// scripts/lint-imports.mjs: the panel's plain ES modules under web/ import only files that exist, and never in a cycle.
const REPO = path.resolve(import.meta.dirname, '..');
const { check, importsOf } = await import(path.join(REPO, 'scripts', 'lint-imports.mjs'));

test('lint-imports: finds static, re-exported and dynamic imports, not the ones in comments', () => {
  const src = "// import x from './no.js'\nimport { a,\n  b } from '/ui/a.js';\nimport './b.js';\nexport { c } from '../c.js';\nconst d = await import('/ui/d.js');\nexport const from = 'e.js';";
  assert.deepEqual(importsOf(src).map((i: { spec: string; dynamic: boolean }) => [i.spec, i.dynamic]), [['/ui/a.js', false], ['./b.js', false], ['../c.js', false], ['/ui/d.js', true]]);
});

test('lint-imports: a missing file and an unknown path fail; marked from /vendor and a dynamic import pass', () => {
  const ok = { 'web/a.js': "import { marked } from '/vendor/marked.js';\nimport { b } from '/ui/app/b.js';", 'web/app/b.js': "import '../c.js';\nconst a = await import('/ui/a.js');", 'web/c.js': '' };
  assert.deepEqual(check(ok), { missing: [], cycles: [] }, 'a dynamic import back is no cycle');
  const r = check({ 'web/a.js': "import '/ui/nope.js';\nimport 'lodash';\nimport './kit/kit.js';" }, (f: string) => f === 'web/kit/kit.js');
  assert.deepEqual(r.missing.map((m: { spec: string; line: number }) => [m.spec, m.line]), [['/ui/nope.js', 1], ['lodash', 2]]);
});

test('lint-imports: a cycle fails, with its path', () => {
  const r = check({ 'web/app/a.js': "import '/ui/app/b.js';", 'web/app/b.js': "import './c.js';\nimport './d.js';", 'web/app/c.js': "import { a } from './a.js';", 'web/app/d.js': '' });
  assert.deepEqual(r.cycles, [['web/app/a.js', 'web/app/b.js', 'web/app/c.js', 'web/app/a.js']]);
  assert.deepEqual(check({ 'web/x.js': "import './x.js';" }).cycles, [['web/x.js', 'web/x.js']], 'a file that imports itself');
});

test('lint-imports: the panel\'s web/ has no missing import and no cycle', () => {
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'lint-imports.mjs')], { cwd: REPO, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no missing imports, no cycles/);
});
