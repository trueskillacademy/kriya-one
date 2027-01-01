import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// The kit (web/kit/kit.js, 0.4.5 N8) in a real Chromium against the real server (KRIYA_MODE=one): the gallery at /kit
// (signed in only); the menu's keys; confirm() (Esc, Cancel, the action, the focus kept inside and given back, a
// danger one starting on Cancel); the switch; and Kriya One's Settings with it: Remove a service asks first (N3), and
// the speech services say "Not used" while voice is in the browser (N5). KRIYA_KIT_SHOTS=<dir>: screenshots.
// The second set: tabs and segmented (their keys), card, field, rows (stacking by container), status, dot,
// loading() and its skeleton, copyButton (the clipboard), disclosure, reduced motion, dark, a phone.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const SHOTS = process.env.KRIYA_KIT_SHOTS ?? '';
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-kit-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-kit-${PORT}`;
const PASSWORD = 'kit browser password';
const FAKE = path.join(ROOT, 'fake-agy.sh');
fs.writeFileSync(FAKE, `#!/bin/sh\nif [ "$1" = models ]; then cat ${JSON.stringify(path.join(import.meta.dirname, 'fixtures', 'agy', 'models-0.4.4.txt'))}; exit 0; fi\nexit 1\n`, { mode: 0o755 });
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });

let server: ChildProcess | null = null;
let speech: http.Server | null = null;
let out = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let token = '';
const errors: string[] = [];

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: nav }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
const nav = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

before(async () => {
  if (skip) return;
  // A speech server (/health, /v1/voices): answers, but voice in the browser leaves it unchecked.
  speech = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(req.url === '/v1/voices' ? '{"voices":[{"id":"aria"}],"default":"aria"}' : '{"ok":true}'));
  await new Promise<void>((r) => speech!.listen(0, '127.0.0.1', () => r()));
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_MASTER_HARNESS: 'agy', UPA_MASTER_HARNESS_MODEL: 'gemini-4-hydrogen-low', UPA_AGY_BIN: FAKE, UPA_AGY_HOME: path.join(ROOT, 'agyhome'), KRIYA_ONE_HEALTH_MS: '1000' };
  for (const k of ['UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1] ?? '';
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' });
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
  // The password, sign in, finish the setup.
  await page.goto(`${BASE}/setup?code=${code}`, { waitUntil: 'domcontentloaded' });
  const t0 = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  assert.equal((await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'x-upa-panel': t0, 'content-type': 'application/json' }, body: JSON.stringify({ code, password: PASSWORD }) })).status, 200);
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[name=password]', PASSWORD);
  await page.press('input[name=password]', 'Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { waitUntil: 'commit' });
  token = (await page.request.get(`${BASE}/setup`, { headers: nav }).then((x) => x.text())).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const f = await page.request.post(`${BASE}/api/one/setup/finish`, { headers: { 'x-upa-panel': token, 'content-type': 'application/json' }, data: {} });
  assert.ok(f.ok(), `finish: ${f.status()}`);
});

after(async () => {
  await ctx?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  speech?.close();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

const post = (p: string, data: unknown, method = 'POST') => page.request.fetch(`${BASE}${p}`, { method, headers: { 'x-upa-panel': token, 'content-type': 'application/json' }, data: data as any });
const shot = async (name: string, target: Page | ReturnType<Page['locator']> = page) => SHOTS && (await target.screenshot({ path: path.join(SHOTS, `${name}.png`) }));

async function gallery(p: Page) {
  await p.goto(`${BASE}/kit`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('[data-demo=buttons]', { timeout: 10_000 }).catch(async (e) => {
    throw new Error(`${e.message}\n${p.url()}: ${(await p.content()).slice(0, 600)}\n${errors.join('\n')}`);
  });
}

test('/kit: the gallery only for a signed-in viewer, wearing the brand', { skip }, async () => {
  const anon = await fetch(`${BASE}/kit`, { headers: nav, redirect: 'manual' });
  assert.notEqual(anon.status, 200, 'not without signing in');
  await gallery(page);
  assert.match(await page.title(), /^Kit gallery/);
  assert.equal(await page.locator('.k-btn--primary').first().evaluate((b) => getComputedStyle(b).backgroundColor), await page.evaluate(() => {
    const d = document.createElement('div');
    d.style.color = 'var(--ts-primary)';
    document.body.append(d);
    const c = getComputedStyle(d).color;
    d.remove();
    return c;
  }), 'the primary button is the brand colour');
  for (const s of ['ok', 'warn', 'down', 'info', 'off']) assert.equal(await page.locator(`.k-chip[data-status=${s}]`).count() > 0, true, s);
  await shot('kit-gallery-light', page);
});

test('the menu: opens on its anchor, ↓ ↑ End Home and a letter move, Enter picks, Esc closes and gives the focus back', { skip }, async () => {
  await gallery(page);
  const anchor = page.locator('#menu-demo');
  await anchor.click();
  assert.equal(await anchor.getAttribute('aria-expanded'), 'true');
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim());
  assert.equal(await page.locator('.k-menu[role=menu]').count(), 1);
  assert.equal(await focused(), 'Spoken replies✓', 'starts on the checked item');
  await page.keyboard.press('Home');
  assert.equal(await focused(), 'Workers');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(), 'Tools');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(), 'Restart', 'wraps');
  await page.keyboard.press('m');
  assert.equal(await focused(), 'Memory', 'a letter jumps');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'kit-menu-light.png'), clip: { x: 0, y: 0, width: 1280, height: 860 } });
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.k-menu').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'menu-demo', 'focus back on the anchor');
  assert.equal(await anchor.getAttribute('aria-expanded'), 'false');
  await anchor.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('#log'), 'Picked: Workers');
  assert.equal(await page.locator('.k-menu').count(), 0);
  // Disabled items are skipped by the keys.
  await anchor.click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(), 'Spoken replies✓', 'over "Disabled item"');
  await page.mouse.click(5, 800);
  assert.equal(await page.locator('.k-menu').count(), 0, 'a click outside closes it');
});

