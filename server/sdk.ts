import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { knownEngines } from './coach.ts';
import { defaultClaudeModel } from './config.ts';
import * as engineRegistry from './engineregistry.ts';
import type { EngineRecord } from './engineregistry.ts';
import { safeEngine } from './enginesafety.ts';
import * as ws from './linkws.ts';
import * as oneServices from './oneservices.ts';
import * as keys from './sdkkeys.ts';
import { SdkError, type App, type Choice } from './sdkkeys.ts';
import * as speech from './sdkspeech.ts';
import * as appWorker from './sdkworker.ts';

// The Kriya SDK's addresses, /api/sdk/v1/* (docs/sdk/README.md): what an app the user built may ask of this Kriya.
//
//   - Only an app's key opens them, from the Authorization header. Neither the owner's cookie nor the panel's token
//     counts here, and the key counts nowhere else.
//   - Web pages of other sites can't call them: there are no CORS headers. An app calls them from its own program.
//   - Removing a key ends what runs for it at once.

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadBody = (req: http.IncomingMessage, limit?: number) => Promise<Buffer>;

const PREFIX = '/api/sdk/v1/';
let engines: (waitMs: number) => Promise<EngineRecord[]> = knownEngines;
export function init(o: Parameters<typeof keys.init>[0], d: { engines?: typeof engines } & Partial<appWorker.Deps> = {}) {
  const { engines: e, ...rest } = d;
  engines = e ?? knownEngines;
  keys.init(o);
  appWorker.init(o, { pick, account: (id) => /[^\s<>()"',;:]+@[^\s<>()"',;:]+\.[^\s<>()"',;:]+/.exec(engineRegistry.list().find((e) => e.id === id)?.account ?? '')?.[0] ?? null, ...rest });
}

/** What runs for each app: ended when its key is removed. */
const open = new Map<string, Set<AbortController>>();
keys.onRemoved((id) => {
  for (const c of open.get(id) ?? []) c.abort();
  open.delete(id);
});

// ---------------------------------------------------------------- the engines an app's worker may run on

export function whyNot(e: EngineRecord): string | null {
  if (!e.available) return e.why || `${e.label} is not installed here.`;
  const safe = safeEngine(e, 'sdk-app');
  // Which version is here shows only once it is signed in: say that first.
  if (!safe.ok && !(safe.unknown && e.signedIn !== true)) return safe.why ?? 'Not available for apps.';
  if (e.signedIn !== true) return e.id === 'local' ? 'No local model is set up. Add one in Kriya’s Settings.' : `${e.label} is not signed in. Sign in in Kriya’s Settings.`;
  return e.models.length ? null : `${e.label} has no model to choose.`;
}

export async function engineList(app: App) {
  const l = await engines(3000);
  return {
    engines: l.map((e) => {
      const why = whyNot(e);
      return { id: e.id as string, label: e.label, ready: !why, ...(why ? { why } : {}), models: e.models.map(({ id, label }) => ({ id, label })), efforts: [...e.efforts] };
    }),
    last: app.last ?? null,
  };
}

export interface Picked extends Choice {
  service: string;
  /** The model's own name, for the engine ('' in the list is the engine's default). */
  run: string;
}
/** An app's choice of engine, checked against what is here now and what is safe. */
export async function pick(b: { engine?: unknown; model?: unknown; effort?: unknown; auto?: unknown } | null): Promise<Picked> {
  const l = await engines(20_000);
  const e = l.find((x) => x.id === b?.engine);
  if (!e) throw l.length ? new SdkError('bad_request', 'Kriya does not have this AI provider.') : new SdkError('not_ready', 'Kriya has just started and is still checking which models are here. Try again in a moment.');
  const why = whyNot(e);
  if (why) throw new SdkError('not_ready', why);
  const m = e.models.find((x) => x.id === b?.model);
  if (!m) throw new SdkError('bad_request', 'This model is not offered any more. Choose another one.');
  const effort = b?.effort ?? '';
  if (typeof effort !== 'string' || (e.efforts.length ? !e.efforts.includes(effort) : effort !== '')) throw new SdkError('bad_request', e.efforts.length ? `effort is one of ${e.efforts.join(', ')}.` : 'This provider has no effort to choose.');
  const run = m.id || (e.id === 'claude' ? defaultClaudeModel() : '');
  const service = e.id === 'local' ? oneServices.anthropicLlms().find((s) => s.model === run || (s.models ?? []).includes(run))?.id ?? '' : '';
  return { engine: e.id, model: m.id, effort, auto: b?.auto === true, run, service };
}

// ---------------------------------------------------------------- HTTP

const bearer = (req: http.IncomingMessage) => /^Bearer +(\S.*)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';

