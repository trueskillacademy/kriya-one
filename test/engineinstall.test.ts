import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// Kriya One installs the proprietary engine CLIs on first use (server/engineinstall.ts, docs/kriya-one/ENGINE-CLIS.md):
// into the home volume, pinned, with progress, a retry, an offline message, and an update when an older one is here.
// Here the install script is a fake that writes a fake CLI; nothing is downloaded.

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'engineinstall-'));
const HOME = path.join(ROOT, 'home');
fs.mkdirSync(HOME, { recursive: true });
Object.assign(process.env, { HOME, NPM_CONFIG_PREFIX: path.join(HOME, '.npm-global'), PATH: '/usr/bin:/bin', UPA_HOME: path.join(ROOT, 'data'), UPA_ENGINE_INSTALL: '1', UPA_AGY_HOME: HOME, CLAUDE_CONFIG_DIR: path.join(HOME, '.claude') });
delete process.env.UPA_CLAUDE_BIN;
delete process.env.UPA_AGY_BIN;
delete process.env.UPA_SESSION_USER;
const ei = await import('../server/engineinstall.ts');
const { CLAUDE_CODE_VERSION } = await import('../server/claudecode.ts');
const { AGY_VERSION } = await import('../server/agyproto.ts');

/** A fake CLI that prints its version. */
const fakeCli = (file: string, version: string) => `mkdir -p '${path.dirname(file)}' && printf '#!/bin/sh\\necho "${version} (fake)"\\n' > '${file}' && chmod 755 '${file}'`;
const online = (async () => new Response('', { status: 200 })) as unknown as typeof fetch;
const offline = (async () => {
  throw new Error('getaddrinfo EAI_AGAIN');
}) as unknown as typeof fetch;
Object.assign(ei._test, { fetcher: online, retryMs: 10, tries: 2 });

test('installs inside Kriya One container and Kriya Native by default, honoring UPA_ENGINE_INSTALL=0|1', () => {
  const keepInstall = process.env.UPA_ENGINE_INSTALL;
  const keepRuntime = process.env.KRIYA_RUNTIME;
  try {
    delete process.env.UPA_ENGINE_INSTALL;
    delete process.env.KRIYA_RUNTIME;
    process.env.KRIYA_ONE_CONTAINER = '';
    assert.equal(ei.enabled(), false);
    process.env.KRIYA_ONE_CONTAINER = '1';
    assert.equal(ei.enabled(), true);
    process.env.KRIYA_ONE_CONTAINER = '';
    process.env.KRIYA_RUNTIME = 'native';
    assert.equal(ei.enabled(), true, 'KRIYA_RUNTIME=native enables auto-install by default');
    process.env.UPA_ENGINE_INSTALL = '0';
    assert.equal(ei.enabled(), false, 'explicit UPA_ENGINE_INSTALL=0 overrides native default');
    process.env.KRIYA_RUNTIME = '';
    process.env.UPA_ENGINE_INSTALL = '1';
    assert.equal(ei.enabled(), true, 'explicit UPA_ENGINE_INSTALL=1 enables anywhere');
  } finally {
    if (keepInstall === undefined) delete process.env.UPA_ENGINE_INSTALL;
    else process.env.UPA_ENGINE_INSTALL = keepInstall;
    if (keepRuntime === undefined) delete process.env.KRIYA_RUNTIME;
    else process.env.KRIYA_RUNTIME = keepRuntime;
    delete process.env.KRIYA_ONE_CONTAINER;
  }
});

test('the pins and where each goes: Claude Code into the npm prefix in the home volume, agy into ~/.local/bin', () => {
  assert.equal(ei.SPECS.claude.want, CLAUDE_CODE_VERSION);
  assert.equal(ei.SPECS.agy.want, AGY_VERSION);
  assert.equal(ei.SPECS.claude.target(), path.join(HOME, '.npm-global', 'bin', 'claude'));
  assert.equal(ei.SPECS.agy.target(), path.join(HOME, '.local', 'bin', 'agy'));
  assert.match(ei.SPECS.claude.script(), new RegExp(`npm install -g .*@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION.replace(/\./g, '\\.')}`));
  assert.match(ei.SPECS.claude.script(), /--prefix '.*\.npm-global'/);
  assert.match(ei.SPECS.agy.script(), /sha512sum -c/);
  assert.match(ei.SPECS.claude.licence, /proprietary/);
  assert.match(ei.SPECS.agy.licence, /proprietary/);
  assert.match(ei.SPECS.codex.licence, /Apache-2\.0/);
  assert.equal(ei.cliFor('local'), 'claude', 'a Local model runs on Claude Code');
});

