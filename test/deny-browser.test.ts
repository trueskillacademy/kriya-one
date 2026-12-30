import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Locator, Page } from 'playwright-core';
import { agentServer, launchChromium, needsChromium as skip, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';
import { shell } from './osshell-one.ts';

// AP1: a plain Deny on every approval card: Classic's chat card, the bar under a canvas item, review mode's bar, a host
// worker's page, a list to tick, the question a canvas page asks; the OS view's card and widget, on a computer and a phone.
// Denying needs no words, is never the main button, and does not stand right beside Approve. (Kriya's own question in the OS
// view and Companion's: kriyawindow- and companion-*.test.ts.) DENY_SHOTS=<folder>: pictures.

const TOKEN = 'deny-test-token';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => Promise<unknown>, ms = 9000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) if (await f().catch(() => false)) return;
  assert.fail(`never: ${what}`);
}
async function shot(p: Page, name: string) {
  if (!process.env.DENY_SHOTS) return;
  for (const mode of ['light', 'dark']) {
    await p.evaluate((m) => (document.documentElement.dataset.theme = m), mode);
    await sleep(250);
    await p.screenshot({ path: path.join(process.env.DENY_SHOTS, `${name}-${mode}.png`) });
  }
  await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
}
/** Deny is there, plain, and at least a finger's slip (20 px) from Approve. */
async function apart(card: Locator, yes = 'Approve') {
  const deny = card.getByRole('button', { name: 'Deny', exact: true });
  const main = card.getByRole('button', { name: yes });
  const [d, a] = [(await deny.boundingBox())!, (await main.boundingBox())!];
  assert.ok(d && a, 'both are on the screen');
  const gap = Math.max(a.x - d.x - d.width, d.x - a.x - a.width, a.y - d.y - d.height, d.y - a.y - a.height);
  assert.ok(gap >= 20, `${gap} px between ${JSON.stringify(d)} and ${JSON.stringify(a)}`);
  assert.doesNotMatch((await deny.getAttribute('class')) ?? '', /primary|\bgo\b/);
  assert.notEqual(await deny.getAttribute('type'), 'submit');
  return deny;
}

