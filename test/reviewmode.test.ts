import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { agentServer, type AgentServer } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';

// Review mode on the server: the review_mode verb (REST and MCP), the panels' POST /api/review-mode, the state in
// GET /api/state and in the canvas event on the stream, and canvas_show while it is on.

const HOME = tmpDir('upa-review-mode-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'review-mode-token';
let server: AgentServer;

const agent = async (verb: string, args: unknown = {}) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const ui = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * The panel's event stream, collected. Subscribed once this resolves: the server sends the response's head and adds
 * the stream to its listeners in one go (server/http.ts, /api/events), and fetch() resolves on that head. What the
 * server sends from then on is in `events`.
 */
async function stream() {
  const ac = new AbortController();
  const r = await fetch(`${BASE}/api/events`, { signal: ac.signal });
  const events: any[] = [];
  (async () => {
    const dec = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of r.body as any) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = block.split('\n').find((l) => l.startsWith('data: '));
          if (data) events.push(JSON.parse(data.slice(6)));
        }
      }
    } catch {
      /* aborted */
    }
  })();
  return { events, close: () => ac.abort() };
}

before(async () => {
  server = await agentServer({ home: HOME, port: PORT, token: TOKEN });
});

after(async () => {
  await server?.stop();
});

test('review_mode: needs something on the canvas, turns on and off for every panel, focuses item_id', async () => {
  assert.deepEqual((await ui('/api/state')).body.canvas.review, { on: false, seq: 0, by: null, at: null });
  const empty = await agent('review_mode', { on: true });
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /nothing on the canvas/);
  assert.equal((await agent('review_mode', {})).status, 400, 'on is required');

  const a = (await agent('canvas_show', { title: 'Draft A', markdown: '# A' })).body.item_id;
  const b = (await agent('canvas_show', { title: 'Draft B', markdown: '# B' })).body.item_id;
  const es = await stream();

  const on = await agent('review_mode', { on: true });
  assert.equal(on.status, 200);
  assert.deepEqual(on.body, { review_mode: true, item_id: b, title: 'Draft B', version: 1 });
  const ev = await until('the canvas event with review on', () => es.events.find((e) => e.type === 'canvas' && e.review?.on));
  assert.equal(ev.review.by, 'agent');
  assert.equal(ev.focus, b);
  const s1 = (await ui('/api/state')).body.canvas;
  assert.equal(s1.review.on, true);
  assert.equal(s1.review.seq, 1);

  // item_id: that item is focused and reviewed.
  const toA = await agent('review_mode', { on: true, item_id: a });
  assert.equal(toA.body.item_id, a);
  await until('focus on A', () => es.events.find((e) => e.type === 'canvas' && e.focus === a && e.review.seq === 2));

  // canvas_show while it's on: a focused item is the one under review (the panel follows the focus).
  const v2 = await agent('canvas_show', { title: 'Draft A', item_id: a, markdown: '# A v2' });
  assert.equal(v2.body.review_mode, true);
  assert.equal(v2.body.version, 2);
  const c = (await agent('canvas_show', { title: 'Draft C', markdown: '# C' })).body;
  assert.equal(c.review_mode, true);
  assert.equal((await ui('/api/state')).body.canvas.focus, c.item_id);
  const bg = (await agent('canvas_show', { title: 'Background', markdown: '# bg', focus: false })).body;
  assert.equal(bg.review_mode, undefined, 'an unfocused item is not under review');

  assert.equal((await agent('review_mode', { on: true, item_id: 'nope' })).status, 400);
  await agent('canvas_close', { item_id: bg.item_id });
  assert.match((await agent('review_mode', { on: true, item_id: bg.item_id })).body.error, /closed/);

  // From a panel: the same state, by the user.
  const off = await ui('/api/review-mode', { on: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.review_mode, false);
  const offEv = await until('the canvas event with review off', () => es.events.findLast((e) => e.type === 'canvas' && e.review && !e.review.on));
  assert.equal(offEv.review.by, 'user');
  assert.equal((await ui('/api/review-mode', { on: 'yes' })).status, 400);
  es.close();

  // Kept in the state file (a restart keeps it).
  await ui('/api/review-mode', { on: true });
  // (The server saves a moment after a change, the whole file renamed into place: a read never sees half of it.)
  await until('state.json saved', () => JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')).canvas?.review?.on === true || undefined);
});

test('review_mode is a master MCP tool with a description', async () => {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  const t = (await c.listTools()).tools.find((x) => x.name === 'review_mode');
  assert.ok(t, 'listed');
  assert.match(t.description ?? '', /Review mode/);
  assert.deepEqual(Object.keys((t.inputSchema as any).properties).sort(), ['item_id', 'on']);
  const r: any = await c.callTool({ name: 'review_mode', arguments: { on: false } });
  assert.equal(JSON.parse(r.content[0].text).review_mode, false);
  assert.equal((await ui('/api/state')).body.canvas.review.on, false);
  await c.close();
  // CLAUDE.md tells the master about it.
  assert.match(fs.readFileSync(path.join(HOME, 'master', 'CLAUDE.md'), 'utf8'), /review_mode\(\{on, item_id\?\}\)/);
});