test('confirm(): a modal; a danger one starts on Cancel; Esc and Cancel say no, the action yes; focus stays inside and comes back', { skip }, async () => {
  await gallery(page);
  const rm = page.locator('button[data-demo=remove]');
  await rm.click();
  const dlg = page.locator('dialog.k-dialog[open]');
  await dlg.waitFor();
  assert.equal(await dlg.locator('h2').textContent(), 'Remove Granite Speech?');
  assert.match((await dlg.textContent())!, /Kriya will stop using it; you can add it again later\./);
  assert.equal(await dlg.getAttribute('data-tone'), 'danger');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).textContent), 'Cancel', 'Enter alone never removes');
  assert.ok(await dlg.evaluate((d: HTMLDialogElement) => d.matches(':modal')), 'modal');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).textContent), 'Remove');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).textContent), 'Cancel', 'Tab wraps inside');
  await shot('kit-confirm-light', page);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.k-dialog'));
  assert.equal(await page.textContent('#log'), 'Kept.');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.demo), 'remove', 'focus back');
  await rm.click();
  await dlg.locator('button', { hasText: 'Cancel' }).click();
  await page.waitForFunction(() => document.getElementById('log')!.textContent === 'Kept.');
  await rm.click();
  await dlg.locator('button', { hasText: 'Remove' }).click();
  await page.waitForFunction(() => document.getElementById('log')!.textContent!.startsWith('Removed'));
  assert.match((await page.locator('.k-toast').last().textContent())!, /Granite Speech removed\./);
  // A plain confirm: OK is the main action and has the focus.
  await page.click('button[data-demo=plain]');
  await dlg.waitFor();
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).textContent), 'OK');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('log')!.textContent === 'confirm → true');
});

test('the switch: role=switch, Space and click flip it, a failing change puts it back', { skip }, async () => {
  await gallery(page);
  const sw = page.locator('[data-demo=switch] button[role=switch]').first();
  assert.equal(await sw.getAttribute('aria-checked'), 'true');
  await sw.focus();
  await page.keyboard.press('Space');
  assert.equal(await sw.getAttribute('aria-checked'), 'false');
  assert.equal(await page.textContent('#log'), 'Hands-free: off');
  await page.click('[data-demo=switch] .k-switch:nth-child(1) span');
  assert.equal(await sw.getAttribute('aria-checked'), 'true', 'its label flips it too');
  const bad = page.locator('[data-demo=switch] button[role=switch]').nth(1);
  await bad.click();
  assert.equal(await bad.getAttribute('aria-checked'), 'true');
  await page.waitForFunction(() => document.querySelectorAll('[data-demo=switch] button[role=switch]')[1]!.getAttribute('aria-checked') === 'false');
});

const KIT = '/ui/kit/kit.js';
const CMD = 'kriya one start --port 8443';

test('tabs: tablist / tab / tabpanel wired together, roving tabindex, ← → Home End move and select, lazy panels', { skip }, async () => {
  await gallery(page);
  const root = page.locator('[data-demo=tabs] .k-tabs');
  const selected = () => root.evaluate((el: any) => el.selected);
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.tab);
  const state = () => root.evaluate((el) => [...el.querySelectorAll('[role=tab]')].map((t) => `${(t as HTMLElement).dataset.tab}:${t.getAttribute('aria-selected')}:${(t as HTMLElement).tabIndex}`).join(' '));
  assert.equal(await root.locator('[role=tablist]').getAttribute('aria-label'), 'Settings sections');
  assert.equal(await state(), 'general:true:0 models:false:-1 voice:false:-1 phones:false:-1 security:false:-1 about:false:-1');
  assert.equal(await selected(), 'general');
  // Each tab controls its panel, each panel is labelled by its tab; the others are hidden and not built yet.
  assert.deepEqual(await root.evaluate((el) => [...el.querySelectorAll('[role=tab]')].every((t) => {
    const p = document.getElementById(t.getAttribute('aria-controls')!)!;
    return p.getAttribute('role') === 'tabpanel' && p.getAttribute('aria-labelledby') === t.id && p.tabIndex === 0 && p.dataset.panel === (t as HTMLElement).dataset.tab && p.hidden === (t.getAttribute('aria-selected') !== 'true');
  })), true);
  assert.equal(await root.locator('[data-panel=models]').evaluate((p) => p.childNodes.length), 0, 'a function panel is not built before its tab is shown');
  assert.equal(await root.locator('[data-tab=models] .k-tab-badge').textContent(), '3');
  await root.locator('[data-tab=general]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await focused(), 'models');
  assert.equal(await selected(), 'models');
  assert.equal(await page.textContent('#log'), 'Tab: models', 'onChange(id)');
  assert.equal(await state(), 'general:false:-1 models:true:0 voice:false:-1 phones:false:-1 security:false:-1 about:false:-1');
  assert.equal(await root.locator('[data-panel=general]').evaluate((p: HTMLElement) => p.hidden), true);
  assert.ok(await root.locator('[data-panel=models]').isVisible());
  const built = await root.locator('[data-panel=models] [data-built]').getAttribute('data-built');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await selected(), 'about', '← wraps');
  await page.keyboard.press('ArrowRight');
  assert.equal(await selected(), 'general', '→ wraps');
  await page.keyboard.press('End');
  assert.equal(await focused(), 'about');
  await page.keyboard.press('Home');
  assert.equal(await selected(), 'general');
  await root.locator('[data-tab=voice]').click();
  assert.equal(await selected(), 'voice');
  // From code: .select(id); the panel built once is kept.
  assert.equal(await root.evaluate((el: any) => el.select('models')), true);
  assert.equal(await selected(), 'models');
  assert.equal(await root.locator('[data-panel=models] [data-built]').getAttribute('data-built'), built);
  assert.equal(await root.evaluate((el: any) => el.select('nope')), false);
  assert.equal(await root.locator('[role=tabpanel]:not([hidden])').count(), 1);
});

