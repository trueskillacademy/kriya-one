import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentServer, launchChromium, needsChromium, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';

// CV1 in the real panel (headless Chromium): a canvas item's ⋯ menu → Delete… shows the item, its folder, file count,
// size and first files, with "Also delete its files" ticked (the folder is in the workspace); Delete (the user's click is
// the approval) removes the item and moves the folder to Recently deleted; Restore brings both back. The agent's
// canvas_delete waits on the approval bar. A request from outside the panel (no panel token) is refused.
// Screenshots (light + dark) to $SCREENSHOT_DIR when set. Skips without Chromium.

const skip = needsChromium;
const HOME = tmpDir('upa-canvasdelete-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'canvas-delete-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: AgentServer;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};
const state = async () => (await (await fetch(`${BASE}/api/state`)).json()) as any;
const shot = async (p: Page, name: string) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name) }));
async function inScheme(p: Page, scheme: 'light' | 'dark') {
  await p.emulateMedia({ colorScheme: scheme });
  await settled(p);
}
/** Every animation (the dialog's fade-in) has finished, and a frame has been painted since. */
async function settled(p: Page) {
  await p.evaluate(async () => {
    await Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  await sleep(250);
}

function draft(name: string, n: number) {
  const d = path.join(HOME, 'master', 'drafts', name);
  fs.mkdirSync(path.join(d, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(d, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><style>:root{color-scheme:light dark}body{margin:0;font:18px/1.5 system-ui;padding:40px}</style></head><body><h1>${name}</h1><p>A draft page.</p></body></html>`);
  fs.writeFileSync(path.join(d, 'style.css'), 'body{}');
  for (let i = 0; i < n; i++) fs.writeFileSync(path.join(d, 'assets', `photo-${i}.jpg`), Buffer.alloc(40_000 + i, 1));
  return d;
}

before(async () => {
  if (skip) return;
  server = await agentServer({ home: HOME, port: PORT, token: TOKEN });
  browser = await launchChromium();
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  page = await openPanel(ctx, BASE);
});

after(async () => {
  await browser?.close().catch(() => {});
  await server?.stop();
});

describe('CV1: deleting a canvas item and its files from the panel', { skip }, () => {
  test('⋯ → Delete… shows what goes; Delete removes the item and its folder; Restore brings both back', { timeout: 90_000 }, async () => {
    const dir = draft('spring-launch', 14);
    const { item_id } = await agent('canvas_show', { title: 'Spring launch page', folder: dir });
    await page.waitForSelector('iframe.frame');
    await page.locator('.item-bar .item-more').click();
    await page.locator('.k-menu [role="menuitem"]', { hasText: 'Delete…' }).click();
    const dlg = page.locator('dialog.k-dialog');
    await dlg.waitFor();
    await settled(page);
    const text = await dlg.innerText();
    assert.match(text, /Spring launch page/);
    assert.match(text, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(text, /16 files/);
    assert.match(text, /\d+(\.\d)? KB/);
    assert.match(text, /index\.html/);
    assert.match(text, /assets\/photo-0\.jpg/);
    assert.match(text, /Recently deleted for 7 days/);
    assert.equal(await dlg.locator('#del-files').isChecked(), true, '"Also delete its files" is ticked: the folder is in the workspace');
    await shot(page, 'delete-dialog-light.png');
    await inScheme(page, 'dark');
    await shot(page, 'delete-dialog-dark.png');
    await inScheme(page, 'light');
    // Nothing went while it asked.
    assert.ok(fs.existsSync(path.join(dir, 'index.html')));
    await dlg.locator('button', { hasText: /^Delete$/ }).click();
    await until('the item gone', async () => !(await state()).canvas.items.some((i: any) => i.id === item_id));
    await until('the folder gone', () => !fs.existsSync(dir));
    assert.ok(!fs.existsSync(path.join(HOME, 'canvas', item_id)), 'its stored versions are gone');

    // Recently deleted (the canvas ⋯ menu) → Restore.
    await page.click('#btn-more');
    await page.locator('.lp-menu [role=menuitemradio]', { hasText: 'Recently deleted' }).click();
    const row = page.locator('.trash-row', { hasText: 'Spring launch page' });
    await row.waitFor();
    await settled(page);
    assert.match(await row.innerText(), /16 files/);
    await shot(page, 'recently-deleted-light.png');
    await inScheme(page, 'dark');
    await shot(page, 'recently-deleted-dark.png');
    await inScheme(page, 'light');
    await row.locator('button', { hasText: 'Restore' }).click();
    await until('the item back', async () => (await state()).canvas.items.some((i: any) => i.id === item_id));
    await until('the folder back', () => fs.existsSync(path.join(dir, 'assets', 'photo-13.jpg')));
    assert.ok(fs.existsSync(path.join(HOME, 'canvas', item_id, 'v1', 'index.html')));
  });

  test('the agent’s canvas_delete waits for Approve on the item; a request without the panel token is refused', { timeout: 60_000 }, async () => {
    const dir = draft('old-report', 2);
    const { item_id } = await agent('canvas_show', { title: 'Old report', folder: dir });
    // A canvas page or another site with the user's cookie, but not the panel: refused.
    const outside = await page.evaluate(async (id) => (await fetch(`/api/canvas/${id}/delete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"delete_files":true}' })).status, item_id);
    assert.equal(outside, 403);
    const r = await agent('canvas_delete', { item_id, delete_files: true });
    assert.equal(r.status, 'pending');
    const bar = page.locator('.approval-bar', { hasText: 'Delete “Old report” and its files' });
    await bar.waitFor();
    await settled(page);
    await shot(page, 'agent-delete-approval-light.png');
    assert.ok(fs.existsSync(path.join(dir, 'index.html')), 'nothing deleted before the approval');
    await bar.locator('button.primary', { hasText: 'Approve' }).click();
    await until('the item gone', async () => !(await state()).canvas.items.some((i: any) => i.id === item_id));
    await until('the folder gone', () => !fs.existsSync(dir));
    const done = await agent('canvas_delete', { item_id, delete_files: true, approval_id: r.approval_id });
    assert.equal(done.ok, true);
    assert.deepEqual(done.deleted.map((d: any) => d.path), [dir]);
  });
});
