import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, panelToken, tmpDir } from './harness.ts';

// SB1 (0.4.16): "a canvas app with a Python backend should just work". The real server, a folder with index.html and a
// start.sh that runs a tiny Python server on $PORT, shown with canvas_show and used through the canvas proxy the way
// the panel's frame does (under its canvas token). Also the failures the user saw (a user's CRM app, Dec 2026): a blank canvas
// when the app didn't start, its log out of the assistant's reach, root-absolute /api/… calls, files only their
// writer could read, and a localhost URL shown as it was.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-sb1-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const CANVAS = `http://127.0.0.1:${PORT + 1}`;
const TOKEN = 'test-master-token';
const PASSWORD = `pw-${Math.random().toString(36).slice(2)}`;
const SHARED = tmpDir('upa-sb1-shared-');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
let server: ChildProcess;
let COOKIE = '';
let PANEL = '';
const f = (u: string, init: RequestInit = {}) => fetch(u, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: COOKIE, ...(PANEL ? { 'x-upa-panel': PANEL } : {}) } });
const agent = async (verb: string, args: unknown = {}) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
/** The page's canvas token, as the panel mints it for its frame. */
async function canvasToken(url: string): Promise<string> {
  const r = await f(`${BASE}/api/canvas-origin/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
  assert.equal(r.status, 200, await r.clone().text());
  return ((await r.json()) as any).token;
}

/** An app folder as the assistant's tools write it: its files readable by their writer only (0600, umask 077). */
function appFolder(name: string, files: Record<string, string>): string {
  const d = path.join(HOME, 'workspaces', name);
  fs.mkdirSync(d, { recursive: true });
  for (const [n, c] of Object.entries(files)) {
    fs.writeFileSync(path.join(d, n), c, { mode: 0o600 });
    fs.chmodSync(path.join(d, n), 0o600);
  }
  return d;
}

// The expense tracker: saves to a data folder OUTSIDE its own (/shared/<app>/data, as the CRM did) and to $APP_DATA.
const SERVER_PY = `import json, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.environ.get('EXPENSES_DIR') or os.environ['APP_DATA']
os.makedirs(DATA, exist_ok=True)
DB = os.path.join(DATA, 'expenses.json')
def load():
    return json.load(open(DB)) if os.path.exists(DB) else []
class H(BaseHTTPRequestHandler):
    def send(self, code, body, ctype='application/json'):
        b = body.encode()
        self.send_response(code); self.send_header('content-type', ctype); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.startswith('/api/expenses'): return self.send(200, json.dumps(load()))
        if self.path.startswith('/api/health'): return self.send(200, '{"ok":true}')
        name = 'index.html' if self.path in ('/', '') else self.path.lstrip('/').split('?')[0]
        f = os.path.join(HERE, name)
        if not os.path.isfile(f): return self.send(404, '{}')
        ctype = {'html': 'text/html; charset=utf-8', 'js': 'text/javascript', 'css': 'text/css'}.get(name.rsplit('.', 1)[-1], 'application/octet-stream')
        return self.send(200, open(f).read(), ctype)
    def do_POST(self):
        if not self.path.startswith('/api/expenses'): return self.send(404, '{}')
        n = int(self.headers.get('content-length') or 0)
        e = json.loads(self.rfile.read(n) or b'{}')
        rows = load() + [e]
        json.dump(rows, open(DB, 'w'))
        self.send(200, json.dumps(rows))
print('expense tracker on', os.environ['PORT'], flush=True)
ThreadingHTTPServer(('127.0.0.1', int(os.environ['PORT'])), H).serve_forever()
`;
const INDEX = `<!doctype html><html><head><meta charset="utf-8"><title>Expenses</title><link rel="stylesheet" href="style.css"></head>
<body><h1>Expense tracker</h1><ul id="list"></ul><script src="app.js"></script></body></html>`;
const APP_JS = `fetch('api/expenses').then((r) => r.json()).then((rows) => { for (const e of rows) { const li = document.createElement('li'); li.textContent = e.what + ' ' + e.amount; document.getElementById('list').append(li); } });`;

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: PASSWORD, UPA_TMUX_SOCKET: `upa-test-${PORT}`, UPA_APP_START_S: '4', KRIYA_CANVAS_LOCAL_URLS: 'refuse' }, // refuse: as in Kriya One's container
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const r = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  COOKIE = (r.headers.get('set-cookie') ?? '').split(';')[0];
  PANEL = await panelToken(BASE, COOKIE);
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-test-${PORT}`, 'kill-server']);
});

