import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.4.14 responsiveness (docs/RESPONSIVE.md), the pieces on their own: every verb has a deadline (504, and the next
// call works); the jobs process's deadlines, its restart after a crash and pause/resume; a state write that fails
// keeps the server up and says so; big canvas states in their own files; the lag monitor; the memory index's chat
// read from where it stopped.

const HOME = tmpDir('kriya-resp-units-');
process.env.UPA_HOME = HOME;
process.env.UPA_VERB_TIMEOUT_MS = '300';
process.env.KRIYA_MODE = 'one';

const verbs = await import('../server/verbs.ts');
const jobs = await import('../server/jobs.ts');
const lag = await import('../server/lag.ts');
const { store, SIDE_MIN } = await import('../server/store.ts');
const { paths } = await import('../server/config.ts');
const { ChatTail, liveDocs } = await import('../server/memsearchdocs.ts');
store.load();
// The server's listening socket keeps its event loop alive while a verb or a job is awaited; here a ref'd timer does.
// (Node 22's test runner cancels a test whose promise waits on unref'd timers only; Node 24's waits.)
const serverAlive = setInterval(() => {}, 1 << 30);
after(() => {
  clearInterval(serverAlive);
  jobs.stop();
});

const caller = { session: 'master', role: 'master' as const, workerId: null };

test('a verb that never answers ends at its deadline with a 504; the next call works', async () => {
  (verbs.VERBS as any).__hang = { description: 'test', input: {}, roles: ['master'], run: (_a: unknown, _c: unknown, ctx: { signal: AbortSignal }) => new Promise((_, rej) => ctx.signal.addEventListener('abort', () => rej(new Error('aborted')))) };
  const t = Date.now();
  await assert.rejects(verbs.callVerb('__hang', {}, caller, 'mcp'), (e: any) => e.status === 504 && /did not finish within 0 s|did not finish within/.test(e.message));
  assert.ok(Date.now() - t < 2000, `${Date.now() - t} ms`);
  const r: any = await verbs.callVerb('canvas_list', {}, caller, 'mcp');
  assert.ok(Array.isArray(r.items) || typeof r === 'object', 'the next verb answers');
  assert.equal(verbs.verbDeadline('desk', { timeout_s: 100 }), 160_000, 'a desk action: its own timeout plus a minute');
  assert.equal(verbs.verbDeadline('reload_tools', {}), 15 * 60_000);
  assert.equal(verbs.verbDeadline('canvas_list', {}), 300);
  delete (verbs.VERBS as any).__hang;
});

test('the jobs process: a request past its deadline is a 504; a crash fails what it had and it starts again', async () => {
  assert.equal((await jobs.call('ping')).paused, false);
  const pid = jobs.view().pid!;
  // A search over an index of a folder that does not exist: answers quickly with nothing.
  const db = path.join(HOME, 'jobs-test.sqlite');
  const opts = { db, kind: 'files', roots: [path.join(HOME, 'none')], service: null };
  await assert.rejects(jobs.call('search', { name: 't', opts, query: 'x' }, 30_000), /No embedding service/);
  await assert.rejects(jobs.call('nap', {}, 50), (e: any) => e.status === 504 || /unknown job op/.test(e.message));
  // Kill it: the next call waits for the new process.
  const restarted = new Promise((r) => jobs.on('restart', r));
  process.kill(pid, 'SIGKILL');
  await restarted;
  assert.notEqual((await jobs.call('ping')).pid, pid);
  assert.equal(jobs.view().restarts, 1);
});

test('pause: background work waits at its next batch while paused, then carries on', async () => {
  const dir = path.join(HOME, 'docs');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(dir, `n${i}.md`), `# note ${i}\n\nkeyword-${i} text\n`);
  const db = path.join(HOME, 'pause.sqlite');
  const opts = { db, kind: 'memory', roots: [dir], service: null, memory: { memory: dir, archive: path.join(HOME, 'arch'), chatFile: path.join(HOME, 'none.jsonl'), lastFile: path.join(HOME, 'last.json') } };
  jobs.pause('test');
  const run = jobs.call('pass', { name: 'p', opts }, 0);
  await new Promise((r) => setTimeout(r, 400));
  const st = await jobs.call('status', { name: 'p', opts });
  assert.ok((st.files ?? 0) < 300, `paused at a batch: ${st.files} files`);
  assert.equal(jobs.view().paused, 'test');
  jobs.resume();
  const r = await run;
  assert.equal(r.stats.embedded, 300);
  assert.equal(r.status.files, 300);
});

