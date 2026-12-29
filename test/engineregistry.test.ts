import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One 0.4.5 engines and delegation (server/engineregistry.ts, server/delegateguard.ts): what is read of each
// engine (account without secrets, Codex's models cache, quota lines), the settings ("Workers use by default", the
// nudge), the defaults spawn_worker uses, the machines' engines from Kriya Host, the master's generated instructions,
// and the "stay free" guard's counting.

const HOME = tmpDir('upa-engreg-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
// Hermetic: no real CLI, sign-in or Codex home of this machine is looked at.
process.env.UPA_CLAUDE_BIN = '/bin/false';
process.env.UPA_CODEX_BIN = '/bin/false';
process.env.UPA_AGY_BIN = '/nonexistent/agy';
process.env.UPA_CODEX_AUTH_DIR = path.join(HOME, 'codex-auth');
process.env.CLAUDE_CONFIG_DIR = path.join(HOME, 'claude-config');
process.env.UPA_AGY_HOME = path.join(HOME, 'agy-home');
const reg = await import('../server/engineregistry.ts');
const guard = await import('../server/delegateguard.ts');
const { setOneHostLink } = await import('../server/onehostlink.ts');

const files = new Map<string, unknown>();
reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, JSON.parse(JSON.stringify(d))), models: (id) => (id === 'claude' ? [{ id: '', label: 'Opus 5.5 (default)' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }] : []) });

test('the account is read without secrets: Claude auth status, Codex login status', () => {
  assert.equal(reg.claudeAccount('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"a@example.com","orgName":"Acme","accessToken":"sk-ant-SECRET"}'), 'Claude max · a@example.com · Acme');
  assert.equal(reg.claudeAccount('{"loggedIn":true,"authMethod":"oauth_token"}'), 'oauth_token');
  assert.equal(reg.claudeAccount('{"loggedIn":false}'), null);
  assert.equal(reg.claudeAccount('not json'), null);
  assert.equal(reg.codexAccount('Logged in using ChatGPT\n'), 'ChatGPT account');
  assert.equal(reg.codexAccount('Logged in using an API key - sk-proj-***ABCD\n'), 'OpenAI API key');
  assert.equal(reg.codexAccount('Not logged in\n'), null);
});

