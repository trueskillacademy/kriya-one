import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { kriyaOne } from './universe-one.ts';

// Which view Kriya opens in, in a browser: the OS view for everybody until somebody chooses Classic, the switch in both
// Settings, the ways over and back, and what stands in the message box and which apps are open going along.

const OS = '.dock [data-id="workforce"]';
const CLASSIC = '#btn-universe:not([hidden])';

for (const [who, prepare] of [
  ['a new Kriya', undefined],
  ['a Kriya from before, last used in Classic, its OS view switched off', (home: string) => {
    fs.writeFileSync(path.join(home, '.one', 'osdesk.json'), JSON.stringify({ choice: 'done', view: 'classic', layout: { scene: 'paper' } }));
    fs.writeFileSync(path.join(home, '.one', 'universe.json'), JSON.stringify({ on: false }));
  }],
] as const) {
  describe(`The view Kriya opens in: ${who}`, () => {
    let k: Awaited<ReturnType<typeof kriyaOne>>;
    before(async () => void (k = await kriyaOne({ fresh: true, prepare })));
    after(async () => void (await k?.close()));
    const at = async (where: string) => {
      const p = await k.page(where);
      await p.waitForSelector(`${CLASSIC}, ${OS}`);
      const u = new URL(p.url());
      await p.close();
      return u.pathname + u.hash;
    };

    test('it opens in the OS view, and nothing of Classic is loaded first', async () => {
      const asked: string[] = [];
      const note = (r: any) => asked.push(new URL(r.url()).pathname);
      k.ctx.on('request', note);
      assert.equal(await at('/'), '/universe');
      k.ctx.off('request', note);
      assert.ok(!asked.includes('/api/state') || asked.indexOf('/universe') < asked.indexOf('/api/state'), asked.slice(0, 12).join(' '));
      assert.equal(await at('/#workers'), '/#workers', 'an address in Classic goes there');
      assert.equal(await at('/'), '/universe', 'and is no choice');
    });

    test('Classic, chosen in the OS view’s Settings, stays over a restart; the OS view, chosen in Classic’s, too', { timeout: 90_000 }, async () => {
      let p = await k.page('/');
      await p.click('.dock [data-id="settings"]');
      await p.locator('#win-settings [data-nav="look"]').first().click();
      const card = p.locator('#win-settings [data-card="view"]');
      await card.locator('[data-view="os"][aria-pressed="true"]').waitFor();
      await card.locator('[data-view="classic"]').click();
      await p.waitForURL(`${k.base}/`);
      await p.waitForSelector(CLASSIC);
      await p.waitForTimeout(500); // it doesn't come straight back
      assert.equal(new URL(p.url()).pathname, '/');
      await p.close();
      await k.restart();
      assert.equal(await at('/'), '/');
      p = await k.page('/setup#settings/look');
      await p.locator('[data-card="view"] [data-view="classic"][aria-pressed="true"]').waitFor();
      await p.locator('[data-card="view"] [data-view="os"]').click();
      await p.waitForURL(`${k.base}/universe`);
      await p.close();
      await k.restart();
      assert.equal(await at('/'), '/universe');
    });

    test('words not sent yet and open apps are there again after going over and back', { timeout: 60_000 }, async () => {
      const p = await k.page('/');
      await p.waitForSelector(OS);
      await p.click('.dock [data-id="files"]');
      await p.locator('#win-files').waitFor();
      await p.fill('#kriya textarea', 'Half a thought');
      await p.click('#back');
      await p.waitForURL(`${k.base}/`);
      await p.waitForFunction(() => (document.getElementById('input') as HTMLTextAreaElement)?.value === 'Half a thought');
      await p.fill('#input', 'Half a thought, longer');
      await p.click('#btn-universe');
      await p.waitForSelector(OS);
      await p.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('#kriya textarea')?.value === 'Half a thought, longer');
      await p.locator('#win-files').waitFor();
      await p.close();
      assert.deepEqual(k.errors, []);
    });
  });
}
