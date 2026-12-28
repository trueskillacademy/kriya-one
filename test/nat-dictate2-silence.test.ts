// 0.5.7 integration follow-up to NAT-DICTATE1: dictation can stop by itself when you stop talking, with
// NAT-HANDSFREE1's detector (web/handsfree.js), in every voice mode. Off by default: pressing the shortcut again stays
// the way to finish (and still works when the option is on, e.g. in a noisy room where no pause is heard).
//   desktop/dictation.mjs   setting stopOnSilence (dictation.json), sent with 'start'; the pill's silence() call stops
//                           the take exactly as a second press does (listening → transcribing, 'stop' to the pill)
//   web/dictatesilence.js   the pill's detector: a short calibration (the user starts talking right away), the pause
//                           of Settings → Voice → "Silence before sending", fires once
//   web/one/cards/dictation.js  the switch "Stop when I stop talking"
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const REPO = path.resolve(import.meta.dirname, '..');
const dict = await import(pathToFileURL(path.join(REPO, 'desktop', 'dictation.mjs')).href);
const sil = await import(pathToFileURL(path.join(REPO, 'web', 'dictatesilence.js')).href);
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-dictate2-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function fakeShortcuts() {
  const held = new Map<string, () => void>();
  return { held, register: (a: string, f: () => void) => (held.set(a, f), true), unregister: (a: string) => void held.delete(a), press: (a: string) => held.get(a)?.() };
}
function controller(file: string) {
  const gs = fakeShortcuts();
  const sent: any[] = [];
  const pill = { show() {}, hide() {}, send: (m: any) => void sent.push(m) };
  const clipboard = { readText: () => '', writeText() {}, availableFormats: () => [], clear() {}, write() {} };
  const ctl = dict.createDictation({ globalShortcut: gs, clipboard, pill, platform: 'linux', env: { DISPLAY: ':1' }, has: () => true, run: async () => {}, setTimeout: (f: () => void) => (f(), 0), file });
  return { ctl, gs, sent };
}

const SR = 48000;
const block = (n: number, f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i));
let seed = 7;
const noise = (amp: number) => block(4800, () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0xffffffff * 2 - 1) * amp);
let ph = 0;
const voice = (amp: number) => block(4800, () => amp * Math.sin((ph += (2 * Math.PI * 220) / SR)));
const feedMs = (s: any, ms: number, make: () => Float32Array) => {
  for (let t = 0; t < ms; t += 100) s.feed(make(), SR);
};

