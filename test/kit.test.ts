import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// scripts/lint-kit.mjs: the panel's web code asks with the kit's confirm (web/kit/kit.js), never window.confirm.
const REPO = path.resolve(import.meta.dirname, '..');
const { check } = await import(path.join(REPO, 'scripts', 'lint-kit.mjs'));

test('lint-kit: window.confirm and an unimported confirm() fail; the kit\'s confirm, strings and comments pass', () => {
  assert.equal(check("if (!window.confirm('Delete?')) return;").length, 1);
  assert.equal(check("b.onclick = () => confirm('Delete?') && go();").length, 1);
  assert.equal(check("globalThis.confirm('x')").length, 1);
  const kit = "import { button, confirm } from './kit/kit.js';\nif (!(await confirm({ title: 'Delete?', danger: true }))) return;";
  assert.deepEqual(check(kit), []);
  assert.equal(check(`${kit}\nwindow.confirm('no')`).length, 1, 'window.confirm even with the import');
  assert.deepEqual(check("// we used to call confirm('x') here\nconst t = 'confirm(x)';\nobj.confirm(1); reconfirm(2);"), []);
  assert.deepEqual(check("import { confirm } from '/ui/kit/kit.js';\nconfirm('x');"), [], 'the absolute path too');
});

test('lint-kit: the panel\'s web/ has no window.confirm left', () => {
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'lint-kit.mjs')], { cwd: REPO, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no window\.confirm/);
});

// web/kit: the blocks the README promises are exported, kit.js draws with the shared h (web/kit/dom.js), and the
// styles keep to the brand tokens and to one reduced-motion block for the second set.
test('web/kit: every documented block is exported; one shared h; tokens only; reduced motion covered', () => {
  const read = (f: string) => fs.readFileSync(path.join(REPO, 'web', 'kit', f), 'utf8');
  const [js, dom, css, readme] = [read('kit.js'), read('dom.js'), read('kit.css'), read('README.md')];
  const blocks = ['button', 'chip', 'toggle', 'openMenu', 'menuKeys', 'dialog', 'confirm', 'toast', 'tabs', 'segmented', 'card', 'field', 'formRow', 'rows', 'status', 'statusDot', 'emptyState', 'skeleton', 'skeletonCard', 'loading', 'copyButton', 'disclosure', 'kicker', 'kbd'];
  for (const b of blocks) {
    assert.match(js, new RegExp(`^export (async )?function ${b}\\(`, 'm'), `kit.js exports ${b}`);
    assert.match(readme, new RegExp(`\\b${b}\\(`), `README.md shows ${b}(`);
  }
  for (const b of ['h', 'esc', 'on', 'reducedMotion']) assert.match(dom, new RegExp(`^export function ${b}\\(`, 'm'), `dom.js exports ${b}`);
  assert.match(js, /import \{ h \} from '\.\/dom\.js';/);
  assert.doesNotMatch(js, /^function h\(/m, 'no private copy of h');
  // The second set: no colour of its own (the brand tokens, light and dark), and its motion off on request.
  const second = css.slice(css.indexOf('The second set'));
  assert.ok(second.length > 1000);
  assert.deepEqual(second.match(/#[0-9a-f]{3,8}\b|\brgba?\(/gi) ?? [], []);
  const reduced = second.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*$/)?.[0] ?? '';
  assert.equal(second.split('prefers-reduced-motion').length, 2, 'one block');
  for (const sel of ['.k-skel-line::after', '.k-dot[data-pulse]::after', '.k-tick path', '.k-spin', '.k-tabpanel', '.k-disclosure::details-content']) assert.ok(reduced.includes(sel), `reduced motion: ${sel}`);
  // Newer CSS only behind @supports.
  assert.match(css, /@supports \(interpolate-size: allow-keywords\) and selector\(::details-content\) \{[\s\S]*?interpolate-size: allow-keywords;/);
  assert.equal(css.split('interpolate-size: allow-keywords;').length, 2);
});
