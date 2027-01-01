import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// MEET-CARDS1 (0.5.9) in a real Chromium: the Meeting Coach window's cards. The page comes from a real Kriya One server;
// the meeting API (/api/coach/* and its WebSocket) is a small fake that speaks the contract
// (docs/kriya-one/MEETING-COACH.md), so what the window sends and shows is checked without an AI engine. Three and four
// cards, side by side and stacked; every state of a card; the details page and the editor, which an update never
// changes under the user; saved layouts; the model for meetings; names hidden also in the layout; the keyboard alone.
// SCREENSHOT_DIR: pictures of each, light and dark.

const skip = needsChromium;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

const PORTRAIT = { width: 420, height: 860 };
const STRIP = { width: 1248, height: 380 };

const FILES: Record<string, any> = {
  '': { path: null, parent: null, folders: ['/home/me/Documents'], files: [], roots: ['/home/me/Documents'] },
  '/home/me/Documents': { path: '/home/me/Documents', parent: null, folders: ['/home/me/Documents/Acme'], files: ['/home/me/Documents/notes.txt'], roots: ['/home/me/Documents'] },
  '/home/me/Documents/Acme': { path: '/home/me/Documents/Acme', parent: '/home/me/Documents', folders: [], files: ['/home/me/Documents/Acme/price list.md'], roots: ['/home/me/Documents'] },
};
const ENGINES = {
  default: { harness: 'claude', model: 'opus', effort: 'high' },
  engines: [
    { harness: 'claude', label: 'Claude Code', ready: true, models: [{ id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }], efforts: ['low', 'medium', 'high'] },
    { harness: 'codex', label: 'Codex', ready: true, models: [{ id: 'gx', label: 'GX' }], efforts: [], files: false, filesWhy: 'Files and folders can’t be used with Codex.' },
    { harness: 'agy', label: 'Antigravity', ready: false, why: 'Not for meetings: update it first.', models: [], efforts: [] },
    { harness: 'local', label: 'Local model', ready: false, why: 'none set up', models: [], efforts: [] },
  ],
};
const now = (minAgo = 0) => new Date(Date.now() - minAgo * 60_000).toISOString();
const OK = (id: string, texts: (string | { text: string; note?: string })[], more: object = {}) => ({ id, state: 'ok', items: texts.map((t) => (typeof t === 'string' ? { text: t } : t)), updatedAt: now(), ...more });

type Fake = { refuse?: boolean; slow?: boolean; sent: any[]; calls: { method: string; path: string; body: any }[]; layouts: any[]; prefs: any; say(m: object): void; cards(...c: object[]): void; last(type: string): any };

/** The start screen takes no click on a button that has only just appeared (web/shared/kriya-start.js). */
async function pressStart(p: any) {
  await p.waitForSelector('[data-act=start]');
  await p.waitForTimeout(450);
  await p.click('[data-act=start]');
}

