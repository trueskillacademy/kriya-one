import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
// @ts-expect-error: a plain browser module without types (no DOM, no imports)
import * as R from '../web/one/routes.js';

// SET1 in a real Chromium on the real server: a list in Settings that grows is a count and a button on its card, and
// a page of its own with search, filters, order and 50 rows at a time; everything a row could do, it still does.
// SET1_SCREENSHOTS=<dir> keeps pictures (light and dark, 1280 and 390 px).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-set1-');
const HOMEDIR = path.join(ROOT, 'home');
const AGENT = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-set1-${PORT}`;
const PASSWORD = 'set1 browser password';
const SHOTS = process.env.SET1_SCREENSHOTS ?? '';
const OLD = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'settings-addresses-before.json'), 'utf8')) as Record<string, Record<string, string>>;

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
let p: Page; // the signed-in page (light, 1280 px)
const errors: string[] = [];

function navigate(to: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + to, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
let token = '';
async function call(to: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  if (method !== 'GET' && !token) token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + to, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) (cookie = set.split(';')[0]!), (token = '');
  const j = (await r.json().catch(() => ({}))) as any;
  assert.ok(r.status < 300, `${to}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}

const JOBS = ['weekly report', 'invoice check', 'lesson video', 'inbox summary', 'price watch', 'stock count', 'blog post', 'travel plan', 'meeting notes', 'photo album'];
function seed() {
  for (let i = 0; i < 112; i++) {
    const name = `${JOBS[i % 10]!.replace(' ', '-')}-${String(i + 1).padStart(3, '0')}`;
    const dir = path.join(AGENT, 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    const day = new Date(Date.UTC(2026, 10, 1) + i * 3_600_000 * 6).toISOString();
    // Two that need fixing: no description.
    const description = i === 5 || i === 77 ? '' : `description: "Makes the ${JOBS[i % 10]} for client ${i + 1}${i === 20 ? ', with a résumé of the month' : ''}. Use when the user asks for it."\n`;
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\n${description}metadata:\n  kriya-source: ${i % 3 ? 'learned' : 'user'}\n  kriya-updated: "${day}"\n---\n# ${JOBS[i % 10]}\n1. Do it.\n`);
  }
}

const NOW = Date.now();
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
function seedAutomations() {
  const automations = Array.from({ length: 34 }, (_, i) => ({
    id: `au_${String(i).padStart(10, '0')}`, name: `${JOBS[i % 10]} ${i + 1}`, scope: 'personal',
    trigger: i % 8 === 3 ? { type: 'webhook' } : { type: 'schedule', cron: `${i} 10 * * 1-5`, timezone: 'UTC' }, condition: null, brief: { task: `Do the ${JOBS[i % 10]}` }, playbook: null,
    canvasTitle: '', canvasItemId: null, notify: 'inbox', missed: 'skip', retry: false, maxRuntimeMin: 30, maxCostUsd: null, button: null, phrases: [], paused: i % 11 === 5, ...(i % 8 === 3 ? { webhookToken: `whk_not_real_${i}` } : {}),
    nextRunAt: i % 8 === 3 || i % 11 === 5 ? null : at(1000 - i), lastRunAt: i % 2 ? at(-i - 1) : null,
    lastResult: i % 2 ? { status: i === 7 ? 'failed' : 'done', at: at(-i - 1), summary: i === 7 ? 'the shop did not answer' : 'ok', runId: `r${i}`, costUsd: 0 } : null, triggerState: {}, createdAt: at(-500), updatedAt: at(-500), createdBy: 'agent',
  }));
  fs.mkdirSync(path.join(AGENT, 'state'), { recursive: true });
  fs.writeFileSync(path.join(AGENT, 'state', 'automations.json'), JSON.stringify({ automations, runs: [], lastTick: null }));
}

async function open(o: { dark?: boolean; phone?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, colorScheme: o.dark ? 'dark' : 'light', ...(o.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  ctx.setDefaultTimeout(5000);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/ERR_NETWORK_CHANGED/.test(m.text()) /* the machine's network, not the page */ && errors.push(`${m.text()} ${m.location().url}`));
  await ctx.addCookies([{ name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url: BASE }]);
  return page;
}
/** Go to an address in Settings, and wait until its page is there. */
async function go(page: Page, hash: string) {
  if (!page.url().includes('/setup')) await page.goto(`${BASE}/setup${hash}`);
  else await page.evaluate((h) => void (location.hash = h), hash);
  await page.waitForFunction(() => document.body.classList.contains('s-on') && document.querySelector('#app > [data-setting]'));
}
const list = (key: string) => `#app > [data-list=${key}]`;
async function goList(page: Page, hash: string, key: string, rows = true) {
  await go(page, hash);
  await page.waitForSelector(rows ? `${list(key)} ul.list > li` : `${list(key)} .k-empty`);
}
const hashOf = (page: Page) => page.evaluate(() => location.hash);
const rowsOf = (page: Page, key: string) => page.locator(`${list(key)} ul.list > li`).count();
const status = (page: Page) => page.textContent('[data-list-status]');
const mode = (m: string) => call('/api/one/prefs', { settingsMode: m });
/** The page never scrolls sideways. */
const fits = async (page: Page, what: string) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${what}: no sideways scroll`);
async function shots(name: string, hash: string, ready: string, then?: (page: Page) => Promise<unknown>) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await Promise.all([[false, false], [true, false], [false, true], [true, true]].map(async ([dark, phone]) => {
    const page = await open({ dark, phone });
    await go(page, hash);
    await page.waitForSelector(ready);
    await then?.(page);
    await page.waitForTimeout(400); // the cards' entrance
    await fits(page, name);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${phone ? '390' : '1280'}-${dark ? 'dark' : 'light'}.png`) });
    await page.context().close();
  }));
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOMEDIR, '.claude'), { recursive: true });
  chooseClassic(AGENT);
  seed();
  seedAutomations();
  const agy = path.join(ROOT, 'fake-agy.sh');
  fs.writeFileSync(agy, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(UPA|KRIYA|INVOCATION_ID|XPC_SERVICE_NAME)/.test(k)) env[k] = v;
  Object.assign(env, {
    HOME: HOMEDIR, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_VOICE_AUTO_SETUP: '0', UPA_HOME: AGENT, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), KRIYA_ONE_PORT: String(PORT), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', KRIYA_ONE_CLI: '0', CLAUDE_CONFIG_DIR: path.join(HOMEDIR, '.claude'), UPA_AGY_BIN: agy, UPA_AGY_HOME: path.join(ROOT, 'agyhome'), CODEX_HOME: path.join(ROOT, 'codexhome'), PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  });
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  await call('/api/one/setup/password', { ...(code ? { code } : {}), password: PASSWORD });
  await call('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  await call('/api/one/setup/finish', {});
  for (let i = 1; i <= 14; i++) await call('/api/one/secrets', { name: i === 14 ? 'GH_TOKEN' : `SHOP_${i}_KEY`, value: `not-a-real-value-${i}` }, 'PUT');
  for (let i = 0; i < 62; i++) await call('/api/one/vault', { name: i ? `${JOBS[i % 10]} site ${i}` : 'Tax portal', domains: i ? `shop${i}.example.test` : 'tax.example.test', fields: [{ label: 'Username', value: 'nobody' }, { label: 'Password', value: `vault-value-${i}` }] });
  const typed = Array.from({ length: 12 }, (_, i) => ({ ts: at(-i - 1), kind: 'fill', entry: 'x', entryName: 'Tax portal', field: 'Password', session: 'master', host: i ? 'tax.example.test' : 'evil.example.test', result: i ? 'typed' : 'refused: wrong site' }));
  fs.appendFileSync(path.join(AGENT, '.one', 'vault-audit.jsonl'), typed.map((x) => JSON.stringify(x)).join('\n') + '\n');
  await call('/api/one/vocab', { terms: Array.from({ length: 123 }, (_, i) => ({ term: `${['Aarav', 'Bright Path', 'Çelik', 'Dropbox'][i % 4]} ${i + 1}`, sounds: i % 3 ? [] : [`odd sound ${i + 1}`] })) }, 'PUT');
  await mode('advanced');
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  p = await open();
});
after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ---------------------------------------------------------------- Skills

