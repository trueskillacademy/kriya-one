import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';

// End-to-end: Kriya One's own task board, site playbooks and vocabulary (gaps 5 + 6, server/onework.ts), in the real
// image with a fresh volume, walked in headless Chromium. Setup (password → name → engine skipped → voice off), then:
// cards made, moved and commented by the master's verbs and by the user on the board canvas;
// a card the user assigns to themself lands in the agent's inbox; assigning anyone else is refused; a playbook saved,
// found and read, its share answered; a word suggested, approved in the panel, and read back from GET /api/vocab;
// Settings → Vocabulary adds one by hand. Screenshots in light and dark, desktop and 390 px phone.
//
//   KRIYA_ONE_IMAGE=kriya-one:one-board docker/build-one.sh && E2E_ONE_IMAGE=kriya-one:one-board node --test test/e2e/kriya-one-board.test.ts
//   E2E_ONE_IMAGE (default kriya-one:local) · E2E_ONE_PORT (default 8881; the canvas is that + 100) · E2E_ONE_SHOTS
//   (a folder for the screenshots) · E2E_ONE_KEEP=1 (leave the container and its folder)

const IMAGE = process.env.E2E_ONE_IMAGE ?? 'kriya-one:local';
const PORT = Number(process.env.E2E_ONE_PORT ?? 8881);
const BASE = `http://localhost:${PORT}`;
const NAME = `kriya-one-board-t${PORT}`;
const KEEP = process.env.E2E_ONE_KEEP === '1';
const SHOTS = process.env.E2E_ONE_SHOTS ?? '';
const MIN = 60_000;

function findChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  for (const dir of [path.join(os.homedir(), '.cache/ms-playwright'), '/opt/ms-playwright']) {
    if (!fs.existsSync(dir)) continue;
    for (const d of fs.readdirSync(dir).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse())
      for (const sub of ['chrome-linux-arm64/chrome', 'chrome-linux/chrome']) if (fs.existsSync(path.join(dir, d, sub))) return path.join(dir, d, sub);
  }
  return null;
}
const CHROME = findChromium();
const missing: string[] = [];
if (spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status !== 0) missing.push(`the image ${IMAGE} (docker/build-one.sh)`);
if (!CHROME) missing.push('Chromium (CHROMIUM_PATH)');
const skip = missing.length ? `needs ${missing.join(', ')}` : false;

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-one-board-e2e-'));
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms: number, every = 1000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${(last as Error).message})` : ''}`);
}

let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let cookie: { name: string; value: string } | null = null;

const VIEWS = [
  { tag: 'desktop-light', viewport: { width: 1280, height: 820 }, colorScheme: 'light' as const, isMobile: false },
  { tag: 'desktop-dark', viewport: { width: 1280, height: 820 }, colorScheme: 'dark' as const, isMobile: false },
  { tag: 'phone-light', viewport: { width: 390, height: 844 }, colorScheme: 'light' as const, isMobile: true },
  { tag: 'phone-dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const, isMobile: true },
];

/** The same page in all four looks; `el`: only that element (scrolled to), else the viewport. */
async function shootAll(name: string, url: string, ready: string, o: { el?: string; prep?: (p: Page, mobile: boolean) => Promise<unknown> } = {}) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const v of VIEWS) {
    const c = await browser.newContext({ viewport: v.viewport, colorScheme: v.colorScheme, isMobile: v.isMobile, hasTouch: v.isMobile, deviceScaleFactor: v.isMobile ? 2 : 1 });
    if (cookie) await c.addCookies([{ ...cookie, url: BASE }]);
    const p = await c.newPage();
    await p.goto(BASE + url);
    if (o.prep) await o.prep(p, v.isMobile);
    await p.waitForSelector(ready, { timeout: 30_000 });
    await sleep(900);
    const file = path.join(SHOTS, `${name}-${v.tag}.png`);
    if (o.el) await p.locator(o.el).first().screenshot({ path: file });
    else await p.screenshot({ path: file });
    await c.close();
  }
}

