import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';
import { fakeDesk } from './universe-fake.ts';

// Files in the OS view under a real mouse: the first press of a double-click opens the preview and the files move, yet the
// file that got it is the one that opens (web/universe/panels/files.js). Every press is made at one fixed point of the screen.
const APPS = path.resolve(import.meta.dirname, '..', 'web', 'universe', 'apps');
const NAMES = ['a budget.csv', 'b costs.csv', 'c letter.docx', 'd plan.csv', 'e review.pptx', 'f sales.csv', 'g terms.docx', 'h trips.csv'];
const APP = { csv: 'sheet', docx: 'document', pptx: 'presentation' } as Record<string, string>;
const appOf = (name: string) => APP[name.split('.').at(-1)!];
const GAPS = [0, 90, 180, 300]; // ms from the first press to the second

describe('Files: a double-click', () => {
  let d: Awaited<ReturnType<typeof fakeDesk>>;
  let browser: Browser;
  const bad: string[] = [];
  before(async () => {
    d = await fakeDesk(async () => 'Done.');
    const files = path.join(d.home, 'universe', 'files');
    const load = (f: string) => import(pathToFileURL(path.join(APPS, f)).href) as Promise<any>;
    const bytes: Record<string, any> = { csv: 'a,b\n1,2\n', docx: (await load('document/blank.js')).blankDocx(), pptx: (await load('presentation/blank.js')).blankPptx() };
    fs.mkdirSync(path.join(files, 'folder', 'deeper'), { recursive: true });
    for (const n of NAMES) fs.writeFileSync(path.join(files, n), bytes[n.split('.').at(-1)!]);
    for (const n of ['in 1.csv', 'in 2.csv']) fs.writeFileSync(path.join(files, 'folder', n), 'a\n1\n');
    fs.writeFileSync(path.join(files, 'z note.txt'), 'A note.');
    browser = await launchChromium();
  });
  after(async () => {
    await browser?.close().catch(() => {});
    await d?.close();
  });

  const F = '#win-files';
  const item = (p: Page, name: string) => p.locator(`${F} .f-it[data-name="${name}"]`);
  const chosen = (p: Page) => p.locator(`${F} .f-it[aria-pressed="true"]`).evaluateAll((l) => l.map((x) => (x as HTMLElement).dataset.name));
  async function open(o: { width?: number; height?: number; fill?: boolean; list?: boolean; touch?: boolean } = {}) {
    const ctx = await browser.newContext({ viewport: { width: o.width ?? 1440, height: o.height ?? 900 }, reducedMotion: 'reduce', hasTouch: !!o.touch });
    ctx.setDefaultTimeout(8000);
    await ctx.route('**/api/voice/status', (r) => r.fulfill({ json: { engine: 'none', asr: false, tts: false } }));
    await ctx.route('**/api/one/clicker', (r) => r.fulfill({ json: {} }));
    const p = await ctx.newPage();
    p.on('pageerror', (e) => bad.push(e.message));
    await p.goto(`${d.base}/universe`);
    await p.waitForSelector('.d-ico[data-id="files"]');
    await p.click('.dock [data-id="files"]');
    await p.locator(`${F} .osp-list`).getByText('Made in the OS view', { exact: true }).click();
    await item(p, NAMES[0]).waitFor();
    const fills = async () => /back to its own size/.test((await p.getAttribute(`${F} [data-win="fill"]`, 'aria-label'))!);
    if (o.fill !== undefined && (await fills()) !== o.fill) await p.click(`${F} [data-win="fill"]`);
    if (o.fill !== undefined) assert.equal(await fills(), o.fill);
    await p.click(`${F} .osp-seg [aria-label="${o.list ? 'List' : 'Tiles'}"]`);
    return p;
  }
  /** Every app window but Files is closed, no file is chosen and no preview shows. */
  async function fresh(p: Page) {
    for (const app of Object.values(APP)) if (await p.locator(`#win-${app}`).isVisible()) await p.click(`#win-${app} [data-win="close"]`);
    await p.click('.dock [data-id="files"]');
    for (const up = p.locator(`${F} [aria-label^="Up to"]`); await up.count(); await p.waitForTimeout(150)) await up.click(); // a press that went wrong led into a folder
    if (await p.locator(`${F} .f-prev`).isVisible()) await p.locator(`${F} .f-prev .shut`).click();
    assert.deepEqual(await chosen(p), []);
  }
  const at = async (p: Page, name: string) => {
    const b = (await item(p, name).boundingBox())!;
    return [b.x + b.width / 2, b.y + b.height / 2] as const;
  };
  /** Two presses the browser counts as one double-click, `gap` ms apart, the pointer still. */
  async function twice(p: Page, [x, y]: readonly [number, number], gap: number) {
    await p.mouse.move(x, y);
    for (const clickCount of [1, 2]) {
      await p.mouse.down({ clickCount });
      await p.mouse.up({ clickCount });
      if (clickCount === 1 && gap) await p.waitForTimeout(gap);
    }
  }
  /** Which files stand open in an app's window: "app: name". */
  const opened = (p: Page) => p.evaluate(([apps, names]) => apps.flatMap((a) => {
    const w = document.querySelector<HTMLElement>(`#win-${a}`);
    if (!w?.getClientRects().length) return [];
    return [`${a}: ${names.find((n) => w.querySelector('header')!.textContent!.includes(n)) ?? ''}`];
  }), [Object.values(APP), [...NAMES, 'in 1.csv', 'in 2.csv']] as const);
  async function result(p: Page) {
    for (const end = Date.now() + 2500; Date.now() < end; await p.waitForTimeout(40)) {
      const o = await opened(p);
      if (o.length && o.every((x) => !x.endsWith(': '))) return o;
    }
    return opened(p);
  }

  for (const [width, height, fill] of [[1440, 900, false], [1440, 900, true], [1920, 1080, false], [1920, 1080, true]] as const) {
    for (const list of [false, true]) {
      test(`${width}x${height}, ${fill ? 'filled' : 'its own size'}, ${list ? 'list' : 'tiles'}: each of 8 files opens itself, 8 of 8`, { timeout: 180_000 }, async () => {
        const p = await open({ width, height, fill, list });
        const all: string[] = [];
        for (const before of [false, true]) {
          const wrong: string[] = [];
          for (const [i, name] of NAMES.entries()) {
            await fresh(p);
            if (before) await item(p, NAMES[(i + 3) % 8]).click(), await p.waitForTimeout(600);
            await twice(p, await at(p, name), GAPS[i % GAPS.length]);
            const got = await result(p);
            if (got.join() !== `${appOf(name)}: ${name}`) wrong.push(`${name} → ${got.join() || 'nothing'}`);
          }
          console.log(`${width}x${height} ${fill ? 'filled' : 'own'} ${list ? 'list' : 'tiles'}, ${before ? 'another chosen' : 'none chosen'}: ${8 - wrong.length} of 8`);
          all.push(...wrong);
        }
        assert.deepEqual(all, []);
        await p.context().close();
      });
    }
  }

  test('one click chooses at once and shows the preview; two files clicked, slowly or very quickly, open nothing', async () => {
    const p = await open({ fill: false });
    await fresh(p);
    await p.mouse.click(...(await at(p, NAMES[1])));
    assert.deepEqual(await chosen(p), [NAMES[1]]);
    assert.equal(await p.locator(`${F} .f-prev h3`).innerText(), NAMES[1]);
    await p.waitForTimeout(700);
    await p.mouse.click(...(await at(p, NAMES[4])));
    assert.deepEqual(await chosen(p), [NAMES[4]]);
    await p.waitForTimeout(700);
    assert.deepEqual(await opened(p), []);
    // Quickly: another place, so not a double-click for the browser; whatever lies there by then may be chosen, not opened.
    await fresh(p);
    const [a, b] = [await at(p, NAMES[0]), await at(p, NAMES[1])];
    await p.mouse.click(...a);
    await p.mouse.click(...b);
    await p.waitForTimeout(900);
    assert.deepEqual(await opened(p), []);
    // Then a double-click still opens its own file.
    await twice(p, await at(p, NAMES[5]), 90);
    assert.deepEqual(await result(p), [`sheet: ${NAMES[5]}`]);
    await p.context().close();
  });

  test('a file no app opens stays the chosen one; a folder opens once and nothing in it; a found file opens itself', async () => {
    const p = await open({ fill: false });
    await fresh(p);
    await twice(p, await at(p, 'z note.txt'), 180);
    await p.waitForTimeout(500);
    assert.deepEqual(await chosen(p), ['z note.txt']);
    assert.deepEqual(await opened(p), []);
    await fresh(p);
    await twice(p, await at(p, 'folder'), 300);
    await item(p, 'in 1.csv').waitFor();
    await p.waitForTimeout(500);
    assert.deepEqual(await p.locator(`${F} .crumbs h2`).allInnerTexts(), ['folder']);
    assert.deepEqual([await chosen(p), await opened(p)], [[], []]);
    await p.click(`${F} [aria-label^="Up to"]`);
    await item(p, NAMES[0]).waitFor();
    await p.fill(`${F} .osp-find`, 'in 2');
    await p.locator(`${F} .osp-quiet`, { hasText: '1 found' }).waitFor();
    await twice(p, await at(p, 'in 2.csv'), 180);
    assert.deepEqual(await result(p), ['sheet: in 2.csv']);
    await p.context().close();
  });

  test('the keyboard and a finger as before: Enter and a tap choose, arrow keys move', async () => {
    const p = await open({ fill: false, touch: true });
    await fresh(p);
    await item(p, NAMES[0]).focus();
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('Enter');
    assert.deepEqual(await chosen(p), [NAMES[1]]);
    await p.keyboard.press('Enter'); // the same file again
    assert.deepEqual([await chosen(p), await opened(p)], [[NAMES[1]], []]);
    await fresh(p);
    await p.touchscreen.tap(...(await at(p, NAMES[2])));
    assert.deepEqual(await chosen(p), [NAMES[2]]);
    await p.locator(`${F} .f-prev .btn.go`).tap();
    assert.deepEqual(await result(p), [`document: ${NAMES[2]}`]);
    await p.context().close();
    const m = await open({ width: 390, height: 844, touch: true }).catch((e) => e as Error);
    assert.ok(!(m instanceof Error), String(m));
    await m.touchscreen.tap(...(await at(m, NAMES[3])));
    await m.locator(`${F} .f-prev h3`, { hasText: NAMES[3] }).waitFor();
    await m.waitForTimeout(600);
    assert.deepEqual(await opened(m), []);
    await m.context().close();
    assert.deepEqual(bad, []);
  });
});