test('Skills: the card has its switch, the count and the button, and no rows', { skip, timeout: 60_000 }, async () => {
  await go(p, '#settings/work/skills');
  await p.waitForSelector('#skills [data-summary] a[href$="?f=broken"]');
  const all = (await call('/api/one/skills')).skills.length;
  assert.equal(await p.textContent('#skills [data-summary] b'), `${all} skills`);
  assert.match((await p.textContent('#skills [data-summary]'))!, /2 need fixing/);
  assert.equal(await p.locator('#skills li').count(), 0);
  assert.match((await p.textContent('[data-nav-hint=work]'))!, new RegExp(`· ${all} skills$`));
  await p.click('input[name=skills-autolearn]');
  await p.waitForSelector('#skills .k-status[data-for-action][data-status=ok]');
  assert.equal((await call('/api/one/skills')).autolearn, false);
  await p.click('input[name=skills-autolearn]');
  await p.waitForFunction(() => /^On: Kriya writes/.test(document.querySelector('#skills .msg')?.textContent ?? ''));
  await shots('skills-card', '#settings/work/skills', '#skills [data-summary] a[href$="?f=broken"]');
});

test('Skills page: the button opens it; the search filters as you type, stays over a reload, Esc clears it', { skip, timeout: 60_000 }, async () => {
  await go(p, '#settings/work/skills');
  await p.click('[data-manage=skills]');
  await p.waitForSelector(`${list('skills')} ul.list > li`);
  assert.equal(await hashOf(p), '#settings/work/skills/all');
  assert.equal(await p.textContent('h1'), 'All skills');
  assert.match(await p.title(), /^All skills · Work & automations/);
  assert.equal(await p.getAttribute('[data-nav=work]', 'aria-current'), 'page');
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLInputElement).name), 'list-search', 'ready to type');
  assert.equal(await rowsOf(p, 'skills'), 50);
  assert.match((await status(p))!, /^The first 50 of 1\d\d$/);
  await p.keyboard.type('REPORT client 1');
  assert.match((await status(p))!, /^\d+ of 1\d\d skills match$/);
  const n = await rowsOf(p, 'skills');
  assert.ok(n > 1 && n < 50);
  assert.ok((await p.$$eval(`${list('skills')} li b`, (l) => l.map((x) => x.textContent!))).every((x) => x.startsWith('weekly-report')));
  assert.match(await hashOf(p), /\?q=REPORT/);
  await p.reload();
  await p.waitForSelector(`${list('skills')} ul.list > li`);
  assert.equal(await p.inputValue('[data-list-search]'), 'REPORT client 1');
  assert.equal(await rowsOf(p, 'skills'), n);
  await p.fill('[data-list-search]', 'resume');
  assert.equal(await rowsOf(p, 'skills'), 1, 'résumé, without its accents');
  await p.press('[data-list-search]', 'Escape');
  assert.equal(await hashOf(p), '#settings/work/skills/all');
  assert.equal(await rowsOf(p, 'skills'), 50);
  // Nothing found, and the way back.
  await p.fill('[data-list-search]', 'zzz');
  assert.match((await p.textContent('.k-empty'))!, /No skill matches “zzz”/);
  await p.click('.k-empty button');
  assert.equal(await rowsOf(p, 'skills'), 50);
  // "/" goes to the list's search, not to the settings'.
  await p.evaluate(() => (document.activeElement as HTMLElement).blur());
  await p.keyboard.press('/');
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLInputElement).name), 'list-search');
  // The next 50; the keyboard goes on at the first new one.
  await p.click('[name=list-more]');
  assert.equal(await rowsOf(p, 'skills'), 100);
  assert.equal(await p.evaluate(() => [...document.activeElement!.parentElement!.children].indexOf(document.activeElement!)), 50);
  await shots('skills-page', '#settings/work/skills/all', `${list('skills')} li`);
  await shots('skills-page-search', '#settings/work/skills/all?q=report', `${list('skills')} li`);
  await shots('skills-page-no-match', '#settings/work/skills/all?q=zzz', '.k-empty');
});

