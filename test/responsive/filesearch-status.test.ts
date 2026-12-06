import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from '../harness.ts';
import { buildIndex, indexFile, seedEmbedding, signature, writeFileSearch } from './fixtures.ts';
import { makeHome, openFiles, record, sampleHealth, startServer, summarize, type Server } from './harness.ts';

// "Settings stays under 100 ms with a big index, and doesn't open the index while File search is off" (0.4.13 audit
// A3/A4: every Settings load counted the chunks without a vector by reading the whole index: 58 ms at 578 MB, minutes
// at 19 GB cold; and it opened the index even when File search was off). KRIYA_RESP_STATUS_FILES files × 3 chunks
// (default 100,000: 300k chunks), written straight into SQLite.

const N = Number(process.env.KRIYA_RESP_STATUS_FILES || 100_000);
const TREE = tmpDir('kriya-resp-status-');
const A = path.join(TREE, 'Docs');
const TEMPLATE = path.join(TREE, 'template.sqlite');
const URL_ = 'http://127.0.0.1:9'; // never called: nothing here indexes
let server: Server | null = null;

before(() => {
  fs.mkdirSync(A, { recursive: true });
  const files = Array.from({ length: N }, (_, i) => ({ path: path.join(A, `d${i % 100}`, `f${i}.md`), size: 4700, mtime: 1_700_000_000_000 + i }));
  buildIndex(TEMPLATE, files, { signature: signature(URL_), dims: 64, root: () => A });
});
after(async () => server?.stop('SIGKILL'));

async function loads(s: Server, n = 20) {
  const state: number[] = [];
  const files: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = await s.api('GET', '/api/one/state');
    assert.equal(a.status, 200);
    state.push(a.ms);
    const b = await s.api('GET', '/api/one/files');
    assert.equal(b.status, 200);
    files.push(b.ms);
  }
  const sum = (v: number[]) => summarize(v.map((ms) => ({ at: 0, ms, ok: true })));
  return { state: sum(state), files: sum(files) };
}

for (const on of [true, false]) {
  test(`Settings with a ${N * 3}-chunk index, File search ${on ? 'on' : 'off'}: each load under 100 ms${on ? '' : ', and the index is never opened'}`, { timeout: 600_000 }, async () => {
    const h = makeHome();
    seedEmbedding(h, URL_);
    writeFileSearch(h, { v: 2, on, folders: { [A]: true } });
    fs.mkdirSync(path.dirname(indexFile(h)), { recursive: true, mode: 0o700 });
    fs.copyFileSync(TEMPLATE, indexFile(h));
    server = await startServer(h, { UPA_FILE_ROOTS: A, UPA_JOBS_BOOT_DELAY_MS: '600000' });
    const hz = sampleHealth(server.base);
    await server.api('GET', '/api/one/state'); // sign in
    const r = await loads(server);
    const health = await hz.stop();
    const open = openFiles(server.proc.pid!, 'index.sqlite');
    record(`filesearch-status-${on ? 'on' : 'off'}`, { chunks: N * 3, mb: Math.round(fs.statSync(indexFile(h)).size / 1e6), state: r.state, files: r.files, health, indexOpen: open.length > 0 });
    assert.ok(r.state.max < 100, `GET /api/one/state max ${r.state.max} ms`);
    assert.ok(r.files.max < 100, `GET /api/one/files max ${r.files.max} ms`);
    if (!on) assert.deepEqual(open, [], 'File search is off: the index is not open');
    assert.ok(health.max < 200, `healthz max ${health.max} ms`);
    await server.stop();
    server = null;
  });
}
