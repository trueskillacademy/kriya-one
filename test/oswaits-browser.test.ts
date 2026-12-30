import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { voiceKriya, type VoiceKriya } from './osvoice-one.ts';

// The desktop's card “Waiting for your yes” beside Kriya's window: both say the same, at the same time. A whole throwaway
// Kriya; the question is a real one of the test app (it asks before it sends). OSVOICE_SHOTS=<folder>: pictures.

describe('what waits for the person, on the desktop and in Kriya’s window', () => {
  let k: VoiceKriya;
  let p: Page;
  before(async () => {
    k = await voiceKriya();
    p = await k.os();
  });
  after(async () => void (await k?.close()));

  test('“Waiting for your yes” says what Kriya’s window says: a question of an app, an approval, and nothing', async () => {
    const card = p.locator('[data-w="approvals"]');
    const inWindow = p.locator('#kriya .k-below[data-asks]');
    await card.getByText('Nothing waits for you').waitFor();
    assert.equal(await inWindow.count(), 0);
    // An app asks before it sends something: in the window at once, and on the card with it, not at the next look.
    const o = await k.master('app_open', { app: 'test' });
    assert.ok(!o.error, JSON.stringify(o));
    const r = await k.master('app_do', { app: 'test', rev: o.rev, label: 'Sending', commands: [{ op: 'send', to: 'priya@example.com' }] });
    assert.equal(r.asked, true, JSON.stringify(r));
    await inWindow.waitFor();
    const words = (await inWindow.locator('b').first().textContent())!;
    await card.getByText(words).waitFor({ timeout: 2000 });
    assert.match((await card.textContent())!, /Answer it in Kriya’s window/);
    assert.equal(await card.locator('[data-act="yes"], [data-act="no"], [data-act="deny"]').count(), 0, 'it is answered where all its words are');
    await k.shot(p, 'waits-app-question');
    // One of Kriya's own as well: both are counted.
    const { approval_id } = await k.master('request_approval', { title: 'Publish the page?', details: 'For everyone with the link.' });
    await card.getByText('1 of 2').waitFor({ timeout: 2000 });
    await k.shot(p, 'waits-two');
    await p.waitForTimeout(450);
    await inWindow.locator('[data-act="no"]').click();
    await inWindow.waitFor({ state: 'detached' });
    await card.getByText('Publish the page?').waitFor({ timeout: 2000 });
    assert.doesNotMatch((await card.textContent())!, /1 of 2/);
    await p.waitForTimeout(450);
    await card.locator('[data-act="deny"]').click();
    await card.getByText('Nothing waits for you').waitFor({ timeout: 2000 });
    assert.equal((await k.master('get_approval', { approval_id })).status, 'changes');
  });

  test('no errors in the page', () => assert.deepEqual(k.errors, []));
});
