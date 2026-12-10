import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { classifyCanvasLifecycle, isCanvasLifecycle, resolveItemLifecycle } from '../server/canvaslifecycle.ts';
import { agentServer, type AgentServer } from './fixtures.ts';
import { freePort, panelToken, tmpDir } from './harness.ts';

// CV2: unit tests for the pure canvas lifecycle classifier + legacy resolver, plus live server API & MCP verb tests
// (canvas_show explicit/auto lifecycle, canvas_list fields, sticky user override across v2 updates, strict validation,
// SSE broadcast, and non-destructive close-temporary).

describe('CV2: pure classifier & legacy resolver', () => {
  test('isCanvasLifecycle validates only temporary | permanent | undecided', () => {
    assert.equal(isCanvasLifecycle('temporary'), true);
    assert.equal(isCanvasLifecycle('permanent'), true);
    assert.equal(isCanvasLifecycle('undecided'), true);
    assert.equal(isCanvasLifecycle('forever'), false);
    assert.equal(isCanvasLifecycle(''), false);
    assert.equal(isCanvasLifecycle(null), false);
    assert.equal(isCanvasLifecycle(42), false);
  });

  test('classifies standing tools vs ephemeral tools accurately', () => {
    for (const tool of ['vscode', 'music-player', 'web-browser', 'android-device', 'gmail', 'desktop', 'custom-crm']) {
      const r = classifyCanvasLifecycle({ kind: 'tool', tool, title: tool });
      assert.equal(r.lifecycle, 'permanent', `tool ${tool} should be permanent`);
    }
    for (const tool of ['file-downloader', 'narration-to-video']) {
      const r = classifyCanvasLifecycle({ kind: 'tool', tool, title: tool });
      assert.equal(r.lifecycle, 'temporary', `tool ${tool} should be temporary`);
    }
  });

  test('classifies persistent apps, Task board, and living trackers as permanent', () => {
    assert.equal(classifyCanvasLifecycle({ kind: 'url', title: 'Task board', url: '/ui/board.html' }).lifecycle, 'permanent');
    assert.equal(classifyCanvasLifecycle({ kind: 'page', title: 'My App', backend: true }).lifecycle, 'permanent');
    assert.equal(classifyCanvasLifecycle({ kind: 'page', title: 'Calorie Counter', hasAppJson: true }).lifecycle, 'permanent');
    for (const title of ['Habit Tracker', 'Product Backlog', 'Sales CRM', 'Q4 Roadmap', 'Ops Dashboard']) {
      const r = classifyCanvasLifecycle({ kind: 'page', title });
      assert.equal(r.lifecycle, 'permanent', `"${title}" should be permanent`);
    }
  });

  test('classifies ephemeral reviews, diffs, scouts, drafts, previews, wizards, automations & files as temporary', () => {
    assert.equal(classifyCanvasLifecycle({ kind: 'page', title: 'New app: Calorie Counter' }).lifecycle, 'temporary');
    assert.equal(classifyCanvasLifecycle({ kind: 'page', title: 'New app: Task Board' }).lifecycle, 'temporary');
    assert.equal(classifyCanvasLifecycle({ kind: 'page', title: 'Daily Report App', hasAppJson: true }).lifecycle, 'permanent');
    assert.equal(classifyCanvasLifecycle({ kind: 'page', title: 'Morning Brief', source: '/agent/automations/a1/output' }).lifecycle, 'temporary');
    assert.equal(classifyCanvasLifecycle({ kind: 'page', title: 'Daily Digest', note: 'Morning · run r9812' }).lifecycle, 'temporary');
    assert.equal(classifyCanvasLifecycle({ kind: 'page', title: 'Receipt.pdf', isFile: true }).lifecycle, 'temporary');
    assert.equal(classifyCanvasLifecycle({ kind: 'page', title: 'Spring Launch', source: '/agent/master/drafts/spring' }).lifecycle, 'temporary');
    for (const title of [
      '0.4.18 Release Review',
      'Pricing Comparison',
      'Model A vs Model B',
      'Landing Page Draft',
      'Header Mockup',
      'Daily Scout: AI News',
      'Security Audit Snapshot',
      'PR Diff Summary',
      'Narration-to-Video Preview',
      'Dashboard Draft',
      'Backlog Review',
    ]) {
      const r = classifyCanvasLifecycle({ kind: 'page', title });
      assert.equal(r.lifecycle, 'temporary', `"${title}" should be temporary`);
    }
  });

  test('leaves ambiguous/unclassified items as undecided', () => {
    for (const title of ['Project Notes', 'Hello World', 'Meeting Ideas', 'Architecture Sketch', 'Research']) {
      const r = classifyCanvasLifecycle({ kind: 'page', title });
      assert.equal(r.lifecycle, 'undecided', `"${title}" should be undecided`);
    }
  });

  test('resolveItemLifecycle handles legacy items non-destructively', () => {
    const legacyPage = { kind: 'page' as const, title: 'Old Page', versions: [{ n: 1 }] };
    assert.equal(resolveItemLifecycle(legacyPage).lifecycle, 'undecided');
    assert.equal('lifecycle' in legacyPage, false, 'never mutates legacy item on read');

    const legacyTool = { kind: 'tool' as const, title: 'VS Code', tool: 'vscode', versions: [{ n: 1 }] };
    assert.equal(resolveItemLifecycle(legacyTool).lifecycle, 'permanent');

    const legacyDl = { kind: 'tool' as const, title: 'Downloads', tool: 'file-downloader', versions: [{ n: 1 }] };
    assert.equal(resolveItemLifecycle(legacyDl).lifecycle, 'temporary');

    const legacyApp = { kind: 'page' as const, title: 'CRM', versions: [{ n: 1, backend: true }] };
    assert.equal(resolveItemLifecycle(legacyApp).lifecycle, 'permanent');

    const legacyBoard = { kind: 'url' as const, title: 'Task board', versions: [{ n: 1, url: '/ui/board.html' }] };
    assert.equal(resolveItemLifecycle(legacyBoard).lifecycle, 'permanent');
  });
});

