import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { pointKriya } from './pointnotes-one.ts';

// Point and comment (web/universe/pointnotes.js) in Sheets, Presentation, Document, Files and the Whiteboard: the message has
// the place by the app's own name, and what Kriya would change in the app waits.

let k: Awaited<ReturnType<typeof pointKriya>>;
let p: Page;
const skip = needsChromium;
before(async () => {
  if (skip) return;
  k = await pointKriya();
  p = await k.desk();
});
after(() => k?.close());

test('Sheets: the cell, also after scrolling, and a picture of both places', { skip, timeout: 60_000 }, async () => {
  const { w, f } = await k.file(p, 'sales.csv', 'sheet', '.xg-hd');
  await p.waitForTimeout(500);
  await k.start(w);
  const layer = w.locator('.pn-layer');
  const spot = async (cell: string) => {
    const [, c, r] = cell.match(/([A-Z]+)(\d+)/)!;
    const [a, b, l] = [(await f.locator('.xg-hbox-col .xg-hd', { hasText: new RegExp(`^${c}$`) }).last().boundingBox())!, (await f.locator('.xg-hbox-row .xg-hd', { hasText: new RegExp(`^${r}$`) }).last().boundingBox())!, (await layer.boundingBox())!];
    return { x: a.x + a.width / 2 - l.x, y: b.y + b.height / 2 - l.y };
  };
  await k.pin(p, layer, 'Say pieces', await spot('B1'));
  await k.pin(p, layer, 'Wrong price', await spot('C20'));
  const l = (await layer.boundingBox())!;
  await p.mouse.move(l.x + 200, l.y + 300);
  await p.mouse.wheel(0, 500);
  await p.waitForTimeout(400);
  await k.pin(p, layer, 'Rename the shop', await spot('A41'));
  const refused = await k.master('app_do', { app: 'sheet', rev: 1, label: 'x', commands: [{ op: 'set', at: 'A1', value: 'X' }] });
  assert.match(JSON.stringify(refused), /commenting|reviewing/, 'Kriya can’t change it meanwhile');
  const text = await k.send(w);
  assert.ok(text.includes(`${k.files}/sales.csv`));
  assert.match(text, /1\. sheet “sales”, cell B1 "Units"/);
  assert.match(text, /2\. sheet “sales”, cell C20 "28"/);
  assert.match(text, /3\. sheet “sales”, cell A41 "Shop 40"/);
  assert.equal(k.pictures(text).length, 2);
  k.pictures(text).forEach((x, i) => k.keepPicture(x, `sent-sheet-${i + 1}`));
});

test('Presentation: slide and thing', { skip, timeout: 60_000 }, async () => {
  const { w, f } = await k.file(p, 'talk.pptx', 'presentation', '.pptxv-element');
  await p.waitForTimeout(500);
  await k.start(w);
  await k.pin(p, f.locator('.pres-stage-box .pptxv-element').first(), 'A better title', { x: 40, y: 20 });
  await k.shot(p, 'presentation');
  const text = await k.send(w);
  assert.match(text, /1\. slide 1 \(s1\), s1\.e\d+ \(\w+\)/);
  assert.match(text, /app_do/);
  assert.equal(k.pictures(text).length, 1);
});

test('Document: the paragraph', { skip, timeout: 60_000 }, async () => {
  const { w, f } = await k.file(p, 'review.docx', 'document', 'docx-editor');
  await f.locator('.dve-paper [data-id]').first().waitFor();
  await k.start(w);
  await k.pin(p, f.locator('.dve-paper [data-id]').first(), 'Start with the numbers', { x: 5, y: 5 });
  const text = await k.send(w);
  assert.match(text, /1\. paragraph b1/);
  assert.ok(text.includes(`${k.files}/review.docx`));
});

test('Whiteboard: today’s review of the item with its version; a new version waits', { skip, timeout: 60_000 }, async () => {
  const page = (t: string) => `<!doctype html><title>${t}</title><h1 id="h">${t}</h1><button id="b" onclick="this.textContent='PRESSED'">Press</button><div style="height:1500px"></div>`;
  const a = await k.agent('canvas_show', { title: 'Lamp plan', html: page('Plan one') });
  await p.locator('#dock [data-id="whiteboard"]').click();
  const w = p.locator('#win-whiteboard');
  const f = () => w.locator('iframe.frame:not([hidden])').last().contentFrame();
  await f().locator('#b').waitFor();
  await k.start(w);
  await k.pin(p, f().locator('#b'), 'Rounder');
  assert.equal(await f().locator('#b').innerText(), 'Press');
  await k.agent('canvas_show', { item_id: a.item_id, title: 'Lamp plan', html: page('Plan two') });
  await p.waitForTimeout(1200);
  assert.equal(await f().locator('#h').innerText(), 'Plan one', 'the page stays while it is commented on');
  await k.shot(p, 'whiteboard');
  const text = await k.send(w);
  assert.ok(text.includes(`canvas item ${a.item_id} "Lamp plan" v1`));
  assert.match(text, /button#b/);
  assert.match(text, /Note: Rounder/);
  await k.until(async () => (await f().locator('#h').innerText()) === 'Plan two', 'then the new version comes');
});

test('a page of another site on the Whiteboard: pins by position, and the message says so', { skip, timeout: 60_000 }, async () => {
  await p.route('https://elsewhere.example/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Elsewhere</title><h1>Elsewhere</h1>' }));
  const a = await k.agent('canvas_show', { title: 'Elsewhere', url: 'https://elsewhere.example/' });
  assert.ok(a.item_id, JSON.stringify(a));
  const w = p.locator('#win-whiteboard');
  await w.locator('iframe.frame:not([hidden])').last().contentFrame().getByRole('heading', { name: 'Elsewhere' }).waitFor();
  await k.start(w);
  await k.until(async () => /can’t be read: pins go by position/.test(await w.locator('.pn-says').innerText()), 'it says that the page can’t be read');
  await k.pin(p, w.locator('.pn-layer'), 'Another heading', { x: 60, y: 40 });
  const text = await k.send(w);
  assert.match(text, /Cross-origin page: coordinates only/);
  assert.match(text, /Another heading/);
});

test('Files, a part of Kriya itself: the thing under the pin, and nothing is opened', { skip, timeout: 60_000 }, async () => {
  await p.locator('#win-whiteboard [aria-label^="Close"]').click();
  await p.locator('#dock [data-id="files"]').click();
  const w = p.locator('#win-files');
  await w.locator('.f-it', { hasText: 'talk.pptx' }).waitFor();
  await k.start(w);
  await k.pin(p, w.locator('.f-it', { hasText: 'talk.pptx' }), 'Rename this one', { x: 30, y: 30 });
  await k.shot(p, 'files');
  const text = await k.send(w);
  assert.match(text, /part of Kriya itself/);
  assert.match(text, /talk\.pptx/);
  assert.equal(k.pictures(text).length, 1);
  k.keepPicture(k.pictures(text)[0]!, 'sent-files');
});

test('no page error', { skip }, () => assert.deepEqual(k.errors, []));
