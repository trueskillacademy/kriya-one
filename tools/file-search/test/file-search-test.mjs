// The file-search tool (lib/index.mjs, lib/chunk.mjs, lib/embed.mjs, lib/extract.mjs) against a fake embedding
// service (test/fake-embed.mjs) on a temp folder of 30 files: the index, search ranking the right file first, an
// incremental pass that re-embeds only a changed file, a deleted file leaving, EmbeddingGemma prefixes in auto for an
// embeddinggemma-2 model id (none for another), Matryoshka truncation, a symlink out of the root ignored, retries,
// no service → a clear error; then mcp.mjs over stdio with a fake upa: its verbs are listed and one runs.
//   node tools/file-search/test/file-search-test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { FileIndex } from '../lib/index.mjs';
import { chunkText } from '../lib/chunk.mjs';
import { embedder, endpoint, resolveStyle, shape } from '../lib/embed.mjs';
import { docxText, htmlText, kindOf } from '../lib/extract.mjs';
import { fakeEmbed } from './fake-embed.mjs';

const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'file-search-'));
const ROOT = path.join(TMP, 'shared');
const OUTSIDE = path.join(TMP, 'outside');
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const TOPICS = ['garden tomatoes compost', 'bicycle repair chain', 'tax return deduction', 'piano lesson scales', 'kitchen recipe soup', 'holiday flight booking', 'dentist appointment teeth', 'school report grades', 'car insurance renewal', 'electricity meter reading'];
function makeFolder() {
  fs.mkdirSync(path.join(ROOT, 'docs', 'notes'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'code'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, '.git'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'node_modules', 'x'), { recursive: true });
  fs.mkdirSync(OUTSIDE, { recursive: true });
  let n = 0;
  for (let i = 0; i < 24; i++) {
    const t = TOPICS[i % TOPICS.length];
    fs.writeFileSync(path.join(ROOT, 'docs', 'notes', `note-${i}.txt`), `Note ${i} about ${t}. ${t} again, with filler words like weather and day number ${i}.\n`);
    n++;
  }
  fs.writeFileSync(path.join(ROOT, 'docs', 'invoice-march.md'), '# Invoice\n\nInvoice from Acme Plumbing for March 2026.\n\n## Lines\n\nPipe fitting, labour. Total due 420 EUR.\n');
  fs.writeFileSync(path.join(ROOT, 'docs', 'contract.html'), '<html><head><style>.x{color:red}</style><script>var hidden="zebra"</script></head><body><h1>Lease contract</h1><p>The apartment lease renews every September &amp; the deposit is two months.</p></body></html>');
  fs.writeFileSync(path.join(ROOT, 'code', 'firewall.ts'), 'export function firewallFor(urls: string[]) {\n  // the firewall rules for the voice servers\n  return urls.map((u) => new URL(u).host);\n}\n');
  fs.writeFileSync(path.join(ROOT, 'docs', 'budget.csv'), 'month,item,amount\nMarch,groceries,300\nApril,groceries,280\n');
  fs.writeFileSync(path.join(ROOT, 'docs', 'settings.json'), '{"theme": "dark", "language": "malayalam"}');
  fs.writeFileSync(path.join(ROOT, 'docs', 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 1, 2, 3]));
  n += 5;
  // Not indexed: .git, node_modules, a binary with a text name, a symlink out of the root.
  fs.writeFileSync(path.join(ROOT, '.git', 'config.txt'), 'secret git stuff invoice march');
  fs.writeFileSync(path.join(ROOT, 'node_modules', 'x', 'readme.md'), 'invoice march module');
  fs.writeFileSync(path.join(ROOT, 'docs', 'binary.txt'), Buffer.from([0x61, 0, 0x62, 0, 0x63]));
  fs.writeFileSync(path.join(OUTSIDE, 'private-diary.txt'), 'my private diary about the volcano trip');
  fs.symlinkSync(path.join(OUTSIDE, 'private-diary.txt'), path.join(ROOT, 'docs', 'diary-link.txt'));
  fs.symlinkSync(OUTSIDE, path.join(ROOT, 'outside-dir'));
  n++; // binary.txt is walked (a .txt) but has no text
  return n;
}
const walked = makeFolder();

