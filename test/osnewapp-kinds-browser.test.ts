import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { writePng } from '../server/osnewappicon.ts';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';
import { OFFERED } from '../web/help/offered.js';

// What each kind of app is asked, side by side: "How it is made" only for the native one on a Mac, "AI agents can use
// this app" only for the web one. The Mac is played. NEWAPP_SHOTS=<folder> keeps pictures.

const SHOTS = process.env.NEWAPP_SHOTS;
const icon = { glyph: 'box', colour: 'sea', png: `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}` };

for (const system of ['darwin', 'linux'] as const)
  describe(`Add New App on ${system === 'darwin' ? 'a Mac' : 'Linux'}`, { skip: needsChromium }, () => {
    let f: Awaited<ReturnType<typeof fakeNewApp>>;
    let b: Browser;
    before(async () => {
      f = await fakeNewApp({ home: tmpDir(`newapp-kinds-${system}`), system, swift: 'played', published: false });
      b = await launchChromium();
    });
    after(async () => (await b?.close(), f?.close()));
    const KINDS = [['web', /Publishable web app/, 'A shared list for our club'], ['desk', /Kriya desktop app/, 'A packing list'], ...(system === 'darwin' ? [['native', /Native OS app/, 'Tic tac toe in Swift'] as const] : [])] as const;

    for (const [theme, width, height] of [['light', 1280, 900], ['dark', 1280, 900], ['light', 390, 844], ['dark', 390, 844]] as const)
      test(`the form, ${theme}, ${width}`, async () => {
        const p = await b.newPage({ viewport: { width, height }, reducedMotion: 'reduce', colorScheme: theme });
        p.setDefaultTimeout(8000);
        const errors: string[] = [];
        p.on('pageerror', (e) => errors.push(e.message));
        await p.goto(`${f.url}/?theme=${theme}`);
        await p.waitForFunction('window.deskReady');
        for (const [kind, name, want] of KINDS) {
          await p.mouse.click(width - 60, height - 120, { button: 'right' });
          await p.getByRole('button', { name: 'Add New App' }).click();
          if (system === 'linux') assert.equal(await p.getByText('Swift').count(), 0);
          await p.getByRole('button', { name }).click();
          await p.getByLabel('What should it do?').fill(want);
          await p.getByLabel('Name', { exact: true }).fill('My app');
          assert.equal(await p.getByRole('group', { name: 'How it is made' }).count(), kind === 'native' ? 1 : 0, kind);
          assert.equal(await p.getByLabel(/AI agents can use this app/).count(), kind === 'web' && OFFERED ? 1 : 0, kind);
          if (kind === 'web' && OFFERED) await p.getByLabel(/AI agents can use this app/).check();
          assert.ok(await p.evaluate(() => [...document.querySelectorAll('dialog, .na')].every((e) => e.scrollWidth <= e.clientWidth + 1)), 'nothing sticks out');
          for (const at of ['top', 'end'] as const) {
            if (at === 'end') await p.getByRole('button', { name: 'Build it' }).scrollIntoViewIfNeeded();
            if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${system === 'darwin' ? 'mac' : 'linux'}-${kind}-${theme}-${width}-${at}.png`) });
          }
          await p.keyboard.press('Escape');
          await p.waitForFunction(() => !document.querySelector('dialog')); // every one: a replaced step may still be there
        }
        assert.deepEqual(errors, []);
        await p.close();
      });
    test('the server keeps to it as well', async () => {
      const make = async (o: object) => {
        const r = await f.call('create', { want: 'A shared list. Everybody signs in with Google.', icon, agents: true, lang: 'swift', ...o });
        if (r.app) await f.call('stop', { id: r.app.id });
        return [r.status, r.app?.lang, r.app?.agents];
      };
      assert.deepEqual(await make({ kind: 'web', name: 'Web' }), [200, null, true]);
      assert.deepEqual(await make({ kind: 'desk', name: 'Desk' }), [200, null, undefined]);
      assert.deepEqual(await make({ kind: 'native', name: 'Mac' }), system === 'darwin' ? [200, 'swift', undefined] : [503, undefined, undefined]);
    });
  });