async function body(req: http.IncomingMessage, readBody: ReadBody, limit: number, what: string): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new SdkError('too_large', what);
  try {
    return await readBody(req, limit);
  } catch (e) {
    throw (e as { status?: number }).status === 413 ? new SdkError('too_large', what) : new SdkError('bad_request', 'The request ended early.');
  }
}
async function jsonBody(req: http.IncomingMessage, readBody: ReadBody): Promise<any> {
  const raw = (await body(req, readBody, 64 * 1024, 'Send less at a time.')).toString('utf8');
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === 'object' && !Array.isArray(j)) return j;
  } catch {
    /* said below */
  }
  throw new SdkError('bad_request', 'Send a JSON object.');
}

export const errorBody = (e: SdkError) => ({ error: { code: e.code, message: e.message } });
/** Any error, as an app may hear it. */
export function plain(e: unknown): SdkError {
  if (e instanceof SdkError) return e;
  console.error(`sdk: ${(e as Error)?.stack ?? 'failed'}`);
  return new SdkError('not_ready', 'Something went wrong in Kriya. Try again.');
}

/** Every request under /api/sdk/ is answered here, whatever it is: none goes on to the owner's routes. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, ip: string, json: Json, readBody: ReadBody): Promise<boolean> {
  const p = url.pathname;
  if (p !== '/api/sdk' && !p.startsWith('/api/sdk/')) return false;
  res.setHeader('cache-control', 'no-store');
  const ctl = new AbortController();
  let app: App | null = null;
  const gone = () => void (res.writableFinished || ctl.abort());
  res.on('close', gone);
  try {
    app = keys.check(bearer(req), ip);
    const set = open.get(app.id) ?? new Set();
    open.set(app.id, set.add(ctl));
    ctl.signal.addEventListener('abort', () => void (keys.get(app!.id) || req.socket.destroy()), { once: true }); // removed while it was sending
    const call = `${req.method} ${p.startsWith(PREFIX) ? p.slice(PREFIX.length) : '?'}`;
    if (call === 'GET status') {
      const can = await speech.available();
      const may = app.permissions;
      return json(res, 200, { sdk: 1, app: { id: app.id, name: app.name }, permissions: may, speech: { listen: may.includes('listen') && can.listen, speak: may.includes('speak') && can.speak } }), true;
    }
    if (call === 'POST listen') {
      keys.need(app, 'listen');
      const audio = await body(req, readBody, speech.MAX_AUDIO, `Send at most ${speech.MAX_SECONDS} seconds at a time.`);
      return json(res, 200, await speech.listen(app, { body: audio, type: req.headers['content-type'] ?? 'audio/wav', lang: url.searchParams.get('lang') ?? undefined }, ctl.signal)), true;
    }
    if (call === 'POST speak') {
      keys.need(app, 'speak');
      const r = await speech.speak(app, await jsonBody(req, readBody), ctl.signal);
      res.writeHead(200, { 'content-type': r.type, 'content-length': String(r.audio.length) });
      return void res.end(r.audio), true;
    }
    if (call === 'GET engines') {
      keys.need(app, 'worker');
      return json(res, 200, await engineList(app)), true;
    }
    if (call === 'PUT engines/last') {
      keys.need(app, 'worker');
      const { engine, model, effort, auto } = await pick(await jsonBody(req, readBody));
      keys.setLast(app.id, { engine, model, effort, auto });
      return json(res, 200, { ok: true }), true;
    }
    if (call === 'GET connect') throw new SdkError('bad_request', 'This address takes a WebSocket.');
    throw new SdkError('bad_request', 'There is no such address in version 1 of the Kriya SDK.');
  } catch (e) {
    const err = plain(e);
    if (!res.headersSent && !res.destroyed) json(res, err.status, errorBody(err));
    if (!req.complete) req.resume();
    return true;
  } finally {
    res.off('close', gone);
    const set = app && open.get(app.id);
    if (set && (set.delete(ctl), !set.size)) open.delete(app!.id);
  }
}

// ---------------------------------------------------------------- the connection: /api/sdk/v1/connect

const HELLO_MS = 5000;
const PING_MS = 20_000;
const MAX_MESSAGE = 512 * 1024;
const MAX_STRANGERS = 30; // connections that have not said their key yet
const MAX_BAD = 20;
/** One connection per app: a newer one takes over. */
const lines = new Map<string, ws.WsConn>();
let strangers = 0;
keys.onRemoved((id) => {
  const c = lines.get(id);
  lines.delete(id);
  if (c) c.send(JSON.stringify({ type: 'error', code: 'bad_key', message: 'This key was removed in Kriya.' })), c.close(4401, 'key removed');
});

