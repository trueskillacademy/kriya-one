// The local test site for the web-browser tool's tricky cases (browser-core-test.mjs; also `node test/site.mjs` to
// look at it on a free port): dialogs, an HTTP login, file inputs, a hover menu, date pickers, a custom select,
// sliders, drag and drop, infinite scroll, a paginated table, permission prompts, and a login session that expires.
import http from 'node:http';

const page = (title, body, script = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px system-ui,sans-serif;margin:24px}button{font:inherit;margin:4px}#out{margin-top:12px;padding:8px;background:#eef;min-height:1.2em}
.menu{list-style:none;margin:0;padding:0;display:flex;gap:24px}.menu li{position:relative;padding:6px 10px;background:#dde;cursor:default}
.menu ul{display:none;position:absolute;left:0;top:100%;list-style:none;margin:0;padding:0;background:#fff;border:1px solid #889;min-width:220px}
.menu ul ul{left:100%;top:0}.menu li:hover>ul{display:block}.menu ul li{background:#fff}
.col{display:inline-block;vertical-align:top;width:200px;min-height:160px;border:2px dashed #889;margin:8px;padding:8px}.card{padding:8px;margin:4px;background:#ffd;border:1px solid #aa8}
.cal{position:absolute;background:#fff;border:1px solid #888;padding:8px;width:240px}.cal .days{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}.cal .days span{padding:4px;text-align:center;cursor:pointer}
.cal .days span.other{color:#aaa}.cs{position:relative;width:260px;border:1px solid #888;padding:4px}.cs input{border:0;outline:0;width:240px}.cs .opts{position:absolute;left:0;top:100%;background:#fff;border:1px solid #888;width:100%}
.cs .opt{padding:4px}.cs .opt:hover{background:#def}.track{width:300px;height:12px;background:#ccc;position:relative}.thumb{position:absolute;top:-4px;width:12px;height:20px;background:#335}
table{border-collapse:collapse}td,th{border:1px solid #999;padding:2px 6px}</style></head><body>${body}<div id="out"></div>
<script>const out = (t) => { document.getElementById('out').textContent = t; };${script}</script></body></html>`;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ROWS = Array.from({ length: 27 }, (_, i) => [`INV-${String(i + 1).padStart(3, '0')}`, `Client ${String.fromCharCode(65 + (i % 26))}`, (1000 + i * 37.5).toFixed(2), i % 3 ? 'Paid' : 'Due']);

/** The site, with the login sessions it keeps; `password` is what /login accepts for user "demo". */
export function startSite({ password = 'pw-test', user = 'demo', basic = ['alice', 'open-sesame'] } = {}) {
  const sessions = new Set();
  const cookie = (req) => (req.headers.cookie ?? '').match(/sid=(\w+)/)?.[1];
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const html = (s, extra = {}) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...extra }).end(s);
    let body = '';
    for await (const c of req) body += c;
    switch (u.pathname) {
      case '/': return html(page('Test site', ['dialogs', 'basic', 'upload', 'menu', 'dates', 'select', 'sliders', 'drag', 'feed', 'table', 'perms', 'app'].map((p) => `<a href="/${p}">${p}</a>`).join(' · ')));
      case '/dialogs': return html(page('Dialogs', `<h1>Dialogs</h1><button id="a" onclick="alert('Saved!'); out('after alert')">Show alert</button>
        <button onclick="out(confirm('Delete this file permanently?') ? 'deleted' : 'kept')">Delete file</button>
        <button onclick="out(confirm('Show more results?') ? 'more' : 'fewer')">More results</button>
        <button onclick="const n = prompt('Your name?', 'guest'); out(n === null ? 'no name' : 'Hello ' + n)">Ask name</button>
        <button onclick="window.dirty = true; out('edited')">Edit form</button>`, `addEventListener('beforeunload', (e) => { if (window.dirty) { e.preventDefault(); e.returnValue = ''; } });`));
      case '/basic':
      case '/basic/more': {
        const want = 'Basic ' + Buffer.from(basic.join(':')).toString('base64');
        if (req.headers.authorization !== want) return res.writeHead(401, { 'www-authenticate': 'Basic realm="Test realm"', 'content-type': 'text/html' }).end('<!doctype html><title>401</title><h1>401 Authorization Required</h1>');
        return html(page('Members area', `<h1>Members area</h1><p>Welcome, ${basic[0]} (${u.pathname})</p>`));
      }
      case '/upload': return html(page('Upload', `<h1>Upload</h1><label>Resume <input type="file" id="resume" onchange="out('resume: ' + [...this.files].map((f) => f.name + ' ' + f.size).join(', '))"></label>
        <p><button id="up" onclick="document.getElementById('hidden').click()">Upload document</button></p><div><input type="file" id="hidden" multiple style="display:none" onchange="out('document: ' + [...this.files].map((f) => f.name).join(', '))"></div>`));
      case '/menu': return html(page('Menu', `<h1>e-Filing</h1><ul class="menu"><li>Dashboard</li><li>e-File<ul><li>Income Tax Forms</li><li>Income Tax Returns<ul><li><a href="/menu?picked=file-itr">File Income Tax Return</a></li><li><a href="/menu?picked=view-returns">View Filed Returns</a></li><li><a href="/menu?picked=26as">View Form 26AS</a></li></ul></li><li>Pay tax</li></ul></li><li>Authorised Partners</li></ul>
        <p style="margin-top:160px">Picked: <b id="picked">${u.searchParams.get('picked') ?? 'nothing'}</b></p>`));
      case '/dates': return html(page('Dates', `<h1>Dates</h1><p><label>Start date <input type="date" id="start" onchange="out('start ' + this.value)"></label></p>
        <p><label>Date of birth <input id="dob" placeholder="DD/MM/YYYY" onchange="out('dob ' + this.value)"></label></p>
        <p style="position:relative"><label>Travel date <input id="travel" readonly placeholder="pick a date" onclick="openCal()"></label><span id="cal"></span></p>`,
      `const M = ${JSON.stringify(MONTHS)}; let view = new Date(2026, 9, 1);
        function openCal() { const c = document.getElementById('cal'); c.className = 'cal'; render(); }
        function render() { const c = document.getElementById('cal'); const y = view.getFullYear(), m = view.getMonth(); const first = new Date(y, m, 1).getDay(), n = new Date(y, m + 1, 0).getDate(), prevN = new Date(y, m, 0).getDate();
          let cells = ''; for (let i = first - 1; i >= 0; i--) cells += '<span class="other">' + (prevN - i) + '</span>'; for (let d = 1; d <= n; d++) cells += '<span class="day" data-d="' + d + '">' + d + '</span>';
          c.innerHTML = '<div><button type="button" class="prev" aria-label="Previous month">‹</button> <b class="title">' + M[m] + ' ' + y + '</b> <button type="button" class="next" aria-label="Next month">›</button></div><div class="days">' + cells + '</div>';
          c.querySelector('.prev').onclick = () => { view = new Date(y, m - 1, 1); render(); }; c.querySelector('.next').onclick = () => { view = new Date(y, m + 1, 1); render(); };
          for (const s of c.querySelectorAll('.day')) s.onclick = () => { const v = String(s.dataset.d).padStart(2, '0') + '/' + String(m + 1).padStart(2, '0') + '/' + y; document.getElementById('travel').value = v; out('travel ' + v); c.className = ''; c.innerHTML = ''; }; }`));
      case '/select': return html(page('Select', `<h1>Profile</h1><p>Country</p><div class="cs" id="country" role="combobox" aria-label="Country"><input id="csin" placeholder="Select a country…" autocomplete="off"><div class="opts" id="opts" hidden></div></div>
        <p style="margin-top:220px">Chosen: <b id="chosen">none</b></p>`,
      `const C = ['Australia', 'Brazil', 'Canada', 'Denmark', 'India', 'Indonesia', 'Japan', 'Kenya', 'Mexico', 'Norway'];
        const inp = document.getElementById('csin'), box = document.getElementById('opts');
        function show() { const q = inp.value.toLowerCase(); box.hidden = false; box.innerHTML = C.filter((c) => c.toLowerCase().includes(q)).slice(0, 5).map((c) => '<div class="opt" role="option">' + c + '</div>').join('');
          for (const o of box.children) o.onmousedown = (e) => { e.preventDefault(); pick(o.textContent); }; }
        function pick(c) { document.getElementById('chosen').textContent = c; inp.value = ''; inp.placeholder = c; box.hidden = true; out('country ' + c); }
        inp.onfocus = show; inp.oninput = show; inp.onblur = () => (box.hidden = true);
        inp.onkeydown = (e) => { if (e.key === 'Enter' && box.firstChild) pick(box.firstChild.textContent); };`));
      case '/sliders': return html(page('Sliders', `<h1>Settings</h1><p><label>Volume <input type="range" id="vol" min="0" max="100" value="20" oninput="out('volume ' + this.value)"></label></p>
        <p>Brightness</p><div class="track" id="br" role="slider" aria-label="Brightness" tabindex="0" aria-valuemin="0" aria-valuemax="50" aria-valuenow="10"><div class="thumb" id="th"></div></div>`,
      `const s = document.getElementById('br'); const setV = (v) => { v = Math.max(0, Math.min(50, v)); s.setAttribute('aria-valuenow', v); document.getElementById('th').style.left = (v / 50 * 288) + 'px'; out('brightness ' + v); }; setV(10);
        s.onkeydown = (e) => { const v = +s.getAttribute('aria-valuenow'); if (e.key === 'ArrowRight') setV(v + 1); if (e.key === 'ArrowLeft') setV(v - 1); if (e.key === 'Home') setV(0); if (e.key === 'End') setV(50); };`));
      case '/drag': return html(page('Board', `<h1>Board</h1><div class="col" id="todo"><b>To do</b><div class="card" draggable="true" id="ca">Card A</div><div class="card" draggable="true" id="cb">Card B</div></div><div class="col" id="done"><b>Done column</b></div>`,
      `for (const c of document.querySelectorAll('.card')) c.ondragstart = (e) => e.dataTransfer.setData('text/plain', c.id);
        for (const col of document.querySelectorAll('.col')) { col.ondragover = (e) => e.preventDefault(); col.ondrop = (e) => { e.preventDefault(); const c = document.getElementById(e.dataTransfer.getData('text/plain')); col.appendChild(c); out(c.textContent + ' → ' + col.id); }; }`));
      case '/feed': return html(page('Feed', `<h1>Feed</h1><div id="list"></div><p id="loading">Loading…</p>`,
      `let n = 0; function more() { if (n >= 200) return; const l = document.getElementById('list'); for (let i = 0; i < 20; i++) { n++; const d = document.createElement('div'); d.style.cssText = 'height:60px;border-bottom:1px solid #ccc'; d.textContent = 'Item ' + n; l.appendChild(d); } }
        more(); new IntersectionObserver((es) => { if (es[0].isIntersecting) setTimeout(more, 150); }).observe(document.getElementById('loading'));`));
      case '/table': {
        const p = Math.max(1, Math.min(3, Number(u.searchParams.get('page') ?? 1)));
        const rows = ROWS.slice((p - 1) * 10, p * 10);
        return html(page(`Invoices page ${p}`, `<h1>Billing</h1><h2>Other</h2><table id="small"><tr><th>Key</th><th>Value</th></tr><tr><td>Plan</td><td>Pro</td></tr></table>
          <h2>Invoices</h2><table id="inv"><thead><tr><th>Invoice</th><th>Client</th><th>Amount</th><th>Status</th></tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>
          <nav><a href="/table?page=${p - 1}" ${p === 1 ? 'class="disabled" aria-disabled="true"' : ''}>Previous</a> Page ${p} of 3 ${p < 3 ? `<a href="/table?page=${p + 1}">Next</a>` : '<span class="disabled">Next</span>'}</nav>`));
      }
      case '/perms': return html(page('Permissions', `<h1>Permissions</h1><button onclick="Notification.requestPermission().then((r) => out('notifications ' + r))">Enable notifications</button>
        <button onclick="navigator.geolocation.getCurrentPosition((p) => out('location ' + p.coords.latitude.toFixed(2) + ',' + p.coords.longitude.toFixed(2)), (e) => out('location error ' + e.code))">Share location</button>
        <button onclick="navigator.mediaDevices.getUserMedia({ video: true }).then(() => out('camera ok'), (e) => out('camera ' + e.name))">Use camera</button>
        <button onclick="Promise.all(['notifications', 'geolocation', 'camera', 'microphone'].map((n) => navigator.permissions.query({ name: n }).then((s) => n + '=' + s.state, () => n + '=?'))).then((a) => out(a.join(' ')))">Show states</button>`));
      case '/login':
        if (req.method === 'POST') {
          const f = new URLSearchParams(body);
          if (f.get('username') === user && f.get('password') === password) {
            const sid = Math.random().toString(36).slice(2);
            sessions.add(sid);
            return res.writeHead(303, { location: f.get('next') || '/app', 'set-cookie': `sid=${sid}; Path=/; HttpOnly` }).end();
          }
          return html(page('Log in', '<h1>Wrong username or password</h1>'));
        }
        return html(page('Log in', `<h1>Log in</h1><form method="post" action="/login"><input type="hidden" name="next" value="${(u.searchParams.get('next') ?? '/app').replace(/"/g, '')}">
          <p><label>Username <input name="username" autocomplete="username"></label></p><p><label>Password <input type="password" name="password"></label></p><button>Sign in</button></form>`));
      case '/expire': sessions.clear(); return res.writeHead(204).end();
      default:
        if (u.pathname.startsWith('/app')) {
          if (!sessions.has(cookie(req))) return res.writeHead(302, { location: `/login?next=${encodeURIComponent(u.pathname)}` }).end();
          return html(page(`App ${u.pathname}`, `<h1>Reports</h1><p>Signed in. Page ${u.pathname}</p><a href="${u.pathname}">Refresh</a> <a href="/app/other">Other report</a>`));
        }
        return res.writeHead(404).end('not found');
    }
  });
  return { server, sessions, listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = startSite();
  console.log(`test site on http://127.0.0.1:${await s.listen()}/`);
}