test('segmented: a radiogroup; arrows move and select (wrapping), .value reads and sets, a failing change goes back', { skip }, async () => {
  await gallery(page);
  const seg = page.locator('.k-seg[data-name=theme]');
  const value = () => seg.evaluate((el: any) => el.value);
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme ?? 'system');
  assert.equal(await seg.getAttribute('role'), 'radiogroup');
  assert.equal(await seg.getAttribute('aria-label'), 'Theme');
  assert.equal(await value(), 'system');
  assert.deepEqual(await seg.locator('[role=radio]').evaluateAll((bs) => bs.map((b) => `${(b as HTMLElement).dataset.value}:${b.getAttribute('aria-checked')}:${(b as HTMLElement).tabIndex}`)), ['system:true:0', 'light:false:-1', 'dark:false:-1']);
  await seg.locator('[data-value=system]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await value(), 'light');
  assert.equal(await theme(), 'light', 'onChange(value)');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.value), 'light', 'the focus moves with it');
  await page.keyboard.press('ArrowDown');
  assert.equal(await theme(), 'dark');
  assert.deepEqual(await seg.locator('[role=radio]').evaluateAll((bs) => bs.map((b) => `${b.getAttribute('aria-checked')}:${(b as HTMLElement).tabIndex}`)), ['false:-1', 'false:-1', 'true:0']);
  await page.keyboard.press('ArrowRight');
  assert.equal(await theme(), 'system', '→ wraps');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await value(), 'dark', '← wraps');
  await page.keyboard.press('Home');
  assert.equal(await value(), 'system');
  await seg.locator('[data-value=light]').click();
  assert.equal(await theme(), 'light');
  // Setting .value paints it without calling onChange.
  await seg.evaluate((el: any) => (el.value = 'dark'));
  assert.equal(await seg.locator('[data-value=dark]').getAttribute('aria-checked'), 'true');
  assert.equal(await theme(), 'light');
  await seg.locator('[data-value=system]').click();
  assert.equal(await theme(), 'system');
  // A rejected onChange: the selection goes back.
  const bad = page.locator('.k-seg[data-name=failing]');
  await bad.locator('[data-value=a]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await bad.locator('[data-value=b]').getAttribute('aria-checked'), 'true', 'at once');
  await page.waitForFunction(() => document.querySelector('.k-seg[data-name=failing] [data-value=a]')!.getAttribute('aria-checked') === 'true' && document.querySelector('.k-seg[data-name=failing] [data-value=b]')!.getAttribute('aria-checked') === 'false');
  assert.equal(await bad.evaluate((el: any) => el.value), 'a');
});