describe('CV2: HTTP API, MCP verbs, persistence & sticky user override', () => {
  const HOME = tmpDir('upa-canvaslifecycle-');
  let PORT = 0;
  let BASE = '';
  const TOKEN = 'cv2-agent-token';
  let server: AgentServer;
  let pToken = '';

  const agent = async (verb: string, args: unknown = {}) => {
    const r = await fetch(`${BASE}/api/agent/${verb}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  const panelReq = async (p: string, opts: { method?: string; body?: unknown; withToken?: boolean } = {}) => {
    const headers: Record<string, string> = {};
    if (opts.withToken !== false) headers['x-upa-panel'] = pToken;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const r = await fetch(`${BASE}${p}`, {
      method: opts.method ?? 'POST',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };

  before(async () => {
    PORT = await freePort(2);
    BASE = `http://127.0.0.1:${PORT}`;
    // Seed a legacy item without `lifecycle` to verify backward compatibility on boot.
    fs.mkdirSync(path.join(HOME, 'canvas', 'c-legacy', 'v1'), { recursive: true });
    fs.writeFileSync(path.join(HOME, 'canvas', 'c-legacy', 'v1', 'index.html'), '<h1>Legacy</h1>');
    server = await agentServer({
      home: HOME,
      port: PORT,
      token: TOKEN,
      state: {
        canvas: {
          focus: 'c-legacy',
          items: [
            {
              id: 'c-legacy',
              title: 'Legacy Canvas',
              kind: 'page',
              versions: [{ n: 1, createdAt: '2026-01-01T00:00:00.000Z', dir: path.join(HOME, 'canvas', 'c-legacy', 'v1'), entry: 'index.html' }],
              current: 1,
              state: {},
              approvalId: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              closed: false,
            },
          ],
        },
      },
    });
    pToken = await panelToken(BASE);
  });

  after(async () => {
    await server?.stop();
  });

  test('legacy state.json item reads gracefully as undecided', async () => {
    const list = await agent('canvas_list');
    assert.equal(list.status, 200);
    const legacy = list.body.items.find((i: any) => i.id === 'c-legacy');
    assert.ok(legacy);
    assert.equal(legacy.lifecycle, 'undecided');
    assert.equal(legacy.lifecycleSource, 'auto');
  });

  test('canvas_show sets explicit assistant lifecycle and auto-classifies when omitted', async () => {
    const explicit = await agent('canvas_show', { title: 'Custom Workspace', html: '<h1>App</h1>', lifecycle: 'permanent' });
    assert.equal(explicit.status, 200);
    assert.equal(explicit.body.lifecycle, 'permanent');
    assert.equal(explicit.body.lifecycle_source, 'assistant');

    const autoTemp = await agent('canvas_show', { title: 'Weekly Release Review', html: '<h1>Review</h1>' });
    assert.equal(autoTemp.status, 200);
    assert.equal(autoTemp.body.lifecycle, 'temporary');
    assert.equal(autoTemp.body.lifecycle_source, 'auto');

    const autoPerm = await agent('canvas_show', { title: 'Sprint Backlog', html: '<h1>Backlog</h1>' });
    assert.equal(autoPerm.status, 200);
    assert.equal(autoPerm.body.lifecycle, 'permanent');
    assert.equal(autoPerm.body.lifecycle_source, 'auto');

    const autoUndec = await agent('canvas_show', { title: 'Ideas Board', html: '<h1>Ideas</h1>' });
    assert.equal(autoUndec.status, 200);
    assert.equal(autoUndec.body.lifecycle, 'undecided');
    assert.equal(autoUndec.body.lifecycle_source, 'auto');

    // canvas_list includes lifecycle & lifecycleSource for every open item.
    const list = await agent('canvas_list');
    const byId = new Map<string, any>(list.body.items.map((i: any) => [i.id, i]));
    assert.equal(byId.get(explicit.body.item_id).lifecycle, 'permanent');
    assert.equal(byId.get(explicit.body.item_id).lifecycleSource, 'assistant');
    assert.equal(byId.get(autoTemp.body.item_id).lifecycle, 'temporary');
    assert.equal(byId.get(autoTemp.body.item_id).lifecycleSource, 'auto');
    assert.ok(byId.get(autoTemp.body.item_id).lifecycleReason);
    assert.equal(byId.get(autoPerm.body.item_id).lifecycle, 'permanent');
    assert.equal(byId.get(autoUndec.body.item_id).lifecycle, 'undecided');
  });

  test('PATCH /api/canvas/:id/lifecycle validates strictly, enforces panel auth, broadcasts SSE, and is sticky across v2 updates', async () => {
    const created = await agent('canvas_show', { title: 'Release Comparison Draft', html: '<p>v1</p>' });
    const id = created.body.item_id;
    assert.equal(created.body.lifecycle, 'temporary');

    // Reject without panel token (403).
    const noAuth = await panelReq(`/api/canvas/${id}/lifecycle`, { method: 'PATCH', body: { lifecycle: 'permanent' }, withToken: false });
    assert.equal(noAuth.status, 403);

    // Reject invalid lifecycle (400).
    const badVal = await panelReq(`/api/canvas/${id}/lifecycle`, { method: 'PATCH', body: { lifecycle: 'archived' } });
    assert.equal(badVal.status, 400);

    // Reject unknown item (404).
    const missing = await panelReq('/api/canvas/c-does-not-exist/lifecycle', { method: 'PATCH', body: { lifecycle: 'permanent' } });
    assert.equal(missing.status, 404);

    // Reject GET (405).
    const wrongMethod = await panelReq(`/api/canvas/${id}/lifecycle`, { method: 'GET' });
    assert.equal(wrongMethod.status, 405);

    // Listen to SSE for immediate broadcast when user changes lifecycle.
    const ac = new AbortController();
    const sse = await fetch(`${BASE}/api/events`, { signal: ac.signal });
    const reader = sse.body!.getReader();
    const dec = new TextDecoder();
    const seen = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for SSE canvas event')), 5000);
      (async () => {
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          for (const chunk of buf.split('\n\n')) {
            if (!chunk.startsWith('data: ')) continue;
            const ev = JSON.parse(chunk.slice(6));
            if (ev.type === 'canvas') {
              const hit = ev.items.find((i: any) => i.id === id && i.lifecycle === 'permanent' && i.lifecycleSource === 'user');
              if (hit) {
                clearTimeout(timer);
                resolve(hit);
                return;
              }
            }
          }
          buf = buf.slice(buf.lastIndexOf('\n\n') + 2);
        }
      })().catch(() => {});
    });

    // User switches to permanent via PATCH.
    const ok = await panelReq(`/api/canvas/${id}/lifecycle`, { method: 'PATCH', body: { lifecycle: 'permanent' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.item.lifecycle, 'permanent');
    assert.equal(ok.body.item.lifecycleSource, 'user');

    const sseHit = await seen;
    assert.equal(sseHit.lifecycle, 'permanent');
    assert.equal(sseHit.lifecycleSource, 'user');
    ac.abort();

    // Sticky check: assistant publishing v2 with explicit lifecycle='temporary' MUST NOT overwrite user's choice!
    const v2 = await agent('canvas_show', { item_id: id, title: 'Release Comparison Draft v2', html: '<p>v2</p>', lifecycle: 'temporary' });
    assert.equal(v2.status, 200);
    assert.equal(v2.body.version, 2);
    assert.equal(v2.body.lifecycle, 'permanent');
    assert.equal(v2.body.lifecycle_source, 'user');

    // Sticky check: assistant omitting lifecycle (which would auto-classify as temporary) also MUST NOT overwrite!
    const v3 = await agent('canvas_show', { item_id: id, title: 'Another Draft Review', html: '<p>v3</p>' });
    assert.equal(v3.status, 200);
    assert.equal(v3.body.lifecycle, 'permanent');
    assert.equal(v3.body.lifecycle_source, 'user');

    // User CAN change their own choice again (POST also supported).
    const changed = await panelReq(`/api/canvas/${id}/lifecycle`, { method: 'POST', body: { lifecycle: 'undecided' } });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.item.lifecycle, 'undecided');
    assert.equal(changed.body.item.lifecycleSource, 'user');
  });

  test('POST /api/canvas/close-temporary closes only temporary tabs and never deletes files', async () => {
    const draftDir = path.join(HOME, 'master', 'drafts', 'cv2-temp-check');
    fs.mkdirSync(draftDir, { recursive: true });
    fs.writeFileSync(path.join(draftDir, 'index.html'), '<h1>Temp draft</h1>');

    const temp = await agent('canvas_show', { title: 'Temp Preview', folder: draftDir, lifecycle: 'temporary' });
    const perm = await agent('canvas_show', { title: 'Keep Me App', html: '<h1>Keep</h1>', lifecycle: 'permanent' });
    const undec = await agent('canvas_show', { title: 'Maybe Later', html: '<h1>Maybe</h1>', lifecycle: 'undecided' });

    // Refused without panel token.
    assert.equal((await panelReq('/api/canvas/close-temporary', { method: 'POST', withToken: false })).status, 403);

    const res = await panelReq('/api/canvas/close-temporary', { method: 'POST', body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.ok(res.body.closed.includes(temp.body.item_id));
    assert.ok(!res.body.closed.includes(perm.body.item_id));
    assert.ok(!res.body.closed.includes(undec.body.item_id));

    const openIds = (await agent('canvas_list')).body.items.map((i: any) => i.id);
    assert.ok(!openIds.includes(temp.body.item_id), 'temporary tab closed');
    assert.ok(openIds.includes(perm.body.item_id), 'permanent tab stays open');
    assert.ok(openIds.includes(undec.body.item_id), 'undecided tab stays open');

    // Non-destructive verification: both source folder and stored canvas version stay intact on disk!
    assert.ok(fs.existsSync(path.join(draftDir, 'index.html')), 'source draft file kept on disk');
    assert.ok(fs.existsSync(path.join(HOME, 'canvas', temp.body.item_id, 'v1', 'index.html')), 'stored version kept on disk');
  });
});
