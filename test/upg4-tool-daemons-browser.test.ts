import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// UPG4 (0.5.0 RC3, the Mac run of RC2): after the upgrade from RC1 the web browser's broker (browserd, detached, so it
// outlives the server), its guard and Chromium were still RC1's, serving the new build's tools with the old code,
// until stopped by hand. Now each broker records the build that started it, and
//  - the server's start stops a broker of another build (or of a build from before this, which recorded none);
//  - ensureBrowser (before any browser use) replaces one with this build's;
//  - a broker of this build, or any broker in a checkout with no build, is left alone.
// Real Chromium, real browserd.

const REPO = path.resolve(import.meta.dirname, '..');
const BROWSER = pathToFileURL(path.join(REPO, 'tools', 'web-browser', 'lib', 'browser.mjs')).href;
const ROOT = tmpDir('kriya-upg4-');
// Short paths: the broker's Unix socket (<state>/browserd/browserd.sock) must fit sun_path (107 bytes) under the
// runner's per-file TMPDIR.
const AGENT_HOME = path.join(ROOT, 'a');
const STATE = path.join(AGENT_HOME, 'tool-data', 'web-browser');
fs.mkdirSync(path.join(AGENT_HOME, 'state'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'h'), { recursive: true });
const NEW = '0.5.0+bbbbbbb.20261213T120000Z';
const OLD = '0.5.0+aaaaaaa.20261212T120000Z';

const chrome = process.env.CHROMIUM_PATH || (await import(BROWSER)).chromePath({ ...process.env, HOME: os.homedir() });
for (const k of ['KRIYA_MODE', 'UPA_TOOLS', 'UPA_SECRETS_FILE', 'WEB_BROWSER_RUN', 'WEB_BROWSER_TRANSPORT']) delete process.env[k];
Object.assign(process.env, { HOME: path.join(ROOT, 'h'), KRIYA_RUNTIME: 'native', UPA_HOME: AGENT_HOME, UPA_BUILD_ID: NEW, WEB_BROWSER_STATE: STATE, ...(chrome ? { CHROMIUM_PATH: chrome } : {}) });

const tools = await import('../server/tools.ts');
const { jsonRequest } = await import('../tools/web-browser/lib/sockcdp.mjs');
tools.loadTools();

const SOCK = path.join(STATE, 'browserd', 'browserd.sock');
const INFO = path.join(STATE, 'browserd', 'browserd.json');
// NAT-TESTSAFE2: every broker this file saw (and its Chromium) is killed at the end, not only the last one: on a Mac
// headless Chromes that ignored SIGTERM outlived the run.
const seen = new Map<number, { pid: number; chromePid: number }>();
const info = () => {
  const i = JSON.parse(fs.readFileSync(INFO, 'utf8'));
  if (Number.isInteger(i.pid) && i.pid > 0) seen.set(i.pid, { pid: i.pid, chromePid: i.chromePid });
  return i;
};
const running = () => jsonRequest(SOCK, '/json/version', 1500).then(() => true, () => false);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const gone = async (pid: number) => {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  return !alive(pid);
};
/** A tool process of build `build` (null: a checkout without one) doing `what` with lib/browser.mjs. */
function asBuild(build: string | null, what: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (build) env.UPA_BUILD_ID = build;
  else delete env.UPA_BUILD_ID;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const b = await import(${JSON.stringify(BROWSER)}); ${what}; process.exit(0);`], { env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, `${what}: ${r.stderr}`);
  return r;
}

after(async () => {
  if (await running()) asBuild(null, 'await b.stopBrowser()');
  try {
    info();
  } catch {}
  for (const { pid, chromePid } of seen.values()) {
    // The broker is started detached (its own process group, Chromium and its helpers in it): the group first.
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {}
    for (const p of [pid, chromePid]) {
      try {
        if (Number.isInteger(p) && p > 0 && alive(p)) process.kill(p, 'SIGKILL');
      } catch {}
    }
  }
});

test('UPG4: browser tool daemons of an older build are stopped or replaced; this build\'s are left alone', { skip: !chrome && 'no Chromium' }, async (t) => {
  await t.test('the server\'s start stops a broker from before (RC1 recorded no build), with its Chromium', async () => {
    asBuild(OLD, 'await b.ensureBrowser()');
    assert.ok(await running());
    const rc1 = info();
    delete rc1.build; // what RC1's browserd wrote
    fs.writeFileSync(INFO, JSON.stringify(rc1));
    const said: string[] = [];
    await Promise.all(tools.retireStaleToolDaemons((m) => said.push(m)));
    assert.equal(await running(), false, `the old broker answers no more: ${said.join(' | ')}`);
    assert.ok(await gone(rc1.pid), 'the old broker exited');
    assert.ok(await gone(rc1.chromePid), 'its Chromium exited');
    assert.match(said.join('\n'), /tools: web-browser: .*from before 0\.5\.0 RC3.*this is 0\.5\.0\+bbbbbbb/);
  });

  await t.test('ensureBrowser replaces another build\'s broker with this build\'s, which records its build', async () => {
    asBuild(OLD, 'await b.ensureBrowser()');
    const old = info();
    assert.equal(old.build, OLD);
    asBuild(NEW, 'await b.ensureBrowser()');
    assert.ok(await running());
    const now = info();
    assert.equal(now.build, NEW);
    assert.notEqual(now.pid, old.pid);
    assert.ok(await gone(old.pid), 'the old broker exited');
    assert.ok(await gone(old.chromePid), 'its Chromium exited');
  });

  await t.test('this build\'s broker is left alone, by the server\'s start, ensureBrowser and a checkout', async () => {
    const mine = info();
    await Promise.all(tools.retireStaleToolDaemons(() => {}));
    asBuild(NEW, 'await b.ensureBrowser()');
    asBuild(null, 'await b.ensureBrowser()');
    assert.ok(await running());
    assert.equal(info().pid, mine.pid);
    assert.ok(alive(mine.pid) && alive(mine.chromePid));
  });
});
