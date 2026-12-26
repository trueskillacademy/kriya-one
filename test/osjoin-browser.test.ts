import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// What the desktop does with the rest of Kriya: a real approval decided from its widget, an installed tool as an icon, and
// the parts other people build (the panel "tool", Kriya's window, Add New App), played here by the smallest stubs that keep
// CONTRACT.md. The stubs are served by the browser's own routes: none is in the product.

const JS = (body: string) => ({ contentType: 'text/javascript', body });
const TOOL = `export const mount = (el, desk, at) => { el.innerHTML = '<p class="stub">' + at.tab + '</p><input>'; return { shown() {}, go() {}, close() {}, title: () => '' }; };`;
const KRIYA = `export function mountKriya(el, desk) {
  let form = 'float';
  const setForm = (f) => { form = f; desk.setKriya({ form, width: 360, rect: f === 'float' ? { x: 900, y: 14, w: 314, h: 300 } : null }); };
  window.__kriya = { setForm, desk, el, keys: [], states: 0 }; setForm('float');
  desk.on('state', () => window.__kriya.states++);
  return { form: () => form, setForm, focusInput() {}, close() {}, talkKey: (on) => window.__kriya.keys.push(on) };
}
export function mountConversation(el) { el.innerHTML = '<textarea id="stub-line"></textarea>'; }
export function mountTalk(b, strip) { b.textContent = 'talk'; strip.textContent = 'Listening'; }`;
const NEWAPP = `export function openNewApp(desk) { desk.addIcon({ id: 'new:1', name: 'Trips', icon: 'app', kind: 'newapp', building: 0.4 }); window.__desk = desk; }
export function watchNewApps(desk) { window.__watched = (window.__watched ?? 0) + 1; }
export function openIcon(desk, id) { window.__opened = id; }`;