test('card, field, dot, empty state, a busy button: the structure and the aria', { skip }, async () => {
  await gallery(page);
  const c = page.locator('[data-demo=card] section.k-card').first();
  assert.equal(await c.locator('.k-card-head h2.k-card-title').textContent(), 'Voice');
  assert.equal(await c.getAttribute('aria-labelledby'), await c.locator('h2').getAttribute('id'));
  assert.equal(await c.locator('.k-card-head .k-kicker').textContent(), 'audio');
  assert.equal(await c.locator('.k-card-head .k-kicker').evaluate((k) => getComputedStyle(k).textTransform), 'uppercase');
  assert.equal(await c.locator('p.k-card-desc').count(), 1);
  assert.equal(await c.locator('.k-card-actions .k-btn').textContent(), 'Test');
  assert.equal(await c.locator('.k-card-body').count(), 1);
  assert.equal(await page.locator('[data-demo=card] section.k-card h3.k-card-title').count(), 1, 'level: 3');
  assert.equal(await page.locator('[data-demo=rows] section.k-card.k-card--flush').count(), 2);
  // field: the hint and the error describe the control; an error marks it invalid.
  const f = page.locator('[data-demo=field] label.k-field').first();
  const input = f.locator('input');
  const described = (await input.getAttribute('aria-describedby'))!.split(' ');
  assert.equal(described.length, 2);
  assert.equal(await page.evaluate((id) => document.getElementById(id)!.textContent, described[0]!), 'Shown in the title bar and spoken in replies.');
  assert.equal(await input.evaluate((i) => document.getElementById(i.getAttribute('aria-labelledby')!)!.textContent), 'Assistant name');
  assert.equal(await input.getAttribute('aria-invalid'), null);
  assert.equal(await f.locator('.k-field-error').isVisible(), false);
  await input.fill('');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.equal(await f.locator('.k-field-error[role=alert]').textContent(), 'Give the assistant a name.');
  assert.ok(await f.locator('.k-field-error').isVisible());
  await input.fill('Kriya');
  assert.equal(await input.getAttribute('aria-invalid'), null, '.setError(null)');
  assert.equal(await f.locator('.k-field-error').isVisible(), false);
  assert.equal(await page.locator('[data-demo=field] .k-field').nth(1).locator('input').getAttribute('aria-invalid'), 'true', 'error: from the start');
  assert.equal(await page.locator('[data-demo=field] .k-field-opt').textContent(), 'optional');
  // The dot: an image with a name, or decoration.
  const dot = page.locator('[data-demo=dot] .k-dot').first();
  assert.deepEqual([await dot.getAttribute('role'), await dot.getAttribute('aria-label'), await dot.getAttribute('data-status'), await dot.getAttribute('data-pulse')], ['img', 'Running', 'ok', '']);
  assert.equal(await page.locator('[data-demo=dot] .k-dot').nth(2).getAttribute('aria-hidden'), 'true');
  // The empty state's action.
  await page.locator('[data-demo=empty] .k-empty .k-btn').click();
  assert.equal(await page.textContent('#log'), 'Add a service');
  assert.equal(await page.locator('[data-demo=empty] .k-empty-title').textContent(), 'No services yet');
  // A busy button takes no clicks and shows the spinner.
  const busy = page.locator('[data-demo=buttons] .k-btn[aria-busy=true]').first();
  assert.equal(await busy.evaluate((b) => getComputedStyle(b).pointerEvents), 'none');
  assert.equal(await busy.evaluate((b) => getComputedStyle(b, '::before').animationName), 'k-spin');
});

test('status: empty takes no space; set(text, kind, { ms }) and clear(); it sits next to its button', { skip }, async () => {
  await gallery(page);
  const r = await page.evaluate(async (u) => {
    const { status } = await import(u);
    const s = status();
    s.id = 't-status';
    document.body.append(s);
    const snap = () => ({ kind: s.dataset.status, text: s.textContent, display: getComputedStyle(s).display, tick: !!s.querySelector('svg.k-tick'), icon: !!s.querySelector('.k-status-ico svg'), spin: !!s.querySelector('.k-spin') });
    const out: Record<string, unknown> = { role: s.getAttribute('role'), live: s.getAttribute('aria-live'), empty: snap() };
    s.set('Saved', 'ok');
    out.ok = snap();
    s.set('Not reachable', 'down');
    out.down = snap();
    s.set('Working…', 'busy');
    out.busy = snap();
    s.set('Odd', 'nonsense');
    out.odd = snap();
    s.clear();
    out.cleared = snap();
    s.set('Gone soon', 'ok', { ms: 60 });
    out.timed = snap();
    return out;
  }, KIT);
  assert.deepEqual([r.role, r.live], ['status', 'polite']);
  assert.deepEqual(r.empty, { kind: 'neutral', text: '', display: 'none', tick: false, icon: false, spin: false });
  assert.deepEqual(r.ok, { kind: 'ok', text: 'Saved', display: 'inline-flex', tick: true, icon: true, spin: false }, 'ok: a tick, not only green');
  assert.deepEqual(r.down, { kind: 'down', text: 'Not reachable', display: 'inline-flex', tick: false, icon: true, spin: false }, 'down: a ✕');
  assert.deepEqual(r.busy, { kind: 'busy', text: 'Working…', display: 'inline-flex', tick: false, icon: false, spin: true });
  assert.equal((r.odd as { kind: string }).kind, 'neutral');
  assert.deepEqual(r.cleared, r.empty);
  assert.equal((r.timed as { text: string }).text, 'Gone soon');
  await page.waitForFunction(() => document.getElementById('t-status')!.childNodes.length === 0);
  await page.evaluate(() => document.getElementById('t-status')!.remove());
  // In the gallery: Save → busy (the button too) → "Saved", right beside the button.
  const btn = page.locator('[data-demo=status] [data-act=save]');
  const st = page.locator('[data-demo=status] .row').first().locator('.k-status');
  assert.equal(await st.isVisible(), false);
  await btn.click();
  await page.waitForFunction(() => document.querySelector('[data-demo=status] .k-status')!.textContent === 'Saved' && !document.querySelector('[data-demo=status] [data-act=save]')!.hasAttribute('aria-busy'));
  assert.equal(await st.getAttribute('data-status'), 'ok');
  const [b, s] = [(await btn.boundingBox())!, (await st.boundingBox())!];
  assert.ok(s.x >= b.x + b.width && s.x - (b.x + b.width) < 24, 'next to the button');
  assert.ok(Math.abs(s.y + s.height / 2 - (b.y + b.height / 2)) < 6, 'on its line');
});