test('offline: a clear message, nothing installed; Retry when online installs it, with progress on the way', async () => {
  const real = ei.SPECS.claude.script;
  ei.SPECS.claude.script = () => `echo "Downloading Claude Code ${CLAUDE_CODE_VERSION} from npm…"\nsleep 0.3\n${fakeCli(ei.SPECS.claude.target(), CLAUDE_CODE_VERSION)}`;
  try {
    assert.equal((await ei.check('claude', true)).state, 'missing');
    ei._test.fetcher = offline;
    const off = await ei.install('claude');
    assert.equal(off.state, 'offline');
    assert.match(off.error!, /can't reach registry\.npmjs\.org/);
    assert.match(off.error!, /Retry/);
    ei._test.fetcher = online;
    const seen: string[] = [];
    const stop = ei.onChange((_id, s) => seen.push(`${s.state}:${s.progress ?? ''}`));
    const p = ei.install('claude', 'Retry');
    assert.equal(ei.install('claude'), p, 'one install at a time');
    const done = await p;
    stop();
    assert.equal(done.state, 'installed');
    assert.equal(done.version, CLAUDE_CODE_VERSION);
    assert.equal(done.bin, ei.SPECS.claude.target());
    assert.ok(seen.some((x) => x.startsWith('installing:Downloading Claude Code')), seen.join(' | '));
    assert.ok(fs.existsSync(path.join(process.env.UPA_HOME!, '.one', 'engine-install', 'claude.log')));
  } finally {
    ei.SPECS.claude.script = real;
  }
});

test('a failing install is tried again, then says failed with the end of its output', async () => {
  const real = ei.SPECS.agy.script;
  let n = 0;
  const marker = path.join(ROOT, 'tries');
  ei.SPECS.agy.script = () => (n++, `echo try >> '${marker}'; echo "curl: (22) The requested URL returned error: 503" >&2; exit 22`);
  try {
    const s = await ei.install('agy');
    assert.equal(s.state, 'failed');
    assert.equal(s.attempts, 2);
    assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 2);
    assert.match(s.error!, /503/);
    assert.match(s.error!, /Retry/);
  } finally {
    ei.SPECS.agy.script = real;
  }
});

test('an older version than the pin is "outdated" and an install updates it; a newer one is kept', async () => {
  const target = ei.SPECS.agy.target();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '#!/bin/sh\necho "1.0.0"\n', { mode: 0o755 });
  assert.equal((await ei.check('agy', true)).state, 'outdated');
  const real = ei.SPECS.agy.script;
  ei.SPECS.agy.script = () => fakeCli(target, AGY_VERSION);
  try {
    const s = await ei.install('agy', 'update');
    assert.equal(s.state, 'installed');
    assert.equal(s.version, AGY_VERSION);
    fs.writeFileSync(target, '#!/bin/sh\necho "99.0.0"\n', { mode: 0o755 });
    assert.equal((await ei.check('agy', true)).state, 'installed');
  } finally {
    ei.SPECS.agy.script = real;
  }
});

