import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// Add New App > Native OS app when Kriya runs on Linux: what the computer lacks, what Linux can't do, and taking the
// program away again. NEWAPP_SHOTS=<folder> keeps pictures.

const SHOTS = process.env.NEWAPP_SHOTS;
describe('native apps on Linux, in the page', { skip: needsChromium }, () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let b: Browser;
  const lacks = { now: null as any };
  const none = { text: 'Native apps on Linux need WebKitGTK 4.1, and this computer does not have it. Install the package libwebkit2gtk-4.1-0, then try again.', command: 'sudo apt install libwebkit2gtk-4.1-0', url: null };
  before(async () => {
    f = await fakeNewApp({ home: tmpDir('newapp-linux-page'), system: 'linux', lacks });
    b = await launchChromium();
  });
  after(async () => (await b?.close(), f?.close()));
  for (const [theme, width, height] of [['light', 1280, 900], ['dark', 1280, 900], ['light', 390, 844], ['dark', 390, 844]] as const)
    test(`${theme}, ${width}`, async () => {
      const p = await b.newPage({ viewport: { width, height }, reducedMotion: 'reduce', colorScheme: theme });
      p.setDefaultTimeout(8000);
      const errors: string[] = [];
      p.on('pageerror', (e) => errors.push(e.message));
      const shot = async (name: string) => {
        assert.ok(await p.evaluate(() => [...document.querySelectorAll('dialog, .na')].every((e) => e.scrollWidth <= e.clientWidth + 1)), 'nothing sticks out');
        if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `linux-${name}-${theme}-${width}.png`) });
      };
      const cards = async () => {
        await p.mouse.click(width - 60, height - 120, { button: 'right' });
        await p.getByRole('button', { name: 'Add New App' }).click();
      };
      const tell = async (name: string, want: string) => {
        await p.getByLabel('What should it do?').fill(want);
        await p.getByLabel('Name', { exact: true }).fill(name);
        await p.getByRole('button', { name: 'Build it' }).click();
      };
      const state = (name: string, s: string) => p.locator(`.ico[data-state="${s}"]`, { hasText: name }).waitFor();

      await f.call('parts/remove', { id: 'base' });
      const asked = f.down.asked;
      lacks.now = none;
      await p.goto(`${f.url}/?theme=${theme}`);
      await p.waitForFunction('window.deskReady');
      await cards();
      await p.getByText('Needs one more part on this computer').waitFor();
      await p.getByRole('button', { name: /Native OS app/ }).click();
      await p.getByRole('heading', { name: 'Linux apps need one more part' }).waitFor();
      await p.getByText('sudo apt install libwebkit2gtk-4.1-0', { exact: true }).waitFor();
      await shot('lacks');
      await p.getByRole('button', { name: 'Try again' }).click();
      await p.getByText('It is not there yet.').waitFor();
      assert.equal(f.down.asked, asked, 'nothing was downloaded');
      lacks.now = null;
      await p.getByRole('button', { name: 'Try again' }).click();
      await p.getByRole('button', { name: 'Download' }).click();
      await p.getByRole('heading', { name: 'Tell Kriya about it' }).waitFor();

      const call = `Calls ${theme} ${width}`;
      await tell(call, 'Record my voice and the computer’s sound in a call.');
      await state(call, 'question');
      await p.locator('.ico', { hasText: call }).click();
      await p.getByText('recording what this computer plays. That is not possible on Linux.').waitFor();
      await shot('no-sound');
      await p.getByRole('button', { name: 'Make it without' }).click();
      await state(call, 'building');
      f.job.good();
      f.job.end('done');
      await state(call, 'ready');

      const id = (await f.call('list')).apps.find((a: any) => a.name === call).id;
      const remove = () => p.evaluate(async (i) => (await import('/ui/universe/newapp/newapp.js' as any)).removeProgram((window as any).desk, `newapp:${i}`), id);
      await remove();
      await p.getByRole('heading', { name: `Remove ${call}?` }).waitFor();
      await p.getByLabel('Also delete what was saved in it').waitFor();
      assert.equal(await p.getByLabel('Also delete what was saved in it').isChecked(), false);
      await shot('remove');
      await p.getByRole('button', { name: 'Cancel' }).click();
      assert.equal((await f.call('list')).apps.length, 1);
      await remove();
      await p.getByRole('button', { name: 'Remove', exact: true }).click();
      await p.locator('.ico', { hasText: call }).waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
      await p.close();
    });
  test('the file is not at its address yet: said calmly, and another kind can be picked', async () => {
    await f.call('parts/remove', { id: 'base' });
    f.down.status = 404;
    const p = await b.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    p.setDefaultTimeout(8000);
    try {
      await p.goto(`${f.url}/`);
      await p.waitForFunction('window.deskReady');
      await p.mouse.click(1220, 780, { button: 'right' });
      await p.getByRole('button', { name: 'Add New App' }).click();
      await p.getByRole('button', { name: /Native OS app/ }).click();
      await p.getByRole('button', { name: 'Download' }).click();
      await p.getByText('The parts are not available yet. Nothing was downloaded.').first().waitFor();
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'linux-not-online.png') });
      await p.locator('.na-ready [data-later], .na-note').first().waitFor();
      assert.equal(await p.getByText(/error|failed/i).count(), 0);
      assert.equal((await f.call('list')).apps.length, 0);
    } finally {
      f.down.status = 200;
      await p.close();
    }
  });
});
