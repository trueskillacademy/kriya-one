import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { tmpDir } from './harness.ts';
import { kriyaOne } from './universe-one.ts';

// VS Code in the OS view (web/universe/panels/tool.js, server/vscode.ts): its window opens the folder and file Kriya was
// asked for, whatever state the window is in. With a stand-in for code-server (fixtures/fake-code-server); with a real one
// when KRIYA_TEST_CODE_SERVER is its release, prepared as for vscode-browser. Screenshots to $SCREENSHOT_DIR when set.

const REAL = process.env.KRIYA_TEST_CODE_SERVER ?? '';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const ROOT = fs.realpathSync(tmpDir('osview-vscode-'));
const SHARED = path.join(ROOT, 'shared');
const [ONE, TWO] = ['one', 'two'].map((n) => path.join(SHARED, n)) as [string, string];
const HELLO = path.join(ONE, 'hello.py');
const OTHER = path.join(TWO, 'other.py');
const WIN = '#win-tool-vscode';
const FRAME = `${WIN} iframe.tool-frame`;

describe('VS Code in the OS view', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let pages: Page[] = [];

  before(async () => {
    for (const [f, t] of [[HELLO, "print('hello')\nprint('again')\n"], [OTHER, "print('other')\n"]] as const) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, t);
    }
    fs.mkdirSync(path.join(ROOT, 'home'));
    Object.assign(process.env, {
      KRIYA_CODE_SERVER_DIR: REAL || path.join(import.meta.dirname, 'fixtures', 'fake-code-server'), KRIYA_VSCODE_DATA: path.join(ROOT, 'data'),
      UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, UPA_VSCODE_WAIT_MS: REAL ? '15000' : '5000', HOME: path.join(ROOT, 'home'),
    });
    // No engine runs: Kriya's own session is only its token, for the calls below.
    k = await kriyaOne({ tools: 'vscode', testApps: false, prepare: (home) => {
      const f = path.join(home, 'state', 'state.json');
      const s = JSON.parse(fs.readFileSync(f, 'utf8'));
      s.sessions.master = { sessionId: '00000000-0000-4000-8000-000000000001', token: 'replaced-at-start', configHash: null, turn: null };
      fs.writeFileSync(f, JSON.stringify(s));
    } });
  });
  after(async () => void (await k?.close()));
  // Each test starts as a new Kriya does: VS Code is not on the canvas and no page is open.
  beforeEach(async () => {
    await Promise.all(pages.map((p) => p.close()));
    pages = [];
    for (const i of (await k.master('canvas_list', {})).items) if (i.tool === 'vscode') await k.master('canvas_close', { item_id: i.id });
  });

  const open = async (at: string, first?: (p: Page) => Promise<unknown>) => {
    const p = await k.ctx.newPage();
    pages.push(p);
    p.on('pageerror', (e) => k.errors.push(e.message));
    await first?.(p);
    await p.goto(k.base + at);
    await p.waitForSelector(at === '/' ? '#btn-more' : '#kriya textarea');
    return p;
  };
  const desk = (first?: (p: Page) => Promise<unknown>) => open('/universe', first);
  const within = (p: Page, sel = FRAME) => p.frameLocator(sel);
  /** The window opened by the person: there is no item yet, so no folder. */
  const windowOf = async (p: Page) => {
    await k.master('app_show', { app: 'tool', tab: 'vscode' });
    await within(p).locator('.monaco-workbench').waitFor({ timeout: 60_000 });
  };
  /** The file is on screen in that frame, and the assistant was told so. */
  const shows = async (p: Page, r: any, file: string, line: number, sel = FRAME) => {
    assert.equal(r.delivery, 'done', JSON.stringify(r));
    const f = within(p, sel);
    if (!REAL) return void (await f.locator('#open', { hasText: `${file}:${line}` }).waitFor());
    await f.locator('.tab.active', { hasText: path.basename(file) }).waitFor();
    await f.locator('.statusbar', { hasText: `Ln ${line}` }).waitFor();
  };
  const GONE = 300; // its connections end a few milliseconds after a page does
  const shut = async (p: Page) => {
    await p.click(`${WIN} [data-win="close"]`);
    await p.waitForSelector(FRAME, { state: 'detached' });
    await p.waitForTimeout(GONE);
  };
  const shot = async (p: Page, name: string) => {
    if (!SHOTS) return;
    if (REAL) await p.waitForTimeout(1200);
    await p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };

  test('(a) the window is open and has no folder: code_open gives it the folder and the file', async () => {
    const p = await desk();
    await windowOf(p);
    await shows(p, await k.master('code_open', { folder: ONE, file: HELLO, line: 2 }), HELLO, 2);
    await shot(p, 'osview-open');
  });

  test('(b) the canvas port answers late: the window moves there by itself', async () => {
    let late = true;
    const p = await desk((x) => x.route('**/_upa/hello', (r) => (late ? r.abort() : r.continue())));
    await k.master('app_show', { app: 'tool', tab: 'vscode' });
    await within(p).locator('#kriya-vscode-needs-canvas-origin').waitFor();
    const says = await within(p).locator('main').innerText();
    assert.match(says, /opens here by itself/);
    assert.doesNotMatch(says, /press Reload above/, 'this window has no Reload');
    await shot(p, 'osview-late-port');
    late = false;
    await within(p).locator('.monaco-workbench').waitFor({ timeout: 40_000 });
    await shows(p, await k.master('code_open', { folder: ONE, file: HELLO, line: 2 }), HELLO, 2);
  });

  test('(c) VS Code is Kriya’s focused item but its window was closed: it opens again', async () => {
    const p = await desk();
    await shows(p, await k.master('code_open', { folder: ONE, file: HELLO, line: 2 }), HELLO, 2);
    await shut(p);
    await shows(p, await k.master('code_open', { folder: ONE, file: HELLO, line: 1 }), HELLO, 1);
  });

  test('(d) another folder while the window is open: it changes over', async () => {
    const p = await desk();
    await shows(p, await k.master('code_open', { folder: ONE, file: HELLO, line: 2 }), HELLO, 2);
    await shows(p, await k.master('code_open', { folder: TWO, file: OTHER, line: 1 }), OTHER, 1);
    assert.equal(await p.locator(FRAME).count(), 1);
    await shot(p, 'osview-other-folder');
  });

  test('(d) what was typed just before another folder comes is not lost, and Kriya is told of what is not saved', async () => {
    const p = await desk();
    await shows(p, await k.master('code_open', { folder: ONE, file: HELLO, line: 1 }), HELLO, 1);
    if (!REAL) await within(p).locator('#typed').fill('typed');
    else {
      await within(p).locator('.view-lines').first().click();
      await p.keyboard.press('Control+Home');
      await p.keyboard.type('# typed ');
    }
    const r = await k.master('code_open', { folder: TWO, file: OTHER, line: 1 });
    await shows(p, r, OTHER, 1);
    if (!REAL) return assert.deepEqual([r.unsaved, /shows them again/.test(r.unsaved_note)], [[HELLO], true]);
    // VS Code's own auto save is on by default: the file has it, so there is nothing to tell.
    assert.match(fs.readFileSync(HELLO, 'utf8'), /^# typed /);
    assert.equal(r.unsaved, undefined);
  });

  test('code_run and code_focus open the closed window again, and the answer is that of the VS Code on screen', async () => {
    const p = await desk();
    await shows(p, await k.master('code_open', { folder: ONE, file: HELLO, line: 2 }), HELLO, 2);
    await shut(p);
    const r = await k.master('code_run', { command: 'workbench.action.files.save' });
    assert.ok(!r.error && !r.delivery, JSON.stringify(r));
    await p.waitForSelector(FRAME);
    await shut(p);
    const f = await k.master('code_focus', {});
    assert.deepEqual([f.on_screen, f.shown], [true, 'VS Code is in front on the canvas']);
    await within(p).locator('.monaco-workbench').waitFor();
  });

  test('what Kriya is told is what is on the screen: code_state, code_focus, code_open, canvas_check, app_show', async () => {
    const p = await desk();
    const { item_id } = await k.master('code_open', { folder: ONE, file: HELLO, line: 2 });
    const ok = await k.master('canvas_check', { item_id });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.match(ok.text, new RegExp(`on screen with ${ONE} open`));
    assert.match(ok.note, /no screenshot/);
    assert.equal((await k.master('code_state', {})).running, true, 'the check left no window that takes its commands');
    // Its window closed.
    await shut(p);
    const st = await k.master('code_state', {});
    assert.equal(st.running, false, JSON.stringify(st));
    assert.match(st.note, /no open Kriya page has VS Code on screen/);
    const no = await k.master('canvas_check', { item_id });
    assert.equal(no.ok, false);
    assert.match(no.problem, /no open Kriya page has VS Code on screen: code_focus shows it/);
    // app_show: a tool by its slug or its name; anything else is refused with what there is.
    for (const tab of ['nothing-like-it', undefined]) assert.match((await k.master('app_show', { app: 'tool', ...(tab ? { tab } : {}) })).error, /no installed tool.*vscode/s);
    assert.deepEqual(await k.master('app_show', { app: 'tool', tab: 'VS Code' }), { ok: true });
    await within(p).locator('.monaco-workbench').waitFor();
    // Nobody has Kriya open.
    await p.close();
    await new Promise((r) => setTimeout(r, GONE));
    for (const f of [await k.master('code_focus', {}), await k.master('code_open', { folder: TWO })]) {
      assert.equal(f.on_screen, false, JSON.stringify(f));
      assert.match(f.shown, /not on screen yet/);
    }
  });

  test('Classic opens the file, and another folder, as before', async () => {
    const p = await open('/');
    await shows(p, await k.master('code_open', { folder: ONE, file: HELLO, line: 2 }), HELLO, 2, 'iframe.frame:not([aria-hidden])');
    await shows(p, await k.master('code_open', { folder: TWO, file: OTHER, line: 1 }), OTHER, 1, 'iframe.frame:not([aria-hidden])');
  });

  test('no errors in the page', () => assert.deepEqual(k.errors, []));
});
