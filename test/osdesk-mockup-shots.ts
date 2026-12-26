// Pictures of the approved mockup at the sizes of the OS view's own, to lay side by side. Dev only.
//   node test/osdesk-mockup-shots.ts <mockup folder> <pictures folder>
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchChromium } from './fixtures.ts';

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error('usage: node test/osdesk-mockup-shots.ts <mockup folder> <pictures folder>');
const page = pathToFileURL(path.join(from, 'index.html')).href;
const browser = await launchChromium();
const one = async (hash: string, name: string, width: number, height: number, dark: boolean) => {
  const p = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
  await p.goto(`${page}${hash}`);
  await p.waitForTimeout(700);
  if (dark) await p.evaluate(() => (0, eval)("setTheme('dark')"));
  await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(to, `mock-${name}-${width}x${height}-${dark ? 'dark' : 'light'}.png`) });
  await p.close();
};
const jobs = [];
for (const dark of [false, true]) {
  for (const [w, h] of [[1280, 720], [1440, 900], [1920, 1080]] as const) jobs.push(one('#os', 'desktop', w, h, dark));
  for (const [w, h] of [[390, 844], [360, 740]] as const) jobs.push(one('#os,phone', 'phone', w, h, dark));
}
await Promise.all(jobs);
await browser.close();
console.log(`${jobs.length} pictures in ${to}`);
