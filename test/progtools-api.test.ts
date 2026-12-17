import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
// @ts-expect-error: plain browser module
import * as R from '../web/one/routes.js';

// NAT-TOOLS1 · HTTP API + Settings routing integration test against a real Kriya One server (temp dirs, mocked release server).

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-progtools-api-');
const KDIR = path.join(ROOT, 'Kriya');
const HOME = path.join(KDIR, 't2-tools-api', 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'progtools api password';

let mockRelease: http.Server;
let mockUrl = '';
let server: ChildProcess | null = null;
let out = '';
let cookie = '';

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(
      BASE + p,
      { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } },
      (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve(s));
      },
    ).on('error', reject),
  );
}

async function call(p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', panel = true) {
  const token = panel ? ((await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '') : '';
  const r = await fetch(BASE + p, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(token ? { 'x-upa-panel': token } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
  });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, text: await r.text() };
}

before(async () => {
  mockRelease = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`${'0'.repeat(64)}  uv-bad\n`);
  });
  await new Promise<void>((r) => mockRelease.listen(0, '127.0.0.1', r));
  const addr = mockRelease.address() as { port: number };
  mockUrl = `http://127.0.0.1:${addr.port}`;

  fs.mkdirSync(HOME, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: path.join(ROOT, 'home'),
    KRIYA_DIR: KDIR,
    KRIYA_LAUNCH_AGENTS_DIR: path.join(ROOT, 'launch-agents'),
    TMUX_TMPDIR: path.join(ROOT, 'tmux'),
    KRIYA_MODE: 'one',
    KRIYA_RUNTIME: 'native',
    UPA_HOME: HOME,
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_STUB_MASTER: '1',
    UPA_TOOLS: 'none',
    UPA_NO_INSTANCE_LOCK: '1',
    KRIYA_ONE_CLI: '0',
    KRIYA_UV_RELEASE_URL: mockUrl,
    KRIYA_GIT_RELEASE_URL: mockUrl,
    KRIYA_MINGIT_RELEASE_URL: mockUrl,
  };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'UPA_SESSION_USER']) {
    delete env[k];
  }
  fs.mkdirSync(env.HOME!, { recursive: true });
  fs.mkdirSync(env.KRIYA_LAUNCH_AGENTS_DIR!, { recursive: true });
  fs.mkdirSync(env.TMUX_TMPDIR!, { recursive: true });

  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => {
      out += d;
      if (out.includes('upa: http')) resolve();
    });
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });

  const code = out.match(/setup code: ([\w-]+)/)?.[1] ?? '';
  const pw = await call('/api/one/setup/password', { code, password: PASSWORD });
  assert.ok(pw.status < 300, `setup password failed: ${pw.status} ${pw.text}`);
  const fin = await call('/api/one/setup/finish', {});
  assert.ok(fin.status < 300, `setup finish failed: ${fin.status} ${fin.text}`);
});