test("Codex's models cache: listed slugs and effort levels only", () => {
  const d = path.join(HOME, 'codex');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'models_cache.json'), JSON.stringify({ identity: { email: 'x@example.com' }, models: [{ slug: 'gpt-6.1-sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'max' }, { effort: 'evil;rm' }] }, { slug: 'gpt-reserve', visibility: 'hide' }, { slug: 'bad slug;' }] }));
  assert.deepEqual(reg.codexCache(d), { models: ['gpt-6.1-sol'], efforts: ['low', 'max'] });
  assert.deepEqual(reg.codexCache(path.join(HOME, 'none')), { models: [], efforts: [] });
});

test('quota lines: Claude plan windows and Antigravity /usage groups', () => {
  const q = reg.claudeQuota({ fiveHour: { usedPct: 34, resetsAt: Date.UTC(2026, 10, 30, 14, 0) / 1000 }, sevenDay: { usedPct: 12, resetsAt: null } })!;
  assert.equal(q.line, '5-hour window 66% left (resets 14:00 UTC) · weekly 88% left');
  assert.equal(q.leftPct, 66);
  assert.equal(reg.claudeQuota(null), null);
  const a = reg.agyQuota({ note: '', groups: [{ name: 'Gemini Models', models: [], buckets: [{ id: 'a', name: '5h', window: '5h', remaining: 0.93, resetsAt: null }, { id: 'b', name: 'week', window: '7d', remaining: 0.4, resetsAt: '2026-12-01T00:00:00.000Z' }] }, { name: 'Claude and GPT models', models: [], buckets: [{ id: 'c', name: '5h', window: '5h', remaining: 1, resetsAt: null }] }] })!;
  assert.equal(a.line, 'Gemini text models 40% left · Claude and GPT models 100% left · Nano Banana image-gen has a separate rate limit');
  assert.equal(a.leftPct, 40);
  assert.equal(a.resetsAt, '2026-12-01T00:00:00.000Z');
  // When agy exposes a separate Nano Banana / image-gen bucket, surface it directly without the fallback note.
  const withImg = reg.agyQuota({ note: '', groups: [{ name: 'Gemini Models', models: ['Gemini 4'], buckets: [{ id: 'a', name: '5h', window: '5h', remaining: 0.9, resetsAt: null }] }, { name: 'Nano Banana Image Models', models: ['Nano Banana'], buckets: [{ id: 'img', name: 'daily', window: '24h', remaining: 0.25, resetsAt: '2026-12-02T00:00:00.000Z' }] }] })!;
  assert.equal(withImg.line, 'Gemini text models 90% left · Nano Banana Image Models 25% left');
  assert.equal(withImg.leftPct, 25);
  assert.equal(reg.agyQuota(null), null);
});

test('task kinds are guessed from the brief when the master gives none', () => {
  assert.equal(reg.guessKind('build a dinosaur game in the browser'), 'coding');
  assert.equal(reg.guessKind('make a logo and a banner for the shop'), 'images');
  assert.equal(reg.guessKind('research the best e-bikes and write a report'), 'research');
  assert.equal(reg.guessKind('rename these 400 files and convert the CSV'), 'mechanical');
});

test('Workers use by default: validated, saved, and skipped on an engine that is not signed in', async () => {
  assert.throws(() => reg.setSettings({ workerDefaults: { painting: { engine: 'codex' } } }), /task kinds/);
  assert.throws(() => reg.setSettings({ workerDefaults: { coding: { engine: 'gpt' } } }), /engine is/);
  assert.throws(() => reg.setSettings({ workerDefaults: { coding: { engine: 'codex', model: 'bad model;' } } }), /model id/);
  assert.throws(() => reg.setSettings({ nudgeAfter: -1 }), /0 \(off\)/);
  reg.setSettings({ workerDefaults: { coding: { engine: 'codex', model: 'gpt-6.1-sol' }, images: { engine: 'agy', model: '' } }, nudgeAfter: 8 });
  assert.deepEqual(files.get('engines.json'), { workerDefaults: { coding: { engine: 'codex', model: 'gpt-6.1-sol' }, images: { engine: 'agy', model: '' } }, engineDefaults: {}, workerTools: {}, nudgeAfter: 8 });
  assert.equal(reg.nudgeAfter(), 8);
  // A partial change keeps the rest; null removes one.
  reg.setSettings({ workerDefaults: { images: null } });
  assert.deepEqual(reg.settings().workerDefaults, { coding: { engine: 'codex', model: 'gpt-6.1-sol' } });
  // Nothing checked yet, Codex's sign-in file there: the default applies (the worker's first turn says if it is stale).
  const auth = path.join(process.env.UPA_CODEX_AUTH_DIR!, 'auth.json');
  fs.mkdirSync(path.dirname(auth), { recursive: true });
  fs.writeFileSync(auth, '{"tokens":{}}');
  assert.deepEqual(reg.workerDefault(undefined, 'build a dinosaur game'), { engine: 'codex', model: 'gpt-6.1-sol', kind: 'coding' });
  assert.deepEqual(reg.workerDefault('coding', ''), { engine: 'codex', model: 'gpt-6.1-sol', kind: 'coding' });
  // NAT-CI1 / NAT-PUB1: no sign-in file (signed out a moment ago, the record not refreshed yet): skipped, with why.
  fs.rmSync(auth);
  assert.match(reg.workerDefault('coding', '')?.skipped ?? '', /default for coding is .*not signed in here/);
  assert.equal(reg.workerDefault('research', 'compare the vendors'), null, 'no default for research: the own engine');
  // Settings come back after a restart.
  reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, d), models: () => [] });
  assert.equal(reg.settings().nudgeAfter, 8);
  assert.equal(reg.settings().workerDefaults.coding?.engine, 'codex');
});

