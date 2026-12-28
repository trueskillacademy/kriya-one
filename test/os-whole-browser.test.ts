import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';
import { fakeDesk, type Script } from './universe-fake.ts';
import { kriyaOne } from './universe-one.ts';

// The OS view with all its parts together. First on its real page with the real server parts, Kriya's turns scripted in this
// process (no engine and no worker is started, so it also runs where Kriya's guard can't): a sheet, a document and a
// presentation opened from Files, changed by a request typed into Kriya's window, taken back, stopped; a folder that is only
// looked at. Then in a whole Kriya One: what is chosen in Settings after a restart, off means off, Classic and back.

const WEB = path.resolve(import.meta.dirname, '..', 'web', 'universe', 'apps');
const load = (f: string) => import(pathToFileURL(path.join(WEB, f)).href) as Promise<any>;
const CSV = 'Region,October,November\nNorth,412,455\nSouth,388,402\n';
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const watch = (p: Page, base: string, bad: string[]) => {
  p.on('pageerror', (e) => bad.push(`page: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && bad.push(`console: ${m.text()} ${m.location().url}`));
  p.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.url()}`));
  // The brand's fonts (server/brand.ts) are the one thing Kriya's pages ask for elsewhere, Classic too.
  p.on('request', (r) => !/^(data|blob):/.test(r.url()) && new URL(r.url()).hostname !== new URL(base).hostname && !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.url()) && bad.push(`outside: ${r.url()}`));
};