test('at start: the running engine, workers’ engines and engines used before are installed; the rest waits', async () => {
  fs.rmSync(path.join(HOME, '.local'), { recursive: true, force: true });
  fs.rmSync(path.join(HOME, '.npm-global'), { recursive: true, force: true });
  const asked: string[] = [];
  const reals = { claude: ei.SPECS.claude.script, agy: ei.SPECS.agy.script, codex: ei.SPECS.codex.script };
  for (const id of ei.CLIS) ei.SPECS[id].script = () => (asked.push(id), fakeCli(ei.SPECS[id].target(), ei.SPECS[id].want));
  try {
    // An upgrade from an image that had Claude Code: its sign-in is in the volume; agy ran here before too.
    fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(HOME, '.claude', '.credentials.json'), '{"x":1}');
    fs.mkdirSync(path.join(HOME, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });
    assert.equal(ei.signedInBefore('claude'), true);
    assert.equal(ei.signedInBefore('agy'), true);
    await ei.ensureAtStart({ engine: 'local', workerEngines: [] });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(asked.sort(), ['agy', 'claude']);
    assert.equal(fs.readFileSync(path.join(HOME, '.claude', '.credentials.json'), 'utf8'), '{"x":1}', 'the sign-in is untouched');
    assert.equal(ei.status('claude').state, 'installed');
    assert.equal(ei.status('codex').state, 'missing', 'not picked, not used: left until it is');
  } finally {
    Object.assign(ei.SPECS.claude, { script: reals.claude });
    Object.assign(ei.SPECS.agy, { script: reals.agy });
    Object.assign(ei.SPECS.codex, { script: reals.codex });
  }
});

test('a configured path outside the home volume is not installed over', async () => {
  // codex in the image is /usr/local/bin/codex (UPA_CODEX_BIN); here a path that does not exist.
  const { config } = await import('../server/config.ts');
  const keep = config.codexBin;
  config.codexBin = '/nonexistent/codex';
  try {
    const s = await ei.install('codex');
    assert.equal(s.state, 'failed');
    assert.match(s.error!, /not there/);
  } finally {
    config.codexBin = keep;
  }
});

test('searchPath, resolveBin, resolveNpmBin, and asSessionUser handle macOS, Linux, and Windows native paths', async () => {
  const { asSessionUser, sessionPath } = await import('../server/safeenv.ts');

  // POSIX searchPath includes user CLI dirs, Homebrew, /usr/local/bin, and node execPath dir
  const macDirs = ei.searchPath('darwin', { HOME: '/Users/alice', PATH: '/usr/bin:/bin', KRIYA_RUNTIME: 'native' }, '/Applications/Kriya One.app/Contents/Resources/node/bin/node');
  assert.ok(macDirs.includes('/Users/alice/.local/bin'));
  assert.ok(macDirs.includes('/Users/alice/.npm-global/bin'));
  assert.ok(macDirs.includes('/Users/alice/.claude/local'));
  assert.ok(macDirs.includes('/opt/homebrew/bin'));
  assert.ok(macDirs.includes('/usr/local/bin'));
  assert.ok(macDirs.includes('/Applications/Kriya One.app/Contents/Resources/node/bin'));

  // Windows searchPath uses ';' delimiter and includes %APPDATA%\\npm, %USERPROFILE%\\.local\\bin, node dir
  const winEnv = {
    KRIYA_RUNTIME: 'native',
    USERPROFILE: 'C:\\Users\\Alice',
    APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
    PATH: 'C:\\Windows\\System32;C:\\Tools',
  };
  const winDirs = ei.searchPath('win32', winEnv, 'C:\\Users\\Alice\\AppData\\Local\\Kriya\\One\\runtime\\node\\node.exe');
  assert.ok(winDirs.includes('C:\\Windows\\System32'));
  assert.ok(winDirs.includes('C:\\Tools'));
  assert.ok(winDirs.includes('C:\\Users\\Alice\\AppData\\Roaming\\npm'));
  assert.ok(winDirs.includes('C:\\Users\\Alice\\.local\\bin'));
  assert.ok(winDirs.includes('C:\\Users\\Alice\\.claude\\local'));
  assert.ok(winDirs.includes('C:\\Users\\Alice\\AppData\\Local\\Kriya\\One\\runtime\\node'));

  // resolveBin prefers .cmd over extensionless POSIX sh shim on win32
  const winFiles = new Set([
    'C:\\Users\\Alice\\AppData\\Roaming\\npm\\claude',
    'C:\\Users\\Alice\\AppData\\Roaming\\npm\\claude.cmd',
  ]);
  assert.equal(
    ei.resolveBin('claude', 'win32', winEnv, 'C:\\Users\\Alice\\AppData\\Local\\Kriya\\One\\runtime\\node\\node.exe', (f) => winFiles.has(f)),
    'C:\\Users\\Alice\\AppData\\Roaming\\npm\\claude.cmd',
  );

  // resolveNpmBin finds npm / npm.cmd next to process.execPath first
  const macNpm = '/Applications/Kriya One.app/Contents/Resources/node/bin/npm';
  assert.equal(
    ei.resolveNpmBin('darwin', { HOME: '/Users/alice', PATH: '/usr/bin:/bin' }, '/Applications/Kriya One.app/Contents/Resources/node/bin/node', (f) => f === macNpm || f === '/usr/bin/npm'),
    macNpm,
  );
  const winNpm = 'C:\\Users\\Alice\\AppData\\Local\\Kriya\\One\\runtime\\node\\npm.cmd';
  assert.equal(
    ei.resolveNpmBin('win32', winEnv, 'C:\\Users\\Alice\\AppData\\Local\\Kriya\\One\\runtime\\node\\node.exe', (f) => f === winNpm),
    winNpm,
  );

  // sessionPath enriches PATH in native mode without breaking container mode
  const macSession = sessionPath({ HOME: '/Users/alice', PATH: '/usr/bin:/bin', KRIYA_RUNTIME: 'native' }, 'darwin');
  assert.ok(macSession.includes('/Users/alice/.local/bin'));
  assert.ok(macSession.includes('/Users/alice/.npm-global/bin'));
  assert.ok(macSession.includes('/Users/alice/.claude/local'));
  assert.ok(macSession.includes('/opt/homebrew/bin'));

  // Native mode never invokes sudo via asSessionUser even if UPA_SESSION_USER is set
  const keepRuntime = process.env.KRIYA_RUNTIME;
  try {
    process.env.KRIYA_RUNTIME = 'native';
    const c = asSessionUser('npm', ['--version'], { PATH: '/usr/bin' }, 'some-other-user');
    assert.equal(c.file, 'npm');
    assert.deepEqual(c.args, ['--version']);
  } finally {
    if (keepRuntime === undefined) delete process.env.KRIYA_RUNTIME;
    else process.env.KRIYA_RUNTIME = keepRuntime;
  }
});

