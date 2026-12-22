import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// Switching the assistant's model (item 76, server/modelswitch.ts): the model is validated against the allowed list,
// the switch is sticky per agent (an override in the agent's state, dropped when Settings changed the model since),
// the chat line, and the log behind usage_today.

process.env.UPA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-modelswitch-'));
fs.mkdirSync(path.join(process.env.UPA_HOME, 'master'), { recursive: true });
process.env.UPA_CLAUDE_BIN = path.join(process.env.UPA_HOME, 'claude.sh');
fs.writeFileSync(process.env.UPA_CLAUDE_BIN, `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dirname, 'fixtures', 'fake-claude-models.mjs')}" "${path.join(process.env.UPA_HOME, 'models.json')}" "$@"\n`, { mode: 0o755 });
const { store } = await import('../server/store.ts');
store.load();
const ms = await import('../server/modelswitch.ts');
// Claude Code's own list (server/claudemodels.ts), as 2.1.354 answers it, from a fake `claude`.
const LIST = path.join(process.env.UPA_HOME, 'models.json');
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'claude-models-2.1.354.json'), LIST);
await (await import('../server/claudemodels.ts')).claudeModels(true);

test('resolveModel: aliases, spoken names and full ids; anything else is refused', () => {
  assert.deepEqual(ms.resolveModel('sonnet'), { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' });
  assert.deepEqual(ms.resolveModel('Opus'), { id: 'claude-opus-5-6', label: 'Opus 5.6' });
  assert.deepEqual(ms.resolveModel('haiku 5.5'), { id: 'claude-haiku-5-5', label: 'Haiku 5.5' });
  assert.deepEqual(ms.resolveModel('Sonnet 5.5'), { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' });
  assert.deepEqual(ms.resolveModel('claude-sonnet-5-5'), { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' });
  assert.deepEqual(ms.resolveModel('claude-sonnet-4-5-20250929'), { id: 'claude-sonnet-4-5-20250929', label: 'Sonnet 4.5' });
  assert.deepEqual(ms.resolveModel('claude-opus-5-5[1m]'), { id: 'claude-opus-5-5[1m]', label: 'Opus 5.5' });
  for (const bad of ['', 'gpt-5', 'claude-foo-1', 'sonnet; rm -rf /', 'fable; ls', 'opus 9.9.9.9', 42, null]) assert.throws(() => ms.resolveModel(bad), ms.ModelSwitchError, String(bad));
});

// Item 83: Claude Fable is a model choice like the others. The newest Fable id Claude Code 2.1.322 knows is
// claude-fable-5-2 (its alias `fable` resolves to it; saved 5.1 picks are moved to the alias).
test('resolveModel: fable, Fable 5.2, Fable 5.1 and the full ids', () => {
  assert.deepEqual(ms.resolveModel('fable'), { id: 'claude-fable-5-2', label: 'Fable 5.2' });
  assert.deepEqual(ms.resolveModel('Fable'), { id: 'claude-fable-5-2', label: 'Fable 5.2' });
  assert.deepEqual(ms.resolveModel('Claude Fable 5.2'), { id: 'claude-fable-5-2', label: 'Fable 5.2' });
  assert.deepEqual(ms.resolveModel('fable 5.1'), { id: 'claude-fable-5-1', label: 'Fable 5.1' });
  assert.deepEqual(ms.resolveModel('claude-fable-5-2'), { id: 'claude-fable-5-2', label: 'Fable 5.2' });
  assert.deepEqual(ms.resolveModel('claude-fable-5-1[1m]'), { id: 'claude-fable-5-1[1m]', label: 'Fable 5.1' });
});

test('the model choices are Claude Code’s, with their price per million tokens when known (Anthropic pricing page, Dec 2026)', () => {
  const l = ms.modelChoices();
  assert.deepEqual(l.filter((m) => !m.older).map((m) => m.alias), ['opus', 'fable', 'sonnet', 'haiku'], 'Fable next to Opus');
  const price = (id: string) => l.find((m) => m.id === id)!.price;
  assert.deepEqual(price('claude-opus-5-6'), { input: 4, output: 20 });
  assert.deepEqual(price('claude-fable-5-2'), { input: 8, output: 40 });
  assert.deepEqual(price('claude-sonnet-5-6'), { input: 2, output: 10 });
  assert.equal(price('claude-haiku-4-5-20251001'), undefined, 'no price known: none shown');
  assert.equal(ms.priceLine(price('claude-fable-5-2')!), '$8 / $40 per MTok');
  assert.equal(ms.priceLine(price('claude-haiku-5-5')!), '$0.10 / $0.50 per MTok');
});

test('parseSwitch: effort and mode are checked; the phone preset is Sonnet 5.6 low', () => {
  assert.deepEqual(ms.parseSwitch({ model: 'sonnet', effort: 'low' }), { model: 'claude-sonnet-5-6', label: 'Sonnet 5.6', effort: 'low', mode: 'compact', preset: null });
  assert.equal(ms.parseSwitch({ model: 'opus', mode: 'clear' }, 'high').effort, 'high', 'no effort: keeps the current one');
  assert.equal(ms.parseSwitch({ model: 'opus', mode: 'keep' }).mode, 'keep');
  assert.deepEqual(ms.parseSwitch({ preset: 'phone' }), { model: 'claude-sonnet-5-6', label: 'Sonnet 5.6', effort: 'low', mode: 'compact', preset: 'phone' });
  assert.throws(() => ms.parseSwitch({ model: 'opus', effort: 'turbo' }), /effort/);
  assert.throws(() => ms.parseSwitch({ model: 'opus', mode: 'wipe' }), /mode/);
  assert.throws(() => ms.parseSwitch({}), /model/);
});

test('the chat line names the new model and the way back', () => {
  assert.equal(ms.switchLine('claude-sonnet-5-5', 'low', 'claude-opus-5-5'), "Now on Sonnet 5.5 (low); say 'back to Opus' to return");
  assert.equal(ms.switchLine('claude-opus-5-5', 'medium', 'claude-opus-5-5'), 'Now on Opus 5.5 (medium)');
  assert.equal(ms.switchLine('claude-fable-5-2', 'high', 'claude-opus-5-5'), "Now on Fable 5.2 (high); say 'back to Opus' to return");
  assert.equal(ms.switchLine('claude-opus-5-5', 'high', 'claude-fable-5-2'), "Now on Opus 5.5 (high); say 'back to Fable' to return");
  assert.deepEqual(ms.parseSwitch({ model: 'fable', effort: 'high', mode: 'keep' }), { model: 'claude-fable-5-2', label: 'Fable 5.2', effort: 'high', mode: 'keep', preset: null });
});

test('the override is sticky, until Settings changes the model', () => {
  const env = { model: 'claude-opus-5-5', effort: 'medium' };
  assert.equal(ms.current(env).model, 'claude-opus-5-5', 'no switch: the setting');
  ms.setOverride({ model: 'claude-sonnet-5-5', effort: 'low' }, env);
  assert.deepEqual(ms.current(env), { model: 'claude-sonnet-5-5', effort: 'low' });
  // The launchpad saved it, so after a container restart the environment says sonnet too: still sonnet.
  assert.deepEqual(ms.current({ model: 'claude-sonnet-5-5', effort: 'low' }), { model: 'claude-sonnet-5-5', effort: 'low' });
  // Settings → agent → model changed it to haiku since: the setting wins and the override is dropped.
  assert.deepEqual(ms.current({ model: 'claude-haiku-5-5', effort: 'high' }), { model: 'claude-haiku-5-5', effort: 'high' });
  assert.equal(store.state.modelSwitch ?? null, null);
  // The state file keeps it (a server restart reads it back).
  ms.setOverride({ model: 'claude-sonnet-5-5', effort: 'low' }, env);
  store.flush?.();
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.UPA_HOME!, 'state', 'state.json'), 'utf8'));
  assert.equal(saved.modelSwitch.model, 'claude-sonnet-5-5');
});

test('0.5.8: a switch saved while the default was the id claude-opus-5-5 outlives the default becoming `opus`', () => {
  const env = { model: 'opus', effort: 'medium' };
  const old = (model: string, effort = 'medium', envModel = 'claude-opus-5-5') => store.update((s) => (s.modelSwitch = { model, effort, envModel, envEffort: 'medium', at: '2026-12-20T10:00:00.000Z' }));
  old('claude-sonnet-5-5');
  assert.deepEqual(ms.current(env), { model: 'claude-sonnet-5-5', effort: 'medium' }, 'the choice stays');
  assert.deepEqual(ms.current(env), { model: 'claude-sonnet-5-5', effort: 'medium' }, 'and stays');
  old('claude-opus-5-5', 'high');
  assert.deepEqual(ms.current(env), { model: 'claude-opus-5-5', effort: 'high' }, 'Opus 5.5 picked in the menu: kept');
  // Not the old default: Settings changed since, as before.
  old('claude-sonnet-5-5', 'medium', 'claude-haiku-5-5');
  assert.deepEqual(ms.current(env), env);
  // A switch made by 0.5.8 over an explicit Opus 5.5 setting, then Settings goes to the default: the setting wins.
  ms.setOverride({ model: 'claude-sonnet-5-6', effort: 'low' }, { model: 'claude-opus-5-5', effort: 'medium' });
  assert.deepEqual(ms.current(env), env);
  assert.equal(store.state.modelSwitch ?? null, null);
});

test('the setting is an alias: its id now, the same model by either name, and picking the alias goes back to it', () => {
  assert.equal(ms.modelNow('opus'), 'claude-opus-5-6');
  assert.equal(ms.modelNow('claude-opus-5-5'), 'claude-opus-5-5');
  assert.equal(ms.modelLabel('opus'), 'Opus 5.6');
  assert.equal(ms.runningLabel('opus', 'Opus 5.5'), 'Opus 5.6', 'the list says it');
  // The menu posts the alias: back on the setting, so it follows the next Opus too. A full id stays that id.
  assert.equal(ms.parseSwitch({ model: 'opus' }, 'medium', 'opus').model, 'opus');
  assert.equal(ms.parseSwitch({ model: 'Opus' }, 'medium', 'opus').label, 'Opus 5.6');
  assert.equal(ms.parseSwitch({ model: 'claude-opus-5-6' }, 'medium', 'opus').model, 'claude-opus-5-6');
  assert.equal(ms.parseSwitch({ model: 'sonnet' }, 'medium', 'opus').model, 'claude-sonnet-5-6');
  assert.equal(ms.parseSwitch({ model: 'opus' }, 'medium', 'claude-opus-5-5').model, 'claude-opus-5-6', 'a pinned setting: the newest, as an id');
  assert.equal(ms.switchLine('opus', 'medium', 'claude-sonnet-5-6'), "Now on Opus 5.6 (medium); say 'back to Sonnet' to return");
  assert.equal(ms.switchLine('claude-sonnet-5-6', 'low', 'opus'), "Now on Sonnet 5.6 (low); say 'back to Opus' to return");
});

test('the log: time on each model today, for usage_today', () => {
  const day = Date.parse('2026-11-06T09:00:00Z');
  store.update((s) => (s.modelLog = []));
  ms.logSwitch({ from: 'claude-opus-5-5', to: 'claude-sonnet-5-5', effort: 'low', mode: 'compact', at: day });
  ms.logSwitch({ from: 'claude-sonnet-5-5', to: 'claude-opus-5-5', effort: 'medium', mode: 'keep', at: day + 90 * 60_000 });
  const u = ms.usageToday('claude-opus-5-5', day + 120 * 60_000, 'UTC');
  assert.equal(u.current, 'Opus 5.5');
  assert.equal(u.switches_today, 2);
  assert.deepEqual(u.minutes_by_model, { 'Opus 5.5': 9 * 60 + 30, 'Sonnet 5.5': 90 });
  assert.match(u.summary, /Sonnet 5\.5 1h 30m/);
});