test('Skills page: filters and order, by a click and by a link', { skip, timeout: 60_000 }, async () => {
  await go(p, '#settings/work/skills');
  await p.click('#skills [data-summary] a[href$="?f=broken"]');
  await p.waitForFunction(() => document.querySelectorAll('[data-list=skills] li').length === 2);
  assert.equal(await p.getAttribute('[data-f=broken]', 'aria-pressed'), 'true');
  assert.match((await p.textContent(list('skills')))!, /Needs fixing: description is missing/);
  await p.click('[data-f=""]');
  assert.equal(await rowsOf(p, 'skills'), 50);
  await p.selectOption('[name=list-sort]', 'new');
  assert.match(await hashOf(p), /\?sort=new$/);
  // Another address for the page that shows.
  await go(p, '#settings/work/skills/all?f=broken&q=stock');
  await p.waitForFunction(() => document.querySelectorAll('[data-list=skills] li').length === 1);
  assert.equal(await p.inputValue('[data-list-search]'), 'stock');
});

test('Skills page: on / off keeps the focus and the list, Delete asks, Open opens it; back goes to the card', { skip, timeout: 60_000 }, async () => {
  const row = '[data-skill=invoice-check-002]';
  await goList(p, '#settings/work/skills/all?q=invoice', 'skills');
  await p.waitForSelector(row);
  await p.focus(`${row} input`);
  await p.keyboard.press('Space');
  await p.waitForSelector(`${row} .k-status[data-status=ok]`);
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLInputElement).name), 'skill-invoice-check-002');
  assert.equal(await p.inputValue('[data-list-search]'), 'invoice');
  assert.equal((await call('/api/one/skills')).skills.find((s: any) => s.name === 'invoice-check-002').enabled, false);
  assert.equal(await p.textContent('[data-f=off] .n'), '1');
  // The last one of a filter goes when it is switched on: the keyboard is not lost.
  await p.click('[data-f=off]');
  assert.equal(await rowsOf(p, 'skills'), 1);
  await p.focus(`${row} input`);
  await p.keyboard.press('Space');
  await p.waitForSelector('.k-empty');
  await p.waitForFunction(() => document.activeElement?.hasAttribute('data-list-status'));
  await p.click('.k-empty button');
  await p.fill('[data-list-search]', 'invoice-check-012');
  await p.click('[data-skill=invoice-check-012] [name=skill-delete]');
  await p.click('dialog[open] button:has-text("Delete")');
  await p.waitForSelector('.k-empty');
  assert.ok(!fs.existsSync(path.join(AGENT, 'skills', 'invoice-check-012')));
  await p.click('[data-list-back]');
  await p.waitForSelector('#skills [data-summary]');
  assert.equal(await hashOf(p), '#settings/work/skills');
  assert.equal(await p.textContent('#skills [data-summary] b'), `${(await call('/api/one/skills')).skills.length} skills`);
  await p.goBack();
  await p.waitForSelector(list('skills'));
  await go(p, '#settings/work/skills/all?q=invoice-check-002');
  await p.click(`${row} [name=skill-open]`);
  await p.waitForURL((u) => u.pathname === '/' && decodeURIComponent(u.hash).includes('invoice-check-002'));
});

