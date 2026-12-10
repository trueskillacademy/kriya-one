import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, panelToken, tmpDir } from './harness.ts';

// APP-SANDBOX1: crashing start.sh (e.g. writing to a read-only path) renders a styled diagnostic HTML error page
// with exit code, ~25-line secret-scrubbed log tail, and writable-paths hint ($APP_DATA, /shared/<app>/, not the
// read-only version folder), and docs/USING.md + reference/canvas.md document the write-sandbox rule.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-appsb1-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const CANVAS = `http://127.0.0.1:${PORT + 1}`;
const TOKEN = 'appsb1-master-token';
const PASSWORD = `pw-${Math.random().toString(36).slice(2)}`;
const SECRET_VAL = 'sk-ant-supersecretkeyvalue1234567890';

let server: ChildProcess;
let COOKIE = '';
let PANEL = '';

const f = (u: string, init: RequestInit = {}) =>
  fetch(u, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: COOKIE, ...(PANEL ? { 'x-upa-panel': PANEL } : {}) } });

const agent = async (verb: string, args: unknown = {}) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  return { status: r.status, body: (await r.json()) as any };
};

async function canvasToken(url: string): Promise<string> {
  const r = await f(`${BASE}/api/canvas-origin/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
  assert.equal(r.status, 200, await r.clone().text());
  return ((await r.json()) as any).token;
}

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'secrets.env'), `MY_APP_KEY=${SECRET_VAL}\n`, { mode: 0o600 });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: PASSWORD, UPA_TMUX_SOCKET: `upa-appsb1-${PORT}`, UPA_APP_START_S: '3' },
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
  spawnSync('tmux', ['-L', `upa-appsb1-${PORT}`, 'kill-server']);
});

test('APP-SANDBOX1: start.sh crash on read-only path renders styled diagnostic HTML error page with scrubbed logs & writable-path hint', async () => {
  const roDir = path.join(HOME, 'ro-target');
  fs.mkdirSync(roDir, { recursive: true });
  fs.chmodSync(roDir, 0o555);
  const appDir = path.join(HOME, 'workspaces', 'ro-crash-app');
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><html><body>ok</body></html>');
  // Emit 35 lines (including a secret) then fail trying to write to the read-only folder.
  fs.writeFileSync(
    path.join(appDir, 'start.sh'),
    `#!/bin/bash
for i in $(seq 1 30); do echo "boot line $i"; done
echo "leaked token: ${SECRET_VAL}" >&2
echo "api_key=supersecretpassword99" >&2
touch "${roDir}/state.db" 2>&1 || { echo "FATAL: cannot write to read-only path ${roDir}/state.db" >&2; exit 2; }
`,
  );

  try {
    const r = await agent('canvas_show', { title: 'RO Crash App', folder: appDir });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.app?.ok, false, JSON.stringify(r.body));
    assert.match(r.body.app.error, /exit code 2/);

    const tok = await canvasToken(r.body.url);
    const page = await fetch(`${CANVAS}/_c/${tok}${r.body.url}`, { headers: { accept: 'text/html', 'sec-fetch-dest': 'iframe' } });
    assert.equal(page.status, 502);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    const html = await page.text();
    // Styled diagnostic error page (not blank)
    assert.match(html, /RO Crash App isn't running \(502\)/);
    assert.match(html, /exit code 2/);
    assert.match(html, /FATAL: cannot write to read-only path/);
    // Writable paths hint present
    assert.match(html, /\$APP_DATA/);
    assert.match(html, /\/shared\/&lt;app&gt;\//);
    assert.match(html, /read-only version folder/i);
    // Secrets scrubbed
    assert.doesNotMatch(html, new RegExp(SECRET_VAL));
    assert.doesNotMatch(html, /supersecretpassword99/);
    // Trimmed to last ~25 lines (early boot line 1 dropped)
    assert.doesNotMatch(html, /\bboot line 1\b/);
    assert.match(html, /\bboot line 30\b/);
  } finally {
    fs.chmodSync(roDir, 0o755);
  }
});

test('APP-SANDBOX1: docs/USING.md and reference/canvas.md document the write-sandbox rule for start.sh folder apps', async () => {
  const { referenceFiles } = await import('../server/master.ts');
  const canvasRef = referenceFiles()['canvas.md']!;
  assert.match(canvasRef, /write-sandbox/i);
  assert.match(canvasRef, /\$APP_DATA/);
  assert.match(canvasRef, /\/shared\/<app>\//);
  assert.match(canvasRef, /read-only/i);

  const using = fs.readFileSync(path.join(REPO, 'docs', 'USING.md'), 'utf8');
  assert.match(using, /write-sandbox/i);
  assert.match(using, /\$APP_DATA/);
  assert.match(using, /\/shared\/<app>\//);
  assert.match(using, /read-only/i);
});
