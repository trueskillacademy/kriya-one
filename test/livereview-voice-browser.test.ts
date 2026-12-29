import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { MIC } from './oshandsfree-cases.ts';
import { kriyaOne } from './universe-one.ts';

// Live review by voice, in the whole OS view: what is said to Kriya goes to the review in front and never to the chat, the box's
// own Speak writes into the box, and with the chat in full screen, where the review is not seen, the words are Kriya's.

describe('Live review: talking', { skip: needsChromium }, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  const sent: string[] = [];
  let words = '';
  before(async () => {
    k = await kriyaOne({
      testApps: false,
      main: path.join(import.meta.dirname, 'livereview-main.ts'),
      prepare: (home) => {
        const to = path.join(home, 'tools', 'calendar');
        fs.cpSync(path.join(import.meta.dirname, 'fixtures', 'livereview', 'calendar'), to, { recursive: true });
        fs.mkdirSync(path.join(to, 'state'), { recursive: true });
        fs.writeFileSync(path.join(to, 'state', 'events.json'), '[]');
      },
    });
    await k.ctx.addInitScript(MIC);
    await k.ctx.route('**/api/voice/status**', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
    await k.ctx.route('**/api/voice/tts**', (r) => r.fulfill({ status: 500, body: '' }));
    await k.ctx.route('**/api/voice/transcribe**', (r) => r.fulfill({ json: { text: words } }));
    await k.ctx.route('**/api/universe/say', (r) => (sent.push(r.request().postDataJSON().text), r.fulfill({ json: { ok: true } })));
  });
  after(async () => void (await k?.close()));
  // Between two parts: nothing is being recorded or written down any more.
  const phase = () => p.evaluate(async () => { const v = await import('/ui/voice.js' as any); return (v.voice.state === 'idle' ? v.handsFreeState().phase : v.voice.state) as string; });
  const listens = async () => {
    for (const end = Date.now() + 8000; (await phase()) !== 'listening'; await p.waitForTimeout(40)) assert.ok(Date.now() < end, `it listens: ${await phase()}`);
  };
  const say = async (t: string) => {
    await listens(); // the part before is written down
    words = t;
    await p.evaluate(() => (window as any).__say());
  };
  const told = async (n: number) => {
    for (const end = Date.now() + 8000; sent.length < n; await p.waitForTimeout(40)) assert.ok(Date.now() < end, `Kriya was told: ${sent}`);
  };
  const row = (t: string) => p.locator('.lr-c', { hasText: t });

  test('what is said goes to the review in front, one after the other', async () => {
    p = await k.page('/universe');
    await p.locator('.d-ico', { hasText: 'Calendar' }).first().click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Live review' }).click();
    await p.getByRole('button', { name: 'Open the copy' }).click();
    await p.frameLocator('iframe.lr-stage').frameLocator('iframe:not(.behind)').getByRole('heading', { name: 'Calendar' }).waitFor();
    await p.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().setWay('hands'));
    await say('write one.txt | 1');
    await row('one.txt').waitFor();
    await say('write two.txt | 1');
    await p.locator('.lr-c[data-state="done"]', { hasText: 'two.txt' }).waitFor();
    assert.deepEqual(sent, [], 'nothing went to the chat');
  });

  test('tapped, then said: it is the comment on that spot', async () => {
    await p.getByRole('button', { name: 'Tap a spot' }).click();
    await p.locator('.win.front .pn-bar').waitFor();
    const at = (await p.frameLocator('iframe.lr-stage').frameLocator('iframe:not(.behind)').getByRole('heading').first().boundingBox())!;
    await p.mouse.click(at.x + 10, at.y + 10);
    await p.locator('.pn-under', { hasText: '“Calendar” heading' }).waitFor();
    await say('write tapped.txt | 1');
    await p.locator('.lr-c[data-state="done"]', { hasText: 'tapped.txt' }).waitFor();
    await p.locator('.pn-note:visible').waitFor({ state: 'detached' });
    await p.locator('.win.front .pn-bar').getByRole('button', { name: 'Done' }).click();
    assert.deepEqual(sent, [], 'nothing went to the chat');
  });

  test('Speak writes into the box until Stop; Send takes the last words along', async () => {
    await p.locator('.lr .na-speak').click();
    await p.locator('.lr .na-said', { hasText: 'Listening' }).waitFor();
    await say('write three.txt');
    await p.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.lr-say textarea')!.value.includes('three.txt'));
    await say('| 1');
    const box = () => p.getByLabel('What should be different?').inputValue();
    for (const end = Date.now() + 5000; (await box()) !== 'write three.txt | 1'; await p.waitForTimeout(40)) assert.ok(Date.now() < end, `in the box: “${await box()}”, ${await phase()}, ${await p.locator('.lr .na-said').textContent()}, sent ${sent}`);
    assert.equal(await row('three.txt').count(), 0, 'not sent by itself');
    await p.locator('.lr-say').getByRole('button', { name: 'Send' }).click();
    await p.locator('.lr-c[data-state="done"]', { hasText: 'three.txt' }).waitFor();
    await listens(); // Kriya's hands-free is back
    assert.deepEqual(sent, []);
  });

  test('the chat in full screen has the words; back again, the review has them; switched off, Kriya has them', async () => {
    await p.getByRole('button', { name: 'Chat in full screen' }).click();
    await p.getByRole('button', { name: 'Leave full screen' }).waitFor();
    await say('how are you');
    await told(1);
    assert.deepEqual(sent, ['how are you']);
    assert.equal(await row('how are you').count(), 0);
    await p.getByRole('button', { name: 'Leave full screen' }).click();
    await p.locator('.lr-badge').click(); // the review is in front
    await say('write four.txt | 1');
    await row('four.txt').waitFor();
    await p.getByLabel('What I say goes here').uncheck();
    await say('and you');
    await told(2);
    assert.deepEqual(sent, ['how are you', 'and you']);
    assert.equal(await row('and you').count(), 0);
    assert.deepEqual(k.errors, []);
  });
});
