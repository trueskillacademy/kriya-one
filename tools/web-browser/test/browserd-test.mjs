// SEC1 part 3, unit: what the browser broker (lib/browserd.mjs) refuses any client, and where the socket is
// (lib/sockcdp.mjs placement: isolated only when the user exists and the profile is its own).
// Usage: node --test test/browserd-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { refusal } from '../lib/browserd.mjs';
import { ISOLATED_RUN, framer, placement, userUid } from '../lib/sockcdp.mjs';

const ctx = { transfer: '/var/lib/kriya-browser/transfer', profile: '/agent/tool-data/web-browser/profile' };

test('cookie dumps are refused; a private context\'s cookies are not', () => {
  assert.match(refusal('Network.getAllCookies', {}, ctx), /cookies/);
  assert.match(refusal('Network.getCookies', { urls: ['https://mail.google.com'] }, ctx), /cookies/);
  assert.match(refusal('Storage.getCookies', {}, ctx), /cookies/);
  assert.equal(refusal('Storage.getCookies', { browserContextId: 'ABC' }, ctx), null);
  assert.equal(refusal('Storage.setCookies', { cookies: [] }, ctx), null);
});

test('local files, chrome: and devtools: pages are never opened', () => {
  for (const url of ['file:///agent/tool-data/web-browser/profile/Default/Cookies', 'FILE:///etc/passwd', 'chrome://settings/passwords', 'chrome://password-manager', 'devtools://devtools/bundled/inspector.html', 'view-source:https://x.test', 'chrome-extension://abc/x.html']) {
    assert.ok(refusal('Page.navigate', { url }, ctx), url);
    assert.ok(refusal('Target.createTarget', { url }, ctx), url);
  }
  for (const url of ['https://example.com', 'http://127.0.0.1:8080/x', 'about:blank', 'data:text/html,hi', 'javascript:void 0']) {
    assert.equal(refusal('Page.navigate', { url }, ctx), null, url);
    assert.equal(refusal('Target.createTarget', { url }, ctx), null, url);
  }
});

test('downloads only into the transfer folder; uploads never from the profile', () => {
  assert.equal(refusal('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: `${ctx.transfer}/incoming` }, ctx), null);
  assert.match(refusal('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: `${ctx.profile}/Default` }, ctx), /downloads go only/);
  assert.match(refusal('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp' }, ctx), /downloads go only/);
  assert.equal(refusal('Browser.setDownloadBehavior', { behavior: 'deny' }, ctx), null);
  assert.match(refusal('DOM.setFileInputFiles', { files: [`${ctx.profile}/Default/Cookies`] }, ctx), /own data/);
  assert.equal(refusal('DOM.setFileInputFiles', { files: ['/shared/cv.pdf'] }, ctx), null);
  assert.ok(refusal('Target.exposeDevToolsProtocol', { targetId: 'x' }, ctx));
  assert.ok(refusal('Input.dispatchDragEvent', { data: { files: ['/x'] } }, ctx));
});

test('ordinary commands pass', () => {
  for (const m of ['Runtime.evaluate', 'Input.dispatchMouseEvent', 'Page.captureScreenshot', 'Target.getTargets', 'Target.setAutoAttach', 'Browser.close']) assert.equal(refusal(m, {}, ctx), null, m);
});

test('placement: isolated only when kriya-browser owns the profile', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-place-'));
  fs.mkdirSync(path.join(dir, 'profile'));
  const me = process.getuid();
  // no such user here
  let p = placement(dir, { WEB_BROWSER_USER: 'no-such-user-xyz' });
  assert.equal(p.isolated, false);
  assert.equal(p.socket, path.join(dir, 'browserd', 'browserd.sock'));
  assert.match(p.reason, /no kriya-browser user/);
  // the user exists but the profile is still ours (not migrated): not isolated, said why
  p = placement(dir, { WEB_BROWSER_USER_UID: String(me + 12345) });
  assert.equal(p.isolated, false);
  assert.match(p.reason, /still belongs to uid/);
  // the profile belongs to another uid that is the browser user: isolated, the fixed folder
  p = placement(dir, { WEB_BROWSER_USER_UID: String(fs.statSync('/').uid) });
  if (me !== 0) {
    // '/' is root's; our profile is ours, so this stays non-isolated; fake the owner through a profile we don't own
    assert.equal(p.isolated, false);
  }
  const rootOwned = '/'; // a folder owned by root stands in for a profile owned by the browser user
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-place2-'));
  fs.symlinkSync(rootOwned, path.join(fake, 'profile'));
  p = placement(fake, { WEB_BROWSER_USER_UID: '0' });
  if (me !== 0) {
    assert.equal(p.isolated, true);
    assert.equal(p.socket, path.join(ISOLATED_RUN, 'browserd.sock'));
  }
  assert.equal(placement(fake, { WEB_BROWSER_USER_UID: '0', WEB_BROWSER_ISOLATE: '0' }).isolated, false);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(fake, { recursive: true, force: true });
});

test('userUid reads /etc/passwd', () => {
  assert.equal(userUid('root'), 0);
  assert.equal(userUid('no-such-user-xyz'), null);
});

test('framer splits NUL-terminated frames across chunks', () => {
  const got = [];
  const f = framer((x) => got.push(x));
  f(Buffer.from('{"a":1}\0{"b"'));
  f(Buffer.from(':2}\0\0{"c":3}'));
  f(Buffer.from('\0'));
  assert.deepEqual(got, ['{"a":1}', '{"b":2}', '{"c":3}']);
});