describe('The OS view, all parts together', () => {
  let d: Awaited<ReturnType<typeof fakeDesk>>;
  let browser: Browser;
  let files = '';
  let look = '';
  const bad: string[] = [];
  before(async () => {
    d = await fakeDesk(async () => 'Done.');
    files = path.join(d.home, 'universe', 'files');
    look = path.join(d.home, 'linked');
    fs.mkdirSync(files, { recursive: true });
    fs.mkdirSync(look);
    fs.writeFileSync(path.join(look, 'theirs.csv'), CSV);
    const shares = await import('../server/oneshares.ts');
    shares.addShare({ path: look, name: 'theirs', mode: 'ro' });
    browser = await launchChromium();
  });
  after(async () => {
    await browser?.close().catch(() => {});
    await d?.close();
  });
  const fresh = async () => {
    await d.universe.stop();
    d.kriya.reset();
    fs.writeFileSync(path.join(files, 'sales.csv'), CSV);
    fs.writeFileSync(path.join(files, 'review.docx'), (await load('document/blank.js')).blankDocx());
    fs.writeFileSync(path.join(files, 'talk.pptx'), (await load('presentation/blank.js')).blankPptx());
  };
  const until = async (f: () => unknown, what: string, ms = 12_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 60))) if (await Promise.resolve(f()).catch(() => false)) return;
    assert.fail(`never: ${what}`);
  };
  const open = async (viewport: { width: number; height: number }, reducedMotion: 'reduce' | 'no-preference' = 'reduce') => {
    const ctx: BrowserContext = await browser.newContext({ viewport, reducedMotion });
    ctx.setDefaultTimeout(9000);
    // Two calls of Kriya's that this desk's stand-in server has not.
    await ctx.route('**/api/voice/status', (r) => r.fulfill({ json: { engine: 'none', asr: false, tts: false } }));
    await ctx.route('**/api/one/clicker', (r) => r.fulfill({ json: {} }));
    const p = await ctx.newPage();
    watch(p, d.base, bad);
    await p.goto(`${d.base}/universe`);
    await p.waitForSelector('.d-ico[data-id="files"]');
    return p;
  };
  const isPhone = (p: Page) => p.viewportSize()!.width < 500;
  const home = async (p: Page) => {
    if (!isPhone(p)) return;
    await p.click('[data-tab-to="desk"]');
    const b = p.locator('.win:not(.off) [data-win="home"]');
    if (await b.count()) await b.click();
  };
  const fromFiles = async (p: Page, place: string, name: string, app: string) => {
    await home(p);
    await p.click('.dock [data-id="files"]');
    const at = p.locator('#win-files .osp-list').getByText(place, { exact: true });
    // On a phone Files is as it was left: the preview, then the folder, then the list.
    for (const b of ['Back to the folder', 'All folders']) if (isPhone(p) && !(await at.isVisible())) await p.locator('#win-files button:visible', { hasText: b }).or(p.locator(`#win-files button[aria-label="${b}"]:visible`)).first().click().catch(() => {});
    await at.click();
    await p.locator(`#win-files .f-it[data-name="${name}"]`).click();
    await p.locator('#win-files').getByRole('button', { name: /^Open in / }).click();
    await p.locator(`#win-${app} header`, { hasText: name }).waitFor();
  };
  const tell = async (p: Page, t: string) => {
    if (isPhone(p)) await p.click('[data-tab-to="kriya"]');
    const at = isPhone(p) ? '#conv .k-ask textarea' : '#kriya > .k-ask textarea';
    await p.fill(at, t);
    await p.press(at, 'Enter');
  };
  const kriya = (p: Page) => p.locator(isPhone(p) ? '#conv' : '#kriya');
  const one = (app: string, label: string, commands: object[]): Script => async (_t, verb) => {
    const o = await verb('app_open', { app });
    if (o.error) return `Not done: ${o.error}`;
    const r = await verb('app_do', { app, rev: o.rev, label, commands });
    return r.error ? `Not done: ${r.error}` : `SAY: ${label}.\n${label}: ${r.check ?? 'done'}`;
  };

  for (const size of [WIDE, PHONE]) {
    test(`${size.width}x${size.height}: from Files into Sheets, Document and Presentation; a typed request changes the open file; one Undo takes it back`, { timeout: 120_000 }, async () => {
      await fresh();
      const p = await open(size);
      const cases = [
        { file: 'sales.csv', app: 'sheet', commands: [{ op: 'set', at: 'A4', value: 'East' }], look: 'A1:C5', has: /East/, bytes: () => fs.readFileSync(path.join(files, 'sales.csv'), 'utf8').includes('East') },
        { file: 'review.docx', app: 'document', commands: [{ op: 'text', at: 'b1', text: 'Quarterly review' }], look: '', has: /Quarterly review/, bytes: null },
        { file: 'talk.pptx', app: 'presentation', commands: [{ op: 'textbox', at: 's1', text: 'Hello shops', x: 60, y: 60, w: 400, h: 60 }], look: 's1', has: /Hello shops/, bytes: null },
      ];
      for (const c of cases) {
        await fromFiles(p, 'Made in the OS view', c.file, c.app);
        const was = fs.readFileSync(path.join(files, c.file));
        d.play(one(c.app, 'Changing it', c.commands));
        await tell(p, `Change ${c.file}`);
        await kriya(p).locator('[data-act="undo"]').waitFor();
        const prompt = d.kriya.turns.at(-1)!.prompt;
        assert.match(prompt, new RegExp(`"file":"${c.file.replace('.', '\\.')}"`), 'Kriya is told what is in front');
        const seen = async () => (await d.kriya.verb('app_look', { app: c.app, what: c.look })) as any;
        assert.match(JSON.stringify(await seen()), c.has, c.app);
        await until(() => !fs.readFileSync(path.join(files, c.file)).equals(was), `${c.file} is saved by itself`);
        if (c.bytes) assert.ok(c.bytes());
        // A press counts once the box has stood still for 0.4 s; it is drawn again when Kriya's words have ended.
        await until(() => kriya(p).locator('.k-below').evaluate((b) => performance.now() - (b as unknown as { changed: number }).changed > 450), 'the box stands still');
        await kriya(p).locator('[data-act="undo"]').click();
        await kriya(p).locator('.k-below', { hasText: /Undone/ }).waitFor();
        assert.doesNotMatch(JSON.stringify(await seen()), c.has, `${c.app}: taken back`);
        if (c.bytes) await until(() => !c.bytes!(), 'and in the file');
      }
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await p.context().close();
    });
  }

  // The apps wrote a change 1.2 s after it: a page closed sooner after Undo left the changed file, and the change was back.
  test('in the desktop app, Cmd+W closes the app in front, as its Close button does; with none open, or a question on the screen, nothing', async () => {
    const ctx = await browser.newContext({ viewport: WIDE });
    await ctx.addInitScript(() => {
      const w = window as any;
      if (w.top === w) w.kriyaUniverse = { onEvent: (f: any) => (w.heard ??= []).push(f), call: async (n: string) => (n === 'info' ? { platform: 'darwin', hold: null, away: null } : undefined) };
    });
    const p = await ctx.newPage();
    await p.goto(`${d.base}/universe`);
    await p.waitForFunction(() => (window as any).heard && document.querySelector('#dock [data-id="sheet"]'));
    const open = (id: string) => p.click(`#dock [data-id="${id}"]`);
    const gone = (id: string) => p.locator(`#win-${id}`).waitFor({ state: 'hidden' });
    const key = () => p.evaluate(() => (window as any).heard.forEach((f: any) => f({ type: 'close-app' })));
    await open('files');
    await open('sheet');
    await p.locator('#win-sheet').waitFor();
    await p.evaluate(() => (document.querySelector('#leaving') as HTMLDialogElement).showModal());
    await key();
    await p.evaluate(() => (document.querySelector('#leaving') as HTMLDialogElement).close());
    assert.equal(await p.locator('#win-sheet').isVisible(), true, 'a question is open');
    await key();
    await gone('sheet');
    await p.locator('#win-files').waitFor();
    await key();
    await gone('files');
    await key();
    assert.equal(await p.locator('#kriya').isVisible(), true);
    await ctx.close();
  });
  test('what is done is in the file: a change by Kriya, Undo, First copy and My version, with the page closed at once', { timeout: 90_000 }, async () => {
    const cases = [
      { file: 'sales.csv', app: 'sheet', commands: [{ op: 'set', at: 'A4', value: 'East' }], look: 'A1:C5', has: /East/ },
      { file: 'review.docx', app: 'document', commands: [{ op: 'text', at: 'b1', text: 'Quarterly review' }], look: '', has: /Quarterly review/ },
      { file: 'talk.pptx', app: 'presentation', commands: [{ op: 'textbox', at: 's1', text: 'Hello shops', x: 60, y: 60, w: 400, h: 60 }], look: 's1', has: /Hello shops/ },
    ];
    await fresh();
    const wrong: string[] = [];
    // The page is gone right after `last`; then the file is opened again: is the change in it?
    const after = async (c: (typeof cases)[number], what: string, want: boolean, last: (p: Page) => Promise<unknown>) => {
      const p = await open(WIDE);
      await fromFiles(p, 'Made in the OS view', c.file, c.app);
      await last(p);
      await p.context().close();
      const q = await open(WIDE);
      await fromFiles(q, 'Made in the OS view', c.file, c.app);
      const there = c.has.test(JSON.stringify(await d.kriya.verb('app_look', { app: c.app, what: c.look })));
      if (there !== want) wrong.push(`${c.app}, ${what}: the change is ${there ? 'still' : 'not'} in the file`);
      await q.context().close();
    };
    const change = async (c: (typeof cases)[number], p: Page) => {
      let ended = false; // the page before this one has left its own Undo on the screen
      d.play(async (t, verb) => {
        const said = await one(c.app, 'Changing it', c.commands)(t, verb);
        ended = true;
        return said;
      });
      await tell(p, `Change ${c.file}`);
      await until(() => ended, 'Kriya changed it');
      await kriya(p).locator('[data-act="undo"]').waitFor();
    };
    for (const c of cases) {
      await after(c, 'after Undo', false, async (p) => {
        await change(c, p);
        await p.waitForTimeout(1600); // the change itself is saved
        await kriya(p).locator('[data-act="undo"]').click();
        await kriya(p).locator('.k-below', { hasText: /Undone/ }).waitFor();
      });
      await after(c, 'after a change by Kriya', true, (p) => change(c, p));
      const bar = (p: Page) => p.frameLocator(`#win-${c.app} iframe`);
      await after(c, 'after First copy', false, async (p) => {
        await bar(p).locator('button', { hasText: 'First copy' }).click();
        await bar(p).getByText('This is the first copy', { exact: false }).waitFor();
      });
      await after(c, 'after My version', true, async (p) => {
        await change(c, p);
        await bar(p).locator('button', { hasText: 'First copy' }).click();
        await bar(p).getByText('This is the first copy', { exact: false }).waitFor();
        await bar(p).locator('button', { hasText: 'My version' }).click();
        await bar(p).getByText('Your version is back').waitFor();
      });
    }
    assert.deepEqual(wrong, []);
  });

  test('a change that could not be written is not told as saved: Kriya hears it, and the other program’s file stays', async () => {
    await fresh();
    const p = await open(WIDE);
    await fromFiles(p, 'Made in the OS view', 'sales.csv', 'sheet');
    let got: any;
    d.play(async (_t, verb) => {
      const o = await verb('app_open', { app: 'sheet' });
      fs.writeFileSync(path.join(files, 'sales.csv'), 'theirs,1\r\n');
      got = await verb('app_do', { app: 'sheet', rev: o.rev, label: 'East', commands: [{ op: 'set', at: 'A4', value: 'East' }] });
      return 'Done.';
    });
    await tell(p, 'Add East');
    await until(() => got, 'Kriya’s step is answered');
    assert.match(got.not_saved, /Sheets: Not saved: another program changed this file/);
    assert.equal(fs.readFileSync(path.join(files, 'sales.csv'), 'utf8'), 'theirs,1\r\n');
    await p.context().close();
    // The server's no is meant here; anything else is left for the last test.
    const no = (x: string) => /\b409\b.*\/api\/universe\/files\/write\?app=sheet/.test(x);
    assert.ok(bad.some(no));
    bad.splice(0, bad.length, ...bad.filter((x) => !no(x)));
  });

  // Kriya's small window stands over the right side: what lies there makes room. Files did not when it came back to the front
  // with nothing else changed: "Open in Sheets" lay under her window.
  for (const size of [WIDE, PHONE]) {
    test(`${size.width}x${size.height}: Files again after a request: the preview's buttons are free, a double click opens the file`, { timeout: 60_000 }, async () => {
      await fresh();
      const p = await open(size, 'no-preference'); // as most people have it: the windows fly in
      await fromFiles(p, 'Made in the OS view', 'sales.csv', 'sheet');
      d.play(async () => 'These are sales by region, for October and November, from the North and the South.');
      await tell(p, 'What is this?');
      await kriya(p).getByText('These are sales by region').first().waitFor();
      await home(p);
      await p.click('.dock [data-id="files"]');
      const it = p.locator('#win-files .f-it[data-name="talk.pptx"]');
      if (isPhone(p)) await p.locator('#win-files button[aria-label="Back to the folder"]').or(p.locator('#win-files button', { hasText: 'Back to the folder' })).first().click(); // as it was left: the preview
      await it.click();
      for (const name of [/^Open in Presentation/, /Download/]) {
        const b = p.locator('#win-files .f-prev').getByRole('button', { name }).or(p.locator('#win-files .f-prev').getByRole('link', { name })).first();
        await b.click({ trial: true }); // fails when anything lies over it
      }
      if (!isPhone(p)) await it.dblclick();
      else await p.locator('#win-files').getByRole('button', { name: /^Open in / }).click();
      await p.locator('#win-presentation header', { hasText: 'talk.pptx' }).waitFor();
      await p.context().close();
    });
  }

  test('a phone that wakes up leaves the desk to the window that has it; only "Use it here" moves it', { timeout: 60_000 }, async () => {
    await fresh();
    const phone = await open(PHONE);
    let asleep = false;
    let wake = () => {};
    await phone.routeWebSocket('**/api/universe/ws**', (ws) => {
      const server = ws.connectToServer();
      server.onMessage((m) => void (asleep || ws.send(m)));
      server.onClose((code, reason) => void (asleep || ws.close({ code, reason })));
      ws.onMessage((m) => void (asleep || server.send(m)));
      wake = () => ((asleep = false), void ws.close({ code: 1001, reason: 'woke up' }));
    });
    const gone = (p: Page) => p.locator('#gone').isVisible();
    await phone.reload(); // the same tab: it keeps the desk
    await phone.waitForSelector('.d-ico[data-id="files"]');
    await until(() => d.universe._test.bridge.open, 'the phone is connected');
    assert.equal(await gone(phone), false);
    asleep = true;
    const laptop = await open(WIDE);
    await laptop.waitForTimeout(400);
    assert.deepEqual([await gone(phone), await gone(laptop)], [false, false], 'the phone has not heard of it');
    wake();
    await until(() => gone(phone), 'the phone says where the OS view is');
    await phone.reload(); // as a browser does with a tab it had put away
    await until(() => gone(phone), 'and says it again');
    await laptop.waitForTimeout(1500);
    assert.equal(await gone(laptop), false, 'nobody pressed anything: the laptop keeps it');
    await phone.click('#gone-here');
    await until(() => gone(laptop), 'a press moves it');
    await phone.waitForSelector('.d-ico[data-id="files"]');
    assert.equal(await gone(phone), false);
    await phone.context().close();
    await laptop.context().close();
  });

  test('Stop: what was finished stays, nothing half done; the person can’t type into the three apps', async () => {
    await fresh();
    const p = await open(WIDE);
    await fromFiles(p, 'Made in the OS view', 'sales.csv', 'sheet');
    let over = false;
    d.play(async (_t, verb) => {
      const o = await verb('app_open', { app: 'sheet' });
      await verb('app_do', { app: 'sheet', rev: o.rev, label: 'First row', commands: [{ op: 'set', at: 'A4', value: 'East' }] });
      await new Promise((r) => setTimeout(r, 6000));
      over = true;
      return 'never';
    });
    await tell(p, 'Add the rows');
    await p.locator('#kriya .k-word', { hasText: 'First row' }).waitFor();
    await p.click('#kriya .k-ask .stop');
    await p.locator('#kriya .k-below', { hasText: 'Stopped' }).waitFor({ timeout: 1500 });
    assert.equal(over, false);
    assert.match(JSON.stringify(await d.kriya.verb('app_look', { app: 'sheet', what: 'A1:C5' })), /East/);
    await p.frameLocator('#win-sheet iframe').locator('.sheet-grid').click({ position: { x: 90, y: 40 } });
    await p.keyboard.type('typed by hand');
    await p.keyboard.press('Enter');
    assert.doesNotMatch(JSON.stringify(await d.kriya.verb('app_look', { app: 'sheet', what: 'A1:C9' })), /typed by hand/);
    await p.context().close();
  });

  test('Show me: a change in an app that is not in front pulls nobody away; one click goes to the changed cell', async () => {
    await fresh();
    const p = await open(WIDE);
    await fromFiles(p, 'Made in the OS view', 'sales.csv', 'sheet');
    assert.match(await p.innerText('#win-sheet .win-top'), /View only\. Tell Kriya what to change\./);
    assert.equal(await p.locator('#win-files .view-only').count(), 0);
    await p.click('.dock [data-id="files"]');
    d.play(one('sheet', 'Far down', [{ op: 'set', at: 'B180', value: 'far' }]));
    await tell(p, 'Put far in B180 of the sheet');
    await p.locator('#kriya [data-act="show"]').waitFor();
    assert.equal(await p.getAttribute('.dock .front', 'data-id'), 'files', 'they stay where they are');
    await p.waitForTimeout(450);
    await p.click('#kriya [data-act="show"]');
    assert.equal(await p.getAttribute('.dock .front', 'data-id'), 'sheet');
    const f = p.frames().find((x) => /frame\.html/.test(x.url()))!;
    await until(() => f.evaluate(() => { const s = document.querySelector('xlsx-editor')!.shadowRoot!.querySelector('.xg-scroller')!; return s.scrollTop > 1500 && s.scrollTop < 179 * 24; }), 'row 180 is on the screen');
    await p.context().close();
  });

  test('a folder linked as Look only: its file opens, nothing in it is changed, on the screen or on the disk', async () => {
    await fresh();
    const p = await open(WIDE);
    await fromFiles(p, 'theirs', 'theirs.csv', 'sheet');
    d.play(one('sheet', 'Adding East', [{ op: 'set', at: 'A4', value: 'East' }]));
    await tell(p, 'Add East');
    await p.locator('#kriya .k-kri', { hasText: /Not done.*Look only/ }).waitFor();
    assert.doesNotMatch(JSON.stringify(await d.kriya.verb('app_look', { app: 'sheet', what: 'A1:C5' })), /East/);
    // The server says no as well, whatever a page sends.
    const file = path.join(look, 'theirs.csv');
    const n = bad.length;
    const r = await p.evaluate(async (f) => {
      const { panelFetch } = await import('/ui/panelauth.js' as any);
      const got = await panelFetch(`/api/universe/files/read?app=sheet&path=${encodeURIComponent(f)}`, { method: 'POST' });
      const { stamp, lookOnly } = JSON.parse(decodeURIComponent(got.headers.get('x-universe-meta')));
      const w = await panelFetch(`/api/universe/files/write?app=sheet&path=${encodeURIComponent(f)}&stamp=${encodeURIComponent(stamp)}`, { method: 'POST', body: 'x' });
      return { lookOnly, status: w.status, ...(await w.json()) };
    }, file);
    bad.splice(n); // refused on purpose
    assert.deepEqual([r.lookOnly, r.status, r.code], [true, 403, 'look_only']);
    assert.equal(fs.readFileSync(file, 'utf8'), CSV);
    await p.context().close();
  });

  test('no error, no failed request, nothing asked for outside', () => assert.deepEqual(bad, []));
});

