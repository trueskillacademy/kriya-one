import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The settings Kriya changes itself (item 8) through the master's verbs, in process on a temp Kriya One home:
// settings_list shows every registered setting (this workstream's and B/C/D-style dummies registered here, which is
// the shared contract of server/onesettingsreg.ts) without secrets; settings_change applies an 'none' one at once and
// an 'ask' one only after the user's approval; service_add probes, asks, and adds on approval ("the TTS runs at
// 127.0.0.1:<port>, set it up", as the stub master would call it); service_set changes the voice; restart_kriya only in
// the container; workers can't call any of them.

const HOME = tmpDir('kriya-onesettings-verbs-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
const { store } = await import('../server/store.ts');
const { callVerb, VERBS } = await import('../server/verbs.ts');
const canvas = await import('../server/canvas.ts');
const svc = await import('../server/oneservices.ts');
const models = await import('../server/onemodels.ts');
const { readOwn, writeOwn } = await import('../server/one.ts');
const { registerOneSetting } = await import('../server/onesettingsreg.ts');
store.load();
fs.mkdirSync(path.join(HOME, '.one'), { recursive: true, mode: 0o700 });
svc.init({ read: readOwn, write: writeOwn, healthMs: 0 });
models.init({ read: readOwn, write: writeOwn });

const master = { session: 'master', role: 'master', workerId: null } as const;
const worker = { session: 'w-1', role: 'worker', workerId: 'w1' } as const;
const verb = (name: string, args: Record<string, unknown> = {}) => callVerb(name, args, master as any, 'mcp') as Promise<any>;
const settle = () => new Promise((r) => setTimeout(r, 50));

// Workstreams B, C and D register theirs the same way (dummies of their shape).
const dummy: Record<string, unknown> = { 'skills.autolearn': 'on', 'network.mode': 'bridge', 'codetools.gortex': { enabled: true, token: 'never-shown' } };
registerOneSetting({ key: 'skills.autolearn', category: 'skills', title: 'Learn skills from finished work', shape: 'on | off', approval: 'none', get: () => dummy['skills.autolearn'], set: (v) => { if (v !== 'on' && v !== 'off') throw new Error('on or off'); dummy['skills.autolearn'] = v; return {}; } });
registerOneSetting({ key: 'network.mode', category: 'network', title: 'How the container reaches the network', shape: 'bridge | host', approval: 'ask', get: () => dummy['network.mode'], set: (v) => ((dummy['network.mode'] = v), { restart: true }) });
registerOneSetting({ key: 'codetools.gortex', category: 'codetools', title: 'Gortex code search', shape: '{ enabled }', approval: 'none', get: () => dummy['codetools.gortex'] });

// A TTS server with voices.
const ttsHits: string[] = [];
const tts = http.createServer((req, res) => {
  ttsHits.push(`${req.method} ${req.url}`);
  req.resume();
  if (req.url === '/health') return void res.writeHead(200).end('{"status":"ok"}');
  if (req.url === '/v1/voices') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"voices":[{"id":"Aria"},{"id":"Leo"}],"default":"Aria"}');
  if (req.url === '/v1/tts') return void req.on('end', () => res.writeHead(200, { 'content-type': 'audio/wav' }).end(Buffer.alloc(2000, 1)));
  res.writeHead(404).end('{}');
});
let TTS = '';
before(async () => {
  await new Promise<void>((r) => tts.listen(0, '127.0.0.1', () => r()));
  TTS = `127.0.0.1:${(tts.address() as { port: number }).port}`;
});
after(() => tts.close());

