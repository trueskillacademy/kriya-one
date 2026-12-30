import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// OSVOICE2 on the real OS view page, with a whole throwaway Kriya: the updates that wait are in its state, are not read while
// somebody types in an app's own page, are gone in Classic when they were read here, and leave the phone's dock free.
// OSVOICE_SHOTS=<folder>: pictures.

const SHOTS = process.env.OSVOICE_SHOTS;
const TEXTS = ['The report is ready.', 'The photos are sorted.'];

describe('the updates that wait, on the whole OS view', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  const said: string[] = [];
  before(async () => {
    k = await kriyaOne({ prepare: (home) => fs.writeFileSync(path.join(home, 'state', 'updates.json'), JSON.stringify({ updates: TEXTS.map((text, i) => ({ id: `u${i}`, ts: new Date().toISOString(), title: 'Kriya', text, detail: '', kind: 'worker', source: 'Worker “seo” finished', approvals: [] })) })) });
    await k.ctx.addInitScript(() => {
      (window as any).__focus = false;
      if (top === window) Document.prototype.hasFocus = () => (window as any).__focus;
    });
    await k.ctx.route('**/api/voice/status', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
    await k.ctx.route('**/api/voice/tts**', (r) => {
      said.push(JSON.parse(r.request().postData() ?? '{}').text);
      const b = Buffer.alloc(44 + 3200);
      b.write('RIFF', 0), b.writeUInt32LE(3236, 4), b.write('WAVEfmt ', 8), b.writeUInt32LE(16, 16), b.writeUInt16LE(1, 20), b.writeUInt16LE(1, 22), b.writeUInt32LE(8000, 24), b.writeUInt32LE(16000, 28), b.writeUInt16LE(2, 32), b.writeUInt16LE(16, 34), b.write('data', 36), b.writeUInt32LE(3200, 40);
      return r.fulfill({ contentType: 'audio/wav', headers: { 'x-tts-parts': '1' }, body: b });
    });
  });
  after(async () => void (await k?.close()));
  const shot = async (p: Page, name: string) => {
    if (!SHOTS) return;
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await p.waitForTimeout(300);
      await p.screenshot({ path: `${SHOTS}/${name}-${theme}.png` });
    }
    await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  };

  test('on a phone, over the home screen: the line above the tabs, clear of the dock', async () => {
    const p = await k.page('/universe');
    await p.setViewportSize({ width: 390, height: 844 });
    const pill = p.locator('#ph-strip .k-upd');
    await pill.waitFor();
    assert.equal((await pill.locator('.play').innerText()).trim(), '2 updates');
    const [b, dock] = [(await p.locator('#ph-strip').boundingBox())!, (await p.locator('.dock').boundingBox())!];
    assert.ok(dock.y + dock.height <= b.y + 1, `dock ${JSON.stringify(dock)} line ${JSON.stringify(b)}`);
    await shot(p, 'os-phone-home');
    await p.click('[data-tab-to="kriya"]');
    await p.locator('#conv .k-upd').waitFor();
    await shot(p, 'os-phone-chat');
    await p.close();
  });

  test('not while one types in an app’s own page; then read in order, and gone in Classic too', async () => {
    const classic = await k.page('/');
    await classic.waitForFunction(() => /2 updates/.test(document.getElementById('updates-pill')!.textContent!));
    const p = await k.page('/universe');
    const pill = p.locator('#kriya .k-upd');
    await pill.waitFor();
    await p.click('.dock [data-id="test"]');
    await p.frameLocator('#win-test iframe').locator('[data-first]').click();
    const line = p.frameLocator('#win-test iframe').locator('[name="text"]').first();
    await line.waitFor();
    await shot(p, 'os-desktop');
    await line.click();
    await line.pressSequentially('half a line');
    await p.evaluate(() => (((window as any).__focus = true), dispatchEvent(new Event('focus'))));
    await p.waitForTimeout(3500);
    assert.deepEqual(said, [], 'somebody types there');
    await p.locator('#kriya .k-mark').first().click(); // gone elsewhere
    await pill.waitFor({ state: 'hidden', timeout: 12_000 });
    assert.deepEqual(said, TEXTS);
    await classic.waitForFunction(() => document.getElementById('updates-pill')!.hidden);
    assert.deepEqual(k.errors, []);
  });
});