test('copyButton: the clipboard holds the text; a tick and "Copied", then back; a failure says so; the fallback without navigator.clipboard', { skip }, async () => {
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await gallery(page);
  const b = page.locator('[data-demo=copy] [data-act=copy]');
  assert.equal(await b.textContent(), 'Copy');
  assert.equal(await b.getAttribute('aria-live'), 'polite');
  await b.click();
  await page.waitForFunction(() => document.querySelector('[data-act=copy]')!.hasAttribute('data-copied'));
  assert.equal(await b.textContent(), 'Copied');
  assert.equal(await b.locator('svg.k-tick').count(), 1, 'the tick');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), CMD);
  await page.waitForFunction(() => !document.querySelector('[data-act=copy]')!.hasAttribute('data-copied'), null, { timeout: 15_000 });
  assert.equal(await b.textContent(), 'Copy');
  assert.equal(await b.locator('svg.k-tick').count(), 0);
  // A text that can't be had: "Couldn’t copy".
  const bad = page.locator('[data-demo=copy] [data-act=copy-fail]');
  await bad.click();
  await page.waitForFunction(() => document.querySelector('[data-act=copy-fail]')!.hasAttribute('data-copy-failed'));
  assert.equal(await bad.textContent(), 'Couldn’t copy');
  assert.equal(await bad.getAttribute('data-copied'), null);
  // No navigator.clipboard (plain http on the LAN): the hidden textarea and execCommand.
  await page.evaluate(async () => {
    await navigator.clipboard.writeText('something else');
    (window as any).__clip = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  });
  await b.click();
  await page.waitForFunction(() => document.querySelector('[data-act=copy]')!.hasAttribute('data-copied') || document.querySelector('[data-act=copy]')!.hasAttribute('data-copy-failed'));
  assert.equal(await b.textContent(), 'Copied', 'the fallback copied');
  assert.equal(await page.evaluate(() => (window as any).__clip.readText()), CMD);
  assert.equal(await page.locator('textarea.k-sr').count(), 0, 'the textarea is gone');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.act), 'copy', 'the focus is back on the button');
});

test('disclosure: a <details>; the summary toggles it (click, Enter); the same name opens one at a time', { skip }, async () => {
  await gallery(page);
  const d = (k: string) => page.locator(`[data-demo=disclosure] details.k-disclosure[data-d=${k}]`);
  const open = (k: string) => d(k).evaluate((el: HTMLDetailsElement) => el.open);
  assert.deepEqual([await open('a'), await open('b'), await open('c')], [false, false, true]);
  assert.equal(await d('a').getAttribute('name'), 'demo-acc');
  assert.equal(await d('a').locator('.k-disclosure-body').isVisible(), false);
  await d('a').locator('summary').click();
  assert.equal(await open('a'), true);
  await d('a').locator('.k-disclosure-body .k-switch').waitFor({ state: 'visible' });
  assert.notEqual(await d('a').locator('.k-disclosure-chev').evaluate((c) => getComputedStyle(c).rotate + getComputedStyle(c).transform), 'nonenone', 'the chevron turns');
  await d('b').locator('summary').click();
  assert.deepEqual([await open('a'), await open('b')], [false, true], 'an accordion by name');
  await d('c').locator('summary').focus();
  await page.keyboard.press('Enter');
  assert.equal(await open('c'), false);
  await page.keyboard.press('Enter');
  assert.equal(await open('c'), true);
});

test('loading(): the skeleton with aria-busy until the promise settles, then the content; a failure shows a status', { skip }, async () => {
  await gallery(page);
  const slot = page.locator('[data-slot=loading]');
  await page.click('[data-act=load-start]');
  const box = slot.locator('.k-loading');
  assert.equal(await box.getAttribute('aria-busy'), 'true');
  assert.equal(await box.locator('.k-skel[aria-hidden=true] .k-skel-line').count(), 3);
  assert.ok(await box.locator('.k-skel-line').evaluateAll((l) => l[2]!.getBoundingClientRect().width < l[0]!.getBoundingClientRect().width), 'the last line is shorter');
  await page.click('[data-act=load-finish]');
  await slot.locator('[data-loaded]').waitFor();
  assert.equal(await slot.locator('[data-loaded]').textContent(), 'Loaded: 3 services.');
  assert.equal(await box.getAttribute('aria-busy'), 'false');
  assert.equal(await box.locator('.k-skel').count(), 0, 'swapped');
  await page.click('[data-act=load-start]');
  await slot.locator('.k-loading[aria-busy=true] .k-skel').waitFor();
  await page.click('[data-act=load-fail]');
  await slot.locator('.k-status[data-status=down]').waitFor();
  assert.equal(await slot.locator('.k-status[data-status=down]').textContent(), 'The server didn’t answer.');
  assert.equal(await slot.locator('.k-skel').count(), 0);
  assert.equal(await page.locator('[data-demo=skeleton] .k-skel-card[aria-hidden=true]').count(), 1, 'skeletonCard()');
});

