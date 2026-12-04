import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// EN1: Pi and Qwen Code as open-source engine harnesses (server/ossengines.ts with piproto.ts / qwenproto.ts), in
// process on a temp home: their harness tiles (licence, link, pinned version, size), engine ids `pi·<model>` and
// `qwen·<model>`, status before and after the download, the environment a worker gets (its own config dir, the key in
// env only), the host-worker resolver, worker defaults per kind, and Test through a stand-in CLI that prints a real
// run's events.

const HOME = tmpDir('kriya-oss-pq-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
process.env.UPA_ENGINE_INSTALL = '0';
const BIN = path.join(HOME, 'bin');
fs.mkdirSync(BIN, { recursive: true });
process.env.UPA_PI_BIN = path.join(BIN, 'pi');
process.env.UPA_QWEN_BIN = path.join(BIN, 'qwen');
const svc = await import('../server/oneservices.ts');
const oss = await import('../server/ossengines.ts');
const reg = await import('../server/engineregistry.ts');
const { config } = await import('../server/config.ts');
config.mode = 'one';

const files = new Map<string, unknown>();
const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };
svc.init({ ...store, healthMs: 0 });
oss.init(store);
reg.init({ ...store, models: () => [] });

const s = http.createServer(async (req, res) => {
  for await (const _ of req);
  const send = (status: number, j: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(j));
  if (req.url === '/v1/models') return send(200, { object: 'list', data: [{ id: 'Inkling-2-Mini', context_length: 262144 }] });
  if (req.url === '/v1/chat/completions') return send(200, { object: 'chat.completion', choices: [{ message: { content: 'pong' } }] });
  send(404, { detail: 'Not Found' });
});
await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
after(() => {
  s.close();
  svc.stop();
});
const url = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
let inkling = '';

test('the harness tiles: Pi (MIT) and Qwen Code (Apache-2.0), pinned, sized, not installed yet', async () => {
  const p = await svc.probe(url, 'llm');
  inkling = svc.upsert({ url: p.url, kind: 'llm', label: 'Inkling 2 Mini', model: 'Inkling-2-Mini', token: 'sk-secret-key' }, 'user', svc.foundOf(p)).id;
  const v = oss.view();
  assert.deepEqual(v.harnesses.map((h) => h.id), ['claude', 'codex', 'opencode', 'pi', 'qwen']);
  const pi = v.harnesses.find((h) => h.id === 'pi')!;
  assert.deepEqual([pi.label, pi.licence, pi.link, pi.want, pi.ready, pi.assistant], ['Pi', 'MIT', 'https://github.com/earendil-works/pi', '1.8.0', false, false]);
  assert.match(pi.src, /@earendil-works\/pi-coding-agent 1\.8\.0/);
  assert.ok(pi.size!.downloadMb > 0 && pi.size!.installedMb > 0);
  const q = v.harnesses.find((h) => h.id === 'qwen')!;
  assert.deepEqual([q.label, q.licence, q.link, q.want], ['Qwen Code', 'Apache-2.0', 'https://github.com/QwenLM/qwen-code', '0.29.4']);
  assert.deepEqual(q.knobs, ['temperature']);
});