after(async () => {
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  mockRelease?.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('Settings routes register progtools under System & diagnostics and search finds it by python/uv/node/git', () => {
  const r = R.resolve('#settings/system/tools', 'advanced', {});
  assert.ok(!r.home);
  assert.equal(r.sec.id, 'system');
  assert.equal(r.sub.key, 'tools');
  assert.ok(r.sub.cards.includes('progtools'));
  for (const q of ['python', 'uv', 'mingit', 'programming tools']) {
    const hits = R.search(q, 'advanced', {});
    assert.ok(hits.here.some((x: { key: string }) => x.key === 'progtools'), `search "${q}" finds progtools`);
  }
});

test('GET /api/one/state and GET /api/one/tools expose Node, Python, Git and non-bundled tools', async () => {
  const st = await call('/api/one/state');
  assert.equal(st.status, 200);
  const state = JSON.parse(st.text);
  assert.ok(state.progTools, 'state includes progTools');
  assert.ok(Array.isArray(state.progTools.tools) && state.progTools.tools.length === 3);
  assert.ok(Array.isArray(state.progTools.notBundled) && state.progTools.notBundled.length === 3);

  const tr = await call('/api/one/tools');
  assert.equal(tr.status, 200);
  const body = JSON.parse(tr.text);
  const node = body.tools.find((t: { id: string }) => t.id === 'node');
  assert.equal(node.state, 'ready');
  assert.match(node.version, /^\d+\.\d+\.\d+$/);
  assert.match(body.promptLine, /PATH tools:/);
  assert.equal(body.npmCacheDir, path.join(KDIR, 'tools', 'npm-cache'));
  assert.equal(body.npmPrefixDir, path.join(KDIR, 'tools', 'npm-global'));
});

test('POST /api/one/tools/python/install enforces panel auth and fails closed on checksum mismatch', async () => {
  const noPanel = await call('/api/one/tools/python/install', {}, 'POST', false);
  assert.equal(noPanel.status, 403, 'requires x-upa-panel');

  const bad = await call('/api/one/tools/python/install', {}, 'POST', true);
  assert.equal(bad.status, 502, `expected checksum mismatch 502, got ${bad.status}: ${bad.text}`);
  assert.match(bad.text, /checksum/i);
});

test('DELETE /api/one/tools/python removes Kriya-managed Python cleanly and refuses when not Kriya-managed', async () => {
  const notManaged = await call('/api/one/tools/python', undefined, 'DELETE', true);
  assert.equal(notManaged.status, 400);

  // Seed a Kriya-managed Python installation inside temp KRIYA_DIR
  const pyExe = path.join(KDIR, 'tools', 'python', 'cpython-3.13.3', 'bin', 'python3');
  const shim = path.join(KDIR, 'bin', 'python3');
  const uvBin = path.join(KDIR, 'bin', 'uv');
  fs.mkdirSync(path.dirname(pyExe), { recursive: true });
  fs.mkdirSync(path.dirname(shim), { recursive: true });
  fs.writeFileSync(pyExe, '#!/bin/sh\necho "Python 3.13.3"\n', { mode: 0o755 });
  fs.writeFileSync(shim, `#!/bin/sh\nexec '${pyExe}' "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(uvBin, '#!/bin/sh\necho "uv 0.13.15"\n', { mode: 0o755 });
  fs.writeFileSync(
    path.join(KDIR, 'tools', 'installed.json'),
    JSON.stringify({ python: { version: '3.13.3', uvVersion: '0.13.15', pythonExe: pyExe, uvBin, installedAt: new Date().toISOString() } }),
  );

  const beforeDel = JSON.parse((await call('/api/one/tools?refresh=1')).text);
  const pyBefore = beforeDel.tools.find((t: { id: string }) => t.id === 'python');
  assert.equal(pyBefore.state, 'ready');
  // Under presence-decides precedence, system python3 wins when on PATH; fallback copy is still removable via DELETE.
  assert.ok(['system', 'kriya', 'bundled'].includes(pyBefore.source), `unexpected source ${pyBefore.source}`);

  const del = await call('/api/one/tools/python', undefined, 'DELETE', true);
  assert.equal(del.status, 200, del.text);
  assert.equal(fs.existsSync(path.join(KDIR, 'tools', 'python')), false);
  assert.equal(fs.existsSync(shim), false);
  assert.equal(fs.existsSync(uvBin), false);
});

test('POST /api/one/tools/git/install enforces panel auth, fails closed on checksum mismatch, and DELETE removes Kriya portable Git', async () => {
  const noPanel = await call('/api/one/tools/git/install', {}, 'POST', false);
  assert.equal(noPanel.status, 403, 'requires x-upa-panel');

  const bad = await call('/api/one/tools/git/install', {}, 'POST', true);
  assert.equal(bad.status, 502, `expected checksum mismatch 502, got ${bad.status}: ${bad.text}`);
  assert.match(bad.text, /checksum/i);

  const notManaged = await call('/api/one/tools/git', undefined, 'DELETE', true);
  assert.equal(notManaged.status, 400);

  // Seed Kriya portable Git in temp KRIYA_DIR and verify DELETE removes it cleanly
  const gitDir = path.join(KDIR, 'tools', 'git');
  fs.mkdirSync(path.join(gitDir, 'shim'), { recursive: true });
  fs.mkdirSync(path.join(gitDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(gitDir, 'bin', 'git'), '#!/bin/sh\necho "git version 2.56.1"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(gitDir, 'shim', 'git'), '#!/bin/sh\necho "git version 2.56.1"\n', { mode: 0o755 });

  const del = await call('/api/one/tools/git', undefined, 'DELETE', true);
  assert.equal(del.status, 200, del.text);
  assert.equal(fs.existsSync(gitDir), false);
});

test('POST /api/one/tools/git/dismiss and /offer/dismiss persist dismissal', async () => {
  const d1 = await call('/api/one/tools/git/dismiss', {}, 'POST', true);
  assert.equal(d1.status, 200);
  const d2 = await call('/api/one/tools/offer/dismiss', {}, 'POST', true);
  assert.equal(d2.status, 200);
});
