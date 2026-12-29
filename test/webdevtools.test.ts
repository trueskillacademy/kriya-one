import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// DT1 (0.4.14): the web-devtools tool, Google's chrome-devtools-mcp on a clean test Chromium. Unit level:
// - the server's command line is fixed and safe (headless, a throwaway profile, no file: navigations, loopback only,
//   no telemetry, no CrUX, no update check, files only in its own folder, never a running browser of the user's);
// - the relay's own refusals (defence in depth before the server's): file:/chrome:/data: and non-loopback URLs,
//   files outside the tool's folder;
// - the tool is opt-in (Settings → Code & files: off by default) and never the master's when on for workers;
// - the image wiring: its own user (not in group agent), one sudo target, a firewall rule, its jail policy hides
//   the agent folder, the homes, /shared, the vault key and the web browser's folder.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = path.join(ROOT, 'tools', 'web-devtools');
const policy = await import(path.join(TOOL, 'lib', 'policy.mjs'));

test('the pinned version is the one in package.json and package-lock.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies['chrome-devtools-mcp'], policy.DEVTOOLS_MCP_VERSION, 'exact version, no range');
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const e = lock.packages['node_modules/chrome-devtools-mcp'];
  assert.equal(e.version, policy.DEVTOOLS_MCP_VERSION);
  assert.match(e.integrity, /^sha512-/);
  assert.equal(e.license, 'Apache-2.0');
});

test('the Settings card says the same version', async () => {
  const ct = await import('../server/onecodetools.ts');
  assert.equal(ct.DEVTOOLS_MCP_VERSION, policy.DEVTOOLS_MCP_VERSION);
});