// ---------------------------------------------------------------- Automations

test('Automations: the card keeps the webhook address; the page has every row and action', { skip, timeout: 60_000 }, async () => {
  await go(p, '#settings/work/automations');
  const card = '#app > [data-setting=automations]';
  assert.equal(await p.textContent(`${card} [data-summary]`), '34 automations · 3 paused · 1 failed last timeManage automations');
  assert.equal(await p.locator(`${card} li`).count(), 0);
  assert.equal(await p.locator(`${card} input[name=hooks]`).count(), 3);
  await p.click(`${card} a[href$="?f=failed"]`);
  await p.waitForSelector(`${list('automations')} li`);
  assert.equal(await rowsOf(p, 'automations'), 1);
  assert.match((await p.textContent(`${list('automations')} li`))!, /photo|stock|travel/);
  await p.click('[data-f=""]');
  assert.equal(await rowsOf(p, 'automations'), 34);
  // The next one to run is first.
  assert.equal(await p.getAttribute(`${list('automations')} li`, 'data-automation'), 'au_0000000033');
  await p.fill('[data-list-search]', 'did not answer');
  assert.equal(await rowsOf(p, 'automations'), 1, 'what went wrong is searched too');
  await p.fill('[data-list-search]', 'weekly report 1');
  const row = '[data-automation=au_0000000000]';
  await p.focus(`${row} [data-act=pause]`);
  await p.keyboard.press('Enter');
  await p.waitForSelector(`${row} [data-act=pause]:has-text("Resume")`);
  await p.waitForSelector(`${row} .k-status[data-status=ok]:has-text("Paused weekly report 1.")`);
  assert.equal((await call('/api/one/state')).automations[0].paused, true);
  await p.click(`${row} [data-act=pause]`);
  await p.waitForSelector(`${row} [data-act=pause]:has-text("Pause")`);
  assert.equal((await call('/api/one/state')).automations[0].paused, false, 'the row knows what it is now');
  await p.click(`${row} [data-act=run]`);
  await p.waitForFunction((s) => !document.querySelector(`${s} [aria-busy=true]`), row);
  // A webhook: its address, its secret in place, a new one.
  await go(p, '#settings/work/automations/all?f=webhook');
  await p.waitForFunction(() => document.querySelectorAll('[data-list=automations] li .hook').length === 4);
  const hook = '[data-automation=au_0000000003]';
  await p.click(`${hook} [data-act=secret]`);
  await p.waitForSelector(`${hook} .secret code`);
  assert.equal(await p.textContent(`${hook} .secret code`), 'whk_not_real_3');
  await p.fill('[data-list-search]', 'webhook 4');
  await p.fill('[data-list-search]', '');
  assert.equal(await p.textContent(`${hook} .secret code`), 'whk_not_real_3', 'still there when the list is drawn again');
  await p.click(`${hook} [data-act=rotate]`);
  await p.waitForFunction((s) => !/not_real/.test(document.querySelector(`${s} .secret code`)?.textContent ?? 'not_real'), hook);
  await shots('automations-card', '#settings/work/automations', '[data-summary=automations]');
  await shots('automations-page', '#settings/work/automations/all', `${list('automations')} li`);
});