describe('Deny in Classic', { skip }, () => {
  let server: AgentServer;
  let browser: Browser;
  let base = '';
  const hostSpec = { name: 'pack-app', task: 'Pack the app', approach: '', verification: '', folder: '/home/u/app', extra_dirs: [], model: 'opus', effort: 'high', allow: [] };
  const words = [{ label: 'Kubernetes', detail: 'heard as “cooper netties”' }, { label: 'gortex', detail: '' }];
  const ap = (id: string, title: string, extra: object = {}) => ({ id, title, details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: new Date().toISOString(), decidedAt: null, chatId: `m-${id}`, ...extra });
  const agent = async (verb: string, args: object) => {
    const r = await fetch(`${base}/api/agent/${verb}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(args) });
    const j = (await r.json()) as any;
    assert.ok(r.ok, JSON.stringify(j));
    return j;
  };
  const denied = (id: string, comment = 'Denied') => until(`${id} denied`, async () => {
    const a = await agent('get_approval', { approval_id: id });
    return a.status === 'changes' && a.comment === comment;
  });
  before(async () => {
    const seeded = [ap('a-host', 'Run host worker "pack-app" on this machine', { hostWorker: hostSpec, details: 'Task: Pack the app' }), ap('a-list', 'Add these words?', { list: words })];
    server = await agentServer({ home: tmpDir('kriya-deny-'), port: await freePort(2), token: TOKEN, state: { approvals: seeded }, chat: seeded.map((a) => ({ id: a.chatId, ts: a.createdAt, role: 'event', text: a.title, meta: { kind: 'approval', approval: a } })) });
    base = server.base;
    browser = await launchChromium();
  });
  after(async () => {
    await browser?.close().catch(() => {});
    await server?.stop();
  });
  const open = async (phone = false) => openPanel(await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1440, height: 900 } }), base);
  const chatCard = (p: Page, id: string) => p.locator(`.msg.approval[data-id="${id}"]`);

  test('the chat card: Deny without a word; with one, it goes along; a list; Enter never denies', async () => {
    const p = await open();
    const list = chatCard(p, 'm-a-list');
    await list.waitFor();
    await shot(p, 'classic-desktop-chat-list');
    await (await apart(list, 'Approve all 2')).click();
    await denied('a-list');
    await until('the card says it', async () => /denied/i.test(await list.innerText()));

    const one = (await agent('request_approval', { title: 'Send the newsletter', details: 'To 214 people.' })).approval_id;
    const card = p.locator('.msg.approval.pending', { hasText: 'Send the newsletter' });
    await card.waitFor();
    await card.locator('input').focus();
    await p.keyboard.press('Enter');
    await sleep(200);
    assert.equal((await agent('get_approval', { approval_id: one })).status, 'pending');
    await shot(p, 'classic-desktop-chat');
    // A script's click decides nothing, as with Approve.
    await (await apart(card)).evaluate((b: HTMLElement) => b.click());
    await sleep(200);
    assert.equal((await agent('get_approval', { approval_id: one })).status, 'pending');
    await (await apart(card)).click();
    await denied(one);
    const done = p.locator('.msg.approval.changes', { hasText: 'Send the newsletter' });
    await until('the chip', async () => (await done.locator('.status-chip').innerText()) === 'denied');
    assert.doesNotMatch(await done.innerText(), /“/, 'no words of the person that they never said');

    const two = (await agent('request_approval', { title: 'Order the laptop' })).approval_id;
    const next = p.locator('.msg.approval.pending', { hasText: 'Order the laptop' });
    await next.locator('input').fill('too expensive');
    await (await apart(next)).click();
    await denied(two, 'Denied: too expensive');
    assert.match(await p.locator('.msg.approval.changes', { hasText: 'Order the laptop' }).innerText(), /denied[\s\S]*“too expensive”/);

    // Request changes is as it was.
    const three = (await agent('request_approval', { title: 'Post the photo' })).approval_id;
    const last = p.locator('.msg.approval.pending', { hasText: 'Post the photo' });
    await last.locator('input').fill('crop it');
    await last.getByRole('button', { name: 'Request changes' }).click();
    await denied(three, 'crop it');
    assert.match(await p.locator('.msg.approval.changes', { hasText: 'Post the photo' }).innerText(), /changes requested[\s\S]*“crop it”/);
    await p.context().close();
  });

  test('the bar under a canvas item, review mode, a page that asks, and a host worker', async () => {
    const p = await open();
    const item = (await agent('canvas_show', { title: 'Landing page', html: '<!doctype html><h1>Page</h1><button id="b" onclick="UPA.decide(\'approve\').then((r) => (document.title = JSON.stringify(r)))">Yes</button>' })).item_id;
    const ask = async (title: string) => (await agent('request_approval', { title, item_id: item })).approval_id as string;
    const bar = p.locator('.canvas-body > .approval-bar:not(.decided)');

    let id = await ask('Publish the page');
    await bar.waitFor();
    await shot(p, 'classic-desktop-canvas-bar');
    await (await apart(bar)).click();
    await denied(id);
    await until('the bar says it', async () => /denied/.test(await p.locator('.approval-bar.decided').innerText()));

    id = await ask('Publish it now');
    await bar.waitFor();
    const page = p.frameLocator('iframe.frame');
    await page.locator('#b').click();
    const sheet = p.locator('#decide-confirm');
    await sheet.waitFor();
    await sleep(700);
    await shot(p, 'classic-desktop-page-asks');
    await (await apart(sheet)).click();
    await denied(id);
    await until('the sheet goes', async () => (await sheet.count()) === 0);

    id = await ask('Publish it at last');
    await p.click('#btn-review');
    const review = p.locator('.review-approval', { hasText: 'Publish it at last' });
    await review.waitFor();
    await shot(p, 'classic-desktop-review');
    await (await apart(review)).click();
    await denied(id);
    await p.keyboard.press('Escape');
    await p.context().close();
  });

  test('on a phone: the chat card and the canvas bar; a host worker’s page', async () => {
    const p = await open(true);
    const id = (await agent('request_approval', { title: 'Send the invoice to the accountant' })).approval_id;
    const card = p.locator('.msg.approval.pending', { hasText: 'Send the invoice' });
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    await shot(p, 'classic-phone-chat');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await (await apart(card)).tap();
    await denied(id);
    const item = (await agent('canvas_show', { title: 'Phone page', html: '<!doctype html><h1>Page</h1>' })).item_id;
    const second = (await agent('request_approval', { title: 'Publish the phone page', item_id: item })).approval_id;
    await p.tap('[data-mtab="canvas"], #mtab-canvas, .mtabs button:last-child');
    const bar = p.locator('.canvas-body > .approval-bar', { hasText: 'Publish the phone page' });
    await bar.waitFor();
    await shot(p, 'classic-phone-canvas-bar');
    await (await apart(bar)).tap();
    await denied(second);
    await p.context().close();

    const d = await open();
    await d.click('#btn-more');
    await d.click('[data-view="workers"]');
    await d.locator('.list .entry[data-id="a-host"]').click();
    const form = d.locator('.detail');
    await shot(d, 'classic-desktop-host-worker');
    await (await apart(form)).click();
    await denied('a-host');
    await d.context().close();
  });
});

describe('Deny in the OS view', { skip }, () => {
  let x: Awaited<ReturnType<typeof shell>>;
  before(async () => void (x = await shell({ asks: true })));
  after(async () => void (await x?.close()));
  const ask = async (title: string, more: object = {}) => (await x.k.master('request_approval', { title, details: 'For everyone with the link.', ...more })).approval_id as string;
  const denied = (id: string) => until(`${id} denied`, async () => {
    const a = await x.k.master('get_approval', { approval_id: id });
    return a.status === 'changes' && /^Denied/.test(a.comment ?? '');
  });

  test('the card in Kriya’s window and the widget on the desktop', async () => {
    const p = await x.desk();
    await p.click('#kriya [data-form="right"]');
    let id = await ask('Publish the page?');
    const card = p.locator('#kriya .k-q', { hasText: 'Publish the page?' });
    await card.waitFor();
    const w = p.locator('[data-w="approvals"]');
    await w.getByText('Publish the page?').waitFor();
    await p.waitForTimeout(450);
    await shot(p, 'os-desktop-card-and-widget');
    await (await apart(card, 'Yes')).click();
    await denied(id);
    await p.locator('#kriya .k-line', { hasText: 'You said no: Publish the page?' }).waitFor();

    id = await ask('Send the table?');
    await w.getByText('Send the table?').waitFor();
    await p.waitForTimeout(450);
    await (await apart(w)).click();
    await denied(id);
    await w.getByText('Nothing waits for you').waitFor();
    await p.close();
  });

  test('on a phone', async () => {
    const p = await x.phone();
    await p.tap('[data-tab-to="kriya"]');
    const id = await ask('Publish from the phone?');
    const card = p.locator('#conv .k-q', { hasText: 'Publish from the phone?' });
    await card.waitFor();
    await p.waitForTimeout(450);
    await shot(p, 'os-phone-card');
    await (await apart(card, 'Yes')).tap();
    await denied(id);
    const second = await ask('Send it to the team?');
    await p.tap('[data-tab-to="desk"]');
    const w = p.locator('[data-w="approvals"]');
    await w.getByText('Send it to the team?').waitFor();
    await w.scrollIntoViewIfNeeded();
    await p.waitForTimeout(450);
    await shot(p, 'os-phone-widget');
    await x.narrow(p);
    await (await apart(w)).tap();
    await denied(second);
    await p.close();
  });

  test('no errors in the page', () => assert.deepEqual([x.k.errors, x.bad], [[], []]));
});