describe('dictation: stop when I stop talking (NAT-HANDSFREE1 detector in the pill)', () => {
  test('off by default; the setting is kept in dictation.json, read back, and a file without it means off', () => {
    const file = path.join(tmp, 'a', 'dictation.json');
    const { ctl } = controller(file);
    assert.equal(ctl.status().stopOnSilence, false);
    assert.equal(ctl.set({ enabled: true, stopOnSilence: true }).ok, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: true, hotkey: dict.DEFAULT_HOTKEY, stopOnSilence: true });
    assert.equal(dict.readSettings(file).stopOnSilence, true);
    fs.writeFileSync(file, JSON.stringify({ enabled: true, hotkey: 'Alt+Shift+D' }));
    assert.equal(dict.readSettings(file).stopOnSilence, false, 'a 0.5.7 dictation.json from before the option: off');
  });

  test('the start command carries it; silence() stops the take like a second press; a press still finishes it', () => {
    const { ctl, gs, sent } = controller(path.join(tmp, 'b', 'dictation.json'));
    ctl.set({ enabled: true, stopOnSilence: true });
    gs.press(dict.DEFAULT_HOTKEY);
    assert.deepEqual(sent.at(-1), { cmd: 'start', hotkey: dict.DEFAULT_HOTKEY, stopOnSilence: true });
    assert.equal(ctl.silence(), 'transcribing');
    assert.deepEqual(sent.at(-1), { cmd: 'stop' });
    assert.equal(ctl.silence(), 'transcribing', 'a second silence while transcribing changes nothing');
    assert.equal(sent.filter((m) => m.cmd === 'stop').length, 1);
    ctl.cancel();
    // Not listening: silence is ignored (a late message after Esc must not start anything).
    assert.equal(ctl.silence(), 'idle');
    assert.equal(sent.at(-1).cmd, 'cancel');
    // The fallback: with the option on, pressing the shortcut again still stops it.
    gs.press(dict.DEFAULT_HOTKEY);
    gs.press(dict.DEFAULT_HOTKEY);
    assert.equal(ctl.state(), 'transcribing');
  });

  test('with the option off, silence() from the pill does nothing (press again to stop)', () => {
    const { ctl, gs, sent } = controller(path.join(tmp, 'c', 'dictation.json'));
    ctl.set({ enabled: true });
    gs.press(dict.DEFAULT_HOTKEY);
    assert.deepEqual(sent.at(-1), { cmd: 'start', hotkey: dict.DEFAULT_HOTKEY, stopOnSilence: false });
    assert.equal(ctl.silence(), 'listening');
  });

  test('the pill detector: a short calibration, then speech followed by the pause ends the take once', () => {
    let ends = 0;
    const s = sil.silenceStopper({ pauseSec: 1.0, onEnd: () => ends++ });
    assert.ok(sil.DICTATE_CALIBRATE_MS <= 400, 'the user talks right after the shortcut: calibration is short');
    feedMs(s, 400, () => noise(0.003)); // the room, while the user takes a breath
    feedMs(s, 1500, () => voice(0.3)); // speaking
    assert.equal(ends, 0, 'not while speaking');
    feedMs(s, 600, () => noise(0.003)); // a short pause (< 1 s): still listening
    assert.equal(ends, 0);
    feedMs(s, 1200, () => voice(0.3));
    feedMs(s, 1400, () => noise(0.003)); // the pause
    assert.equal(ends, 1);
    feedMs(s, 1000, () => voice(0.3));
    feedMs(s, 1400, () => noise(0.003));
    assert.equal(ends, 1, 'fires once per take');
    s.close();
  });

  test('the pill detector: no speech at all never ends the take (the shortcut or Esc does); a steady fan neither', () => {
    let ends = 0;
    const s = sil.silenceStopper({ pauseSec: 1.2, onEnd: () => ends++ });
    feedMs(s, 6000, () => noise(0.02));
    assert.equal(ends, 0);
  });

  test('the pill uses it only when told, with the saved pause; the preload gives the pill silence(); the card has the switch', () => {
    const pill = read('web', 'dictatepill.js');
    assert.match(pill, /import \{ silenceStopper \} from '\.\/dictatesilence\.js'/);
    assert.match(pill, /stopOnSilence/);
    assert.match(pill, /handsFreePauseSec\(\)/);
    assert.match(pill, /bridge\.silence\(\)/);
    const exposed: Record<string, any> = {};
    const invoked: any[] = [];
    const electron = {
      contextBridge: { exposeInMainWorld: (k: string, v: any) => void (exposed[k] = v) },
      ipcRenderer: { invoke: (...a: any[]) => (invoked.push(a), Promise.resolve()), on: () => {}, sendSync: (ch: string) => (ch === 'kriya:preload-info' ? { role: 'local' } : ch === 'kriya:dictation-role' ? true : null) },
    };
    vm.runInNewContext(read('desktop', 'preload.cjs'), { require: () => electron, location: new URL('http://127.0.0.1:8810/ui/dictatepill.html'), process: { platform: 'linux' } });
    assert.deepEqual(Object.keys(exposed.kriyaPill).sort(), ['cancel', 'done', 'onCommand', 'silence']);
    exposed.kriyaPill.silence();
    assert.deepEqual(invoked.at(-1), ['kriya:dictation-silence']);
    const card = read('web', 'one', 'cards', 'dictation.js');
    assert.match(card, /Stop when I stop talking/);
    assert.match(card, /stopOnSilence/);
    // The IPC passes the option through, and only the pill may say "silence".
    const src = read('desktop', 'dictation.mjs');
    assert.match(src, /ipcMain\.handle\('kriya:dictation-silence', \(ev\) => \(fromPill\(ev\) \? \{ ok: true, state: ctl\.silence\(\) \} : \{ ok: false \}\)\)/);
    assert.match(src, /stopOnSilence: patch\.stopOnSilence/);
    assert.match(read('desktop', 'preload.cjs'), /stopOnSilence: p\?\.stopOnSilence/);
  });
});