// ---------------------------------------------------------------- Keys for tools

test('Keys: the card adds one and counts them; the page lets commands use one and removes one, and never has a value', { skip, timeout: 60_000 }, async () => {
  await go(p, '#settings/shield/secrets');
  const card = '#app > [data-setting=secrets]';
  assert.equal(await p.textContent(`${card} [data-summary]`), '14 keysManage keys');
  await p.fill('input[aria-label="Secret name"]', 'ADDED_KEY');
  await p.fill('input[aria-label="Secret value"]', 'not-a-real-value-15');
  await p.click('button:has-text("Save secret")');
  await p.waitForFunction((s) => /^15 keys/.test(document.querySelector(`${s} [data-summary]`)?.textContent ?? ''), card);
  await p.waitForSelector(`${card} .k-status[data-status=ok]:has-text("Saved ADDED_KEY")`);
  await p.click('[data-manage=secrets]');
  await p.waitForSelector('li[data-key=GH_TOKEN]');
  await p.fill('[data-list-search]', 'gh');
  assert.equal(await rowsOf(p, 'secrets'), 1);
  await p.click('li[data-key=GH_TOKEN] input');
  await p.waitForSelector('text=Commands the assistant runs can now use GH_TOKEN');
  assert.deepEqual((await call('/api/one/state')).secretsForCommands, ['GH_TOKEN']);
  assert.equal(await p.textContent('[data-f=commands] .n'), '1');
  await p.fill('[data-list-search]', 'added');
  await p.click('li[data-key=ADDED_KEY] [data-act=remove-secret]');
  await p.click('dialog[open] button:has-text("Remove")');
  await p.waitForSelector('.k-empty');
  assert.ok(!(await call('/api/one/state')).secrets.includes('ADDED_KEY'));
  assert.ok(!(await p.content()).includes('not-a-real-value'));
  await go(p, '#settings/security/secrets');
  await p.waitForSelector(`${card} a[href$="?f=commands"]`);
  await shots('keys-card', '#settings/shield/secrets', '[data-summary=secrets]');
  await shots('keys-page', '#settings/shield/secrets/all', `${list('secrets')} li`);
});

// ---------------------------------------------------------------- Saved website logins