test('agyproto.installLines handles Darwin/arm64 + shasum -a 512 AND Linux/arm64 + sha512sum from AGY_HOST_DOWNLOADS', async () => {
  const { AGY_HOST_DOWNLOADS, installLines } = await import('../server/agyproto.ts');
  const script = installLines(path.join(ROOT, 'agy-dest'));

  // Contains all 4 pinned OS/arch download specs + both sha512sum and shasum -a 512
  for (const key of ['linux/amd64', 'linux/arm64', 'darwin/amd64', 'darwin/arm64'] as const) {
    assert.ok(script.includes(AGY_HOST_DOWNLOADS[key].url), `missing URL for ${key}`);
    assert.ok(script.includes(AGY_HOST_DOWNLOADS[key].sha512), `missing sha512 for ${key}`);
  }
  assert.match(script, /uname -s.*uname -m/);
  assert.match(script, /sha512sum -c/);
  assert.match(script, /shasum -a 512 -c/);

  // Dry-run execution for BOTH Darwin/arm64 (with shasum only, no sha512sum!) and Linux/arm64 (with sha512sum)
  const fixtureDir = path.join(ROOT, 'agy-fixture');
  fs.mkdirSync(fixtureDir, { recursive: true });
  const fakeBin = path.join(fixtureDir, 'antigravity');
  fs.writeFileSync(fakeBin, '#!/bin/sh\necho "1.5.16"\n', { mode: 0o755 });
  const fakeTgz = path.join(fixtureDir, 'agy.tgz');
  assert.equal(spawnSync('tar', ['-C', fixtureDir, '-czf', fakeTgz, 'antigravity']).status, 0);
  const actualSha512 = crypto.createHash('sha512').update(fs.readFileSync(fakeTgz)).digest('hex');

  for (const tc of [
    { name: 'darwin-arm64', osName: 'Darwin', arch: 'arm64', expectedUrl: AGY_HOST_DOWNLOADS['darwin/arm64'].url, realSha: AGY_HOST_DOWNLOADS['darwin/arm64'].sha512, hideSha512sum: true },
    { name: 'linux-arm64', osName: 'Linux', arch: 'aarch64', expectedUrl: AGY_HOST_DOWNLOADS['linux/arm64'].url, realSha: AGY_HOST_DOWNLOADS['linux/arm64'].sha512, hideSha512sum: false },
  ]) {
    const mockBin = path.join(ROOT, `mock-${tc.name}`);
    const outDir = path.join(ROOT, `out-${tc.name}`);
    const urlLog = path.join(ROOT, `url-${tc.name}.log`);
    fs.mkdirSync(mockBin, { recursive: true });
    for (const cmd of ['sh', 'bash', 'mktemp', 'tar', 'gzip', 'mkdir', 'mv', 'chmod', 'rm', 'cp', ...(tc.hideSha512sum ? [] : ['sha512sum'])]) {
      const found = ['/usr/bin', '/bin'].map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p));
      if (found) fs.symlinkSync(found, path.join(mockBin, cmd));
    }
    fs.writeFileSync(
      path.join(mockBin, 'uname'),
      `#!/bin/sh\nif [ "$1" = "-s" ]; then echo "${tc.osName}"; else echo "${tc.arch}"; fi\n`,
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(mockBin, 'curl'),
      `#!/bin/sh\nout=""; url=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac; done\necho "$url" > "${urlLog}"\ncp "${fakeTgz}" "$out"\n`,
      { mode: 0o755 },
    );
    if (tc.hideSha512sum) {
      // Provide a shasum stand-in (mirrors macOS /usr/bin/shasum -a 512 -c -)
      fs.writeFileSync(
        path.join(mockBin, 'shasum'),
        `#!/bin/sh\n[ "$1" = "-a" ] && [ "$2" = "512" ] && [ "$3" = "-c" ] || exit 99\nread -r want file\ngot=$(/usr/bin/sha512sum "$file" | /usr/bin/awk '{print $1}')\n[ "$got" = "$want" ] && echo "$file: OK" || exit 1\n`,
        { mode: 0o755 },
      );
    }
    const patched = installLines(outDir).replaceAll(tc.realSha, actualSha512);
    const r = spawnSync('/bin/bash', ['-c', patched], { env: { PATH: mockBin }, encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.status, 0, `${tc.name} installLines failed:\n${r.stdout}\n${r.stderr}`);
    assert.equal(fs.readFileSync(urlLog, 'utf8').trim(), tc.expectedUrl);
    assert.ok(fs.existsSync(path.join(outDir, 'agy')), `${tc.name} installed agy binary`);
  }
});

