// NAT-BROWSER1 (0.5.3) · which browser the web-browser tool uses (lib/browserfind.mjs), on fake file trees per OS: an
// installed Chrome, Chromium, Edge or Brave first (about every laptop has one), else Kriya's own Chromium (the
// Playwright cache), else none. No real browser is needed.
//   node tools/web-browser/test/browserfind-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { browserLabel, chromePath, findBrowser, findBrowsers, kriyaBrowserDir, pickForProfile, profileBrowser, recordBrowserUsed } from '../lib/browserfind.mjs';

/** A fake file tree: `exists` and `readdir` over a list of files (their folders exist too). */
function tree(files, sep = '/') {
  const all = new Set();
  for (const f of files) {
    all.add(f);
    let d = f;
    for (;;) {
      const i = d.lastIndexOf(sep);
      if (i <= 0) break;
      d = d.slice(0, i);
      all.add(d);
    }
  }
  const exists = (p) => all.has(p);
  const readdir = (dir) => {
    const out = new Set();
    for (const p of all) if (p.startsWith(dir + sep)) out.add(p.slice(dir.length + 1).split(sep)[0]);
    if (!out.size && !all.has(dir)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return [...out];
  };
  return { exists, readdir };
}
const find = (env, platform, files, sep) => {
  const t = tree(files, sep);
  return findBrowser(env, platform, t.exists, t.readdir);
};

// ---------------------------------------------------------------- Linux
const L = { KRIYA_RUNTIME: 'native', HOME: '/home/u', PATH: '/usr/local/bin:/usr/bin:/bin' };
const LCACHE = '/home/u/.cache/ms-playwright/chromium-1248/chrome-linux-arm64/chrome';

test('Linux: nothing installed → none', () => {
  assert.equal(find(L, 'linux', ['/usr/bin/ls']), null);
  assert.equal(chromePath(L, 'linux', () => false, () => []), null);
});

test("Linux: only Kriya's own Chromium (the Playwright cache, newest first)", () => {
  const old = '/home/u/.cache/ms-playwright/chromium-1100/chrome-linux/chrome';
  const b = find(L, 'linux', [old, LCACHE]);
  assert.deepEqual(b, { path: LCACHE, kind: 'kriya', name: 'Chromium' });
  assert.match(browserLabel(b), /Kriya.s own Chromium/);
});

test('Linux: an installed Google Chrome comes before the cache', () => {
  for (const exe of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome']) {
    const b = find(L, 'linux', [LCACHE, exe]);
    assert.equal(b.path, exe, exe);
    assert.equal(b.kind, 'system');
    assert.equal(b.name, 'Google Chrome');
    assert.match(browserLabel(b), /Google Chrome.*this computer/);
  }
});

test('Linux: Chromium, Edge and Brave from the system (/usr/bin, /opt, /snap)', () => {
  const cases = [
    ['/usr/bin/chromium', 'Chromium'],
    ['/usr/bin/chromium-browser', 'Chromium'],
    ['/snap/bin/chromium', 'Chromium'],
    ['/usr/bin/microsoft-edge', 'Microsoft Edge'],
    ['/usr/bin/microsoft-edge-stable', 'Microsoft Edge'],
    ['/opt/microsoft/msedge/msedge', 'Microsoft Edge'],
    ['/usr/bin/brave-browser', 'Brave'],
    ['/usr/bin/brave-browser-stable', 'Brave'],
    ['/opt/brave.com/brave/brave', 'Brave'],
    ['/snap/bin/brave', 'Brave'],
  ];
  for (const [exe, name] of cases) {
    const b = find(L, 'linux', [exe]);
    assert.ok(b, exe);
    assert.equal(b.path, exe);
    assert.equal(b.kind, 'system');
    assert.equal(b.name, name, exe);
  }
});

test('Linux: a browser on the PATH (e.g. ~/.local/bin/chromium)', () => {
  const b = find({ ...L, PATH: `/home/u/.local/bin:${L.PATH}` }, 'linux', ['/home/u/.local/bin/google-chrome']);
  assert.equal(b?.path, '/home/u/.local/bin/google-chrome');
  assert.equal(b.kind, 'system');
});

test('Linux: CHROMIUM_PATH / WEB_BROWSER_CHROME win over everything', () => {
  const b = find({ ...L, CHROMIUM_PATH: '/x/chrome' }, 'linux', ['/x/chrome', '/usr/bin/google-chrome', LCACHE]);
  assert.deepEqual(b, { path: '/x/chrome', kind: 'env', name: 'Chromium' });
  assert.equal(find({ ...L, WEB_BROWSER_CHROME: '/y/msedge', CHROMIUM_PATH: '/x/chrome' }, 'linux', ['/x/chrome', '/y/msedge']).path, '/y/msedge');
  // set but missing: skipped
  assert.equal(find({ ...L, CHROMIUM_PATH: '/gone/chrome' }, 'linux', [LCACHE]).path, LCACHE);
});

test('Linux: PLAYWRIGHT_BROWSERS_PATH is the only cache searched when set (as Playwright does)', () => {
  const env = { ...L, PLAYWRIGHT_BROWSERS_PATH: '/tmp/pw-empty' };
  assert.equal(find(env, 'linux', ['/tmp/pw-empty/.keep', LCACHE]), null);
  const mine = '/tmp/pw-empty/chromium-1255/chrome-linux64/chrome';
  assert.equal(find(env, 'linux', [mine, LCACHE]).path, mine);
  assert.equal(kriyaBrowserDir(env, 'linux'), '/tmp/pw-empty');
  assert.equal(kriyaBrowserDir(L, 'linux'), '/home/u/.cache/ms-playwright');
});

test('Linux in the agent image (not native): its own /usr/local/bin/chromium, no system browsers', () => {
  const img = { HOME: '/home/agent' };
  assert.equal(find(img, 'linux', ['/usr/bin/google-chrome']), null);
  assert.equal(find(img, 'linux', ['/usr/local/bin/chromium', '/usr/bin/google-chrome']).path, '/usr/local/bin/chromium');
});

// ---------------------------------------------------------------- macOS
const M = { KRIYA_RUNTIME: 'native', HOME: '/Users/alice', PATH: '/usr/bin:/bin' };
const MCACHE = '/Users/alice/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

test('macOS: /Applications Chrome comes before Kriya’s own Chromium', () => {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const b = find(M, 'darwin', [MCACHE, chrome]);
  assert.deepEqual(b, { path: chrome, kind: 'system', name: 'Google Chrome' });
});

test('macOS: Edge, Brave and Chromium in /Applications and ~/Applications', () => {
  for (const base of ['/Applications', '/Users/alice/Applications']) {
    for (const [app, name] of [['Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Microsoft Edge'], ['Brave Browser.app/Contents/MacOS/Brave Browser', 'Brave'], ['Chromium.app/Contents/MacOS/Chromium', 'Chromium'], ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Google Chrome']]) {
      const exe = `${base}/${app}`;
      const b = find(M, 'darwin', [exe]);
      assert.equal(b?.path, exe, exe);
      assert.equal(b.name, name);
      assert.equal(b.kind, 'system');
    }
  }
});

test('macOS: Homebrew chromium; cache only → Kriya’s own; nothing (Safari only) → none', () => {
  assert.equal(find(M, 'darwin', ['/opt/homebrew/bin/chromium']).path, '/opt/homebrew/bin/chromium');
  assert.deepEqual(find(M, 'darwin', [MCACHE]), { path: MCACHE, kind: 'kriya', name: 'Chromium' });
  assert.equal(find(M, 'darwin', ['/Applications/Safari.app/Contents/MacOS/Safari']), null);
  assert.equal(kriyaBrowserDir(M, 'darwin'), '/Users/alice/Library/Caches/ms-playwright');
});

// ---------------------------------------------------------------- Windows
const W = {
  KRIYA_RUNTIME: 'native',
  USERPROFILE: 'C:\\Users\\Alice',
  LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
};
const WCACHE = 'C:\\Users\\Alice\\AppData\\Local\\ms-playwright\\chromium-1248\\chrome-win64\\chrome.exe';
const wfind = (env, files) => find(env, 'win32', files, '\\');

test('Windows: Program Files Chrome before Kriya’s own Chromium', () => {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  assert.deepEqual(wfind(W, [WCACHE, chrome]), { path: chrome, kind: 'system', name: 'Google Chrome' });
});

test('Windows: Edge (x86 and 64-bit), Brave, per-user Chrome and Chromium', () => {
  const cases = [
    ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'Microsoft Edge'],
    ['C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'Microsoft Edge'],
    ['C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'Brave'],
    ['C:\\Users\\Alice\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'Brave'],
    ['C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe', 'Google Chrome'],
    ['C:\\Users\\Alice\\AppData\\Local\\Chromium\\Application\\chrome.exe', 'Chromium'],
  ];
  for (const [exe, name] of cases) {
    const b = wfind(W, [exe]);
    assert.equal(b?.path, exe, exe);
    assert.equal(b.kind, 'system');
    assert.equal(b.name, name, exe);
  }
});

test('Windows: no LOCALAPPDATA → from USERPROFILE; cache only → Kriya’s own; nothing → none', () => {
  const env = { ...W, LOCALAPPDATA: '' };
  assert.equal(wfind(env, [WCACHE]).path, WCACHE);
  assert.equal(wfind(W, [WCACHE]).kind, 'kriya');
  assert.equal(wfind(W, ['C:\\Windows\\notepad.exe']), null);
  assert.equal(kriyaBrowserDir(W, 'win32'), 'C:\\Users\\Alice\\AppData\\Local\\ms-playwright');
  assert.equal(path.win32.isAbsolute(kriyaBrowserDir(env, 'win32')), true);
});

// ---------------------------------------------------------------- a profile from a newer browser
test('a profile last opened by a newer Chromium keeps it (an older system Chrome would reset its logins)', () => {
  const found = findBrowsers(L, 'linux', tree(['/usr/bin/google-chrome', LCACHE]).exists, tree(['/usr/bin/google-chrome', LCACHE]).readdir);
  assert.deepEqual(found.map((b) => b.kind), ['system', 'kriya']);
  const versions = { '/usr/bin/google-chrome': '143.0.7499.40', [LCACHE]: '156.0.8078.4' };
  const v = (p) => versions[p] ?? '';
  assert.equal(pickForProfile(found, '', v).path, '/usr/bin/google-chrome'); // a new profile: the system's
  assert.equal(pickForProfile(found, '143.0.7499.40', v, { path: '/usr/bin/google-chrome', kind: 'system' }).path, '/usr/bin/google-chrome');
  assert.equal(pickForProfile(found, '156.0.8078.4', v).path, LCACHE); // made by Kriya's own 156: stays on it
  assert.equal(pickForProfile(found.slice(0, 1), '156.0.8078.4', v).path, '/usr/bin/google-chrome'); // nothing fits: the first
  assert.equal(pickForProfile([], '1.0', v), null);
});

// ---------------------------------------------------------------- an existing profile keeps the browser that made it
// A profile made by Kriya's own Chromium (Chrome for Testing) and then opened by Google Chrome loses its logins on
// macOS: the two keep the cookie key under different Keychain items ("Chromium Safe Storage" vs "Chrome Safe
// Storage"), and Chrome can't read the other's. So a profile stays on the browser recorded for it; a profile from
// 0.5.2 or earlier (no record: it was made by the Playwright cache, which 0.5.2 preferred) stays on Kriya's own.
const MCHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MCACHE2 = MCACHE.replace('chromium-1248', 'chromium-1255');
test('a profile keeps the browser recorded for it; a 0.5.2 profile (no record) keeps Kriya’s own; a new one takes the system’s', () => {
  const found = findBrowsers(M, 'darwin', tree([MCHROME, MCACHE]).exists, tree([MCHROME, MCACHE]).readdir);
  assert.deepEqual(found.map((b) => b.kind), ['system', 'kriya']);
  const v = (p) => (p === MCHROME ? '143.0.7499.40' : '140.0.7339.16');
  assert.equal(pickForProfile(found, '', v, null).path, MCHROME); // no profile yet: the system's
  assert.equal(pickForProfile(found, '140.0.7339.16', v, null).path, MCACHE); // 0.5.2's profile: Kriya's own (logins)
  assert.equal(pickForProfile(found, '140.0.7339.16', v, { path: MCACHE, kind: 'kriya' }).path, MCACHE);
  assert.equal(pickForProfile(found, '143.0.7499.40', v, { path: MCHROME, kind: 'system' }).path, MCHROME);
  // Kriya's own Chromium was updated (a new chromium-N): still Kriya's own, the newest
  const found2 = findBrowsers(M, 'darwin', tree([MCHROME, MCACHE, MCACHE2]).exists, tree([MCHROME, MCACHE, MCACHE2]).readdir);
  assert.equal(pickForProfile(found2, '140.0.7339.16', v, { path: MCACHE, kind: 'kriya' }).path, MCACHE2);
  // the recorded browser is gone (Chrome uninstalled): the next that is not older than the profile
  assert.equal(pickForProfile(found.slice(1), '143.0.7499.40', v, { path: MCHROME, kind: 'system' }).path, MCACHE);
  // set by hand: always that one
  const withEnv = [{ path: '/x/chrome', kind: 'env', name: 'Chromium' }, ...found];
  assert.equal(pickForProfile(withEnv, '140.0.7339.16', v, { path: MCACHE, kind: 'kriya' }).path, '/x/chrome');
});

test('profileBrowser / recordBrowserUsed: the state folder holds the record next to the profile', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browserfind-'));
  try {
    const files = [MCHROME, MCACHE];
    const t = tree(files);
    const pick = (o = {}) => profileBrowser(dir, { env: M, platform: 'darwin', exists: t.exists, readdir: t.readdir, versionOf: () => '', ...o })?.path;
    assert.equal(pick(), MCHROME); // no profile
    fs.mkdirSync(path.join(dir, 'profile'));
    fs.writeFileSync(path.join(dir, 'profile', 'Last Version'), '140.0.7339.16\n');
    assert.equal(pick(), MCACHE); // a 0.5.2 profile
    recordBrowserUsed(dir, { path: MCHROME, kind: 'system', name: 'Google Chrome' });
    assert.equal(pick(), MCHROME);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'browser-used.json'), 'utf8')).kind, 'system');
    assert.equal(profileBrowser(dir, { env: M, platform: 'darwin', exists: () => false, readdir: () => [] }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