test('Logins: the card adds one, counts and shows ten uses; the page finds, edits and deletes, and has every use', { skip, timeout: 60_000 }, async () => {
  await go(p, '#settings/shield/vault');
  await p.waitForSelector('#vault [data-summary]');
  assert.equal(await p.textContent('#vault [data-summary]'), '62 logins · used 11 times this weekManage logins');
  await p.click('#vault details summary');
  assert.equal(await p.locator('#vault li').count(), 10);
  await p.click('#vault [name=new-entry]');
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLInputElement).name), 'name');
  await p.fill('#vault [name=name]', 'Bakery till');
  await p.fill('#vault [name=domains]', 'till.example.test');
  await p.locator('#vault [name=field-value]').first().fill('asha');
  await p.locator('#vault [name=field-value]').nth(1).fill('vault-value-new');
  await p.click('#vault [name=save-entry]');
  await p.waitForFunction(() => /^63 logins/.test(document.querySelector('#vault [data-summary]')?.textContent ?? ''));
  assert.match((await p.textContent('#vault .msg'))!, /^Saved Bakery till/);
  await p.click('[data-manage=vault]');
  await p.waitForSelector(`${list('vault')} li`);
  assert.equal(await rowsOf(p, 'vault'), 50);
  await p.fill('[data-list-search]', 'TILL.example');
  assert.equal(await rowsOf(p, 'vault'), 1);
  // Edit: the form opens over the list with the caret in it; what is typed stays while the list is searched.
  await p.click(`${list('vault')} [name=edit]`);
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLInputElement).name), 'name');
  await p.fill(`${list('vault')} [name=name]`, 'Bakery till 2');
  await p.fill('[data-list-search]', 'till');
  assert.equal(await p.inputValue(`${list('vault')} [name=name]`), 'Bakery till 2');
  await p.click(`${list('vault')} [name=save-entry]`);
  await p.waitForSelector(`${list('vault')} li b:has-text("Bakery till 2")`);
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLButtonElement).name), 'edit', 'the keyboard is back at its row');
  await p.click(`${list('vault')} li [name=delete]`);
  await p.click('dialog[open] button:has-text("Delete")');
  await p.waitForSelector('.k-empty');
  assert.equal((await call('/api/one/vault')).entries.length, 62);
  // Every use, more than the 100 of before; a link opens it too.
  await p.click('[name=list-view-uses]');
  assert.match(await hashOf(p), /all\?view=uses$/);
  assert.equal(await p.textContent('[data-count]'), `${(await call('/api/one/vault/audit?limit=2000')).entries.length} uses`);
  await p.click('[data-f=refused]');
  assert.equal(await rowsOf(p, 'vault'), 1);
  await go(p, '#settings/shield/vault');
  await p.click('#vault details summary');
  await p.click('#vault details a');
  await p.waitForSelector('[name=list-view-uses][aria-pressed=true]');
  assert.ok(!(await p.content()).includes('vault-value-'));
  await shots('logins-card', '#settings/shield/vault', '#vault [data-summary]', (q) => q.click('#vault details summary'));
  await shots('logins-page', '#settings/shield/vault/all', `${list('vault')} li`);
  await shots('logins-page-uses', '#settings/shield/vault/all?view=uses', `${list('vault')} li`);
});

test('Express has the logins too: the same page in its own section, without a banner', { skip, timeout: 30_000 }, async () => {
  await mode('express');
  const e = await open();
  await goList(e, '#settings/safety/vault/all', 'vault');
  assert.equal(await e.locator('[data-adv-banner]').count(), 0);
  await e.click('[data-list-back]');
  await e.waitForSelector('#vault [data-manage=vault]');
  assert.equal(await hashOf(e), '#settings/safety/vault');
  // One only Advanced has opens with the banner; the switch stays on the list.
  await goList(e, '#settings/work/skills/all', 'skills');
  await e.click('[data-adv-banner] [data-act=switch-advanced]');
  await e.waitForFunction(() => document.documentElement.dataset.settingsMode === 'advanced' && !document.querySelector('[data-adv-banner]'));
  assert.equal(await hashOf(e), '#settings/work/skills/all');
  await e.context().close();
  await mode('advanced');
});

// ---------------------------------------------------------------- Vocabulary (VOC1)

