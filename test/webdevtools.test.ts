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
  assert.ok(chrome.includes('--no-sandbox'), 'in the container its own user and the jail are the sandbox');
  assert.ok(chrome.some((x) => x.startsWith('--proxy-server=')), 'non-loopback traffic goes to a dead proxy');
  assert.ok(chrome.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.ok(!chrome.some((x) => /remote-debugging-port|user-data-dir/.test(x)), 'no debugging port, no profile chosen from outside');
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

// ---------------------------------------------------------------- the image wiring

test('image: its own user (own group, not agent), one sudo target, firewall rule, its jail policy', () => {
  const df = fs.readFileSync(path.join(ROOT, 'docker', 'agent.Dockerfile'), 'utf8');
  assert.match(df, /useradd -r -M -d \/var\/lib\/kriya-devtools -u \$\{DEVTOOLS_UID\} -U -s \/usr\/sbin\/nologin kriya-devtools/);
  assert.doesNotMatch(df, /useradd[^\n]*-G[^\n]*kriya-devtools/);
  assert.match(df, /'agent ALL=\(kriya-devtools\) NOPASSWD: \/opt\/upa\/tools\/web-devtools\/bin\/kriya-devtoolsd'/);
  assert.match(df, /Defaults>kriya-devtools [^\n]*env_reset/);
  assert.match(df, /install -d -o kriya-devtools -g kriya-devtools -m 0711 \/var\/lib\/kriya-devtools/);
  assert.match(df, /ln -s "\$shell" \/usr\/local\/bin\/chromium-headless-shell/, 'the headless shell (it runs in the jail)');
  assert.match(fs.readFileSync(path.join(TOOL, 'lib', 'devtoolsd.mjs'), 'utf8'), /strict \? \[HEADLESS_SHELL\]/);
  const fw = fs.readFileSync(path.join(ROOT, 'docker', 'upa-firewall'), 'utf8');
  assert.match(fw, /--uid-owner kriya-devtools/);
  const bin = fs.readFileSync(path.join(TOOL, 'bin', 'kriya-devtoolsd'), 'utf8');
  assert.match(bin, /KRIYA_JAIL_POLICY=\/opt\/upa\/tools\/web-devtools\/jail-policy\.json/);
  assert.match(bin, /exec env -i /, 'nothing of the caller\'s environment');
  const jp = JSON.parse(fs.readFileSync(path.join(TOOL, 'jail-policy.json'), 'utf8'));
  for (const h of ['/agent', '/home', '/shared', '/vault-key', '/var/lib/kriya-browser', '/run', '/root', '/tmp']) assert.ok(jp.hide.includes(h), h);
  assert.equal(jp.net.mode, 'full', 'the network is limited by the firewall (uid) and in Chromium; the jail proxy can\'t see the agent\'s dev servers');
  const m = JSON.parse(fs.readFileSync(path.join(TOOL, 'manifest.json'), 'utf8'));
  assert.equal(m.optIn, true);
  assert.equal(m.master, false);
  assert.equal(m.workers, true);
  assert.ok(!m.services?.length && !m.secrets?.length, 'no services, no secrets');
});