let fake;
let idx;
test('setup: a fake embedding service', async () => {
  fake = await fakeEmbed();
});
after(() => (idx?.close(), fake?.close()));

test('kinds, chunks, html and docx text, endpoints, prompt styles, shape', () => {
  assert.equal(kindOf('/a/b/README.md'), 'markdown');
  assert.equal(kindOf('/a/x.ts'), 'code');
  assert.equal(kindOf('/a/Dockerfile'), 'code');
  assert.equal(kindOf('/a/x.pdf'), 'pdf');
  assert.equal(kindOf('/a/x.docx'), 'docx');
  assert.equal(kindOf('/a/x.png'), null);
  assert.equal(htmlText('<p>a &amp; b</p><script>x()</script><style>p{}</style>'), 'a & b');
  assert.equal(docxText('<w:document><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:p><w:r><w:t>World &amp; co</w:t></w:r></w:p></w:document>'), 'Hello\nWorld & co');
  const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
  const cs = chunkText(long, 'text');
  assert.ok(cs.length >= 2 && cs.every((c) => c.text.length <= 1500), 'windows of at most 1,500 characters');
  assert.ok(cs[0].text.includes(cs[1].text.slice(0, 100)), 'with overlap: the second starts inside the first');
  const md = chunkText('intro\n# One\nfirst\n## Two\nsecond\n', 'markdown');
  assert.deepEqual(md.map((c) => [c.text.split('\n')[0], c.line]), [['intro', 1], ['# One', 2], ['## Two', 4]]);
  assert.equal(endpoint('http://h:11434'), 'http://h:11434/v1/embeddings');
  assert.equal(endpoint('http://h:8080/v1/'), 'http://h:8080/v1/embeddings');
  assert.equal(resolveStyle('auto', 'embeddinggemma-2'), 'embeddinggemma');
  assert.equal(resolveStyle('auto', 'google/embeddinggemma-2'), 'embeddinggemma');
  assert.equal(resolveStyle('auto', 'nomic-embed-text'), 'none');
  assert.equal(resolveStyle('none', 'embeddinggemma-2'), 'none');
  const v = shape([3, 4, 12], 2);
  assert.equal(v.length, 2);
  assert.ok(Math.abs(v[0] - 0.6) < 1e-6 && Math.abs(v[1] - 0.8) < 1e-6, 'truncated and normalised');
});

test('index the 30 files; search ranks the right file first for three queries', async () => {
  idx = new FileIndex({ db: path.join(TMP, 'state', 'index.sqlite'), roots: [ROOT], service: { url: fake.url, model: 'embeddinggemma-2' } });
  const s = await idx.pass();
  assert.equal(s.files, walked);
  assert.equal(s.embedded, walked);
  const st = idx.status();
  assert.equal(st.files, walked);
  assert.equal(st.dims, 768);
  assert.ok(st.chunks >= 30, `${st.chunks} chunks`);
  const paths = idx.db.prepare('SELECT path FROM files').all().map((r) => r.path);
  assert.ok(!paths.some((p) => /\.git|node_modules|diary|outside-dir|image\.png/.test(p)), `not indexed: ${paths.filter((p) => /\.git|node_modules|diary|outside/.test(p))}`);
  for (const [q, want] of [['invoice from March', 'invoice-march.md'], ['when does the apartment lease renew', 'contract.html'], ['firewall rules for voice servers', 'firewall.ts']]) {
    const hits = await idx.search(q, { k: 5 });
    assert.equal(path.basename(hits[0].path), want, `${q}: ${hits.map((h) => path.basename(h.path)).join(', ')}`);
    assert.ok(hits[0].snippet && hits[0].line >= 1 && hits[0].score > 0);
  }
  // The html's script and style are not in the text.
  assert.ok(!(await idx.search('zebra hidden')).some((h) => h.snippet.includes('zebra')));
  // kind and folder filters.
  assert.deepEqual((await idx.search('invoice', { kind: 'code' })).map((h) => path.basename(h.path)), ['firewall.ts']);
  assert.ok((await idx.search('tomatoes', { folder: path.join(ROOT, 'docs', 'notes') })).every((h) => h.path.includes('/notes/')));
});