test('0.4.14: an effort per kind of task: validated, saved, read back; a 0.4.13 file (no effort) reads as the engine default', async () => {
  const { oneSetting } = await import('../server/onesettingsreg.ts');
  const before = structuredClone(files.get('engines.json'));
  assert.throws(() => reg.setSettings({ workerDefaults: { coding: { engine: 'codex', model: '', effort: 'huge' } } }), /effort is one of/);
  reg.setSettings({ workerDefaults: { coding: { engine: 'codex', model: 'gpt-6.1-sol', effort: 'high' }, mechanical: { engine: 'local', model: '', effort: 'low' }, research: { engine: 'agy', model: '', effort: '' } } });
  const saved = files.get('engines.json') as any;
  assert.deepEqual(saved.workerDefaults.coding, { engine: 'codex', model: 'gpt-6.1-sol', effort: 'high' });
  assert.deepEqual(saved.workerDefaults.mechanical, { engine: 'local', model: '', effort: 'low' });
  assert.deepEqual(saved.workerDefaults.research, { engine: 'agy', model: '' }, 'no effort: the engine default, nothing saved for it');
  assert.equal(reg.workerDefault('coding', '')?.effort, 'high');
  // settings_change (the assistant, after the user's approval) takes the same shape, and its shape text says so.
  const s = oneSetting('engines.workerDefaults')!;
  assert.match(s.shape, /effort/);
  await s.set!({ images: { engine: 'agy', model: '', effort: 'medium' } });
  assert.deepEqual((s.get() as any).images, { engine: 'agy', model: '', effort: 'medium' });
  assert.deepEqual((s.get() as any).coding, { engine: 'codex', model: 'gpt-6.1-sol', effort: 'high' }, 'a partial change keeps the rest');
  // After a restart.
  reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, d), models: () => [] });
  assert.equal(reg.settings().workerDefaults.coding?.effort, 'high');
  assert.equal(reg.settings().workerDefaults.images?.effort, 'medium');
  // A 0.4.13 engines.json: { engine, model } only; and a hand-edited bad effort is dropped, not fatal.
  files.set('engines.json', { workerDefaults: { coding: { engine: 'codex', model: 'gpt-6.1-sol' }, research: { engine: 'agy', model: '', effort: 'turbo' } }, engineDefaults: {}, nudgeAfter: 12 });
  reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, d), models: () => [] });
  assert.deepEqual(reg.settings().workerDefaults.coding, { engine: 'codex', model: 'gpt-6.1-sol' });
  assert.deepEqual(reg.settings().workerDefaults.research, { engine: 'agy', model: '' });
  assert.equal(reg.workerDefault('coding', '')?.effort, undefined);
  // Back to what the tests after this one expect.
  files.set('engines.json', before);
  reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, d), models: () => [] });
});

test('0.4.7: the model and effort per engine, validated and saved; a Local model keeps only its effort', () => {
  assert.throws(() => reg.setSettings({ engineDefaults: { gpt: { model: 'x' } } }), /engine is/);
  assert.throws(() => reg.setSettings({ engineDefaults: { codex: { model: 'bad model;' } } }), /model id/);
  assert.throws(() => reg.setSettings({ engineDefaults: { codex: { effort: 'huge' } } }), /effort is one of/);
  assert.throws(() => reg.setSettings({ engineDefaults: 'codex' }), /engineDefaults is/);
  reg.setSettings({ engineDefaults: { codex: { model: 'gpt-6.1-sol', effort: 'high' }, local: { model: 'qwen', effort: 'low' }, agy: { model: '', effort: '' } } });
  assert.deepEqual(reg.settings().engineDefaults, { codex: { model: 'gpt-6.1-sol', effort: 'high' }, local: { model: '', effort: 'low' } });
  assert.deepEqual(reg.engineDefault('codex'), { model: 'gpt-6.1-sol', effort: 'high' });
  assert.equal(reg.engineDefault('agy'), null);
  assert.equal(reg.engineDefault('nope'), null);
  // In the master's instructions (not for the engine it runs on).
  const text = reg.enginesSection({ id: 'claude', label: 'Claude Code', model: '' });
  assert.match(text, /Codex → `gpt-6.1-sol`, effort high; Local model → effort low/);
  assert.doesNotMatch(reg.enginesSection({ id: 'codex', label: 'Codex', model: '' }), /Codex → `gpt-6.1-sol`/);
  // Back after a restart (a bad entry on disk is dropped).
  files.set('engines.json', { ...(files.get('engines.json') as object), engineDefaults: { ...(reg.settings().engineDefaults), agy: { model: 'x y;', effort: 'nope' } } });
  reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, d), models: () => [] });
  assert.deepEqual(reg.settings().engineDefaults, { codex: { model: 'gpt-6.1-sol', effort: 'high' }, local: { model: '', effort: 'low' } });
  reg.setSettings({ engineDefaults: { codex: null, local: null } });
  assert.deepEqual(reg.settings().engineDefaults, {});
});