test('formRow in rows(): the control beside the label, under it in a narrow container; the row names its control', { skip }, async () => {
  await gallery(page);
  const geo = (which: string) => page.evaluate((w) => [...document.querySelectorAll(`[data-rows=${w}] .k-row`)].map((row) => {
    const t = row.querySelector('.k-row-text')!.getBoundingClientRect();
    const c = row.querySelector('.k-row-control')!.getBoundingClientRect();
    return { beside: c.left >= t.right - 1 && c.top < t.bottom, under: c.top >= t.bottom - 1 && Math.abs(c.left - t.left) < 2 };
  }), which);
  const wide = await geo('wide');
  assert.equal(wide.length, 4);
  assert.ok(wide.every((g) => g.beside && !g.under), JSON.stringify(wide));
  assert.ok((await geo('narrow')).every((g) => g.under && !g.beside), 'stacked at 300 px, on a 1280 px screen: a container query');
  assert.equal(await page.locator('[data-rows=narrow] .k-rows').evaluate((r) => getComputedStyle(r).containerType), 'inline-size');
  assert.notEqual(await page.locator('[data-rows=wide] .k-row').nth(1).evaluate((r) => getComputedStyle(r).borderTopWidth), '0px', 'a hairline between rows');
  const sw = page.locator('[data-rows=wide] button[role=switch]');
  assert.equal(await sw.evaluate((b) => document.getElementById(b.getAttribute('aria-labelledby')!)!.textContent), 'Hands-free');
  assert.equal(await sw.evaluate((b) => document.getElementById(b.getAttribute('aria-describedby')!)!.textContent), 'Keep listening after each reply.');
  // The row's status: next to the button that started it.
  const row = page.locator('[data-rows=wide] .k-row').nth(3);
  await row.locator('[data-act=restart]').click();
  assert.equal(await row.locator('[data-act=restart]').getAttribute('aria-busy'), 'true');
  assert.equal(await row.locator('.k-status').getAttribute('data-status'), 'busy');
  await page.waitForFunction(() => document.querySelectorAll('[data-rows=wide] .k-row')[3]!.querySelector('.k-status')!.textContent === 'Restarted');
  assert.equal(await row.locator('[data-act=restart]').getAttribute('aria-busy'), null);
  const [b, s] = [(await row.locator('[data-act=restart]').boundingBox())!, (await row.locator('.k-status').boundingBox())!];
  assert.ok(s.x + s.width <= b.x && b.x - (s.x + s.width) < 24, 'beside the button');
});

