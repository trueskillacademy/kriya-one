import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { fakeEmbed } from '../../tools/file-search/test/fake-embed.mjs';
import { tmpDir } from '../harness.ts';
import { indexFile, seedEmbedding, writeFileSearch } from './fixtures.ts';
import { genTree, makeHome, record, sampleHealth, startServer, until, type Server } from './harness.ts';

// "Indexing 50k files leaves the server's main thread free": a first pass over KRIYA_RESP_INDEX_FILES markdown files
// (default 50,000; ~150k chunks; a fake embedder that answers at once), with /healthz sampled all through it. 0.4.13
// walked the tree in one sync block (257–322 ms at 50k) and indexed in the server's own thread.

const N = Number(process.env.KRIYA_RESP_INDEX_FILES || 50_000);
const TREE = tmpDir('kriya-resp-index-tree-');
const A = path.join(TREE, 'Docs');
let fake: Awaited<ReturnType<typeof fakeEmbed>>;
let server: Server | null = null;

before(async () => {
  fake = await fakeEmbed({ dims: 64 });
  genTree(A, N);
});
after(async () => {
  await server?.stop('SIGKILL');
  await fake.close();
});

function progress(db: string) {
  try {
    const d = new DatabaseSync(db, { readOnly: true });
    try {
      const files = (d.prepare('SELECT COUNT(*) AS n FROM files').get() as any).n as number;
      const pending = (d.prepare('SELECT COUNT(*) AS n FROM chunks WHERE vec IS NULL').get() as any).n as number;
      return { files, pending };
    } finally {
      d.close();
    }
  } catch {
    return { files: 0, pending: -1 };
  }
}

test(`a first pass over ${N} files: /healthz max < 200 ms and the server's lag under 100 ms`, { timeout: 2_400_000 }, async () => {
  const h = makeHome();
  seedEmbedding(h, fake.url);
  writeFileSearch(h, { v: 2, on: true, folders: { [A]: true } });
  server = await startServer(h, { UPA_FILE_ROOTS: A, UPA_JOBS_BOOT_DELAY_MS: '600000' });
  const s = server;
  const hz = sampleHealth(s.base);
  const t0 = Date.now();
  const r = await s.api('POST', '/api/one/files/reindex', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  hz.resetLag();
  await until('every file indexed and embedded', () => {
    const p = progress(indexFile(h));
    return p.files === N && p.pending === 0;
  }, 2_000_000, 1000);
  const ms = Date.now() - t0;
  const sum = await hz.stop();
  record('filesearch-index', { files: N, passMs: ms, health: sum });
  assert.ok(sum.max < 200, `healthz max ${sum.max} ms (${JSON.stringify(sum)})`);
  assert.ok(sum.p99 < 100, `healthz p99 ${sum.p99} ms`);
  assert.notEqual(sum.serverLagMaxMs, null, '/healthz reports the event-loop lag');
  assert.ok(sum.serverLagMaxMs! < 100, `server lag max ${sum.serverLagMaxMs} ms`);
  await s.stop();
  server = null;
});