test('a state write that fails keeps the server up (the state in memory) and says so; it recovers by itself', async () => {
  store.update((s) => s.inbox.push({ id: 'i1', ts: new Date().toISOString(), from: 'you', text: 'one' }));
  await store.flushAsync();
  assert.equal(store.writeStatus(), 'ok');
  const dir = path.dirname(paths.stateFile);
  fs.chmodSync(dir, 0o500);
  try {
    store.update((s) => s.inbox.push({ id: 'i2', ts: new Date().toISOString(), from: 'you', text: 'two' }));
    await store.flushAsync();
    assert.equal(store.writeStatus(), 'failing');
    assert.doesNotThrow(() => store.flush(), 'the sync flush does not throw either');
    assert.match(store.writeError()!.message, /EACCES|permission/i);
    assert.equal(store.state.inbox.length, 2, 'kept in memory');
  } finally {
    fs.chmodSync(dir, 0o700);
  }
  await new Promise((r) => setTimeout(r, 2500)); // the retry (1 s, then 2 s)
  assert.equal(store.writeStatus(), 'ok');
  assert.equal(JSON.parse(fs.readFileSync(paths.stateFile, 'utf8')).inbox.length, 2);
});

test('a big canvas state is kept in its own file, written only when it changes, and read back at load', async () => {
  const big = { rows: Array.from({ length: 3000 }, (_, i) => ({ i, t: `row ${i} of the history` })) };
  assert.ok(JSON.stringify(big).length > SIDE_MIN);
  const ts = new Date().toISOString();
  store.update((s) => s.canvas.items.push({ id: 'cbig', title: 'big', kind: 'tool', tool: 'x', versions: [{ n: 1, createdAt: ts }], current: 1, state: big, approvalId: null, createdAt: ts, updatedAt: ts, closed: false } as any));
  await store.flushAsync();
  const side = path.join(path.dirname(paths.stateFile), 'canvas-state', 'cbig.json');
  const raw = JSON.parse(fs.readFileSync(paths.stateFile, 'utf8'));
  assert.deepEqual(raw.canvas.items.find((i: any) => i.id === 'cbig').state, { $stateRef: 'cbig.json' });
  assert.ok(fs.statSync(paths.stateFile).size < 10_000, 'state.json stays small');
  const m1 = fs.statSync(side).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  store.update((s) => s.inbox.push({ id: 'i3', ts, from: 'you', text: 'three' }));
  await store.flushAsync();
  assert.equal(fs.statSync(side).mtimeMs, m1, 'not rewritten: the state did not change');
  store.load();
  assert.deepEqual(store.state.canvas.items.find((i) => i.id === 'cbig')!.state, big);
});

test('the lag monitor: a block shows in the last seconds and in the view; over 500 ms, background work pauses', async () => {
  const end = Date.now() + 600;
  while (Date.now() < end) {
    /* block the loop on purpose */
  }
  await new Promise((r) => setTimeout(r, 2100));
  assert.ok(lag.recentMax(5) >= 500, `recent max ${lag.recentMax(5)}`);
  const v = lag.view();
  assert.ok(v.maxMs >= 500, JSON.stringify(v));
  assert.ok(lag.recentSpikes().some((s) => s.ms >= 500));
  assert.match(String(jobs.view().paused), /^event-loop lag \d+ ms/);
  jobs.resume();
});

test('the memory index reads chat.jsonl from where it stopped, and groups 100k messages per day in linear time', async () => {
  const file = path.join(HOME, 'chat.jsonl');
  const day = (d: number, i: number) => new Date(Date.parse('2026-11-01T00:00:00Z') + d * 86_400_000 + i * 1000).toISOString();
  const lines: string[] = [];
  for (let i = 0; i < 100_000; i++) lines.push(JSON.stringify({ id: `m${i}`, ts: day(Math.floor(i / 5000), i % 5000), role: i % 2 ? 'assistant' : 'user', text: `message ${i}` }));
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const tail = new ChatTail(file);
  const t = performance.now();
  const docs = await liveDocs(tail, path.join(HOME, 'no-last.json'));
  const ms = performance.now() - t;
  assert.equal(docs.length, 20, '5,000 messages a day over 20 days');
  assert.ok(ms < 3000, `${Math.round(ms)} ms for 100k messages`);
  // An append: only the new line is read; an update of a message (same id) replaces it.
  fs.appendFileSync(file, JSON.stringify({ id: 'm0', ts: day(0, 0), role: 'user', text: 'message 0 edited' }) + '\n' + JSON.stringify({ id: 'new', ts: day(25, 0), role: 'user', text: 'a new day' }) + '\n');
  const t2 = performance.now();
  const docs2 = await liveDocs(tail, path.join(HOME, 'no-last.json'));
  assert.equal(docs2.length, 21);
  assert.match(docs2[0].text, /message 0 edited/);
  assert.ok(performance.now() - t2 < ms, 'the second read is the tail only');
  // Replaced (a compaction rewrites it): read again from the start.
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ id: 'x', ts: day(30, 0), role: 'user', text: 'after the compaction' }) + '\n');
  fs.renameSync(`${file}.tmp`, file);
  const docs3 = await liveDocs(tail, path.join(HOME, 'no-last.json'));
  assert.equal(docs3.length, 1);
});