test('claudelogin and enginelogin resolve full binary paths, export enriched PATH, and run cleanly without tmux in native mode', async () => {
  const claudeLogin = await import('../server/claudelogin.ts');
  const engineLogin = await import('../server/enginelogin.ts');

  // 1) Resolve full paths and export enriched PATH in tmux start commands
  const fakeClaude = ei.SPECS.claude.target();
  fs.mkdirSync(path.dirname(fakeClaude), { recursive: true });
  fs.writeFileSync(fakeClaude, '#!/bin/sh\necho "2.1.322"\n', { mode: 0o755 });
  assert.equal(claudeLogin.claudeBin(), fakeClaude);
  assert.equal(engineLogin.resolveEngineBin('claude'), fakeClaude);

  const claudeCmd = claudeLogin.buildStartCommand('claudeai');
  assert.ok(claudeCmd.includes('export PATH='), 'must export enriched PATH inside tmux bash command');
  assert.ok(claudeCmd.includes(path.join(HOME, '.npm-global', 'bin')), 'must keep ~/.npm-global/bin in exported PATH');
  assert.ok(claudeCmd.includes(path.join(HOME, '.local', 'bin')), 'must keep ~/.local/bin in exported PATH');
  assert.ok(claudeCmd.includes(fakeClaude), 'must invoke resolved full claude binary path');

  const codexCmd = engineLogin.buildCodexStartCmd();
  assert.ok(codexCmd.includes('export PATH='));
  const agyCmd = engineLogin.buildAgyStartCmd();
  assert.ok(agyCmd.includes('export PATH='));

  // 2) useDirectSpawn logic: win32 always true; native without tmux true; container false
  assert.equal(claudeLogin.useDirectSpawn('win32', { KRIYA_RUNTIME: 'container' }), true);
  assert.equal(claudeLogin.useDirectSpawn('darwin', { KRIYA_RUNTIME: 'native', PATH: '/empty' }, () => null), true);
  assert.equal(claudeLogin.useDirectSpawn('darwin', { KRIYA_RUNTIME: 'native', PATH: '/opt/homebrew/bin' }, () => '/opt/homebrew/bin/tmux'), false);
  assert.equal(claudeLogin.useDirectSpawn('linux', { KRIYA_RUNTIME: 'container', PATH: '/empty' }, () => null), false);

  // 3) Live direct child_process sign-in (NO tmux on PATH) for Claude Code AND Codex via claudelogin & enginelogin!
  const noTmuxDir = path.join(ROOT, 'no-tmux-path');
  fs.mkdirSync(noTmuxDir, { recursive: true });
  for (const cmd of ['sh', 'mkdir', 'dirname', 'sleep']) {
    const found = ['/usr/bin', '/bin'].map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p));
    if (found) fs.symlinkSync(found, path.join(noTmuxDir, cmd));
  }
  const credFile = path.join(process.env.CLAUDE_CONFIG_DIR!, '.credentials.json');
  fs.rmSync(credFile, { force: true });
  fs.writeFileSync(
    fakeClaude,
    `#!/bin/sh
echo "Open this link to sign in:"
echo "https://claude.ai/oauth/authorize?code=true&client_id=test-native"
read -r code
if [ "$code" = "VALID_TEST_CODE_1234" ]; then
  mkdir -p "$(dirname "${credFile}")"
  printf '{"ok":true}' > "${credFile}"
  echo "Signed in!"
  exit 0
fi
echo "Invalid code"
exit 1
`,
    { mode: 0o755 },
  );
  const fakeCodex = ei.SPECS.codex.target();
  fs.mkdirSync(path.dirname(fakeCodex), { recursive: true });
  fs.writeFileSync(
    fakeCodex,
    `#!/bin/sh
echo "Open https://auth.openai.com/codex/device"
echo "Enter this one-time code: ABCD-12345"
sleep 30
`,
    { mode: 0o755 },
  );

  const keepPath = process.env.PATH;
  const keepRuntime = process.env.KRIYA_RUNTIME;
  try {
    process.env.KRIYA_RUNTIME = 'native';
    process.env.PATH = noTmuxDir;
    if (claudeLogin.useDirectSpawn()) {
      // Full claudelogin.start -> waiting-code -> sendCode -> signed-in (zero tmux!)
      const started = await claudeLogin.start('claudeai');
      assert.equal(started.status, 'waiting-code');
      assert.equal(started.url, 'https://claude.ai/oauth/authorize?code=true&client_id=test-native');
      const done = await claudeLogin.sendCode('VALID_TEST_CODE_1234');
      assert.equal(done.signedIn, true);
      assert.equal(done.status, 'signed-in');

      // Full enginelogin.act('codex', 'start') -> waiting-user -> cancel -> idle (zero tmux!)
      const codexFlow = await engineLogin.act('codex', 'start', {});
      assert.equal(codexFlow.status, 'waiting-user');
      assert.equal(codexFlow.url, 'https://auth.openai.com/codex/device');
      assert.equal(codexFlow.code, 'ABCD-12345');
      const cancelled = await engineLogin.act('codex', 'cancel', {});
      assert.equal(cancelled.status, 'idle');
    } else {
      // Fallback if host happens to install tmux in /usr/local/bin or /opt/homebrew/bin: exercise DirectLoginProc directly
      const proc = new claudeLogin.DirectLoginProc();
      proc.start(fakeClaude, ['auth', 'login'], { ...process.env, PATH: `${noTmuxDir}:${path.dirname(fakeClaude)}` }, ROOT);
      let screen = '';
      for (let i = 0; i < 40; i++) {
        screen = proc.screen(30);
        if (claudeLogin.extractUrl(screen)) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(claudeLogin.extractUrl(screen), 'https://claude.ai/oauth/authorize?code=true&client_id=test-native');
      assert.equal(proc.write('VALID_TEST_CODE_1234\n'), true);
      for (let i = 0; i < 40 && !claudeLogin.signedIn(); i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(claudeLogin.signedIn(), true);
      proc.kill();
    }
  } finally {
    await claudeLogin.cancel().catch(() => {});
    process.env.PATH = keepPath;
    if (keepRuntime === undefined) delete process.env.KRIYA_RUNTIME;
    else process.env.KRIYA_RUNTIME = keepRuntime;
  }
});

