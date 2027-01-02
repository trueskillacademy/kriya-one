#!/usr/bin/env node
// The rest of what an app can ask for, on the same invisible screen: the icon in the bar, start with the computer, the
// microphone, a notification, a key combination. Every question is answered with Yes. Prints what the page was told.
//   node native-shell/try/more.mjs <shell>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPng } from '../../server/osnewappicon.ts';
import { readAppFile } from '../../server/osnewapprules.ts';
import { packApp, placesFor } from '../../server/osshellpack.ts';
import { saved, screen } from './screen.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-shell-more-'));
const WHAT = ['tray', 'autostart', 'microphone', 'shortcut', 'notifications'];
const js = `(async () => {
  const r = {};
  const keep = () => localStorage.setItem('r', JSON.stringify(r));
  const t = async (n, f) => { localStorage.setItem('now', n); try { r[n] = String(await f() ?? 'ok'); } catch (e) { r[n] = 'no: ' + e; } keep(); };
  r.here = Object.entries((await app.about()).may).filter(([, m]) => m.here).map(([k]) => k).join();
  await t('tray', () => app.tray([{ id: 'a', text: 'Do it' }], () => {}));
  await t('autostart', () => app.startWithComputer(true));
  await t('microphone', () => app.record.start({ microphone: true }));
  await t('shortcut', () => app.shortcut('Ctrl+Alt+R', () => { r.pressed = true; keep(); }));
  await t('notifications', () => app.notify('Hello', 'there'));
  r.done = true; keep();
})();`;
const made = await packApp({ system: 'linux', shell: path.resolve(process.argv[2]), icon: readPng(fs.readFileSync(new URL('../icons/icon.png', import.meta.url))), places: placesFor('linux', home, {}), app: readAppFile({ permissions: WHAT }, { name: 'More', slug: 'more' }), files: [{ rel: 'index.html', data: Buffer.from('<!doctype html><script src="a.js"></script>') }, { rel: 'a.js', data: Buffer.from(js) }] });
const s = await screen(home);
const c = spawn(made.open, [], { env: s.env, stdio: ['ignore', 'inherit', 'inherit'] });
const data = path.join(home, '.local/share/one.kriya.app.more');
const entry = path.join(home, '.config/autostart/one.kriya.app.more.desktop');
try {
  let r = null;
  const answered = new Set();
  for (const t = Date.now(); Date.now() - t < 30_000 && !r?.done && c.exitCode === null && !c.signalCode; await new Promise((ok) => setTimeout(ok, 200))) {
    r = JSON.parse(saved(data, 'r') ?? 'null');
    let all = [];
    try { all = s.xdo('search', '--onlyvisible', '--name', '^More$').split('\n'); } catch {}
    const q = all.slice(1).find((w) => !answered.has(w)) ?? null;
    if (q) {
      answered.add(q);
      s.xdo('windowfocus', '--sync', q);
      await new Promise((ok) => setTimeout(ok, 300));
      s.xdo('key', 'alt+y');
    }
  }
  s.xdo('key', 'ctrl+alt+r');
  await new Promise((ok) => setTimeout(ok, 800));
  const out = { ...JSON.parse(saved(data, 'r') ?? '{}'), questions: answered.size, autostartEntry: fs.existsSync(entry) && fs.readFileSync(entry, 'utf8').split('\n')[3], stillRuns: c.exitCode === null && !c.signalCode, ended: c.exitCode ?? c.signalCode };
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = out.stillRuns && out.done ? 0 : 1;
} finally {
  c.kill('SIGKILL');
  s.stop();
  await new Promise((ok) => setTimeout(ok, 200));
  fs.rmSync(home, { recursive: true, force: true });
}