test('NAT-SHELL1: engineDefaults persists per-engine toolset (full | shell-web | custom) and migrates legacy "shell" across restarts', () => {
  assert.throws(() => reg.setSettings({ engineDefaults: { claude: { toolset: ['shell', 'bogus'] } } }), /unknown tool "bogus"/);
  reg.setSettings({ engineDefaults: { claude: { toolset: 'shell-web' }, codex: { model: 'gpt-6.1-sol', effort: 'high', toolset: 'shell' }, local: { toolset: ['shell', 'edit'] } } });
  assert.equal(reg.engineDefault('claude')?.toolset, 'shell-web');
  assert.deepEqual(reg.engineDefault('local')?.toolset, ['shell', 'edit']);
  assert.equal(reg.engineDefault('codex')?.toolset, 'shell-web', 'legacy "shell" migrates to "shell-web"');
  // Partial update of model/effort keeps toolset; partial update of toolset keeps model/effort.
  reg.setSettings({ engineDefaults: { codex: { model: 'gpt-6-luna' } } });
  assert.equal(reg.engineDefault('codex')?.toolset, 'shell-web');
  assert.equal(reg.engineDefault('codex')?.model, 'gpt-6-luna');
  // Setting toolset back to 'full' clears it (and removes empty entry).
  reg.setSettings({ engineDefaults: { claude: { toolset: 'full' } } });
  assert.equal(reg.engineDefault('claude'), null);
  // Persisted and reloaded after restart (legacy "shell" on disk migrates to "shell-web"; bad value dropped leniently).
  files.set('engines.json', { ...(files.get('engines.json') as object), engineDefaults: { ...reg.settings().engineDefaults, codex: { model: 'gpt-6-luna', effort: 'high', toolset: 'shell' }, agy: { model: '', effort: '', toolset: 'nonsense' } } });
  reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, d), models: () => [] });
  assert.equal(reg.engineDefault('codex')?.toolset, 'shell-web');
  assert.deepEqual(reg.engineDefault('local')?.toolset, ['shell', 'edit']);
  assert.equal(reg.engineDefault('agy'), null);
  reg.setSettings({ engineDefaults: { codex: null, local: null } });
});

