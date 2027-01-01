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

// PUB1 per-app rework in real Chromium (light + dark):
//   1. Settings → Work has NO "Put it online" card; Settings → Accounts has "Firebase / Google Cloud" card ONLY
//      (link + code sign-in, account shown, Sign out, optional least-privilege service account).
//   2. New App Wizard ON THE CANVAS (founder's calorie-counter example):
//      - 5 plain questions (who uses it, data, sign-in, works when Kriya One is off, phone/computer)
//      - Live proposal: "Browser-only web app on Firebase Hosting" (localStorage/IndexedDB) + "Keep it as a Kriya tool" option
//      - Accept & start building persists per-app record (app.json)
//   3. Build tiny Calorie Counter → publish_plan → publish_preview → approval card in chat → Approve →
//      deploy to REAL local Firebase Hosting EMULATOR → per-app Publish / Status panel ON THE APP!
//   4. Second app chosen as "Kriya tool" (habit-log) has NO Publish button, NO menu item, and NO Publish panel.
// Screenshots (light + dark) saved to $SCREENSHOT_DIR when set:
//   pub1-accounts-{light,dark}.png, pub1-wizard-{light,dark}.png,
//   pub1-proposal-{light,dark}.png, pub1-app-panel-{light,dark}.png.

const skip = needsChromium;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const REPO = path.resolve(import.meta.dirname, '..');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function settled(p: Page) {
  await p.evaluate(async () => {
    await Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  await sleep(220);
}

function createMockOAuthServer() {
  const server = http.createServer((req, res) => {
    req.resume();
    if (req.url === '/oauth/token' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'mock-sa-token', expires_in: 3600, token_type: 'Bearer' }));
      return;
    }
    if (req.url?.startsWith('/hosting/v1beta1/projects/') && req.url.endsWith('/sites') && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ sites: [{ name: 'projects/demo-calorie-counter/sites/demo-calorie-counter', defaultUrl: 'https://demo-calorie-counter.web.app', type: 'DEFAULT_SITE' }] }));
      return;
    }
    if (req.url?.startsWith('/hosting/v1beta1/sites/')) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'The caller does not have permission' } }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not found' } }));
  });
  return server;
}

