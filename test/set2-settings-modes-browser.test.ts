import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
// @ts-expect-error: a plain browser module without types (web/one/routes.js has no DOM and no imports)
import * as R from '../web/one/routes.js';
import { chooseClassic } from './welcome.ts';

// SET2 in a real Chromium against the real server in Kriya Native mode (KRIYA_RUNTIME=native, no agents): Settings in
// two modes (Express | Advanced) and two levels (a section → one subsection, full width, its pills on top).
//  - a new install starts in Express; the switch persists for the account (POST /api/one/prefs) and keeps the page on
//    the same subsection; values set in Advanced are untouched by a switch;
//  - all 36 older #settings/<category>/<card> addresses open their card in both modes; an Advanced-only one in Express
//    shows with the "Advanced setting" banner; Express search groups "More in Advanced";
//  - the jargon guard: every Express page's visible text has none of the technical words;
//  - screenshots in light and dark at 1440 and 390 px of seven pages, with no console error, page error or failed
//    request (SET2_SCREENSHOTS=<dir> keeps them).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-set2-browser-');
const HOMEDIR = path.join(ROOT, 'home');
const AGENT = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-set2b-${PORT}`;
const PASSWORD = 'set2 browser password';
const SHOTS = process.env.SET2_SCREENSHOTS || path.join(ROOT, 'screenshots');
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };
/** The words Express never shows (the brief's list; CLI, EP and RSS only as capitals, so "click" is fine). */
const JARGON = /\b(containers?|volumes?|daemons?|harness(es)?|onnx|mcp|tmux|jail(s|ed)?|gortex)\b|\b(CLI|EP|RSS)\b/i;
const JARGON_CASE = /\b(CLI|EP|RSS)\b/;
const STRAY_NULL_RE = /\bnull\b|\bundefined\b|nullnull|onnull/i;
const jargonIn = (t: string) => {
  const m = t.match(JARGON);
  if (!m) return null;
  // The capitals-only words are matched case-sensitively (a "cli…" in a word like "click" never matches \b anyway).
  if (/^(cli|ep|rss)$/i.test(m[0]) && !JARGON_CASE.test(t)) return null;
  return m[0];
};

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const contexts: BrowserContext[] = [];

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { ...NAV, ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(p: string, body?: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  const j = await r.json().catch(() => ({}));
  assert.ok(r.status < 300, `${p}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(AGENT, { recursive: true });
  fs.mkdirSync(path.join(HOMEDIR, '.claude'), { recursive: true });
  const fakeAgy = path.join(ROOT, 'fake-agy.sh');
  fs.writeFileSync(fakeAgy, '#!/bin/sh\necho "not signed in"\nexit 1\n', { mode: 0o755 });
  chooseClassic(AGENT);
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: HOMEDIR, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_VOICE_AUTO_SETUP: '0', UPA_HOME: AGENT, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), KRIYA_ONE_PORT: String(PORT),
    UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', KRIYA_ONE_CLI: '0', CLAUDE_CONFIG_DIR: path.join(HOMEDIR, '.claude'),
    UPA_AGY_BIN: fakeAgy, UPA_AGY_HOME: path.join(ROOT, 'agyhome'), CODEX_HOME: path.join(ROOT, 'codexhome'), PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'KRIYA_ONE_BIND', 'UPA_BRAND', 'INVOCATION_ID', 'XPC_SERVICE_NAME']) delete env[k];
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  await call('/api/one/setup/password', { ...(code ? { code } : {}), password: PASSWORD });
  await call('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  await call('/api/one/setup/finish', {});
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  fs.mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

type Watch = { errors: string[]; failed: string[]; on: boolean };
/** A signed-in page; every console error, page error and failed request is kept in `watch`. */
async function signedIn(o: { dark?: boolean; width?: number; height?: number; phone?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1440, height: o.height ?? 900 }, colorScheme: o.dark ? 'dark' : 'light', ...(o.phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
  contexts.push(ctx);
  const p = await ctx.newPage();
  const watch: Watch = { errors: [], failed: [], on: true };
  p.on('pageerror', (e) => watch.on && watch.errors.push(`page error: ${e.message}`));
  p.on('console', (m) => watch.on && m.type() === 'error' && watch.errors.push(`console: ${m.text()}`));
  p.on('requestfailed', (r) => watch.on && watch.failed.push(`${r.method()} ${r.url()}: ${r.failure()?.errorText}`));
  p.on('response', (r) => watch.on && r.status() >= 400 && watch.failed.push(`${r.status()} ${r.url()}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return { p, watch, ctx };
}
/** Go to a settings address (a hash change on the settings page, or the page itself) and wait for its cards. */
async function go(p: Page, hash: string) {
  if (!p.url().includes('/setup')) await p.goto(`${BASE}/setup${hash}`);
  else await p.evaluate((h) => (location.hash = h), hash);
  await p.waitForFunction(() => document.body.classList.contains('s-on') && document.querySelector('#app > [data-setting]'));
}
const setMode = (mode: string) => call('/api/one/prefs', { settingsMode: mode });
const modeIs = (p: Page) => p.evaluate(() => document.documentElement.dataset.settingsMode);
const visibleText = (p: Page) => p.evaluate(() => document.body.innerText);

test('a new install opens Settings in Express; the switch persists for the account and keeps the same subsection', { skip, timeout: 120_000 }, async () => {
  assert.equal((await call('/api/one/state')).prefs.settingsMode, 'express');
  const { p, watch } = await signedIn();
  await go(p, '#settings');
  assert.equal(await modeIs(p), 'express');
  assert.equal(await p.locator('[data-mode-switch] input[value="express"]').isChecked(), true);
  assert.match((await p.textContent('[data-mode-why]')) ?? '', /plain words.*Nothing is lost/);
  // The home page: At a glance (the business tiles), then the sections.
  await p.waitForSelector('[data-glance="ai"]');
  assert.deepEqual(await p.$$eval('[data-glance]', (l) => l.map((x) => (x as HTMLElement).dataset.glance)), ['ai', 'voice', 'phone', 'safety', 'version']);
  // A section opens its first subsection, full width, with the pills on top.
  await go(p, '#settings/voice');
  assert.ok(await p.locator('.s-nav [data-nav="voice"]').count());
  await go(p, '#settings/safety');
  assert.equal(await p.getAttribute('.s-pills a[aria-current="page"]', 'data-sub'), 'password');
  assert.equal(await p.locator('#app > [data-setting]').count(), 1, 'one subsection at a time');
  const w = await p.evaluate(() => [document.querySelector('#app > [data-setting="password"]')!.getBoundingClientRect().width, document.getElementById('app')!.getBoundingClientRect().width]);
  assert.ok(w[0] >= w[1] - 2, `the card is full width (${w[0]} of ${w[1]})`);
  // Switch: Password & safety → Safety Shield › Your password; persisted for the account; the page says Advanced.
  await p.click('[data-mode-switch] label:has(input[value="advanced"])');
  await p.waitForFunction(() => location.hash === '#settings/shield/password');
  await p.waitForSelector('#app > [data-setting="password"]');
  assert.equal(await modeIs(p), 'advanced');
  await p.waitForFunction(async () => (await (await fetch('/api/one/prefs')).json()).prefs.settingsMode === 'advanced');
  assert.equal(await p.evaluate(() => localStorage.getItem('kriya-settings-mode')), 'advanced');
  // A reload (or another device) opens in Advanced.
  await p.reload();
  await p.waitForSelector('#app > [data-setting="password"]');
  assert.equal(await modeIs(p), 'advanced');
  assert.ok(await p.locator('.s-nav [data-nav="engines"]').count(), 'Advanced has AI engines & models');
  assert.ok(await p.locator('.s-nav .adv-tag').count(), 'Advanced-only sections wear the Adv tag');
  // Back to Express: the same subsection's Express place.
  await p.click('[data-mode-switch] label:has(input[value="express"])');
  await p.waitForFunction(() => location.hash === '#settings/safety/password' && document.documentElement.dataset.settingsMode === 'express' && !document.querySelector('.s-nav [data-nav="engines"]'));
  assert.equal(await p.locator('.s-nav [data-nav="engines"]').count(), 0, 'Express has no AI engines section');
  // The localStorage fallback: no account choice → this browser's.
  assert.equal(await p.evaluate(async () => {
    const mod = '/ui/one/state.js';
    const st = await import(mod);
    const was = st.S.prefs;
    st.S.prefs = {};
    localStorage.setItem('kriya-settings-mode', 'advanced');
    const a = st.modeOf();
    localStorage.removeItem('kriya-settings-mode');
    const b = st.modeOf();
    st.S.prefs = was;
    return `${a},${b}`;
  }), 'advanced,express');
  assert.deepEqual(watch.errors, []);
});

test('switching modes keeps every saved value (a voice engine set in Advanced stays in Express and back)', { skip, timeout: 120_000 }, async () => {
  await setMode('advanced');
  await call('/api/one/voice', { mode: 'native', native: { backend: 'onnx', ep: 'cpu', idleExitMin: 5, language: 'hi', handsFree: true } });
  const { p, watch } = await signedIn();
  await go(p, '#settings/voice/how');
  await p.click('[data-auto-care] > summary');
  assert.equal(await p.inputValue('select[name="native-backend"]'), 'onnx');
  assert.equal(await p.inputValue('select[name="native-ep"]'), 'cpu');
  // Express: the simple Voice page, the same language and hands-free.
  await p.click('[data-mode-switch] label:has(input[value="express"])');
  await p.waitForFunction(() => location.hash === '#settings/voice/basics');
  await p.waitForSelector('[data-voice-simple] select[name="simple-language"]');
  assert.equal(await p.inputValue('select[name="simple-language"]'), 'hi');
  assert.equal(await p.locator('input[name="simple-handsfree"]').isChecked(), true);
  assert.equal(await p.locator('[data-voice-simple] select[name="native-backend"]').count(), 0, 'no engine controls in Express');
  // A change in Express writes only what it shows.
  await p.selectOption('select[name="simple-language"]', 'ta');
  await p.waitForFunction(async () => (await (await fetch('/api/one/state')).json()).voice.native.language === 'ta');
  const st = await call('/api/one/state');
  assert.equal(st.voice.mode, 'native');
  assert.equal(st.voice.native.backend, 'onnx');
  assert.equal(st.voice.native.ep, 'cpu');
  assert.equal(st.voice.native.idleExitMin, 5);
  await p.click('[data-mode-switch] label:has(input[value="advanced"])');
  await p.waitForFunction(() => location.hash === '#settings/voice/voice');
  await go(p, '#settings/voice/how');
  await p.click('[data-auto-care] > summary');
  assert.equal(await p.inputValue('select[name="native-backend"]'), 'onnx');
  // The picture of how voice runs here: this computer, the standard engine, the models, asleep or awake.
  await p.waitForSelector('[data-voice-map] svg [data-node="engine"]');
  assert.match((await p.textContent('[data-voice-map] svg')) ?? '', /This computer.*Standard engine.*Listening.*(ASLEEP|AWAKE)/s);
  await call('/api/one/voice', { mode: 'native', native: { backend: 'auto', ep: 'auto', idleExitMin: 0, language: 'en', handsFree: false } });
  assert.deepEqual(watch.errors, []);
});

test('all 36 older #settings/<category>/<card> addresses open their card in both modes; Advanced-only ones carry the banner in Express', { skip, timeout: 300_000 }, async () => {
  const all = Object.entries(R.LEGACY as Record<string, string[]>).flatMap(([cat, keys]) => keys.map((k) => [cat, k] as const));
  assert.equal(all.length, 36);
  for (const mode of ['express', 'advanced']) {
    await setMode(mode);
    const { p, watch } = await signedIn();
    for (const [cat, key] of all) {
      const card = R.cardKeyOf(key);
      await go(p, `#settings/${cat}/${key}`);
      await p.waitForSelector(`#app > [data-setting="${card}"]`, { timeout: 15_000 });
      const banner = await p.locator('#app > [data-adv-banner]').count();
      assert.equal(banner, mode === 'express' && !R.inExpress(card, {}) ? 1 : 0, `${mode} ${cat}/${key}: banner`);
      assert.equal(await modeIs(p), mode, `${mode} ${cat}/${key}: the mode does not change by itself`);
    }
    // In Express, the banner's "Switch to Advanced" switches, and stays on that setting.
    if (mode === 'express') {
      await go(p, '#settings/security/jail');
      await p.click('[data-act="switch-advanced"]');
      await p.waitForFunction(() => document.documentElement.dataset.settingsMode === 'advanced' && location.hash === '#settings/shield/jail' && !document.querySelector('#app > [data-adv-banner]'));
      await p.waitForSelector('#app > [data-setting="jail"]');
      await setMode('express');
    }
    assert.deepEqual(watch.errors, [], `${mode}: no errors`);
  }
});

test('Express search: Express hits, then "More in Advanced" (which opens Advanced there)', { skip, timeout: 120_000 }, async () => {
  await setMode('express');
  const { p, watch } = await signedIn();
  await go(p, '#settings');
  await p.fill('input[name="settings-search"]', 'voice');
  await p.waitForSelector('.results [data-hits="express"] [data-hit="voicesimple"]');
  assert.match((await p.textContent('.results [data-hits="express"]')) ?? '', /In Express/);
  assert.match((await p.textContent('.results [data-hits="advanced"]')) ?? '', /More in Advanced/);
  await p.fill('input[name="settings-search"]', 'onnx');
  await p.waitForSelector('.results [data-hits="advanced"] [data-hit="voicemap"]');
  assert.equal(await p.locator('.results [data-hits="express"]').count(), 0);
  await p.click('.results [data-hits="advanced"] [data-hit="voicemap"]');
  await p.waitForFunction(() => document.documentElement.dataset.settingsMode === 'advanced' && location.hash === '#settings/voice/how');
  await p.waitForSelector('#app > [data-setting="voicemap"]');
  await setMode('express');
  assert.deepEqual(watch.errors, []);
});

test('the jargon guard: no Express page shows a technical word (light, 1440 px and 390 px)', { skip, timeout: 300_000 }, async () => {
  await setMode('express');
  const pages = ['#settings', ...R.sectionsFor('express', {}).flatMap((s: { id: string; subs: { key: string }[] }) => s.subs.map((x) => `#settings/${s.id}/${x.key}`))];
  for (const width of [1440, 390]) {
    const { p, watch } = await signedIn({ width, height: width < 500 ? 844 : 900, phone: width < 500 });
    for (const h of pages) {
      await go(p, h);
      // Live cards fill in after their own calls.
      await p.waitForLoadState('networkidle').catch(() => {});
      await p.waitForTimeout(150);
      const text = await visibleText(p);
      const found = jargonIn(text);
      assert.equal(found, null, `${width}px ${h}: "${found}" in: …${found ? text.slice(Math.max(0, text.search(new RegExp(found, 'i')) - 120), text.search(new RegExp(found, 'i')) + 80) : ''}…`);
    }
    // And the sign-in box opened from a tile.
    await go(p, '#settings/signins/accounts');
    await p.click('[data-act="signin-open-claude"]');
    await p.waitForSelector('[data-signin-open="claude"]');
    await p.waitForTimeout(300);
    assert.equal(jargonIn(await visibleText(p)), null, `${width}px: the Claude sign-in`);
    assert.deepEqual(watch.errors, [], `${width}px: no errors`);
  }
});

test('"How it should work" saves the assistant\'s INSTRUCTIONS.md from Express', { skip, timeout: 120_000 }, async () => {
  await setMode('express');
  const { p, watch } = await signedIn();
  await go(p, '#settings/assistant/instructions');
  await p.waitForSelector('textarea[name="instructions"]:not([disabled])');
  await p.fill('textarea[name="instructions"]', 'Reply in a friendly tone.\nNever send an email without asking me.');
  await p.click('.instructions-card button[type="submit"]');
  await p.waitForSelector('.instructions-card .msg.ok');
  assert.equal(fs.readFileSync(path.join(AGENT, 'master', 'INSTRUCTIONS.md'), 'utf8'), 'Reply in a friendly tone.\nNever send an email without asking me.\n');
  assert.deepEqual(watch.errors, []);
});

test('Advanced › System › Logs & restart: the console with Refresh, Auto-refresh and Copy; Restart Kriya in System and Express › Updates', { skip, timeout: 120_000 }, async () => {
  await setMode('advanced');
  const { p, watch, ctx } = await signedIn();
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await go(p, '#settings/system/diagnostics');
  await p.waitForFunction(() => /upa: http/.test(document.querySelector('[data-logs]')?.textContent ?? ''));
  assert.match((await p.textContent('[data-logs-meta]')) ?? '', /from this run/);
  await p.click('button[name="logs-refresh"]');
  await p.click('button[name="logs-auto"]');
  assert.equal(await p.getAttribute('button[name="logs-auto"]', 'aria-checked'), 'true');
  await p.click('button[name="logs-copy"]');
  assert.match(await p.evaluate(() => navigator.clipboard.readText()), /upa: http/);
  assert.equal(await p.locator('#app button[name="restart-kriya"]').count(), 1);
  await go(p, '#settings/system/version');
  assert.equal(await p.locator('#app button[name="restart-kriya"]').count(), 1, 'always there in System');
  await p.click('button[name="restart-kriya"]');
  await p.waitForSelector('dialog[open]');
  assert.match((await p.textContent('dialog[open]')) ?? '', /Restart Kriya\?/);
  await p.keyboard.press('Escape');
  await setMode('express');
  await go(p, '#settings/updates/version');
  await p.reload();
  await p.waitForSelector('#app button[name="restart-kriya"]');
  assert.equal(jargonIn(await visibleText(p)), null);
  assert.deepEqual(watch.errors, []);
});

test('screenshots: light and dark, 1440 and 390 px, of seven pages, with no console error, page error or failed request', { skip, timeout: 300_000 }, async () => {
  const shots: Array<[string, string, string]> = [
    ['express', '#settings', 'express-at-a-glance'],
    ['express', '#settings/signins/accounts', 'express-sign-ins'],
    ['express', '#settings/voice/basics', 'express-voice'],
    ['advanced', '#settings/voice/how', 'advanced-voice-map'],
    ['advanced', '#settings/computers/map', 'advanced-computers-map'],
    ['advanced', '#settings/shield/overview', 'advanced-safety-shield'],
    ['advanced', '#settings/system/diagnostics', 'advanced-system-logs'],
  ];
  for (const dark of [false, true]) {
    for (const width of [1440, 390]) {
      for (const [mode, hash, name] of shots) {
        await setMode(mode);
        const { p, watch, ctx } = await signedIn({ dark, width, height: width < 500 ? 844 : 900, phone: width < 500 });
        await p.goto(`${BASE}/setup${hash}`, { waitUntil: 'networkidle' });
        await p.waitForSelector('#app > [data-setting]');
        await p.waitForTimeout(400);
        if (hash.includes('voice/how')) await p.waitForSelector('[data-voice-map] svg');
        if (hash.includes('computers')) await p.waitForFunction(() => document.querySelector('[data-computers-map] svg [data-node="hub"]') && !/Loading/.test(document.querySelector('.computersmap-card')?.textContent ?? ''));
        if (hash.includes('shield')) await p.waitForSelector('svg.dg-shield [data-ring]');
        assert.equal(await modeIs(p), mode);
        // The page's text is readable on its background (not the same colour).
        const look = await p.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector('#app h1')!).color]);
        assert.notEqual(look[0], look[1]);
        await p.screenshot({ path: path.join(SHOTS, `${name}-${dark ? 'dark' : 'light'}-${width}.png`), fullPage: true });
        // Nothing scrolls sideways (at 390 px too).
        const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(over <= 1, `${name} ${width}px: ${over}px wider than the window`);
        watch.on = false;
        assert.deepEqual(watch.errors, [], `${name} ${dark ? 'dark' : 'light'} ${width}: console / page errors`);
        assert.deepEqual(watch.failed, [], `${name} ${dark ? 'dark' : 'light'} ${width}: failed requests`);
        await ctx.close();
      }
    }
  }
  await setMode('express');
  assert.equal(fs.readdirSync(SHOTS).filter((f) => f.endsWith('.png')).length >= 28, true);
});

