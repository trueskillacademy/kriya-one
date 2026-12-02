// A local web app for the network-capture tests (netcapture.browser.mjs; `node test/apisite.mjs` to look at it): a
// login form with a CSRF field that sets an HttpOnly session cookie, an app page that carries a per-session CSRF token
// in a meta tag and fetches a bearer token into localStorage, and an API (list / get / search / create) that wants the
// cookie and the bearer token, and the CSRF header for a create. Plus a telemetry call the generator must leave out.
import crypto from 'node:crypto';
import http from 'node:http';

const rnd = () => crypto.randomBytes(16).toString('hex');
const page = (title, body, script = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${body.meta ?? ''}
<style>body{font:16px system-ui,sans-serif;margin:24px}button{font:inherit;margin:4px}#out{margin-top:12px;padding:8px;background:#eef;white-space:pre-wrap}</style></head>
<body>${body.html ?? body}<div id="out"></div><script>${script}</script></body></html>`;

export function startApiSite({ user = 'demo', password = 'pw-test' } = {}) {
  const sessions = new Map(); // sid → { csrf, token }
  const loginCsrf = new Set();
  const items = [
    { id: 101, name: 'Blue widget', qty: 4, created: '2026-10-01' },
    { id: 102, name: 'Red gadget', qty: 0, created: '2026-10-03' },
    { id: 103, name: 'Green gizmo', qty: 12, created: '2026-10-07' },
  ];
  let next = 104;
  const log = [];
  const sidOf = (req) => (req.headers.cookie ?? '').match(/(?:^|;\s*)sid=(\w+)/)?.[1];
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    let body = '';
    for await (const c of req) body += c;
    log.push({ method: req.method, path: u.pathname, headers: { ...req.headers }, body });
    const send = (status, obj, extra = {}) => res.writeHead(status, { 'content-type': 'application/json', ...extra }).end(JSON.stringify(obj));
    const html = (s, extra = {}) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...extra }).end(s);
    const sess = sessions.get(sidOf(req));
    if (u.pathname === '/login') {
      if (req.method === 'POST') {
        const f = new URLSearchParams(body);
        if (!loginCsrf.delete(f.get('csrf'))) return html(page('Log in', '<h1>Form expired</h1>'));
        if (f.get('username') !== user || f.get('password') !== password) return html(page('Log in', '<h1>Wrong username or password</h1>'));
        const sid = rnd();
        sessions.set(sid, { csrf: rnd(), token: `tk_${rnd()}` });
        return res.writeHead(303, { location: '/app', 'set-cookie': `sid=${sid}; Path=/; HttpOnly; SameSite=Lax` }).end();
      }
      const c = rnd();
      loginCsrf.add(c);
      return html(page('Log in', `<h1>Log in</h1><form method="post" action="/login"><input type="hidden" name="csrf" value="${c}">
        <p><label>Username <input name="username" autocomplete="username"></label></p><p><label>Password <input type="password" name="password"></label></p><button>Sign in</button></form>`));
    }
    if (u.pathname === '/app') {
      if (!sess) return res.writeHead(302, { location: '/login' }).end();
      return html(page('Inventory', { meta: `<meta name="csrf-token" content="${sess.csrf}">`, html: `<h1>Inventory</h1>
        <p><button id="load">Load items</button> <button id="first">Open first item</button></p>
        <p><label>Search <input id="q" value="gadget"></label> <button id="search">Search items</button></p>
        <p><label>New item <input id="name" value="Yellow thing"></label> <label>Qty <input id="qty" value="7" size="3"></label> <button id="add">Add item</button></p>` },
      `const out = (t) => { document.getElementById('out').textContent = t; };
        const csrf = () => document.querySelector('meta[name=csrf-token]').content;
        const api = async (method, url, body) => { const h = { accept: 'application/json', authorization: 'Bearer ' + localStorage.getItem('api_token'), 'x-client-version': '3.1' };
          if (body) { h['content-type'] = 'application/json'; if (method !== 'GET' && !url.includes('search')) h['x-csrf-token'] = csrf(); }
          const r = await fetch(url, { method, headers: h, body: body ? JSON.stringify(body) : undefined }); return r.json(); };
        let list = [];
        fetch('/api/session').then((r) => r.json()).then((j) => { localStorage.setItem('api_token', j.access_token); out('ready ' + j.user); });
        document.getElementById('load').onclick = async () => { list = (await api('GET', '/api/items?limit=20&sort=name')).items; out('items: ' + list.map((i) => i.name).join(', ')); navigator.sendBeacon && fetch('/api/track', { method: 'POST', body: JSON.stringify({ ev: 'load' }) }); };
        document.getElementById('first').onclick = async () => { const it = await api('GET', '/api/items/' + list[0].id); out('item: ' + it.name + ' qty ' + it.qty); };
        document.getElementById('search').onclick = async () => { const r = await api('POST', '/api/items/search', { q: document.getElementById('q').value, limit: 10 }); out('found: ' + r.items.map((i) => i.name).join(', ')); };
        document.getElementById('add').onclick = async () => { const it = await api('POST', '/api/items', { name: document.getElementById('name').value, qty: Number(document.getElementById('qty').value) });
          const back = await api('GET', '/api/items/' + it.id); out('added: ' + back.name + ' #' + back.id); };`));
    }
    if (u.pathname === '/api/session') return sess ? send(200, { user, access_token: sess.token }) : send(401, { error: 'signed out' });
    if (u.pathname === '/api/track') return res.writeHead(204).end();
    if (u.pathname.startsWith('/api/')) {
      if (!sess) return send(401, { error: 'signed out' });
      if (req.headers.authorization !== `Bearer ${sess.token}`) return send(401, { error: 'bad token' });
      if (u.pathname === '/api/items' && req.method === 'GET') {
        const lim = Number(u.searchParams.get('limit') ?? 50);
        const sorted = [...items].sort((a, b) => (u.searchParams.get('sort') === 'name' ? a.name.localeCompare(b.name) : a.id - b.id));
        return send(200, { items: sorted.slice(0, lim), total: items.length });
      }
      if (u.pathname === '/api/items/search' && req.method === 'POST') {
        const q = String(JSON.parse(body || '{}').q ?? '').toLowerCase();
        const hits = items.filter((i) => i.name.toLowerCase().includes(q));
        return send(200, { items: hits, total: hits.length });
      }
      if (u.pathname === '/api/items' && req.method === 'POST') {
        if (req.headers['x-csrf-token'] !== sess.csrf) return send(403, { error: 'CSRF token missing or wrong' });
        const b = JSON.parse(body || '{}');
        if (!b.name) return send(400, { error: 'name is required' });
        const it = { id: next++, name: String(b.name), qty: Number(b.qty ?? 0), created: '2026-11-01' };
        items.push(it);
        return send(201, it);
      }
      const m = u.pathname.match(/^\/api\/items\/(\d+)$/);
      if (m && req.method === 'GET') {
        const it = items.find((i) => i.id === Number(m[1]));
        return it ? send(200, it) : send(404, { error: 'no such item' });
      }
      return send(404, { error: 'no such endpoint' });
    }
    if (u.pathname === '/') return res.writeHead(302, { location: '/app' }).end();
    return res.writeHead(404).end('not found');
  });
  return { server, sessions, items, log, listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = startApiSite();
  console.log(`api test site on http://127.0.0.1:${await s.listen()}/ (demo / pw-test)`);
}