test('reduced motion: every animation and transition of the blocks is off', { skip }, async () => {
  await gallery(page);
  const read = () => page.evaluate(() => {
    const cs = (sel: string, pseudo?: string) => getComputedStyle(document.querySelector(sel)!, pseudo);
    return {
      shimmer: cs('.k-skel-line', '::after').animationName,
      pulse: cs('.k-dot[data-pulse]', '::after').animationName,
      spinner: cs('.k-status .k-spin').animationName,
      busy: cs('.k-btn[aria-busy=true]', '::before').animationName,
      tick: cs('.k-status .k-tick path').animationName,
      mark: cs('.k-status .k-status-ico').animationName,
      panel: cs('.k-tabpanel:not([hidden])').animationName,
      tab: cs('.k-tab', '::after').transitionDuration,
      seg: cs('.k-seg [role=radio]').transitionDuration,
      chevron: cs('.k-disclosure-chev').transitionDuration,
      button: cs('.k-btn').transitionDuration,
      input: cs('.k-field input').transitionDuration,
    };
  });
  const on = await read();
  assert.deepEqual([on.shimmer, on.pulse, on.spinner, on.busy, on.tick, on.mark, on.panel], ['k-shimmer', 'k-pulse', 'k-spin', 'k-spin', 'k-draw', 'k-pop', 'k-fade']);
  // Nothing slower than 200 ms among the transitions.
  for (const [k, v] of Object.entries(on).slice(7)) assert.ok(v.split(',').every((d) => parseFloat(d) > 0 && parseFloat(d) <= 0.2), `${k}: ${v}`);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  try {
    const off = await read();
    for (const k of ['shimmer', 'pulse', 'spinner', 'busy', 'tick', 'mark', 'panel'] as const) assert.equal(off[k], 'none', k);
    for (const k of ['tab', 'seg', 'chevron', 'button', 'input'] as const) assert.ok(off[k].split(',').every((d) => parseFloat(d) < 0.001), `${k}: ${off[k]}`);
    assert.equal(await page.evaluate(async (u) => (await import(u.replace('kit.js', 'dom.js'))).reducedMotion(), KIT), true, 'dom.js reducedMotion()');
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

test('dark, and a phone: no page errors; the dark tokens; nothing wider than the screen; the tablist scrolls and keeps the picked tab in view', { skip }, async () => {
  const errs: string[] = [];
  const dark = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark', storageState: await ctx.storageState() });
  try {
    const d = await dark.newPage();
    d.on('pageerror', (e) => errs.push(`dark: ${e.message}`));
    d.on('console', (m) => m.type() === 'error' && errs.push(`dark console: ${m.text()}`));
    await gallery(d);
    const lum = (rgb: string) => { const [r, g, b] = rgb.match(/[\d.]+/g)!.map(Number) as [number, number, number]; return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
    for (const sel of ['.k-card', '.k-disclosure', '.k-seg [aria-checked=true]', '.k-field input']) {
      const c = await d.locator(sel).first().evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]);
      assert.ok(lum(c[0]!) < 0.2 && lum(c[1]!) > 0.7, `${sel}: ${c.join(' on ')}`);
    }
    for (const id of ['models', 'voice', 'phones', 'security', 'about']) await d.locator(`[data-demo=tabs] [data-tab=${id}]`).click();
    await d.click('[data-act=load-start]');
    await d.click('[data-act=load-finish]');
    await d.locator('[data-loaded]').waitFor();
    await d.locator('[data-demo=disclosure] [data-d=a] summary').click();
    await d.click('[data-act=save]');
    await d.waitForFunction(() => document.querySelector('[data-demo=status] .k-status')!.textContent === 'Saved');
    if (SHOTS) await d.screenshot({ path: path.join(SHOTS, 'kit-gallery-dark-used.png'), fullPage: true });
  } finally {
    await dark.close();
  }
  const phone = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light', storageState: await ctx.storageState() });
  try {
    const m = await phone.newPage();
    m.on('pageerror', (e) => errs.push(`phone: ${e.message}`));
    await gallery(m);
    assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways scroll of the page');
    const wider = await m.evaluate(() => [...document.querySelectorAll('main [class^="k-"], main [class*=" k-"]')].filter((el) => !el.closest('.k-tablist, .k-sr') && el.getBoundingClientRect().right > innerWidth + 0.5).map((el) => el.className));
    assert.deepEqual(wider, [], 'nothing sticks out');
    const list = m.locator('[data-demo=tabs] [role=tablist]');
    assert.ok(await list.evaluate((l) => l.scrollWidth > l.clientWidth && getComputedStyle(l).overflowX === 'auto' && getComputedStyle(l).flexWrap === 'nowrap' && getComputedStyle(l).scrollSnapType.startsWith('x')), 'the tablist scrolls, snapping');
    assert.ok(await list.locator('[role=tab]').first().evaluate((t) => t.getBoundingClientRect().height >= 44), '44 px targets');
    await list.locator('[data-tab=general]').focus();
    await m.keyboard.press('End');
    await m.waitForFunction(() => {
      const l = document.querySelector('[data-demo=tabs] [role=tablist]')!.getBoundingClientRect();
      const t = document.querySelector('[data-demo=tabs] [data-tab=about]')!.getBoundingClientRect();
      return t.left >= l.left - 1 && t.right <= l.right + 1;
    });
    // The rows stack here in both cards: the container is narrow.
    assert.ok(await m.evaluate(() => [...document.querySelectorAll('.k-row')].every((row) => row.querySelector('.k-row-control')!.getBoundingClientRect().top >= row.querySelector('.k-row-text')!.getBoundingClientRect().bottom - 1)));
  } finally {
    await phone.close();
  }
  assert.deepEqual(errs, []);
});

test('gallery screenshots: dark, and a phone (the confirm as a bottom sheet)', { skip }, async () => {
  if (!SHOTS) return;
  const dark = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark', storageState: await ctx.storageState() });
  const d = await dark.newPage();
  await gallery(d);
  await d.screenshot({ path: path.join(SHOTS, 'kit-gallery-dark.png'), fullPage: true });
  await d.click('button[data-demo=remove]');
  await d.locator('dialog.k-dialog[open]').waitFor();
  await d.waitForTimeout(250);
  await d.screenshot({ path: path.join(SHOTS, 'kit-confirm-dark.png') });
  await dark.close();
  const phone = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light', storageState: await ctx.storageState() });
  const m = await phone.newPage();
  await gallery(m);
  await m.screenshot({ path: path.join(SHOTS, 'kit-gallery-mobile.png'), fullPage: true });
  await m.click('button[data-demo=remove]');
  await m.locator('dialog.k-dialog[open]').waitFor();
  await m.waitForTimeout(250);
  await m.screenshot({ path: path.join(SHOTS, 'kit-confirm-mobile.png') });
  await phone.close();
  await page.goto(`${BASE}/kit`);
  await page.waitForSelector('[data-demo=buttons]');
  await page.screenshot({ path: path.join(SHOTS, 'kit-gallery-light-full.png'), fullPage: true });
});

test('Settings → Services: kit rows; asr/tts "Not used" while voice is in the browser (N5); Remove asks first (N3)', { skip, timeout: 60_000 }, async () => {
  const url = `http://127.0.0.1:${(speech!.address() as { port: number }).port}`;
  for (const [kind, label] of [['asr', 'Granite Speech'], ['tts', 'Magpie']]) assert.ok((await post('/api/one/services', { url, kind, label })).ok(), kind);
  const dead = `http://127.0.0.1:${await freePort()}`;
  assert.ok((await post('/api/one/services', { url: dead, kind: 'image', label: 'Ming' })).ok());
  await page.goto(`${BASE}/setup#settings/models`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('li[data-service=asr]');
  // The health cycle (1 s here): Ming down; the speech ones not used, never "down".
  const until = Date.now() + 15_000;
  while (Date.now() < until && !(await page.$('[data-down=image]'))) await page.reload(), await page.waitForSelector('li[data-service=asr]'), await page.waitForTimeout(400);
  for (const id of ['asr', 'tts']) {
    const row = page.locator(`li[data-service=${id}]`);
    assert.equal((await row.locator('[data-unused]').textContent())!, 'Not used: voice is set to “In this browser”');
    assert.equal(await row.locator('.k-chip[data-status=off]').textContent(), 'not used');
    assert.equal(await row.locator('[data-down]').count(), 0, 'not "down"');
  }
  assert.equal(await page.locator('li[data-service=image] .k-chip[data-status=down]').count(), 1);
  assert.match((await page.textContent('[data-down=image]'))!, /nothing listens|not reachable/);
  // Adding it tried it once; the health cycle (1 s here) drops that result and leaves an unused service unchecked.
  const asrCheck = async () => ((await (await page.request.get(`${BASE}/api/one/services`)).json()) as { services: any[] }).services.find((s) => s.id === 'asr').lastCheck;
  for (const end = Date.now() + 20_000; Date.now() < end && (await asrCheck()) !== undefined; ) await new Promise((r) => setTimeout(r, 150));
  assert.equal(await asrCheck(), undefined, 'not checked by the health cycle');
  if (SHOTS) await page.locator('[data-setting=services]').screenshot({ path: path.join(SHOTS, 'services-rows-light.png') });
  // The on/off switch.
  const sw = page.locator('li[data-service=image] button[role=switch]');
  assert.equal(await sw.getAttribute('aria-checked'), 'true');
  await sw.click();
  await page.waitForFunction(() => document.querySelector('li[data-service=image] button[role=switch]')?.getAttribute('aria-checked') === 'false' && /Ming is off/.test(document.querySelector('[data-msg=services]')?.textContent ?? ''));
  assert.equal(await page.locator('li[data-service=image] .k-chip[data-status=off]').textContent(), 'off');
  await page.locator('li[data-service=image] button[role=switch]').click();
  await page.waitForFunction(() => /Ming is on/.test(document.querySelector('[data-msg=services]')?.textContent ?? ''));
  // Remove asks first: Cancel keeps it, Remove removes it.
  await page.click('li[data-service=asr] button[data-act=remove]');
  const dlg = page.locator('dialog.k-dialog[open]');
  await dlg.waitFor();
  assert.equal(await dlg.locator('h2').textContent(), 'Remove Granite Speech?');
  assert.match((await dlg.locator('.k-dialog-body').textContent())!, /^Kriya will stop using it; you can add it again later\.$/);
  assert.deepEqual(await dlg.locator('button').allTextContents(), ['Cancel', 'Remove']);
  await page.waitForTimeout(250);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'settings-confirm-remove-light.png') });
  await dlg.locator('button', { hasText: 'Cancel' }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('li[data-service=asr]').count(), 1, 'kept');
  await page.click('li[data-service=asr] button[data-act=remove]');
  await dlg.locator('button', { hasText: 'Remove' }).click();
  await page.waitForFunction(() => !document.querySelector('li[data-service=asr]'));
  assert.match((await page.textContent('[data-msg=services]'))!, /Granite Speech removed\./);
  // The assistant heard nothing of Ming going down (N4).
  const sf = path.join(HOME, 'state', 'state.json');
  const st = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : {}; // not written yet: nothing in the inbox
  assert.deepEqual((st.inbox ?? []).filter((x: any) => x.from === 'services'), []);
  if (SHOTS) {
    for (const [name, opts] of [['services-rows-dark', { viewport: { width: 1280, height: 860 }, colorScheme: 'dark' as const }], ['services-rows-mobile', { viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }]] as const) {
      const c = await browser.newContext({ ...opts, storageState: await ctx.storageState() });
      const p = await c.newPage();
      await p.goto(`${BASE}/setup#settings/models`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('li[data-service=tts]');
      await p.locator('[data-setting=services]').screenshot({ path: path.join(SHOTS, `${name}.png`) });
      await c.close();
    }
  }
  assert.deepEqual(errors, []);
});

test('live.js, one engine: sync() keeps every element (a button stays the same node); patch() keeps a form whole and the text typed in it', { skip }, async () => {
  await gallery(page);
  const r = await page.evaluate(async () => {
    const { patch, sync } = await import('/ui/kit/live.js' as any);
    const mk = (html: string) => Object.assign(document.createElement('div'), { innerHTML: html });
    // sync: a button whose label and attribute changed is still the same button (the panel's chips, its tabs).
    const host = mk('<button class="a" data-n="1">one</button><span>x</span>');
    document.body.append(host);
    const btn = host.firstElementChild;
    sync(host, mk('<button class="a" data-n="2">two</button><span>y</span>'));
    const syncKept = host.firstElementChild === btn && btn!.textContent === 'two' && btn!.getAttribute('data-n') === '2' && host.lastElementChild!.textContent === 'y';
    // patch: a form that differs is replaced whole, and the text typed in its field moves into the new one.
    const card = mk('<form><input name="q" value=""><button>Save</button></form><p>status 1</p>');
    document.body.append(card);
    const { seed } = await import('/ui/kit/live.js' as any);
    seed(card);
    const input = card.querySelector('input')!;
    input.value = 'typed';
    const before = card.querySelector('form');
    patch(card, [...mk('<form><input name="q" value=""><button disabled2>Save</button></form><p>status 2</p>').childNodes]);
    const form = card.querySelector('form');
    const out = { syncKept, formReplaced: form !== before, typed: (card.querySelector('input') as HTMLInputElement).value, status: card.querySelector('p')!.textContent };
    host.remove();
    card.remove();
    return out;
  });
  assert.deepEqual(r, { syncKept: true, formReplaced: true, typed: 'typed', status: 'status 2' });
});