before(async () => {
  if (skip) return;
  docker('rm', '-f', NAME);
  for (const d of ['data', 'home', 'shared']) fs.mkdirSync(path.join(DIR, d), { recursive: true });
  const run = docker(
    'run', '-d', '--name', NAME, '--hostname', 'kriya-one', '--restart', 'unless-stopped', '--stop-timeout', '30',
    '--cap-add', 'NET_ADMIN', '--cap-add', 'DAC_READ_SEARCH', '--shm-size', '1g', '--add-host', 'host.docker.internal:host-gateway',
    '-p', `127.0.0.1:${PORT}:7800`, '-p', `127.0.0.1:${PORT + 100}:7900`,
    '-e', `KRIYA_ONE_URL=${BASE}`, '-e', 'TZ=Asia/Kolkata',
    '-v', `${DIR}/data:/agent`, '-v', `${DIR}/home:/home/agent`, '-v', `${DIR}/shared:/shared`,
    IMAGE,
  );
  assert.equal(run.status, 0, run.stderr);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME!, args: ['--no-sandbox'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
  page = await ctx.newPage();
});

after(async () => {
  await browser?.close();
  if (skip || KEEP) return;
  docker('rm', '-f', NAME);
  docker('run', '--rm', '-u', '0', '--entrypoint', 'rm', '-v', `${DIR}:/x`, IMAGE, '-rf', '/x/data', '/x/home', '/x/shared');
  fs.rmSync(DIR, { recursive: true, force: true });
});

/** The master's verbs, as its session calls them (its token from the state file). */
let token = '';
async function agent(verb: string, body: unknown, status = 200) {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  assert.equal(r.status, status, `${verb}: ${JSON.stringify(j)}`);
  return j as any;
}
/** A fetch from the panel page (its cookie). */
const panelGet = (p: string) => page.evaluate(async (u) => (await fetch(u)).json(), p);
const stateFile = () => JSON.parse(fs.readFileSync(path.join(DIR, 'data', 'state', 'state.json'), 'utf8'));

test('setup: password → name → engine (sign-in skipped) → voice off → the chat', { skip, timeout: 5 * MIN }, async () => {
  const code = await until('the setup code', () => docker('logs', NAME).stdout.match(/setup code: ([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1], 2 * MIN);
  await until('/healthz', async () => (await fetch(`${BASE}/healthz`)).ok, MIN);
  await page.goto(`${BASE}/setup?code=${code}`);
  await page.fill('input[name=password]', 'kriya one board e2e');
  await page.fill('input[name=password2]', 'kriya one board e2e');
  await page.click('button:has-text("Set password")');
  await page.waitForSelector('h2:has-text("Name and brand")');
  const c = (await ctx.cookies()).find((x) => x.name === 'kriya_one_auth');
  cookie = c ? { name: c.name, value: c.value } : null;
  await page.fill('input[name=name]', 'Asha');
  await page.fill('input[name=org]', 'Acme Bakes');
  await page.click('button:has-text("Save and continue")');
  await page.waitForSelector('h2:has-text("Choose your agent engine")');
  await page.click('button:has-text("Skip the sign-in")');
  await page.waitForSelector('h2:has-text("Voice")');
  await page.check('input[name=voice-mode][value=off]');
  await page.click('button:has-text("Save and continue")');
  await page.waitForSelector('h2:has-text("is ready")');
  await page.click('button:has-text("Open the chat")');
  await page.waitForSelector('#input', { timeout: 60_000 });
  token = await until('the master token', () => stateFile().sessions?.master?.token as string, 2 * MIN);
});

test('the task board: cards by the verbs, on the canvas; moved, commented, assigned by the user', { skip, timeout: 6 * MIN }, async () => {
  // The verbs are the master's (listed in its MCP server).
  const tools = await (await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).text();
  for (const v of ['task_create', 'task_move', 'task_comment', 'task_board_show', 'playbook_find', 'playbook_save', 'vocab_suggest']) assert.ok(tools.includes(`"${v}"`), `${v} listed`);
  assert.ok(!tools.includes('"task_pass"') && !tools.includes('"vault_list"'));

  const a = await agent('task_create', { title: 'Bake the trial batch', description: 'Sourdough, 2 loaves', status: 'todo', due: '2026-12-02' });
  const b = await agent('task_create', { title: 'Order flour', links: ['Inbox/flour-quote.pdf'] });
  await agent('task_create', { title: 'Post the December menu', status: 'review' });
  await agent('task_create', { title: 'Renew the FSSAI licence', status: 'done' });
  assert.equal((await agent('task_move', { id: a.id, status: 'Doing' })).status, 'Doing');
  assert.equal((await agent('task_comment', { id: a.id, text: 'Starter fed at 7 am' })).comments, 1);
  const refused = await agent('task_assign', { id: b.id, assignee: 'Ravi' }, 404);
  assert.match(refused.error, /Kriya One has one person, you/);
  assert.match((await agent('task_note', { to_user: 'ravi', text: 'hi' }, 409)).error, /needs? the company launchpad/);
  const g = await agent('task_get', { id: a.id });
  assert.deepEqual([g.status, g.comments[0].by, g.comments[0].text], ['Doing', 'Asha', 'Starter fed at 7 am']);

  // On the canvas, from the canvas origin.
  const shown = await agent('task_board_show', {});
  await page.waitForSelector('nav.tabs :text("Task board")', { timeout: 30_000 });
  const frame: Frame = await until('the board on the canvas', async () => {
    for (const f of page.frames()) if (f !== page.mainFrame() && (await f.$(`[data-card="${a.id}"]`).catch(() => null))) return f;
    return null;
  }, 30_000, 500);
  // The board is the panel's own page (/ui/board.html, as under the launchpad), reading /api/board with the cookie.
  assert.equal(new URL(frame.url()).pathname, '/ui/board.html');
  assert.ok(shown.item_id);
  // The user drags "Order flour" from Inbox to To do.
  await frame.locator(`[data-card="${b.id}"]`).dragTo(frame.locator('section[data-status="todo"]'));
  await until('the move saved', async () => (await agent('task_get', { id: b.id })).status === 'To do', 20_000, 500);
  // … opens it, comments and assigns it to themself: the agent gets it as a task.
  await frame.locator(`[data-card="${b.id}"]`).click();
  await frame.selectOption('select[name=assignee]', 'me');
  await frame.fill('textarea[name=comment]', '25 kg from the usual supplier');
  await frame.locator('dialog button.primary:has-text("Save")').click();
  await until('the comment and the assignee', async () => {
    const x = await agent('task_get', { id: b.id });
    return x.assignee === 'You' && x.comments.some((k: any) => k.by === 'You' && k.text === '25 kg from the usual supplier');
  }, 20_000, 500);
  await until('the inbox item or the chat note', () => {
    const s = stateFile();
    return s.inbox?.some((i: any) => i.from === `task ${b.id} · assigned by you`) || JSON.stringify(s).includes(`task ${b.id} · assigned by you`) || null;
  }, 20_000, 500).catch(async () => {
    // The master may already have drained the inbox: the chat keeps the event.
    const st = await panelGet('/api/state');
    assert.ok(st.chat.some((m: any) => m.text === 'You assigned a task: Order flour'), 'the hand-off to the agent');
  });
  const st = await panelGet('/api/state');
  assert.ok(st.chat.some((m: any) => m.text === 'You assigned a task: Order flour'));
  // The store is the server's own: the host user (and the sessions) can't read it.
  assert.throws(() => fs.readFileSync(path.join(DIR, 'data', '.one', 'board.json')), /EACCES/);

  await page.waitForTimeout(800);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'board-canvas-panel.png') });
  await shootAll('board-canvas', '/', `nav.tabs :text("Task board")`, {
    prep: async (p, mobile) => {
      await p.waitForSelector('#input', { timeout: 30_000 });
      if (mobile) await p.click('#mtab-canvas').catch(() => {});
      await until('the board frame', async () => {
        for (const f of p.frames()) if (f !== p.mainFrame() && (await f.$('[data-card]').catch(() => null))) return true;
        return null;
      }, 30_000, 500);
    },
  });
  await shootAll('board-page', '/ui/board.html', '[data-card]');
});