test('NAT-UI1 & NAT-UI2: zero stray null/undefined across EVERY Express & Advanced Settings screen and Chat view; eyebrow numbering matches sidebar', { skip, timeout: 300_000 }, async () => {
  const { p, watch, ctx } = await signedIn({ width: 1440, height: 900 });
  await setMode('express');
  await p.goto(`${BASE}/setup#settings`, { waitUntil: 'networkidle' });
  for (const mode of ['express', 'advanced'] as const) {
    if (mode === 'advanced') {
      await p.click('[data-mode-switch] label:has(input[value="advanced"])');
    }
    await p.waitForFunction((m) => document.documentElement.dataset.settingsMode === m, mode);
    const secs = R.sectionsFor(mode, {}) as Array<{ id: string; name: string; subs: Array<{ key: string }> }>;
    const numbered = secs.filter((s) => s.id !== 'glance');
    const pages = ['#settings', ...secs.flatMap((s) => s.subs.map((x) => `#settings/${s.id}/${x.key}`))];
    for (const h of pages) {
      await go(p, h);
      await p.waitForLoadState('networkidle').catch(() => {});
      await p.waitForTimeout(100);
      const text = await visibleText(p);
      const m = text.match(STRAY_NULL_RE);
      assert.equal(m, null, `${mode} ${h}: stray "${m?.[0]}" in visible text: …${m ? text.slice(Math.max(0, (m.index ?? 0) - 80), (m.index ?? 0) + 80) : ''}…`);
    }
    // Eyebrow numbering matches the sidebar numbering (02 Sign-ins -> 02 / 08 · Sign-ins in Express, etc.)
    await go(p, '#settings/signins/accounts');
    const signinsIdx = numbered.findIndex((s) => s.id === 'signins') + 1;
    const expectedPrefix = `${String(signinsIdx).padStart(2, '0')} / ${String(numbered.length).padStart(2, '0')}`;
    const kicker = (await p.textContent('.sechead .s-kicker')) ?? '';
    assert.ok(kicker.includes(expectedPrefix), `${mode} Sign-ins kicker "${kicker}" should match sidebar number "${expectedPrefix}"`);
  }
  // Chat view + Console bar + no obsolete ⌃ titlebar tip
  await p.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await p.waitForSelector('#input');
  const chatText = await visibleText(p);
  assert.equal(chatText.match(STRAY_NULL_RE), null, `Chat view leaked stray null/undefined: ${chatText}`);
  assert.equal(await p.locator('#one-wco-tip').count(), 0, 'obsolete ⌃ titlebar tip must not exist');
  // Open Agent console to verify terminal bar says "Kriya shortcuts on" without "onnull"
  await p.click('#btn-more');
  await p.locator('.lp-menu [data-view="console"]').click();
  await p.locator('.term-wrap').waitFor();
  const termText = await visibleText(p);
  assert.equal(termText.match(STRAY_NULL_RE), null, `Agent console leaked stray null/undefined: ${termText}`);
  watch.on = false;
  assert.deepEqual(watch.errors, []);
  await ctx.close();
  await setMode('express');
});

