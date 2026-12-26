// Does the OS view's page start at all? A few seconds, before the long browser tests. Dev only.
//   node test/osdesk-smoke.ts [picture.png] [width] [height] [dark]
import { kriyaOne } from './universe-one.ts';

const [shot, width = '1440', height = '900', look] = process.argv.slice(2);
const k = await kriyaOne({ on: true, testApps: false });
let code = 1;
try {
  const p = await k.ctx.newPage();
  await p.setViewportSize({ width: Number(width), height: Number(height) });
  if (look === 'dark') await p.emulateMedia({ colorScheme: 'dark' });
  const said: string[] = [];
  p.on('pageerror', (e) => said.push(`page error: ${e.stack ?? e.message}`));
  p.on('console', (m) => ['error', 'warning'].includes(m.type()) && said.push(`${m.type()}: ${m.text()}`));
  p.on('response', (r) => r.status() >= 400 && said.push(`${r.status()} ${r.url()}`));
  await p.goto(`${k.base}/universe`);
  const there = await p.waitForSelector('.wg', { timeout: 6000 }).then(() => true, () => false);
  await p.waitForTimeout(600);
  if (shot) await p.screenshot({ path: shot });
  console.log(there ? 'the desktop is there' : 'NO DESKTOP', said.length ? `\n${said.join('\n')}` : '(console clean)');
  code = there && !said.length ? 0 : 1;
} finally {
  await k.close();
}
process.exit(code);
