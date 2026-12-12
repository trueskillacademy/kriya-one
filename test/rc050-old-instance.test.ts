// 0.5.0 RC: native Kriya One installed while a Kriya One 0.4.19 (the image-based install) is still there. Both use
// ~/Kriya/<name>/kriya-one.env and port 8810 by default. Before this fix every native path took the 0.4 file as its own:
// kriya-native.sh install/start read its port (8810, the running 0.4 panel) and rewrote the file; the desktop shell
// connected to the 0.4 panel on that port; install-app.sh/.ps1 waited for that panel to answer as the new build and
// rolled back. Now each of them refuses, with a clear message, before changing anything (install.sh's own cases are in
// rc050-install-linux.test.ts).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-rc050-old-');
const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), '/usr/bin/pwsh'].find((p) => p && fs.existsSync(p));
// What deploy/one/install.sh 0.4.19 saves (save_env): no KRIYA_RUNTIME, the image it runs.
const OLD_ENV = 'KRIYA_ONE_NAME=assistant\nKRIYA_ONE_PORT=8810\nKRIYA_ONE_CANVAS_PORT=8910\nKRIYA_ONE_IMAGE=ghcr.io/trueskillacademy/kriya-one:0.4.19\nKRIYA_ONE_MEMORY=4g\nKRIYA_DIR=/home/u/Kriya\nKRIYA_ONE_SHARES=\n';
let n = 0;
function home(envText = OLD_ENV) {
  const h = path.join(ROOT, `h${++n}`);
  const inst = path.join(h, 'Kriya', 'assistant');
  fs.mkdirSync(inst, { recursive: true });
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), envText);
  return { h, kdir: path.join(h, 'Kriya'), inst, env: path.join(inst, 'kriya-one.env') };
}
const listing = (d: string) => fs.readdirSync(d, { recursive: true }).map(String).sort();

test('kriya-native.sh: install, start, restart, stop, uninstall --purge refuse a 0.4 instance and leave it as it was; status still reads', () => {
  const m = home();
  const before = listing(m.h);
  for (const cmd of [['install'], ['start'], ['restart'], ['stop'], ['uninstall', '--purge'], ['open']]) {
    const r = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), ...cmd, '--data', m.kdir, '--app-root', REPO, '--no-systemd'], { encoding: 'utf8', env: { ...process.env, HOME: m.h } });
    assert.equal(r.status, 1, `${cmd[0]}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /belongs to Kriya One 0\.4 \(the image-based install, port 8810\)/, cmd[0]);
    assert.match(r.stderr, /--name kriya/);
    assert.match(r.stderr, /data\/master\/memory/);
  }
  assert.equal(fs.readFileSync(m.env, 'utf8'), OLD_ENV, 'its kriya-one.env is untouched');
  assert.deepEqual(listing(m.h), before, 'nothing was created in or next to it');
  const st = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'status', '--data', m.kdir, '--app-root', REPO], { encoding: 'utf8', env: { ...process.env, HOME: m.h } });
  assert.equal(st.status, 0, st.stderr);
});

test('kriya-native.sh: a native kriya-one.env (KRIYA_RUNTIME=native) is not mistaken for a 0.4 one', () => {
  const m = home('KRIYA_RUNTIME=native\nKRIYA_ONE_PORT=8810\n');
  const r = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'stop', '--data', m.kdir, '--app-root', REPO, '--no-systemd'], { encoding: 'utf8', env: { ...process.env, HOME: m.h } });
  assert.doesNotMatch(r.stderr, /Kriya One 0\.4/);
});

test('desktop shell: oldInstance() names the 0.4 instance, its port and the way over; a native or missing file is not one', async () => {
  const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
  const m = home();
  const inst = lib.instanceInfo({ KRIYA_DIR: m.kdir }, m.h);
  const o = lib.oldInstance(lib.readEnvFile(inst.envFile), inst);
  assert.equal(o.port, 8810);
  assert.equal(o.message, `Kriya One 0.4 still uses ${m.inst}`);
  assert.match(o.detail, /won't change or reuse it/);
  assert.match(o.detail, /data\/master\/memory/);
  assert.equal(lib.oldInstance({ KRIYA_RUNTIME: 'native', KRIYA_ONE_PORT: '8810' }, inst), null);
  assert.equal(lib.oldInstance({}, inst), null);
  // bootLocal asks before starting or connecting anything
  const main = fs.readFileSync(path.join(REPO, 'desktop', 'main.mjs'), 'utf8');
  const boot = main.slice(main.indexOf('async function bootLocal()'));
  assert.ok(boot.indexOf('lib.oldInstance(') < boot.indexOf('ensureBackend('), 'the check comes before the backend is started or reached');
});

test('install-app.sh (macOS): refuses over a 0.4 instance before reading the release; nothing changed', () => {
  const m = home();
  const apps = path.join(m.h, 'Applications');
  fs.mkdirSync(apps);
  const r = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'install-app.sh'), '--no-open'], {
    encoding: 'utf8',
    env: { ...process.env, HOME: m.h, KRIYA_NATIVE_OS: 'Darwin', KRIYA_APPLICATIONS: apps, KRIYA_CHANNEL: 'https://127.0.0.1:9/never', KRIYA_UPDATE_CACHE: path.join(m.h, 'cache') },
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /belongs to Kriya One 0\.4 \(the image-based install, port 8810\).*Nothing was changed\./s);
  assert.doesNotMatch(r.stdout + r.stderr, /reading the release|couldn't reach/);
  assert.deepEqual(fs.readdirSync(apps), []);
  assert.equal(fs.readFileSync(m.env, 'utf8'), OLD_ENV);
});

test('install-app.ps1 and kriya-native.ps1 (PowerShell 7 here): refuse a 0.4 instance before anything changes', { skip: !PWSH && 'no pwsh' }, () => {
  const m = home();
  const app = path.join(m.h, 'AppData', 'Local', 'Programs', 'Kriya One');
  const r = spawnSync(PWSH!, ['-NoProfile', '-File', path.join(REPO, 'deploy', 'one', 'install-app.ps1'), '-NoOpen'], {
    encoding: 'utf8',
    env: { ...process.env, HOME: m.h, USERPROFILE: m.h, LOCALAPPDATA: path.join(m.h, 'AppData', 'Local'), KRIYA_DIR: m.kdir, KRIYA_NATIVE_OS: 'Windows', KRIYA_CHANNEL: 'https://127.0.0.1:9/never', KRIYA_APP_DIR: app },
  });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /belongs to Kriya One 0\.4 \(the image-based install, port 8810\)/);
  assert.doesNotMatch(r.stdout + r.stderr, /couldn't reach/);
  assert.equal(fs.readFileSync(m.env, 'utf8'), OLD_ENV);
  const k = spawnSync(PWSH!, ['-NoProfile', '-File', path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'install', '-Data', m.kdir, '-AppRoot', REPO], { encoding: 'utf8', env: { ...process.env, HOME: m.h, USERPROFILE: m.h } });
  assert.notEqual(k.status, 0);
  assert.match(k.stdout + k.stderr, /belongs to Kriya One 0\.4 \(the image-based install, port 8810\).*-Name kriya/s);
  assert.equal(fs.readFileSync(m.env, 'utf8'), OLD_ENV);
  assert.ok(!fs.existsSync(path.join(m.inst, 'logs')), 'not even a log folder in it');
});