export function upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, ip: string): boolean {
  const p = (req.url ?? '').split('?')[0]!;
  if (p !== '/api/sdk' && !p.startsWith('/api/sdk/')) return false;
  if (p !== `${PREFIX}connect`) return ws.refuse(socket, 404, 'no WebSocket here'), true;
  if (strangers >= MAX_STRANGERS) return ws.refuse(socket, 429, 'Too many connections. Try again in a moment.'), true;
  const c = ws.accept(req, socket, head, { maxText: MAX_MESSAGE, maxBinary: 0 });
  if (!c) return true;
  let app: App | null = null;
  let w: appWorker.AppWorker | null = null;
  let wrong = 0;
  let alive = true;
  let waits = true;
  strangers++;
  const known = () => void (waits && ((waits = false), strangers--, clearTimeout(late)));
  const send: appWorker.Send = (m) => {
    if (c.buffered > 8 * 1024 * 1024) return c.close(4408, 'too slow');
    c.send(JSON.stringify(m));
  };
  const no = (e: unknown) => {
    const { code, message } = plain(e);
    send({ type: 'error', code, message });
  };
  const late = setTimeout(() => (no(new SdkError('no_key', 'Say hello with your key within 5 seconds.')), c.close(4401, 'no hello')), HELLO_MS);
  const ping = setInterval(() => {
    if (!alive) return c.close(4408, 'no answer');
    alive = false;
    c.ping();
  }, PING_MS);
  ping.unref();
  c.on('pong', () => (alive = true));
  c.on('close', () => {
    known();
    clearInterval(ping);
    if (app && lines.get(app.id) === c) lines.delete(app.id);
    w?.detach(send);
  });
  c.on('text', (text: string) => {
    if (c.closed) return;
    alive = true;
    void (async () => {
      let m: any = null;
      try {
        m = JSON.parse(text);
      } catch {
        /* said below */
      }
      if (!app) {
        try {
          if (m?.type !== 'hello') throw new SdkError('no_key', 'The first message is hello, with your key.');
          const a = keys.check(m.key, ip);
          if (m.version !== undefined && Number(m.version) !== 1) throw new SdkError('bad_request', 'This Kriya knows version 1 of the SDK.');
          app = a;
        } catch (e) {
          no(e);
          return c.close(4401, 'no');
        }
        known();
        const old = lines.get(app.id);
        lines.set(app.id, c);
        if (old) old.send(JSON.stringify({ type: 'error', code: 'busy', message: 'The app connected again from somewhere else.' })), old.close(4409, 'replaced');
        send({ type: 'welcome', app: { id: app.id, name: app.name }, permissions: app.permissions, sdk: 1 });
        if (app.permissions.includes('listen')) speech.warm();
        if (app.permissions.includes('worker')) (w = appWorker.workerOf(app)).attach(send);
        return;
      }
      try {
        if (typeof m?.type !== 'string') throw new SdkError('bad_request', 'Send a JSON object with a type.');
        if (!CALLS[m.type]) throw new SdkError('bad_request', m.type === 'hello' ? 'You are already connected.' : 'Kriya does not know this type of message.');
        keys.need(app, 'worker');
        await CALLS[m.type]!(w!, m);
      } catch (e) {
        no(e);
        if (e instanceof SdkError && e.code === 'bad_request' && ++wrong >= MAX_BAD) c.close(4400, 'too many wrong messages');
      }
    })();
  });
  return true;
}
const CALLS: Record<string, ((w: appWorker.AppWorker, m: any) => unknown) | undefined> = Object.assign(Object.create(null), {
  'tools.declare': (w: appWorker.AppWorker, m: any) => w.declare(m.tools),
  'worker.start': (w: appWorker.AppWorker, m: any) => w.start(m),
  'worker.send': (w: appWorker.AppWorker, m: any) => w.ask(m),
  'worker.stop': (w: appWorker.AppWorker) => w.stop(),
  'tool.result': (w: appWorker.AppWorker, m: any) => w.result(m),
});

// ---------------------------------------------------------------- the owner's page (one.ts: signed in, from the panel)

/** /api/one/sdk/apps: list, make, remove. `user`: throws unless the signed-in user asks from Kriya's own page. */
export async function ownerRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, user: () => void, json: Json, readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>): Promise<boolean> {
  if (p !== '/api/one/sdk/apps' && !p.startsWith('/api/one/sdk/apps/')) return false;
  res.setHeader('cache-control', 'no-store');
  user();
  const id = p.slice('/api/one/sdk/apps/'.length);
  try {
    if (p === '/api/one/sdk/apps' && req.method === 'GET') return json(res, 200, { apps: keys.list().map((a) => ({ ...a, connected: lines.has(a.id), worker: appWorker.stateOf(a.id) })) }), true;
    if (p === '/api/one/sdk/apps' && req.method === 'POST') return json(res, 200, keys.create(await readJson(req, 4096))), true;
    if (id && req.method === 'DELETE') return json(res, keys.remove(id) ? 200 : 404, { apps: keys.list() }), true;
    return json(res, 404, { error: 'not found' }), true;
  } catch (e) {
    if (e instanceof SdkError) return json(res, e.status, { error: e.message }), true;
    throw e;
  }
}
