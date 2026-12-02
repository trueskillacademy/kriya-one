import type http from 'node:http';

// Kriya One's webhook triggers for automations (the launchpad's public /hooks/automations/<agent>/<id>, without a
// launchpad): POST /hooks/<au_…> on the panel's own port, before sign-in, with the automation's secret
// (x-kriya-token header, a bearer, or ?token=). The secret is the whole credential, compared in constant time by
// automations.ts; bad calls are counted per caller and too many get 429 (as the launchpad does).
//
// The panel's port listens on 127.0.0.1, so a caller outside this machine needs a public URL in front of it. Kriya One
// settings → Automations → Webhook address picks one:
//   funnel   Tailscale Funnel on the host (deploy/one/reach.sh runs `tailscale funnel` for /kriya-<name>/hooks only,
//            on its own port, so nothing else on the machine goes public); the host's name comes back from reach.sh
//   url      the user's own public URL: their reverse proxy forwards <url>/<id> to http://127.0.0.1:<port>/hooks/<id>
//   off      only this machine (http://localhost:<port>/hooks/<id>)
// The mode lives in $UPA_HOME/.one/hooks.json; what the host did (reach.sh, through `docker exec -u upa`) in
// $UPA_HOME/.one/reach-host.json. Both are the server's own files (one.ts readOwn: a planted one is ignored).

export type HooksConf = { mode: 'off' | 'funnel' | 'url'; url: string | null };
type Own = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
export type HostReport = { funnel?: { url?: string; at?: string; error?: string }; tailscale?: { host?: string; at?: string; error?: string }; caddy?: { at?: string; error?: string } };

export class HooksError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const AID = /^au_[a-f0-9]{10}$/;
export const LIMITS = { perHookPerMin: 30, badPerAddrPer10Min: 20 };
let own: Own | null = null;

export const init = (o: Own) => void (own = o);
export const conf = (): HooksConf => {
  const c = own?.read<HooksConf>('hooks.json');
  return c && ['off', 'funnel', 'url'].includes(c.mode) ? { mode: c.mode, url: typeof c.url === 'string' ? c.url : null } : { mode: 'off', url: null };
};
export const hostReport = (): HostReport => own?.read<HostReport>('reach-host.json') ?? {};

/** The public URL a webhook path goes under (no trailing /), or null while there is none yet. */
export function publicBase(c = conf(), r = hostReport()): string | null {
  if (c.mode === 'url') return c.url;
  if (c.mode === 'funnel') return r.funnel?.url && /^https:\/\/[^\s/]+(\/[\w./-]*)?$/.test(r.funnel.url) ? r.funnel.url.replace(/\/+$/, '') : null;
  return null;
}

/** Settings: the webhook address. A URL is https:// (a webhook carries its secret), with no query or fragment. */
export function setConf(b: { mode?: unknown; url?: unknown }) {
  const mode = String(b.mode ?? '');
  if (mode === 'off' || mode === 'funnel') return own!.write('hooks.json', { mode, url: null }), conf();
  if (mode !== 'url') throw new HooksError('the webhook address is off, funnel or url');
  let u: URL;
  try {
    u = new URL(String(b.url ?? '').trim());
  } catch {
    throw new HooksError('give the public address, e.g. https://hooks.example.com/kriya');
  }
  if (u.protocol !== 'https:') throw new HooksError('a public webhook address is https:// (the secret travels with every call)');
  if (u.search || u.hash || u.username || u.password) throw new HooksError('the address has no ?query, #fragment or user:password');
  own!.write('hooks.json', { mode, url: u.toString().replace(/\/+$/, '') });
  return conf();
}

// ---------------------------------------------------------------- the public route

const calls = new Map<string, number[]>();
function over(key: string, max: number, ms: number, now = Date.now()) {
  const w = (calls.get(key) ?? []).filter((t) => now - t < ms);
  calls.set(key, w);
  return w.length >= max;
}
function note(key: string, now = Date.now()) {
  const w = calls.get(key) ?? [];
  w.push(now);
  if (w.length > 1000) w.shift();
  calls.set(key, w);
  if (calls.size > 5000) calls.delete(calls.keys().next().value!);
}
export const resetLimits = () => calls.clear();

async function rawBody(req: http.IncomingMessage, limit = 256 * 1024) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HooksError('payload too large (256 KB at most)', 413);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const send = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** POST /hooks/<au_…> (and /hooks/automations/<anything>/<au_…>, the launchpad's shape). True when handled. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  const p = url.pathname;
  if (p !== '/hooks' && !p.startsWith('/hooks/')) return false;
  const parts = p.split('/').filter(Boolean);
  const id = parts.at(-1) ?? '';
  const shapeOk = AID.test(id) && (parts.length === 2 || (parts.length === 4 && parts[1] === 'automations'));
  // Funnel and reverse proxies pass the caller in x-forwarded-for; a direct caller is the socket.
  const addr = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0]!.trim();
  try {
    if (!shapeOk) throw new HooksError('not found', 404);
    if (req.method !== 'POST') throw new HooksError('POST the payload', 405);
    if (over(`bad:${addr}`, LIMITS.badPerAddrPer10Min, 600_000)) throw new HooksError('too many bad webhook calls: wait a few minutes', 429);
    const token = String(req.headers['x-kriya-token'] ?? req.headers.authorization?.replace(/^Bearer\s+/i, '') ?? url.searchParams.get('token') ?? '');
    if (!token) {
      note(`bad:${addr}`);
      throw new HooksError('send the webhook secret (x-kriya-token header)', 401);
    }
    if (over(`hook:${id}`, LIMITS.perHookPerMin, 60_000)) throw new HooksError('this webhook was called too often: at most 30 times a minute', 429);
    const text = await rawBody(req);
    let payload: unknown = null;
    if (text) {
      const type = String(req.headers['content-type'] ?? '');
      if (/json/.test(type) || /^\s*[[{]/.test(text)) {
        try {
          payload = JSON.parse(text);
        } catch {
          throw new HooksError('invalid JSON');
        }
      } else payload = /x-www-form-urlencoded/.test(type) ? Object.fromEntries(new URLSearchParams(text)) : { text };
    }
    const a = await import('./automations.ts');
    let r;
    try {
      r = a.webhook(id, token, payload);
    } catch (e) {
      if (e instanceof a.AutomationError && (e.status === 401 || e.status === 404)) {
        note(`bad:${addr}`);
        throw new HooksError(e.status === 401 ? 'bad webhook secret' : 'no such webhook', e.status);
      }
      throw e;
    }
    note(`hook:${id}`);
    send(res, 202, { ok: true, run_id: r.run_id, status: r.status });
  } catch (e) {
    if (e instanceof HooksError) send(res, e.status, { error: e.message });
    else send(res, 500, { error: (e as Error).message });
  }
  return true;
}

/** Each webhook automation's public URL (or the local one), for the settings' Automations list. */
export function urlFor(id: string, localBase: string) {
  const pub = publicBase();
  return { url: `${pub ?? `${localBase}/hooks`}/${id}`, public: !!pub };
}