test('SB1: a Python + web canvas app works on the first try, through the canvas proxy', async () => {
  const dataDir = path.join(SHARED, 'expense-tracker', 'data');
  const dir = appFolder('expenses', {
    'index.html': INDEX,
    'style.css': 'body{font:16px system-ui}',
    'app.js': APP_JS,
    'server.py': SERVER_PY,
    'start.sh': `#!/bin/bash\nexport EXPENSES_DIR=${dataDir}\nexec python3 server.py\n`,
  });
  const r = await agent('canvas_show', { title: 'Expenses', folder: dir });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // canvas_show started the app and checked it before answering: the assistant knows it works.
  assert.equal(r.body.app?.ok, true, JSON.stringify(r.body));
  assert.equal(r.body.app.status, 200);
  assert.ok(r.body.app.app_data.endsWith(path.join('app-data', r.body.item_id)), r.body.app.app_data);
  // The copy the canvas serves is readable by the server's group (the files were 0600: the CRM's blank v2–v5).
  const v1 = path.join(HOME, 'canvas', r.body.item_id, 'v1');
  for (const n of ['index.html', 'app.js', 'style.css', 'server.py', 'start.sh']) assert.equal(fs.statSync(path.join(v1, n)).mode & 0o060, 0o060, n);
  const tok = await canvasToken(r.body.url);
  const page = await fetch(`${CANVAS}/_c/${tok}${r.body.url}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Expense tracker/);
  // The bridge is in the app's page too, so its root-relative URLs stay under the token.
  assert.match(html, /\/_upa\/bridge\.js/);
  // Relative path (the recipe): the app writes its data file and returns it.
  const post = await fetch(`${CANVAS}/_c/${tok}${r.body.url}api/expenses`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ what: 'tea', amount: 30 }) });
  assert.equal(post.status, 200);
  assert.deepEqual(await post.json(), [{ what: 'tea', amount: 30 }]);
  // Root-absolute path (the CRM's v1: fetch('/api/…') as the bridge sends it): routed to this page's own app.
  const abs = await fetch(`${CANVAS}/_c/${tok}/api/expenses`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ what: 'bus', amount: 20 }) });
  assert.equal(abs.status, 200, await abs.clone().text());
  assert.deepEqual(await abs.json(), [{ what: 'tea', amount: 30 }, { what: 'bus', amount: 20 }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'expenses.json'), 'utf8')), [{ what: 'tea', amount: 30 }, { what: 'bus', amount: 20 }]);
  // …but never Kriya's own API from a page: /api/state reaches the app (its page here), not Kriya's state.
  const st = await fetch(`${CANVAS}/_c/${tok}/api/state`);
  assert.doesNotMatch(await st.text(), /"sessions"|"viewer"|"approvals"/);
  // A page without an app keeps the scope: 403.
  const plain = await agent('canvas_show', { title: 'Plain', html: '<p>hi</p>' });
  const ptok = await canvasToken(plain.body.url);
  assert.equal((await fetch(`${CANVAS}/_c/${ptok}/api/state`)).status, 403);
});

test('SB1: $APP_DATA is the item’s own writable folder, kept across versions', async () => {
  const dir = appFolder('appdata', { 'index.html': INDEX, 'app.js': APP_JS, 'style.css': '', 'server.py': SERVER_PY, 'start.sh': '#!/bin/bash\nexec python3 server.py\n' });
  const r = await agent('canvas_show', { title: 'Expenses 2', folder: dir });
  assert.equal(r.body.app?.ok, true, JSON.stringify(r.body));
  const tok = await canvasToken(r.body.url);
  await fetch(`${CANVAS}/_c/${tok}${r.body.url}api/expenses`, { method: 'POST', body: JSON.stringify({ what: 'lunch', amount: 120 }) });
  const r2 = await agent('canvas_show', { title: 'Expenses 2', folder: dir, item_id: r.body.item_id, note: 'v2' });
  assert.equal(r2.body.app?.ok, true);
  const tok2 = await canvasToken(r2.body.url);
  const rows = await (await fetch(`${CANVAS}/_c/${tok2}${r2.body.url}api/expenses`)).json();
  assert.deepEqual(rows, [{ what: 'lunch', amount: 120 }]);
  assert.ok(fs.existsSync(path.join(HOME, 'app-data', r.body.item_id, 'expenses.json')));
});

test('SB1: an app that crashes shows its last log lines on the canvas and to the assistant, not a blank page', async () => {
  const dir = appFolder('crash', {
    'index.html': INDEX,
    'start.sh': `#!/bin/bash\necho "starting the CRM"\necho "sqlite3.OperationalError: unable to open database file: /shared/crm-app/data/crm.db" >&2\nexit 1\n`,
  });
  const r = await agent('canvas_show', { title: 'CRM', folder: dir });
  assert.equal(r.status, 200);
  assert.equal(r.body.app?.ok, false, JSON.stringify(r.body));
  assert.match(r.body.app.log, /unable to open database file/);
  assert.match(r.body.app.error, /exited|stopped/);
  assert.match(r.body.warning, /not working|didn.t start/i);
  const tok = await canvasToken(r.body.url);
  const page = await fetch(`${CANVAS}/_c/${tok}${r.body.url}`, { headers: { accept: 'text/html', 'sec-fetch-dest': 'iframe' } });
  assert.equal(page.status, 502);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  const html = await page.text();
  assert.match(html, /unable to open database file/);
  assert.match(html, /starting the CRM/);
  // canvas_check reads the same log later.
  const c = await agent('canvas_check', { item_id: r.body.item_id, screenshot: false });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.ok, false);
  assert.match(c.body.log, /unable to open database file/);
});

