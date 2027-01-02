#!/usr/bin/env node
// Tries the compiled Windows shell for real, with Kriya's own code: makes the sample "Voice notes" for a person whose
// name has spaces and other letters, starts it, looks whether its window and its page came up, answers its questions,
// changes it while it is open and after, and removes it.
//   node native-shell\try\windows.mjs <shell.exe> [folder for screenshots]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPng } from '../../server/osnewappicon.ts';
import { readAppFile, readWebFiles } from '../../server/osnewapprules.ts';
import { needsHere } from '../../server/osshellneeds.ts';
import { dataOf, packApp, placesFor, unpackApp } from '../../server/osshellpack.ts';

const [shell, shots] = process.argv.slice(2);
if (process.platform !== 'win32' || !shell) throw new Error('on Windows: node native-shell\\try\\windows.mjs <shell.exe> [folder for screenshots]');
const here = path.join(import.meta.dirname, '..');
// By its long name: TEMP may say RUNNER~1, and a Start menu entry says it in full.
const home = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-shell-try-'))), 'Łukasz van den Berg');
const local = path.join(home, 'AppData', 'Local');
fs.mkdirSync(local, { recursive: true });
const places = placesFor('win32', home, {});
const env = { ...process.env, LOCALAPPDATA: local };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(400)) { const v = f(); if (v) return v; } return null; };
const look = (what, ...a) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'windows-look.ps1'), '-Do', what, ...a], { encoding: 'utf8', timeout: 60_000 }).trim();
const windows = (pid) => look('windows', '-Id', String(pid)).split(/\r?\n/).filter(Boolean).map((l) => l.split('\t')).map(([id, kind, title]) => ({ id, kind, title }));
/** Windows' own question box. */
const question = (pid) => windows(pid).find((w) => w.kind === '#32770');
const shot = (name) => { if (shots) try { look('shot', '-File', path.resolve(shots, name)); } catch (e) { console.log(`no picture ${name}: ${e.message.split('\n')[0]}`); } };
if (shots) fs.mkdirSync(shots, { recursive: true });

const icon = readPng(fs.readFileSync(path.join(here, 'icons', 'icon.png')));
const files = readWebFiles(path.join(here, 'sample', 'web'));
const app = readAppFile(JSON.parse(fs.readFileSync(path.join(here, 'sample', 'native.json'), 'utf8')), { name: 'Voice notes', slug: 'voice-notes' });
const pack = (a = app, f = files) => packApp({ system: 'win32', shell: path.resolve(shell), app: a, files: f, icon, places });
const agreed = () => { try { return JSON.parse(fs.readFileSync(path.join(local, app.id, 'agreed.json'), 'utf8')); } catch { return {}; } };
const kids = [];
const start = (file) => { const c = spawn(file, [], { env, cwd: path.dirname(file), stdio: 'ignore' }); kids.push(c); return c; };
const end = async (c) => { if (c.exitCode === null && c.signalCode === null) { const gone = new Promise((r) => c.once('exit', r)); spawnSync('taskkill.exe', ['/PID', String(c.pid), '/T', '/F']); await gone; } };

let wrong = 0;
const check = (what, ok, more = '') => { if (!ok) wrong++; console.log(`${ok ? 'ok    ' : 'WRONG '} ${what}${more ? `: ${more}` : ''}`); };
try {
  const needs = needsHere();
  check('WebView2 is found the way Kriya looks for it', needs === null, needs?.text);
  const made = await pack();
  check('the program has the app’s name', look('version', '-File', made.open) === 'Voice notes');
  const link = path.join(places.menu, 'Voice notes.lnk');
  check('its Start menu entry leads to it', fs.existsSync(link) && look('link', '-File', link) === made.open, fs.existsSync(link) ? look('link', '-File', link) : 'there is none');
  const other = await pack(readAppFile({}, { name: '时间 Größe', slug: 'other' }));
  const otherLink = path.join(places.menu, '时间 Größe.lnk');
  check('also one with other letters', fs.existsSync(otherLink) && look('link', '-File', otherLink) === other.open);

  const t = Date.now();
  const a = start(made.open);
  check('its window comes up', !!(await until(() => a.exitCode === null && windows(a.pid).find((w) => w.title === 'Voice notes' && w.kind !== '#32770'), 60_000)), `${Date.now() - t} ms`);
  // The page asks for its key combination as soon as it runs: the question is the proof that page and program talk.
  const asked = await until(() => question(a.pid), 60_000);
  check('its page runs: it asks its first question', !!asked);
  shot('windows-question.png');
  for (const what of ['shortcut', 'tray']) {
    const q = await until(() => question(a.pid), 20_000);
    if (q) look('yes', '-Window', q.id);
    check(`Yes is kept (${what})`, !!(await until(() => agreed()[what] === true, 20_000)));
  }
  await sleep(1500);
  shot('windows-open.png');

  const second = start(made.open);
  check('a second start ends by itself', (await until(() => second.exitCode !== null, 20_000)) && second.exitCode === 0 && a.exitCode === null, String(second.exitCode));
  const changed = files.map((f) => (f.rel === 'index.html' ? { ...f, data: Buffer.from(f.data.toString().replace('<h1>Voice notes', '<h1>Voice notes, changed')) } : f));
  const no = await pack(app, changed).then(() => 'it was replaced', (e) => e.code);
  check('changed while it is open: it has to be closed first', no === 'running' && a.exitCode === null, no);
  await end(a);
  const again = await pack(app, changed).then((r) => r, (e) => e);
  check('closed: the change goes in', !(again instanceof Error) && fs.readFileSync(path.join(made.path, 'app', 'web', 'index.html'), 'utf8').includes('changed'), again instanceof Error ? again.message : '');
  const b = start(made.open);
  await until(() => windows(b.pid).some((w) => w.title === 'Voice notes'), 60_000);
  await sleep(6000);
  check('it opens again and remembers what was agreed', b.exitCode === null && windows(b.pid).some((w) => w.title === 'Voice notes') && !question(b.pid) && agreed().tray === true);
  shot('windows-changed.png');
  await end(b);
  await unpackApp({ system: 'win32', app, places, data: dataOf('win32', app.id, home, {}) });
  await unpackApp({ system: 'win32', app: { id: 'one.kriya.app.other', name: '时间 Größe' }, places });
  check('removed: nothing is left', !fs.readdirSync(places.programs).length && !fs.readdirSync(places.menu).length && !fs.existsSync(path.join(local, app.id)));
} finally {
  for (const k of kids) await end(k);
  await sleep(500);
  try { fs.rmSync(path.dirname(home), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log(`left behind: ${e.message}`); }
}
process.exit(wrong ? 1 : 0);
