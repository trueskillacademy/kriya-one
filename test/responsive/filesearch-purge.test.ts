import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fakeEmbed } from '../../tools/file-search/test/fake-embed.mjs';
import { tmpDir } from '../harness.ts';
import { buildIndex, countRows, indexFile, seedEmbedding, signature, writeFileSearch } from './fixtures.ts';
import { genTree, makeHome, record, sampleHealth, startServer, until, type Server } from './harness.ts';

// "/healthz stays under 200 ms while a File search folder of 25k files is turned off" (0.4.13 audit A1: one 281 s
// block), and "a restart in the middle of that purge doesn't block either" (A2: the boot pass resumed it as a second
// 219 s block). Sizes: KRIYA_RESP_FILES files per folder (default 25,000; 3 chunks each).

const N = Number(process.env.KRIYA_RESP_FILES || 25_000);
const TREE = tmpDir('kriya-resp-purge-tree-');
const A = path.join(TREE, 'Docs');
const B = path.join(TREE, 'Outputs');
const TEMPLATE = path.join(TREE, 'template.sqlite');
let fake: Awaited<ReturnType<typeof fakeEmbed>>;
let server: Server | null = null;

before(async () => {
  fake = await fakeEmbed({ dims: 64 });
  const files = [...genTree(A, N), ...genTree(B, N, N)];
  buildIndex(TEMPLATE, files, { signature: signature(fake.url), dims: 64, root: (p) => (p.startsWith(B + path.sep) ? B : A) });
});
after(async () => {
  await server?.stop('SIGKILL');
  await fake.close();
});

/** A home whose File search has folders A and B (both picked, both in the index). */
function home() {
  const h = makeHome();
  seedEmbedding(h, fake.url);
  writeFileSearch(h, { v: 2, on: true, folders: { [A]: true, [B]: true } });
  fs.mkdirSync(path.dirname(indexFile(h)), { recursive: true, mode: 0o700 });
  fs.copyFileSync(TEMPLATE, indexFile(h));
  return h;
}
const env = { UPA_FILE_ROOTS: `${A}:${B}`, UPA_JOBS_BOOT_DELAY_MS: '3000' };

test(`turning off a folder of ${N} files: /healthz p99 < 100 ms and max < 200 ms all through the purge`, { timeout: 1_800_000 }, async () => {
  const h = home();
  server = await startServer(h, env);
  const s = server;
  assert.equal((await s.api('GET', '/api/one/files')).status, 200);
  const hz = sampleHealth(s.base);
  const t0 = Date.now();
  const r = await s.api('POST', '/api/one/files', { folders: { [B]: false } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until('the folder left the index', () => countRows(indexFile(h)).files === N, 1_500_000, 500);
  const ms = Date.now() - t0;
  const sum = await hz.stop();
  record('filesearch-purge', { files: N, chunks: N * 3, purgeMs: ms, postMs: Math.round(r.ms), health: sum });
  assert.equal(countRows(indexFile(h)).chunks, N * 3, 'only the folder turned off left');
  assert.ok(sum.max < 200, `healthz max ${sum.max} ms (${JSON.stringify(sum)})`);
  assert.ok(sum.p99 < 100, `healthz p99 ${sum.p99} ms`);
  if (sum.serverLagMaxMs !== null) assert.ok(sum.serverLagMaxMs < 200, `server lag max ${sum.serverLagMaxMs} ms`);
  await s.stop();
  server = null;
});

test('a restart in the middle of the purge: nothing heavy at boot, /healthz under 200 ms from the start, the purge finishes in batches', { timeout: 1_800_000 }, async () => {
  const h = home();
  server = await startServer(h, env);
  const r = await server.api('POST', '/api/one/files', { folders: { [B]: false } });
  assert.equal(r.status, 200);
  // Part of the folder gone, then the container dies (docker restart: SIGTERM, then SIGKILL).
  await until('the purge has started', () => countRows(indexFile(h)).files < 2 * N - Math.min(2000, N / 5), 600_000, 200);
  await server.stop('SIGKILL');
  const left = countRows(indexFile(h)).files;
  assert.ok(left > N, `the purge was interrupted (${left} files left)`);
  const t0 = Date.now();
  server = await startServer(h, env);
  const hz = sampleHealth(server.base);
  // Nothing resumes while the boot delay runs (UPA_JOBS_BOOT_DELAY_MS, 120 s in a real install).
  await new Promise((r2) => setTimeout(r2, 2000));
  const during = countRows(indexFile(h)).files;
  await until('the interrupted purge finished', () => countRows(indexFile(h)).files === N, 1_500_000, 500);
  const sum = await hz.stop();
  record('filesearch-restart-resume', { files: N, leftAtKill: left, untouchedDuringBootDelay: during === left, resumeMs: Date.now() - t0, health: sum });
  assert.equal(during, left, 'nothing was purged during the boot delay');
  assert.ok(sum.max < 200, `healthz max ${sum.max} ms (${JSON.stringify(sum)})`);
  assert.ok(sum.p99 < 100, `healthz p99 ${sum.p99} ms`);
  await server.stop();
  server = null;
});