describe('The OS view in a whole Kriya One', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  const bad: string[] = [];
  before(async () => void (k = await kriyaOne({ testApps: false, prepare: (home) => {
    const f = path.join(home, 'state', 'state.json');
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    s.sessions.master = { ...s.sessions['w-wtax1'] }; // Kriya's own session, to see what is listed to it
    fs.writeFileSync(f, JSON.stringify(s));
  } })));
  after(async () => void (await k?.close()));
  const page = async (at: string) => {
    const p = await k.ctx.newPage();
    watch(p, k.base, bad);
    await p.goto(k.base + at);
    return p;
  };
  const status = async (p: Page, at: string) => p.evaluate(async (u) => (await (await import('/ui/panelauth.js' as any)).panelFetch(u)).status, at);
  const listed = async () => {
    const { sessions } = JSON.parse(fs.readFileSync(path.join(k.home, 'state', 'state.json'), 'utf8'));
    const call = (method: string, id?: number, params: object = {}) => fetch(`${k.base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${sessions.master.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    await call('initialize', 1, { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    return (await call('tools/list', 2)).text();
  };

  test('Classic, by choice: it loads nothing of the OS view but the way in, whose calls Kriya still has', async () => {
    const asked: string[] = [];
    const note = (r: any) => asked.push(new URL(r.url()).pathname);
    k.ctx.on('request', note);
    const p = await page('/');
    await p.waitForSelector('#btn-universe:not([hidden])');
    await p.waitForTimeout(800);
    k.ctx.off('request', note);
    assert.deepEqual(asked.filter((x) => x.includes('universe') && x !== '/ui/app/universe.js'), []);
    await p.close();
  });

  test('what is chosen in its Settings is there again after a restart; Classic and back with the same conversation', { timeout: 90_000 }, async () => {
    assert.match(await listed(), /app_open/);
    let p = await page('/universe');
    await p.click('#set');
    await p.click('#win-settings a[data-nav="os-view"]');
    const row = (n: string) => p.locator(`#win-settings [data-row="${n}"]`);
    const on = (n: string) => row(n).locator('[aria-pressed="true"]').textContent();
    assert.deepEqual([await on('Kriya’s window'), await on('Way to talk'), await on('Wallpaper')], ['Small window', 'Hold to talk', 'First light']);
    for (const [n, v] of [['Kriya’s window', 'Left'], ['Way to talk', 'Press to start and end'], ['Wallpaper', 'Cut paper']] as const) {
      const saved = p.waitForResponse((r) => r.url().endsWith('/api/os/desk/layout'));
      await row(n).getByRole('button', { name: v, exact: true }).click();
      assert.equal((await saved).status(), 200);
      assert.equal(await on(n), v);
    }
    // Changed at its own place, Settings shows it too.
    await p.click('#kriya button[data-form="right"]');
    assert.equal(await on('Kriya’s window'), 'Right');
    await p.waitForTimeout(600);
    await p.close();
    await k.restart();
    await k.ctx.clearCookies({ name: 'none' });
    p = await page('/universe');
    await p.evaluate(() => localStorage.clear()); // it is Kriya that keeps it, not this browser
    await p.reload();
    await p.waitForSelector('#kriya [data-form="right"][aria-pressed="true"]');
    await p.click('#kriya .k-gear');
    await p.waitForSelector('.kw-pop [data-way="press"][aria-checked="true"]');
    await p.keyboard.press('Escape');
    assert.equal(await p.getAttribute('#area', 'data-scene'), 'paper');
    await p.fill('#kriya > .k-ask textarea', 'Hello from the desktop');
    await p.press('#kriya > .k-ask textarea', 'Enter');
    await p.locator('#kriya .k-you', { hasText: 'Hello from the desktop' }).waitFor();
    await p.click('#back');
    // No engine here: the request still waits for its answer, so leaving is asked about.
    if (await p.locator('#leaving').isVisible()) await p.click('#leave-go');
    await p.waitForURL(`${k.base}/`);
    await p.locator('#chat, .chat, main').getByText('Hello from the desktop').first().waitFor();
    await p.click('#btn-universe');
    await p.locator('#kriya .k-you', { hasText: 'Hello from the desktop' }).waitFor();
    await p.close();
    assert.deepEqual([k.errors, bad], [[], []]);
  });

  // Settings' own code took the OS view for a page without its key and loaded it again after 3 s: the window was gone.
  test('Settings stays open: opening it never loads the page again', { timeout: 60_000 }, async () => {
    const p = await page('/universe');
    await p.waitForSelector('.dock [data-id="settings"]');
    await p.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 });
    await p.evaluate(() => (sessionStorage.clear(), ((window as any).same = true)));
    await p.click('.dock [data-id="settings"]');
    await p.locator('#win-settings #app[data-page]').waitFor();
    await p.waitForTimeout(4000); // the reload came after 3 s
    assert.equal(await p.evaluate(() => (window as any).same), true, 'the same page still');
    assert.equal(await p.locator('#win-settings').isVisible(), true);
    await p.close();
  });
});