describe('PUB1 per-app: Accounts card, canvas wizard & proposal, calorie-counter emulator E2E, and Kriya tool without publish panel (light + dark)', { skip }, () => {
  const ROOT = tmpDir('kriya-pub1-perapp-ui-');
  const HOME = path.join(ROOT, 'agent');
  const PASSWORD = 'pub1 perapp password';
  const MASTER_TOKEN = 'pub1-perapp-master-token';
  let PORT = 0;
  let BASE = '';
  let SOCKET = '';
  let server: ChildProcess | null = null;
  let oauthServer: http.Server;
  let oauthPort = 0;
  let out = '';
  let cookie = '';
  let browser: Browser;
  let saJson = '';

  const navigate = (p: string): Promise<string> =>
    new Promise((resolve, reject) =>
      http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve(s));
      }).on('error', reject));

  async function post(p: string, body: unknown) {
    const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
    const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    assert.ok(r.status < 300, `${p}: ${r.status} ${await r.text()}`);
  }

  async function agentVerb(verb: string, args: unknown) {
    const r = await fetch(`${BASE}/api/agent/${verb}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${MASTER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    const j = await r.json();
    assert.ok(r.status < 300, `verb ${verb}: ${r.status} ${JSON.stringify(j)}`);
    return j as any;
  }

  before(async () => {
    oauthServer = createMockOAuthServer();
    await new Promise<void>((r) => oauthServer.listen(0, '127.0.0.1', () => r()));
    oauthPort = (oauthServer.address() as { port: number }).port;

    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    saJson = JSON.stringify({
      type: 'service_account',
      project_id: 'demo-calorie-counter',
      private_key_id: 'k1',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      client_email: 'kriya-deploy@demo-calorie-counter.iam.gserviceaccount.com',
      token_uri: `http://127.0.0.1:${oauthPort}/oauth/token`,
    });

    const FAKE_CLAUDE = path.join(ROOT, 'fake-claude.mjs');
    fs.writeFileSync(FAKE_CLAUDE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });

    // Wrapper CLI: handles `login --no-localhost` cleanly with a mock while delegating `emulators:start` to the REAL `firebase` binary!
    const REAL_FIREBASE = spawnSync('which', ['firebase'], { encoding: 'utf8' }).stdout.trim() || 'firebase';
    const HYBRID_FIREBASE = path.join(ROOT, 'hybrid-firebase.mjs');
    fs.writeFileSync(
      HYBRID_FIREBASE,
      `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('15.31.0'); process.exit(0); }
if (args[0] === 'login') {
  const cfgDir = path.join(process.env.XDG_CONFIG_HOME, 'configstore');
  fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
  const cfgFile = path.join(cfgDir, 'firebase-tools.json');
  if (args.includes('--no-localhost') && args.length === 2) {
    fs.writeFileSync(cfgFile, JSON.stringify({ tempLoginState: { sessionId: 'ab123-uuid', codeVerifier: 'v' } }), { mode: 0o600 });
    console.log('To sign in to the Firebase CLI:\\n\\n1. Take note of your session ID:\\n\\n   AB123\\n\\n2. Visit the URL below on any device and follow the instructions to get your code:\\n\\n   https://auth.firebase.tools/login?code_challenge=demo&session=ab123-uuid&attest=sig\\n\\n3. Complete the login by running:\\n\\n   firebase login <authorizationCode>');
    process.exit(0);
  }
  fs.writeFileSync(cfgFile, JSON.stringify({ user: { email: 'maker@example.test' }, tokens: { access_token: 'secret-oauth-tok', refresh_token: 'secret-refresh-tok', expires_at: Date.now() + 3600_000 } }), { mode: 0o600 });
  console.log('Success! Logged in as maker@example.test');
  process.exit(0);
}
const child = spawn(${JSON.stringify(REAL_FIREBASE)}, args, { stdio: 'inherit', env: process.env });
process.on('SIGTERM', () => child.kill('SIGTERM'));
process.on('SIGINT', () => child.kill('SIGINT'));
child.on('exit', (c, sig) => process.exit(c ?? (sig ? 1 : 0)));
`,
      { mode: 0o755 },
    );

    const CLAUDE_DIR = path.join(ROOT, 'claude');
    fs.mkdirSync(CLAUDE_DIR, { recursive: true });
    const stateDir = path.join(HOME, 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'state.json'),
      JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER_TOKEN, configHash: null, turn: null } } }),
    );

    // Pre-create second app: personal Kriya tool "Habit Log" (non-publishable)
    const toolDir = path.join(HOME, 'tools', 'habit-log');
    fs.mkdirSync(path.join(toolDir, 'app'), { recursive: true });
    fs.writeFileSync(
      path.join(toolDir, 'manifest.json'),
      JSON.stringify({
        slug: 'habit-log',
        name: 'Habit Log',
        description: 'Private daily habit checklist inside Kriya One',
        app: { static: 'app' },
        publish: { id: 'habit-log', stack: 'kriya-tool', tier: 'T3', publishable: false, provider: 'kriya-one' },
      }, null, 2),
    );
    fs.writeFileSync(
      path.join(toolDir, 'app', 'index.html'),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Habit Log</title><style>body{font-family:system-ui;padding:24px}</style></head><body><h1>Habit Log</h1><p>Private Kriya tool — runs locally inside Kriya One.</p></body></html>`,
    );

    PORT = await freePort(2);
    BASE = `http://127.0.0.1:${PORT}`;
    SOCKET = `upa-test-pub1perapp-${PORT}`;
    chooseClassic(HOME);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      KRIYA_MODE: 'one',
      UPA_HOME: HOME, ...ownHome(HOME),
      UPA_PORT: String(PORT),
      UPA_CANVAS_PORT: String(PORT + 1),
      UPA_NO_AGENTS: '1',
      UPA_TOOLS: 'none',
      UPA_CLAUDE_BIN: FAKE_CLAUDE,
      UPA_FIREBASE_BIN: HYBRID_FIREBASE,
      // dev.6 review: the server ignores a pasted key's token_uri (only Google's token endpoint, or this test override).
      UPA_PUBLISH_MOCK_API: JSON.stringify({
        oauth: `http://127.0.0.1:${oauthPort}/oauth/token`,
        hosting: `http://127.0.0.1:${oauthPort}/hosting`,
        firebase: `http://127.0.0.1:${oauthPort}/firebase`,
      }),
      CLAUDE_CONFIG_DIR: CLAUDE_DIR,
      UPA_TMUX_SOCKET: SOCKET,
    };
    for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];

    server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
      server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
    });
    const code = out.match(/setup code: ([\w-]+)/)?.[1];
    await post('/api/one/setup/password', { code, password: PASSWORD });
    await post('/api/one/brand', { name: 'Asha', org: 'Kriya Demo' });
    await post('/api/one/setup/finish', {});
    browser = await launchChromium();
  });

  after(async () => {
    await browser?.close().catch(() => {});
    if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
    spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
    await new Promise<void>((r) => oauthServer.close(() => r()));
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  test('Accounts card, canvas wizard + proposal, calorie-counter emulator deploy + per-app Publish panel, and Kriya tool with no publish panel', { timeout: 120_000 }, async () => {
    const errors: string[] = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 920 }, colorScheme: 'light' });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(e.message));

    await p.goto(`${BASE}/login`);
    await p.fill('input[type=password]', PASSWORD);
    await p.press('input[type=password]', 'Enter');
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));

    // 1. Settings → Work must NOT have "Put it online" card
    await p.goto(`${BASE}/setup#settings/work/skills`);
    await p.waitForSelector('#skills, [data-setting="skills"]');
    assert.equal(await p.locator('#publish, [data-setting="publish"]').count(), 0, 'Settings → Work must not contain Put it online');

    // 2. Settings → Accounts → Firebase / Google Cloud card (sign-in ONLY)
    await p.goto(`${BASE}/setup#settings/accounts/firebase`);
    await p.waitForSelector('#firebase');
    await settled(p);
    assert.equal(await p.locator('#firebase [data-pub-wizard]').count(), 0, 'Accounts card must NOT contain the app wizard');
    assert.equal(await p.locator('#firebase [data-pub-sites]').count(), 0, 'Accounts card must NOT contain a global deployed apps list');
    // When the Firebase CLI is available, the "not installed" notice must never appear and the start button is enabled.
    assert.equal(await p.locator('#firebase [data-fb-cli-missing]').count(), 0, 'must not show CLI missing notice when CLI is installed');
    assert.equal(await p.locator('#firebase [data-act="fb-auth-start"]').isDisabled(), false);

    // Test link + code sign-in flow: start → reaches code screen → cancel → start again → finish
    await p.click('#firebase [data-act="fb-auth-start"]');
    await p.waitForSelector('#firebase [data-fb-session-id]');
    assert.equal((await p.textContent('#firebase [data-fb-session-id]'))?.trim(), 'AB123');
    await p.click('#firebase [data-act="fb-auth-cancel"]');
    await p.waitForSelector('#firebase [data-act="fb-auth-start"]');
    await p.click('#firebase [data-act="fb-auth-start"]');
    await p.waitForSelector('#firebase [data-fb-session-id]');
    assert.equal((await p.textContent('#firebase [data-fb-session-id]'))?.trim(), 'AB123');
    await p.fill('#firebase input[name="fb-auth-code"]', 'DEMO-CODE-123');
    await p.click('#firebase [data-act="fb-auth-finish"]');
    await p.waitForSelector('#firebase [data-fb-account] >> text=maker@example.test');
    await settled(p);

    // Screenshot Accounts card (light + dark)
    if (SHOTS) await p.locator('#firebase').screenshot({ path: path.join(SHOTS, 'pub1-accounts-light.png') });
    await p.emulateMedia({ colorScheme: 'dark' });
    await settled(p);
    if (SHOTS) await p.locator('#firebase').screenshot({ path: path.join(SHOTS, 'pub1-accounts-dark.png') });
    await p.emulateMedia({ colorScheme: 'light' });
    await settled(p);

    // Test Sign out, then verify clear "CLI not available" state when server reports cli.available=false, then Service Account connection
    await p.click('#firebase [data-act="fb-auth-signout"]');
    await p.locator('dialog button:has-text("Sign out"), .kit-dialog button:has-text("Sign out")').last().click();
    await p.waitForSelector('#firebase [data-act="fb-auth-start"]');
    await p.route('**/api/one/accounts/firebase', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const orig = await route.fetch();
      const j = await orig.json();
      await route.fulfill({ response: orig, json: { ...j, cli: { available: false, version: null } } });
    });
    await p.reload();
    await p.waitForSelector('#firebase [data-fb-cli-missing]');
    await settled(p);
    const missingText = await p.locator('#firebase [data-fb-cli-missing]').innerText();
    assert.match(missingText, /Firebase CLI|service account/i);
    assert.equal(await p.locator('#firebase [data-act="fb-auth-start"]').isDisabled(), true, 'start button disabled when CLI is missing');
    if (SHOTS) await p.locator('#firebase').screenshot({ path: path.join(SHOTS, 'pub1-accounts-missing-light.png') });
    await p.emulateMedia({ colorScheme: 'dark' });
    await settled(p);
    if (SHOTS) await p.locator('#firebase').screenshot({ path: path.join(SHOTS, 'pub1-accounts-missing-dark.png') });
    await p.emulateMedia({ colorScheme: 'light' });
    await p.unroute('**/api/one/accounts/firebase');
    // NAT-FB1: where Kriya may set up the Firebase tools itself, the button stays on and says so ("on this computer").
    await p.route('**/api/one/accounts/firebase', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const orig = await route.fetch();
      const j = await orig.json();
      await route.fulfill({ response: orig, json: { ...j, cli: { available: false, version: null, canInstall: true, installing: false, error: null } } });
    });
    await p.reload();
    await p.waitForSelector('#firebase [data-fb-cli-install]');
    assert.match(await p.locator('#firebase [data-fb-cli-install]').innerText(), /sets up the Firebase tools on this computer/);
    assert.equal(await p.locator('#firebase [data-act="fb-auth-start"]').isDisabled(), false, 'start button on: the first sign-in installs it');
    assert.equal(await p.locator('#firebase [data-fb-cli-missing]').count(), 0);
    await p.unroute('**/api/one/accounts/firebase');
    await p.reload();
    await p.waitForSelector('#firebase [data-act="fb-auth-start"]');
    assert.equal(await p.locator('#firebase [data-fb-cli-missing]').count(), 0);
    await p.locator('#firebase details[data-fb-sa] > summary').click();
    await p.fill('#firebase textarea[name="fb-sa-json"]', saJson);
    await p.click('#firebase [data-act="fb-sa-save"]');
    await p.waitForSelector('#firebase [data-fb-account] >> text=kriya-deploy@demo-calorie-counter.iam.gserviceaccount.com');

    // 3. Open the New App Wizard ON THE CANVAS for the founder's Calorie Counter
    await p.goto(BASE);
    await p.waitForSelector('#canvas-pane');
    const wiz = await agentVerb('app_wizard', {
      title: 'Daily Calorie Counter',
      app_id: 'calorie-counter',
      description: "Track my calories and see if I'm within today's limit",
    });
    assert.equal(wiz.ok, true);

    await p.waitForSelector('iframe.frame:not(.loading)');
    const wizFrame = p.frameLocator('iframe.frame');
    await wizFrame.locator('[data-wizard-questions]').waitFor();
    await settled(p);

    // Verify description-first inference: shows what was understood from the calorie-counter description
    // and ONLY asks the remaining un-inferred questions (offlineKriya, device) until "Edit all answers" is clicked!
    await wizFrame.locator('[data-wizard-inferred]').waitFor();
    assert.equal(await wizFrame.locator('fieldset[data-question="data"]').count(), 0, 'data was inferred and must not be asked up front');
    assert.equal(await wizFrame.locator('fieldset[data-question="device"]').count(), 1, 'phone vs computer was not stated and must be asked');

    // Screenshot Wizard on the canvas (light + dark)
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'pub1-wizard-light.png') });
    await p.emulateMedia({ colorScheme: 'dark' });
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'pub1-wizard-dark.png') });
    await p.emulateMedia({ colorScheme: 'light' });
    await settled(p);

    // Answer the remaining question: Phone
    await wizFrame.locator('input[name="device"][value="phone"]').check();

    // Verify Proposal card shows Chosen variant, Why, Cost (Free tier vs Paid), and Alternatives (incl. Kriya tool)!
    const propLocator = wizFrame.locator('[data-wizard-proposal]');
    await wizFrame.locator('[data-proposed-stack="browser-only-hosting"]').waitFor();
    const propText = await propLocator.innerText();
    assert.match(propText, /Browser-only web app on Firebase Hosting/i);
    assert.match(propText, /Why:/i);
    assert.match(propText, /localStorage|IndexedDB/i);
    assert.match(propText, /Free tier/i);
    assert.match(propText, /Paid/i);
    assert.match(propText, /Keep it as a Kriya tool/i);

    // Scroll proposal cleanly into view and screenshot Proposal on the canvas (light + dark)
    await propLocator.scrollIntoViewIfNeeded();
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'pub1-proposal-light.png') });
    await p.emulateMedia({ colorScheme: 'dark' });
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'pub1-proposal-dark.png') });
    await p.emulateMedia({ colorScheme: 'light' });
    await settled(p);

    // Also confirm "Edit all answers" expands all 5 questions cleanly
    await wizFrame.locator('[data-act="wizard-show-all"]').click();
    await wizFrame.locator('fieldset[data-question="data"]').waitFor();
    assert.equal(await wizFrame.locator('fieldset[data-question]').count(), 5);

    // Accept the proposal on the canvas!
    await wizFrame.locator('#wiz-project').fill('demo-calorie-counter');
    await wizFrame.locator('#wiz-site').fill('calorie-counter');
    await wizFrame.locator('[data-act="wizard-accept"]').click();
    await wizFrame.locator('[data-wizard-accepted]').waitFor();

    // Wait briefly for server canvas.state listener to persist app record
    await sleep(300);

    // 4. Build tiny Calorie Counter sample in workspace and show it on the canvas
    const calDir = path.join(HOME, 'workspaces', 'calorie-counter');
    fs.mkdirSync(calDir, { recursive: true });
    fs.writeFileSync(
      path.join(calDir, 'index.html'),
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Daily Calorie Counter</title><link rel="stylesheet" href="style.css"></head><body><main class="cal"><h1>Daily Calorie Counter</h1><p class="sub">Saved privately in your browser (localStorage)</p><div class="meter"><strong id="total">1,420</strong><span> / 2,000 kcal today · Within limit</span></div><ul class="log"><li>Oats &amp; berries — 420 kcal</li><li>Dal, rice &amp; salad — 650 kcal</li><li>Greek yogurt &amp; almonds — 350 kcal</li></ul></main><script src="app.js"></script></body></html>`,
    );
    fs.writeFileSync(
      path.join(calDir, 'app.js'),
      `const KEY='daily-calories';if(!localStorage.getItem(KEY)){localStorage.setItem(KEY,JSON.stringify({limit:2000,total:1420}));}\n`,
    );
    fs.writeFileSync(
      path.join(calDir, 'style.css'),
      `:root{color-scheme:light dark;--bg:#f7f8fa;--card:#fff;--fg:#161922;--mut:#5b6475;--ok:#157a4c} @media(prefers-color-scheme:dark){:root{--bg:#12141a;--card:#1a1e27;--fg:#eef1f7;--mut:#9aa3b5;--ok:#4cd295}} body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;padding:24px}.cal{max-width:520px;margin:0 auto;background:var(--card);border-radius:14px;padding:20px 22px}.sub{color:var(--mut);margin-top:4px}.meter{font-size:18px;color:var(--ok);margin:14px 0}.log{padding-left:18px}\n`,
    );

    const shownCal = await agentVerb('canvas_show', { title: 'Daily Calorie Counter', folder: calDir });
    const emuPort1 = await freePort(1);
    const emuPort2 = await freePort(1);

    // Plan → Preview → Approval → Deploy to REAL Hosting EMULATOR
    const plan = await agentVerb('publish_plan', { app_id: 'calorie-counter', folder: calDir, item_id: shownCal.item_id, target: 'emulator' });
    await agentVerb('publish_preview', { app_id: 'calorie-counter', plan_id: plan.plan_id, dry_run: true, emulator_port: emuPort1 });
    const ask = await agentVerb('publish_deploy', { app_id: 'calorie-counter', plan_id: plan.plan_id, target: 'emulator', emulator_port: emuPort2 });
    assert.equal(ask.status, 'pending');

    const apCard = p.locator('.msg.card.approval.pending').last();
    await apCard.waitFor();
    const apText = await apCard.innerText();
    assert.match(apText, /Daily Calorie Counter/);
    assert.match(apText, /calorie-counter/);
    assert.match(apText, /demo-calorie-counter/);
    assert.match(apText, /index\.html/);

    // Approve in UI → deploys to real Hosting EMULATOR!
    await apCard.locator('button.primary', { hasText: 'Approve' }).click();
    await p.waitForSelector('.msg.card.approval.approved');
    const deployed = await agentVerb('publish_deploy', { app_id: 'calorie-counter', plan_id: plan.plan_id, approval_id: ask.approval_id });
    assert.equal(deployed.ok, true, `emulator deploy failed: ${deployed.error}`);
    assert.equal(deployed.deploy_target, 'emulator');

    // Open per-app Publish / Status panel right ON THE APP!
    await p.locator('#item-tabs button').filter({ has: p.locator('.t', { hasText: /^Daily Calorie Counter$/ }) }).click();
    await p.waitForSelector('.item-bar [data-app-publish-btn]');
    await p.click('.item-bar [data-app-publish-btn]');
    await p.waitForSelector('[data-app-publish-panel="calorie-counter"]');
    await settled(p);

    const panelText = await p.locator('[data-app-publish-panel="calorie-counter"]').innerText();
    assert.match(panelText, /Daily Calorie Counter/);
    assert.match(panelText, /Browser-only web app/i);
    assert.match(panelText, /T1/);
    assert.match(panelText, /127\.0\.0\.1:/);
    assert.match(panelText, /Hosting emulator/i);
    assert.match(panelText, /Release history/i);

    // Screenshot per-app Publish / Status panel ON THE APP (light + dark)
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'pub1-app-panel-light.png') });
    await p.emulateMedia({ colorScheme: 'dark' });
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'pub1-app-panel-dark.png') });
    await p.emulateMedia({ colorScheme: 'light' });
    await settled(p);

    // 5. Open second app chosen as "Kriya tool" (Habit Log) → assert NO Publish button, NO menu item, NO Publish panel!
    await agentVerb('canvas_open_tool', { tool: 'habit-log', title: 'Habit Log' });
    await p.locator('#item-tabs button', { hasText: 'Habit Log' }).click();
    await p.locator('.item-bar .t', { hasText: 'Habit Log' }).waitFor();
    await settled(p);
    assert.equal(await p.locator('.item-bar [data-app-publish-btn]').count(), 0, 'Kriya tool must NOT have a Publish button');
    assert.equal(await p.locator('[data-app-publish-panel]').count(), 0, 'Kriya tool must NOT show a Publish panel');

    // Open ⋯ menu on Habit Log and confirm no Publish / Status entry
    await p.click('.item-bar .item-more');
    await sleep(150);
    const menuText = await p.locator('.ts-menu, [role="menu"]').last().innerText();
    assert.doesNotMatch(menuText, /Publish \/ Status/i, 'Kriya tool menu must NOT show Publish / Status');
    await p.keyboard.press('Escape');

    // 6. Open New App Wizard for founder's PWA To-Do description (negation + personal scope + browser storage + PWA + offline)
    const pwaWiz = await agentVerb('app_wizard', {
      title: 'Personal PWA To-Do',
      app_id: 'personal-pwa-todo',
      description:
        'A to-do app just for one person, tasks stored in their own browser (no sign-in), installable on the phone home screen as a PWA and working offline.',
    });
    assert.equal(pwaWiz.ok, true);
    assert.equal(pwaWiz.proposal.recommended.id, 'browser-only-hosting');

    await p.waitForSelector('iframe.frame:not(.loading)');
    const pwaFrame = p.frameLocator('iframe.frame');
    await pwaFrame.locator('[data-proposed-stack="browser-only-hosting"]').waitFor();
    await pwaFrame.locator('[data-proposal-pwa-chip]').waitFor();
    await pwaFrame.locator('[data-proposal-pwa]').waitFor();
    await settled(p);
    assert.equal(await pwaFrame.locator('fieldset[data-question]').count(), 0, 'all 5 questions inferred for founder PWA To-Do');
    const pwaPropText = await pwaFrame.locator('[data-wizard-proposal]').innerText();
    assert.match(pwaPropText, /Browser-only web app on Firebase Hosting/i);
    assert.match(pwaPropText, /Installable \(PWA\) \+ works offline/i);
    assert.match(pwaPropText, /manifest\.webmanifest/i);

    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'wizard-pwa-proposal-light.png') });
    await p.emulateMedia({ colorScheme: 'dark' });
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'wizard-pwa-proposal-dark.png') });
    await p.emulateMedia({ colorScheme: 'light' });

    // 7. PUB-WIZ2 + Ashwin 2a/2b/2c: New App Wizard existing project vs Create new Firebase project toggle,
    //    site picker, Firestore region picker, auto-create workspace folder on accept, and preview error visibility!
    const provWiz = await agentVerb('app_wizard', {
      title: 'Flatmate Split',
      app_id: 'flatmate-split',
      description: 'Shared expense list for my flatmates with Google sign-in on our phones',
    });
    assert.equal(provWiz.ok, true);
    assert.equal(provWiz.proposal.recommended.id, 'web-firestore-auth');

    await p.waitForSelector('iframe.frame:not(.loading)');
    const provFrame = p.frameLocator('iframe.frame');
    await provFrame.locator('[data-proposed-stack="web-firestore-auth"]').waitFor();
    await provFrame.locator('[data-project-mode-toggle]').waitFor();

    // Default existing project mode: site selector defaults to project default site (NOT non-existent "flatmate-split"!)
    assert.equal(await provFrame.locator('[data-proposal-config]').getAttribute('data-project-mode'), 'existing');
    assert.equal(await provFrame.locator('#wiz-site').inputValue(), 'demo-calorie-counter', '2a: must default to project default site, not non-existent app slug');
    await provFrame.locator('[data-proposal-config]').scrollIntoViewIfNeeded();
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'wiz2-existing-project-light.png') });
    await p.emulateMedia({ colorScheme: 'dark' });
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'wiz2-existing-project-dark.png') });
    await p.emulateMedia({ colorScheme: 'light' });
    await settled(p);

    // Toggle to "Create new Firebase project" right inside the wizard!
    await provFrame.locator('[data-act="project-mode-create"]').click();
    await provFrame.locator('[data-create-project-form]').waitFor();
    assert.equal(await provFrame.locator('[data-proposal-config]').getAttribute('data-project-mode'), 'create');
    assert.equal(await provFrame.locator('#wiz-firestore-region').inputValue(), 'asia-south1', 'Firestore region defaults to asia-south1');
    assert.equal(await provFrame.locator('#wiz-opt-firestore').isChecked(), true, 'T2 auto-checks Firestore');
    assert.equal(await provFrame.locator('#wiz-opt-auth').isChecked(), true, 'T2 auto-checks Auth');
    const previewPlanText = await provFrame.locator('[data-provision-preview]').innerText();
    assert.match(previewPlanText, /flatmate-split/);
    assert.match(previewPlanText, /asia-south1/);
    assert.match(previewPlanText, /Free Spark tier/i);

    await provFrame.locator('[data-proposal-config]').scrollIntoViewIfNeeded();
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'wiz2-create-project-light.png') });
    await p.emulateMedia({ colorScheme: 'dark' });
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'wiz2-create-project-dark.png') });
    await p.emulateMedia({ colorScheme: 'light' });
    await settled(p);

    // Accept with Create new Firebase project -> immediately auto-creates /workspaces/flatmate-split + app.json (Ashwin 2b)!
    await provFrame.locator('[data-act="wizard-accept"]').click();
    await provFrame.locator('[data-wizard-accepted]').waitFor();
    await sleep(350);
    const splitDir = path.join(HOME, 'workspaces', 'flatmate-split');
    assert.ok(fs.existsSync(splitDir), '2b: workspace folder must be created immediately on wizard accept');
    assert.ok(fs.existsSync(path.join(splitDir, 'app.json')), '2b: app.json must be written immediately on wizard accept');
    const splitMeta = JSON.parse(fs.readFileSync(path.join(splitDir, 'app.json'), 'utf8'));
    assert.equal(splitMeta.provisionIntent?.projectMode, 'create');
    assert.equal(splitMeta.provisionIntent?.firestoreLocation, 'asia-south1');

    // 8. Ashwin 2c: verify preview error callout surfaces cleanly in the Publish / Status panel!
    const errDir = path.join(HOME, 'workspaces', 'preview-err-ui');
    fs.mkdirSync(errDir, { recursive: true });
    fs.writeFileSync(path.join(errDir, 'index.html'), '<!doctype html><h1>Preview Err UI</h1>');
    const shownErr = await agentVerb('canvas_show', { title: 'Preview Err UI', folder: errDir });
    const errPlan = await agentVerb('publish_plan', {
      app_id: 'preview-err-ui',
      folder: errDir,
      item_id: shownErr.item_id,
      project_id: 'demo-calorie-counter',
      site_id: 'missing-site-ui',
    });
    const prevFailResp = await fetch(`${BASE}/api/agent/publish_preview`, {
      method: 'POST',
      headers: { authorization: `Bearer ${MASTER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: 'preview-err-ui', plan_id: errPlan.plan_id, channel_id: 'p1' }),
    });
    assert.ok(prevFailResp.status >= 400, 'preview against mock without hosting endpoint must fail and record lastPreviewError');

    await p.locator('#item-tabs button').filter({ has: p.locator('.t', { hasText: /^Preview Err UI$/ }) }).click();
    await p.waitForSelector('.item-bar [data-app-publish-btn="preview-err-ui"]');
    await p.click('.item-bar [data-app-publish-btn="preview-err-ui"]');
    await p.waitForSelector('[data-app-publish-panel="preview-err-ui"] [data-app-preview-error]');
    await settled(p);
    const errCalloutText = await p.locator('[data-app-publish-panel="preview-err-ui"] [data-app-preview-error]').innerText();
    assert.match(errCalloutText, /Last preview failed/i);
    assert.match(errCalloutText, /How to fix:/i);

    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'pub-preview-error-light.png') });
    await p.emulateMedia({ colorScheme: 'dark' });
    await settled(p);
    if (SHOTS) await p.locator('#canvas-pane').screenshot({ path: path.join(SHOTS, 'pub-preview-error-dark.png') });
    await p.emulateMedia({ colorScheme: 'light' });

    await ctx.close();
    assert.deepEqual(errors, []);
  });
});
