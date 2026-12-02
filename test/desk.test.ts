import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { agentPorts, freePort, panelToken, tmpDir } from './harness.ts';

// The `desk` verb (server/desk.ts) against the real server, with a fake UPA Desk panel: an event stream opened with
// ?desk=1 that answers desk-action events on POST /api/desk/result, as web/desk.js does.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-desk-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'desk-master-token';
let server: ChildProcess;

const agent = async (verb: string, args: unknown = {}) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const ui = async (p: string, body: unknown, tab?: string) => {
  // As the panel: its token (server/panelauth.ts) decides approvals.
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': await panelToken(BASE), ...(tab ? { 'x-upa-origin': tab } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};

type Answer = (e: any) => unknown | Promise<unknown>;
/** A panel's event stream; with desk, it answers desk actions with `answer` (null: never answers). */
function panel(tab: string, desk: boolean, answer: Answer | null = () => ({ ok: true })) {
  const ac = new AbortController();
  const seen: any[] = [];
  const ready = (async () => {
    const r = await fetch(`${BASE}/api/events?tab=${tab}${desk ? '&desk=1' : ''}`, { signal: ac.signal });
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const line = chunk.split('\n').find((l) => l.startsWith('data: '));
            if (!line) continue;
            const e = JSON.parse(line.slice(6));
            if (e.type !== 'desk-action') continue;
            seen.push(e);
            if (answer) {
              const res = await answer(e);
              if (res) await ui('/api/desk/result', { id: e.id, ...(res as object) }, tab);
            }
          }
        }
      } catch {}
    })();
  })();
  return { ready, seen, close: () => ac.abort() };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-desk-${PORT}`, UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-desk-${PORT}`, 'kill-server']);
});

test('the verb is in the master\'s MCP list with the compact description', async () => {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  const desk = (await c.listTools()).tools.find((t) => t.name === 'desk');
  await c.close();
  assert.ok(desk);
  assert.deepEqual(Object.keys((desk.inputSchema as any).properties).sort(), ['action', 'approval_id', 'args', 'timeout_s']);
  assert.ok((desk.inputSchema as any).properties.action.enum.includes('screen.shot'));
  assert.match(desk.description!, /^Control the UPA Desk PC: audio, media, screen, screenshot, apps\/URLs, bluetooth, status, DND, clipboard, timers, lock, pause\/resume; restart\/shutdown need an approval/);
});