test('engines pi·<model> and qwen·<model>: workers only, harness missing until downloaded, then ready', () => {
  const a = oss.create({ harness: 'pi', model: inkling, temperature: 0.2, reasoning: 'high' });
  const b = oss.create({ harness: 'qwen', model: inkling });
  assert.equal(a.id, 'pi·inkling-2-mini');
  assert.equal(b.id, 'qwen·inkling-2-mini');
  assert.equal(oss.labelOf(a), 'Pi · Inkling 2 Mini');
  assert.equal(oss.labelOf(b), 'Qwen Code · Inkling 2 Mini');
  assert.equal(oss.engineView(a).knobs, 'temperature 0.2 · reasoning high');
  assert.equal(oss.engineView(a).assistantOk, false);
  assert.equal(oss.statusOf(a).state, 'harness-missing');
  assert.match(oss.statusOf(b).why!, /Qwen Code isn’t installed here yet/);
  fs.writeFileSync(path.join(BIN, 'pi'), '#!/bin/sh\necho 1.8.0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(BIN, 'qwen'), '#!/bin/sh\necho 0.29.4\n', { mode: 0o755 });
  assert.equal(oss.statusOf(a).state, 'ready');
  assert.equal(oss.statusOf(b).state, 'ready');
  assert.throws(() => oss.create({ harness: 'pi', model: inkling, temperature: 5, name: 'x' }), /Temperature/);
});

test('the environment a worker gets: its own config dir, the key in env only; host workers resolve them', () => {
  const pe = oss.harnessEnv('pi·inkling-2-mini', '/state/w-1');
  assert.deepEqual([pe.PI_CODING_AGENT_DIR, pe.KRIYA_ENGINE_KEY, pe.PI_OFFLINE], ['/state/w-1/pi', 'sk-secret-key', '1']);
  const qe = oss.harnessEnv('qwen·inkling-2-mini', '/state/w-1');
  assert.deepEqual([qe.QWEN_HOME, qe.OPENAI_API_KEY, qe.QWEN_USAGE_STATISTICS_ENABLED], ['/state/w-1/qwen', 'sk-secret-key', 'false']);
  const h = oss.hostEngine('qwen·inkling-2-mini')!;
  assert.deepEqual([h.harness, h.endpoint.api, h.endpoint.model], ['qwen', 'openai', 'Inkling-2-Mini']);
  assert.match(h.endpoint.url, /\/v1$/);
  assert.equal(oss.hostEngine('Pi · Inkling 2 Mini')!.harness, 'pi');
  // A default per kind of task may be a Pi or Qwen Code engine.
  reg.setSettings({ workerDefaults: { coding: { engine: 'pi·inkling-2-mini', model: '' }, mechanical: { engine: 'qwen·inkling-2-mini', model: '' } } });
  assert.equal(reg.settings().workerDefaults.coding!.engine, 'pi·inkling-2-mini');
  const md = reg.enginesSection({ id: 'claude', label: 'Claude Code', model: '' });
  assert.match(md, /\*\*Qwen Code · Inkling 2 Mini\*\* \(`engine: "qwen·inkling-2-mini"`\): ready/);
});

test('Test: the harness runs the tiny prompt headless (stand-ins printing a real run), files in its own dir, no key in them', async () => {
  const fx = (n: string) => path.join(import.meta.dirname, 'fixtures', n);
  const seen = path.join(HOME, 'seen');
  // The stand-in records its argv and the config it was given, then prints a real run's events.
  fs.writeFileSync(path.join(BIN, 'pi'), `#!/bin/sh\necho "$@" > ${seen}-pi.args\ncat "$PI_CODING_AGENT_DIR/models.json" > ${seen}-pi.models\ncat ${fx('pi-run.jsonl')}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(BIN, 'qwen'), `#!/bin/sh\necho "$@" > ${seen}-qwen.args\necho "$OPENAI_API_KEY" > ${seen}-qwen.key\ncat "$QWEN_HOME/settings.json" > ${seen}-qwen.settings\ncat ${fx('qwen-run.jsonl')}\n`, { mode: 0o755 });
  const t = await oss.testEngine('pi·inkling-2-mini');
  assert.equal(t!.ok, true, t!.text);
  assert.match(t!.text, /^Pi · Inkling 2 Mini answered/);
  assert.ok(t!.tokens!.input_tokens > 0);
  assert.match(fs.readFileSync(`${seen}-pi.args`, 'utf8'), /--mode json --model kriya\/Inkling-2-Mini -na --thinking high/);
  const models = fs.readFileSync(`${seen}-pi.models`, 'utf8');
  assert.match(models, /"apiKey": "\$KRIYA_ENGINE_KEY"/);
  assert.ok(!models.includes('sk-secret-key'));
  const q = await oss.testEngine('qwen·inkling-2-mini');
  assert.equal(q!.ok, true, q!.text);
  assert.match(fs.readFileSync(`${seen}-qwen.args`, 'utf8'), /--auth-type openai --openai-base-url http:\/\/127\.0\.0\.1:\d+\/v1 -m Inkling-2-Mini -o stream-json --approval-mode yolo/);
  assert.equal(fs.readFileSync(`${seen}-qwen.key`, 'utf8').trim(), 'sk-secret-key');
  assert.ok(!fs.readFileSync(`${seen}-qwen.settings`, 'utf8').includes('sk-secret-key'));
  // A failing run: its error, not "ok".
  fs.writeFileSync(path.join(BIN, 'qwen'), `#!/bin/sh\ncat ${fx('qwen-error-run.jsonl')}\nexit 1\n`, { mode: 0o755 });
  const bad = await oss.testEngine('qwen·inkling-2-mini');
  assert.equal(bad!.ok, false);
  assert.match(bad!.text, /^Qwen Code: \[API Error: Connection error/);
});
