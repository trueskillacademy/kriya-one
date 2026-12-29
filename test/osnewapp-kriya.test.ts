import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { writePng } from '../server/osnewappicon.ts';

// One Kriya desktop app from "Add New App" to its first saved item, in a whole throwaway Kriya One: the real clicks and wizard record,
// a real worker session (its engine is a stand-in), the real tool start, opened from its icon.

test('a Kriya desktop app, made by a real Kriya One with a stand-in engine', { skip: needsChromium, timeout: 90_000 }, async () => {
  const own = tmpDir('t2-os-newapp');
  Object.assign(process.env, { HOME: own, TMUX_TMPDIR: own, KRIYA_HOST_HOME: path.join(own, 'host'), KRIYA_NATIVE_GUARD: process.env.NEWAPP_GUARD ?? 'unguarded', NODE_OPTIONS: `--import=${path.join(import.meta.dirname, 'fixtures', 'osnewapp', 'preload.mjs')}` });
  const { kriyaOne } = await import('./universe-one.ts');
  const k = await kriyaOne();
  try {
    const p = await k.page('/universe');
    const api = (call: string) => p.evaluate(async (c) => {
      const { panelFetch } = await import('/ui/panelauth.js' as any);
      const r = await panelFetch(`/api/os/newapp/${c}`);
      return { status: r.status, ...(await r.json()) };
    }, call);
    // As a person does it: the right click on the desktop, the kind, the words.
    await p.waitForSelector('.d-ico[data-id="files"]');
    await p.mouse.click(520, 640, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Add New App' }).click();
    await p.getByRole('button', { name: /Kriya desktop app/ }).click();
    await p.getByLabel('What should it do?').fill('A list for each order, with a tick when it is packed.');
    await p.getByLabel('Name', { exact: true }).fill('Packing list');
    const clicked = Date.now();
    await p.getByRole('button', { name: 'Build it' }).click();
    const icon = p.locator('.d-ico[title="Packing list"]'); // while it is built its label is how far it is
    await icon.waitFor({ state: 'attached' }); // at once; the app may open over it as soon as it is ready
    assert.equal((await k.ctx.request.post(`${k.base}/api/os/newapp/list`)).status() >= 400, true, 'not without the window’s own token');
    let a: any;
    const seen = new Set<string>();
    for (const t = Date.now(); Date.now() - t < 50_000; await new Promise((r) => setTimeout(r, 150))) {
      a = (await api('list')).apps[0];
      if (!a) continue;
      seen.add(`${a.state} ${a.step ?? ''}`.trim());
      if (['ready', 'failed'].includes(a.state)) break;
    }
    assert.equal(a.state, 'ready', `${JSON.stringify(a)}\n${k.log().slice(-1500)}`);
    console.log('states:', [...seen].join(' | '));
    assert.match(fs.readFileSync(path.join(k.home, 'tools', 'packing-list', 'app.js'), 'utf8'), /UPA\.onData/, 'sent back once, because it was not live');
    const rec = JSON.parse(fs.readFileSync(path.join(k.home, 'tools', 'packing-list', 'manifest.json'), 'utf8'));
    assert.equal(rec.publish?.stack ?? JSON.parse(fs.readFileSync(path.join(k.home, 'tools', 'packing-list', 'app.json'), 'utf8')).stack, 'kriya-tool');
    // The finished icon: one, and a click on it opens the app (it has opened by itself: nothing else was in front).
    const win = p.locator('.win:not(.off)', { hasText: 'Packing list' });
    await win.waitFor();
    await win.getByRole('button', { name: 'Close' }).first().click();
    await win.waitFor({ state: 'hidden' });
    await p.locator('.d-ico[title="Packing list"][data-state="ready"]').waitFor();
    assert.equal(await icon.count(), 1);
    if (process.env.NEWAPP_SHOTS) await p.screenshot({ path: path.join(process.env.NEWAPP_SHOTS, 'finished-icon.png') });
    // The picture the person picked (a tick on green, the first choice), on the desktop and in the window.
    const picked = await p.evaluate(async () => (await import('/ui/universe/icons.js' as any)).iconSrc('new:check:leaf'));
    assert.equal(await icon.locator('img').getAttribute('src'), picked);
    await icon.click();
    await win.waitFor();
    assert.equal(await win.locator('header img').first().getAttribute('src'), picked);
    console.log(`from the click to the opened app: ${Date.now() - clicked} ms`);
    const f = win.frameLocator('iframe:not([hidden])');
    await f.getByLabel('Item').fill('Blue mug');
    await f.getByRole('button', { name: 'Add' }).click();
    await f.locator('li', { hasText: 'Blue mug' }).waitFor();
    if (process.env.NEWAPP_SHOTS) await p.screenshot({ path: path.join(process.env.NEWAPP_SHOTS, 'real-kriya-app.png') });

    // Another icon, made by Kriya: from the icon's own menu; then on the desktop, in the open window and in the dock.
    await p.evaluate(() => (window as any).desk?.showDesktop?.(true));
    await p.keyboard.press('Escape');
    const min = win.getByRole('button', { name: 'Minimise Packing list' });
    if (await min.isVisible()) await min.click();
    await icon.click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Change icon' }).click();
    await p.getByRole('button', { name: 'Let Kriya make one' }).click();
    await p.getByRole('button', { name: 'Make it', exact: true }).click();
    await p.waitForFunction(() => document.querySelector('.d-ico[title="Packing list"] img')?.getAttribute('src')?.startsWith('data:image/png'), null, { timeout: 40_000 });
    const made = await icon.locator('img').getAttribute('src');
    assert.equal(await p.locator('.win header img.app-ic').evaluateAll((l, src) => l.some((i) => i.getAttribute('src') === src), made), true, 'in its window');
    await icon.click();
    await win.waitFor();
    assert.equal(await win.locator('header img').first().getAttribute('src'), made);
    assert.equal(await p.locator('#dock button[data-id="tool:packing-list"] img').getAttribute('src'), made, 'in the dock');
    assert.equal(await f.locator('li', { hasText: 'Blue mug' }).count(), 1, 'the app was not built again');
    if (process.env.NEWAPP_SHOTS) await p.screenshot({ path: path.join(process.env.NEWAPP_SHOTS, 'made-icon-os.png') });
    assert.deepEqual(k.errors, []);
  } finally {
    await k.close();
  }
});
