import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// CLAUDE-MODELS1: Claude's models are asked of Claude Code itself (server/claudemodels.ts), never kept in Kriya's code:
// the answer to its stream-json `initialize` request is the list of its /model picker. A model released tomorrow shows
// with no Kriya update; when the ask fails, the last good list stays, else the bare aliases.

const HOME = tmpDir('claude-models-');
const LIST = path.join(HOME, 'models.json');
const REAL = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'claude-models-2.1.354.json'), 'utf8'));
const CLAUDE = path.join(HOME, 'claude.sh');
fs.writeFileSync(CLAUDE, `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dirname, 'fixtures', 'fake-claude-models.mjs')}" "${LIST}" "$@"\n`, { mode: 0o755 });
Object.assign(process.env, { UPA_HOME: path.join(HOME, 'agent'), KRIYA_MODE: 'one', UPA_CLAUDE_BIN: CLAUDE, UPA_NO_AGENTS: '1', CODEX_HOME: path.join(HOME, 'codex'), UPA_CODEX_AUTH_DIR: path.join(HOME, 'codex') });
delete process.env.UPA_MASTER_MODEL;
fs.mkdirSync(path.join(HOME, 'agent', 'master'), { recursive: true });
const put = (m: unknown) => fs.writeFileSync(LIST, JSON.stringify(m));
const calls = () => (fs.existsSync(`${LIST}.calls`) ? fs.readFileSync(`${LIST}.calls`, 'utf8').length : 0);

const { store } = await import('../server/store.ts');
store.load();
const cm = await import('../server/claudemodels.ts');
const ms = await import('../server/modelswitch.ts');
const one = await import('../server/one.ts');
const { config } = await import('../server/config.ts');
one.init();

test('before the first answer, and when the ask fails: the aliases only, no version of any model', async () => {
  put({ fail: true });
  const want = ['opus', 'sonnet', 'haiku'];
  assert.deepEqual(cm.claudeKnownModels().map((m) => m.id), want);
  assert.deepEqual((await cm.claudeModels(true)).map((m) => m.id), want);
  assert.equal(cm.claudeModelsLive(), false);
  assert.deepEqual(ms.resolveModel('opus'), { id: 'opus', label: 'Opus' }, 'Claude Code resolves the alias itself');
  assert.deepEqual(ms.resolveModel('fable'), { id: 'fable', label: 'Fable' });
  assert.equal(ms.runningLabel('opus', 'Opus 5.5'), 'Opus 5.5', 'no list: the version Claude Code’s status names');
  assert.equal(ms.runningLabel('opus', 'Sonnet 5.5'), 'Opus', 'not the model it ran on before a switch');
  assert.deepEqual(one.engineModels('claude'), [{ id: '', label: 'Opus (default)' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }]);
});

