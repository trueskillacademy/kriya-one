import { Readable } from 'node:stream';

// Between Node (or Google's functions-framework, which has read the body already) and the web's Request and Response.

export const BODY_MAX = 256 * 1024;

/** The app's own address, or a preview of the same site. Everything else the caller may have made up: the own one. */
export function originFor(headers, { origin, site }) {
  const host = (headers.get('x-fh-requested-host') ?? headers.get('x-forwarded-host') ?? '').toLowerCase();
  const preview = host.startsWith(`${site}--`) && /^[a-z0-9-]+\.web\.app$/.test(host);
  return preview ? `https://${host}` : origin;
}

/** How often in one minute. In this instance's memory: with at most three instances, at most three times as often. */
export function createLimiter({ now = Date.now, keys = 5000 } = {}) {
  const seen = new Map();
  return {
    size: () => seen.size,
    ok(key, most) {
      const s = seen.get(key);
      if (s && now() - s.from < 60_000) return ++s.n <= most;
      seen.delete(key);
      if (seen.size >= keys) seen.delete(seen.keys().next().value);
      seen.set(key, { from: now(), n: 1 });
      return true;
    },
  };
}

export const listener = (handle) => async (req, res) => {
  const gone = new AbortController();
  res.on('close', () => gone.abort());
  try {
    let body = req.rawBody;
    if (!body && !['GET', 'HEAD'].includes(req.method)) {
      const parts = [];
      let n = 0;
      for await (const d of req) {
        if ((n += d.length) > BODY_MAX) break;
        parts.push(d);
      }
      body = n > BODY_MAX ? { length: n } : Buffer.concat(parts);
    }
    if (body?.length > BODY_MAX) return void res.writeHead(413, { connection: 'close' }).end();
    const headers = new Headers();
    for (let i = 0; i < req.rawHeaders.length; i += 2) if (!req.rawHeaders[i].startsWith(':')) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
    const r = await handle(new Request(`http://server${req.originalUrl ?? req.url}`, { method: req.method, headers, signal: gone.signal, ...(body?.length ? { body } : {}) }));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (r.body) Readable.fromWeb(r.body).on('error', () => res.destroy()).pipe(res);
    else res.end();
  } catch (e) {
    console.error(JSON.stringify({ severity: 'ERROR', event: 'failed', kind: e?.name ?? 'Error' })); // never what was sent
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
};
