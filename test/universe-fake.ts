// The desk (web/universe/) with the real server/universe.ts behind it and a main Kriya that is scripted instead of a model
// (universe-main.ts): a test, or a person looking at the page, says what it does with each request. Dev only; it listens on 127.0.0.1.
//   node test/universe-fake.ts [port]     plays SCENE below for every request
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { fakeMain, type MainScript } from './universe-main.ts';

/** What Kriya does in one turn: what it was given, its calls; it returns its last words. */
export type Script = MainScript;

export async function fakeDesk(script: Script, port = 0) {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-desk-'));
  Object.assign(process.env, { UPA_HOME: HOME, KRIYA_DIR: HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_UNIVERSE_TEST: '1', UPA_TMUX_SOCKET: `upa-test-desk-${process.pid}` });
  delete process.env.UPA_LAUNCHPAD_URL;
  const OWN = path.join(HOME, '.one');
  fs.mkdirSync(OWN, { recursive: true });
  const [{ bus }, canvas, { store }, universe, { callVerb }, brand, panelAuth, origin, { NAME }] = await Promise.all([import('../server/bus.ts'), import('../server/canvas.ts'), import('../server/store.ts'), import('../server/universe.ts'), import('../server/verbs.ts'), import('../server/brand.ts'), import('../server/panelauth.ts'), import('../server/canvasorigin.ts'), import('../server/universeapps.ts')]);
  const osview = await import('../server/os.ts');
  const osDesk = await import('../server/osdesk.ts');
  store.load();
  const kriya = await fakeMain({ script });
  universe.init(
    { read: (n: string) => (fs.existsSync(path.join(OWN, n)) ? JSON.parse(fs.readFileSync(path.join(OWN, n), 'utf8')) : null), write: (n: string, d: unknown) => void (fs.existsSync(OWN) && fs.writeFileSync(path.join(OWN, n), JSON.stringify(d))) },
    { main: kriya.main },
  );
  osDesk.init({ read: (n: string) => (fs.existsSync(path.join(OWN, n)) ? JSON.parse(fs.readFileSync(path.join(OWN, n), 'utf8')) : null), write: (n: string, d: unknown) => fs.writeFileSync(path.join(OWN, n), JSON.stringify(d)) });
  const uf = await import('../server/universefiles.ts');
  Object.assign(universe.fileHooks, { route: uf.route, resolve: uf.resolve });

  const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm' };
  const json = (r: http.ServerResponse, s: number, b: unknown) => void r.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  const readJson = async (q: http.IncomingMessage) => {
    let b = '';
    for await (const d of q) b += d;
    return b ? JSON.parse(b) : {};
  };
  const who = (q: http.IncomingMessage) => ({ owner: origin.cookieAllowed(q), panel: panelAuth.fromPanel(q, new URL(q.url!, 'http://x')) });
  const extra: { route: ((q: http.IncomingMessage, r: http.ServerResponse, u: URL) => Promise<boolean>) | null } = { route: null };
  // Kriya's session as the main panel tells of it, and what the window asks of it (server/http.ts /api/master/…).
  const master: Record<string, unknown> = { model: 'Opus 5.6', modelId: 'claude-opus-5-6', effort: 'medium', harness: 'claude', contextPct: 41, autoCompactPct: 80, op: null };
  const view = () => ({ ...master, status: kriya.now ? 'working' : 'idle' });
  const asked: [string, any][] = [];
  const models = [{ id: 'claude-opus-5-6', alias: 'opus', label: 'Opus 5.6' }, { id: 'claude-sonnet-5-6', alias: 'sonnet', label: 'Sonnet 5.6' }];
  const server = http.createServer(async (req, res) => {
    let url = new URL(req.url!, 'http://x');
    try {
      const entered = await origin.enter(req, res, url);
      if (entered === 'done') return;
      if (entered && 'error' in entered) return json(res, entered.error, { error: entered.message });
      if (entered) url = new URL(entered.rest, 'http://x');
      const p = url.pathname;
      if (p === '/universe') {
        const page = panelAuth.panelPage(req, brand.renderUniverse(NAME, origin.meta({ offset: 0, url: null })));
        return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...page.headers }).end(page.html);
      }
      // The stand-in desk page of Kriya's window (fixtures/kriya-stub.html), and the main panel's calls that window uses.
      if (p === '/kriya-stub') {
        const html = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'kriya-stub.html'), 'utf8');
        const real = brand.renderUniverse(NAME, '');
        const b = { favicon: real.match(/rel="icon" href="([^"]+)/)?.[1], tokens: real.match(/href="([^"]+)" id="tokens"/)![1]! };
        const page = panelAuth.panelPage(req, html.replace('{{favicon}}', b.favicon ?? '').replace('{{tokensHref}}', b.tokens).replace('{{canvasMeta}}', origin.meta({ offset: 0, url: null })));
        return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...page.headers }).end(page.html);
      }
      if (p === '/kriya-stub.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'kriya-stub.js')));
      if (p === '/vendor/marked.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(path.join(import.meta.dirname, '..', 'node_modules', 'marked', 'lib', 'marked.esm.js')));
      if (p === '/api/state') return json(res, 200, { chat: store.chatMessages(), workers: store.state.workers, approvals: store.state.approvals.filter((a) => a.status === 'pending'), master: view(), config: { modelChoices: models } });
      if (p === '/api/one/header') return json(res, 200, { engine: { id: 'claude', label: 'Claude Code', model: 'claude-opus-5-6', modelLabel: 'Opus 5.6', effort: 'medium' }, models: [] });
      if (p.startsWith('/api/master/') && panelAuth.fromPanel(req)) {
        if (p.endsWith('/models')) return json(res, 200, { models });
        asked.push([p.slice(12), await readJson(req)]);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/chat' && panelAuth.fromPanel(req)) return asked.push(['chat', await readJson(req)]), json(res, 200, { message: store.postChat('user', asked.at(-1)![1].text) });
      if (p === '/api/upload' && req.method === 'POST') {
        const { saveUpload } = await import('../server/files.ts');
        return json(res, 200, await saveUpload(String(req.headers['x-filename']), req, 1e8));
      }
      if (p === '/api/panel/active') return json(res, 200, { ok: true }); // the window says when it is in view
      if (p === '/api/panel') return json(res, 200, { panel: panelAuth.fromPanel(req) });
      if (p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream' }).write('retry: 200\n\n');
        const send = (e: unknown) => void res.write(`data: ${JSON.stringify(e)}\n\n`);
        bus.on('event', send);
        return void req.on('close', () => bus.off('event', send));
      }
      if (p.startsWith('/api/approvals/') && panelAuth.fromPanel(req)) {
        const b = await readJson(req);
        return json(res, 200, canvas.decide(p.slice(15), b.decision, b.comment ?? null, !!b.voice, b.via));
      }
      if (p === '/api/canvas-origin/token' && panelAuth.fromPanel(req)) {
        const b = await readJson(req);
        return json(res, 200, { token: origin.mint(origin.scopeOf(b.url)!, null, Date.now(), b.token) });
      }
      if (!entered && extra.route && (await extra.route(req, res, url))) return;
      if (!entered && (await osview.route(req, res, url, json, readJson, who(req)))) return;
      if (!entered && (await universe.publicRoute(req, res, url, json, readJson, who(req)))) return;
      const f = p === '/sw.js' ? path.join(import.meta.dirname, '..', 'web', 'sw.js') : p.startsWith('/ui/') ? path.join(import.meta.dirname, '..', 'web', p.slice(4)) : p.startsWith('/brand/') ? brand.brandFile(brand.loadBrand(), p.slice(7)) : null;
      if (!f || !fs.existsSync(f) || p.includes('..')) return json(res, 404, { error: 'not found' });
      if (p === '/ui/universe/frame.html') res.setHeader('content-security-policy', origin.UNIVERSE_CSP);
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream' }).end(fs.readFileSync(f));
    } catch (e) {
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: String(e) });
    }
  });
  server.on('upgrade', (q, s, h) => void universe.upgrade(q, s, h, who(q)));
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  return {
    server, bus, canvas, home: HOME, asked,
    /** Kriya's session says something new of itself. */
    tell: (o: Record<string, unknown> = {}) => (Object.assign(master, o), bus.publish({ type: 'master', status: view() } as any)),
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, universe, store, extra, kriya,
    play: (s: Script) => void (kriya.script = s),
    async close() {
      server.closeAllConnections();
      server.close();
      await new Promise((r) => setTimeout(r, 200));
      fs.rmSync(HOME, { recursive: true, force: true });
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** One request over two apps: the table first, then the notes. */
export const SCENE = (pace = 1): Script => async (_t, verb) => {
  const act = async (app: string, label: string, commands: object[], ms = 500) => {
    await sleep(ms * pace);
    const r = await verb('app_do', { app, rev: 999, label, commands });
    if (r.error) throw new Error(r.error);
  };
  await sleep(400 * pace);
  await verb('app_open', { app: 'test' });
  await act('test', 'Adding the regions', [{ op: 'add', text: 'North', value: 420 }, { op: 'add', text: 'South', value: 310 }, { op: 'add', text: 'West', value: 265 }]);
  await act('test', 'Adding the rest', [{ op: 'add', text: 'East', value: 198 }]);
  await act('test', 'Marking North', [{ op: 'mark', id: 'L1', on: true }]);
  await verb('app_open', { app: 'test2' });
  await act('test2', 'Writing the first line', [{ op: 'add', text: 'Sales came to 1193 in the quarter.' }]);
  await act('test2', 'Writing the rest', [{ op: 'add', text: 'North leads with 420, which is 35% of all sales.' }, { op: 'add', text: 'East is the smallest with 198.' }], 900);
  return 'SAY: The table is filled in and the summary is written.\nThe table is filled in, the best region is marked, and the summary is in the notes.';
};

if (process.argv[1] === import.meta.filename) {
  const d = await fakeDesk(SCENE(2), Number(process.argv[2]) || 19850);
  console.log(`${d.base}/universe`);
}