test('nested roots (UPA_FILE_ROOTS=/shared:/shared/docs, as install.sh shares folders): each file walked once', async () => {
  const nested = new FileIndex({ db: path.join(TMP, 'state', 'nested.sqlite'), roots: [ROOT, path.join(ROOT, 'docs'), ROOT], service: null });
  const files = (await nested.walk()).map((f) => f.path);
  assert.equal(files.length, walked);
  assert.equal(new Set(files).size, files.length, 'no file twice');
  const only = new FileIndex({ db: path.join(TMP, 'state', 'nested2.sqlite'), roots: [path.join(ROOT, 'docs')], service: null });
  const own = await only.walk();
  assert.ok(own.length > 0 && own.every((f) => f.path.startsWith(path.join(ROOT, 'docs') + path.sep)), 'a root on its own is still walked');
});

test('EmbeddingGemma prefixes in auto for an embeddinggemma-2 model id', () => {
  assert.ok(fake.state.inputs.some((t) => t.startsWith('title: invoice-march.md | text: # Invoice')), 'documents: title: <file name> | text: …');
  assert.ok(fake.state.inputs.includes('task: search result | query: invoice from March'), 'queries: task: search result | query: …');
  assert.ok(fake.state.models.every((m) => m === 'embeddinggemma-2'));
  assert.ok(fake.state.inputs.every((t) => t.startsWith('title: ') || t.startsWith('task: ')));
});

test('incremental: only a changed file is embedded again; a deleted file leaves the index', async () => {
  const before = fake.state.inputs.length;
  const same = await idx.pass();
  assert.equal(same.embedded, 0);
  assert.equal(same.unchanged, walked);
  assert.equal(fake.state.inputs.length, before, 'nothing re-embedded');
  const f = path.join(ROOT, 'docs', 'notes', 'note-3.txt');
  fs.writeFileSync(f, 'Note 3 is now about a hot air balloon festival.');
  fs.utimesSync(f, new Date(), new Date(Date.now() + 5000));
  const changed = await idx.pass();
  assert.equal(changed.embedded, 1);
  assert.equal(fake.state.inputs.length - before, 1, 'one chunk embedded');
  assert.equal(path.basename((await idx.search('balloon festival'))[0].path), 'note-3.txt');
  fs.rmSync(path.join(ROOT, 'docs', 'invoice-march.md'));
  const gone = await idx.pass();
  assert.equal(gone.removed, 1);
  assert.ok(!(await idx.search('invoice from March', { k: 50 })).some((h) => h.path.endsWith('invoice-march.md')));
  assert.equal(idx.status().files, walked - 1);
});

test('a prompt style other than auto, then dims 128: a full reindex each time, vectors of 128', async () => {
  const before = fake.state.inputs.length;
  idx.configure({ promptStyle: 'none' });
  const s = await idx.pass();
  assert.equal(s.embedded, walked - 1, 'the style changed: everything again');
  assert.ok(fake.state.inputs.slice(before).every((t) => !t.startsWith('title: ')), 'no prefixes with none');
  idx.configure({ dims: 128 });
  await idx.pass();
  assert.equal(idx.status().dims, 128);
  const v = idx.db.prepare('SELECT vec FROM chunks LIMIT 1').get().vec;
  assert.equal(v.byteLength, 128 * 4);
  const hits = await idx.search('balloon festival');
  assert.ok(hits.length > 0);
  idx.configure({ dims: 'auto', promptStyle: 'auto' });
});

test('no embedding service: a clear error, for a pass and for a search', async () => {
  const none = new FileIndex({ db: path.join(TMP, 'state', 'none.sqlite'), roots: [ROOT], service: null });
  await assert.rejects(none.pass(), /No embedding service: add one in Settings → Models & services/);
  await assert.rejects(none.search('x'), /No embedding service/);
  none.close();
});

