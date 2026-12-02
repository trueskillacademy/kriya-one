import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';
import { installHelp, platformOf, whereText } from '../web/appinstall.js';

// 0.4.7 N16 / N15: the install-as-app record (server/appinstall.ts: asked per user, installed here or elsewhere) and
// the dialog's pure parts (web/appinstall.js: the device and browser from the user agent, where the app appears, the
// steps where the browser can't be asked). The dialog itself: test/appinstall-browser.test.ts.

const UA = {
  winChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  winEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  winFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  linuxChrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  cros: 'Mozilla/5.0 (X11; CrOS x86_64 16000.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1',
  edgeAndroid: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36 EdgA/143.0',
};

test('the device and the browser from the user agent (an iPad asking for the desktop site is iOS)', () => {
  const p = (ua: string, touch = 0) => Object.values(platformOf({ ua, touch })).join(' ');
  assert.equal(p(UA.winChrome), 'windows chrome');
  assert.equal(p(UA.winEdge), 'windows edge');
  assert.equal(p(UA.winFirefox), 'windows firefox');
  assert.equal(p(UA.macSafari), 'mac safari');
  assert.equal(p(UA.macSafari, 5), 'ios safari', 'iPadOS sends the Mac user agent, with touch');
  assert.equal(p(UA.macChrome), 'mac chrome');
  assert.equal(p(UA.linuxChrome), 'linux chrome');
  assert.equal(p(UA.cros), 'chromeos chrome');
  assert.equal(p(UA.android), 'android chrome');
  assert.equal(p(UA.samsung), 'android samsung');
  assert.equal(p(UA.edgeAndroid), 'android edge');
  assert.equal(p(UA.iphone), 'ios safari');
  assert.equal(p(UA.iphoneChrome), 'ios chrome');
  assert.equal(p(''), 'other other');
});

test('where the app appears, and the steps where the browser can\'t be asked', () => {
  assert.equal(whereText('windows'), 'the Start menu and the taskbar');
  assert.equal(whereText('mac'), 'the Dock and Launchpad');
  assert.equal(whereText('android'), 'your home screen');
  assert.equal(whereText('nope'), 'your apps');
  const steps = (ua: string, touch = 0) => installHelp(platformOf({ ua, touch }));
  assert.match(steps(UA.macSafari).steps.join(' '), /File, then “Add to Dock…”/);
  assert.match(steps(UA.iphone).steps.join(' '), /Share.*Add to Home Screen/);
  assert.match(steps(UA.iphoneChrome).steps.join(' '), /Add to Home Screen/, 'any iOS browser: Share → Add to Home Screen');
  assert.match(steps(UA.android).steps.join(' '), /⋮.*Install app/);
  assert.match(steps(UA.samsung).steps.join(' '), /Add page to/);
  assert.match(steps(UA.winChrome).steps.join(' '), /install icon/);
  assert.match(steps(UA.winEdge).steps.join(' '), /App available/);
  const ff = steps(UA.winFirefox);
  assert.deepEqual(ff.steps, [], 'Firefox on a computer can\'t: no steps');
  assert.match(ff.note!, /Firefox can’t install websites as apps.*Chrome.*Edge/);
  assert.match(installHelp({ os: 'android', browser: 'chrome' }, false).note!, /secure \(https:\/\/\) address/, 'no HTTPS: say what is needed');
});

test('server: asked once per user (the first time kept); installed here or elsewhere; a broken file counts as nothing', async () => {
  const home = tmpDir('kriya-appinstall-');
  process.env.UPA_HOME = home;
  process.env.KRIYA_MODE = 'one';
  const a = await import('../server/appinstall.ts');
  const file = path.join(home, 'state', 'app-install.json');
  assert.deepEqual(a.view(undefined, false), { ask: false, installed: false, here: false, name: 'Kriya One', short: 'Kriya One' }, 'not before the setup is done');
  assert.equal(a.view(undefined, true).ask, true, 'after it: ask');
  assert.deepEqual(a.markAsked(undefined), { ask: false });
  const first = JSON.parse(fs.readFileSync(file, 'utf8')).asked.owner;
  assert.equal(a.view(undefined, true).ask, false, 'asked: never again');
  assert.equal(a.view('u_0a1b2c', true).ask, true, 'another user still gets it');
  a.markAsked(undefined);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).asked.owner, first, 'the first time is kept');
  assert.equal(a.installedHere(), false);
  a.markInstalled(false, 'android');
  assert.deepEqual([a.installedHere(), a.view(undefined, true).installed], [false, true], 'a phone installed it: not this machine');
  a.markInstalled(true, 'windows<script>');
  assert.equal(a.installedHere(), true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).installed.here.platform, '', 'only a short word is kept');
  fs.writeFileSync(file, '["broken"]');
  assert.deepEqual(a.normalise(JSON.parse(fs.readFileSync(file, 'utf8'))), { asked: {}, installed: {} });
  assert.equal(a.view(undefined, true).ask, true);
  const r = a.withInstalled({ asked: {}, installed: {} }, true, 'mac', new Date('2026-12-01T00:00:00Z'));
  const r2 = a.withInstalled(r, true, '', new Date('2026-12-02T00:00:00Z'));
  assert.deepEqual(r2.installed.here, { at: '2026-12-01T00:00:00.000Z', last: '2026-12-02T00:00:00.000Z', platform: 'mac' });
});

test('server: "this machine" is the request to localhost, 127.0.0.1 or [::1], not a LAN or HTTPS name', async () => {
  const a = await import('../server/appinstall.ts');
  const req = (host: string) => ({ headers: { host } }) as unknown as http.IncomingMessage;
  for (const h of ['localhost:8810', '127.0.0.1:8810', '[::1]:8810', 'LOCALHOST', 'localhost']) assert.equal(a.fromThisMachine(req(h)), true, h);
  for (const h of ['10.0.0.20:8810', 'box.tailnet.ts.net', 'localhost.evil.com', '', 'x:8810']) assert.equal(a.fromThisMachine(req(h)), false, h);
});