test('SB1: an app that never listens, or answers with an empty error, shows its log too', async () => {
  const silent = appFolder('silent', { 'index.html': INDEX, 'start.sh': '#!/bin/bash\necho "waiting for nothing"\nsleep 60\n' });
  const r = await agent('canvas_show', { title: 'Silent', folder: silent });
  assert.equal(r.body.app?.ok, false, JSON.stringify(r.body));
  assert.match(r.body.app.error, /did not listen on \$PORT/);
  assert.match(r.body.app.log, /waiting for nothing/);
  const broken = appFolder('broken', {
    'index.html': INDEX,
    'start.sh': `#!/bin/bash\nexec python3 -c "
import os, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        sys.stderr.write('Traceback: KeyError: total\\\\n'); sys.stderr.flush()
        self.send_response(500); self.end_headers()
HTTPServer(('127.0.0.1', int(os.environ['PORT'])), H).serve_forever()"\n`,
  });
  const b = await agent('canvas_show', { title: 'Broken', folder: broken });
  assert.equal(b.body.app?.ok, false, JSON.stringify(b.body));
  assert.equal(b.body.app.status, 500);
  const tok = await canvasToken(b.body.url);
  const page = await fetch(`${CANVAS}/_c/${tok}${b.body.url}`, { headers: { accept: 'text/html', 'sec-fetch-dest': 'iframe' } });
  assert.equal(page.status, 500);
  assert.match(await page.text(), /KeyError: total/);
});

