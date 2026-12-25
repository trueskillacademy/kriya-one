// The desk (web/universe/) with the real server/universe.ts behind it and an engine that is scripted instead of a model:
// a test, or a person looking at the page, says what each worker does. Dev only; it listens on 127.0.0.1.
//   node test/universe-fake.ts [port]     plays SCENE below for every request
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

export type Verb = (name: string, args: object) => Promise<any>;
/** What a worker does in one turn: its key ('kriya' or an app), its prompt, its calls; it returns its last words. */
export type Script = (key: string, prompt: string, verb: Verb) => Promise<string>;

export async function fakeDesk(script: Script, port = 0) {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-desk-'));
  Object.assign(process.env, { UPA_HOME: HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_UNIVERSE_TEST: '1', UPA_TMUX_SOCKET: `upa-test-desk-${process.pid}` });
  delete process.env.UPA_LAUNCHPAD_URL;
  const OWN = path.join(HOME, '.one');
  fs.mkdirSync(OWN, { recursive: true });
  const [{ store }, universe, { callVerb }, brand, panelAuth, origin, { NAME }] = await Promise.all([import('../server/store.ts'), import('../server/universe.ts'), import('../server/verbs.ts'), import('../server/brand.ts'), import('../server/panelauth.ts'), import('../server/canvasorigin.ts'), import('../server/universeapps.ts')]);
  store.load();
  const now = { script };
  const session = (harness: string, name: string) => {
    let cancel: (() => void) | null = null;
    const record: any = (store.state.sessions[name] ??= { sessionId: 's', token: `tok-${name}`, configHash: null, turn: null } as any);
    const w = () => store.state.workers.find((x) => `w-${x.id}` === name)!;
    return {
      harness, name, tmuxName: `upa-${name}`, record, token: record.token, isBusy: false,
      status: () => null, view: async () => null, screen: async () => '', interrupt: async () => {}, warm: async () => {}, reset: async () => {},
      kill: async () => cancel?.(),
      runTurn: (_spec: any, prompt: string) =>
        new Promise((ok) => {
          let over = false;
          cancel = () => void (over || ((over = true), ok({ ok: false, sent: true, reason: 'cancelled', text: '' })));
          const verb: Verb = (n, a) => (over ? new Promise(() => {}) : (callVerb(n, a, { session: name, role: 'worker', workerId: w().id }, 'mcp') as Promise<any>));
          now.script(w().universe!, prompt, verb).then((text) => over || ((over = true), ok({ ok: true, sent: true, reason: 'done', text })), (e) => over || ((over = true), ok({ ok: false, sent: true, reason: 'error', text: '', error: String(e?.message ?? e) })));
        }),
    } as any;
  };
  const engines = [{ id: 'claude', label: 'Claude Code', available: true, signedIn: true, models: [{ id: 'sonnet', label: 'Sonnet' }, { id: 'opus', label: 'Opus' }], efforts: ['low', 'medium', 'high'] }] as any[];
  universe.init(
    { read: (n: string) => (fs.existsSync(path.join(OWN, n)) ? JSON.parse(fs.readFileSync(path.join(OWN, n), 'utf8')) : null), write: (n: string, d: unknown) => fs.writeFileSync(path.join(OWN, n), JSON.stringify(d)) },
    { engines: async () => engines, enginesNow: () => engines, session },
  );
  await universe.setOn(true);

  const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm' };
  const json = (r: http.ServerResponse, s: number, b: unknown) => void r.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  const readJson = async (q: http.IncomingMessage) => {
    let b = '';
    for await (const d of q) b += d;
    return b ? JSON.parse(b) : {};
  };
  const who = (q: http.IncomingMessage) => ({ owner: origin.cookieAllowed(q), panel: panelAuth.fromPanel(q, new URL(q.url!, 'http://x')) });
  const extra: { route: ((q: http.IncomingMessage, r: http.ServerResponse, u: URL) => Promise<boolean>) | null } = { route: null };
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
      if (p === '/api/canvas-origin/token' && panelAuth.fromPanel(req)) {
        const b = await readJson(req);
        return json(res, 200, { token: origin.mint(origin.scopeOf(b.url)!, null, Date.now(), b.token) });
      }
      if (!entered && extra.route && (await extra.route(req, res, url))) return;
      if (!entered && (await universe.publicRoute(req, res, url, json, readJson, who(req)))) return;
      const f = p.startsWith('/ui/') ? path.join(import.meta.dirname, '..', 'web', p.slice(4)) : p.startsWith('/brand/') ? brand.brandFile(brand.loadBrand(), p.slice(7)) : null;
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
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, universe, store, extra,
    play: (s: Script) => void (now.script = s),
    async close() {
      await universe.setOn(false);
      server.closeAllConnections();
      server.close();
      await new Promise((r) => setTimeout(r, 200));
      fs.rmSync(HOME, { recursive: true, force: true });
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** One request over two apps: the table first, then both at once. */
export const SCENE = (pace = 1): Script => async (key, prompt, verb) => {
  const task = prompt.match(/\[(?:your part|request[^\]]*)\] (.*)/)?.[1] ?? '';
  if (key === 'kriya') {
    await sleep(400 * pace);
    const a = await verb('app_work', { name: 'sales table and notes', parts: [{ app: 'test', task: 'Put in the sales by region' }] });
    await verb('app_work', { name: 'sales table and notes', facts: String(a.results?.[0]?.from_the_worker), parts: [{ app: 'test', task: 'Mark the best region' }, { app: 'test2', task: 'Write a short summary' }] });
    return 'The table is filled in, the best region is marked, and the summary is in the notes.';
  }
  const act = async (label: string, commands: object[], ms = 500) => (await sleep(ms * pace), await verb('do', { rev: 999, label, commands }));
  if (/sales by region/.test(task)) {
    await act('Adding the regions', [{ op: 'add', text: 'North', value: 420 }, { op: 'add', text: 'South', value: 310 }, { op: 'add', text: 'West', value: 265 }]);
    await act('Adding the rest', [{ op: 'add', text: 'East', value: 198 }]);
    return 'Four regions, the total is 1193. North is the best with 420.';
  }
  if (/Mark the best/.test(task)) return await act('Marking North', [{ op: 'mark', id: 'L1', on: true }], 1500), 'North is marked.';
  await act('Writing the first line', [{ op: 'add', text: 'Sales came to 1193 in the quarter.' }]);
  await act('Writing the rest', [{ op: 'add', text: 'North leads with 420, which is 35% of all sales.' }, { op: 'add', text: 'East is the smallest with 198.' }], 900);
  return 'The summary has three lines.';
};

if (process.argv[1] === import.meta.filename) {
  const d = await fakeDesk(SCENE(2), Number(process.argv[2]) || 19850);
  console.log(`${d.base}/universe`);
}