test('parse: /model’s list without "default"; alias, full id, label, note, older ones marked', () => {
  const out = (models: unknown) => `noise\n${JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models } } })}\n`;
  const l = cm.parseClaudeModels(out(REAL));
  assert.deepEqual(l[0], { alias: 'opus', id: 'claude-opus-5-6', label: 'Opus 5.6', note: 'For complex work and everyday tasks' });
  assert.deepEqual(l.map((m) => m.alias), ['opus', 'fable', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5-20251001']);
  assert.deepEqual(l.filter((m) => m.older).length, 3);
  // An older Claude Code: no resolvedModel, the version only in the description.
  assert.deepEqual(cm.parseClaudeModels(out([{ value: 'opus', displayName: 'Opus', description: 'Opus 5.5 · Most capable' }])), [{ alias: 'opus', id: 'opus', label: 'Opus 5.5', note: 'Most capable' }]);
  for (const bad of ['', 'Not logged in', '{"type":"control_response"}', out('x'), out([{ value: '--flag' }, { value: 'a b' }, null, 7])]) assert.deepEqual(cm.parseClaudeModels(bad), [], bad);
});

test('the live list: Opus 5.6 and Sonnet 5.6, the aliases on the newest, 5.5 still there', async () => {
  put(REAL);
  await cm.claudeModels(true);
  assert.equal(cm.claudeModelsLive(), true);
  assert.deepEqual(ms.resolveModel('opus'), { id: 'claude-opus-5-6', label: 'Opus 5.6' });
  assert.deepEqual(ms.resolveModel('Sonnet'), { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' });
  assert.deepEqual(ms.resolveModel('sonnet 5.5'), { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' });
  assert.deepEqual(ms.resolveModel('Haiku 4.5'), { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' }, 'the dated id Claude Code names');
  const l = one.engineModels('claude');
  assert.equal(config.masterModel, 'opus', 'the default is the alias: the newest Opus');
  assert.deepEqual(l[0], { id: '', label: 'Opus 5.6 (default)' });
  assert.deepEqual(l.slice(1, 5).map((m) => m.label), ['Fable 5.2', 'Sonnet 5.6', 'Haiku 5.5', 'Opus 5.5'], 'the model the default means is listed once');
  assert.equal((await one.headerView()).engine.modelLabel, 'Opus 5.6');
  assert.ok(l.some((m) => m.id === 'claude-sonnet-5-5'));
});

test('a model no code knows shows, can be chosen, and a new family too; the answer is kept a minute', async () => {
  put([{ value: 'opus', resolvedModel: 'claude-opus-9-9', displayName: 'Opus 9.9', description: 'x' }, { value: 'claude-nova-1', resolvedModel: 'claude-nova-1', displayName: 'Nova 1', description: 'y' }, ...REAL.slice(2)]);
  const n = calls();
  await cm.claudeModels();
  assert.equal(calls(), n, 'within the minute: not asked again');
  await Promise.all([cm.claudeModels(true), cm.claudeModels(true)]);
  assert.equal(calls(), n + 1, 'asked once for both');
  assert.equal(ms.parseSwitch({ model: 'opus' }).model, 'claude-opus-9-9');
  assert.deepEqual(ms.resolveModel('claude-nova-1'), { id: 'claude-nova-1', label: 'Nova 1' });
  assert.equal(ms.modelLabel('claude-nova-1'), 'Nova 1');
  assert.equal(one.checkEngine({ id: 'claude', model: 'claude-opus-9-9', effort: 'low' }).model, 'claude-opus-9-9');
  assert.equal(one.checkEngine({ id: 'claude', model: 'opus' }).model, '', 'the default’s own name is the default');
  assert.equal(one.engineModels('claude')[0]!.label, 'Opus 9.9 (default)', 'the default moved with the release');
  assert.ok(one.engineModels('claude').some((m) => m.id === 'claude-nova-1' && m.label === 'Nova 1'));
  assert.equal(one.checkEngine({ id: 'claude', model: 'claude-opus-5-5' }).model, 'claude-opus-5-5', 'the old default, chosen: kept');
  assert.throws(() => one.checkEngine({ id: 'claude', model: 'gpt-5.5' }), /Claude’s models/);
});

test('a model saved in Settings is kept, whatever the default means', () => {
  const was = config.masterModel;
  for (const model of ['claude-opus-5-5', 'claude-opus-9-9', 'claude-sonnet-5-5']) {
    assert.equal(one.applySavedEngineToRuntime({ id: 'claude', model, effort: 'medium' }).model, model);
    assert.equal(config.masterModel, model);
  }
  assert.equal(one.applySavedEngineToRuntime({ id: 'claude', model: '', effort: 'medium' }).model, '');
  assert.equal(config.masterModel, was);
});

test('a later failure keeps the last good list', async () => {
  put({ fail: true });
  await cm.claudeModels(true);
  assert.equal(ms.resolveModel('opus').id, 'claude-opus-9-9');
});

test('Codex: the models of its own cache are offered wherever its default is', () => {
  fs.mkdirSync(config.codexAuthDir, { recursive: true });
  fs.writeFileSync(path.join(config.codexAuthDir, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-77-test', visibility: 'list' }, { slug: 'secret-one', visibility: 'hide' }] }));
  assert.deepEqual(one.engineModels('codex').map((m) => m.id), ['', 'gpt-77-test']);
});
