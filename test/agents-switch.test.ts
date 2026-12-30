import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The one switch for "AI agents can use this app", in both positions, for what Kriya's assistant is given: its skills, its
// verbs, the help it looks things up in. (The form and the guide: osnewapp-agents-offered.test.ts.) An app that has it is
// still published and changed while the switch is off.

const REPO = path.resolve(import.meta.dirname, '..');
const HOOK = path.join(REPO, 'test', 'fixtures', 'agents-switch.mjs');
const TEMPLATE = (n: string) => fs.readFileSync(path.join(REPO, 'templates', 'skills', n, 'SKILL.md'), 'utf8');
const SAID = /AI agents|enable_agents|agents\/verbs|agents: true|\/mcp\b/;
const run = (args: string[], offered: boolean, home: string) => {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env; // a test file started from here is a run of its own
  return spawnSync(process.execPath, ['--import', HOOK, ...args], { cwd: REPO, encoding: 'utf8', timeout: 110_000, env: { ...env, AGENTS_OFFERED: String(offered), UPA_HOME: home, KRIYA_MODE: 'one', UPA_NO_AGENTS: '1' } });
};
const probe = (offered: boolean, home = tmpDir('agents-switch')) => {
  const r = run([path.join(REPO, 'test', 'fixtures', 'agents-switch-probe.mjs')], offered, home);
  const line = r.stdout.split('\n').find((l) => l.startsWith('PROBE '));
  assert.ok(line, r.stdout + r.stderr);
  return JSON.parse(line.slice(6));
};

describe('what the assistant is given', () => {
  test('on: the two skills say it as they are written, and app_wizard takes it', () => {
    const p = probe(true);
    for (const n of ['canvas-app', 'put-it-online']) assert.equal(p.skills[n], TEMPLATE(n));
    assert.deepEqual([p.wizard.includes('agents'), p.verbs], [true, ['app_wizard']]);
    assert.match(p.help, SAID);
  });
  test('off: no skill, no field and no help speaks of it; the rest is word for word the same', () => {
    const p = probe(false);
    for (const [n, t] of Object.entries<string>(p.skills)) {
      assert.doesNotMatch(t, SAID, n);
      const [is, was] = [t, TEMPLATE(n)].map((x) => x.split('\n'));
      const gone = was!.filter((l) => !is!.includes(l));
      assert.ok(gone.every((l) => SAID.test(l)), `${n}: more is gone: ${gone.join('\n')}`);
      assert.ok(is!.every((l) => was!.some((w) => w.startsWith(l))), `${n}: something else is new`);
    }
    assert.deepEqual([p.wizard.includes('agents'), p.verbs], [false, []]);
    assert.doesNotMatch(p.help, SAID);
    assert.ok(p.provision.includes('enable_agents'), 'an app that has it still needs its server');
    assert.deepEqual([p.again, p.known.sort()], [[], Object.keys(p.skills).sort()], 'each is a version Kriya knows as its own');
  });
  test('from one to the other: the skills follow at the next start, without a word to the person', () => {
    const home = tmpDir('agents-switch-turn');
    probe(true, home);
    for (const offered of [false, true]) {
      const p = probe(offered, home);
      assert.deepEqual([p.first, p.notices], [['canvas-app', 'put-it-online'], []]);
      assert.equal(SAID.test(p.skills['put-it-online']), offered);
    }
  });
});

test('off: an app that has it is set up, previewed, published, changed and rolled back as before', () => {
  const r = run(['--test', '--test-reporter=spec', path.join(REPO, 'test', 'publish-agents.test.ts')], false, tmpDir('agents-switch-publish'));
  assert.equal(r.status, 0, r.stdout.slice(-3000) + r.stderr.slice(-1000));
  assert.match(r.stdout, /pass 1[0-9]/);
});
test('off: such an app is built again and changed with its verbs, as before', () => {
  const r = run(['--test', '--test-reporter=spec', '--test-name-pattern=^the tick: record, builder, check', path.join(REPO, 'test', 'osnewapp-agents.test.ts')], false, tmpDir('agents-switch-build'));
  assert.equal(r.status, 0, r.stdout.slice(-3000) + r.stderr.slice(-1000));
  assert.match(r.stdout, /pass [5-9]/);
});
