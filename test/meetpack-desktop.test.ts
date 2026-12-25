import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// NAT-MEETPACK1 in the desktop shell (Electron is not a dependency here: as test/native-electron-shell.test.ts, the
// pure parts run in node and main.mjs is read): the tray's "Meeting Coach" opens the coach page of the Kriya the shell
// shows (local or remote, never in the mode picker) in one window of its own, at the right edge, kept on top; the
// page's pin works only for that window; "Mic + call sound" is answered only for it; every packager ships coachwin.mjs.
// And the window's pure logic (web/coach/coachlib.js): names hidden as tags and put back, the pushes, silence.

const REPO = path.resolve(import.meta.dirname, '..');
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const cw = await import(pathToFileURL(path.join(REPO, 'desktop', 'coachwin.mjs')).href);
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const cl = await import(pathToFileURL(path.join(REPO, 'web', 'coach', 'coachlib.js')).href);

describe('NAT-MEETPACK1 desktop: the Meeting Coach window', () => {
  test('the tray has "Meeting Coach" in local and remote mode (not in the picker), wired to its handler', () => {
    const coach = () => {};
    for (const mode of ['local', 'remote']) {
      const item = lib.buildTrayTemplate({ mode, serverName: 'x', handlers: { coach } }).find((i: any) => i.label === 'Meeting Coach');
      assert.ok(item, mode);
      assert.equal(item.click, coach);
    }
    assert.equal(lib.buildTrayTemplate({ mode: 'picker', handlers: { coach } }).some((i: any) => i.label === 'Meeting Coach'), false);
    const main = read('desktop', 'main.mjs');
    assert.match(main, /coach: \(\) => coach\.open\(activeTarget\)/, 'the tray opens it for the Kriya the shell shows');
  });

  test('coachUrl: the /coach page of the active Kriya; none in the picker', () => {
    assert.equal(cw.coachUrl({ mode: 'local', base: 'http://127.0.0.1:8810/' }), 'http://127.0.0.1:8810/coach');
    assert.equal(cw.coachUrl({ mode: 'remote', base: 'https://kriya.example.ts.net:18814/' }), 'https://kriya.example.ts.net:18814/coach');
    assert.equal(cw.coachUrl({ mode: 'picker' }), null);
    assert.equal(cw.coachUrl(null), null);
  });

  test('coachBounds: a narrow window at the right edge of the work area, inside it', () => {
    const a = { x: 0, y: 25, width: 1440, height: 875 };
    const b = cw.coachBounds(a);
    assert.equal(b.width, 420);
    assert.equal(b.x + b.width, a.x + a.width - 16);
    assert.ok(b.y >= a.y && b.y + b.height <= a.y + a.height);
    const small = cw.coachBounds({ x: 0, y: 0, width: 1000, height: 500 });
    assert.ok(small.width >= 340 && small.width <= 420 && small.height === 480);
  });

  test('one window: a second open focuses it; kept on top; its pin only for itself; closes on a switch', () => {
    const made: any[] = [];
    const fakeWin = () => {
      const w: any = {
        destroyed: false,
        url: '',
        onTop: null as unknown,
        shown: 0,
        handlers: {} as Record<string, () => void>,
        webContents: { getURL: () => w.url },
        isDestroyed: () => w.destroyed,
        isMinimized: () => false,
        restore() {},
        show: () => w.shown++,
        focus() {},
        setContentProtection() {},
        setAlwaysOnTop: (on: boolean, level: string) => (w.onTop = [on, level]),
        on: (ev: string, f: () => void) => (w.handlers[ev] = f),
        loadURL: async (u: string) => void (w.url = u),
        close: () => ((w.destroyed = true), w.handlers.closed?.()),
      };
      return w;
    };
    const wins = cw.createCoachWindows({ make: (b: unknown) => (made.push(b), made.push(fakeWin()), made.at(-1)), workArea: () => ({ x: 0, y: 0, width: 1600, height: 1000 }) });
    const local = { mode: 'local', base: 'http://127.0.0.1:8810/' };
    const w = wins.open(local);
    assert.equal(w.url, 'http://127.0.0.1:8810/coach');
    assert.deepEqual(w.onTop, [true, 'floating']);
    assert.equal(wins.open(local), w, 'the same window');
    assert.equal(made.length, 2, 'made once');
    assert.equal(w.shown, 2, 'shown when made (made hidden, to be protected first) and again');
    assert.equal(wins.onTop({}, false), false, 'another page cannot unpin it');
    assert.equal(wins.onTop(w.webContents, false), true);
    assert.deepEqual(w.onTop, [false, 'floating']);
    assert.equal(wins.open({ mode: 'picker' }), null);
    wins.close();
    assert.equal(wins.window, null);
    const again = wins.open(local);
    assert.notEqual(again, w, 'a new one after it closed');
  });

  test('"Mic + call sound": loopback audio of the screen for the coach window only', async () => {
    const got: unknown[] = [];
    const handler = cw.displayMediaHandler({ desktopCapturer: { getSources: async () => [{ id: 'screen:0' }] }, isCoach: (f: any) => f === 'coach' });
    await new Promise<void>((r) => handler({ frame: 'other' }, (x: unknown) => (got.push(x), r())));
    await new Promise<void>((r) => handler({ frame: 'coach' }, (x: unknown) => (got.push(x), r())));
    assert.deepEqual(got, [{}, { video: { id: 'screen:0' }, audio: 'loopback' }]);
    const main = read('desktop', 'main.mjs');
    assert.match(main, /setDisplayMediaRequestHandler\?\.\(displayMediaHandler\(/);
    assert.match(main, /ipcMain\.handle\('kriya:open-coach', \(ev\) => \(fromActivePanel\(ev\)/, 'only a Kriya page may open it');
    assert.match(main, /ipcMain\.handle\('kriya:coach-on-top', \(ev, on\) => \(\{ ok: fromActivePanel\(ev\) && coach\.onTop\(ev\.sender/);
    // The coach window has the main window's hardened page settings (one function makes both).
    assert.match(main, /new BrowserWindow\(\{ \.\.\.b, \.\.\.windowOptions\(\)/);
    assert.match(main, /mainWindow = new BrowserWindow\(\{\n\s*\.\.\.windowOptions\(\)/);
  });

  test('every packager ships desktop/coachwin.mjs (main.mjs imports it)', () => {
    assert.match(read('desktop', 'main.mjs'), /from '\.\/coachwin\.mjs'/);
    assert.match(read('scripts', 'package-linux-native.sh'), /for _f in main\.mjs [^;]*coachwin\.mjs; do/);
    assert.match(read('scripts', 'package-linux-native.sh'), /resources\/app\/coachwin\.mjs/);
    assert.match(read('scripts', 'package-macos-native.sh'), /for _f in main\.mjs [^;]*coachwin\.mjs; do/);
    assert.match(read('scripts', 'package-macos-native.sh'), /Resources\/app\/coachwin\.mjs/);
    const win = read('scripts', 'package-windows-native.ps1');
    assert.match(win, /foreach \(\$f in @\('main\.mjs'[^)]*'coachwin\.mjs'\)\)/);
    assert.match(win, /foreach \(\$req in @\('package\.json'[^)]*'coachwin\.mjs'/);
  });
});

describe('NAT-MEETPACK1 the coach window’s logic (web/coach/coachlib.js)', () => {
  test('names to hide: tags in the order typed, whole words, any case; put back on screen', () => {
    const list = cl.names('Ravi, Ravi Kumar; acme ,  , Ravi');
    assert.deepEqual(list, ['Ravi', 'Ravi Kumar', 'acme']);
    const map = cl.tagMap(list);
    assert.equal(map.get('Ravi'), '[Person A]');
    assert.equal(map.get('Ravi Kumar'), '[Person B]');
    const out = cl.deidentify('Ravi Kumar from ACME said Ravi’s plan, not Ravishankar’s.', map);
    assert.equal(out, '[Person B] from [Person C] said [Person A]’s plan, not Ravishankar’s.');
    assert.equal(cl.restore('Ask [Person B] about [Person C].', map), 'Ask Ravi Kumar about acme.');
    assert.equal(cl.deidentify('nothing to hide', new Map()), 'nothing to hide');
  });

  const ENDED = [
    ['Ramesh', "Ramesh's plan, Ramesh’s, Rameshs, Rameshji, Ramesh-ji, Rameshbhai", "[Person A]'s plan, [Person A]’s, [Person A]s, [Person A]ji, [Person A]-ji, [Person A]bhai"],
    ['Priya', 'Priyanka, Priyadarshini, priya', 'Priyanka, Priyadarshini, [Person A]'],
    ['राम', 'रामने कहा, रामला, रामचा, रामको, रामजी, रामायण, रामा, राम\u200dने', '[Person A]ने कहा, [Person A]ला, [Person A]चा, [Person A]को, [Person A]जी, रामायण, रामा, [Person A]\u200dने'],
    ['ರವಿ', 'ರವಿಗೆ, ರವಿಯನ್ನು, ರವಿಯ, ರವಿಯವರು, ರವಿವಾರ', '[Person A]ಗೆ, [Person A]ಯನ್ನು, [Person A]ಯ, [Person A]ಯವರು, ರವಿವಾರ'],
    ['ರಮೇಶ್', 'ರಮೇಶ್\u200cಗೆ', '[Person A]\u200cಗೆ'],
    ['ரவி', 'ரவிக்கு, ரவியின், ரவியை', '[Person A]க்கு, [Person A]யின், [Person A]யை'],
    ['రవి', 'రవికి, రవిని, రవిగారు', '[Person A]కి, [Person A]ని, [Person A]గారు'],
    ['রবি', 'রবিকে, রবির, রবিবার', '[Person A]কে, [Person A]র, রবিবার'],
    ['રવિ', 'રવિને, રવિનો, રવિભાઈ', '[Person A]ને, [Person A]નો, [Person A]ભાઈ'],
    ['ਰਵੀ', 'ਰਵੀਨੂੰ, ਰਵੀਨੇ', '[Person A]ਨੂੰ, [Person A]ਨੇ'],
  ];
  test('names to hide in what was said: common endings of English and Indian languages; the screen shows them whole', () => {
    for (const [name, said, out] of ENDED) {
      const map = cl.tagMap([name]);
      assert.equal(cl.deidentify(said, map), out!.normalize('NFC'));
      assert.equal(cl.restore(out, map).toLowerCase(), said!.toLowerCase());
    }
  });

  test('Lines: pushes numbered from 1, empty lines dropped, Suggest now with or without lines', () => {
    const l = new cl.Lines();
    assert.equal(l.take('s'), null, 'nothing heard: no push (an empty push never goes)');
    assert.equal(l.add({ t: 3.14159, speaker: 'me', text: '  ' }), false);
    l.add({ t: 3.14159, speaker: 'me', text: 'Hello' });
    l.add({ t: 9, speaker: 'x', text: 'Hi' });
    assert.deepEqual(l.take('s', { toSec: 120 }), { type: 'transcript.push', sessionId: 's', seq: 1, lines: [{ t: 3.1, speaker: 'me', text: 'Hello' }, { t: 9, speaker: 'them', text: 'Hi' }], toSec: 120 });
    assert.deepEqual(l.take('s', { now: true }), { type: 'nudge.request', sessionId: 's', seq: 2 });
    l.add({ t: 10, speaker: 'them', text: 'Price?' });
    assert.equal(l.take('s', { now: true }).now, true);
  });

  test('Lines: a push is kept until Kriya says it arrived, and names hidden since then are hidden in it too', () => {
    const l = new cl.Lines();
    l.add({ t: 1, speaker: 'them', text: 'Asha is here' });
    l.take('s');
    l.add({ t: 2, speaker: 'them', text: 'Hello' });
    l.take('s', { now: true });
    l.take('s', { now: true }); // a bare "Suggest now": pointless later
    assert.deepEqual(l.sent.map((m: any) => m.seq), [1, 2]);
    l.ack(2);
    l.map((t: string) => t.replace('Asha', '[Person A]'));
    assert.deepEqual(l.sent.map((m: any) => [m.seq, m.lines[0].text]), [[1, '[Person A] is here']]);
  });

  test('a question to Kriya comes before its answer on screen (0.5.7 integration fix: the answer was above it)', () => {
    // The list is newest first. The question arrives first, nudges may come in between, then the answer.
    let list: any[] = [{ kind: 'technique', text: 'old' }];
    list = cl.addMasterAsked(list, { text: 'What discount?', at: '01:00' });
    list = [{ kind: 'reflect', text: 'in between' }, ...list];
    list = cl.addMasterAnswer(list, { text: 'Up to 10%.', at: '01:30' });
    assert.deepEqual(list.map((n: any) => n.kind), ['asked', 'answer', 'reflect', 'technique'], 'the pair is on top, question first');
    assert.equal(list[0].text, 'What discount?');
    assert.equal(list[1].text, 'Up to 10%.');
    // An answer with no open question on screen (e.g. the window reloaded) is simply shown on top.
    const lone = cl.addMasterAnswer([{ kind: 'reflect', text: 'x' }], { text: 'Hi', at: '00:10' });
    assert.deepEqual(lone.map((n: any) => n.kind), ['answer', 'reflect']);
    // A second round: the earlier pair (already answered) stays where it is, in its order.
    let two = cl.addMasterAsked(list, { text: 'Second?', at: '02:00' });
    two = cl.addMasterAnswer(two, { text: 'Yes.', at: '02:10' });
    assert.deepEqual(two.map((n: any) => n.text), ['Second?', 'Yes.', 'What discount?', 'Up to 10%.', 'in between', 'old']);
  });

  test('silence is not transcribed; intervals are the protocol’s', () => {
    assert.equal(cl.isSilent(0.001), true);
    assert.equal(cl.isSilent(0.2), false);
    assert.equal(cl.isSilent(NaN), true);
    assert.deepEqual(cl.INTERVALS, [60, 120, 300]);
    assert.equal(cl.mmss(125), '02:05');
  });
});
