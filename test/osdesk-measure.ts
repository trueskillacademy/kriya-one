// How fast the OS view opens and moves with a processor slowed 4 times, and pictures of a full desktop to lay beside the
// mockup's. The sample data is served by the browser's own routes here, never by the product. Dev only, about a minute.
//   node test/osdesk-measure.ts <pictures folder>
import path from 'node:path';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

const to = process.argv[2]!;
const k = await kriyaOne({ on: true, testApps: false });
const at = (h: number, m: number) => new Date(new Date().setHours(h, m, 0, 0) + 86_400_000).toISOString();
const TOOLS = ['hum-remix:Hum Remix', 'home-audio:Home Audio', 'web-browser:Web Browser', 'music-player:Music', 'studio-3d:3D Studio', 'lesson-studio:Lesson Studio', 'narration-to-video:Narration to Video', 'spark-temperatures:Spark Temperatures', 'instagram:Instagram'].map((t) => ({ slug: t.split(':')[0], name: t.split(':')[1], about: '' }));
const WIDGETS = {
  tools: 'x', clock: {}, workers: { working: 2, waiting: 1, list: [{ id: '1', name: 'Photo names', state: 'waiting' }, { id: '2', name: 'Fair film', state: 'working' }, { id: '3', name: 'Shop page', state: 'working' }] },
  approvals: { count: 2, list: [{ id: 'a1', title: 'Rename 214 photos', details: 'Photo names is waiting', warned: false }] }, autos: { list: [{ id: '1', name: 'Weekly stock check', at: at(11, 0) }, { id: '2', name: 'Answer drafts for the inbox', at: at(14, 30) }, { id: '3', name: 'Copy of all files', at: at(18, 0) }] },
  usage: { fiveHour: { utilization: 42, resetsAt: Date.now() / 1000 + 7200 }, sevenDay: { utilization: 63, resetsAt: Date.now() / 1000 + 200_000 } }, heat: { gpu: [55, 57, 56, 60, 63, 61, 62, 61], cpu: [48, 50, 49, 53, 55, 52, 53, 52] },
  playing: { item: 'c1', title: 'Slow Lantern', artist: 'Paper Harbour', playing: true, index: 0, count: 5 },
};
async function full(p: Page) {
  await p.route('**/api/os/desk/state*', async (r) => {
    const res = await r.fetch();
    const j = await res.json();
    await r.fulfill({ response: res, json: { ...j, layout: { scene: 'valley', quiet: false, icons: {}, widgets: null }, parts: { ...j.parts, tool: true }, tools: TOOLS } });
  });
  await p.route('**/api/os/desk/widgets*', async (r) => {
    const real = await (await r.fetch()).json();
    await r.fulfill({ json: { ...WIDGETS, usage: real.usage ?? WIDGETS.usage } });
  });
}
const shot = (p: Page, name: string) => p.screenshot({ path: path.join(to, `${name}.png`) });

async function frames(p: Page, act: () => Promise<void>) {
  await p.evaluate(() => {
    const w = window as any;
    w.__f = [];
    w.__go = true;
    const f = (t: number) => (w.__f.push(t), w.__go && requestAnimationFrame(f));
    requestAnimationFrame(f);
  });
  await act();
  const f = await p.evaluate(() => (((window as any).__go = false), (window as any).__f as number[]));
  const gaps = f.slice(1).map((t, i) => t - f[i]!).sort((a, b) => a - b);
  return `${Math.round((1000 * gaps.length) / (f.at(-1)! - f[0]!))} frames a second, slowest ${Math.round(gaps.at(-1)!)} ms`;
}

try {
  const ctx = await k.ctx.browser()!.newContext({ viewport: { width: 1440, height: 900 }, storageState: await k.ctx.storageState(), permissions: ['microphone'], reducedMotion: 'no-preference' });
  // ---- speed
  const p = await ctx.newPage();
  await full(p);
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  for (const what of ['first opening', 'second opening']) {
    await p.goto(`${k.base}/universe`);
    const ms = await p.evaluate(() => new Promise<string>((ok) => {
      let icons = 0;
      const look = () => {
        if (!icons && document.querySelector('.d-ico')) icons = performance.now();
        document.querySelector('.wg') ? ok(`icons after ${Math.round(icons)} ms, widgets after ${Math.round(performance.now())} ms`) : requestAnimationFrame(look);
      };
      look();
    }));
    console.log(`${what}, processor 4 times slower: ${ms}`);
  }
  await p.waitForTimeout(800);
  console.log('at rest:', await frames(p, () => p.waitForTimeout(1000)));
  const b = (await p.locator('.d-ico').first().boundingBox())!;
  console.log('dragging an icon:', await frames(p, async () => {
    await p.mouse.move(b.x + 40, b.y + 30);
    await p.mouse.down();
    for (let i = 1; i <= 60; i++) await p.mouse.move(b.x + 40 + i * 7, b.y + 30 + i * 3);
    await p.mouse.up();
  }));
  const wall = await p.evaluate(async () => {
    const { paintWall, SCENES } = await import('/ui/universe/art.js' as any);
    const c = document.createElement('canvas');
    return Object.keys(SCENES).map((s) => {
      const t = performance.now();
      paintWall(c, s, false, 1440, 900);
      return `${s} ${Math.round(performance.now() - t)} ms`;
    }).join(', ');
  });
  console.log('drawing the wallpaper:', wall);
  console.log('opening an app and back to the desktop:', await frames(p, async () => {
    await p.click('.dock [data-id="workers"]');
    await p.waitForTimeout(500);
    await p.click('.dock [data-id="desk"]');
    await p.waitForTimeout(500);
  }));
  await p.close();
  // ---- pictures, one after the other: the OS view is open in one window at a time
  for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080], [390, 844], [360, 740]]) for (const mode of ['light', 'dark']) {
    const q = await ctx.newPage();
    await q.emulateMedia({ colorScheme: mode as 'light' | 'dark', reducedMotion: 'reduce' });
    await q.setViewportSize({ width: width!, height: height! });
    await full(q);
    await q.goto(`${k.base}/universe`);
    await q.waitForSelector('[data-w="playing"]', { state: 'attached' });
    await q.waitForTimeout(600);
    await shot(q, `full-${width! < 700 ? 'phone' : 'desktop'}-${width}x${height}-${mode}`);
    if (width === 1280) {
      await q.click('.dock [data-id="workers"]');
      await q.locator('#win-workers .tab').first().waitFor();
      await q.waitForTimeout(300);
      await shot(q, `full-window-${mode}`);
      await q.click('.dock [data-id="desk"]');
      await q.waitForTimeout(200);
      await q.mouse.click(430, 600, { button: 'right' });
      await q.waitForTimeout(150);
      await shot(q, `full-menu-${mode}`);
      await q.getByRole('menuitem', { name: 'Add widget' }).click();
      await q.waitForTimeout(200);
      await shot(q, `full-widgets-${mode}`);
      await q.keyboard.press('Escape');
      await q.mouse.click(430, 600, { button: 'right' });
      await q.getByRole('menuitem', { name: 'Change wallpaper' }).click();
      await q.waitForTimeout(300);
      await shot(q, `full-walls-${mode}`);
    }
    await q.close();
  }
} finally {
  await k.close();
}
process.exit(0);
