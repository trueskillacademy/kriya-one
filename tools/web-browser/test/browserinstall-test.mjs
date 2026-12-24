// NAT-BROWSER1 (0.5.3) · install-if-missing (lib/browserinstall.mjs) with a fake installer: a browser already there is
// used as it is; none → Kriya's own Chromium is installed once (Playwright's `install chromium`), its state written for
// Setup and /healthz (browser-install.json); a failure never throws, says why, and is not retried on every call; the
// first browser_open with no browser installs it and says so.
//   node tools/web-browser/test/browserinstall-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FAIL_RETRY_MS, browserOrInstall, ensureBrowserInstalled, installCommand, libraryFix, readStatus, statusFile } from '../lib/browserinstall.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wb-install-'));
const KRIYA = { path: '/c/ms-playwright/chromium-1248/chrome-linux-arm64/chrome', kind: 'kriya', name: 'Chromium' };
const CHROME = { path: '/usr/bin/google-chrome', kind: 'system', name: 'Google Chrome' };

/** A machine with no browser until the fake installer "downloads" one. */
function machine({ fails = null, installs = KRIYA, slowMs = 0 } = {}) {
  const m = { browser: null, calls: 0 };
  m.find = () => m.browser;
  m.install = async ({ log } = {}) => {
    m.calls++;
    log?.('Downloading Chromium 156.0.8078.4 (playwright chromium v1248) from https://cdn.playwright.dev/…');
    if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
    if (fails) throw new Error(fails);
    m.browser = installs;
  };
  return m;
}

test('a browser already there: no install, the state says which one', async () => {
  const dir = tmp();
  const m = machine();
  m.browser = CHROME;
  const r = await ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install });
  assert.equal(m.calls, 0);
  assert.equal(r.state, 'ready');
  assert.deepEqual(r.browser, CHROME);
  assert.equal(r.installed, false);
  assert.equal(readStatus(dir).state, 'ready');
  assert.equal(readStatus(dir).browser.name, 'Google Chrome');
});

test("none found: installs Kriya's own Chromium once, then ready", async () => {
  const dir = tmp();
  const m = machine();
  const lines = [];
  const r = await ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install, log: (l) => lines.push(l) });
  assert.equal(m.calls, 1);
  assert.equal(r.state, 'ready');
  assert.equal(r.installed, true);
  assert.deepEqual(r.browser, KRIYA);
  assert.ok(lines.some((l) => /Downloading Chromium/.test(l)), 'the installer progress reaches the log');
  const s = JSON.parse(fs.readFileSync(statusFile(dir), 'utf8'));
  assert.equal(s.state, 'ready');
  assert.equal(s.browser.kind, 'kriya');
  // the next call finds it: no second install
  await ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install });
  assert.equal(m.calls, 1);
});

test('concurrent callers in one process share one install', async () => {
  const dir = tmp();
  const m = machine({ slowMs: 50 });
  const [a, b] = await Promise.all([
    ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install }),
    ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install }),
  ]);
  assert.equal(m.calls, 1);
  assert.equal(a.state, 'ready');
  assert.equal(b.state, 'ready');
});

test('a failed install never throws, says why, and is not retried on every call (force retries)', async () => {
  const dir = tmp();
  const m = machine({ fails: 'getaddrinfo ENOTFOUND cdn.playwright.dev' });
  let t = 1_000_000;
  const now = () => t;
  const r = await ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install, now });
  assert.equal(r.state, 'failed');
  assert.match(r.why, /ENOTFOUND/);
  assert.equal(readStatus(dir).state, 'failed');
  assert.match(readStatus(dir).why, /ENOTFOUND/);
  // within the retry pause: the same answer, no new download
  const again = await ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install, now });
  assert.equal(again.state, 'failed');
  assert.equal(m.calls, 1);
  // Retry (Setup) forces it
  await ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install, now, force: true });
  assert.equal(m.calls, 2);
  // after the pause it tries again by itself
  t += FAIL_RETRY_MS + 1;
  await ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install, now });
  assert.equal(m.calls, 3);
});

test('installed but still nothing found, or the browser does not run: failed with the reason', async () => {
  const dir = tmp();
  const m = machine({ installs: null });
  const r = await ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install });
  assert.equal(r.state, 'failed');
  assert.match(r.why, /no browser was found after/i);

  const dir2 = tmp();
  const m2 = machine();
  const libs = 'error while loading shared libraries: libnss3.so';
  const fix = async (why) => ({ missingLibs: why === libs, fixCmd: 'sudo apt-get install -y --no-install-recommends libnss3' });
  const r2 = await ensureBrowserInstalled({ stateDir: dir2, find: m2.find, install: m2.install, fix, verify: async () => ({ ok: false, why: libs }) });
  assert.equal(r2.state, 'failed');
  assert.equal(r2.detail, libs);
  assert.match(r2.why, /system libraries are missing/);
  assert.match(r2.fixCmd, /apt-get install/);
});

test('another process installing (a live pid in the state): waits for it instead of a second download', async () => {
  const dir = tmp();
  fs.writeFileSync(statusFile(dir), JSON.stringify({ state: 'installing', pid: 4242, at: Date.now() }));
  const m = machine();
  setTimeout(() => (m.browser = KRIYA), 60);
  const r = await ensureBrowserInstalled({ stateDir: dir, find: m.find, install: m.install, alive: (pid) => pid === 4242, pollMs: 20 });
  assert.equal(m.calls, 0);
  assert.equal(r.state, 'ready');
  // a dead installer's leftover state is ignored
  const dir2 = tmp();
  fs.writeFileSync(statusFile(dir2), JSON.stringify({ state: 'installing', pid: 999999, at: Date.now() }));
  const m2 = machine();
  const r2 = await ensureBrowserInstalled({ stateDir: dir2, find: m2.find, install: m2.install, alive: () => false });
  assert.equal(m2.calls, 1);
  assert.equal(r2.state, 'ready');
});

