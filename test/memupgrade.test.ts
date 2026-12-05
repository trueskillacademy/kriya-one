import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { vectorOf } from '../tools/file-search/test/fake-embed.mjs';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Upgrade from 0.4.11 (MEM1): the real server started on a 0.4.11 home (memory/ with facts, a chat of 2,500 messages
// over a week, no memory index, no chat archive, no memory log). The memory index is built in the background: the
// server answers at once and throughout, memory_search finds old chat by keyword right away (vectors pending), a kill
// in the middle loses nothing (the next start carries on, no chunk embedded twice), and no file of the user's is
// rewritten (memory/ and chat.jsonl byte for byte, MEMORY.md's mtime); the memory log only takes its baseline.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('kriya-memupgrade-');
const SERVICES = path.join(HOME, 'services.json');
const TOKEN = 'memupgrade-master-token';
const MEM = path.join(HOME, 'master', 'memory');
const CHAT = path.join(HOME, 'state', 'chat.jsonl');

// ---- the 0.4.11 home
fs.mkdirSync(MEM, { recursive: true });
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
fs.writeFileSync(path.join(MEM, 'MEMORY.md'), '# Memory index\n\n' + Array.from({ length: 20 }, (_, i) => `- [fact ${i}](fact-${i}.md)\n`).join(''));
for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(MEM, `fact-${i}.md`), `---\nname: fact-${i}\ndescription: fact ${i}\ntype: user\n---\n\nThe user's fact number ${i}: likes ${['tea', 'chess', 'cycling', 'jazz'][i % 4]}.\n`);
const T0 = Date.parse('2026-11-25T08:00:00Z');
const lines: string[] = [];
for (let i = 0; i < 2500; i++) {
  const ts = new Date(T0 + i * 4 * 60_000).toISOString();
  const text = i === 1234 ? 'The storage unit gate code is ZQX-4410.' : `${i % 2 ? 'Reply' : 'Message'} ${i} about ${['groceries', 'the garden', 'invoices', 'the trip'][i % 4]} and other things.`;
  lines.push(JSON.stringify({ id: `m${i}`, ts, role: i % 2 ? 'assistant' : 'user', text }));
}
fs.writeFileSync(CHAT, lines.join('\n') + '\n');
fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
const hashTree = () => Object.fromEntries([...fs.readdirSync(MEM).map((n) => path.join(MEM, n)), CHAT].map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
const before = hashTree();
const indexMtime = fs.statSync(path.join(MEM, 'MEMORY.md')).mtimeMs;

// ---- a slow embedding service (250 ms a call), counting the documents it embeds
let docInputs = 0;
const emb = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () =>
    setTimeout(() => {
      const input: string[] = JSON.parse(body).input;
      docInputs += input.filter((t) => t.startsWith('title: ')).length;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: input.map((t, index) => ({ index, embedding: vectorOf(t, 64) })) }));
    }, 250),
  );
});
await new Promise<void>((r) => emb.listen(0, '127.0.0.1', r));
fs.writeFileSync(SERVICES, JSON.stringify({ services: { emb: { kind: 'embedding', url: `http://127.0.0.1:${(emb.address() as any).port}`, model: 'embeddinggemma-2', default: true } } }));

const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
let server: ChildProcess | null = null;
after(() => (server?.kill('SIGKILL'), emb.close()));

async function start() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-memupgrade-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_SERVICES_FILE: SERVICES, UPA_MEMSEARCH_DELAY_MS: '200' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server!.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
}
const search = async (query: string) => {
  const r = await fetch(`${BASE}/api/agent/memory_search`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ query }) });
  return (await r.json()) as any;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('first start on a 0.4.11 home: indexed in the background, the server answers throughout, a kill loses nothing, nothing rewritten', { timeout: 240_000 }, async () => {
  const t0 = Date.now();
  await start();
  console.log(`server up in ${Date.now() - t0} ms`);
  // The server answers while the index is built (keyword first, then the vectors).
  const lat: number[] = [];
  let first: any = null;
  for (let i = 0; i < 20; i++) {
    const a = Date.now();
    const h = await fetch(`${BASE}/healthz`);
    assert.equal(h.status, 200);
    lat.push(Date.now() - a);
    if (!first && i === 10) first = await search('storage unit gate code');
    await sleep(100);
  }
  console.log(`healthz while indexing: max ${Math.max(...lat)} ms, median ${lat.sort((x, y) => x - y)[10]} ms`);
  assert.ok(Math.max(...lat) < 1500, `the server stayed responsive (${Math.max(...lat)} ms)`);
  // Keyword search over the old chat at once, while the vectors are still coming.
  assert.equal(first.results[0].file, 'chat (current conversation)');
  assert.match(first.results[0].snippet, /ZQX-4410/);
  assert.equal(first.results[0].date, '2026-11-28');
  assert.equal(first.index.vectors, 'pending');
  const embeddedBeforeKill = docInputs;
  assert.ok(embeddedBeforeKill > 0 && embeddedBeforeKill < 2520, `half way: ${embeddedBeforeKill} chunks embedded`);
  // Killed in the middle (no clean shutdown).
  server!.kill('SIGKILL');
  await new Promise((r) => server!.once('exit', r));

  // The next start carries on: the vectors that were pending only, then meaning search too.
  await start();
  let r: any;
  for (let i = 0; i < 200; i++) {
    r = await search('storage unit gate code');
    if (r.index.vectors === 'on') break;
    await sleep(500);
  }
  assert.equal(r.index.vectors, 'on', 'all vectors in');
  assert.match(r.results[0].snippet, /ZQX-4410/);
  assert.equal(r.results[0].match, 'both');
  const facts = await search('chess');
  assert.ok(facts.results.some((h: any) => h.kind === 'fact' && /fact-\d+\.md/.test(h.file)));
  // Every chunk embedded once across both runs (the facts and the chat; MEMORY.md is not indexed).
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(HOME, '.one', 'memory-search', 'index.sqlite'), { readOnly: true });
  const chunks = (db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as any).n;
  db.close();
  console.log(`chunks ${chunks}, embedded before the kill ${embeddedBeforeKill}, in all ${docInputs}`);
  assert.ok(chunks >= 2520, `${chunks} chunks`);
  assert.ok(docInputs <= chunks + 64, `nothing embedded twice beyond the one batch in flight at the kill (${docInputs} for ${chunks})`);

  // Nothing of the user's rewritten; the memory log only took its baseline.
  server!.kill('SIGKILL');
  await new Promise((r) => server!.once('exit', r));
  assert.deepEqual(hashTree(), before);
  assert.equal(fs.statSync(path.join(MEM, 'MEMORY.md')).mtimeMs, indexMtime);
  const log = path.join(HOME, 'state', 'memory-log', 'log.jsonl');
  assert.ok(!fs.existsSync(log) || fs.readFileSync(log, 'utf8').trim() === '', 'no change logged');
  assert.ok(fs.existsSync(path.join(HOME, 'state', 'memory-log', 'snapshot.json')));
  assert.ok(!fs.existsSync(path.join(HOME, 'state', 'chat-archive')) || !fs.readdirSync(path.join(HOME, 'state', 'chat-archive')).some((f) => f.endsWith('.md')), 'no archive until a compaction');
});
