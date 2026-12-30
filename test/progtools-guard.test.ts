import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-TOOLS1 · Guarded integration test + PATH / env / prompt / verb wiring:
//   - safeenv.ts preserves npm & uv env vars and includes Kriya tools on sessionPath
//   - nativeguard.ts mounts ~/Kriya/bin and ~/Kriya/tools read-only and keeps npm cache/prefix + uv cache inside Kriya's folder
//   - real bwrap guarded shell (when available on Linux) runs node, keeps ~/.npm untouched, and refuses writes to ~/Kriya/tools
//   - master CLAUDE.md, worker rules, and host worker env include programming tools awareness & PATH
//   - programming_tools MCP verb answers status and offers Python (~40 MB) / non-bundled installer links

const ROOT = tmpDir('kriya-progtools-guard-');
const FAKE_HOME = path.join(ROOT, 'home');
const KDIR = path.join(FAKE_HOME, 'Kriya');
const AGENT = path.join(KDIR, 't2-tools', 'agent');
const WORK = path.join(AGENT, 'workspaces', 'w1');
fs.mkdirSync(path.join(KDIR, 'bin'), { recursive: true });
fs.mkdirSync(path.join(KDIR, 'tools', 'python'), { recursive: true });
fs.mkdirSync(path.join(AGENT, 'state'), { recursive: true });
fs.mkdirSync(WORK, { recursive: true });

process.env.UPA_HOME = AGENT;
process.env.KRIYA_DIR = KDIR;
process.env.KRIYA_RUNTIME = 'native';

after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { scrubbedEnv, sessionPath } = await import('../server/safeenv.ts');
const ng = await import('../server/nativeguard.ts');
const { workerRules } = await import('../server/workers.ts');
const { workerEnv } = await import('../server/hosts/hostworkers.ts');
const { VERBS } = await import('../server/verbs.ts');
const { npmPrefix } = await import('../server/engineinstall.ts');
const { buildToolsEnv } = await import('../server/progtools.ts');
const pt = await import('../server/progtools.ts');

test('a guarded worker on a Mac can run swiftc: the compiler’s module cache is in the worker’s own folder', { skip: process.platform !== 'darwin' && 'Mac only' }, (t) => {
  const plan = ng.resolveNativeGuardPlan({ id: 'w-swift', cwd: WORK }, {}, { HOME: FAKE_HOME, PATH: '/usr/bin:/bin' }, 'darwin', AGENT);
  assert.equal(ng.cacheEnv(plan).CLANG_MODULE_CACHE_PATH, path.join(plan.cacheDir!, 'clang'));
  if (!pt.detectNotBundled({ env: { HOME: FAKE_HOME, PATH: '/usr/bin' } }).find((x) => x.id === 'swift')!.installed) return t.skip('no Swift here');
  fs.writeFileSync(path.join(WORK, 'a.swift'), 'import Foundation\nprint(Date().timeIntervalSince1970 > 0 ? "runs" : "")\n');
  const c = ng.prepareNativeCommand({ id: 'w-swift', cwd: WORK }, ['/bin/bash', '-c', 'xcrun swiftc a.swift -o a && codesign --verify --strict a && ./a'], { HOME: FAKE_HOME, PATH: '/usr/bin:/bin' }, {}, { ...process.env, HOME: FAKE_HOME, KRIYA_NATIVE_GUARD: 'guard' });
  const r = spawnSync(c.file, c.args, { cwd: WORK, env: c.env, encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'runs'], r.stderr.slice(0, 800));
});