test('the check, the machines and the generated instructions (redacted, no secrets)', async () => {
  // Codex here is not signed in (no auth.json under this test's CODEX_HOME); the check fills the registry.
  const list = await reg.refresh('test');
  assert.deepEqual(list.map((r) => r.id), ['claude', 'codex', 'agy', 'local']);
  const codex = list.find((r) => r.id === 'codex')!;
  assert.equal(codex.signedIn, false);
  assert.match(codex.goodFor, /coding/);
  assert.equal(list.find((r) => r.id === 'agy')!.signedIn, false, 'no agy: not signed in');
  assert.match(list.find((r) => r.id === 'agy')!.goodFor, /Nano Banana/);
  // A default on a signed-out engine is skipped, with why.
  const d = reg.workerDefault('coding', '');
  assert.match(d!.skipped!, /not signed in here/);

  setOneHostLink({
    machines: () => [
      { id: 'spark', label: 'Spark', caps: { engines: [{ id: 'claude', label: 'Claude Code', found: true, version: '2.1.330', signedIn: true }, { id: 'codex', label: 'Codex', found: true, version: '0.130.0', signedIn: true, models: ['gpt-6.1-sol'] }, { id: 'gemini', label: 'Gemini CLI', found: false, signedIn: null }, { id: 'opencode', label: 'OpenCode', found: true, version: '2.4.4', signedIn: null, by: 'kriya' }] } },
      { id: 'old', label: 'Old PC', caps: { claude: { found: true, login: 'none' } } },
      { id: 'gone', label: 'Gone', caps: null, revokedAt: '2026-11-01T00:00:00Z' },
    ],
    online: (id) => id === 'spark',
    call: async () => ({}),
  });
  const m = reg.machineEngines();
  assert.deepEqual(m.map((x) => [x.id, x.online, x.engines.map((e) => e.id)]), [['spark', true, ['claude', 'codex', 'opencode']], ['old', false, ['claude']]]);
  assert.equal(m[1]!.engines[0]!.signedIn, false, 'an older Kriya Host: Claude Code from its claude caps');

  const md = reg.enginesSection({ id: 'claude', label: 'Claude', model: '' });
  // The generated text, for a look (KRIYA_ENGINES_SECTION_OUT=<file>).
  if (process.env.KRIYA_ENGINES_SECTION_OUT) fs.writeFileSync(process.env.KRIYA_ENGINES_SECTION_OUT, md);
  assert.match(md, /^## Engines and delegation \(Kriya One\)/);
  assert.match(md, /OpenCode 2\.4\.4 installed/, 'OpenCode on a machine: installed, not "unknown"');
  // An engine that can't work now has no line of its own, only its name and why (MEMCAP1).
  assert.match(md, /Not ready: .*Codex \(NOT signed in/);
  assert.doesNotMatch(md, /\*\*Codex\*\*/);
  assert.match(md, /Hand this to <engine> \[on <model>\]/);
  assert.match(md, /say so in one line and offer to sign it in/);
  assert.match(md, /reference\/engines\.md/);
  // The long form (a joined machine's engines, Gemini) is reference/engines.md (N17).
  const ref = reg.enginesReference();
  assert.match(ref, /say so plainly in one line and offer to sign it in/);
  assert.match(ref, /spawn_host_worker/);
  assert.match(md, /Spread the load to save the main plan/);
  assert.match(md, /Stay free for the user/);
  assert.match(md, /passes 8 tool calls without a worker/);
  assert.match(md, /coding \(apps, games, scripts\) → Codex `gpt-6\.1-sol`/);
  assert.match(md, /\*\*Spark\*\* \(`target: "spark"`, online\): Claude Code 2\.1\.330 signed in, Codex 0\.130\.0 signed in/);
  assert.doesNotMatch(md, /Gone|SECRET|token/i);
  setOneHostLink(null);
});

test('stay free: a nudge after N tool calls without a worker, once per turn; none after a spawn; off at 0', () => {
  guard.turnStart();
  for (let i = 0; i < 7; i++) guard.toolEvent('Bash', 8);
  assert.equal(guard.takeNudge(), null);
  guard.toolEvent('Write', 8);
  const n = guard.takeNudge();
  assert.match(n!, /used 8 tool calls and no worker yet/);
  assert.match(n!, /spawn_worker/);
  assert.equal(guard.takeNudge(), null, 'taken once');
  for (let i = 0; i < 20; i++) guard.toolEvent('Bash', 8);
  assert.equal(guard.takeNudge(), null, 'once per turn');
  // A worker spawned early: no nudge however long the turn.
  guard.turnStart();
  guard.toolEvent('mcp__upa__spawn_worker', 3);
  for (let i = 0; i < 10; i++) guard.toolEvent('Read', 3);
  assert.equal(guard.takeNudge(), null);
  guard.turnStart();
  guard.toolEvent('mcp__upa__spawn_host_worker', 2);
  guard.toolEvent('Read', 2);
  assert.equal(guard.takeNudge(), null, 'a host worker counts too');
  // Off.
  guard.turnStart();
  for (let i = 0; i < 50; i++) guard.toolEvent('Bash', 0);
  assert.equal(guard.takeNudge(), null);
  assert.equal(guard.turnState().tools, 50);
});