test('no desk panel: a clear error, even with a plain panel open', async () => {
  const plain = panel('plainA', false);
  await plain.ready;
  await sleep(100);
  const r = await agent('desk', { action: 'audio.get' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'no UPA Desk panel is connected');
  assert.equal(plain.seen.length, 0);
  plain.close();
});

test('unknown actions are refused before anything is sent', async () => {
  const d = panel('deskU', true);
  await d.ready;
  await sleep(100);
  const r = await agent('desk', { action: 'shell.run', args: { cmd: 'rm -rf /' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /action/);
  assert.equal(d.seen.length, 0);
  d.close();
});

test('success: routed to the desk panel only, the result comes back; the most recently active desk panel wins', async () => {
  const plain = panel('plainB', false);
  const a = panel('deskA', true, (e) => ({ ok: true, result: { level: 40, tab: 'A', args: e.args } }));
  await Promise.all([plain.ready, a.ready]);
  await sleep(50);
  const b = panel('deskB', true, () => ({ ok: true, result: { level: 40, tab: 'B' } }));
  await b.ready;
  await sleep(100);
  // Newest connection first.
  let r = await agent('desk', { action: 'audio.set', args: { level: 40 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ok: true, action: 'audio.set', result: { level: 40, tab: 'B' } });
  assert.equal(b.seen[0].action, 'audio.set');
  assert.deepEqual(b.seen[0].args, { level: 40 });
  // Desk A does something (any POST from the tab): it is the one used now.
  await ui('/api/desk/result', { id: 'nothing' }, 'deskA');
  r = await agent('desk', { action: 'audio.get' });
  assert.equal(r.body.result.tab, 'A');
  assert.equal(plain.seen.length, 0);
  plain.close(), a.close(), b.close();
  await sleep(100);
});

test('the desk answers with an error; another tab cannot answer for it', async () => {
  const d = panel('deskE', true, () => ({ ok: false, error: 'ddcutil: no DDC display' }));
  await d.ready;
  await sleep(100);
  const r = await agent('desk', { action: 'screen.brightness', args: { level: 50 } });
  assert.deepEqual(r.body, { ok: false, action: 'screen.brightness', error: 'ddcutil: no DDC display' });
  d.close();
  const silent = panel('deskS', true, null);
  await silent.ready;
  await sleep(100);
  const p = agent('desk', { action: 'audio.get', timeout_s: 2 });
  await sleep(300);
  const forged = await ui('/api/desk/result', { id: silent.seen[0].id, ok: true }, 'otherTab');
  assert.equal(forged.status, 403);
  await p;
  silent.close();
});

test('timeout: the desk does not answer', async () => {
  const d = panel('deskT', true, null);
  await d.ready;
  await sleep(100);
  const t0 = Date.now();
  const r = await agent('desk', { action: 'sys.status', timeout_s: 1 });
  assert.equal(r.status, 504);
  assert.match(r.body.error, /did not answer sys\.status within 1 s/);
  assert.ok(Date.now() - t0 < 3000);
  // A late answer is refused.
  assert.equal((await ui('/api/desk/result', { id: d.seen[0].id, ok: true }, 'deskT')).status, 404);
  d.close();
});

test('a screenshot is saved to uploads; only its path and size come back', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const d = panel('deskF', true, () => ({ ok: true, result: { w: 1920, h: 1080 }, file: { name: 'shot.png', base64: png.toString('base64') } }));
  await d.ready;
  await sleep(100);
  const r = await agent('desk', { action: 'screen.shot' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.file.bytes, png.length);
  assert.match(r.body.file.path, new RegExp(`^${path.join(HOME, 'uploads').replace(/[/\\]/g, '\\$&')}/desk-screen\\.shot-[\\dT-]+Z\\.png$`));
  assert.deepEqual(fs.readFileSync(r.body.file.path), png);
  assert.ok(!JSON.stringify(r.body).includes(png.toString('base64')));
  d.close();
});

test('long results are trimmed to about 1.5 KB', async () => {
  const d = panel('deskL', true, () => ({ ok: true, result: { devices: Array.from({ length: 400 }, (_, i) => `Device number ${i}`) } }));
  await d.ready;
  await sleep(100);
  const r = await agent('desk', { action: 'bt.list' });
  assert.equal(typeof r.body.result, 'string');
  assert.ok(r.body.result.length < 1600, String(r.body.result.length));
  assert.match(r.body.result, /more characters trimmed\)$/);
  assert.ok(JSON.stringify(r.body).length < 1800);
  d.close();
});

test('restart / shutdown: ask for an approval first; only an APPROVED one for exactly that action, once', async () => {
  const d = panel('deskP', true, (e) => ({ ok: true, result: `${e.action} scheduled` }));
  await d.ready;
  await sleep(100);
  const asked = await agent('desk', { action: 'power.restart' });
  assert.equal(asked.status, 200);
  assert.equal(asked.body.status, 'pending');
  assert.match(asked.body.note, /End your turn/);
  const id = asked.body.approval_id;
  assert.equal(d.seen.length, 0);
  // Still pending.
  let r = await agent('desk', { action: 'power.restart', approval_id: id });
  assert.match(r.body.error, /still pending/);
  // Not some other approval (a canvas one), not for the other power action.
  const other = (await agent('request_approval', { title: 'Publish the post' })).body.approval_id;
  await ui(`/api/approvals/${other}`, { decision: 'approve' });
  r = await agent('desk', { action: 'power.restart', approval_id: other });
  assert.match(r.body.error, /not for desk action power\.restart/);
  const dec = await ui(`/api/approvals/${id}`, { decision: 'approve' });
  assert.equal(dec.status, 200, JSON.stringify(dec.body));
  r = await agent('desk', { action: 'power.shutdown', approval_id: id });
  assert.match(r.body.error, /not for desk action power\.shutdown/);
  assert.equal(d.seen.length, 0);
  r = await agent('desk', { action: 'power.restart', approval_id: id });
  assert.deepEqual(r.body, { ok: true, action: 'power.restart', result: 'power.restart scheduled' });
  assert.equal(d.seen.length, 1);
  // Used once.
  r = await agent('desk', { action: 'power.restart', approval_id: id });
  assert.match(r.body.error, /already used/);
  // Changes requested: refused.
  const asked2 = (await agent('desk', { action: 'power.shutdown' })).body.approval_id;
  await ui(`/api/approvals/${asked2}`, { decision: 'changes', comment: 'not now' });
  r = await agent('desk', { action: 'power.shutdown', approval_id: asked2 });
  assert.match(r.body.error, /changes.*not now/);
  assert.equal(d.seen.length, 1);
  d.close();
});