describe('The desktop with the rest of Kriya', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  const tool = (home: string, slug: string, name: string) => {
    const dir = path.join(home, 'tools', slug);
    fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'app', 'index.html'), '<!doctype html><title>x</title>');
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug, name, description: 'For a test', app: 'app/index.html' }));
  };
  before(async () => {
    k = await kriyaOne({ on: true, prepare: (home) => {
      tool(home, 'hum-remix', 'Hum Remix');
      const f = path.join(home, 'state', 'state.json');
      const s = JSON.parse(fs.readFileSync(f, 'utf8'));
      s.sessions.master = { ...s.sessions['w-wtax1'] }; // Kriya's own session, to ask for an approval as it does
      fs.writeFileSync(f, JSON.stringify(s));
    } });
  });
  after(async () => void (await k?.close()));
  const open = async (parts: { kriya?: boolean; newapp?: boolean; tool?: boolean }) => {
    const p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(String(e)));
    await p.route('**/api/os/desk/state*', async (r) => {
      const res = await r.fetch();
      const j = await res.json();
      await r.fulfill({ response: res, json: { ...j, parts: { ...j.parts, ...parts } } });
    });
    await p.route('**/universe/panels/tool.js*', (r) => r.fulfill(JS(TOOL)));
    await p.route('**/universe/kriya/window.js*', (r) => r.fulfill(JS(KRIYA)));
    await p.route('**/universe/newapp/newapp.js*', (r) => r.fulfill(JS(NEWAPP)));
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('.wg');
    return p;
  };
  const kept = (id: string) => JSON.parse(fs.readFileSync(path.join(k.home, 'state', 'state.json'), 'utf8')).approvals.find((a: any) => a.id === id);
  const decided = async (id: string, status: string) => {
    for (let i = 0; i < 40 && kept(id)?.status !== status; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(kept(id)?.status, status);
  };
  const put = async (title: string) => {
    const r = await k.master('request_approval', { title, details: 'Only a test' });
    const id = r.approval_id ?? r.result?.approval_id;
    assert.ok(id, JSON.stringify(r));
    return id as string;
  };

  test('an approval of Kriya’s own is approved, another sent back, from the widget; a script’s click decides nothing', async () => {
    const first = await put('Rename 214 photos');
    const p = await open({});
    const w = p.locator('[data-w="approvals"]');
    await w.getByText('Rename 214 photos').waitFor();
    await p.waitForTimeout(450);
    await p.evaluate(() => (document.querySelector('[data-w="approvals"] [data-act="yes"]') as HTMLElement).click());
    await p.waitForTimeout(400);
    assert.equal(kept(first).status, 'pending', 'not a person’s click');
    await w.getByRole('button', { name: 'Approve' }).click();
    await decided(first, 'approved');
    await w.getByText('Nothing waits for you').waitFor();
    const second = await put('Send the invoice');
    await w.getByText('Send the invoice').waitFor({ timeout: 9000 });
    await p.waitForTimeout(450);
    await w.getByRole('button', { name: 'Request changes' }).click();
    await decided(second, 'changes');
    await p.close();
  });

  test('an installed tool with an app is an icon by itself and opens in the panel; without the panel there is none', async () => {
    let p = await open({});
    assert.equal(await p.locator('.d-ico[data-id^="tool:"]').count(), 0);
    await p.close();
    p = await open({ tool: true });
    await p.click('.d-ico[data-id="tool:hum-remix"]');
    assert.equal(await p.textContent('#win-tool-hum-remix .stub'), 'hum-remix');
    assert.ok(await p.isVisible('.dock [data-id="tool:hum-remix"].front'), 'open: in the bar of apps');
    await p.click('#win-tool-hum-remix [data-win="close"]');
    await p.waitForSelector('.dock [data-id="tool:hum-remix"]', { state: 'detached' });
    await p.close();
  });

  test('Kriya’s window: fixed at a side the desktop gets narrower, floating it does not; on a phone the conversation is the tab', async () => {
    const p = await open({ kriya: true });
    assert.ok(await p.isHidden('#float'));
    const wide = (n: number) => p.waitForFunction((w) => document.getElementById('area')!.clientWidth === w, n);
    await wide(1400);
    await p.evaluate(() => (window as any).__kriya.setForm('left'));
    await wide(1040);
    assert.equal(await p.locator('#area').evaluate((a) => Math.round(a.getBoundingClientRect().x)), 360);
    assert.equal(await p.evaluate(() => (window as any).__kriya.desk.room.over), null);
    await p.setViewportSize({ width: 390, height: 844 });
    await p.locator('#ph-strip', { hasText: 'Listening' }).waitFor();
    await wide(390);
    await p.click('[data-tab-to="kriya"]');
    await p.fill('#stub-line', 'half a sentence');
    await p.click('[data-tab-to="desk"]');
    await p.click('[data-tab-to="kriya"]');
    assert.equal(await p.inputValue('#stub-line'), 'half a sentence');
    await p.close();
  });

  test('Kriya’s window gets the whole page, the state, the cell and its key from inside an app; the older window is not loaded', async () => {
    const asked: string[] = [];
    const note = (r: any) => asked.push(r.url());
    k.ctx.on('request', note);
    const p = await open({ kriya: true });
    k.ctx.off('request', note);
    assert.ok(!asked.some((u) => u.includes('/companion/listening.js')), 'no second listener');
    assert.equal(await p.evaluate(() => (window as any).__kriya.el.parentElement === document.body), true);
    await p.waitForFunction(() => (window as any).__kriya.states > 0);
    await p.click('.dock [data-id="test"]');
    const app = p.frameLocator('#win-test iframe');
    await app.locator('button').first().click();
    await app.locator('[name="text"]').click();
    await p.keyboard.down('Control');
    await p.keyboard.down('Alt');
    await p.keyboard.down('KeyK');
    await p.keyboard.up('KeyK');
    await p.keyboard.up('Alt');
    await p.keyboard.up('Control');
    await p.waitForFunction(() => (window as any).__kriya.keys.length === 2);
    assert.deepEqual(await p.evaluate(() => (window as any).__kriya.keys), [true, false]);
    await p.waitForFunction(() => (window as any).__kriya.desk.front()?.selection?.rect);
    const { rect, box } = await p.evaluate(() => {
      const b = document.querySelector('#win-test .win-body')!.getBoundingClientRect();
      return { rect: (window as any).__kriya.desk.front().selection.rect, box: { x: b.x, y: b.y, r: b.right, b: b.bottom } };
    });
    assert.ok(rect.x >= box.x && rect.y >= box.y && rect.x < box.r && rect.y < box.b && rect.w > 0 && rect.h > 0, JSON.stringify(rect));
    await p.close();
  });

  test('Add New App is in the menu when it is there; an app that is being built is an icon with its progress', async () => {
    const p = await open({ newapp: true, tool: true });
    assert.equal(await p.evaluate(() => (window as any).__watched), 1);
    await p.mouse.click(620, 640, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Add New App' }).click();
    assert.equal(await p.getAttribute('.d-ico[data-id="new:1"]', 'aria-label'), 'Trips, is being built, 40%');
    await p.evaluate(() => (window as any).__desk.updateIcon('new:1', { building: undefined, note: 'Waits for you', tool: 'hum-remix' }));
    assert.equal(await p.locator('.d-ico[data-id="new:1"] .built').count(), 0);
    assert.equal(await p.textContent('.d-ico[data-id="new:1"] .note'), 'Waits for you');
    assert.equal(await p.locator('.d-ico[data-id="tool:hum-remix"]').count(), 0, 'one icon for the app and its tool');
    await p.click('.d-ico[data-id="new:1"]');
    await p.waitForFunction(() => (window as any).__opened === 'new:1');
    assert.equal(await p.evaluate(() => (window as any).__desk.openApp('tool', { tab: 'hum-remix' })), true);
    await p.waitForSelector('#win-tool-hum-remix .stub');
    await p.click('.dock [data-id="desk"]');
    assert.equal(await p.evaluate(() => (window as any).__desk.openApp('workforce', { tab: 'wtax1' })), true);
    await p.locator('#win-workers .tab[aria-selected="true"]', { hasText: 'Tax research' }).waitFor();
    await p.click('.dock [data-id="desk"]');
    assert.equal((await p.locator('.d-ico[data-id="new:1"] .nm').first().textContent()), 'Trips');
    await p.evaluate(() => (window as any).__desk.removeIcon('new:1'));
    assert.equal(await p.locator('.d-ico[data-id="new:1"]').count(), 0);
    await p.close();
    assert.deepEqual(k.errors, []);
  });
});
