import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// The start-up gate's own scripts (scripts/startup-gate/, docs/PROMPT.md).

const GATE = path.join(import.meta.dirname, '..', 'scripts', 'startup-gate');

test('an option given twice: the last one counts, so a wrapper’s --mode can be changed by adding another', async () => {
  const { option } = await import(path.join(GATE, 'gate.mjs'));
  assert.equal(option(['--mode', 'all', '--runs', '3', '--mode', 'accuracy'], 'mode', 'all'), 'accuracy');
  assert.equal(option(['--mode', 'sizes'], 'mode', 'all'), 'sizes');
  assert.equal(option(['--runs', '3'], 'mode', 'all'), 'all');
});

test('the hook: a look-up it does not take is refused with what is taken; anything that acts ends the turn', () => {
  const root = tmpDir('kriya-startupgate-');
  const log = path.join(root, 'calls.jsonl');
  fs.writeFileSync(log, '');
  const ask = (tool_name: string, tool_input: unknown) => {
    const r = spawnSync(process.execPath, [path.join(GATE, 'hook.mjs'), root, log], { input: JSON.stringify({ tool_name, tool_input, cwd: root }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  assert.notEqual(ask('mcp__upa__automation_list', {})?.permissionDecision, 'deny');
  const look = ask('Bash', { command: `cd ${root} && ls` });
  assert.equal(look.permissionDecision, 'deny');
  assert.match(look.permissionDecisionReason, /plain cat, ls, head, tail or grep/);
  const act = ask('Bash', { command: 'rm -rf x' });
  assert.equal(act.permissionDecision, 'deny');
  assert.match(act.permissionDecisionReason, /End your turn/);
});