test('What it reads at the start (MEMCAP1): the count and the estimates, the limit saved by keyboard, light and dark, desktop and phone', { skip, timeout: 60_000 }, async () => {
  // The first answer of the assistant's conversation, as Claude Code writes it.
  const master = path.join(AGENT, 'master');
  assert.equal((await call('/api/one/startup')).measured, null, 'no answer yet: an estimate'); // (and the session has its id)
  await setMode('advanced');
  for (const [name, o] of Object.entries({ 'desktop-light': {}, 'phone-light': { width: 390, height: 844, phone: true }, 'phone-dark': { width: 390, height: 844, phone: true, dark: true } })) {
    const { p } = await signedIn(o);
    await go(p, '#settings/assistant/startup');
    const said = await p.locator('[data-startup="total"]').innerText();
    assert.match(said, /^About [\d,]+00 tokens, an estimate\. It becomes exact after the first answer\.$/);
    assert.ok(Number(said.replace(/\D/g, '')) > 24_000, said); // 27,798 were counted once
    assert.match(await p.locator('.startup-card tr[data-key="engine"]').innerText(), /usual value/);
    await p.locator('.startup-card').screenshot({ path: path.join(SHOTS, `startup-before-${name}.png`) });
  }
  const sessionId = () => JSON.parse(fs.readFileSync(path.join(AGENT, 'state', 'state.json'), 'utf8')).sessions?.master?.sessionId;
  for (let i = 0; i < 50 && !sessionId(); i++) await new Promise((r) => setTimeout(r, 100));
  const id = sessionId();
  const dir = path.join(HOMEDIR, '.claude', 'projects', fs.realpathSync(master).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-29T10:00:00Z', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 21_000 } } })}\n`);
  await setMode('advanced');
  for (const [name, o] of Object.entries({ 'desktop-light': {}, 'desktop-dark': { dark: true }, 'phone-light': { width: 390, height: 844, phone: true }, 'phone-dark': { width: 390, height: 844, phone: true, dark: true } })) {
    const { p, watch } = await signedIn(o);
    await go(p, '#settings/assistant/startup');
    await p.waitForSelector('[data-startup="total"]');
    assert.match(await p.locator('[data-startup="total"]').innerText(), /^21,010 tokens counted by the model/);
    assert.match(await p.locator('.startup-card tr[data-key="instructions"]').innerText(), /estimate/);
    assert.match(await p.locator('.startup-card tr[data-key="engine"]').innerText(), /the rest of the count/);
    const cells = await p.locator('.startup-card tbody .num').allInnerTexts();
    assert.equal(cells.reduce((n, c) => n + Number(c.replace(/\D/g, '')), 0), 21_010, 'the lines add up');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`);
    if (name === 'desktop-light') {
      await p.locator('input[name="index-tokens"]').focus();
      await p.keyboard.press('Control+A');
      await p.keyboard.type('8000');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(() => (document.activeElement as HTMLButtonElement).textContent), 'Save');
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => document.querySelector('.startup-card')!.textContent!.includes('Saved.'));
    }
    assert.equal(await p.locator('input[name="index-tokens"]').inputValue(), '8000');
    await p.locator('.startup-card').screenshot({ path: path.join(SHOTS, `startup-${name}.png`) });
    assert.deepEqual([...watch.errors, ...watch.failed], [], name);
  }
  await setMode('express');
});
