import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { agentServer, type AgentServer } from './fixtures.ts';
import { freePort, panelToken, tmpDir } from './harness.ts';

// CV3: "Recently closed": the last 20 closed canvas items, opened again at the version they had; never a deleted one.
describe('CV3: recently closed, the server', () => {
  const HOME = tmpDir('kriya-closed-');
  const TOKEN = 'closed-test-token';
  let server: AgentServer;
  let token = '';
  const item = (id: string, title: string, more: object = {}) => {
    const dir = path.join(HOME, 'canvas', id, 'v1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), `<h1>${title}</h1>`);
    return { id, title, kind: 'page', versions: [{ n: 1, createdAt: '2026-01-01T00:00:00.000Z', dir, entry: 'index.html' }], current: 1, state: {}, approvalId: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', closed: false, ...more };
  };
  const agent = async (verb: string, args: unknown = {}) => (await (await fetch(`${server.base}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })).json()) as any;
  const panel = async (at: string, { body, own = true }: { body?: unknown; own?: boolean } = {}) => {
    const r = await fetch(`${server.base}${at}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...(own ? { 'x-upa-panel': token } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const closed = async () => (await panel('/api/canvas/closed')).body.items as any[];
  const canvas = async () => (await panel('/api/state')).body.canvas;

  before(async () => {
    server = await agentServer({ home: HOME, port: await freePort(2), token: TOKEN, state: { canvas: { focus: null, items: [
      item('c-old', 'Closed long ago', { closed: true, updatedAt: '2026-02-01T00:00:00.000Z' }), // before CV3: no closedAt
      item('c-tool', 'A tool that is gone', { kind: 'tool', tool: 'not-installed', closed: true }),
      item('c-open', 'Open'),
    ] } } });
    token = await panelToken(server.base);
  });
  after(async () => void (await server?.stop()));

  test('what was closed is listed, the latest first; one from before is there too; an app that is gone is not', async () => {
    assert.deepEqual((await closed()).map((i) => i.title), ['Closed long ago']);
    const a = (await agent('canvas_show', { title: 'Plan', html: '<h1>one</h1>' })).item_id;
    await agent('canvas_show', { item_id: a, title: 'Plan', html: '<h1>two</h1>' });
    await panel(`/api/canvas/${a}/version`, { body: { n: 1 } });
    await panel(`/api/canvas/${a}/close`, { body: {} });
    const list = await closed();
    assert.deepEqual(list.map((i) => i.title), ['Plan', 'Closed long ago']);
    assert.deepEqual([list[0].id, list[0].current, list[0].versions, list[0].kind], [a, 1, 2, 'page']);
    assert.ok(Date.now() - Date.parse(list[0].closedAt) < 60_000);

    // Again open: at the version it had, in front, and off the list.
    const r = await panel(`/api/canvas/${a}/reopen`, { body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const now = await canvas();
    assert.equal(now.focus, a);
    const back = now.items.find((i: any) => i.id === a);
    assert.deepEqual([back.current, back.versions.length], [1, 2]);
    assert.deepEqual((await closed()).map((i) => i.title), ['Closed long ago']);
    assert.equal((await panel(`/api/canvas/${a}/reopen`, { body: {} })).status, 200, 'already open: only comes to the front');
  });

  test('"Close all temporary" fills it too; closing keeps the files', async () => {
    const t = (await agent('canvas_show', { title: 'A draft to throw away', html: '<p>x</p>', lifecycle: 'temporary' })).item_id;
    await panel('/api/canvas/close-temporary', { body: { ids: [t] } });
    assert.equal((await closed())[0].id, t);
    assert.ok(fs.existsSync(path.join(HOME, 'canvas', t, 'v1', 'index.html')));
  });

  test('at most the last 20; a deleted one never', async () => {
    const ids: string[] = [];
    for (let i = 1; i <= 22; i++) {
      const id = (await agent('canvas_show', { title: `Page ${i}`, html: `<p>${i}</p>`, focus: false })).item_id;
      ids.push(id);
      await panel(`/api/canvas/${id}/close`, { body: {} });
    }
    const list = await closed();
    assert.equal(list.length, 20);
    assert.equal(list[0].title, 'Page 22');
    assert.equal(list.at(-1).title, 'Page 3');
    const del = await panel(`/api/canvas/${ids[21]}/delete`, { body: { delete_files: false } });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const after = await closed();
    assert.equal(after[0].title, 'Page 21');
    assert.ok(!after.some((i) => i.id === ids[21]));
    assert.equal((await panel(`/api/canvas/${ids[21]}/reopen`, { body: {} })).status, 404);
  });

  test('only the panel itself, not a canvas page; an app that is gone does not open', async () => {
    assert.equal((await panel('/api/canvas/closed', { own: false })).status, 403);
    assert.equal((await panel('/api/canvas/c-old/reopen', { body: {}, own: false })).status, 403);
    assert.equal((await panel('/api/canvas/c-old/reopen')).status, 405);
    assert.equal((await panel('/api/canvas/c-tool/reopen', { body: {} })).status, 404);
  });

  test('someone a canvas item was shown to can neither list nor open again what was closed', async () => {
    const shown = tmpDir('kriya-closed-shown-');
    const s = await agentServer({ home: shown, port: await freePort(2), token: TOKEN, env: { UPA_PASSWORD: 'owner-only' }, state: { canvas: { focus: null, items: [{ ...item('c-old', 'Closed long ago', { closed: true }) }] } } });
    try {
      const at = async (to: string, headers: Record<string, string>, method = 'GET') => (await fetch(`${s.base}${to}`, { method, headers: { 'content-type': 'application/json', ...headers }, redirect: 'manual', ...(method === 'POST' ? { body: '{}' } : {}) })).status;
      const own = await fetch(`${s.base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=owner-only' });
      const cookie = own.headers.get('set-cookie')!.split(';')[0]!;
      const mine = await panelToken(s.base, cookie);
      assert.equal(await at('/api/canvas/closed', { cookie, 'x-upa-panel': mine }), 200, 'the owner can');
      // Not signed in, signed in as nobody, with the owner's page token but no sign-in, or the sign-in but not the panel.
      for (const headers of [{}, { cookie: 'x=1' }, { 'x-upa-panel': mine }, { cookie: cookie.replace(/=.*/, '=0000') , 'x-upa-panel': mine }, { cookie }] as Record<string, string>[]) {
        for (const [to, method] of [['/api/canvas/closed', 'GET'], ['/api/canvas/c-old/reopen', 'POST']] as const) assert.ok([401, 403].includes(await at(to, headers, method)), `${to} ${JSON.stringify(Object.keys(headers))}`);
      }
      const kept = JSON.parse(fs.readFileSync(path.join(shown, 'state', 'state.json'), 'utf8')).canvas.items[0];
      assert.equal(kept.closed, true, 'still closed');
    } finally {
      await s.stop();
    }
  });
});
