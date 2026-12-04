// A stand-in for the upa server, enough to drive the tool end to end: the agent API the MCP calls
// (canvas_open_tool/show/set_state/get_state), the browser side of the bridge (/api/canvas/<id>, /api/events,
// /_upa/bridge.js), the tool app under /tools/file-downloader/app/, a panel page that frames an item the way the
// control panel does, and /files with the same rules as upa's (roots, content types, ranges, ?download).
// Like upa's canvas origin (server/canvasorigin.ts), a tool app opened on its own is redirected under a canvas token
// (/_c/<token>/…): what it loads and calls goes under that token, and it follows /_c/<token>/_upa/events.
// Usage: import { startStub } from './stub-upa.mjs'
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const UPA_REPO = path.resolve(import.meta.dirname, '../../..'); // the repo this tool ships in
const HOME = path.resolve(process.env.UPA_HOME || path.join(os.homedir(), 'UnifiedAssistant'));
const TOOL_DIR = path.resolve(import.meta.dirname, '..');
// Copied from upa server/http.ts: .m4a (and anything else missing) goes out as application/octet-stream.
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const ROOTS = [HOME, path.join(UPA_REPO, 'tools')];

function sendFile(req, res, file, opts = {}) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return void res.writeHead(404).end('not found');
  }
  if (st.isDirectory()) return sendFile(req, res, path.join(file, 'index.html'), opts);
  const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const headers = { 'content-type': type, 'cache-control': 'no-cache' };
  if (opts.download) headers['content-disposition'] = `attachment; filename="${path.basename(file).replace(/"/g, '')}"`;
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && st.size > 0) {
    const start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) });
    return void fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'content-length': String(st.size), 'accept-ranges': 'bytes' });
  if (req.method === 'HEAD') return void res.end();
  fs.createReadStream(file).pipe(res);
}

function allowedFile(p) {
  const abs = path.resolve(p);
  let real = abs;
  try {
    real = fs.realpathSync(abs);
  } catch {}
  return ROOTS.some((r) => real === r || real.startsWith(r + path.sep)) ? abs : null;
}

// The control panel's iframe (web/app.js renderItem): no sandbox, allow="clipboard-write; fullscreen; autoplay",
// and it forwards canvas.state events to the frame with postMessage.
const PANEL = (src, itemId) => `<!doctype html><meta charset="utf-8"><title>panel</title><link rel="icon" href="data:,">
<style>html,body{margin:0;height:100%;background:#111}iframe{border:0;width:100%;height:100%;display:block}</style>
<iframe class="frame" src="${src}" allow="clipboard-write; fullscreen; autoplay"></iframe>
<script>
  const f = document.querySelector('iframe');
  const es = new EventSource('/api/events');
  es.onmessage = (ev) => { const e = JSON.parse(ev.data); if (e.type === 'canvas.state' && e.itemId === ${JSON.stringify(itemId)}) f.contentWindow.postMessage({ upa: 'state', itemId: e.itemId, state: e.state }, '*'); };
</script>`;