test('safeenv: scrubbedEnv keeps Kriya npm/uv vars and sessionPath includes Kriya bin & npm-global', () => {
  const env: NodeJS.ProcessEnv = {
    HOME: FAKE_HOME,
    KRIYA_DIR: KDIR,
    KRIYA_RUNTIME: 'native',
    PATH: '/usr/bin:/bin',
    NPM_CONFIG_CACHE: path.join(KDIR, 'tools', 'npm-cache'),
    npm_config_cache: path.join(KDIR, 'tools', 'npm-cache'),
    NPM_CONFIG_PREFIX: path.join(KDIR, 'tools', 'npm-global'),
    npm_config_prefix: path.join(KDIR, 'tools', 'npm-global'),
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    UV_CACHE_DIR: path.join(KDIR, 'tools', 'uv-cache'),
    UV_PYTHON_INSTALL_DIR: path.join(KDIR, 'tools', 'python'),
    UPA_PASSWORD: 'must-never-leak-secret',
  };
  const s = scrubbedEnv(env);
  assert.equal(s.NPM_CONFIG_CACHE, path.join(KDIR, 'tools', 'npm-cache'));
  assert.equal(s.npm_config_cache, path.join(KDIR, 'tools', 'npm-cache'));
  assert.equal(s.NPM_CONFIG_PREFIX, path.join(KDIR, 'tools', 'npm-global'));
  assert.equal(s.npm_config_prefix, path.join(KDIR, 'tools', 'npm-global'));
  assert.equal(s.NPM_CONFIG_UPDATE_NOTIFIER, 'false');
  assert.equal(s.UV_CACHE_DIR, path.join(KDIR, 'tools', 'uv-cache'));
  assert.equal(s.UV_PYTHON_INSTALL_DIR, path.join(KDIR, 'tools', 'python'));
  assert.equal(s.UPA_PASSWORD, undefined);

  const sp = sessionPath(env, 'linux').split(':');
  assert.ok(sp.includes(path.join(KDIR, 'bin')), `sessionPath includes ~/Kriya/bin: ${sp.join(':')}`);
  assert.ok(sp.includes(path.join(KDIR, 'tools', 'npm-global', 'bin')), `sessionPath includes npm-global/bin: ${sp.join(':')}`);

  // When portable Git shim exists AND no system git is on PATH, sessionPath includes ~/Kriya/tools/git/shim
  const gitShim = path.join(KDIR, 'tools', 'git', 'shim', 'git');
  fs.mkdirSync(path.dirname(gitShim), { recursive: true });
  fs.writeFileSync(gitShim, '#!/bin/sh\necho git\n', { mode: 0o755 });
  const spGit = sessionPath({ ...env, PATH: '/nonexistent-dir' }, 'linux').split(':');
  assert.ok(spGit.includes(path.join(KDIR, 'tools', 'git', 'shim')), `sessionPath includes portable git shim dir when no system git: ${spGit.join(':')}`);

  // progToolsPathShellSnippet forces bundled Git ahead of /usr/bin on macOS without CLT, and omits it completely when Homebrew Git exists
  const macNoCltSnippet = pt.progToolsPathShellSnippet({
    env: { HOME: '/Users/ana', KRIYA_DIR: '/Users/ana/Kriya', PATH: '/usr/bin:/bin' },
    platform: 'darwin',
    bundledToolsDir: '/App/vendor/progtools',
    xcodeSelectPath: () => null,
    exists: (p) => p === '/usr/bin/git' || p === '/App/vendor/progtools/git/shim/git' || p === '/App/vendor/progtools/git/bin/git',
  });
  assert.match(macNoCltSnippet, /\/App\/vendor\/progtools\/git\/shim.*export PATH="\$_kt_d/);

  const macBrewSnippet = pt.progToolsPathShellSnippet({
    env: { HOME: '/Users/ana', KRIYA_DIR: '/Users/ana/Kriya', PATH: '/opt/homebrew/bin:/usr/bin:/bin' },
    platform: 'darwin',
    bundledToolsDir: '/App/vendor/progtools',
    xcodeSelectPath: () => null,
    exists: (p) => p === '/opt/homebrew/bin/git' || p === '/App/vendor/progtools/git/shim/git' || p === '/App/vendor/progtools/git/bin/git',
  });
  assert.doesNotMatch(macBrewSnippet, /\/App\/vendor\/progtools\/git\/shim/, 'must NOT inject bundled git when Homebrew git exists');
});

test('nativeguard: mounts Kriya bin & tools read-only and isolates npm cache/prefix + uv cache inside Kriya folder', () => {
  const bundledDir = path.join(ROOT, 'bundled-progtools');
  fs.mkdirSync(bundledDir, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: FAKE_HOME, KRIYA_DIR: KDIR, KRIYA_BUNDLED_TOOLS_DIR: bundledDir, KRIYA_RUNTIME: 'native' };
  const plan = ng.resolveNativeGuardPlan({ id: 't2-tools-w1', cwd: WORK }, { role: 'shell' }, env, 'linux', AGENT);
  const realKBin = fs.realpathSync(path.join(KDIR, 'bin'));
  const realKTools = fs.realpathSync(path.join(KDIR, 'tools'));
  const realBundled = fs.realpathSync(bundledDir);
  assert.ok(plan.ro.includes(realKBin), `Kriya bin mounted RO in guard plan: ${plan.ro.join(', ')}`);
  assert.ok(plan.ro.includes(realKTools), `Kriya tools mounted RO in guard plan: ${plan.ro.join(', ')}`);
  assert.ok(plan.runtimeRo.includes(realBundled), `KRIYA_BUNDLED_TOOLS_DIR mounted in runtimeRo: ${plan.runtimeRo.join(', ')}`);

  const ce = ng.cacheEnv(plan);
  assert.ok(ce.npm_config_cache.startsWith(plan.tmpDir), `npm_config_cache inside worker tmp: ${ce.npm_config_cache}`);
  assert.equal(ce.NPM_CONFIG_CACHE, ce.npm_config_cache);
  assert.ok(ce.NPM_CONFIG_PREFIX.startsWith(plan.tmpDir), `NPM_CONFIG_PREFIX inside worker tmp: ${ce.NPM_CONFIG_PREFIX}`);
  assert.equal(ce.npm_config_prefix, ce.NPM_CONFIG_PREFIX);
  assert.equal(ce.NPM_CONFIG_UPDATE_NOTIFIER, 'false');
  assert.ok(ce.UV_CACHE_DIR.startsWith(plan.tmpDir), `UV_CACHE_DIR inside worker tmp: ${ce.UV_CACHE_DIR}`);
  assert.equal(ce.UV_PYTHON_DOWNLOADS, 'never');
  assert.equal(ce.PIP_REQUIRE_VIRTUALENV, '1');

  // guardedEnv always provides UV_PYTHON_INSTALL_DIR pointing at Kriya's managed Python dir even if not inherited
  const gEnv = ng.guardedEnv({ HOME: FAKE_HOME, KRIYA_DIR: KDIR, PATH: '/usr/bin:/bin' }, plan);
  assert.equal(gEnv.UV_PYTHON_INSTALL_DIR, path.join(KDIR, 'tools', 'python'));
  assert.equal(gEnv.UV_PYTHON_DOWNLOADS, 'never');
  assert.equal(gEnv.PIP_REQUIRE_VIRTUALENV, '1');

  // Verify Linux bwrap args bind Kriya bin & tools RO, bind KRIYA_BUNDLED_TOOLS_DIR AFTER --tmpfs /tmp, and pass npm/uv cache env vars
  const bwArgs = ng.bwrapArgs(plan, ['/bin/sh', '-c', 'true']);
  assert.ok(bwArgs.includes('--ro-bind-try') && bwArgs.includes(realKTools), 'bwrapArgs mounts Kriya tools RO');
  const tmpfsIdx = bwArgs.indexOf('/tmp');
  const bundledIdx = bwArgs.indexOf(realBundled);
  assert.ok(tmpfsIdx >= 0 && bundledIdx > tmpfsIdx, 'bwrapArgs binds KRIYA_BUNDLED_TOOLS_DIR RO after --tmpfs /tmp (needed for AppImage/tmp mounts)');
  assert.ok(bwArgs.includes('NPM_CONFIG_PREFIX') && bwArgs.includes('UV_CACHE_DIR'), 'bwrapArgs sets npm prefix & uv cache env');

  // Verify macOS Seatbelt profile allows read-only access to Kriya bin & tools (no write)
  const macPlan = ng.resolveNativeGuardPlan({ id: 't2-tools-mac', cwd: WORK }, { role: 'shell' }, env, 'darwin', AGENT);
  const sbpl = ng.buildSeatbeltProfile(macPlan);
  assert.ok(sbpl.includes(`(allow file-read* (subpath "${realKTools}"))`), 'Seatbelt allows read-only Kriya tools');
  assert.ok(!sbpl.includes(`(allow file-read* file-write* (subpath "${realKTools}"))`), 'Seatbelt never allows write to Kriya tools');

  // Verify Windows guard plan mounts Kriya bin & tools RO without touching blocked paths
  const winHome = 'C:\\Users\\Admin';
  const winAgent = 'C:\\Users\\Admin\\Kriya\\t2-tools\\agent';
  const winEnv: NodeJS.ProcessEnv = { USERPROFILE: winHome, HOME: winHome, KRIYA_RUNTIME: 'native' };
  const winPlan = ng.resolveNativeGuardPlan({ id: 't2-tools-win', cwd: `${winAgent}\\workspaces\\w1` }, { role: 'shell' }, winEnv, 'win32', winAgent);
  assert.ok(winPlan.ro.some((p) => p.toLowerCase().endsWith('\\kriya\\tools')), `Windows plan mounts Kriya\\tools RO: ${winPlan.ro.join(', ')}`);
  assert.ok(winPlan.ro.some((p) => p.toLowerCase().endsWith('\\kriya\\bin')), `Windows plan mounts Kriya\\bin RO: ${winPlan.ro.join(', ')}`);
});

test('guarded execution: node runs inside bwrap with npm cache/prefix inside Kriya tmp, zero writes to ~/.npm, ~/Kriya/tools read-only', (t) => {
  const caps = ng.nativeGuardStatus(true);
  if (process.platform !== 'linux' || !caps.available || caps.backend !== 'bwrap') {
    t.skip(`bwrap not usable here (${caps.backend}: ${caps.reason})`);
    return;
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: FAKE_HOME,
    KRIYA_DIR: KDIR,
    KRIYA_RUNTIME: 'native',
    ...pt.buildToolsEnv({ env: { HOME: FAKE_HOME, KRIYA_DIR: KDIR, PATH: '/usr/bin:/bin' }, platform: 'linux' }),
  };
  const plan = ng.resolveNativeGuardPlan({ id: 't2-tools-exec', cwd: WORK }, { role: 'shell', useScope: false }, env, 'linux', AGENT);
  ng.ensurePlanDirs(plan);
  const bw = ng.bwrapBin(env);
  const gEnv = ng.guardedEnv(env, plan);
  const script = [
    'set -e',
    'echo "NODE=$(node -v)"',
    'echo "CACHE=$npm_config_cache"',
    'echo "PREFIX=$NPM_CONFIG_PREFIX"',
    `if touch "${path.join(KDIR, 'tools', 'should-fail')}" 2>/dev/null; then echo "TOOLS_WRITABLE=1"; else echo "TOOLS_RO=1"; fi`,
  ].join('\n');
  const args = ng.bwrapArgs(plan, ['/bin/sh', '-c', script]);
  const r = spawnSync(bw, args, { env: gEnv, encoding: 'utf8', timeout: 15_000 });
  assert.equal(r.status, 0, `bwrap exited ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /NODE=v\d+\.\d+\.\d+/);
  assert.ok(r.stdout.includes(`CACHE=${path.join(plan.cacheDir!, 'npm')}`), r.stdout);
  assert.ok(r.stdout.includes(`PREFIX=${path.join(plan.cacheDir!, 'npm-global')}`), r.stdout);
  assert.match(r.stdout, /TOOLS_RO=1/, 'Kriya tools dir must be read-only inside the guard');
  assert.equal(fs.existsSync(path.join(FAKE_HOME, '.npm')), false, '~/.npm must never be created');
});

test('host workers workerEnv includes Kriya tools PATH and npm cache/prefix inside Kriya folder', () => {
  const env = workerEnv();
  assert.ok(env.NPM_CONFIG_CACHE?.includes(path.join('Kriya', 'tools', 'npm-cache')) || env.NPM_CONFIG_CACHE === path.join(KDIR, 'tools', 'npm-cache'), `NPM_CONFIG_CACHE=${env.NPM_CONFIG_CACHE}`);
  assert.ok(env.NPM_CONFIG_PREFIX?.includes(path.join('Kriya', 'tools', 'npm-global')) || env.NPM_CONFIG_PREFIX === path.join(KDIR, 'tools', 'npm-global'), `NPM_CONFIG_PREFIX=${env.NPM_CONFIG_PREFIX}`);
  // Under presence-decides precedence, either user's node is already on PATH (bundled dir omitted) or bundled node dir is added.
  const hasNodeOnPath = env.PATH.split(path.delimiter).some((d) => fs.existsSync(path.join(d, process.platform === 'win32' ? 'node.exe' : 'node')));
  assert.equal(hasNodeOnPath, true, `node must be reachable on host worker PATH: ${env.PATH}`);
});

test('workerRules includes the one-line programming tools summary', () => {
  const rules = workerRules([]);
  assert.match(rules, /PATH tools:/);
});

test('programming_tools MCP verb is available to master & worker for status and offers', async () => {
  const v = VERBS.programming_tools;
  assert.ok(v, 'programming_tools verb registered');
  assert.ok(v.roles.includes('master'), 'available to master');
  assert.ok(v.roles.includes('worker'), 'available to worker');
  const status = (await v.run({ action: 'status' }, { role: 'master', session: 'master' } as never)) as { promptLine: string; tools: unknown[] };
  assert.match(status.promptLine, /PATH tools:/);
  assert.ok(Array.isArray(status.tools) && status.tools.length === 3);

  const swift = (await v.run({ action: 'offer', tool: 'swift' }, { role: 'worker', session: 'w-1' } as never)) as { state: string; installerUrl?: string };
  assert.ok(['ready', 'not-bundled'].includes(swift.state));
});

test('engineinstall.npmPrefix stays in ~/Kriya/cli even after activateProgTools sets NPM_CONFIG_PREFIX', () => {
  const baseEnv: NodeJS.ProcessEnv = { HOME: FAKE_HOME, KRIYA_DIR: KDIR, KRIYA_RUNTIME: 'native', PATH: '/usr/bin:/bin' };
  const toolsEnv = buildToolsEnv({ env: baseEnv, platform: 'linux' });
  assert.equal(toolsEnv.NPM_CONFIG_PREFIX, path.join(KDIR, 'tools', 'npm-global'));
  // Engine CLIs must stay in ~/Kriya/cli (L18), separate from assistant/worker tools/npm-global.
  assert.equal(npmPrefix('linux', { ...baseEnv, ...toolsEnv }), path.join(KDIR, 'cli'));
  // Explicit custom overrides (e.g. tests or container) are still honored.
  assert.equal(npmPrefix('linux', { ...baseEnv, NPM_CONFIG_PREFIX: path.join(FAKE_HOME, '.custom-npm') }), path.join(FAKE_HOME, '.custom-npm'));
});