test('SB1: a jail refusal in an app’s log is said in plain words, on the canvas and to the assistant', async () => {
  const dir = appFolder('denied', {
    'index.html': INDEX,
    'start.sh': `#!/bin/bash\necho "PermissionError: [Errno 13] Permission denied: '/home/agent/.claude/settings.json'" >&2\nexit 1\n`,
  });
  const r = await agent('canvas_show', { title: 'Denied', folder: dir });
  assert.equal(r.body.app?.ok, false);
  assert.match(r.body.app.log, /writing to \/home\/agent\/\.claude\/settings\.json was blocked: it's protected \(Claude Code/);
  const tok = await canvasToken(r.body.url);
  const html = await (await fetch(`${CANVAS}/_c/${tok}${r.body.url}`, { headers: { accept: 'text/html' } })).text();
  assert.match(html, /was blocked: it&#39;s protected \(Claude Code|was blocked: it's protected \(Claude Code/);
});

test('SB1: canvas_show of a localhost URL is refused with the right way to show it; https stays allowed', async () => {
  for (const url of ['http://localhost:8000/', 'http://127.0.0.1:5000/app', 'http://0.0.0.0:3000', 'http://[::1]:8080/', 'https://localhost:8443/', 'http://app.localhost:9000/']) {
    const r = await agent('canvas_show', { title: 'Dev server', url });
    assert.equal(r.status, 400, `${url}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, /folder/);
    assert.match(r.body.error, /start\.sh/);
    assert.match(r.body.error, /\$PORT/);
  }
  const ok = await agent('canvas_show', { title: 'Docs', url: 'https://example.com/' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});

test('SB1: canvas_check lets the assistant see its own canvas item as the user does', { skip: CHROME ? false : 'needs Chromium (CHROMIUM_PATH)' }, async () => {
  const dir = appFolder('check', { 'index.html': INDEX, 'app.js': APP_JS, 'style.css': 'h1{color:#c00}', 'server.py': SERVER_PY, 'start.sh': '#!/bin/bash\nexec python3 server.py\n' });
  const r = await agent('canvas_show', { title: 'Check', folder: dir });
  assert.equal(r.body.app?.ok, true);
  const tok = await canvasToken(r.body.url);
  await fetch(`${CANVAS}/_c/${tok}${r.body.url}api/expenses`, { method: 'POST', body: JSON.stringify({ what: 'books', amount: 450 }) });
  const c = await agent('canvas_check', { item_id: r.body.item_id });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.ok, true, JSON.stringify(c.body));
  // What the user sees, after its scripts ran: the row the app fetched with a relative path.
  assert.match(c.body.text, /Expense tracker/);
  assert.match(c.body.text, /books 450/);
  assert.deepEqual(c.body.failed_requests, []);
  assert.ok(c.body.screenshot && fs.existsSync(c.body.screenshot), c.body.screenshot);
  // A blank page is called blank.
  const blank = appFolder('blank', { 'index.html': '<!doctype html><html><body><script>throw new Error("render failed")</script></body></html>' });
  const b = await agent('canvas_show', { title: 'Blank', folder: blank });
  const cb = await agent('canvas_check', { item_id: b.body.item_id });
  assert.equal(cb.body.ok, false);
  assert.equal(cb.body.blank, true);
  assert.match(cb.body.errors.join('\n'), /render failed/);
});

test('SB1: the recipe is in the assistant’s instructions and a built-in skill', async () => {
  const { referenceFiles } = await import('../server/master.ts');
  const canvas = referenceFiles()['canvas.md']!;
  for (const s of ['canvas-app', '$PORT', '$APP_DATA', 'canvas_check', 'relative']) assert.ok(canvas.includes(s), `canvas.md lacks ${s}`);
  const skill = fs.readFileSync(path.join(REPO, 'templates', 'skills', 'canvas-app', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: canvas-app\n/);
  for (const s of ['start.mjs', 'start.sh', '$PORT', '$APP_DATA', "fetch('api/", 'canvas_check', 'blank', '$UPA_SHARED_DIR/', 'never say', 'http://localhost']) assert.ok(skill.toLowerCase().includes(s.toLowerCase()), `SKILL.md lacks ${s}`);
});

test('SB1: an app the user keeps using becomes a Kriya tool, a one-off view a page; unsure: ask once', async () => {
  const { referenceFiles } = await import('../server/master.ts');
  const { paths } = await import('../server/config.ts');
  const ask = "Do you want this as a tool you'll keep using, or a one-time page?";
  const canvas = referenceFiles()['canvas.md']!;
  const skill = fs.readFileSync(path.join(REPO, 'templates', 'skills', 'canvas-app', 'SKILL.md'), 'utf8');
  for (const [name, text] of [['canvas.md', canvas], ['SKILL.md', skill]] as const) {
    assert.ok(text.includes(ask), `${name} lacks the question`);
    for (const s of ['Kriya tool', 'manifest.json', '"app":{"start":"start.mjs"}', 'reload_tools', 'canvas_open_tool', 'state/', 'one-off'])
      assert.ok(text.includes(s), `${name} lacks ${s}`);
  }
  // The real places: the user's tools folder and the example tool.
  assert.ok(canvas.includes(`${paths.userTools}/<slug>/`), 'canvas.md names the tools folder');
  assert.ok(skill.includes('$UPA_HOME/tools/<slug>/') && fs.existsSync(path.join(REPO, 'tools', 'music-player', 'manifest.json')));
  // The manifest the skill shows is one the toolbox accepts (app.start).
  const m = skill.match(/manifest\.json +(\{[^\n]*\n[^\n]*\})/);
  assert.ok(m, 'the manifest example');
  const manifest = JSON.parse(m![1]!.replace(/\s+/g, ' ').replace('"description":"…"', '"description":"x"').replace(/"<slug>"/, '"expense-tracker"'));
  assert.equal(manifest.app.start, 'start.mjs');
});