test('Vocabulary: the card adds a word and counts; the page has search, 50 at a time, add, edit and remove', { skip, timeout: 60_000 }, async () => {
  const words = async () => (await call('/api/one/vocab')).terms as { term: string; sounds: string[] }[];
  await go(p, '#settings/voice/vocab');
  assert.equal(await p.textContent('#vocab [data-summary]'), '123 wordsManage words');
  assert.equal(await p.locator('#vocab ul.list li').count(), 0);
  await p.fill('#vocab [name=word]', 'Card word');
  await p.click('#vocab button[type=submit]');
  await p.waitForFunction(() => /^124 words/.test(document.querySelector('#vocab [data-summary]')?.textContent ?? ''));
  assert.equal(await p.inputValue('#vocab [name=word]'), '');
  await p.click('[data-manage=vocab]');
  const L = list('vocab');
  await p.waitForSelector(`${L} li[data-key]`);
  assert.equal(await p.textContent('h1'), 'Vocabulary');
  assert.equal(await p.locator(`${L} li[data-key]`).count(), 50);
  await p.click('[name=list-more]');
  await p.click('[name=list-more]');
  assert.equal(await p.locator(`${L} li[data-key]`).count(), 124);
  await p.fill('[data-list-search]', 'celik 3');
  assert.equal(await p.getAttribute(`${L} li[data-key]`, 'data-key'), 'Çelik 3');
  await p.fill('[data-list-search]', 'odd sound 121');
  assert.equal(await p.locator(`${L} li[data-key]`).count(), 1, 'what it sounds like is searched too');
  // Edit: another name and sound, in its place; the old name is gone. A word Kriya added meanwhile is not lost.
  await call('/api/one/vocab', { terms: [...(await words()), { term: 'Added meanwhile', sounds: [] }] }, 'PUT');
  await p.click(`${L} [name=word-edit]`);
  assert.equal(await p.textContent(`${L} .vocab-top h2`), 'Change “Aarav 121”');
  await p.fill(`${L} [name=word]`, 'Aarav Rao');
  await p.fill(`${L} [name=sounds]`, 'odd sound 121, a rav');
  await p.click(`${L} button[type=submit]`);
  await p.waitForSelector(`${L} li[data-key="Aarav Rao"]`);
  assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Edit Aarav Rao');
  let now = await words();
  assert.equal(now.length, 125);
  assert.deepEqual(now[120], { term: 'Aarav Rao', sounds: ['odd sound 121', 'a rav'] });
  assert.ok(now.some((t) => t.term === 'Added meanwhile'));
  // Add one that is there already: its sounds are joined, nothing is lost.
  await p.fill(`${L} [name=word]`, 'aarav rao');
  await p.fill(`${L} [name=sounds]`, 'arrow');
  await p.press(`${L} [name=sounds]`, 'Enter');
  await p.waitForSelector(`${L} li:has-text("arrow")`);
  assert.deepEqual((await words())[120]!.sounds, ['odd sound 121', 'a rav', 'arrow']);
  await p.click(`${L} [name=word-remove]`);
  await p.waitForSelector('.k-empty');
  now = await words();
  assert.equal(now.length, 124);
  assert.ok(!now.some((t) => /aarav rao/i.test(t.term)));
  assert.equal(await p.textContent('[data-nav-hint=voice]'), 'Voice on · 124 words');
  await p.click('.k-empty button');
  await p.click('[data-f=sounds]');
  await p.selectOption('[name=list-sort]', 'new');
  assert.equal(await p.getAttribute(`${L} li[data-key]`, 'data-key'), 'Bright Path 118', 'the newest with a sound');
  await shots('vocabulary-card', '#settings/voice/vocab', '#vocab [data-summary]');
  await shots('vocabulary-page', '#settings/voice/vocab/all', `${L} li[data-key]`);
});

