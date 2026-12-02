// Fixture pages for the click-accuracy test (accuracy-test.mjs): a long page of coloured bands with a target
// (screenshots after scrolling), a machines table with repeated icon-only "Actions for <name>" buttons, a search box
// whose value is one row's name, a password field, a vault-filled field, a dialog, shadow DOM and a same-origin
// iframe; and a page whose <main> holds many buttons (a container a vision model might return).
//   node tools/web-browser/test/accuracy-site.mjs     (look at it on a free port)
import http from 'node:http';

export const BAND = 100; // px per band on /scroll
export const bandColor = (i) => [(i * 37) % 200 + 20, (i * 71) % 200 + 20, (i * 13) % 200 + 40];
export const SECRET = 'hunter2-do-not-show';
export const VAULT_VALUE = 'vault-filled-9931';

const page = (title, body, script = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px system-ui,sans-serif;margin:0;padding:16px}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:6px 10px}
.icon{width:28px;height:28px;border:0;background:#eee;border-radius:4px;padding:0;display:inline-flex;align-items:center;justify-content:center}
[role=menu]{position:absolute;background:#fff;border:1px solid #888;padding:4px}[role=menuitem]{display:block;padding:4px 10px}</style></head>
<body>${body}<div id="out">ready</div><script>const out = (t) => { document.getElementById('out').textContent = t; window.log = (window.log || []).concat(t); };${script}</script></body></html>`;

const DOTS = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></svg>';

function scrollPage() {
  const bands = Array.from({ length: 40 }, (_, i) => `<div style="position:absolute;left:0;right:0;top:${i * BAND}px;height:${BAND}px;background:rgb(${bandColor(i).join(',')})"></div>`).join('');
  return page('Bands', `<div style="position:relative;height:${40 * BAND}px">${bands}
    <button id="target" onclick="out('hit target')" style="position:absolute;left:600px;top:900px;width:80px;height:40px;background:rgb(255,0,0);border:0">Target</button>
    <button onclick="out('hit decoy')" style="position:absolute;left:600px;top:153px;width:80px;height:40px;background:rgb(0,0,255);border:0;color:#fff">Decoy</button></div>`, 'document.body.style.padding = 0;');
}

function tablePage() {
  const rows = Array.from({ length: 8 }, (_, i) => `<tr><td>row-${i + 1}</td><td>100.86.74.${i + 1}</td><td>linux <canvas class="sq" width="14" height="14" data-row="row-${i + 1}"></canvas></td>
    <td><button class="icon" aria-label="Actions for row-${i + 1}" onclick="openMenu(this, 'row-${i + 1}')">${DOTS}</button></td></tr>`).join('');
  return page('Machines', `<h1>Machines</h1>
    <label>Search <input id="q" aria-label="Search machines" value="row-5"></label>
    <label>Password <input type="password" id="pw" value="${SECRET}"></label>
    <input id="vault" data-kriya-vault="1" aria-label="Account number" value="${VAULT_VALUE}">
    <label><input type="checkbox" id="remember" checked> Remember me</label>
    <button onclick="document.getElementById('dlg').showModal()">Open settings</button>
    <button id="noop">Does nothing</button>
    <table><thead><tr><th>Name</th><th>Address</th><th>OS</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <div id="host"></div><iframe id="fr" src="/frame" style="width:300px;height:60px;border:1px solid #999"></iframe>
    <dialog id="dlg" aria-labelledby="dlgt"><h2 id="dlgt">Confirm settings</h2><button onclick="out('dialog ok'); this.closest('dialog').close()">Apply</button><button onclick="this.closest('dialog').close()">Close</button></dialog>`,
  `function openMenu(b, name) { out('actions ' + name); document.getElementById('menu')?.remove(); const m = document.createElement('div'); m.id = 'menu'; m.setAttribute('role', 'menu');
     m.innerHTML = '<a role="menuitem" href="#" onclick="out(\\'rename ' + name + '\\'); return false">Rename</a><a role="menuitem" href="#">Share</a>';
     const r = b.getBoundingClientRect(); m.style.left = (r.left + scrollX - 80) + 'px'; m.style.top = (r.bottom + scrollY + 2) + 'px'; document.body.appendChild(m);
     addEventListener('keydown', (e) => { if (e.key === 'Escape') m.remove(); }, { once: true }); }
   for (const c of document.querySelectorAll('canvas.sq')) { const g = c.getContext('2d'); g.fillStyle = 'red'; g.fillRect(0, 0, 14, 14); c.addEventListener('click', () => out('square ' + c.dataset.row)); }
   document.getElementById('q').addEventListener('click', () => out('clicked search'));
   const sr = document.getElementById('host').attachShadow({ mode: 'open' }); sr.innerHTML = '<button onclick="window.parent.document.getElementById(\\'out\\').textContent=\\'shadow save\\'">Shadow save</button>';
   sr.querySelector('button').onclick = () => out('shadow save');`);
}

function containerPage() {
  const btns = Array.from({ length: 12 }, (_, i) => `<button onclick="out('b${i}')">Item ${i}</button>`).join(' ');
  return page('Panel', `<main id="main" style="display:block;height:640px;background:#f4f4f4;padding:20px" onclick="if (event.target === this) out('clicked main')">
    <p>${btns}</p><p style="margin-top:300px">Lots of panel space</p><button class="icon" aria-label="Settings" onclick="out('settings')" style="position:absolute;right:40px;top:30px">${DOTS}</button></main>`);
}

export function startSite() {
  const server = http.createServer((req, res) => {
    const html = (s) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(s);
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/scroll') return html(scrollPage());
    if (u.pathname === '/table') return html(tablePage());
    if (u.pathname === '/container') return html(containerPage());
    if (u.pathname === '/frame') return html(`<!doctype html><body style="margin:4px"><button onclick="parent.out('frame button')">Frame button</button></body>`);
    res.writeHead(404).end('not found');
  });
  return { server, listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = startSite();
  console.log(`http://127.0.0.1:${await s.listen()}/table`);
}
