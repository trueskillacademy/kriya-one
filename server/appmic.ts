import type http from 'node:http';
import { bus } from './bus.ts';
import { listTools } from './tools.ts';

// Which installed apps may use the microphone in Kriya's desktop app: the person says yes once for each, in Kriya's own
// window (web/app/appmic.js), and takes it back in Settings → Sign-ins → Connected apps. Kept in .one/appmic.json, changed
// only with the panel's key, which no app's page has. How an app then gets the sound, and why no other page can: appmic.js.

type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
const FILE = 'appmic.json';
let io: Io | null = null;
let at: Record<string, string> = {}; // slug → when the person said yes

export function init(o: Io) {
  io = o;
  const was = io.read<{ apps?: Record<string, unknown> }>(FILE)?.apps ?? {};
  at = Object.fromEntries(Object.entries(was).filter((x): x is [string, string] => /^[\w-]{1,64}$/.test(x[0]) && typeof x[1] === 'string'));
}
const save = () => {
  io?.write(FILE, { apps: at });
  bus.publish({ type: 'settings' }); // a page where such an app listens asks again at once
};

/** An app that is gone took its yes with it: another one under the same name asks for itself. */
bus.on('event', (e: { type?: string }) => {
  if (e?.type !== 'tools') return;
  const gone = Object.keys(at).filter((s) => !listTools().some((t) => t.slug === s));
  if (!gone.length) return;
  for (const s of gone) delete at[s];
  save();
});

export const allowed = () => Object.keys(at);
const view = () => ({ apps: Object.entries(at).map(([slug, since]) => ({ slug, name: listTools().find((t) => t.slug === slug)?.name ?? slug, since })) });

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
/** /api/one/mic-apps: list, allow, take back. `user`: throws unless the signed-in user asks from Kriya's own page. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, user: () => void, json: Json, readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>): Promise<boolean> {
  if (p !== '/api/one/mic-apps' && !p.startsWith('/api/one/mic-apps/')) return false;
  res.setHeader('cache-control', 'no-store');
  user();
  const slug = decodeURIComponent(p.slice('/api/one/mic-apps/'.length));
  if (!slug && req.method === 'GET') return json(res, 200, view()), true;
  if (!slug && req.method === 'POST') {
    const want = String((await readJson(req, 4096))?.slug ?? '');
    const t = listTools().find((x) => x.slug === want && x.app && !x.error);
    if (!t) return json(res, 404, { error: 'This app is not installed.' }), true;
    at[t.slug] ??= new Date().toISOString();
    return save(), json(res, 200, view()), true;
  }
  if (slug && req.method === 'DELETE') {
    if (!Object.hasOwn(at, slug)) return json(res, 404, { error: 'This app has no microphone to take back.' }), true;
    delete at[slug];
    return save(), json(res, 200, view()), true;
  }
  return json(res, 404, { error: 'not found' }), true;
}
