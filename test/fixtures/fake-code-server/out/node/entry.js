// A stand-in for code-server (KRIYA_CODE_SERVER_DIR), for tests of how Kriya shows VS Code (test/osview-vscode-browser.test.ts):
// a page that says which folder its address gave it, and asks Kriya for the commands of that folder for as long as it is on
// screen, as tools/vscode/kriya-control does. It opens nothing: it says what it was told to open. The page holds a WebSocket,
// as VS Code's does: that is how Kriya knows it is on a screen.
'use strict';
const crypto = require('node:crypto');
const http = require('node:http');

const api = process.env.KRIYA_VSCODE_API;
const headers = { 'x-kriya-vscode': process.env.KRIYA_VSCODE_KEY, 'content-type': 'application/json' };
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];

const PAGE = `<!doctype html><meta charset="utf-8"><title>VS Code</title>
<main class="monaco-workbench"><p id="folder"></p><p id="open"></p><input id="typed" aria-label="Unsaved"></main>
<script>
const folder = new URLSearchParams(location.search).get('folder') ?? '';
const win = Math.random().toString(36).slice(2);
document.getElementById('folder').textContent = folder || 'no folder open';
new WebSocket(new URL('./fake-ws', location.href).href.replace(/^http/, 'ws'));
const post = (what, body) => fetch(what, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
(async () => {
  for (let theme = '';;) {
    try {
      const r = await post('./fake-next', { folder, win, theme });
      theme = r.theme;
      for (const c of r.commands) {
        if (c.type === 'open') document.getElementById('open').textContent = c.file + ':' + (c.line ?? 1);
        await post('./fake-done', { id: c.id, ok: true, ...(c.type === 'state' ? { state: { folders: [folder] } } : {}), ...(c.type === 'leave' && document.getElementById('typed').value ? { unsaved: [folder + '/hello.py'] } : {}), ...(c.type === 'run' ? { result: c.command } : {}) });
      }
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
})();
</script>`;

http.createServer(async (req, res) => {
  const at = new URL(req.url, 'http://fake').pathname;
  if (req.method !== 'POST') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
  let body = '';
  for await (const d of req) body += d;
  const b = JSON.parse(body);
  const gone = new AbortController();
  res.once('close', () => gone.abort());
  try {
    const r = at.endsWith('/fake-next')
      ? await fetch(`${api}/api/vscode-ext/next?${new URLSearchParams({ folder: b.folder, window: b.win, theme: b.theme })}`, { headers, signal: gone.signal })
      : await fetch(`${api}/api/vscode-ext/done`, { method: 'POST', headers, body });
    res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text());
  } catch {
    res.destroy();
  }
}).on('upgrade', (req, socket) => {
  const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.on('error', () => {}).on('end', () => socket.end()).resume();
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
}).listen(arg('--socket'));