test('the verbs are the master’s, listed only in Kriya One', async () => {
  for (const v of ['settings_list', 'settings_change', 'restart_kriya', 'service_add', 'service_list', 'service_test', 'service_remove', 'service_set']) {
    assert.deepEqual(VERBS[v]!.roles, ['master'], v);
    assert.equal(VERBS[v]!.enabled?.(), true, v);
    await assert.rejects(callVerb(v, {}, worker as any, 'mcp'), /isn't available to a worker/);
  }
});

test('settings_list: every registered setting (B/C/D-style ones too), by category, never a secret', async () => {
  svc.upsert({ url: `http://${TTS}`, kind: 'tts', token: 'tts-secret' }, 'user');
  const r = await verb('settings_list');
  const keys = r.settings.map((s: any) => s.key);
  for (const k of ['skills.autolearn', 'network.mode', 'codetools.gortex', 'models.workerDefault', 'services.tts.voice', 'services.tts.enabled']) assert.ok(keys.includes(k), `${k} in ${keys}`);
  assert.deepEqual(keys, [...keys].sort(), 'sorted by key');
  const g = r.settings.find((s: any) => s.key === 'codetools.gortex');
  assert.deepEqual(g.value, { enabled: true, hasToken: true }, 'a token in a value shows as hasToken');
  assert.equal(g.readOnly, true);
  assert.ok(!JSON.stringify(r).includes('never-shown') && !JSON.stringify(r).includes('tts-secret'));
  assert.deepEqual((await verb('settings_list', { category: 'network' })).settings.map((s: any) => s.key), ['network.mode']);
  assert.equal(r.settings.find((s: any) => s.key === 'network.mode').approval, 'ask');
});

test('settings_change: approval none applies at once; a bad value says why', async () => {
  const r = await verb('settings_change', { key: 'skills.autolearn', value: 'off', reason: 'the user asked' });
  assert.equal(r.ok, true);
  assert.equal(r.applied, true);
  assert.equal(dummy['skills.autolearn'], 'off');
  const bad = await verb('settings_change', { key: 'skills.autolearn', value: 'maybe', reason: 'x' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /on or off/);
  await assert.rejects(verb('settings_change', { key: 'no.such', value: 1, reason: 'x' }), /no setting no\.such/);
  await assert.rejects(verb('settings_change', { key: 'codetools.gortex', value: {}, reason: 'x' }), /read-only/);
});

test('settings_change: approval ask waits for the user; applies when approved (by itself), then the result; a restart is only asked for', async () => {
  const r = await verb('settings_change', { key: 'network.mode', value: 'host', reason: 'the phone must reach it on the LAN' });
  assert.equal(r.status, 'pending');
  const a = canvas.getApproval(r.approval_id);
  assert.equal(a.title, 'Change How the container reaches the network');
  assert.match(a.details, /network\.mode: bridge → host/);
  assert.match(a.details, /Why: the phone must reach it on the LAN/);
  assert.equal(dummy['network.mode'], 'bridge', 'nothing changed before the approval');
  const early = await verb('settings_change', { key: 'network.mode', value: 'host', reason: 'x', approval_id: r.approval_id });
  assert.equal(early.status, 'pending');
  canvas.decide(r.approval_id, 'approve', null);
  await settle();
  assert.equal(dummy['network.mode'], 'host', 'applied when approved');
  const done = await verb('settings_change', { key: 'network.mode', value: 'host', reason: 'x', approval_id: r.approval_id });
  assert.equal(done.ok, true);
  assert.equal(done.applied, true);
  assert.equal(done.restart, true);
  assert.match(done.note, /ask before calling restart_kriya/);
  assert.ok(store.state.inbox.some((i: any) => i.from === 'settings' && /network\.mode = host/.test(i.text)));
  // Declined: nothing applies.
  const r2 = await verb('settings_change', { key: 'network.mode', value: 'bridge', reason: 'x' });
  canvas.decide(r2.approval_id, 'changes', 'no');
  await settle();
  assert.equal(dummy['network.mode'], 'host');
  assert.equal((await verb('settings_change', { key: 'network.mode', value: 'bridge', reason: 'x', approval_id: r2.approval_id })).applied, false);
  await assert.rejects(verb('settings_change', { key: 'skills.autolearn', value: 'on', reason: 'x', approval_id: r2.approval_id }), /another change/);
  // restart_kriya: only the container restarts itself.
  await assert.rejects(verb('restart_kriya', { reason: 'apply network.mode' }), /only an installed Kriya One restarts itself/);
});

test('"the TTS runs at 127.0.0.1:<port>, set it up": service_add probes, asks, adds on approval; service_set picks a voice', async () => {
  svc.remove('tts');
  const r = await verb('service_add', { url: TTS });
  assert.equal(r.status, 'pending', JSON.stringify(r));
  assert.equal(r.probe.kind, 'tts');
  assert.deepEqual(r.probe.voices, ['Aria', 'Leo']);
  assert.equal(svc.list().length, 0, 'nothing added before the approval');
  const a = canvas.getApproval(r.approval_id);
  assert.equal(a.title, `Add the text-to-speech service at http://${TTS}`);
  assert.match(a.details, /send it the text it speaks/);
  canvas.decide(r.approval_id, 'approve', null);
  await settle();
  const e = svc.list().find((s) => s.kind === 'tts')!;
  assert.ok(e, 'added on approval');
  assert.equal(e.addedBy, 'agent');
  assert.equal(e.voice, 'Aria', 'the server’s default voice');
  assert.equal(e.default, true);
  const done = await verb('service_add', { url: TTS, approval_id: r.approval_id });
  assert.equal(done.added, true);
  assert.equal(done.service.id, e.id);
  assert.equal(done.service.token, undefined);
  // The voice: at once (approval none), only one the server has.
  await assert.rejects(verb('service_set', { id: e.id, voice: 'Nobody' }), /no voice “Nobody”: it has Aria, Leo/);
  const s = await verb('service_set', { id: e.id, voice: 'Leo' });
  assert.equal(s.ok, true);
  assert.equal(svc.get(e.id)!.voice, 'Leo');
  // Turning it off asks.
  const off = await verb('service_set', { id: e.id, enabled: false });
  assert.equal(off.enabled.status, 'pending');
  assert.equal(svc.get(e.id)!.enabled, true);
  const l = await verb('service_list');
  assert.equal(l.services[0].voice, 'Leo');
  const t = await verb('service_test', { id: e.id });
  assert.equal(t.probe.ok, true);
  // Removing asks too.
  const rm = await verb('service_remove', { id: e.id });
  assert.equal(rm.status, 'pending');
  canvas.decide(rm.approval_id, 'approve', null);
  await settle();
  assert.equal(svc.get(e.id), null);
});

test('service_add: an address the user typed in Settings lately needs no second ask; a dead one and a bad one say so', async () => {
  const ctx = { json: (_res: any, _s: number, b: unknown) => void (last = b), readJson: async () => ({ url: `http://${TTS}`, kind: 'tts' }) } as any;
  let last: any = null;
  await svc.route({} as any, {} as any, '/api/one/services/probe', 'POST', ctx);
  assert.equal(last.kind, 'tts');
  const r = await verb('service_add', { url: TTS, kind: 'tts' });
  assert.equal(r.added, true, JSON.stringify(r));
  assert.match(r.note, /typed this address in Settings/);
  const dead = await verb('service_add', { url: '127.0.0.1:9' });
  assert.equal(dead.added, false);
  assert.match(dead.note, /Nothing answers/);
  await assert.rejects(verb('service_add', { url: 'ftp://x' }), /not an http/);
});

test('service_add of a port the container\'s firewall still closes (this machine): with its kind, added on approval, then a restart', async () => {
  const closedUrl = 'http://127.0.0.1:9';
  svc.init({ read: readOwn, write: writeOwn, healthMs: 0, closed: (u) => u === closedUrl, restart: () => true });
  try {
    const noKind = await verb('service_add', { url: '127.0.0.1:9' });
    assert.equal(noKind.added, false);
    assert.match(noKind.note, /firewall closes .* again with its kind/);
    const r = await verb('service_add', { url: '127.0.0.1:9', kind: 'tts', voice: 'Jason' });
    assert.equal(r.status, 'pending', JSON.stringify(r));
    assert.match(canvas.getApproval(r.approval_id).details, /Not checked yet: Kriya One's firewall closes/);
    canvas.decide(r.approval_id, 'approve', null);
    await settle();
    const done = await verb('service_add', { url: '127.0.0.1:9', approval_id: r.approval_id });
    assert.equal(done.added, true, JSON.stringify(done));
    assert.equal(done.restart, true);
    assert.match(done.note, /restart/);
    assert.equal(svc.get(done.service.id)!.voice, 'Jason');
    svc.remove(done.service.id);
  } finally {
    svc.init({ read: readOwn, write: writeOwn, healthMs: 0 });
  }
});

test('the master’s CLAUDE.md (Kriya One): how to add a service by voice, the settings verbs, and the local model when there is one', async () => {
  let t = models.localModelsSection();
  assert.match(t, /service_add\(\{url\}\)`, reference\/services\.md/);
  assert.match(t, /settings_change/);
  assert.match(t, /Ask before `restart_kriya`; never restart on your own/);
  // In full in reference/services.md (MEMCAP1).
  assert.match(models.servicesReference(), /service_add\(\{url, kind\?\}\)/);
  assert.match(models.servicesReference(), /ask before\s+calling `restart_kriya`/);
  assert.doesNotMatch(t, /harness: "local"/, 'no local model yet');
  const llm = http.createServer((req, res) => {
    req.resume();
    if (req.url === '/v1/models') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"qwen3:1.7b"}]}');
    if (req.url === '/v1/messages') return void req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"type":"message","content":[]}'));
    res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()));
  try {
    const url = `http://127.0.0.1:${(llm.address() as { port: number }).port}`;
    const p = await svc.probe(url, 'llm');
    svc.upsert({ url, kind: 'llm', label: 'Spark' }, 'user', svc.foundOf(p));
    t = models.localModelsSection();
    assert.match(t, /A local model is available: Spark \(qwen3:1\.7b\)/);
    assert.match(t, /spawn_worker\(\{…, harness: "local"\}\)/);
    assert.match(t, /slower and weaker at planning/);
    models.set({ workerDefault: 'local' });
    assert.match(models.localModelsSection(), /pass `harness: "claude"`/);
    assert.equal(models.workerHarness(), 'local');
    models.set({ workerDefault: 'claude' });
  } finally {
    llm.close();
  }
});

test('R7c: service_add with health_path /ready: the probe asks it (up), and the entry keeps it', async () => {
  const hits: string[] = [];
  const ready = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    req.resume();
    if (req.url === '/ready') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => ready.listen(0, '127.0.0.1', () => r()));
  try {
    const url = `127.0.0.1:${(ready.address() as { port: number }).port}`;
    assert.ok('health_path' in (VERBS as any).service_add.input, 'the tool schema has health_path');
    const r = await verb('service_add', { url, kind: 'video', label: 'Video', health_path: '/ready' });
    assert.equal(r.status, 'pending', JSON.stringify(r));
    assert.equal(r.probe.ok, true, JSON.stringify(r.probe));
    assert.ok(hits.some((h) => h.startsWith('GET /ready')), hits.join(', '));
    canvas.decide(r.approval_id, 'approve', null);
    await settle();
    const e = svc.list().find((s) => s.typed.endsWith(url))!;
    assert.ok(e, 'added on approval');
    assert.equal(e.health_path, '/ready');
    svc.remove(e.id);
  } finally {
    ready.close();
  }
});
