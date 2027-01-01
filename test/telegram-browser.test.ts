import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { fakeTelegram, TOKEN } from './fake-telegram.ts';
import { freePort, panelLive, tmpDir, watchPanel } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// Settings → Devices → Telegram (web/one/cards/telegram.js) on the real server (KRIYA_MODE=one, the stub master) with
// a fake Bot API (KRIYA_TELEGRAM_API): the token pasted and never shown again, the pairing link, "Paired" by itself
// when the chat sends the code, a message from Telegram in the panel's chat and the reply back in Telegram, "approve"
// from Telegram leaving the approval pending, the off switch; the routes refuse a page that isn't the settings page;
// the token is in no answer and no log line. Light and dark screenshots (KRIYA_TELEGRAM_SHOTS=<dir>).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-telegram-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-telegram-${PORT}`;
const PASSWORD = 'telegram card password';
const SHOTS = process.env.KRIYA_TELEGRAM_SHOTS ?? '';
const OWNER = { id: 4242001, first_name: 'Asha', last_name: 'K', username: 'asha_k' };

let fake: Awaited<ReturnType<typeof fakeTelegram>>;
let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const contexts: BrowserContext[] = [];
const errors: string[] = [];

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(p: string, body?: unknown, o: { panel?: boolean; method?: string } = {}) {
  const token = o.panel === false ? '' : ((await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '');
  const r = await fetch(BASE + p, { method: o.method ?? (body === undefined ? 'GET' : 'POST'), headers: { ...(cookie ? { cookie } : {}), ...(token ? { 'x-upa-panel': token } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, text: await r.text() };
}
async function until<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const toOwner = () => fake.sent.filter((s) => s.chat_id === OWNER.id && s.method === 'sendMessage');

before(async () => {
  if (skip) return;
  fake = await fakeTelegram({ username: 'asha_kriya_bot' });
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '50', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, KRIYA_TELEGRAM_API: fake.url, KRIYA_TELEGRAM_POLL_S: '1', KRIYA_ONE_CLI: '0' };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'UPA_SHARED_DIR']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  assert.ok((await call('/api/one/setup/password', { code, password: PASSWORD })).status < 300);
  assert.ok((await call('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' })).status < 300);
  assert.ok((await call('/api/one/setup/finish', {})).status < 300);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  await fake?.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function signedIn(o: { dark?: boolean; phone?: boolean } = {}): Promise<Page> {
  const ctx = await browser.newContext({ viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, colorScheme: o.dark ? 'dark' : 'light', ...(o.phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
  contexts.push(ctx);
  await watchPanel(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${o.dark ? 'dark' : 'light'}: ${e.message}`));
  p.on('console', (m) => /Content Security Policy/i.test(m.text()) && errors.push(`CSP: ${m.text().slice(0, 160)}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}
async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  // The card alone: no toast of an earlier action over it.
  await p.addStyleTag({ content: '.k-toasts { display: none !important; }' });
  await p.locator('#telegram').screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

test('the card: BotFather steps, the token pasted and never shown again, a pairing link, "Paired" by itself', { skip, timeout: 120_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/devices/telegram`);
  const card = p.locator('#telegram');
  await card.waitFor();
  assert.match((await card.textContent())!, /@BotFather.*\/newbot/);
  await shot(p, 'telegram-1-setup-light');
  // A wrong token: Telegram's refusal, at the button; nothing kept.
  await card.locator('input[name=telegram-token]').fill('111111111:AAUnknownTokenUnknownTokenUnknown_xyz');
  await card.locator('button[type=submit]').click();
  await p.waitForSelector('#telegram .k-status[data-result=err], #telegram .msg.err');
  assert.match((await card.textContent())!, /Telegram refused that token/);
  await card.locator('input[name=telegram-token]').fill(TOKEN);
  await card.locator('button[type=submit]').click();
  await p.waitForSelector('#telegram a:has-text("@asha_kriya_bot")');
  assert.equal(await card.locator('input[name=telegram-token]').count(), 0, 'the token field is gone');
  assert.ok(!(await p.content()).includes(TOKEN.split(':')[1]!), 'the token is not on the page');
  await card.locator('[data-act=pair]').click();
  const link = await card.locator('a[data-link]').getAttribute('href');
  assert.match(link!, /^https:\/\/t\.me\/asha_kriya_bot\?start=k[\w-]{20}$/);
  await shot(p, 'telegram-2-pairing-light');
  fake.push({ chat: { id: OWNER.id, type: 'private' }, from: OWNER, text: `/start ${new URL(link!).searchParams.get('start')}` });
  await p.waitForSelector('#telegram .pairbox.done', { timeout: 10_000 });
  await card.locator('[data-act=pair-done]').click();
  await p.waitForSelector('#telegram dd:has-text("Asha K (@asha_k)")');
  await until(() => toOwner().some((s) => /^Paired/.test(s.text!)), 'the paired note in Telegram');
  assert.deepEqual(errors, []);
});

test('a message from Telegram shows in the panel’s chat; the reply goes back to Telegram', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn();
  await p.goto(BASE + '/');
  await panelLive(p);
  fake.push({ chat: { id: OWNER.id, type: 'private' }, from: OWNER, text: 'hello from my phone' });
  const msg = p.locator('.msg.user.src-telegram', { hasText: 'hello from my phone' });
  await msg.waitFor({ timeout: 15_000 });
  assert.match((await msg.locator('.from').textContent())!, /telegram/);
  await until(() => toOwner().find((s) => /stub master/.test(s.text!)), 'the reply in Telegram');
  await p.locator('.msg.assistant', { hasText: 'stub master' }).first().waitFor();
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'telegram-5-chat-light.png') });
  assert.deepEqual(errors, []);
});

test('"approve" from Telegram leaves the approval pending and says to use the panel', { skip, timeout: 60_000 }, async () => {
  fake.push({ chat: { id: OWNER.id, type: 'private' }, from: OWNER, text: 'publish the weekend post' });
  await until(async () => JSON.parse((await call('/api/state')).text).approvals?.some((a: any) => a.status === 'pending'), 'the stub’s approval');
  fake.push({ chat: { id: OWNER.id, type: 'private' }, from: OWNER, text: 'approve' });
  await until(() => toOwner().some((s) => /Approvals can’t be given from Telegram/.test(s.text!)), 'the note');
  await new Promise((r) => setTimeout(r, 800));
  const st = JSON.parse((await call('/api/state')).text);
  assert.ok(st.approvals.some((a: any) => a.title === 'Publish the weekend post' && a.status === 'pending'));
  assert.ok(!st.approvals.some((a: any) => a.status === 'approved'));
});

test('the routes: only the settings page changes anything; no answer carries the token', { skip, timeout: 30_000 }, async () => {
  const v = await call('/api/one/telegram');
  assert.equal(v.status, 200);
  assert.ok(!v.text.includes(TOKEN.split(':')[1]!));
  assert.equal(JSON.parse(v.text).owner.name, 'Asha K');
  const st = await call('/api/one/state');
  assert.ok(!st.text.includes(TOKEN.split(':')[1]!));
  // A canvas page or a script with the cookie but not the settings page's panel token.
  assert.equal((await call('/api/one/telegram/unpair', {}, { panel: false })).status, 403);
  assert.equal((await call('/api/one/telegram/on', { on: false }, { panel: false })).status, 403);
  assert.equal(JSON.parse((await call('/api/one/telegram')).text).owner.name, 'Asha K');
});

test('dark theme and the off switch: nothing goes out while off', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn({ dark: true });
  await p.goto(`${BASE}/setup#settings/devices/telegram`);
  await p.waitForSelector('#telegram dd:has-text("Asha K")');
  await shot(p, 'telegram-3-connected-dark');
  const light = await signedIn();
  await light.goto(`${BASE}/setup#settings/devices/telegram`);
  await light.waitForSelector('#telegram dd:has-text("Asha K")');
  await shot(light, 'telegram-3-connected-light');
  await p.locator('#telegram input[name=telegram-on]').uncheck();
  await p.waitForSelector('#telegram .pill:has-text("off")');
  await shot(p, 'telegram-4-off-dark');
  assert.equal(JSON.parse((await call('/api/one/telegram')).text).on, false);
  const n = toOwner().length;
  const polls = fake.paths.filter((x) => x.endsWith('/getUpdates')).length;
  await new Promise((r) => setTimeout(r, 2500));
  assert.ok(fake.paths.filter((x) => x.endsWith('/getUpdates')).length <= polls + 1, 'polling stopped');
  assert.equal(toOwner().length, n);
  await p.locator('#telegram input[name=telegram-on]').check();
  await p.waitForSelector('#telegram .pill:has-text("listening")', { timeout: 10_000 });
  assert.deepEqual(errors, []);
});

test('the server’s log never holds the token', { skip }, () => {
  assert.ok(out.includes('telegram: connected as @asha_kriya_bot'));
  assert.ok(!out.includes(TOKEN.split(':')[1]!), 'no token in the log');
});
