// UPG4, unit: which running browser broker is an older build's (lib/browser.mjs codeBuild, brokerStale). The real
// replacement, with Chromium, is test/upg4-tool-daemons-browser.test.ts.
// Usage: node --test test/upg4-stale-broker-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.WEB_BROWSER_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-upg4-'));
const { brokerStale, codeBuild } = await import('../lib/browser.mjs');

test('codeBuild: the app folder\'s BUILD_ID (two folders above the tool), UPA_BUILD_ID first, null in a checkout', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-upg4-app-'));
  const tool = path.join(app, 'tools', 'web-browser');
  fs.mkdirSync(tool, { recursive: true });
  assert.equal(codeBuild({}, tool), null, 'no BUILD_ID: a checkout');
  fs.writeFileSync(path.join(app, 'BUILD_ID'), '0.5.0+1959e45.20261213T035917Z\n');
  assert.equal(codeBuild({}, tool), '0.5.0+1959e45.20261213T035917Z');
  assert.equal(codeBuild({ UPA_BUILD_ID: '0.5.0+abc.1' }, tool), '0.5.0+abc.1');
  fs.writeFileSync(path.join(app, 'BUILD_ID'), '../../etc/passwd');
  assert.equal(codeBuild({}, tool), null, 'not a build id');
});

test('brokerStale: another build, or one from before RC3 (no build recorded); never this build, a checkout, or no record', () => {
  const ours = '0.5.0+bbbbbbb.20261213T120000Z';
  assert.equal(brokerStale({ pid: 1, build: '0.5.0+aaaaaaa.20261212T120000Z' }, ours), true);
  assert.equal(brokerStale({ pid: 1 }, ours), true, 'RC1 wrote no build');
  assert.equal(brokerStale({ pid: 1, build: null }, ours), true, 'started from a checkout');
  assert.equal(brokerStale({ pid: 1, build: ours }, ours), false);
  assert.equal(brokerStale({ pid: 1, build: 'x' }, null), false, 'a checkout replaces nothing');
  assert.equal(brokerStale(null, ours), false, 'no browserd.json yet: still starting');
});