test('Vocabulary: an import shows each word it will add, from a paste or a file, and adds nothing before the button', { skip, timeout: 60_000 }, async () => {
  const L = list('vocab');
  await goList(p, '#settings/voice/vocab/all', 'vocab');
  const before = (await call('/api/one/vocab')).terms.length;
  await p.click(`${L} .vocab-import summary`);
  await p.fill(`${L} .vocab-import textarea`, 'Granite: grenade\nDropbox 4: drop box\nÇelik 3');
  await p.waitForSelector(`${L} .vocab-preview:not([hidden])`);
  assert.equal(await p.textContent('#vocab-import-note'), '3 words: 1 new, 1 with new "sounds like", 1 already there.');
  assert.deepEqual(await p.$$eval(`${L} .vocab-preview li`, (l) => l.map((x) => x.textContent)), ['Granite · sounds like grenade', 'Dropbox 4 · sounds like drop box']);
  assert.equal((await call('/api/one/vocab')).terms.length, before);
  await p.setInputFiles(`${L} .vocab-import input[type=file]`, { name: 'names.csv', mimeType: 'text/csv', buffer: Buffer.from('Word,Sounds like\nManish,"man ish, monish"\nOllama,oh lama\n') });
  await p.waitForFunction(() => document.querySelector('.vocab-preview')?.textContent?.includes('Manish · sounds like man ish, monish'));
  await p.click(`${L} .vocab-import button.primary`);
  await p.waitForFunction(() => /^Imported: 2 new, 0 with/.test(document.querySelector('[data-list=vocab] > .msg')?.textContent ?? ''));
  await p.fill('[data-list-search]', 'monish');
  assert.equal(await p.locator(`${L} li[data-key]`).count(), 1);
  assert.equal(await p.inputValue(`${L} .vocab-import textarea`), '');
  await shots('vocabulary-import', '#settings/voice/vocab/all', `${L} li[data-key]`, async (q) => {
    await q.click(`${L} .vocab-import summary`);
    await q.fill(`${L} .vocab-import textarea`, 'Granite: grenade\nBright Path Academy: bride path\nDropbox 4: drop box\nÇelik 3');
    await q.waitForSelector(`${L} .vocab-preview:not([hidden])`);
    await q.locator(`${L} .vocab-import`).scrollIntoViewIfNeeded();
  });
});

// ---------------------------------------------------------------- the pages, all

test('every address from before still opens its card, in both modes', { skip, timeout: 120_000 }, async () => {
  for (const m of R.MODES as string[]) {
    await mode(m);
    const page = await open();
    await page.goto(`${BASE}/setup`);
    await page.waitForSelector('#app > [data-setting]');
    for (const [hash, was] of Object.entries(OLD)) {
      await page.evaluate((h) => void (location.hash = h), hash);
      if (was[m] === 'home') {
        await page.waitForFunction(() => document.querySelector<HTMLElement>('#app')?.dataset.page?.endsWith(':home'), undefined, { timeout: 5000 });
        continue;
      }
      const [at, key, banner, replace] = was[m]!.split(' | ') as [string, string, string, string];
      const card = key ? R.cardKeyOf(key) : '';
      await page.waitForFunction(([want, c, b]) => {
        const app = document.querySelector<HTMLElement>('#app')!;
        return app.dataset.page === want && (!c || app.querySelector(`:scope > [data-setting="${c}"]`)) && !!app.querySelector('[data-adv-banner]') === !!b && !app.querySelector('[data-list]');
      }, [`${m}:${at}`, card, banner], { timeout: 5000 }).catch(() => assert.fail(`${m}: ${hash} did not open ${was[m]}`));
      if (replace) assert.equal(await hashOf(page), replace);
    }
    await page.context().close();
  }
  await mode('advanced');
});

test('each list page by the keyboard and on a phone: named controls, nothing sideways, back to its card', { skip, timeout: 90_000 }, async () => {
  const phone = await open({ phone: true });
  for (const key of Object.keys(R.LISTS)) {
    await goList(phone, `${R.listHref(key, 'advanced')}`, key);
    await fits(phone, key);
    assert.equal(await phone.evaluate(() => (document.activeElement as HTMLInputElement)?.name ?? ''), '', 'no keyboard over the list');
    const small = await phone.$$eval(`${list(key)} ul.list > li button, ${list(key)} .lp-chips button`, (l) => l.filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 43).map((b) => b.textContent));
    assert.deepEqual(small, [], `${key}: targets of 44 px`);
    const names = await phone.$$eval(`${list(key)} ul.list > li :is(button, input)`, (l) => l.map((b) => b.getAttribute('aria-label') ?? ''));
    assert.ok(names.length && names.every(Boolean), `${key}: every control of a row says which one it is for`);
    await phone.click('.s-back button');
    await phone.waitForSelector(`[data-summary=${key}]`);
    await fits(phone, `${key} card`);
  }
  await phone.context().close();
});

test('no error on any page', { skip }, () => assert.deepEqual(errors, []));
