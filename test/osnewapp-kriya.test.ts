import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { writePng } from '../server/osnewappicon.ts';

// One Kriya desktop app from "Add New App" to its first saved item, in a whole throwaway Kriya One: the real wizard record,
// a real worker session (its engine is a stand-in), the real tool start, opened on the whiteboard.

test('a Kriya desktop app, made by a real Kriya One with a stand-in engine', { skip: needsChromium, timeout: 90_000 }, async () => {
  const own = tmpDir('t2-os-newapp');
  Object.assign(process.env, { HOME: own, TMUX_TMPDIR: own, KRIYA_HOST_HOME: path.join(own, 'host'), KRIYA_NATIVE_GUARD: 'unguarded', NODE_OPTIONS: `--import=${path.join(import.meta.dirname, 'fixtures', 'osnewapp', 'preload.mjs')}` });
  const { kriyaOne } = await import('./universe-one.ts');
  const k = await kriyaOne({ on: true });
  try {
    const p = await k.page('/universe');
    const api = (call: string, body?: unknown) => p.evaluate(async ([c, b]) => {
      const { panelFetch } = await import('/ui/panelauth.js' as any);
      const r = await panelFetch(`/api/os/newapp/${c}`, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) } : {});
      return { status: r.status, ...(await r.json()) };
    }, [call, body] as const);
    const png = `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}`;
    const made = await api('create', { kind: 'desk', name: 'Packing list', want: 'A list for each order, with a tick when it is packed.', icon: { glyph: 'box', colour: 'sea', png } });
    assert.equal(made.status, 200, JSON.stringify(made));
    assert.equal((await k.ctx.request.post(`${k.base}/api/os/newapp/list`)).status() >= 400, true, 'not without the window’s own token');
    let a: any;
    const seen = new Set<string>();
    for (const t = Date.now(); Date.now() - t < 50_000; await new Promise((r) => setTimeout(r, 150))) {
      a = (await api('list')).apps[0];
      seen.add(`${a.state} ${a.step ?? ''}`.trim());
      if (['ready', 'failed'].includes(a.state)) break;
    }
    assert.equal(a.state, 'ready', `${JSON.stringify(a)}\n${k.log().slice(-1500)}`);
    console.log('states:', [...seen].join(' | '));
    const rec = JSON.parse(fs.readFileSync(path.join(k.home, 'tools', 'packing-list', 'manifest.json'), 'utf8'));
    assert.equal(rec.publish?.stack ?? JSON.parse(fs.readFileSync(path.join(k.home, 'tools', 'packing-list', 'app.json'), 'utf8')).stack, 'kriya-tool');
    const opened = await k.master('canvas_open_tool', { tool: 'packing-list', title: 'Packing list' });
    console.log('opened:', JSON.stringify(opened).slice(0, 200));
    await p.click('.dock [data-id="canvas"]');
    await p.locator('#win-canvas .tab', { hasText: 'Packing list' }).click();
    const f = p.frameLocator('#win-canvas .tab-body > iframe:not([hidden])');
    await f.getByLabel('Item').fill('Blue mug');
    await f.getByRole('button', { name: 'Add' }).click();
    await f.locator('li', { hasText: 'Blue mug' }).waitFor();
    if (process.env.NEWAPP_SHOTS) await p.screenshot({ path: path.join(process.env.NEWAPP_SHOTS, 'real-kriya-app.png') });
    assert.deepEqual(k.errors, []);
  } finally {
    await k.close();
  }
});