test('playbooks: saved, found by its site, read, a success recorded; sharing needs the company launchpad', { skip, timeout: 3 * MIN }, async () => {
  const s = await agent('playbook_save', { title: 'Download the GSTR-1 summary', sites: ['gst.gov.in'], category: 'GST', steps: '1. browser_act "click Services, then Returns, then Returns Dashboard"\n2. Pick the month, then **Search**', inputs: ['the month'] });
  assert.deepEqual([s.scope, s.sites], ['personal', ['gst.gov.in']]);
  const f = await agent('playbook_find', { url: 'https://services.gst.gov.in/services/auth/dashboard' });
  assert.deepEqual(f.playbooks.map((x: any) => x.id), [s.id]);
  assert.ok((await agent('playbook_find', { domain: 'incometax.gov.in' })).playbooks.length === 1, 'the starter playbook');
  const g = await agent('playbook_get', { id: s.id });
  assert.match(g.steps, /Returns Dashboard/);
  assert.equal((await agent('playbook_record_success', { id: s.id, notes: 'took 2 minutes' })).successCount, 1);
  const sh = await agent('playbook_share', { id: s.id });
  assert.equal(sh.shared, false);
  assert.match(sh.note, /needs the company launchpad/);
});

test('vocabulary: a word suggested, approved in the panel, read from GET /api/vocab; Settings → Vocabulary', { skip, timeout: 5 * MIN }, async () => {
  assert.deepEqual((await panelGet('/api/vocab')).terms, []);
  const r = await agent('vocab_suggest', { term: 'Kriya', sounds_like: ['Kria', 'Discria'], reason: 'misheard in the last two voice notes' });
  await page.goto(`${BASE}/`);
  await page.waitForSelector('button.primary:has-text("Approve")', { timeout: 30_000 });
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'vocab-approval.png') });
  await page.locator('button.primary:has-text("Approve")').first().click();
  const v = await until('the word added', async () => {
    const x = await panelGet('/api/vocab');
    return x.terms.length ? x : null;
  }, 30_000, 500);
  assert.deepEqual(v, { terms: [{ term: 'Kriya', sounds: ['Kria', 'Discria'] }], source: 'one' });
  assert.ok(r.approval_id);
  // Not from the canvas origin, not without the cookie.
  assert.equal((await fetch(`http://localhost:${PORT + 100}/api/vocab`)).status, 404);
  assert.equal((await fetch(`${BASE}/api/vocab`)).status, 401);

  // By hand, in the settings (Voice & speech).
  await page.goto(`${BASE}/setup#settings/voice`);
  await page.waitForSelector('#vocab b:has-text("Kriya")');
  await page.fill('input[aria-label="Word"]', 'Acme Bakes');
  await page.fill('input[aria-label="Sounds like (comma separated)"]', 'acne bakes, acme bikes');
  await page.click('button:has-text("Save word")');
  await page.waitForSelector('#vocab b:has-text("Acme Bakes")');
  assert.deepEqual((await panelGet('/api/vocab')).terms.map((t: any) => t.term), ['Kriya', 'Acme Bakes']);
  const s = await panelGet('/api/one/state');
  assert.ok(!s.deferred.includes('the task board'));
  await shootAll('settings-vocab', '/setup#settings/voice', '#vocab b:has-text("Acme Bakes")', { el: '#vocab' });
  await shootAll('settings-board', '/setup#settings/work', 'h2:has-text("Task board")', { el: '.card:has(h2:has-text("Task board"))' });
  // Removed again.
  await page.click('button[aria-label="Remove Acme Bakes"]');
  await until('removed', async () => (await panelGet('/api/vocab')).terms.length === 1, 10_000, 300);
});

test('a restart keeps the cards, the playbooks and the words', { skip, timeout: 4 * MIN }, async () => {
  docker('restart', NAME);
  await until('the panel back', async () => (await fetch(`${BASE}/healthz`)).ok, 2 * MIN);
  token = await until('the master token', async () => {
    const t = stateFile().sessions?.master?.token as string;
    if (!t) return null;
    const r = await fetch(`${BASE}/api/agent/task_list`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: '{}' });
    return r.ok ? t : null;
  }, 2 * MIN);
  assert.equal((await agent('task_list', {})).cards.length, 4);
  assert.equal((await agent('playbook_find', { domain: 'gst.gov.in' })).playbooks.length, 1);
  await page.goto(`${BASE}/`);
  await page.waitForSelector('#input', { timeout: 60_000 });
  assert.deepEqual((await panelGet('/api/vocab')).terms.map((t: any) => t.term), ['Kriya']);
});