test("the installer command: the bundled Node runs playwright-core's CLI `install chromium`", () => {
  const c = installCommand({ nodeModules: '/app/node_modules', execPath: '/app/engine/node/bin/node' });
  assert.equal(c.cmd, '/app/engine/node/bin/node');
  assert.deepEqual(c.args, [path.join('/app/node_modules', 'playwright-core', 'cli.js'), 'install', 'chromium']);
});

test('browser_open with no browser: installs it once and says so; a browser there: no note', async () => {
  const m = machine();
  const install = () => ensureBrowserInstalled({ stateDir: tmp(), find: m.find, install: m.install });
  const first = await browserOrInstall({ find: m.find, install });
  assert.equal(first.exe, KRIYA.path);
  assert.match(first.note, /no browser was found on this computer/i);
  assert.match(first.note, /installed its own Chromium/i);
  const second = await browserOrInstall({ find: m.find, install });
  assert.equal(second.exe, KRIYA.path);
  assert.equal(second.note, '');
  assert.equal(m.calls, 1);

  const bad = machine({ fails: 'disk full' });
  await assert.rejects(
    browserOrInstall({ find: bad.find, install: () => ensureBrowserInstalled({ stateDir: tmp(), find: bad.find, install: bad.install }) }),
    /could not install its own Chromium: disk full/,
  );
});

// kriya-native.ps1 shows these lines on a Windows console (OEM code page): typographic quotes, dashes and the
// ellipsis come out garbled there ("Kriya's own Chromium … into …" → "ΓÇª"), so the script prints plain ASCII only.
test('bin/ensure-browser.mjs prints plain ASCII (the Windows console of kriya-native.ps1)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath, pathToFileURL } = await import('node:url');
  const dir = tmp();
  try {
    const nm = path.join(dir, 'node_modules', 'playwright-core');
    fs.mkdirSync(nm, { recursive: true });
    // a fake installer: progress with an ellipsis, then a failure (no browser appears)
    fs.writeFileSync(path.join(nm, 'cli.js'), "console.log('Downloading Chromium 156 from https://cdn.example/\\u2026 50%');\nconsole.log('Kriya\\u2019s \\u2014 done 100%');\nconsole.error('Error: nope \\u2026');\nprocess.exit(1);\n");
    const pbp = path.join(dir, 'pbp');
    fs.mkdirSync(pbp);
    const eb = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ensure-browser.mjs');
    const env = { PATH: path.dirname(process.execPath), HOME: dir, KRIYA_RUNTIME: 'native', PLAYWRIGHT_BROWSERS_PATH: pbp, UPA_NODE_MODULES: path.join(dir, 'node_modules') };
    // This computer's own browsers (macOS /Applications, the Linux PATH and /usr/bin, /opt, /snap, Windows Program
    // Files) must not count: the child sees none of the places browserfind.mjs looks for one (a preload hides them).
    const finder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'browserfind.mjs');
    const hide = path.join(dir, 'no-system-browser.mjs');
    fs.writeFileSync(hide, `import fs from 'node:fs';\nimport { browserCandidates } from ${JSON.stringify(pathToFileURL(finder).href)};\nconst hidden = new Set(browserCandidates(process.env, process.platform, () => true, () => []).filter((c) => c.kind === 'system').map((c) => c.path));\nconst real = fs.existsSync;\nfs.existsSync = (p) => (hidden.has(String(p)) ? false : real(p));\n`);
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(hide).href, eb, '--state', path.join(dir, 'state')], { env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Browser: none found on this computer/);
    assert.match(r.stdout, /Browser: not installed/);
    const bad = [...(r.stdout + r.stderr)].filter((c) => c.charCodeAt(0) > 0x7e);
    assert.deepEqual(bad, [], r.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the fix for missing libraries: a plain apt-get command, on Linux with apt only, with package names only', async () => {
  const err = 'chrome: error while loading shared libraries: libnss3.so: cannot open shared object file: No such file or directory';
  const dry = async () => 'Missing system dependencies (4):\n  fonts-unifont\n  libnss3\n  libglib2.0-0t64\n  lib;rm -rf x\n';
  assert.deepEqual(await libraryFix(err, { platform: 'linux', dryRun: dry }), { missingLibs: true, fixCmd: 'sudo apt-get install -y --no-install-recommends libnss3 libglib2.0-0t64' });
  // no apt (or a Linux Playwright does not know): the libraries are named as the reason, no command that can't work
  assert.deepEqual(await libraryFix(err, { platform: 'linux', dryRun: async () => { throw new Error('no apt-get'); } }), { missingLibs: true, fixCmd: null });
  // another reason, or another system: nothing about libraries
  assert.deepEqual(await libraryFix('spawn EACCES', { platform: 'linux', dryRun: dry }), { missingLibs: false, fixCmd: null });
  assert.deepEqual(await libraryFix(err, { platform: 'darwin', dryRun: dry }), { missingLibs: false, fixCmd: null });
});