export async function startStub({ token = 'test-token', toolRegistered = true, linksOn = true } = {}) {
  const items = new Map();
  const calls = [];
  const links = new Map();
  const sse = new Set();
  let n = 0;
  const publish = (e) => {
    for (const r of sse) r.write(`data: ${JSON.stringify(e)}\n\n`);
  };
  const setState = (id, patch, replace, from) => {
    const it = items.get(id);
    if (!it) throw Object.assign(new Error(`unknown item ${id}`), { status: 404 });
    it.state = replace ? patch : { ...it.state, ...patch };
    publish({ type: 'canvas.state', itemId: id, state: it.state, from });
    return it.state;
  };
  const verbs = {
    canvas_open_tool(a) {
      if (!toolRegistered || a.tool !== 'file-downloader') throw Object.assign(new Error(`no tool "${a.tool}" (see list_tools)`), { status: 400 });
      let it = a.item_id ? items.get(a.item_id) : null;
      if (a.item_id && !it) throw Object.assign(new Error(`unknown item ${a.item_id}`), { status: 404 });
      if (!it) {
        it = { id: `c${++n}`, kind: 'tool', title: a.title, state: {}, versions: 0 };
        items.set(it.id, it);
      }
      it.title = a.title ?? it.title;
      if (a.state) (it.state = a.state), it.versions++;
      publish({ type: 'canvas.state', itemId: it.id, state: it.state, from: 'agent' });
      return { item_id: it.id, version: it.versions, url: `/tools/file-downloader/app/?item=${it.id}` };
    },
    canvas_show(a) {
      const it = { id: `c${++n}`, kind: 'page', title: a.title, state: {}, versions: 1, folder: a.folder };
      items.set(it.id, it);
      return { item_id: it.id, version: 1, url: `/canvas/${it.id}/v1/index.html` };
    },
    canvas_set_state: (a) => ({ state: setState(a.item_id, a.state, a.replace, 'agent') }),
    // Stable file links (upa server/filelinks.ts): an id + signature per file, served at /dl/<id>.<sig>/<name>.
    file_link_create(a) {
      if (!linksOn) throw Object.assign(new Error('unknown verb file_link_create'), { status: 404 });
      const f = allowedFile(a.path);
      if (!f || !fs.statSync(f, { throwIfNoEntry: false })?.isFile()) throw Object.assign(new Error('refused'), { status: 403 });
      const id = crypto.randomBytes(16).toString('base64url'), sig = crypto.randomBytes(32).toString('base64url');
      const l = { id, sig, path: f, name: path.basename(f), expires: new Date(Date.now() + (a.days ?? 7) * 86400_000).toISOString() };
      links.set(id, l);
      return { id, path: f, name: l.name, url: `/dl/${id}.${sig}/${encodeURIComponent(l.name)}`, expires: l.expires };
    },
    file_link_revoke(a) {
      let n = 0;
      for (const [id, l] of links) if (a.id ? id === a.id : l.path === path.resolve(a.path)) (links.delete(id), n++);
      return { revoked: n };
    },
    canvas_get_state(a) {
      const it = items.get(a.item_id);
      if (!it) throw Object.assign(new Error(`unknown item ${a.item_id}`), { status: 404 });
      return { id: it.id, closed: false, state: it.state };
    },
  };

  const json = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const body = (req) => new Promise((r) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => r(b ? JSON.parse(b) : {}));
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let p = url.pathname;
    const under = p.match(/^\/_c\/[\w-]{32}(\/.*)$/);
    if (under) p = under[1] === '/_upa/events' ? '/api/events' : under[1];
    try {
      // A tab opened on the tool app's plain URL: to a fresh token, as upa does.
      if (!under && req.headers['sec-fetch-dest'] === 'document' && /^\/tools\/file-downloader\/app\//.test(p)) {
        return void res.writeHead(302, { location: `/_c/${crypto.randomBytes(24).toString('base64url')}${p}${url.search}` }).end();
      }
      let m;
      if ((m = p.match(/^\/api\/agent\/(\w+)$/)) && req.method === 'POST') {
        const args = await body(req);
        calls.push({ verb: m[1], args, auth: req.headers.authorization });
        if (req.headers.authorization !== `Bearer ${token}`) return json(res, 401, { error: 'bad token' });
        if (!verbs[m[1]]) return json(res, 404, { error: `no verb ${m[1]}` });
        return json(res, 200, verbs[m[1]](args));
      }
      if ((m = p.match(/^\/api\/canvas\/(\w+)$/))) {
        const it = items.get(m[1]);
        return it ? json(res, 200, { id: it.id, title: it.title, kind: it.kind, state: it.state }) : json(res, 404, { error: 'no such item' });
      }
      if ((m = p.match(/^\/api\/canvas\/(\w+)\/state$/)) && req.method === 'POST') {
        const b = await body(req);
        return json(res, 200, { state: setState(m[1], b.state ?? {}, !!b.replace, 'ui') });
      }
      if (p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write('retry: 2000\n\n');
        sse.add(res);
        req.on('close', () => sse.delete(res));
        return;
      }
      if (p === '/_upa/bridge.js') return sendFile(req, res, path.join(UPA_REPO, 'web', 'bridge.js'));
      // The self-hosted fonts (server/http.ts /_upa/fonts/): canvas pages load no outside fonts.
      if (p.startsWith('/_upa/fonts/') && /^[\w.-]+$/.test(p.slice(12))) return sendFile(req, res, path.join(UPA_REPO, 'web', 'fonts', p.slice(12)));
      if ((m = p.match(/^\/tools\/file-downloader\/app(\/.*)?$/))) {
        if (!m[1]) return void res.writeHead(301, { location: `${p}/${url.search}` }).end();
        const f = path.join(TOOL_DIR, 'app', decodeURIComponent(m[1]));
        if (!f.startsWith(path.join(TOOL_DIR, 'app'))) return void res.writeHead(404).end();
        return sendFile(req, res, f);
      }
      if (p === '/panel') return res.writeHead(200, { 'content-type': 'text/html' }).end(PANEL(`/tools/file-downloader/app/?item=${url.searchParams.get('item')}`, url.searchParams.get('item')));
      // A stable link: only on the panel's own origin (never under a canvas token).
      if (!under && (m = p.match(/^\/dl\/([\w-]{22})\.([\w-]{43})(?:\/[^/]*)?$/))) {
        const l = links.get(m[1]);
        if (!l || l.sig !== m[2] || Date.parse(l.expires) <= Date.now()) return json(res, 404, { error: 'this download link is unknown, expired or revoked' });
        return sendFile(req, res, l.path, { download: true });
      }
      if (p === '/files') {
        const f = allowedFile(url.searchParams.get('path') ?? '');
        if (!f) return json(res, 403, { error: 'that file is outside the folders the UI may read' });
        return sendFile(req, res, f, { download: url.searchParams.has('download') });
      }
      res.writeHead(404).end('not found');
    } catch (e) {
      json(res, e.status ?? 500, { error: e.message });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, items, calls, token, links,
    close: () => {
      for (const r of sse) r.destroy();
      server.closeAllConnections?.();
      server.close();
    },
  };
}
