import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { webManifest } from './brand.ts';
import { paths } from './config.ts';
import { atomicWrite } from './store.ts';

// Kriya One installed as an app (the PWA; 0.4.7 N15 + N16). Two things are kept in state/app-install.json:
//   asked:     { [user]: ISO time }: the "Install Kriya One as an app" dialog was shown to that user and closed (any
//              way: installed, Not now, Esc). The chat's first open after setup shows it once (web/appinstall.js); the
//              ⋯ menu's "Install as app" opens it again any time.
//   installed: { here?, elsewhere? }: an installed app window (display-mode standalone) or the browser's appinstalled
//              event reported in. "here" when it came from this machine's own browser (the request's Host is
//              localhost / 127.0.0.1 / [::1]): what the installer's desktop shortcut asks before it tidies itself away
//              (GET /api/one/status → appInstalled, no sign-in: deploy/one/install.sh, install.ps1).
//   GET  /api/app-install            { ask, installed, here, name, short }: ask is true once setup is done and this user wasn't asked
//   POST /api/app-install/asked      this user closed the dialog (the first time is kept)
//   POST /api/app-install/installed  { platform? }: an installed app reported in (the first time is kept, last updated)

export type Installed = { at: string; last: string; platform: string };
export type Record = { asked: { [user: string]: string }; installed: { here?: Installed; elsewhere?: Installed } };

/** The user: the staff member's uid, or "owner" (the password login), as help.ts userKey. */
export const userKey = (uid: string | null | undefined) => (uid && /^u_[a-f0-9]{4,40}$/.test(uid) ? uid : 'owner');

const file = () => path.join(paths.state, 'app-install.json');

/** A record from whatever the file holds: anything broken counts as nothing recorded. */
export function normalise(j: unknown): Record {
  const o = j && typeof j === 'object' && !Array.isArray(j) ? (j as { [k: string]: unknown }) : {};
  const asked: Record['asked'] = {};
  if (o.asked && typeof o.asked === 'object' && !Array.isArray(o.asked)) {
    for (const [k, v] of Object.entries(o.asked)) if (typeof v === 'string') asked[k] = v;
  }
  const inst = (x: unknown): Installed | undefined => {
    const r = x as Partial<Installed> | null;
    return r && typeof r === 'object' && typeof r.at === 'string' ? { at: r.at, last: typeof r.last === 'string' ? r.last : r.at, platform: typeof r.platform === 'string' ? r.platform : '' } : undefined;
  };
  const i = (o.installed ?? {}) as { here?: unknown; elsewhere?: unknown };
  const installed: Record['installed'] = {};
  const here = inst(i.here);
  const elsewhere = inst(i.elsewhere);
  if (here) installed.here = here;
  if (elsewhere) installed.elsewhere = elsewhere;
  return { asked, installed };
}

function read(): Record {
  try {
    return normalise(JSON.parse(fs.readFileSync(file(), 'utf8')));
  } catch {
    return normalise(null);
  }
}
function write(r: Record) {
  fs.mkdirSync(paths.state, { recursive: true });
  atomicWrite(file(), JSON.stringify(r, null, 2));
}

/** The dialog's state for this user: ask once setup is done and they weren't asked yet. */
export function view(uid: string | null | undefined, setupDone: boolean) {
  const r = read();
  const m = webManifest();
  return { ask: setupDone && !r.asked[userKey(uid)], installed: !!(r.installed.here || r.installed.elsewhere), here: !!r.installed.here, name: m.name, short: m.short_name };
}

/** Pure: the record with this user asked (the first time kept). */
export function withAsked(r: Record, user: string, now = new Date()): Record {
  if (r.asked[user]) return r;
  return { ...r, asked: { ...r.asked, [user]: now.toISOString() } };
}
export function markAsked(uid?: string | null) {
  const before = read();
  const after = withAsked(before, userKey(uid));
  if (after !== before) write(after);
  return { ask: false };
}

/** A platform as the page reports it: a short word, nothing else kept. */
export const cleanPlatform = (p: unknown) => (typeof p === 'string' && /^[a-z]{2,12}$/.test(p) ? p : '');

/** Pure: the record with an installed app reported (here: from this machine's own browser). */
export function withInstalled(r: Record, here: boolean, platform: string, now = new Date()): Record {
  const k = here ? 'here' : 'elsewhere';
  const t = now.toISOString();
  const was = r.installed[k];
  return { ...r, installed: { ...r.installed, [k]: { at: was?.at ?? t, last: t, platform: platform || was?.platform || '' } } };
}
export function markInstalled(here: boolean, platform: unknown) {
  const before = read();
  // Once a day is enough for "last": an app window reports each time it opens.
  const was = before.installed[here ? 'here' : 'elsewhere'];
  if (was && Date.now() - Date.parse(was.last) < 86_400_000 && (!cleanPlatform(platform) || was.platform === cleanPlatform(platform))) return { ok: true, here };
  write(withInstalled(before, here, cleanPlatform(platform)));
  return { ok: true, here };
}

/** Whether an app was installed from this machine's own browser (the desktop shortcut's question). */
export const installedHere = () => !!read().installed.here;

/** The request came to this machine's loopback name (the installer's http://localhost:PORT), not over the LAN or HTTPS. */
export function fromThisMachine(req: http.IncomingMessage): boolean {
  const host = String(req.headers.host ?? '').toLowerCase();
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.replace(/:\d+$/, '');
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]';
}

// ---------------------------------------------------------------- routes

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, uid: string | undefined, setupDone: boolean, json: Json, readJson: (req: http.IncomingMessage) => Promise<{ [k: string]: unknown }>): Promise<boolean> {
  if (!p.startsWith('/api/app-install')) return false;
  const method = req.method ?? 'GET';
  if (p === '/api/app-install' && method === 'GET') return json(res, 200, view(uid, setupDone)), true;
  if (p === '/api/app-install/asked' && method === 'POST') return json(res, 200, markAsked(uid)), true;
  if (p === '/api/app-install/installed' && method === 'POST') {
    const b = await readJson(req).catch(() => ({}) as { [k: string]: unknown });
    return json(res, 200, markInstalled(fromThisMachine(req), b.platform)), true;
  }
  return json(res, 404, { error: 'not found' }), true;
}
