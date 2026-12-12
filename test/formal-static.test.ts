// NAT-FV1 Layers 1–2, the fast checks: scripts/lint-pending-calls.mjs finds nothing in the tree and catches each of the
// hazards it guards against when they are put back (mutants of today's sources); scripts/verify-models.mjs checks
// every invariant of every spec in specs/ (a gate for the code as it is, a regression for each bug it covers), and,
// when Quint is installed, the specs' simulation run (verify-models --quick) passes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { REPO } from './formal-helpers.ts';
// @ts-ignore: a plain .mjs script
import { lintAll } from '../scripts/lint-pending-calls.mjs';
// @ts-ignore: a plain .mjs script
import { CHECKS, findTools } from '../scripts/verify-models.mjs';

const read = (f: string) => (fs.existsSync(path.join(REPO, f)) ? fs.readFileSync(path.join(REPO, f), 'utf8') : null);
/** lintAll with one file's text changed by `edit` (which must change it). */
function mutant(file: string, edit: (s: string) => string) {
  const orig = read(file)!;
  const changed = edit(orig);
  assert.notEqual(changed, orig, `the mutant of ${file} changes it`);
  return lintAll((f: string) => (f === file ? changed : read(f))).findings.map((x: { rule: string }) => x.rule);
}

test('lint-pending-calls: 0 findings on the tree', () => {
  const { findings, modules } = lintAll();
  assert.deepEqual(findings, []);
  assert.ok(modules > 20, `it follows the pending page's imports (${modules} modules)`);
});

test('lint-pending-calls catches each hazard put back', () => {
  // F3: the pending gate gone (the 401 is reachable again)
  assert.ok(mutant('server/one.ts', (s) => s.replace(/    if \(!s\.password && p !== '\/api\/one\/setup\/password'\) return ctx\.json\(res, 409, [^\n]*\n/, '')).includes('pending-gate-missing'));
  // F3: a signed-in route handled before the gate
  assert.ok(mutant('server/one.ts', (s) => s.replace("    if (!s.password && p !== '/api/one/setup/password')", "    if (p === '/api/one/state' && method === 'GET') return ctx.json(res, 200, await view()), true;\n    if (!s.password && p !== '/api/one/setup/password')")).includes('route-before-pending-gate'));
  // the early pending 409 without its code
  assert.ok(mutant('server/one.ts', (s) => s.replace("{ error: 'Kriya One is not set up yet: open /setup', code: 'pending' }", "{ error: 'Kriya One is not set up yet: open /setup' }")).includes('pending-409-without-code'));
  // F7: the claim check dropped
  assert.ok(mutant('server/one.ts', (s) => s.replace(/      if \(claimingPassword\) throw [^\n]*\n/, '')).includes('password-claim-not-atomic'));
  // F3 page side: core.js navigates on 409 pending again
  assert.ok(mutant('web/one/core.js', (s) => s.replace(/  if \(r\.status === 409 && j\.code === 'pending'\) throw [^\n]*\n/, '')).includes('pending-may-navigate'));
  // F1: the theme save no longer waits for S (the dark-mode livelock's write)
  assert.ok(mutant('web/one/shell.js', (s) => s.replace("keepTheme((theme) => (S ? api('/api/one/appearance', { theme }) : Promise.resolve()));", "keepTheme((theme) => api('/api/one/appearance', { theme }));")).includes('gated-call-while-pending'));
  // a module calling a signed-in route at load
  assert.ok(mutant('web/one/state.js', (s) => `${s}\nvoid api('/api/one/prefs');\n`).includes('gated-call-while-pending'));
  // F2: setMode writes the saved mirror again; keepTheme writes it whatever the save answered
  assert.ok(mutant('web/kit/theme.js', (s) => s.replace('    write(m);\n    emit(true);', '    write(m);\n    const saved = document.querySelector(\'meta[name="ts-theme-saved"]\');\n    if (saved) saved.content = m;\n    emit(true);')).includes('setmode-writes-saved-mirror'));
  assert.ok(mutant('web/themeprefs.js', (s) => s.replace('      mirror(mode)(r);', "      document.querySelector('meta[name=\"ts-theme-saved\"]')?.setAttribute('content', mode);")).includes('mirror-without-2xx'));
  // F12: the replay saved whatever the page's save callback answered (it still goes through mirror())
  assert.ok(mutant('web/themeprefs.js', (s) => s.replace('  return keep(unsent);', "  document.querySelector('meta[name=\"ts-theme-saved\"]')?.setAttribute('content', unsent);\n  return keep(unsent);")).includes('mirror-without-2xx'));
  // the kit calling the server itself
  assert.ok(mutant('web/themeprefs.js', (s) => `${s}\nfetch('/api/one/appearance');\n`).includes('kit-calls-server'));
});

test('verify-models covers every invariant of every spec (a gate each) and every regression module', () => {
  const specs = fs.readdirSync(path.join(REPO, 'specs')).filter((f) => f.endsWith('.qnt'));
  assert.deepEqual(specs.sort(), ['agySignIn.qnt', 'appUpdater.qnt', 'authTheme.qnt', 'electronLifecycle.qnt', 'engineGuard.qnt', 'nativeUpdater.qnt']);
  for (const spec of specs) {
    const src = fs.readFileSync(path.join(REPO, 'specs', spec), 'utf8');
    const invs = [...src.matchAll(/^\s*val (\w+)\s*=/gm)].map((m) => m[1]).filter((n) => n !== 'Safety');
    const modules = [...src.matchAll(/^module (\w+) \{ import/gm)].map((m) => m[1]);
    for (const inv of invs) assert.ok(CHECKS.some((c: { spec: string; inv: string; role: string }) => c.spec === spec && c.inv === inv && c.role === 'gate'), `${spec} ${inv} is a gate`);
    for (const m of modules) assert.ok(CHECKS.some((c: { spec: string; module: string }) => c.spec === spec && c.module === m), `${spec} module ${m} is checked`);
  }
  for (const c of CHECKS as Array<{ role: string; bug?: string }>) if (c.role === 'regression') assert.ok(c.bug, 'a regression names its bug');
});

test('verify-models --quick: every gate holds and every known bug is reproduced in simulation', { skip: !findTools().quint ? 'Quint is not installed (node scripts/verify-models.mjs --install)' : false, timeout: 300_000 }, () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-proof-')), 'proof-report.json');
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'verify-models.mjs'), '--quick', '--samples', '1000', '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const rep = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(rep.kind, 'kriya-formal-proof-report');
  assert.equal(rep.summary.ok, true);
  assert.equal(rep.summary.counterexamplesToGates, 0);
  assert.equal(rep.summary.regressionsReproduced, rep.summary.regressions);
});
