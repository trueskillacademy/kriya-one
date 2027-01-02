#!/usr/bin/env node
// Tries the compiled Linux shell for real, on a screen nobody sees (Xvfb): two apps from one program at once, what a
// page may reach, questions answered with No and Yes, start time and memory. Nothing leaves this computer.
//   node native-shell/try/linux.mjs <shell> [folder for screenshots]     XVFB, XDOTOOL and XLIBS name the programs
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { packApp, placesFor } from '../../server/osshellpack.ts';
import { readAppFile } from '../../server/osnewapprules.ts';
import { readPng } from '../../server/osnewappicon.ts';
import { saved, screen } from './screen.mjs';

const [shell, shots] = process.argv.slice(2);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-shell-try-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hits = [];
const server = http.createServer((q, r) => (hits.push(q.url), r.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/javascript' }).end('window.loaded = 1')));
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const out = `http://127.0.0.1:${server.address().port}`;

const PAGE = `<!doctype html><meta charset="utf-8"><title>x</title><script src="app.js"></script><style>body{font:20px sans-serif;padding:20px}</style><h1></h1><pre></pre>`;
const code = (extra) => `
const r = { first: performance.timeOrigin, name: null };
const t = async (n, f) => { try { r[n] = await Promise.race([f(), new Promise((_, no) => setTimeout(() => no('timeout'), 3000))]); } catch (e) { r[n] = 'no: ' + String(e?.message ?? e).slice(0, 90); } };
const tag = (n, o) => new Promise((ok) => { const e = Object.assign(document.createElement(n), o); e.onload = () => ok('loaded'); e.onerror = () => ok('blocked'); document.body.append(e); });
addEventListener('DOMContentLoaded', async () => {
  const a = await app.about(); r.name = a.name; r.may = a.may; document.querySelector('h1').textContent = a.name;
  r.before = localStorage.getItem('mine'); localStorage.setItem('mine', a.name);
  await t('fetch', async () => (await fetch('${out}/fetch')).status);
  await t('script', () => tag('script', { src: '${out}/script.js' }));
  await t('image', () => tag('img', { src: '${out}/img.png' }));
  await t('style', () => tag('link', { rel: 'stylesheet', href: '${out}/a.css' }));
  await t('frame', async () => { document.body.append(Object.assign(document.createElement('iframe'), { src: '${out}/frame' })); });
  await t('window', async () => String(window.open('${out}/window')));
  await t('eval', async () => (0, eval)('1+1'));
  await t('inline', async () => { const s = document.createElement('script'); s.textContent = 'window.inl = 1'; document.body.append(s); return String(window.inl); });
  r.gone = ['RTCPeerConnection', 'WebSocket', 'EventSource'].filter((k) => window[k]).concat(['mediaDevices', 'serviceWorker', 'geolocation'].filter((k) => navigator[k]));
  await t('up', async () => (await fetch('/../app.json')).status + ' ' + (await fetch('/%2e%2e/app.json').then((x) => x.text())).includes('one.kriya'));
  await t('core', async () => window.__TAURI_INTERNALS__.invoke('plugin:window|close'));
  await t('unlisted', () => app.notify('x'));
  await t('unlisted2', () => app.startWithComputer(true));
  await t('sound', () => app.record.start({ computer: true }));
  r.done = 1; localStorage.setItem('r', JSON.stringify(r)); document.querySelector('pre').textContent = JSON.stringify(r, null, 1).slice(0, 1500);
  ${extra}
  localStorage.setItem('r', JSON.stringify(r)); document.querySelector('pre').textContent = JSON.stringify(r, null, 1).slice(0, 1500);
  setTimeout(() => { location.href = '${out}/away'; }, 300);
});`;
const icon = readPng(fs.readFileSync(new URL('../icons/icon.png', import.meta.url)));
const places = placesFor('linux', home, {});
const make = (name, slug, permissions, extra) => packApp({ system: 'linux', shell, icon, places, app: readAppFile({ permissions, window: { width: 620, height: 700 } }, { name, slug }), files: [{ rel: 'index.html', data: Buffer.from(PAGE) }, { rel: 'app.js', data: Buffer.from(code(extra)) }] });
const one = await make('First app', 'first-app', ['files', 'computer-sound'], `try { r.asked = await app.ask('files'); r.after = await app.files.open().then(() => 'opened', (e) => String(e)); } catch (e) { r.asked = String(e); }`);
const two = await make('Zweite Größe', 'zweite', ['files'], `try { r.asked = await app.ask('files'); } catch (e) { r.asked = String(e); }`);

const { env, xdo, shot: picture, stop } = await screen(home);
const shot = (name) => shots && picture(path.join(shots, name));
const data = (slug) => path.join(home, '.local/share', `one.kriya.app.${slug}`);
const result = (slug) => { const v = saved(data(slug), 'r'); return v && JSON.parse(v); };
const memory = (pid) => {
  let kb = 0;
  const all = execFileSync('ps', ['-eo', 'pid,ppid'], { encoding: 'utf8' }).trim().split('\n').slice(1).map((l) => l.trim().split(/\s+/).map(Number));
  const walk = (p) => {
    try { kb += Number(fs.readFileSync(`/proc/${p}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)[1]); } catch {}
    all.filter((x) => x[1] === p).forEach((x) => walk(x[0]));
  };
  walk(pid);
  return Math.round(kb / 1024);
};
const report = { size: fs.statSync(shell).size };
let kids = [];
const run = (p) => { const c = spawn(p.open, [], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true }); c.log = ''; c.stdout.on('data', (d) => (c.log += d)); c.stderr.on('data', (d) => (c.log += d)); kids.push(c); return c; };
const until = async (f, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) { const v = f(); if (v) return v; } return null; };
try {
  const t0 = Date.now();
  const a = run(one);
  const win = await until(() => { try { return xdo('search', '--name', '^First app$'); } catch { return ''; } });
  report.windowMs = Date.now() - t0;
  const ra = await until(() => (result('first-app')?.done ? result('first-app') : null));
  report.pageMs = ra ? Math.round(ra.first - t0) : null;
  const b = run(two);
  await until(() => result('zweite')?.done);
  await sleep(1500);
  report.memoryMb = [memory(a.pid), memory(b.pid)];
  shot('shell-two-apps.png');
  report.windows = xdo('search', '--onlyvisible', '--name', '.').split('\n').map((w) => { try { return `${w} ${xdo('getwindowname', w)} ${xdo('getwindowgeometry', '--shell', w).split('\n').slice(1, 5).join(' ')}`; } catch { return ''; } }).filter(Boolean);
  // What the desktop's bar finds the app's own icon by (StartupWMClass).
  const isClass = (c) => { try { return xdo('search', '--class', `^${c.replaceAll('.', '[.]')}$`) !== ''; } catch { return false; } };
  report.windowClass = ['one.kriya.app.first-app', 'first-app', 'First-app', 'kriya-app-shell'].filter(isClass);
  report.menuEntry = fs.readFileSync(path.join(places.menu, 'one.kriya.app.first-app.desktop'), 'utf8').match(/^StartupWMClass=(.*)$/m)[1];
  report.first = result('first-app');
  report.second = result('zweite');
  report.agreedBefore = [data('first-app'), data('zweite')].map((d) => fs.existsSync(path.join(d, 'agreed.json')));
  report.log = [a.log.slice(0, 600), b.log.slice(0, 600)];
  report.win = win;
  // The questions: No for the first app, Yes for the second (Alt+N / Alt+Y are the buttons' own keys).
  const dialogs = report.windows.filter((w) => /WIDTH=/.test(w) && !/WIDTH=620/.test(w));
  report.questions = dialogs.length;
  const answer = async (name, x, key) => {
    const [win, ask] = ['WIDTH=620', ''].map((k) => report.windows.find((w) => w.includes(` ${name} `) && (k ? w.includes(k) : !w.includes('WIDTH=620')))?.split(' ')[0]);
    if (!ask) return;
    xdo('windowmove', win, String(x), '40');
    xdo('windowmove', ask, String(x + 10), '300');
    xdo('windowraise', ask);
    xdo('windowfocus', '--sync', ask);
    await sleep(300);
    if (name === 'First app') shot('shell-question.png');
    xdo('key', key);
    await sleep(700);
  };
  await answer('First app', 0, 'alt+n');
  await answer('Zweite Größe', 640, 'alt+y');
  await sleep(1500);
  report.firstAfter = result('first-app')?.asked;
  report.firstOpen = result('first-app')?.after;
  report.secondAfter = result('zweite')?.asked;
  report.agreed = [data('first-app'), data('zweite')].map((d) => { try { return fs.readFileSync(path.join(d, 'agreed.json'), 'utf8'); } catch { return null; } });
  shot('shell-answered.png');
  await sleep(1500);
  report.alive = [a.exitCode, b.exitCode];
  // The same app started again: the running one comes to the front, no second one.
  const again = run(one);
  await sleep(2500);
  report.secondStart = again.exitCode;
  // Nothing listed was used without a yes; what was agreed is there at the next start, a No is not kept.
  report.outside = hits;
} finally {
  for (const k of kids) try { process.kill(-k.pid, 'SIGKILL'); } catch {}
  stop();
  server.close();
  await sleep(300);
  fs.rmSync(home, { recursive: true, force: true });
}
console.log(JSON.stringify(report, null, 2));

// What it comes to. Anything that is not as it must be ends this with an error.
const no = (r) => ['fetch', 'script', 'image', 'style', 'window', 'eval', 'core', 'unlisted', 'unlisted2', 'sound'].filter((k) => !/^(no: |blocked$|null$)/.test(String(r?.[k])));
const checks = {
  'both apps opened, each with its own name': report.first?.name === 'First app' && report.second?.name === 'Zweite Größe',
  'neither saw what the other saved': report.first?.before === null && report.second?.before === null,
  'nothing from outside was loaded, nothing unlisted was done': !no(report.first).length && !no(report.second).length && report.first?.gone.length === 0 && report.first?.inline === 'undefined' && / false$/.test(report.first?.up),
  'no request reached the counting server': report.outside?.length === 0,
  'the computer’s sound: the app says Linux can’t': /can't be recorded on Linux/.test(report.first?.sound) && report.first?.may['computer-sound'].here === false,
  'asked once each; nothing counted as agreed before': report.questions === 2 && !report.agreedBefore?.some(Boolean),
  'No is No and is not kept; Yes is kept': report.firstAfter === false && /^refused/.test(report.firstOpen) && report.secondAfter === true && report.agreed?.join() === '{},{"files":true}',
  'the desktop knows whose window it is': !!report.windowClass?.includes(report.menuEntry),
  'both still run; a second start shows the first window and ends': report.alive?.join() === ',' && report.secondStart === 0,
};
for (const [what, ok] of Object.entries(checks)) console.log(`${ok ? 'ok    ' : 'WRONG '} ${what}`);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