test('serverArgs: a clean, headless, isolated test browser over a pipe, loopback only, nothing sent to Google', () => {
  const a: string[] = policy.serverArgs({ entry: '/x/cdm.js', exe: '/usr/local/bin/chromium', workspace: '/var/lib/kriya-devtools/r1/files' });
  assert.equal(a[0], '/x/cdm.js');
  for (const f of ['--headless', '--isolated', '--no-usage-statistics', '--no-performance-crux', '--fileNavigations=false', '--no-page-id-routing', '--no-category-extensions'])
    assert.ok(a.includes(f), f);
  assert.deepEqual(a.slice(a.indexOf('--executablePath'), a.indexOf('--executablePath') + 2), ['--executablePath', '/usr/local/bin/chromium']);
  assert.deepEqual(a.slice(a.indexOf('--workspace'), a.indexOf('--workspace') + 2), ['--workspace', '/var/lib/kriya-devtools/r1/files']);
  // Never a browser of the user's, never a profile of its own that stays.
  for (const bad of ['--browserUrl', '--wsEndpoint', '--autoConnect', '--userDataDir', '--allowUnrestrictedPaths', '--experimentalDevtools', '--categoryExtensions', '--categoryPwa'])
    assert.ok(!a.some((x) => x === bad || x.startsWith(bad + '=')), bad);
  // No --allowedUrlPattern: with it the server refuses network throttling; the proxy, the relay and the firewall hold instead.
  assert.ok(!a.includes('--allowedUrlPattern'));
  const chrome = a.filter((x) => x.startsWith('--chromeArg=')).map((x) => x.slice('--chromeArg='.length));
  // --no-sandbox follows chromiumSandbox() (S11: a container, root, or a kernel refusing user namespaces), which reads
  // this machine: asked here for both answers, so the test is the same on every machine (NAT-CI1).
  const sandboxed = (noSandbox: boolean) => policy.serverArgs({ entry: '/x/cdm.js', exe: '/usr/local/bin/chromium', workspace: '/w', noSandbox }).includes('--chromeArg=--no-sandbox');
  assert.equal(sandboxed(true), true, 'in a container (or no user namespaces) its own user and the jail are the sandbox');
  assert.equal(sandboxed(false), false, 'natively Chromium keeps its own sandbox');
  assert.equal(chrome.includes('--no-sandbox'), policy.chromiumSandbox({ exe: '/usr/local/bin/chromium' }).noSandbox, 'the default: this machine\'s answer');
  assert.ok(chrome.some((x) => x.startsWith('--proxy-server=')), 'non-loopback traffic goes to a dead proxy');
  assert.ok(chrome.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.ok(!chrome.some((x) => /remote-debugging-port|user-data-dir/.test(x)), 'no debugging port, no profile chosen from outside');
  // DT-MEM1: bounded memory and process count for low-RAM / SwiftShader WebGL sessions.
  assert.ok(chrome.some((x) => /^--js-flags=--max-old-space-size=\d+$/.test(x)), 'V8 heap cap set');
  assert.ok(chrome.some((x) => /^--renderer-process-limit=\d+$/.test(x)), 'renderer process limit set');
  assert.ok(!chrome.some((x) => x.startsWith('--force-gpu-mem-available-mb')), 'no-op --force-gpu-mem-available-mb flag removed');
  assert.ok(chrome.some((x) => /^--disk-cache-size=\d+$/.test(x)), 'disk cache cap set');
  for (const f of ['--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-sync'])
    assert.ok(chrome.includes(f), f);
});

test('DT-MEM1: createMemoryWatch triggers only after sustained RSS above limit and formats plain message', async () => {
  const { createMemoryWatch, memoryLimitMessage, SESSION_MEM_LIMIT_GB } = await import(path.join(TOOL, 'lib', 'devtoolsd.mjs'));
  assert.equal(SESSION_MEM_LIMIT_GB, 4);
  assert.equal(
    memoryLimitMessage(SESSION_MEM_LIMIT_GB),
    'the page used more than 4 GB; pause its animation loop or make the scene smaller',
  );
  let t = 1000;
  const limit = 4 * 1024 ** 3;
  const w = createMemoryWatch({ limitBytes: limit, sustainMs: 3000, now: () => t });
  // Below limit: never triggers
  assert.equal(w.sample(limit - 1), false);
  // Brief spike above limit then drops back below: resets timer, does not trigger
  t += 1000;
  assert.equal(w.sample(limit + 1), false);
  t += 2000;
  assert.equal(w.sample(limit - 1), false);
  // Sustained above limit for 3s: triggers on the 3s mark
  t += 1000;
  assert.equal(w.sample(limit + 100), false);
  t += 1500;
  assert.equal(w.sample(limit + 100), false);
  t += 1500;
  assert.equal(w.sample(limit + 100), true);
  // Resets after triggering
  t += 1000;
  assert.equal(w.sample(limit + 100), false);
});

test('DT-MEM1: above 6 GB the watch triggers at the first look, not after 3 s', async () => {
  const { createMemoryWatch } = await import(path.join(TOOL, 'lib', 'devtoolsd.mjs'));
  const GB = 1024 ** 3;
  let t = 1000;
  const w = createMemoryWatch({ now: () => t });
  assert.equal(w.sample(6 * GB + 1), true, 'the first look');
  t += 1000;
  assert.equal(w.sample(5 * GB), false, 'between 4 and 6 GB: only when it stays there');
  t += 1000;
  assert.equal(w.sample(6 * GB), false);
  t += 500;
  assert.equal(w.sample(7 * GB), true, 'it grew past 6 GB meanwhile');
  t += 1000;
  assert.equal(w.sample(5 * GB), false, 'and the 3 s start again');
  t += 3000;
  assert.equal(w.sample(5 * GB), true);
});

test('DT-MEM1: an answer of our own is written only between whole lines of the server\'s output', async () => {
  const { lineGate } = await import(path.join(TOOL, 'lib', 'devtoolsd.mjs'));
  const out: Buffer[] = [];
  const g = lineGate((b: Buffer) => out.push(Buffer.from(b)));
  const text = () => Buffer.concat(out).toString();
  g.own('{"own":1}');
  assert.equal(text(), '{"own":1}\n', 'nothing is half written: at once');
  const shot = Buffer.from(`{"shot":"${'é'.repeat(50)}"}\n{"next":1}\n{"half":`);
  g.pass(shot.subarray(0, 20)); // in the middle of a character
  g.own('{"own":2}');
  g.own('{"own":3}');
  assert.doesNotMatch(text(), /own":2/, 'waits');
  g.pass(shot.subarray(20));
  g.pass(Buffer.from('2}\n'));
  assert.deepEqual(text().trim().split('\n').map((l) => Object.keys(JSON.parse(l))[0]), ['own', 'shot', 'own', 'own', 'next', 'half']);
  assert.match(text(), /é{50}/);
});

test('DT-MEM1: worker notes warn about pausing continuous WebGL loops before screenshots', async () => {
  const notesMd = fs.readFileSync(path.join(TOOL, 'notes.md'), 'utf8');
  assert.match(notesMd, /WebGL/i, 'notes.md mentions WebGL');
  assert.match(notesMd, /pause|stop/i, 'notes.md advises pausing continuous WebGL loops');
  const mcpMod = await import(path.join(TOOL, 'mcp.mjs'));
  assert.match(mcpMod.NOTES, /WebGL/i, 'mcp.mjs NOTES mentions WebGL');
});

test('DT-MEM1: findSessionPids matches only this session tree or exact whole tmp path, never prefix-colliding sessions or unrelated shell commands', async () => {
  const { findSessionPids } = await import(path.join(TOOL, 'lib', 'devtoolsd.mjs'));
  const tmpDir = '/tmp/kriya-devtools-1000/s-abc/tmp';
  const procs = [
    // Own session root + child
    { pid: 100, ppid: 1, pgrp: 100, cmd: '/usr/bin/node chrome-devtools-mcp.js', env: `TMPDIR=${tmpDir}\0HOME=/tmp/h\0` },
    { pid: 101, ppid: 100, pgrp: 100, cmd: '/usr/bin/node helper.js', env: '' },
    // Detached Chromium belonging to this session (matched via exact --user-data-dir and TMPDIR) + its renderer child
    { pid: 200, ppid: 1, pgrp: 200, cmd: `/opt/chrome-headless-shell --headless --user-data-dir=${tmpDir}/profile1`, env: `TMPDIR=${tmpDir}\0` },
    { pid: 201, ppid: 200, pgrp: 200, cmd: '/opt/chrome-headless-shell --type=renderer', env: '' },
    // Another session whose tmp path only starts with tmpDir (prefix collision: tmp2, tmp-2)
    { pid: 300, ppid: 1, pgrp: 300, cmd: `/opt/chrome-headless-shell --headless --user-data-dir=${tmpDir}2/profile1`, env: `TMPDIR=${tmpDir}2\0` },
    { pid: 301, ppid: 1, pgrp: 301, cmd: `/opt/chrome-headless-shell --headless --user-data-dir=${tmpDir}-other/profile1`, env: `TMPDIR=${tmpDir}-other\0` },
    // Unrelated shell commands that merely mention tmpDir in their arguments
    { pid: 400, ppid: 1, pgrp: 400, cmd: `/bin/sh -c ls ${tmpDir}`, env: 'PATH=/usr/bin\0' },
    { pid: 401, ppid: 1, pgrp: 401, cmd: `grep -r foo ${tmpDir}/bar`, env: 'PATH=/usr/bin\0' },
    { pid: 402, ppid: 1, pgrp: 402, cmd: `bash -c echo "${tmpDir}"`, env: 'PATH=/usr/bin\0' },
  ];
  const found = findSessionPids(tmpDir, 100, { procs }).sort((a: number, b: number) => a - b);
  assert.deepEqual(found, [100, 101, 200, 201]);
  // Also check macOS/space-delimited Browser path and --user-data-dir= without env
  const macProcs = [
    { pid: 500, ppid: 1, pgrp: 500, cmd: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless --user-data-dir=${tmpDir}/p`, env: '' },
    { pid: 501, ppid: 1, pgrp: 501, cmd: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless --user-data-dir=${tmpDir}2/p`, env: '' },
    { pid: 502, ppid: 1, pgrp: 502, cmd: `bash -c echo --user-data-dir=${tmpDir}/p`, env: '' },
  ];
  assert.deepEqual(findSessionPids(tmpDir, 0, { procs: macProcs }), [500]);
});

test('DT-MEM1: findSessionPids against real /proc ignores prefix-colliding session and unrelated shell command', { skip: process.platform !== 'linux' }, async () => {
  const { spawn } = await import('node:child_process');
  const { findSessionPids } = await import(path.join(TOOL, 'lib', 'devtoolsd.mjs'));
  const base = tmpDir('dtmem-proc-');
  const ownTmp = path.join(base, 's-a', 'tmp');
  const otherTmp = `${ownTmp}2`;
  fs.mkdirSync(ownTmp, { recursive: true });
  fs.mkdirSync(otherTmp, { recursive: true });
  const spawnSleep = (cmd: string, args: string[], env: NodeJS.ProcessEnv) =>
    spawn(cmd, args, { env, stdio: 'ignore', detached: true });
  const ownProc = spawnSleep(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { PATH: process.env.PATH, TMPDIR: ownTmp });
  const otherProc = spawnSleep(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { PATH: process.env.PATH, TMPDIR: otherTmp });
  const shellProc = spawnSleep('/bin/sh', ['-c', `sleep 30 # ${ownTmp} --user-data-dir=${ownTmp}`], { PATH: process.env.PATH });
  try {
    await new Promise((r) => setTimeout(r, 150));
    const found = findSessionPids(ownTmp, 0);
    assert.ok(found.includes(ownProc.pid!), `expected own session pid ${ownProc.pid} in ${JSON.stringify(found)}`);
    assert.ok(!found.includes(otherProc.pid!), `prefix-colliding session pid ${otherProc.pid} must not match`);
    assert.ok(!found.includes(shellProc.pid!), `unrelated shell pid ${shellProc.pid} must not match`);
  } finally {
    for (const p of [ownProc, otherProc, shellProc]) {
      if (p.pid) try { process.kill(-p.pid, 'SIGKILL'); } catch { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
    }
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('serverEnv: no update check, no config discovery, no telemetry; HOME and TMPDIR its own; nothing of the caller', () => {
  const e = policy.serverEnv({ home: '/var/lib/kriya-devtools/r1/home', tmp: '/var/lib/kriya-devtools/r1/tmp', base: { PATH: '/usr/bin', UPA_TOKEN: 'secret', ANTHROPIC_API_KEY: 'k', LANG: 'C.UTF-8' } });
  assert.equal(e.CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS, '1');
  assert.equal(e.CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS, '1');
  assert.equal(e.CHROME_DEVTOOLS_MCP_NO_CONFIG_DISCOVERY, '1');
  assert.equal(e.HOME, '/var/lib/kriya-devtools/r1/home');
  assert.equal(e.TMPDIR, '/var/lib/kriya-devtools/r1/tmp');
  assert.equal(e.PATH, '/usr/bin');
  assert.equal(e.UPA_TOKEN, undefined);
  assert.equal(e.ANTHROPIC_API_KEY, undefined);
});

test('refusal: only http(s) pages on this machine (loopback) are opened', () => {
  const ws = '/var/lib/kriya-devtools/r1/files';
  const ok = (n: string, a: object) => assert.equal(policy.refusal(n, a, { workspace: ws }), null, `${n} ${JSON.stringify(a)}`);
  const no = (n: string, a: object, re: RegExp) => assert.match(String(policy.refusal(n, a, { workspace: ws })), re, `${n} ${JSON.stringify(a)}`);
  ok('new_page', { url: 'http://localhost:5173/' });
  ok('new_page', { url: 'http://127.0.0.1:8080/app?x=1' });
  ok('navigate_page', { url: 'https://localhost:3000/' });
  ok('navigate_page', { url: 'about:blank' });
  ok('navigate_page', { type: 'reload' });
  ok('list_network_requests', {});
  for (const u of ['file:///agent/.one/vault.json', 'FILE:///etc/passwd', 'chrome://settings', 'view-source:http://localhost/', 'devtools://devtools/x', 'chrome-extension://abc/x', 'data:text/html,<b>x</b>', 'javascript:alert(1)', 'filesystem:http://localhost/x'])
    no('navigate_page', { url: u }, /not opened|only/);
  for (const u of ['https://mail.google.com/', 'http://10.0.0.5:8080/', 'http://192.168.1.2/', 'http://host.docker.internal:7800/', 'http://localhost.evil.com/', 'http://127.0.0.1.nip.io/', 'http://[::1]:3000/'])
    no('new_page', { url: u }, /this machine|loopback/);
  // Kriya's own panel and canvas origin are on loopback too: never opened (the firewall agrees).
  for (const u of ['http://localhost:7800/', 'http://127.0.0.1:7900/canvas/x', 'http://localhost:7800/api/state'])
    no('navigate_page', { url: u }, /Kriya's own/);
});

test('refusal: files only in the tool\'s own folder (screenshots, traces, uploads)', () => {
  const ws = '/var/lib/kriya-devtools/r1/files';
  const r = (n: string, a: object) => policy.refusal(n, a, { workspace: ws });
  assert.equal(r('take_screenshot', {}), null);
  assert.equal(r('take_screenshot', { filePath: `${ws}/shot.png` }), null);
  assert.equal(r('performance_stop_trace', { filePath: 'trace.json.gz' }), null, 'relative = in its folder');
  assert.match(String(r('take_screenshot', { filePath: '/agent/master/x.png' })), /folder/);
  assert.match(String(r('performance_stop_trace', { filePath: `${ws}/../../x` })), /folder/);
  assert.match(String(r('upload_file', { uid: '1', filePaths: ['/agent/tool-data/web-browser/profile/Default/Cookies'] })), /folder/);
  assert.match(String(r('upload_file', { uid: '1', filePaths: [`${ws}/ok.png`, '/home/agent/.claude/.credentials.json'] })), /folder/);
  assert.match(String(r('lighthouse_audit', { outputDirPath: '/shared' })), /folder/);
});

// ---------------------------------------------------------------- opt-in (server/tools.ts + Settings)

test('the tool is opt-in and never the master\'s: off by default, "workers" puts it in workers\' sessions only', async () => {
  const home = tmpDir('kriya-devtools-');
  process.env.UPA_HOME = home;
  process.env.UPA_TOOLS = 'web-devtools,file-search';
  const tools = await import('../server/tools.ts');
  const ct = await import('../server/onecodetools.ts');
  const reg = await import('../server/onesettingsreg.ts');
  const files = new Map<string, unknown>();
  ct.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, JSON.parse(JSON.stringify(d))) });
  tools.loadTools();
  const s = reg.oneSetting('codetools.devtools');
  assert.ok(s, 'a setting');
  assert.equal(s!.approval, 'ask', 'the assistant can\'t switch it on by itself');
  assert.equal(await s!.get(), 'off');
  assert.ok(!tools.listTools().some((t) => t.slug === 'web-devtools'), 'off: not even listed');
  assert.ok(!('web-devtools' in tools.mcpServersFor('tok', 'all')));
  assert.ok(!tools.workerDefaultTools().includes('web-devtools'));
  assert.ok(tools.workerDefaultTools().includes('file-search'), 'other tools unchanged');

  await s!.set!('workers');
  assert.equal(await s!.get(), 'workers');
  assert.deepEqual(files.get('codetools.json') && (files.get('codetools.json') as { devtools: string }).devtools, 'workers');
  assert.ok(tools.workerDefaultTools().includes('web-devtools'), 'workers get it');
  assert.ok('web-devtools' in tools.mcpServersFor('tok', ['web-devtools']), 'a worker given it');
  assert.ok(!('web-devtools' in tools.mcpServersFor('tok', 'all')), 'the master never');
  assert.match(ct.codeToolsSection(), /web-devtools/, 'the master is told to give it to workers on web apps');

  await assert.rejects(async () => s!.set!('everyone'), /off or workers/);
  await s!.set!('off');
  assert.ok(!tools.workerDefaultTools().includes('web-devtools'));
  assert.doesNotMatch(ct.codeToolsSection(), /web-devtools/);

  // A 0.4.13 codetools.json (no devtools key) reads as off.
  ct._reset();
  ct.init({ read: <T>() => ({ graphviz: true, gortex: false, tracked: [] }) as T, write: () => {} });
  assert.equal(await s!.get(), 'off');
});

// ---------------------------------------------------------------- the tool's wiring

test('manifest: opt-in, workers only, no services or secrets; no container daemon or jail policy left', () => {
  assert.ok(!fs.existsSync(path.join(TOOL, 'bin', 'kriya-devtoolsd')) && !fs.existsSync(path.join(TOOL, 'jail-policy.json')));
  const m = JSON.parse(fs.readFileSync(path.join(TOOL, 'manifest.json'), 'utf8'));
  assert.equal(m.optIn, true);
  assert.equal(m.master, false);
  assert.equal(m.workers, true);
  assert.ok(!m.services?.length && !m.secrets?.length, 'no services, no secrets');
});