test('engineinstall.ensure auto-installs missing CLI when enabled', async () => {
  const real = ei.SPECS.codex.script;
  fs.rmSync(ei.SPECS.codex.target(), { force: true });
  ei.SPECS.codex.script = () => fakeCli(ei.SPECS.codex.target(), ei.SPECS.codex.want);
  try {
    const ensured = await ei.ensure('codex', 'test');
    assert.equal(ensured.state, 'installed');
    assert.equal(ensured.bin, ei.SPECS.codex.target());
  } finally {
    ei.SPECS.codex.script = real;
  }
});

test('macOS Keychain Claude signedIn() detection: metadata-only (no -w), respects custom CLAUDE_CONFIG_DIR, caches briefly, and completes direct sendCode()', async () => {
  const claudeLogin = await import('../server/claudelogin.ts');
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'server', 'engineinstall.ts'), 'utf8');
  assert.match(
    src,
    /execFileSync\('security',\s*\['find-generic-password',\s*'-s',\s*CLAUDE_KEYCHAIN_SERVICE\]/,
    'must use metadata-only security find-generic-password without -w secret read',
  );
  assert.doesNotMatch(src, /find-generic-password[^)]*'-w'/, 'must NEVER pass -w to security find-generic-password');

  const keepCfg = process.env.CLAUDE_CONFIG_DIR;
  const keepPlatform = ei._test.platform;
  const keepCheck = ei._test.checkMacKeychain;
  const credFile = path.join(HOME, '.claude', '.credentials.json');
  fs.rmSync(credFile, { force: true });
  try {
    let keychainCalls = 0;
    let keychainHasItem = false;
    ei._test.platform = 'darwin';
    ei._test.checkMacKeychain = () => {
      keychainCalls++;
      return keychainHasItem;
    };

    // 1) Custom CLAUDE_CONFIG_DIR set -> skips macOS Keychain completely so isolated configs/tests stay clean
    const customDir = path.join(ROOT, 'custom-claude-cfg');
    fs.mkdirSync(customDir, { recursive: true });
    process.env.CLAUDE_CONFIG_DIR = customDir;
    ei.invalidateClaudeSignInCache();
    keychainHasItem = true;
    assert.equal(claudeLogin.signedIn(), false);
    assert.equal(ei.signedInBefore('claude'), false);
    assert.equal(keychainCalls, 0, 'custom CLAUDE_CONFIG_DIR must not query default macOS Keychain');

    // 2) Default config dir (CLAUDE_CONFIG_DIR unset) on darwin -> checks Keychain metadata (positive & negative + cache)
    delete process.env.CLAUDE_CONFIG_DIR;
    ei.invalidateClaudeSignInCache();
    keychainHasItem = false;
    assert.equal(claudeLogin.signedIn(), false);
    assert.equal(ei.signedInBefore('claude'), false, 'second call within 1.5s uses cache');
    assert.equal(keychainCalls, 1);

    // Cache invalidation immediately reflects newly written Keychain item
    keychainHasItem = true;
    assert.equal(claudeLogin.signedIn(), false, 'cached negative still held before invalidation');
    ei.invalidateClaudeSignInCache();
    assert.equal(claudeLogin.signedIn(), true);
    assert.equal(ei.signedInBefore('claude'), true);
    assert.equal(keychainCalls, 2);

    // 3) Fast path: ~/.claude/.credentials.json present returns true without hitting Keychain
    fs.mkdirSync(path.dirname(credFile), { recursive: true });
    fs.writeFileSync(credFile, '{"claudeAiOauth":{"accessToken":"file"}}\n');
    ei.invalidateClaudeSignInCache();
    assert.equal(claudeLogin.signedIn(), true);
    assert.equal(keychainCalls, 2, 'file fast path must not shell out to security');
    fs.rmSync(credFile, { force: true });

    // 4) Non-darwin platform never queries macOS Keychain
    ei._test.platform = 'linux';
    ei.invalidateClaudeSignInCache();
    assert.equal(claudeLogin.signedIn(), false);
    assert.equal(keychainCalls, 2);

    // 5) Direct sendCode() on macOS where `claude auth login` writes to Keychain (NOT .credentials.json) and exits 0
    ei._test.platform = 'darwin';
    keychainHasItem = false;
    ei.invalidateClaudeSignInCache();
    const markerFile = path.join(ROOT, 'keychain-written.flag');
    fs.rmSync(markerFile, { force: true });
    ei._test.checkMacKeychain = () => {
      keychainCalls++;
      return fs.existsSync(markerFile);
    };

    const fakeClaude = ei.SPECS.claude.target();
    fs.mkdirSync(path.dirname(fakeClaude), { recursive: true });
    fs.writeFileSync(
      fakeClaude,
      `#!/bin/sh
echo "Opening browser to sign in..."
echo "https://claude.ai/oauth/authorize?code=true&client_id=mac-keychain-test"
read -r code
if [ "$code" = "MAC_KEYCHAIN_CODE_999" ]; then
  printf 'ok' > "${markerFile}"
  echo "Signed in!"
  exit 0
fi
exit 1
`,
      { mode: 0o755 },
    );
    const noTmuxDir = path.join(ROOT, 'no-tmux-mac-test');
    fs.mkdirSync(noTmuxDir, { recursive: true });
    for (const cmd of ['sh', 'printf']) {
      const found = ['/usr/bin', '/bin'].map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p));
      if (found) fs.symlinkSync(found, path.join(noTmuxDir, cmd));
    }
    const keepPath = process.env.PATH;
    const keepRuntime = process.env.KRIYA_RUNTIME;
    try {
      process.env.KRIYA_RUNTIME = 'native';
      process.env.PATH = noTmuxDir;
      if (claudeLogin.useDirectSpawn()) {
        const started = await claudeLogin.start('claudeai');
        assert.equal(started.status, 'waiting-code');
        assert.equal(started.url, 'https://claude.ai/oauth/authorize?code=true&client_id=mac-keychain-test');
        assert.equal(claudeLogin.activeUrl(), 'https://claude.ai/oauth/authorize?code=true&client_id=mac-keychain-test');

        const done = await claudeLogin.sendCode('MAC_KEYCHAIN_CODE_999');
        assert.equal(done.signedIn, true, 'sendCode detects macOS Keychain write on exit-0 without .credentials.json');
        assert.equal(done.status, 'signed-in');
        assert.equal(done.screen, '');
        assert.equal(claudeLogin.activeUrl(), null, 'activeUrl cleared once signed in');
      }
    } finally {
      await claudeLogin.cancel().catch(() => {});
      process.env.PATH = keepPath;
      if (keepRuntime === undefined) delete process.env.KRIYA_RUNTIME;
      else process.env.KRIYA_RUNTIME = keepRuntime;
    }
  } finally {
    ei._test.platform = keepPlatform;
    ei._test.checkMacKeychain = keepCheck;
    ei.invalidateClaudeSignInCache();
    if (keepCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = keepCfg;
  }
});

test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
