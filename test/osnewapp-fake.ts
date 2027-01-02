// "Add New App" (web/universe/newapp/) with the real server/osnewapp.ts behind it, a stub of the desk, and a worker that
// is played by the test. The parts for native apps come from a small server on this computer. Dev and tests only.
//   node test/osnewapp-fake.ts [port]     to look at it: the worker plays by itself
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const WEB = path.resolve(import.meta.dirname, '..', 'web');
export const TOOL_START = `import http from 'node:http';\nhttp.createServer((q, r) => r.setHeader('content-type', 'text/html').end('<!doctype html><h1>Packing list</h1>')).listen(Number(process.env.PORT), '127.0.0.1');\n`;

export async function fakeNewApp(o: { port?: number; system?: 'darwin' | 'win32' | 'linux'; published?: boolean; home?: string; /** A folder with the built program (native-shell/BUILD.md): its real pin and the Mac's real signing. */ real?: string; /** … and another file in it than the Mac's: with its own pin if it is the published one, else with one made here. */ realFile?: string; /** Apple's Swift tools: not there (as given), there but played, or this Mac's own. */ swift?: 'missing' | 'played' | 'real'; /** What this computer lacks for native apps (osshellneeds.ts); can be changed while it runs. */ lacks?: { now: any }; /** Looked at from another computer: this is what it is like there (osnewappmac.ts). */ away?: any } = {}) {
  const HOME = o.home ?? fs.mkdtempSync(path.join(os.tmpdir(), 'upa-newapp-'));
  const system = o.system ?? 'darwin';
  Object.assign(process.env, { UPA_HOME: HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_NATIVE_GUARD: process.env.KRIYA_NATIVE_GUARD ?? 'off', UPA_TOOLS: 'none', UPA_NO_AGENTS: '1', UPA_TMUX_SOCKET: `upa-test-newapp-${process.pid}` });
  fs.mkdirSync(path.join(HOME, '.one'), { recursive: true });
  const [{ store }, newapp, workers, parts, pack, publish, canvas, one] = await Promise.all([import('../server/store.ts'), import('../server/osnewapp.ts'), import('../server/workers.ts'), import('../server/osshellparts.ts'), import('../server/osshellpack.ts'), import('../server/publish.ts'), import('../server/canvas.ts'), import('../server/one.ts')]);
  const swift = await import('../server/osswift.ts');
  // The server's code was loaded before the folder was set: it would work in the real home (~/UnifiedAssistant).
  const { paths } = await import('../server/config.ts');
  if (paths.home !== HOME && !paths.home.startsWith(os.tmpdir() + path.sep)) throw new Error(`the test apps would go into ${paths.home}: load nothing of server/ that reads config.ts before fakeNewApp()`);
  store.load();
  // Which AI is here: one with all choices, one that is not signed in, one that has no effort.
  const registry = await import('../server/engineregistry.ts');
  const engine = (id: string, label: string, o: object) => ({ id, label, available: true, version: '1', signedIn: true, account: null, models: [], efforts: ['low', 'medium', 'high', 'xhigh', 'max'], quota: null, quotaWhy: null, goodFor: '', checkedAt: null, ...o }) as any;
  const engines = [
    engine('claude', 'Claude Code', { models: [{ id: '', label: 'Opus 5.6 (default)' }, { id: 'sonnet', label: 'Sonnet 5.6' }, { id: 'haiku', label: 'Haiku 5.5' }] }),
    engine('codex', 'OpenAI Codex', { signedIn: false, models: [{ id: '', label: 'Codex’s default' }] }),
    engine('agy', 'Google Antigravity', { models: [{ id: '', label: 'Antigravity’s default' }, { id: 'gemini-3.8-pro', label: 'Gemini 3.8 Pro' }], efforts: ['low', 'medium', 'high'] }),
    engine('local', 'Local model', { signedIn: false }),
  ];
  registry._setRecords(engines);
  publish.init({ read: one.readOwn, write: one.writeOwn } as any);

  // the download
  const shell = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'osnewapp', 'tiny.exe'));
  const body = o.real ? fs.readFileSync(path.join(o.real, o.realFile ?? parts.PINS['darwin-arm64']!.file)) : Buffer.concat([shell, crypto.randomBytes(3 * 1024 * 1024)]);
  const down = { gate: null as Promise<void> | null, status: 200, asked: 0 };
  const files = http.createServer(async (q, r) => {
    down.asked++;
    if (down.status !== 200) return void r.writeHead(down.status).end();
    const at = Number(q.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
    r.writeHead(at ? 206 : 200, { 'content-length': body.length - at, ...(at ? { 'content-range': `bytes ${at}-${body.length - 1}/${body.length}` } : {}) });
    const half = Math.max(at, body.length >> 1);
    r.write(body.subarray(at, half));
    if (down.gate) await down.gate;
    r.end(body.subarray(half));
  });
  await new Promise<void>((ok) => files.listen(0, '127.0.0.1', ok));
  const pin = { file: 'shell', size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') };
  const real = o.realFile ? Object.entries(parts.PINS).find(([, x]) => x?.file === o.realFile && x?.size === pin.size && x?.sha256 === pin.sha256)?.[0] : null;
  const p = parts.createParts({ dir: path.join(HOME, '.one', 'app-parts'), platform: system, needs: () => o.lacks?.now ?? null, ...(o.real && !o.realFile ? { arch: 'arm64' } : real ? { arch: real.split('-')[1]! } : { arch: 'x64', pins: { [`${system}-x64`]: o.published === false ? null : pin } }), url: `http://127.0.0.1:${(files.address() as AddressInfo).port}/v`, waitMs: 5 });

  // the worker
  const jobs: { id: string; a: any }[] = [];
  const started: [string, string[]][] = [];
  const auto = { on: false };
  const write = (dir: string, all: Record<string, string>) => Object.entries(all).forEach(([f, t]) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), t)));
  const job = {
    last: () => jobs.at(-1)!,
    say: (text: string) => workers.progress(jobs.at(-1)!.id, text),
    end: (status: 'done' | 'failed' | 'blocked', summary = 'ok') => workers.finish(jobs.at(-1)!.id, { status, summary }),
    /** What a good worker leaves in the folder. */
    good() {
      const { folder } = jobs.at(-1)!.a;
      const slug = path.basename(folder);
      if (/a Kriya tool/.test(jobs.at(-1)!.a.task)) write(folder, { 'manifest.json': JSON.stringify({ slug, name: slug, description: 'x', app: { start: 'start.mjs' }, secrets: [], workers: false }), 'start.mjs': TOOL_START });
      else if (/real Mac app in Swift/.test(jobs.at(-1)!.a.task)) write(folder, { 'Sources/App.swift': '@main struct A {}', 'native.json': '{"permissions":[]}' });
      else if (/normal program/.test(jobs.at(-1)!.a.task)) write(folder, { 'web/index.html': '<!doctype html><script src="a.js"></script>', 'web/a.js': '1', 'native.json': '{"permissions":["files"],"why":{"files":"To save your notes."}}' });
      else write(folder, { 'index.html': '<!doctype html><h1>Workshop sign-up</h1>' });
    },
  };
  const compiler = { errors: [] as string[], asked: 0, /** The build waits for this one. */ gate: null as Promise<void> | null, /** What the last one was given. */ got: '' };
  const apple = o.swift ?? 'missing';
  newapp._setDeps({
    swift: () => (system !== 'darwin' ? null : apple === 'real' ? swift.findSwift() : swift.findSwift({ platform: 'darwin', arch: 'arm64', release: '24.6.0', chosen: () => null, exists: (f) => apple === 'played' && f.startsWith('/Library/Developer/CommandLineTools/') })),
    ...(apple === 'real' ? {} : {
      compile: async (a: any) => {
        compiler.asked++;
        compiler.got = a.files.map((f: any) => f.data.toString()).join('\n');
        await compiler.gate;
        const e = compiler.errors.shift();
        if (e) throw new (await import('../server/osnewapprules.ts')).NewAppError(422, 'compile', e);
        fs.writeFileSync(path.join(a.dir, 'p'), shell);
        return path.join(a.dir, 'p');
      },
    }),
    parts: () => p,
    ...(o.away ? { mac: o.away, macParts: () => p, awayMs: 50 } : {}),
    pack: (a) => pack.packApp({ ...a, places: a.places ?? pack.placesFor(system, path.join(HOME, 'home'), {}), ...(a.run || o.real || apple === 'real' ? {} : { run: async () => ({ ok: true, out: '' }) }) }),
    unpack: (a) => pack.unpackApp({ run: async () => ({ ok: true, out: '' }), ...a, places: pack.placesFor(system, path.join(HOME, 'home'), {}), autostart: path.join(HOME, 'home', '.config', 'autostart'), data: a.data && pack.dataOf(system, a.app.id, path.join(HOME, 'home'), {}) }),
    env: () => ({}),
    awayMs: 50,
    start: (f, a) => void started.push([f, a]),
    spawn: ((a: any) => {
      const id = `wfake${jobs.length + 1}`;
      jobs.push({ id, a });
      store.update((s) => void s.workers.push({ id, name: a.name, task: a.task, approach: a.approach, verification: a.verification, folder: a.folder, model: a.model ?? 'sonnet', effort: a.effort ?? 'low', tools: [], extraDirs: [], status: 'working', progress: [], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0, createdAt: new Date().toISOString(), finishedAt: null } as any));
      if (auto.on) void (async () => {
        for (const t of ['1/4 Two screens are enough', '2/4 The first screen works', '3/4 Everything is built', '4/4 Every button tried']) await new Promise((r) => setTimeout(r, 1500)), job.say(t);
        job.good();
        job.end('done');
      })();
      return { worker_id: id, folder: a.folder };
    }) as any,
  });

  const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
  const json = (r: http.ServerResponse, s: number, b: unknown) => void r.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  const readJson = async (q: http.IncomingMessage, limit = 1e6) => {
    let b = '';
    for await (const d of q) if ((b += d).length > limit) throw Object.assign(new Error('too large'), { status: 413 });
    return b ? JSON.parse(b) : {};
  };
  const server = http.createServer(async (q, r) => {
    const url = new URL(q.url!, 'http://x');
    try {
      if (url.pathname.startsWith('/api/os/newapp/')) return await newapp.route(q, r, url, { owner: true, panel: true }, json, readJson);
      const f = url.pathname === '/' ? path.join(import.meta.dirname, 'fixtures', 'osnewapp', 'desk.html') : url.pathname === '/ui/kit/tokens.css' ? path.join(WEB, '..', 'brands', 'kriya', 'tokens.css') : url.pathname === '/desk.js' ? path.join(import.meta.dirname, 'fixtures', 'osnewapp', 'desk.js') : path.join(WEB, path.normalize(url.pathname.replace(/^\/ui\//, '/')));
      if (!fs.existsSync(f)) return void r.writeHead(404).end();
      r.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream', 'content-security-policy': "script-src 'self'; object-src 'none'; img-src 'self' data: blob:" }).end(fs.readFileSync(f));
    } catch (e) {
      json(r, 500, { error: String(e) });
    }
  });
  await new Promise<void>((ok) => server.listen(o.port ?? 0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (name: string, b?: unknown) => {
    const r = await fetch(`${url}/api/os/newapp/${name}`, b === undefined ? {} : { method: 'POST', body: JSON.stringify(b) });
    return { status: r.status, ...((await r.json()) as any) };
  };
  return {
    HOME, url, call, compiler, published: !!real, job, jobs, engines, registry, auto, down, parts: p, started, store, newapp, canvas, publish, workers,
    app: async (id: string) => (await call('list')).apps.find((a: any) => a.id === id),
    async until(id: string, ...states: string[]) {
      for (const t = Date.now(); Date.now() - t < 15_000; await new Promise((r) => setTimeout(r, 20))) {
        const a = (await call('list')).apps.find((x: any) => x.id === id);
        if (states.includes(a?.state)) return a;
      }
      throw new Error(`never ${states}: ${JSON.stringify((await call('list')).apps.find((x: any) => x.id === id))}`);
    },
    close() {
      for (const s of [server, files]) s.closeAllConnections(), s.close();
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const f = await fakeNewApp({ port: Number(process.argv[2]) || 19850 });
  f.auto.on = true;
  console.log(f.url);
}
