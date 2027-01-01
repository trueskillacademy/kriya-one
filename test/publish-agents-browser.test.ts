import { chooseClassic } from './welcome.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// The part "AI agents" of an app's Publish panel on the real page: what is missing before it is online (the paid plan),
// then the address and the steps. Google is a stand-in that only knows the plan. SCREENSHOT_DIR=<folder> keeps pictures.

const REPO = path.resolve(import.meta.dirname, '..');
const SHOTS = process.env.SCREENSHOT_DIR;
const TOKEN = 'master-token-agents-panel';

describe('Publish panel: AI agents', { skip: needsChromium }, () => {
  const ROOT = tmpDir('agents-panel');
  const HOME = path.join(ROOT, 'home');
  const DIR = path.join(HOME, 'workspaces', 'club-list');
  let server: ChildProcess;
  let google: http.Server;
  let b: Browser;
  let BASE = '';
  let cookie = '';
  let socket = '';
  let plan: boolean | null = false;
  const asked: string[] = [];

  const post = async (p: string, body: unknown) => {
    const page = await new Promise<string>((ok, no) => http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => { let s = ''; r.on('data', (c) => (s += c)).on('end', () => ok(s)); }).on('error', no));
    const r = await fetch(BASE + p, { method: 'POST', headers: { cookie, 'x-upa-panel': page.match(/name="upa-panel" content="([\w-]+)"/)?.[1] ?? '', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    assert.ok(r.ok, `${p}: ${r.status} ${await r.text()}`);
  };
  const verb = async (name: string, args: unknown) => (await (await fetch(`${BASE}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })).json()) as any;
  /** The app's own record says more than the server's: as after a deploy. */
  const record = (o: object) => {
    const f = path.join(DIR, 'app.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), ...o, updatedAt: new Date(Date.now() + 60_000).toISOString() }));
  };

  before(async () => {
    google = http.createServer((q, r) => {
      const say = (c: number, x: unknown) => void r.writeHead(c, { 'content-type': 'application/json' }).end(JSON.stringify(x));
      if (q.url === '/oauth') return say(200, { access_token: 'x', expires_in: 3600 });
      asked.push(`${q.method} ${q.url}`);
      return plan === null ? say(403, { error: { message: 'off' } }) : say(200, { billingEnabled: plan });
    });
    await new Promise<void>((ok) => google.listen(0, '127.0.0.1', ok));
    const at = `http://127.0.0.1:${(google.address() as any).port}`;
    const port = await freePort(2);
    BASE = `http://127.0.0.1:${port}`;
    socket = `upa-test-agentspanel-${port}`;
    chooseClassic(HOME);
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(path.join(DIR, 'index.html'), '<!doctype html><meta name="color-scheme" content="light dark"><title>Club list</title><body style="font-family:system-ui;padding:24px"><h1>Club list</h1>');
    const now = new Date().toISOString();
    fs.writeFileSync(path.join(DIR, 'app.json'), JSON.stringify({ schema: 1, id: 'club-list', title: 'Club list', folder: DIR, stack: 'web-firestore-auth', tier: 'T2', publishable: true, provider: 'firebase-gcp', projectId: 'demo-list-app', siteId: 'demo-list-app', agents: {}, createdAt: now, updatedAt: now }));
    fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
    fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
    const claude = path.join(ROOT, 'claude.mjs');
    fs.writeFileSync(claude, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nprocess.stdin.on('end', () => process.exit(0)).resume();\n`, { mode: 0o755 });
    server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env: { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: claude, CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude'), UPA_TMUX_SOCKET: socket, UPA_PUBLISH_MOCK_API: JSON.stringify({ oauth: `${at}/oauth`, billing: `${at}/billing`, hosting: `${at}/hosting`, firebase: `${at}/firebase` }) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((ok, no) => (server.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && ok())), server.on('exit', (c) => no(new Error(`ended ${c}: ${out}`)))));
    await post('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: 'agents-panel-pass-1' });
    await post('/api/one/brand', { name: 'Asha', org: 'Demo' });
    await post('/api/one/setup/finish', {});
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    await post('/api/one/accounts/firebase/service-account', { json: JSON.stringify({ type: 'service_account', project_id: 'demo-list-app', private_key_id: 'k', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), client_email: 'x@demo-list-app.iam.gserviceaccount.com', token_uri: `${at}/oauth` }) });
    await verb('canvas_show', { title: 'Club list', folder: DIR });
    b = await launchChromium();
  });
  after(async () => {
    await b?.close();
    if (server) await new Promise<void>((ok) => (server.once('exit', () => ok()), server.kill()));
    spawnSync('tmux', ['-L', socket, 'kill-server']);
    google?.close();
  });

  for (const [scheme, width] of [['light', 1280], ['dark', 390]] as const)
    test(`${scheme}, ${width}: the plan is missing, then there; online: the address, the steps, copied`, async () => {
      plan = false;
      record({ agents: {}, liveUrl: null, currentVersion: null, deployTarget: null });
      const x = await b.newContext({ viewport: { width, height: 1000 }, colorScheme: scheme, permissions: ['clipboard-read', 'clipboard-write'] });
      await x.addCookies([{ name: cookie.split('=')[0]!, value: cookie.slice(cookie.indexOf('=') + 1), url: BASE }]);
      const p: Page = await x.newPage();
      p.setDefaultTimeout(12_000);
      const wrong: string[] = [];
      p.on('pageerror', (e) => wrong.push(e.message));
      const open = async () => {
        await p.goto(BASE);
        if (width < 700) await p.locator('#mtab-canvas').click();
        await p.locator('.item-bar [data-app-publish-btn]').click();
        await part.waitFor();
      };
      const part = p.locator('[data-app-agents="club-list"]');
      const shot = async (n: string) => {
        await part.scrollIntoViewIfNeeded();
        assert.ok(await part.evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth), 'nothing sticks out');
        if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `panel-${n}-${scheme}-${width}.png`) });
      };
      await open();
      const n = asked.length;
      await part.getByRole('button', { name: 'Check the plan' }).click();
      await part.getByText('Kriya never changes your billing').waitFor();
      assert.deepEqual(asked.slice(n), ['GET /billing/v1/projects/demo-list-app/billingInfo'], 'it only looks');
      assert.equal(await part.getByRole('link', { name: 'Open the plan at Google' }).getAttribute('href'), 'https://console.firebase.google.com/project/demo-list-app/usage/details');
      await shot('no-plan');
      plan = true;
      await part.getByRole('button', { name: 'Check the plan' }).click();
      await part.getByText('Ready to publish').waitFor();

      const v = 'sites/demo-list-app/versions/v2';
      record({ liveUrl: 'https://demo-list-app.web.app', deployTarget: 'firebase', currentVersion: v, agents: { project: 'demo-list-app', region: 'asia-south1', live: [v], problem: null } });
      await open();
      await part.getByText('https://demo-list-app.web.app/mcp').waitFor();
      await part.getByRole('button', { name: 'Copy' }).focus();
      await p.keyboard.press('Enter');
      await p.getByText('Copied the address').waitFor();
      assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'https://demo-list-app.web.app/mcp');
      assert.equal(await part.getByRole('link', { name: 'See or take back access' }).getAttribute('href'), 'https://demo-list-app.web.app/oauth/access');
      await shot('online');
      // Rolled back to a version from before: the address is not promised.
      record({ currentVersion: 'sites/demo-list-app/versions/v1' });
      await open();
      await part.getByText('This version is not open to AI agents yet').waitFor();
      assert.deepEqual(wrong, []);
      await x.close();
    });
});