test('the service fails twice: retried with back-off; down for good: the pass stops with its message', async () => {
  const e = embedder({ url: fake.url, model: 'm', backoffMs: 10 });
  fake.state.fail = 2;
  const [v] = await e.embed(['hello world']);
  assert.ok(v.length === 768);
  fake.state.fail = 0;
  const down = new FileIndex({ db: path.join(TMP, 'state', 'down.sqlite'), roots: [ROOT], service: { url: 'http://127.0.0.1:9', model: 'm' } });
  down.embedder = embedder({ url: 'http://127.0.0.1:9', model: 'm', backoffMs: 5, retries: 1 });
  await assert.rejects(down.pass(), /not reachable/);
  assert.match(down.status().lastPass.error, /not reachable/);
  down.close();
  // A 400 isn't retried.
  const calls = fake.state.calls;
  fake.state.fail = 1;
  fake.state.status = 400;
  await assert.rejects(embedder({ url: fake.url, model: 'm', backoffMs: 5 }).embed(['x']), /answered 400/);
  assert.equal(fake.state.calls - calls, 1);
  fake.state.status = 500;
});

test('speed: brute-force cosine over 20,000 chunks of 768 dimensions', async () => {
  const big = new FileIndex({ db: path.join(TMP, 'state', 'big.sqlite'), roots: [], service: { url: fake.url, model: 'x' } });
  big.setMeta('signature', big.signature());
  big.setMeta('dims', 768);
  const ins = big.db.prepare('INSERT INTO chunks(path, ord, line, text, vec) VALUES(?, ?, ?, ?, ?)');
  const fin = big.db.prepare('INSERT INTO files(path, root, kind, mtime, size, chunks) VALUES(?, ?, ?, ?, ?, ?)');
  big.db.exec('BEGIN');
  const v = new Float32Array(768);
  for (let i = 0; i < 20000; i++) {
    for (let j = 0; j < 768; j++) v[j] = Math.sin(i * 7 + j);
    if (i % 4 === 0) fin.run(`/f/${i}`, '/f', 'text', 0, 0, 4);
    ins.run(`/f/${i - (i % 4)}`, i % 4, 1, `chunk ${i}`, new Uint8Array(v.buffer.slice(0)));
  }
  big.db.exec('COMMIT');
  big.vectors();
  const t0 = performance.now();
  const hits = await big.search('anything', { k: 8 });
  const ms = performance.now() - t0;
  console.log(`search over 20,000 chunks × 768: ${ms.toFixed(1)} ms (vectors in memory; includes one embedding call)`);
  assert.equal(hits.length, 8);
  assert.ok(ms < 2000);
  big.close();
});

test('mcp.mjs: lists file_search, file_index_status, file_reindex and proxies to the upa verbs', async () => {
  const calls = [];
  const upa = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      calls.push({ url: req.url, body: JSON.parse(b || '{}'), auth: req.headers.authorization });
      const verb = req.url.split('/').pop();
      const out = verb === 'file_search_query' ? { results: [{ path: '/shared/docs/invoice-march.md', score: 0.91, snippet: 'Invoice from Acme', line: 1 }] } : verb === 'file_search_status' ? { on: true, files: 3 } : { started: true };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    });
  });
  await new Promise((r) => upa.listen(0, '127.0.0.1', r));
  const SDK = process.env.UPA_NODE_MODULES || path.resolve(import.meta.dirname, '../../../node_modules');
  const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'mcp.mjs')], { env: { ...process.env, UPA_NODE_MODULES: SDK, UPA_API: `http://127.0.0.1:${upa.address().port}`, UPA_TOKEN: 'tok' }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const m = JSON.parse(line);
      waiting.get(m.id)?.(m);
    }
  });
  let id = 0;
  const rpc = (method, params) => new Promise((r) => { const n = ++id; waiting.set(n, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await rpc('tools/list', {});
  assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ['file_index_status', 'file_reindex', 'file_search']);
  const r = await rpc('tools/call', { name: 'file_search', arguments: { query: 'invoice from March', k: 3 } });
  assert.match(r.result.content[0].text, /invoice-march\.md/);
  assert.deepEqual(calls[0], { url: '/api/agent/file_search_query', body: { query: 'invoice from March', k: 3 }, auth: 'Bearer tok' });
  child.kill();
  upa.close();
});