describe('MEET-CARDS1 the Meeting Coach window’s cards', { skip }, () => {
  const ROOT = tmpDir('kriya-coachcards-');
  const PASSWORD = 'coach cards password';
  let BASE = '';
  let SOCKET = '';
  let server: ChildProcess | null = null;
  let out = '';
  let cookie = '';
  let browser: Browser;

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

  before(async () => {
    const PORT = await freePort(2);
    BASE = `http://127.0.0.1:${PORT}`;
    SOCKET = `upa-test-coachcards-${PORT}`;
    const FAKE = path.join(ROOT, 'fake-claude.mjs');
    const CLAUDE_DIR = path.join(ROOT, 'claude');
    fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
    fs.mkdirSync(CLAUDE_DIR, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: path.join(ROOT, 'agent'), ...ownHome(path.join(ROOT, 'agent')), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
    for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
    server = spawn('node', [path.join(import.meta.dirname, '..', 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
      server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
    });
    await post('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: PASSWORD });
    await post('/api/one/brand', { name: 'Mangala', org: 'Practice' });
    await post('/api/one/setup/finish', {});
    await post('/api/one/coach/packs', { name: 'Acme renewal', techniques: ['SPIN questions'] });
    browser = await launchChromium({ mic: true });
  });
  after(async () => {
    await browser?.close().catch(() => {});
    if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
    spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  /** The server side of the contract, for the pages of `ctx`. */
  async function fakeCoach(ctx: BrowserContext): Promise<Fake> {
    let ws: any = null;
    const f: Fake = {
      sent: [], calls: [], layouts: [], prefs: { layoutId: 'default', engine: null },
      say: (m) => ws.send(JSON.stringify({ sessionId: f.last('session.start')?.sessionId, ...m })),
      cards: (...cards) => f.say({ type: 'cards', seq: 1, cards }),
      last: (type) => f.sent.findLast((m) => m.type === type),
    };
    const C = ['chat', 'book', 'shield'];
    const def = { v: 1, count: 3, cards: ['Say or ask next', 'Terms explained', 'Be careful'].map((title, i) => ({ id: `c${i + 1}`, title, icon: C[i], instruction: `Built in ${i + 1}`, every: 'update', sources: [{ type: 'pack' }] })) };
    await ctx.route(/\/api\/coach\/(engines|layouts|prefs|browse)/, (route) => {
      const req = route.request();
      const u = new URL(req.url());
      const m = req.method();
      const body = req.postData() ? req.postDataJSON() : undefined;
      const reply = (json: unknown, status = 200) => route.fulfill({ status, json });
      if (m !== 'GET') f.calls.push({ method: m, path: u.pathname, body });
      if (u.pathname === '/api/coach/engines') return reply(ENGINES);
      if (u.pathname === '/api/coach/browse') {
        const r = FILES[u.searchParams.get('path') ?? ''];
        return r ? reply(r) : reply({ error: 'That folder is not one Kriya can read.' }, 400);
      }
      // As strict as the server (server/coachlayouts.ts cleanEngine): words or '', never null.
      if (m === 'PUT' && body?.engine && ['harness', 'model', 'effort'].some((k) => typeof body.engine[k] !== 'string')) return reply({ error: 'that is not an effort' }, 400);
      if (u.pathname === '/api/coach/prefs') return m === 'PUT' && Object.assign(f.prefs, body), reply(f.prefs);
      const id = u.pathname.split('/')[4];
      if (m === 'PUT') {
        const l = { id: id === 'new' ? `l${f.layouts.length + 1}` : id, ...body };
        f.layouts = [...f.layouts.filter((x) => x.id !== l.id), l];
        return reply(l);
      }
      if (m === 'DELETE') return (f.layouts = f.layouts.filter((x) => x.id !== id)), reply({ ok: true });
      return reply({ current: f.prefs.layoutId, layouts: [{ id: 'default', name: 'Default', layout: def }, ...f.layouts] });
    });
    await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ json: { text: 'Ravi says the budget is tight.' } }));
    await ctx.routeWebSocket(/\/api\/coach\/ws/, (sock) => {
      ws = sock;
      sock.send(JSON.stringify({ type: 'auth.ok', deviceId: 'mlocal', local: true }));
      sock.onMessage((raw) => {
        const m = JSON.parse(String(raw));
        f.sent.push(m);
        if (m.type === 'session.start' && f.refuse) return (f.refuse = false), f.say({ type: 'error', code: 'engine', message: 'Codex is not signed in here.' });
        // As the server: until it is ready, a session that is being started is not there for other messages.
        if (m.type === 'layout.update' && f.slow) return f.say({ type: 'error', message: 'no such session: send session.start first' });
        if (m.type === 'session.start' && f.slow) return;
        if (m.type === 'session.start') f.say({ type: 'session.ready', workerId: 'w1' }), f.say({ type: 'status', state: 'idle' });
        if (m.type === 'session.stop') f.say({ type: 'note.draft', text: 'Renewal call. Next: send the two-year offer.' }), f.say({ type: 'status', state: 'stopped' });
      });
    });
    return f;
  }

  async function open(o: { viewport?: { width: number; height: number }; scheme?: 'light' | 'dark'; orientation?: string; touch?: boolean; prepare?: (f: Fake) => void } = {}) {
    const ctx = await browser.newContext({ viewport: o.viewport ?? PORTRAIT, colorScheme: o.scheme ?? 'light', permissions: ['microphone'], hasTouch: !!o.touch });
    const p = await ctx.newPage();
    const errors: string[] = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${BASE}/login`);
    await p.fill('input[type=password]', PASSWORD);
    await p.press('input[type=password]', 'Enter');
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));
    if (o.orientation) await p.evaluate((v) => localStorage.setItem('kriya.coach.v1', JSON.stringify({ orientation: v })), o.orientation);
    const f = await fakeCoach(ctx);
    o.prepare?.(f);
    await p.goto(`${BASE}/coach`);
    await p.waitForSelector('[data-coach-conn=on]', { state: 'attached' }); // a phone shows it only when there is none
    await p.waitForSelector('[data-act=start]');
    return { ctx, p, f, errors };
  }
  async function start(p: Page, f: Fake) {
    await pressStart(p);
    await p.waitForSelector('[data-coach-card]');
    for (let i = 0; i < 100 && !f.last('session.start'); i++) await p.waitForTimeout(50);
    await p.waitForSelector('.coach-state:has-text("Listening")');
  }
  /** Picks in the start screen's own list (<kriya-start>). */
  async function pick(p: Page, name: string, label: string) {
    await p.click(`#b-${name}`);
    await p.click(`#list [role=option]:has(span:text-is("${label}"))`);
  }
  const text = async (p: Page, sel: string) => ((await p.textContent(sel)) ?? '').replace(/\s+/g, ' ').trim();
  const card = (id: string) => `[data-coach-card="${id}"]`;
  const box = async (p: Page, sel: string) => (await p.locator(sel).boundingBox())!;
  /** Every icon on screen is a small line drawing (icons.js leaves size and stroke to the page's CSS). */
  const icons = async (p: Page) => assert.deepEqual(await p.$$eval('svg.icon', (l) => l.filter((x) => x.checkVisibility()).filter((x) => x.getBoundingClientRect().width > 26 || getComputedStyle(x).fill !== 'none').map((x) => x.parentElement!.outerHTML.slice(0, 120))), []);
  const shot = async (p: Page, name: string) => {
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };

  test('first run: three cards waiting; an update changes only its cards, marks what is new, moves nothing', { timeout: 60_000 }, async () => {
    const { ctx, p, f, errors } = await open();
    await start(p, f);
    const s = f.last('session.start');
    assert.equal(s.layout.count, 3);
    assert.equal(s.engine, undefined, 'none chosen: as Kriya');
    assert.deepEqual(s.hide, []);
    for (const id of ['c1', 'c2', 'c3']) assert.match(await text(p, card(id)), /Waiting for the first update/);
    await icons(p);
    const before = await box(p, card('c2'));
    f.cards(OK('c1', ['Ask what March depends on']), { id: 'c3', state: 'nothing', items: [], updatedAt: now() });
    await p.waitForSelector(`${card('c1')} li`);
    assert.match(await text(p, card('c1')), /New.*Ask what March depends on.*Updated just now/);
    assert.match(await text(p, card('c2')), /Waiting for the first update/);
    assert.match(await text(p, card('c3')), /Nothing to show right now.*Updated just now/);
    f.cards(OK('c1', ['Ask what March depends on', 'Offer two years'], { updatedAt: now(0) }));
    await p.waitForSelector(`${card('c1')} li:nth-child(2)`);
    assert.deepEqual(await p.$$eval(`${card('c1')} li`, (l) => l.map((x) => x.hasAttribute('data-fresh'))), [false, true]);
    assert.deepEqual(await box(p, card('c2')), before, 'the other cards did not move');
    // A source problem: the reason, and what it showed before.
    f.cards({ id: 'c1', state: 'error', why: 'prices.md is not there any more', items: [], updatedAt: now() });
    await p.waitForSelector(`${card('c1')}[data-state=error]`);
    assert.match(await text(p, card('c1')), /Ask what March depends on.*prices\.md is not there any more/);
    assert.deepEqual(await box(p, card('c2')), before);
    f.cards(OK('c2', ['ARR: yearly recurring revenue'], { updatedAt: now(3) }));
    await p.waitForSelector(`${card('c2')} :text("Updated 3 min ago")`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('side by side in landscape, stacked in portrait; the switch is remembered; long text never spills', { timeout: 60_000 }, async () => {
    const LONG = 'The renewal price stays at the current level only when the contract is signed before the end of March, otherwise the new price list of April applies to all.';
    const { ctx, p, f, errors } = await open({ viewport: STRIP });
    await p.click('[data-value=landscape]');
    assert.deepEqual(f.calls.at(-1), { method: 'PUT', path: '/api/coach/prefs', body: { orientation: 'landscape' } });
    await start(p, f);
    f.cards(...['c1', 'c2', 'c3'].map((id) => OK(id, [LONG, { text: `${LONG} `, note: LONG }, 'Three', 'Four'], { detail: 'x' })));
    await p.waitForSelector(`${card('c3')} li`);
    let b = [await box(p, card('c1')), await box(p, card('c2')), await box(p, card('c3'))];
    assert.ok(b[0]!.y === b[1]!.y && b[0]!.x < b[1]!.x && b[1]!.x < b[2]!.x);
    assert.ok(b[2]!.y + b[2]!.height <= STRIP.height && b[2]!.x + b[2]!.width <= STRIP.width, JSON.stringify(b));
    assert.match(await text(p, `${card('c1')} .coach-card-more`), /^\+[1-3] more$/);
    await p.click('[data-value=portrait]');
    await p.setViewportSize(PORTRAIT);
    b = [await box(p, card('c1')), await box(p, card('c2')), await box(p, card('c3'))];
    assert.ok(b[0]!.x === b[1]!.x && b[0]!.y < b[1]!.y && b[1]!.y < b[2]!.y);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
    // No visible line is cut in its middle, and no word is outside its card.
    const cut = await p.$$eval('.coach-card-items', (u) => u.flatMap((x) => [...x.children].filter((l) => !(l as HTMLElement).hidden && l.getBoundingClientRect().bottom > x.getBoundingClientRect().bottom + 1.5).map((l) => l.textContent)));
    assert.deepEqual(cut, []);
    await p.click('[data-value=landscape]');
    await p.reload();
    assert.equal(await p.getAttribute('[data-value=landscape]', 'aria-checked'), 'true');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('details: opened by a tap, left with Back or Esc; an update waits behind a button and changes nothing', { timeout: 60_000 }, async () => {
    const { ctx, p, f, errors } = await open();
    await start(p, f);
    f.cards(OK('c2', ['ARR'], { detail: '## ARR\n\nYearly **recurring** revenue. <img src=x onerror=alert(1)> [site](javascript:alert(1)) ![p](https://example.com/p.png)', from: ['price list.md', 'context pack'] }));
    await p.waitForSelector(`${card('c2')} li`);
    await p.click(card('c2'));
    const detail = '[data-coach-detail]';
    assert.match(await text(p, detail), /Terms explained.*From price list\.md, context pack.*ARR.*Yearly recurring revenue/);
    assert.equal(await p.$$eval(`${detail} img, ${detail} a, ${detail} script`, (x) => x.length), 0, 'nothing loaded, nothing to click');
    const seen = await p.innerHTML('.coach-detail-body');
    f.cards(OK('c2', ['CAC'], { detail: 'Cost to win a customer' }), OK('c1', ['Something else']));
    await p.waitForSelector('[data-act=show-update]:visible');
    assert.equal(await p.innerHTML('.coach-detail-body'), seen);
    assert.equal(await p.evaluate(() => (document.activeElement as HTMLElement).dataset.act), 'back');
    await p.click('[data-act=show-update]');
    assert.match(await text(p, detail), /CAC.*Cost to win/);
    await icons(p);
    await p.keyboard.press('Escape');
    assert.equal(await p.isVisible(detail), false);
    assert.equal(await p.evaluate((c) => document.activeElement === document.querySelector(`${c} button`), card('c2')), true, 'the focus is on the card again');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the editor in a meeting: four cards, an example, a file, order; updates and the end of the session take nothing away', { timeout: 90_000 }, async () => {
    const { ctx, p, f, errors } = await open();
    await start(p, f);
    f.cards(OK('c1', ['One']), OK('c2', ['Two']), OK('c3', ['Three']));
    await p.waitForSelector(`${card('c3')} li`);
    await p.click('[data-act=edit-cards]');
    await p.click('[data-name=count] [data-value="4"]');
    assert.deepEqual(await p.$$eval('[data-coach-tab]', (t) => t.map((x) => x.textContent)), ['Say or ask next', 'Terms explained', 'Be careful', 'Facts and follow-ups']);
    assert.equal(await p.getAttribute('[data-name=count] [data-value="4"]', 'aria-checked'), 'true');
    await p.click('[data-coach-tab=c1]');
    await p.fill('[name=title]', 'Prices');
    await p.click('[data-act=example]:has-text("Details from my file")');
    assert.match(await p.inputValue('[name=instruction]'), /From the file I picked/);
    await p.click('[data-act=add-source]');
    await p.click('[data-act=pick-open]');
    await p.waitForSelector('[data-act=pick-file]');
    await icons(p); // the editor and the picker
    await p.click('[data-act=pick-open]:has-text("Acme")');
    await p.click('[data-act=pick-file]:has-text("price list.md")');
    await p.waitForSelector('[data-coach-source=file]:has-text("price list.md")');
    // While typing: an update, an answer from Kriya and even the session's end change nothing in the editor.
    await p.click('[name=instruction]');
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' Only pri');
    f.cards(OK('c1', ['One, newer']));
    f.say({ type: 'nudges', seq: 2, items: [{ kind: 'ask', text: 'A nudge', priority: 1 }] });
    f.say({ type: 'status', state: 'thinking' });
    await p.waitForSelector('.coach-state:has-text("Updating")');
    await p.keyboard.type('ces.');
    assert.match(await p.inputValue('[name=instruction]'), / Only prices\.$/);
    assert.equal(await p.isVisible('[data-coach-cards]'), false);
    await p.click('[data-act=later]');
    assert.equal(await p.evaluate(() => (document.activeElement as HTMLElement).dataset.act), 'later');
    // Leaving with changes asks; Keep editing keeps them.
    await p.click('[data-act=editor-back]');
    await p.click('dialog button:has-text("Keep editing")');
    assert.equal(await p.inputValue('[name=title]'), 'Prices');
    await p.fill('[name=layout-name]', 'Acme cards');
    await p.click('[data-act=save]');
    await p.waitForSelector('[data-coach-cards]');
    const put = f.calls.find((c) => c.path === '/api/coach/layouts/new')!;
    assert.equal(put.body.name, 'Acme cards');
    assert.deepEqual(put.body.layout.cards.map((c: any) => c.id), ['c2', 'c1', 'c3', 'c4']);
    assert.deepEqual(put.body.layout.cards[1].sources.at(-1), { type: 'file', path: '/home/me/Documents/Acme/price list.md' });
    assert.deepEqual(f.calls.at(-1), { method: 'PUT', path: '/api/coach/prefs', body: { layoutId: 'l1' } });
    const up = f.last('layout.update');
    assert.equal(up.layout.count, 4);
    // The kept cards keep their content; the changed one says when its change shows.
    assert.match(await text(p, card('c2')), /Two/);
    assert.match(await text(p, card('c1')), /Prices.*Your change shows at the next update/);
    assert.deepEqual(await p.$$eval('[data-coach-card]', (c) => c.map((x) => (x as HTMLElement).dataset.coachCard)), ['c2', 'c1', 'c3', 'c4']);
    // The session ends while the editor is open: still there.
    await p.click('[data-act=edit-cards]');
    await p.fill('[name=title]', 'Half typ');
    f.say({ type: 'status', state: 'stopped' });
    await p.waitForSelector('.coach-state:has-text("Session ended")');
    assert.equal(await p.inputValue('[name=title]'), 'Half typ');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('layouts: a card without words is not saved; use without saving; reset with undo; delete', { timeout: 60_000 }, async () => {
    const { ctx, p, f, errors } = await open({ prepare: (x) => {
      x.layouts = [{ id: 'l1', name: 'Interviews', layout: { v: 1, count: 3, cards: [1, 2, 3].map((i) => ({ id: `c${i}`, title: `Own ${i}`, icon: 'star', instruction: 'x', every: 5, sources: [] })) } }];
      x.prefs.layoutId = 'l1';
    } });
    await p.waitForSelector('[data-coach-setup]:has-text("Own 1 · Own 2 · Own 3")');
    await p.click('[data-act=setup-edit-cards]');
    await p.click('[data-coach-tab=c2]');
    await p.fill('[name=instruction]', '');
    await p.click('[data-coach-tab=c1]');
    await p.click('[data-act=save]');
    assert.equal(await p.getAttribute('[data-coach-tab=c2]', 'aria-selected'), 'true', 'the card with the gap opens');
    assert.equal(await p.evaluate(() => (document.activeElement as HTMLInputElement).name), 'instruction');
    assert.match(await text(p, '#coach-editor-card'), /Say what this card should show/);
    await p.click('[data-act=reset]');
    assert.equal(await p.inputValue('[name=title]'), 'Say or ask next');
    await p.click('.k-toast button:has-text("Undo")');
    assert.equal(await p.inputValue('[name=title]'), 'Own 1');
    await p.click('[data-coach-tab=c2]');
    await p.fill('[name=instruction]', 'Something for today');
    await p.click('[data-act=use-once]');
    assert.equal(f.calls.length, 0, 'nothing saved');
    assert.equal(await p.$eval('[data-coach-layout]', (s: any) => s.selectedOptions[0].textContent), 'Not saved: this time only');
    await start(p, f);
    assert.equal(f.last('session.start').layout.cards[1].instruction, 'Something for today');
    await p.click('[data-act=edit-cards]');
    await p.click('[data-act=delete-layout]');
    await p.click('dialog button:has-text("Delete")');
    await p.waitForFunction(() => (document.querySelector('[name=coach-layout]') as HTMLSelectElement).value === 'default');
    // Start itself keeps the AI that was chosen (prefs); of the cards nothing was saved.
    assert.deepEqual(f.calls.map((c) => [c.method, c.path]), [['PUT', '/api/coach/prefs'], ['DELETE', '/api/coach/layouts/l1']]);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the model for meetings: chosen, sent, and back to Same as Kriya when it stops, with everything kept on screen', { timeout: 60_000 }, async () => {
    const { ctx, p, f, errors } = await open();
    await p.click('#b-engine');
    assert.deepEqual(await p.$$eval('#list [role=option]', (o: any) => o.map((x: any) => [x.textContent, x.getAttribute('aria-disabled') === 'true'])), [['Same as Kriya (Claude Code, Opus, high)', false], ['Claude Code', false], ['Codex', false], ['Antigravity Not for meetings: update it first.', true], ['Local model none set up', true]]);
    await p.keyboard.press('Escape');
    assert.equal(await p.isVisible('#b-model'), false);
    await pick(p, 'engine', 'Codex');
    assert.equal(await p.isVisible('.coach-engine-note'), false, 'no card looks in a file: nothing to say');
    await p.click('[data-act=setup-edit-cards]');
    assert.match(await text(p, '[data-coach-files-why]'), /can’t be used with Codex/);
    await p.click('[data-act=editor-back]');
    await pick(p, 'engine', 'Claude Code');
    await pick(p, 'model', 'Haiku');
    await pick(p, 'effort', 'Low');
    await start(p, f);
    assert.deepEqual(f.calls.at(-1)!.body, { engine: { harness: 'claude', model: 'haiku', effort: 'low' }, auto: true });
    const first = f.last('session.start');
    assert.deepEqual(first.engine, { harness: 'claude', model: 'haiku', effort: 'low' });
    f.cards(OK('c1', ['Kept'], { detail: 'Long read' }));
    await p.waitForSelector(`${card('c1')} li`);
    await p.click(card('c1'));
    f.say({ type: 'error', code: 'engine', message: 'Claude Code stopped answering.' });
    await p.click('[role=alert] [data-act=engine-same]');
    for (let i = 0; i < 40 && f.last('session.start') === first; i++) await p.waitForTimeout(50);
    const again = f.last('session.start');
    assert.equal(again.sessionId, first.sessionId);
    assert.equal(again.engine, null);
    assert.deepEqual(f.calls.at(-1)!.body, { engine: null });
    assert.match(await text(p, '[data-coach-detail]'), /Kept.*Long read/, 'still reading');
    await p.click('[data-act=back]');
    assert.match(await text(p, card('c1')), /Kept/);
    assert.equal(await p.isVisible('[role=alert]:has-text("stopped answering")'), false);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  const LINE = '[data-coach-engine] #s-line';
  test('it starts by itself only when that was chosen, may use the microphone, and nobody touches anything', { timeout: 90_000 }, async () => {
    const chosen = { engine: { harness: 'claude', model: 'haiku', effort: 'low' }, auto: true };
    // A first time, "no", and never started from this screen: chosen already, and it waits.
    for (const prefs of [{ engine: chosen.engine }, { ...chosen, auto: false }]) {
      const { ctx, p, f } = await open({ prepare: (x) => Object.assign(x.prefs, prefs) });
      assert.equal(await text(p, LINE), 'Ready when you are.');
      await p.waitForTimeout(3300);
      assert.equal(f.last('session.start'), undefined);
      await ctx.close();
    }
    const { ctx, p, f, errors } = await open({ prepare: (x) => Object.assign(x.prefs, chosen) });
    const box = (await p.locator(LINE).boundingBox())!;
    assert.match(await text(p, LINE), /^The microphone turns on and the meeting starts in \d$/);
    assert.ok(box.y + box.height < PORTRAIT.height, 'in sight without scrolling');
    // A key stops it, for good.
    await p.keyboard.press('Shift');
    assert.equal(await text(p, LINE), 'Ready when you are.');
    await p.waitForTimeout(3300);
    assert.equal(f.last('session.start'), undefined);
    // “No” is kept at once.
    await p.uncheck('#c-auto');
    for (let i = 0; i < 40 && !f.calls.length; i++) await p.waitForTimeout(50);
    assert.deepEqual(f.calls.at(-1)!.body, { auto: false });
    Object.assign(f.prefs, chosen);
    await p.reload();
    await p.waitForSelector('.coach-state:has-text("Listening")', { timeout: 15_000 });
    assert.deepEqual(f.last('session.start').engine, chosen.engine);
    // Right after a meeting it waits: in the same window, and in one opened anew.
    await p.click('[data-act=stop]');
    await p.waitForSelector('[data-coach-note]:visible');
    await p.waitForSelector('[data-act=start]:visible');
    assert.equal(await text(p, LINE), 'Ready when you are.');
    await p.reload();
    await p.waitForSelector('[data-act=start]:visible');
    assert.equal(await text(p, LINE), 'Ready when you are.');
    // The browser would have to ask for the microphone first: no countdown.
    await p.evaluate(() => localStorage.removeItem('kriya.coach.met'));
    // (This browser is started with the microphone always allowed, so its answer is changed here.)
    await p.addInitScript(() => void (navigator.permissions.query = async () => ({ state: 'prompt' }) as any));
    await p.reload();
    await p.waitForSelector('[data-act=start]:visible');
    assert.equal(await text(p, LINE), 'Ready when you are.');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the chosen engine refuses to start: nothing is lost or sent into nowhere, Stop ends at once', { timeout: 60_000 }, async () => {
    const { ctx, p, f, errors } = await open();
    f.refuse = true;
    await pick(p, 'engine', 'Codex');
    await pressStart(p);
    await p.click('[role=alert] [data-act=engine-same]');
    await p.waitForSelector('.coach-state:has-text("Listening")');
    assert.deepEqual(f.sent.map((m) => [m.type, m.engine === null]), [['session.start', false], ['session.start', true]]);
    // The assistant changes the cards (asked in the chat): shown, with the names, and not sent back.
    const layout = structuredClone(f.last('session.start').layout);
    layout.cards[2].title = 'Prices';
    f.say({ type: 'layout', layoutId: 'l9', layout });
    await p.waitForSelector(`${card('c3')}:has-text("Prices")`);
    assert.equal(f.last('layout.update'), undefined);
    await p.click('[data-act=stop]');
    await p.waitForSelector('[data-coach-note]:visible');
    f.refuse = true;
    await pressStart(p);
    await p.waitForSelector('[role=alert] [data-act=engine-same]');
    await p.click('[data-act=stop]');
    await p.waitForSelector('.coach-state:has-text("Session ended")');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('cards edited right after Start, while Kriya still starts the session: sent once it is ready', { timeout: 60_000 }, async () => {
    const { ctx, p, f, errors } = await open();
    f.slow = true;
    await pressStart(p);
    await p.click('[data-act=edit-cards]');
    await p.fill('[name=title]', 'Prices');
    await p.click('[data-act=use-once]');
    await p.waitForSelector(`${card('c1')}:has-text("Prices")`);
    await p.waitForTimeout(300);
    assert.equal(f.last('layout.update'), undefined, 'not into a session that is not there');
    f.slow = false;
    f.say({ type: 'session.ready', workerId: 'w1' });
    await p.waitForSelector('.coach-state:has-text("Listening")');
    for (let i = 0; i < 40 && !f.last('layout.update'); i++) await p.waitForTimeout(50);
    assert.equal(f.last('layout.update').layout.cards[0].title, 'Prices');
    assert.equal(f.sent.filter((m) => m.type === 'layout.update').length, 1);
    // A start that fails says why, and a late answer about the same session doesn't take its place.
    await p.click('[data-act=stop]');
    await p.waitForSelector('[data-coach-note]:visible');
    f.slow = true;
    await pressStart(p);
    for (let i = 0; i < 40 && f.sent.filter((m) => m.type === 'session.start').length < 2; i++) await p.waitForTimeout(50);
    f.say({ type: 'error', message: 'The coach could not start: no engine.' });
    f.say({ type: 'error', message: 'no such session: send session.start first' });
    await p.waitForSelector('[data-act=start]:visible');
    assert.match(await text(p, '.coach-root > [role=alert]'), /could not start: no engine/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('names to hide: tags in the title, the layout and the hide list; changed in the meeting; names on screen', { timeout: 60_000 }, async () => {
    const { ctx, p, f, errors } = await open({ prepare: (x) => (x.layouts = [{ id: 'l1', name: 'R', layout: { v: 1, count: 3, cards: [1, 2, 3].map((i) => ({ id: `c${i}`, title: `Ravi ${i}`, icon: 'star', instruction: 'What Ravi said', every: 'update', sources: [{ type: 'folder', path: '/home/me/Ravi' }] })) } }]) });
    await p.selectOption('[data-coach-layout]', 'l1');
    await p.click('summary:has-text("Privacy and voice")');
    await p.fill('[name=names]', 'Ravi');
    await p.fill('[data-coach-setup] [name=title]', 'Call with Ravi');
    await start(p, f);
    const s = f.last('session.start');
    assert.deepEqual([s.title, s.layout.cards[0].title, s.layout.cards[0].instruction, s.layout.cards[0].sources[0].path], ['Call with [Person A]', '[Person A] 1', 'What [Person A] said', '/home/me/Ravi']);
    assert.deepEqual(s.hide, [{ name: 'Ravi', tag: '[Person A]' }]);
    assert.match(await text(p, card('c1')), /Ravi 1/);
    f.cards(OK('c1', ['Ask [Person A]'], { from: ['[Person A].md'], detail: '[Person A] agreed' }));
    await p.waitForSelector(`${card('c1')} li:has-text("Ask Ravi")`);
    await p.click('summary:has-text("Names to hide")');
    await p.fill('[name=live-names]', 'Asha, Ravi');
    await p.press('[name=live-names]', 'Tab');
    for (let i = 0; i < 40 && !f.last('layout.update'); i++) await p.waitForTimeout(50);
    assert.deepEqual(f.last('layout.update').hide, [{ name: 'Asha', tag: '[Person B]' }, { name: 'Ravi', tag: '[Person A]' }]);
    await p.click(card('c1'));
    assert.match(await text(p, '[data-coach-detail]'), /From Ravi\.md.*Ravi agreed/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the keyboard alone: start, open a card, come back, edit, save; every control shows its focus', { timeout: 90_000 }, async () => {
    const { ctx, p, f, errors } = await open();
    const at = () => p.evaluate(() => {
      let a = document.activeElement as HTMLElement;
      if (a.shadowRoot?.activeElement) a = a.shadowRoot.activeElement as HTMLElement; // the start screen
      const seen = (e: Element | null) => { const s = e && getComputedStyle(e); return !!s && ((s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || s.boxShadow !== 'none'); };
      return { key: { 'b-engine': 'coach-engine', 'c-auto': 'c-auto' }[a.id] || a.dataset.act || a.getAttribute('name') || a.dataset.coachTab || a.dataset.value || a.tagName, seen: seen(a) || seen(a.closest('.coach-card')) || seen(a.closest('.k-seg')) };
    });
    const walk = async (stop: string, max = 60) => {
      const keys: string[] = [];
      for (let i = 0; i < max; i++) {
        await p.keyboard.press('Tab');
        const a = await at();
        if (a.key === 'BODY') continue;
        assert.ok(a.seen, `no focus ring on ${a.key}`);
        keys.push(a.key);
        if (a.key === stop) return keys;
      }
      throw new Error(`never reached ${stop}: ${keys.join(' ')}`);
    };
    const form = await walk('120');
    for (const k of ['portrait', 'edit-cards', 'coach-engine', 'pack', 'refresh-packs', 'layout', 'setup-edit-cards', 'title', 'mic', '120']) assert.ok(form.includes(k), `${k} in ${form.join(' ')}`);
    await p.evaluate(() => (document.activeElement as HTMLElement).blur());
    assert.ok((await walk('start')).includes('c-auto'));
    await p.keyboard.press('Enter');
    await p.waitForSelector('.coach-state:has-text("Listening")');
    f.cards(OK('c1', ['One']));
    await p.waitForSelector(`${card('c1')} li`);
    assert.equal((await at()).key, 'open-card', 'the first card has the focus after Start');
    await p.keyboard.press('Enter');
    assert.equal((await at()).key, 'back');
    await p.keyboard.press('Enter');
    assert.equal((await at()).key, 'open-card');
    const live = await walk('SUMMARY'); // on through the cards to "What it heard"
    assert.equal(live.filter((k) => k === 'open-card').length, 2);
    await p.focus('[data-act=edit-cards]');
    await p.keyboard.press('Enter');
    const ed = await walk('use-once');
    for (const k of ['coach-layout', 'layout-name', '3', 'reset', 'c1', 'title', 'instruction', 'example', 'source-pack', 'source-master', 'add-source', 'update', 'chat', 'later', 'save']) assert.ok(ed.includes(k), `${k} in ${ed.join(' ')}`);
    await p.focus('[data-coach-tab=c1]');
    await p.keyboard.press('ArrowRight');
    assert.equal((await at()).key, 'c2');
    assert.equal(await p.inputValue('[name=title]'), 'Terms explained');
    await p.focus('[data-act=save]');
    await p.keyboard.press('Enter');
    await p.waitForSelector('[data-coach-cards]');
    assert.equal((await at()).key, 'edit-cards', 'back where the editor was opened');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('Settings → Meeting Coach has the same choice of model; Open uses the last shape', { timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    const p = await ctx.newPage();
    await p.goto(`${BASE}/login`);
    await p.fill('input[type=password]', PASSWORD);
    await p.press('input[type=password]', 'Enter');
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));
    const f = await fakeCoach(ctx);
    await p.evaluate(() => localStorage.setItem('kriya.coach.v1', JSON.stringify({ orientation: 'landscape' })));
    await p.goto(`${BASE}/setup#settings/coach/coach`);
    await p.waitForSelector('#coach [data-coach-engine]:not([hidden])');
    await p.selectOption('#coach [name=coach-engine]', 'codex');
    await p.waitForSelector('#coach .msg:has-text("Meetings that start from now on use it")');
    assert.deepEqual(f.calls.at(-1)!.body, { engine: { harness: 'codex', model: 'gx', effort: '' } });
    const popup = p.waitForEvent('popup');
    await p.click('#coach [data-act=open-coach]');
    const w = await popup;
    await w.waitForSelector('[data-coach-conn=on]');
    const size = await w.evaluate(() => [innerWidth, innerHeight]);
    assert.ok(size[0]! > size[1]! * 2, String(size));
    if (SHOTS) await p.locator('#coach').screenshot({ path: path.join(SHOTS, 'settings-light.png') });
    await ctx.close();
  });

  test('pictures: the start screen, waiting for the microphone and choosing', { timeout: 60_000, skip: SHOTS ? false : 'SCREENSHOT_DIR' }, async () => {
    await Promise.all((['light', 'dark'] as const).flatMap((scheme) => ([['desktop', PORTRAIT], ['wide', { width: 1280, height: 720 }], ['phone', { width: 360, height: 740 }]] as const).map(async ([name, viewport]) => {
      const { ctx, p, f, errors } = await open({ viewport, scheme, orientation: name === 'wide' ? 'landscape' : 'portrait', prepare: (x) => Object.assign(x.prefs, { engine: { harness: 'claude', model: 'haiku', effort: 'low' }, auto: true }) });
      await shot(p, `coach-${name}-${scheme}-counting`);
      await p.click('#b-engine');
      await shot(p, `coach-${name}-${scheme}-choosing`);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing spills to the side');
      assert.equal(f.last('session.start'), undefined);
      assert.deepEqual(errors, []);
      await ctx.close();
    })));
  });

  test('pictures: every state, both shapes, light and dark', { timeout: 120_000, skip: SHOTS ? false : 'SCREENSHOT_DIR' }, async () => {
    const LONG = 'The renewal price stays at the current level only when the contract is signed before the end of March, otherwise the April price list applies.';
    // Ten windows at once in the one browser: each has its own context and fake.
    await Promise.all((['light', 'dark'] as const).flatMap((scheme) =>
      ([['portrait', PORTRAIT, 'portrait', false], ['landscape', STRIP, 'landscape', false], ['laptop', { width: 1280, height: 720 }, 'landscape', false], ['phone', { width: 360, height: 740 }, 'portrait', true], ['phone-landscape-mode', { width: 360, height: 740 }, 'landscape', true]] as const).map(async ([name, viewport, orientation, touch]) => {
        const { ctx, p, f, errors } = await open({ viewport, scheme, orientation, touch });
        const S = `${name}-${scheme}`;
        await shot(p, `${S}-1-setup`);
        await start(p, f);
        await shot(p, `${S}-2-waiting`);
        f.cards(OK('c1', ['Ask what the March date depends on', { text: 'Offer 10% for a two-year term', note: 'Allowed by sales, from your context pack' }], { from: ['context pack'], detail: '### Why now\n\nThey said the budget is tight, twice.\n\n- **Two years**: 10% off\n- One year: list price\n\n| Term | Price |\n|---|---|\n| 1 year | 40 |\n| 2 years | 36 |' }),
          OK('c2', [{ text: 'ARR: yearly recurring revenue' }, 'SLA: the uptime we promise in writing', 'MSA: the main contract; not sure which version they mean'], { updatedAt: now(4) }), { id: 'c3', state: 'nothing', items: [], updatedAt: now(1) });
        await p.waitForSelector(`${card('c2')} li`);
        await shot(p, `${S}-3-cards`);
        // The session's buttons are in one line, and the shape switch is whole, at every width.
        const ys = await p.$$eval('.coach-bar button', (b) => [...new Set(b.filter((x) => x.checkVisibility()).map((x) => Math.round(x.getBoundingClientRect().top)))]);
        assert.equal(ys.length, 1, `${S}: buttons on ${ys.length} lines`);
        assert.equal(await p.$eval('.coach-top .k-seg', (x) => x.scrollWidth <= x.clientWidth + 1), true, `${S}: the shape switch is cut`);
        await p.click(card('c1'));
        f.cards(OK('c1', ['Newer']));
        await p.waitForSelector('[data-act=show-update]:visible');
        await shot(p, `${S}-4-details`);
        await p.click('[data-act=back]');
        await p.click('[data-act=edit-cards]');
        await p.click('[data-name=count] [data-value="4"]');
        await shot(p, `${S}-5-editor`);
        if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${S}-5-editor-full.png`), fullPage: true });
        await p.click('[data-act=add-source]');
        await p.click('[data-act=pick-open]');
        await p.waitForSelector('[data-act=pick-file]');
        await shot(p, `${S}-6-picker`);
        await p.keyboard.press('Escape');
        await p.click('[data-act=use-once]');
        f.cards(OK('c1', [LONG, { text: `${LONG} `, note: LONG }, 'Three', 'Four']), { id: 'c2', state: 'error', why: 'price list.md is not there any more', items: [], updatedAt: now() }, OK('c4', ['Asha sends the signed copy by Friday', 'Budget: 40 000 a year']));
        f.say({ type: 'master.asked', question: 'What discount may I offer?' });
        f.say({ type: 'master.answer', text: 'Up to 10% for a two-year term.' });
        f.say({ type: 'error', code: 'engine', message: 'Claude Code is not signed in.' });
        await p.waitForSelector(`${card('c4')} li`);
        await shot(p, `${S}-7-four-long-error`);
        await icons(p);
        const row = [await box(p, '.coach-top'), await box(p, '.coach-bar'), await box(p, '[role=alert]:visible')];
        if (viewport.width > 760) assert.ok(row[1]!.y < row[0]!.y + row[0]!.height && row[2]!.y > row[1]!.y, 'the error is under the one line of controls');
        if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${S}-7-four-full.png`), fullPage: true });
        await p.click('[data-act=stop]');
        await p.waitForSelector('[data-coach-note]:visible');
        await shot(p, `${S}-8-ended`);
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${S}: no sideways scroll`);
        assert.deepEqual(errors, []);
        await ctx.close();
      })));
  });
});
