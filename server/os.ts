import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as desk from './osdesk.ts';
import * as universe from './universe.ts';
import { NAME } from './universeapps.ts';
import { UniverseError } from './universebridge.ts';

// The OS view's own calls: /api/os/<part>/... goes to the file of that part, after the same checks as /api/universe/*
// (signed in, the panel's own token, switched on). /api/os/choice is the one call that works while it is off: the question
// at the end of setup (osdesk.ts), which turns it on.

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadJson = (req: http.IncomingMessage, limit?: number) => Promise<any>;
export interface Who {
  owner: boolean;
  panel: boolean;
}
/** A part answers the call and returns true; false: it has no such call. */
export type Route = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, who: Who, json: Json, readJson: ReadJson) => Promise<boolean>;

/** The parts that come with other files. One that isn't there answers 404. */
const FILES: Record<string, string> = { files: 'osfiles.ts', newapp: 'osnewapp.ts' };
interface Part {
  route: Route;
  /** Called once, when Kriya's state is loaded. */
  init?: () => unknown;
}
const loaded = new Map<string, Promise<Part | null>>([['desk', Promise.resolve({ route: desk.route })]]);
function part(name: string): Promise<Part | null> {
  let p = loaded.get(name);
  if (!p && Object.hasOwn(FILES, name)) {
    const f = path.join(import.meta.dirname, FILES[name]!);
    p = fs.existsSync(f) ? import(pathToFileURL(f).href).then((m) => m as Part) : Promise.resolve(null);
    loaded.set(name, p);
  }
  return p ?? Promise.resolve(null);
}

/** After store.load(). One part's mistake keeps neither Kriya nor the other parts from starting. */
export async function init() {
  for (const name of Object.keys(FILES)) {
    try {
      await (await part(name))?.init?.();
    } catch (e) {
      console.error(`os ${name}: not started:`, e);
    }
  }
}

const signedIn = (who: Who): UniverseError | null =>
  !who.owner ? new UniverseError(401, 'signed_out', 'Sign in to Kriya first.') : !who.panel ? new UniverseError(403, 'refused', `Only Kriya’s own window may use ${NAME}.`) : null;

export async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, json: Json, readJson: ReadJson, who: Who): Promise<boolean> {
  const m = url.pathname.match(/^\/api\/os\/([a-z]+)(?:\/|$)/);
  if (!m) return false;
  res.setHeader('cache-control', 'no-store');
  try {
    const no = signedIn(who);
    if (no) throw no;
    if (m[1] === 'choice' && url.pathname === '/api/os/choice' && req.method === 'POST') return json(res, 200, await desk.choose((await readJson(req, 4096))?.view)), true;
    if (!universe.isOn()) throw new UniverseError(404, 'off', `${NAME} is off. Turn it on in Settings.`);
    const r = await part(m[1]!);
    if (r && (await r.route(req, res, url, who, json, readJson))) return true;
    throw new UniverseError(404, 'not_found', 'not found');
  } catch (e) {
    const c = e as { status?: number; code?: string; message: string };
    const status = typeof c.status === 'number' ? c.status : 500;
    if (status === 500) console.error(`os ${url.pathname}:`, e);
    if (res.headersSent) return res.end(), true;
    return json(res, status, { error: c.message, code: typeof c.code === 'string' ? c.code : status === 400 ? 'bad_request' : 'error' }), true;
  }
}
