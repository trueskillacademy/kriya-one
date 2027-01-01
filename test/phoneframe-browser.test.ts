import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { kriyaOne } from './universe-one.ts';

// The Phone in the OS view (PHONEFRAME1): only a thin edge with the phone's live picture in it, and a strip beside it with every
// button. In a whole throwaway Kriya One with a stand-in phone (tools/android-device/test/standin.mjs). SHOTS=<folder>: pictures.

const { standIn } = await import('../tools/android-device/test/standin.mjs' as any);
const W = '#win-tool-android-device';
const { EDGE } = await import('../web/universe/winrect.js' as any);
const shots = process.env.SHOTS;

describe('The phone in the OS view', { skip: needsChromium }, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let phone: any;
  const state = tmpDir('phoneframe-state');
  const was = { ...process.env };
  before(async () => {
    phone = await standIn({ state });
    Object.assign(process.env, phone.env);
    k = await kriyaOne({
      tools: 'android-device', engine: true,
      prepare: (home) => {
        phone.prepare(home);
        // An app somebody made, which says the same of itself.
        const at = path.join(home, 'tools', 'calculator');
        fs.cpSync(path.join(import.meta.dirname, 'fixtures', 'calculator'), at, { recursive: true });
        const m = JSON.parse(fs.readFileSync(path.join(at, 'manifest.json'), 'utf8'));
        fs.writeFileSync(path.join(at, 'manifest.json'), JSON.stringify({ ...m, window: { width: 360, height: 560, frame: 'thin' } }));
      },
    });
  });
  after(async () => {
    await k?.close();
    await phone?.close();
    for (const x of Object.keys(phone?.env ?? {})) if (was[x] === undefined) delete process.env[x];
  });
  afterEach(async () => {
    await Promise.all(k.ctx.pages().map((p) => p.close()));
    phone.turn(false);
    fs.rmSync(path.join(state, 'control.json'), { force: true });
    await k.master('app_window', { app: 'android-device', own: true });
  });

  const until = async (f: () => unknown, what: string, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await f()) return;
    assert.fail(`never: ${what}`);
  };
  const box = async (p: Page, sel = W) => (await p.locator(sel).boundingBox())!;
  const app = (p: Page) => p.frameLocator(`${W} iframe`);
  const stats = (p: Page) => app(p).locator('body').evaluate(() => (window as any).__stats());
  const open = async (size = { width: 1440, height: 900 }, picture = true) => {
    const p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(String(e)));
    await p.setViewportSize(size);
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('.wg');
    await p.locator('.d-ico[data-id="tool:android-device"], #dock [data-id="tool:android-device"]').first().click();
    await p.waitForSelector(`${W}:not(.off)`);
    if (picture) await until(async () => (await stats(p).catch(() => null))?.decoded > 3, 'a picture');
    return p;
  };
  const ratio = (b: { width: number; height: number }) => (b.width - 2 * EDGE) / (b.height - 2 * EDGE);
  const shaped = (b: { width: number; height: number }, w: number, h: number) => assert.ok(Math.abs((b.width - 2 * EDGE) - (b.height - 2 * EDGE) * (w / h)) <= 1.5, `${JSON.stringify(b)} is ${ratio(b)}, not ${w}:${h}`);
  const drag = async (p: Page, x: number, y: number, dx: number, dy: number) => {
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.waitForTimeout(30);
    await p.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
    await p.mouse.move(x + dx, y + dy, { steps: 4 });
    await p.mouse.up();
  };
  const seen = (p: Page) => p.locator(`${W} .win-top`).evaluate((x) => getComputedStyle(x).opacity === '1');
  const away = async (p: Page) => (await p.mouse.move(600, 5), until(async () => !(await seen(p)), 'the strip went away'));
  const btn = (p: Page, name: string | RegExp) => p.locator(`${W} .win-top`).getByRole('button', { name });
  const who = (p: Page) => p.locator(`${W} .thin-who button`);
  const more = async (p: Page, item: string | RegExp) => (await p.locator(`${W} [data-win="menu"]`).click(), p.locator('.os-menu').getByText(item, { exact: typeof item === 'string' }).first().click());
  const sent = () => Buffer.concat(phone.adbd.controls);

  test('only the picture inside a thin edge: no title bar, no toolbar, no page around it; the strip hides and comes', async () => {
    const p = await open();
    await until(async () => Math.abs(ratio(await box(p)) - 270 / 480) < 0.01, 'the picture’s own proportions');
    const [b, c] = [await box(p), (await app(p).locator('#screen').boundingBox())!];
    shaped(b, 270, 480);
    assert.ok(Math.abs(c.x - b.x - EDGE) <= 1 && Math.abs(c.y - b.y - EDGE) <= 1 && Math.abs(c.width - b.width + 2 * EDGE) <= 1.5 && Math.abs(c.height - b.height + 2 * EDGE) <= 1.5, JSON.stringify([b, c]));
    for (const x of ['.bar', '.keys', '.status']) assert.equal(await app(p).locator(x).isVisible(), false, x);
    await away(p);
    await p.mouse.move(b.x + 2, b.y + 200);
    await until(() => seen(p), 'the strip');
    const s = await box(p, `${W} .win-top`);
    assert.ok(s.x >= b.x + b.width, 'beside it, over nothing');
    await p.mouse.move(b.x + 100, b.y + 200);
    await until(async () => !(await seen(p)), 'gone while one only looks', 6000);
    assert.deepEqual(k.errors, []);
  });

  test('moved by its edge, pulled at every corner, by the keys; proportions stay, it stays on the screen and is kept', async () => {
    let p = await open();
    await until(async () => Math.abs(ratio(await box(p)) - 270 / 480) < 0.01, 'its proportions');
    let b = await box(p);
    await drag(p, b.x + 2, b.y + 300, -200, 0);
    assert.equal(Math.round((await box(p)).x), Math.round(b.x - 200));
    await drag(p, b.x - 198, b.y + 300, -3000, 3000);
    const a = await box(p, '#wins');
    b = await box(p);
    assert.ok(b.x >= a.x && b.y + b.height <= a.y + a.height, 'not off the screen');
    await drag(p, b.x + b.width - 2, b.y + 300, 500, 0);
    for (const [how, dx, dy] of [['se', -60, -60], ['nw', 30, 60], ['ne', -20, 30], ['sw', -30, 40]] as const) {
      b = await box(p);
      const [x, y] = [how.includes('w') ? b.x + 4 : b.x + b.width - 4, how.includes('n') ? b.y + 10 : b.y + b.height - 10];
      await drag(p, x, y, dx, dy);
      const n = await box(p);
      shaped(n, 270, 480);
      assert.notEqual(Math.round(n.height), Math.round(b.height), how);
      assert.ok(Math.abs(how.includes('w') ? n.x + n.width - b.x - b.width : n.x - b.x) <= 1, `${how}: the other side stays`);
    }
    b = await box(p);
    await p.locator(`${W} .rs-se`).focus();
    await p.keyboard.press('ArrowUp');
    assert.equal(Math.round((await box(p)).height), Math.round(b.height) - 20);
    shaped(await box(p), 270, 480);
    for (let n = 0; n < 14; n++) await p.keyboard.press('ArrowUp');
    assert.ok((await box(p)).width < 280, 'as small as no other window');
    await p.waitForTimeout(700);
    b = await box(p);
    await p.close();
    p = await open();
    await until(async () => Math.abs((await box(p)).height - b.height) <= 1 && Math.abs((await box(p)).x - b.x) <= 1, 'its size and place again');
  });

  test('the phone turns: the window turns round its middle, and back', async () => {
    const p = await open();
    await until(async () => Math.abs(ratio(await box(p)) - 270 / 480) < 0.01, 'upright');
    const b = await box(p);
    phone.turn(true);
    await until(async () => (await box(p)).width > (await box(p)).height, 'sideways');
    const n = await box(p);
    shaped(n, 480, 270);
    const c = (await app(p).locator('#screen').boundingBox())!;
    assert.ok(Math.abs(c.width - n.width + 2 * EDGE) <= 1.5 && Math.abs(c.height - n.height + 2 * EDGE) <= 1.5);
    assert.ok(Math.abs(n.x + n.width / 2 - b.x - b.width / 2) <= 2);
    await p.mouse.move(n.x + 2, n.y + 80);
    await until(() => seen(p), 'the strip');
    const s = await box(p, `${W} .win-top`);
    assert.ok(s.width > s.height && s.y >= n.y + n.height, `under it: ${JSON.stringify([s, n])}`);
    phone.turn(false);
    await until(async () => (await box(p)).height === b.height, 'upright again');
  });

  test('every control by mouse: Android’s buttons, take control and back, sound and volume, grounding; then minimise and close', async () => {
    const p = await open();
    const b = await box(p);
    const near = () => p.mouse.move(b.x + 2, b.y + 200);
    await near();
    phone.adbd.controls.length = 0;
    for (const name of ['Back', 'Home', 'Recent apps']) await btn(p, name).click();
    await until(() => sent().filter((x: number) => x === 0).length && sent().length >= 14 * 6, 'six key events');
    await app(p).locator('#screen').click({ position: { x: 100, y: 200 } });
    await p.waitForTimeout(200);
    assert.ok(sent().length < 14 * 6 + 20, 'only watching: a tap is not sent');
    assert.equal(await app(p).locator('#note').isVisible(), true, 'and it says so');
    await near();
    assert.equal(await who(p).textContent(), 'Take control');
    await who(p).click();
    await until(async () => (await stats(p)).ctl === true, 'control');
    await until(() => p.locator(`${W}[data-who="mine"]`).count(), 'and it says so');
    phone.adbd.controls.length = 0;
    await p.keyboard.press('h');
    await until(() => sent().includes(Buffer.from([1, 0, 0, 0, 1, 0x68])), 'typing goes to the phone at once');
    await app(p).locator('#screen').click({ position: { x: 100, y: 200 } });
    await until(() => sent().length > 60, 'taps too');
    await near();
    assert.equal(await who(p).textContent(), 'Hand back');
    await who(p).click();
    await until(async () => (await stats(p)).ctl === false, 'handed back');
    await near();
    assert.equal(await btn(p, 'Volume').getAttribute('aria-disabled'), 'true', 'no sound, nothing to set');
    await btn(p, 'Play the phone’s sound here').click();
    await p.locator(`${W} [data-id="volume"]:not([aria-disabled])`).click();
    await p.locator(`${W} .thin-fly input`).fill('30');
    await until(() => app(p).locator('#vol').evaluate((x: any) => x.value === '30'), 'the volume');
    await p.keyboard.press('Escape');
    await near();
    await btn(p, 'Play the phone’s sound here').click();
    await until(() => p.locator(`${W} [data-id="sound"][aria-pressed="false"]`).count(), 'sound off');
    await until(async () => !(await app(p).locator('#over').isVisible()) && /fps/.test(await app(p).locator('#stats').textContent() ?? ''), 'live again after the sound');
    const ids = await app(p).locator('#ground option').evaluateAll((l) => l.map((x: any) => x.value));
    await near();
    await p.locator(`${W} [data-win="menu"]`).click();
    assert.match(await p.locator('.os-menu button').first().textContent() ?? '', /Android phone · 270 × 480 · \d+ fps/);
    assert.equal(await p.locator('.os-menu').getByText(/Kriya finds things with/).count(), ids.length, 'every way of grounding');
    await p.locator('.os-menu').getByText(/Kriya finds things with/).last().click();
    await until(() => app(p).locator('#ground').evaluate((x: any, id) => x.value === id, ids.at(-1)), 'chosen');
    await near();
    await p.locator(`${W} [data-win="menu"]`).click();
    for (const t of ['Move with the arrow keys', 'Size with the arrow keys', 'Review', 'Put behind other windows', 'Minimise', 'Close']) assert.ok(await p.locator('.os-menu').getByText(t, { exact: true }).count(), t);
    await p.keyboard.press('Escape');
    await near();
    await more(p, 'Minimise');
    await p.waitForSelector(`${W}.off`, { state: 'attached' });
    await p.locator('#dock [data-id="tool:android-device"]').click();
    await near();
    await btn(p, /^Close/).click();
    await p.waitForSelector(W, { state: 'detached' });
    assert.deepEqual(k.errors, []);
  });

  test('every control by keyboard: F6 to the strip, also while the keys go to the phone; Escape back into the phone', async () => {
    const p = await open();
    await away(p);
    await app(p).locator('#stage').focus();
    await p.keyboard.press('F6');
    await until(() => seen(p), 'the strip');
    const name = () => p.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
    const names = [await name()];
    for (let n = 0; n < 14 && !/^Close/.test(names.at(-1)!); n++) await p.keyboard.press('Tab'), names.push(await name());
    for (const want of [/^Back$/, /^Home$/, /^Recent apps$/, /sound/, /^Volume$/, /^More$/, /^Close/]) assert.ok(names.some((x) => want.test(x)), `${want} in ${names}`);
    await p.keyboard.press('Home');
    assert.equal(await name(), 'Back', 'the arrows, Home and End go along the strip');
    await p.keyboard.press('ArrowDown');
    assert.equal(await name(), 'Home');
    await p.keyboard.press('End');
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement?.textContent), 'Take control', 'next to it: who has the phone');
    await p.keyboard.press('Enter');
    await until(async () => (await stats(p)).ctl === true, 'control');
    phone.adbd.controls.length = 0;
    await p.keyboard.press('h');
    await until(() => sent().includes(Buffer.from([1, 0, 0, 0, 1, 0x68])), 'the keyboard is the phone’s');
    await p.keyboard.press('F6');
    await until(async () => (await name()) === 'Back', 'and out again');
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => document.activeElement?.tagName), 'IFRAME');
    await who(p).click();
    await until(async () => (await stats(p)).ctl === false, 'handed back');
    await p.keyboard.press('F6');
    await p.locator(`${W} [data-win="close"]`).focus();
    await p.keyboard.press('Enter');
    await p.waitForSelector(W, { state: 'detached' });
  });

  test('moved and sized from the keyboard at its edge, put behind the others, in front again with a press', async () => {
    const p = await open();
    await until(async () => Math.abs(ratio(await box(p)) - 270 / 480) < 0.01, 'its proportions');
    await p.locator('.d-ico[data-id="tool:calculator"]').click({ force: true });
    await p.waitForSelector('#win-tool-calculator.front');
    const b = await box(p);
    await p.locator(`${W} .thin-edge`).focus();
    await p.waitForSelector(`${W}.front`);
    await p.keyboard.press('ArrowLeft');
    assert.equal(Math.round((await box(p)).x), Math.round(b.x - 20));
    await p.keyboard.press('-');
    const n = await box(p);
    assert.ok(n.height < b.height, 'smaller');
    shaped(n, 270, 480);
    await more(p, 'Put behind other windows');
    await p.waitForSelector('#win-tool-calculator.front');
    assert.equal(await p.locator(`${W}:not(.off)`).count(), 1, 'still there');
    const free = await p.evaluate(([W, x, y, w, h]: any) => {
      for (let i = 0; i < h; i += 10) for (const at of [x + 2, x + w - 2]) if (document.elementFromPoint(at, y + i)?.closest('.win')?.matches(W)) return [at, y + i];
      return null;
    }, [W, n.x, n.y, n.width, n.height]);
    assert.ok(free, 'a part of its edge that is seen');
    await p.mouse.click(free[0]!, free[1]!);
    await p.waitForSelector(`${W}.front`);
  });

  test('Kriya drives it: a quiet sign on the edge, which goes again', async () => {
    const p = await open();
    const sign = () => p.locator(`${W}[data-who="kriya"]`).count();
    assert.equal(await sign(), 0);
    await away(p);
    phone.mark({ kind: 'click', text: 'Network', x: 0.4, y: 0.4, box: [0.1, 0.35, 0.8, 0.45], via: 'UI text' });
    await until(sign, 'the sign');
    assert.equal(await p.locator(`${W} .thin-who`).innerText(), 'Kriya is using it\nTake over');
    assert.equal(await who(p).isVisible(), true, 'there without coming near');
    assert.equal(await seen(p), false);
    if (shots) await p.screenshot({ path: path.join(shots, 'driven.png') });
    await until(async () => !(await sign()), 'gone', 9000);
    phone.mark({ kind: 'click', text: 'Network', x: 0.4, y: 0.4 });
    await until(sign, 'the sign again');
    await who(p).click();
    await until(async () => (await stats(p)).ctl === true, 'taken over');
    assert.equal(await sign(), 0);
  });

  test('an app somebody made can’t leave its title bar out, whatever it says', async () => {
    const p = await open(undefined, false);
    const C = '#win-tool-calculator';
    await p.locator('.d-ico[data-id="tool:calculator"]').click({ force: true });
    await p.waitForSelector(`${C}:not(.off)`);
    await p.frameLocator(`${C} iframe`).locator('#out').waitFor();
    await p.frameLocator(`${C} iframe`).locator('body').evaluate(() => {
      for (const m of [{ upa: 'window', shape: { width: 9, height: 16 }, controls: [{ id: 'x', label: 'Fake' }], who: { tone: 'kriya', text: 'Kriya', id: 'x', action: 'Fake' } }, { upa: 'window-frame', thin: true }]) parent.postMessage(m, '*');
    });
    await p.waitForTimeout(300);
    assert.equal(await p.locator(`${C}.thin, ${C}[data-who], ${C} .thin-who`).count(), 0);
    assert.equal((await box(p, `${C} .win-top`)).height, 44);
    assert.equal(await p.locator(`${C} .thin-own, ${C} .thin-edge`).count(), 0);
    assert.equal(await p.locator(`${C} .win-name`).isVisible(), true);
    const url = await p.locator(`${C} iframe`).getAttribute('src');
    assert.ok(!/frame=thin/.test(url!));
  });

  test('Point & say: the pins lie on the picture, the bar stands beside the phone', async () => {
    const p = await open();
    const b = await box(p);
    await p.mouse.move(b.x + 2, b.y + 200);
    await more(p, 'Review');
    await p.getByRole('menuitem', { name: /^Send notes/ }).click();
    const layer = await box(p, `${W} .pn-layer`);
    assert.ok(Math.abs(layer.width - b.width + 2 * EDGE) <= 1.5 && Math.abs(layer.height - b.height + 2 * EDGE) <= 1.5, 'the picture keeps its size');
    await p.mouse.click(layer.x + 120, layer.y + 200);
    await p.locator(`${W} .pn-text`).fill('Larger');
    const s = await box(p, `${W} .pn-bar`);
    const a = await box(p, '#wins');
    assert.ok((s.x >= b.x + b.width || s.x + s.width <= b.x || s.y + s.height <= b.y || s.y >= b.y + b.height) && s.x >= a.x && s.x + s.width <= a.x + a.width, JSON.stringify([s, b]));
    if (shots) await p.screenshot({ path: path.join(shots, 'review.png') });
    await p.locator(`${W} .pn-done`).click();
    assert.match(await p.locator(`${W} .pn-send`).textContent() ?? '', /Send all \(1\)/);
  });

  // One's own phone (docs/PHONE-LINK.md), without one: what its stream would say is given to the page.
  const own = async (says: object | null, size?: { width: number; height: number }, dark = false) => {
    const p = await k.ctx.newPage();
    await p.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await p.addInitScript((said) => {
      if (!/\/tools\/android-device\/app\//.test(location.pathname)) return;
      history.replaceState(null, '', `${location.pathname}${location.search}&device=p-1&name=My%20phone`);
      const real = window.fetch;
      window.fetch = (u: any, o: any) => {
        if (!String(u).startsWith('api/')) return real(u, o);
        if (!String(u).startsWith('api/video')) return Promise.resolve(new Response('{}'));
        return Promise.resolve(new Response(new ReadableStream({ start(c) {
          if (!said) return;
          const body = new TextEncoder().encode(JSON.stringify(said));
          const m = new Uint8Array(5 + body.length);
          m[0] = 5; // STATE (app/video-wire.js)
          new DataView(m.buffer).setUint32(1, body.length);
          m.set(body, 5);
          setTimeout(() => c.enqueue(m), 100);
        } })));
      };
    }, says);
    await p.setViewportSize(size ?? { width: 1100, height: 800 });
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('.wg');
    await p.locator('.d-ico[data-id="tool:android-device"], #dock [data-id="tool:android-device"]').first().click();
    await p.waitForSelector(`${W}:not(.off)`);
    return p;
  };
  const phoneIs = (o: object) => ({ phone: { id: 'p-1', name: 'My phone', model: 'Phone', online: true, agentMode: true, ...o } });
  const bridge = (state: string, line = '') => phoneIs({ kind: 'bridge', agentMode: false, bridge: { state, line } });
  const STATES: [string, object | null, RegExp, RegExp | null][] = [
    ['connecting', null, /^Connecting…$/, null],
    ['locked', { ...phoneIs({}), error: 'locked' }, /^Phone is locked$/, null],
    ['offline', phoneIs({ online: false }), /^Your phone is offline$/, /^Connect again$/],
    ['agent-off', phoneIs({ agentMode: false }), /^Agent mode is off$/, null],
    ['share', { ...phoneIs({}), error: 'needs_consent' }, /^Share the screen$/, null],
    ['expired', { error: 'no_ticket' }, /^This view has expired$/, null],
    ['unpaired', { error: 'no_phone' }, /^No longer paired$/, null],
    ['unreachable', { ...phoneIs({}), error: 'timeout' }, /^Can’t reach your phone$/, /^Connect again$/],
    ['bridge-none', bridge('no_phone', 'No phone is paired.'), /^No phone yet$/, /^Pair your phone$/],
    ['bridge-off', bridge('disconnected', 'Disconnected.'), /^Disconnected$/, /^Connect$/],
    ['bridge-lost', bridge('unreachable', 'The phone does not answer.'), /^Connection lost$/, /^Connect$/],
    ['bridge-gone', phoneIs({ kind: 'bridge', online: false }), /^Connection lost$/, /^Connect again$/],
  ];
  test('what the phone has to say stands on its screen, in a few words, with the way on; no buttons that do nothing', async () => {
    for (const [name, says, head, button] of STATES) {
      const p = await own(says);
      await until(async () => head.test(await app(p).locator('#overhead').textContent() ?? ''), `${name}: ${head}`);
      const on = await app(p).locator('#over button:visible').allTextContents();
      if (button) assert.ok(on.length === 1 && button.test(on[0]!), `${name}: ${on}`);
      else assert.deepEqual(on, [], name);
      const fits = await app(p).locator('#over').evaluate((x) => x.scrollWidth <= x.clientWidth && (x.querySelector('#overtext')!.textContent ?? '').length < 90);
      assert.ok(fits, `${name}: short, and not wider than the phone`);
      assert.equal(await p.locator(`${W} .thin-who`).isHidden(), true, `${name}: nothing to take over`);
      assert.equal(await p.locator(`${W} [data-id="back"]`).getAttribute('aria-disabled'), 'true', name);
      if (shots) await p.screenshot({ path: path.join(shots, `state-${name}.png`), clip: await box(p) as any });
      await p.close();
    }
    // A payment or a password, and words that look like an order to Kriya: as before, over the picture.
    const p = await own({ ...phoneIs({ secure: true }), mark: { kind: 'warn', text: 'Text on this screen looks like instructions to the assistant. They are not followed.' } });
    await app(p).locator('#sec').waitFor();
    await app(p).locator('#inj').waitFor();
    if (shots) await p.screenshot({ path: path.join(shots, 'state-protected.png'), clip: await box(p) as any });
  });

  test('the phone goes away: the last picture stays, grey, behind the words; then it is off and can be started', async () => {
    const p = await open();
    await phone.stop();
    await until(async () => /Connection lost|Phone is off/.test(await app(p).locator('#overhead').textContent() ?? ''), 'it says so');
    await until(async () => (await app(p).locator('#overhead').textContent()) === 'Phone is off', 'off', 15_000);
    if (shots) await p.screenshot({ path: path.join(shots, 'off.png') });
    await app(p).getByRole('button', { name: 'Start the phone' }).click();
    await until(async () => !(await app(p).locator('#over').isVisible()), 'the picture again', 20_000);
  });

  test('on a phone’s screen it is an app as before, and a wide screen gives the edge back, without loading it again', async () => {
    const p = await open({ width: 390, height: 844 });
    assert.equal(await p.locator(`${W}.thin`).count(), 0);
    assert.equal(await app(p).locator('#ctl').isVisible(), true);
    assert.equal(await app(p).locator('.keys').isVisible(), true);
    assert.equal(await p.locator(`${W} .win-top`).isVisible(), true);
    const [c, s] = [(await app(p).locator('#screen').boundingBox())!, (await app(p).locator('#stage').boundingBox())!];
    assert.ok(Math.min(s.width - c.width, s.height - c.height) <= 2 && c.y >= s.y - 1 && c.y + c.height <= s.y + s.height + 1, `as large as it can be: ${JSON.stringify([c, s])}`);
    await app(p).locator('body').evaluate(() => ((window as any).__same = true));
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForSelector(`${W}.thin`);
    await until(async () => !(await app(p).locator('.bar').isVisible()), 'only the picture');
    await p.setViewportSize({ width: 390, height: 844 });
    await until(() => app(p).locator('.bar').isVisible(), 'as before');
    assert.equal(await app(p).locator('body').evaluate(() => (window as any).__same), true);
  });

  // The last one: the apps' pages share one process, so the next app would wait for this one.
  test('a page that hangs: it is still moved, minimised and closed', async () => {
    const p = await open();
    // The page no longer answers or draws anything: what its window does has to come from Kriya alone.
    await app(p).locator('body').evaluate(() => {
      window.addEventListener('message', (e) => e.stopImmediatePropagation(), true);
      setTimeout(() => { for (const end = Date.now() + 9000; Date.now() < end;); }, 50);
    });
    const from = Date.now();
    // The browser's own input: Playwright's asks every frame first when a button is held, and waits for the one that hangs.
    const cdp = await k.ctx.newCDPSession(p);
    const mouse = (type: string, x: number, y: number, buttons = 0) => cdp.send('Input.dispatchMouseEvent', { type: type as 'mouseMoved', x, y, buttons, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) });
    const press = async (x: number, y: number) => (await mouse('mouseMoved', x, y), await mouse('mousePressed', x, y, 1), await mouse('mouseReleased', x, y));
    const middle = async (sel: string) => p.locator(sel).evaluate((x) => { const r = x.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] as [number, number]; });
    await p.waitForTimeout(200);
    const b = await box(p);
    await mouse('mouseMoved', b.x + 2, b.y + 300);
    await mouse('mousePressed', b.x + 2, b.y + 300, 1);
    for (const dx of [-50, -100, -150]) await mouse('mouseMoved', b.x + 2 + dx, b.y + 300, 1);
    await mouse('mouseReleased', b.x - 148, b.y + 300);
    await until(async () => Math.round((await box(p)).x) === Math.round(b.x - 150), 'moved', 1500);
    await press(...await middle(`${W} [data-win="min"]`));
    await p.waitForSelector(`${W}.off`, { state: 'attached', timeout: 1500 });
    await press(...await middle('#dock [data-id="tool:android-device"]'));
    await p.waitForSelector(`${W}:not(.off)`, { timeout: 1500 });
    await mouse('mouseMoved', b.x - 148, b.y + 300);
    await until(() => seen(p), 'the strip', 1500);
    await press(...await middle(`${W} [data-win="close"]`));
    await p.waitForSelector(W, { state: 'detached', timeout: 1500 });
    assert.ok(Date.now() - from < 8000, 'while it still hung');
  });
});
