// MACF3 / MACF4 (native Mac):
// - MACF3: `kriya-native.sh uninstall --purge` removes the parent Kriya data folder ONLY when Kriya itself created it
//   and it is now empty (never a folder with the user's files, never a pre-existing folder Kriya did not create, and
//   never ~/.docker). All uninstalls run strictly inside a temporary HOME.
// - MACF4: a failed download in `install-app.sh` or `kriya-native.sh` is tried once more, then fails with a clear
//   message saying nothing was changed.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { freePort, tmpDir } from './harness.ts';
import { makeCert } from './inst1-channel.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const INSTALL_SH = path.join(REPO, 'deploy', 'one', 'install.sh');
const NATIVE_SH = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
const INSTALL_APP_SH = path.join(REPO, 'deploy', 'one', 'install-app.sh');
const desktopLib: any = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const ROOT = tmpDir('kriya-macf34-');
const skip = process.platform === 'win32' ? 'POSIX shell scripts' : false;

function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  for (const [k, v] of Object.entries(extra)) env[k] = v;
  return env;
}

function runAsync(cmd: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 30_000): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => {
      clearTimeout(t);
      resolve({ status, stdout, stderr });
    });
  });
}

describe('MACF3: native Mac uninstall --purge removes only empty folders Kriya created', { skip }, () => {
  function setupMockApp(base: string) {
    const app = path.join(base, 'app');
    fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(app, 'server'), { recursive: true });
    fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// mock\n');
    fs.writeFileSync(path.join(app, 'scripts', 'native-start.mjs'), 'process.exit(0);\n');
    return app;
  }

  function runNative(home: string, args: string[], extraEnv: Record<string, string> = {}) {
    const launchDir = path.join(home, 'Library', 'LaunchAgents');
    fs.mkdirSync(launchDir, { recursive: true });
    return spawnSync('sh', [NATIVE_SH, ...args], {
      encoding: 'utf8',
      timeout: 20_000,
      env: cleanEnv({
        HOME: home,
        TMUX_TMPDIR: home,
        KRIYA_NATIVE_OS: 'Darwin',
        KRIYA_LAUNCH_AGENTS_DIR: launchDir,
        KRIYA_NO_OPEN: '1',
        KRIYA_NO_BROWSER_INSTALL: '1',
        KRIYA_NO_NODE_DOWNLOAD: '1',
        KRIYA_NODE_BIN: process.execPath,
        ...extraEnv,
      }),
    });
  }

  test('--purge removes ~/Kriya when Kriya created it and it becomes empty; never touches ~/.docker', () => {
    const home = fs.mkdtempSync(path.join(ROOT, 'macf3-empty-'));
    const data = path.join(home, 'Kriya');
    const dockerDir = path.join(home, '.docker');
    fs.mkdirSync(dockerDir, { recursive: true });
    const app = setupMockApp(home);

    // Install creates ~/Kriya (did not exist before) -> drops marker
    runNative(home, ['install', '--name', 't2-macf3', '--data', data, '--app-root', app, '--no-launchd', '--no-agents', '--no-open']);
    assert.ok(fs.existsSync(path.join(data, '.kriya-created')), 'install marks that Kriya created ~/Kriya');
    assert.ok(fs.existsSync(path.join(data, 't2-macf3', 'kriya-one.env')));

    const un = runNative(home, ['uninstall', '--purge', '--name', 't2-macf3', '--data', data, '--no-launchd']);
    assert.equal(un.status, 0, un.stderr + un.stdout);
    assert.equal(fs.existsSync(path.join(data, 't2-macf3')), false, 'instance folder removed');
    assert.equal(fs.existsSync(data), false, 'empty ~/Kriya created by Kriya is removed');
    assert.equal(fs.existsSync(dockerDir), true, '~/.docker is never touched');
  });

  test('--purge keeps ~/Kriya when the user has a file in it, even if Kriya created ~/Kriya', () => {
    const home = fs.mkdtempSync(path.join(ROOT, 'macf3-userfile-'));
    const data = path.join(home, 'Kriya');
    const app = setupMockApp(home);

    runNative(home, ['install', '--name', 't2-macf3b', '--data', data, '--app-root', app, '--no-launchd', '--no-agents', '--no-open']);
    fs.writeFileSync(path.join(data, 'my-notes.txt'), 'keep me\n');

    const un = runNative(home, ['uninstall', '--purge', '--name', 't2-macf3b', '--data', data, '--no-launchd']);
    assert.equal(un.status, 0, un.stderr + un.stdout);
    assert.equal(fs.existsSync(path.join(data, 't2-macf3b')), false);
    assert.equal(fs.existsSync(data), true, 'non-empty ~/Kriya is preserved');
    assert.equal(fs.readFileSync(path.join(data, 'my-notes.txt'), 'utf8'), 'keep me\n');
  });

  test('--purge keeps a pre-existing ~/Kriya folder that Kriya did NOT create, even if empty', () => {
    const home = fs.mkdtempSync(path.join(ROOT, 'macf3-preexist-'));
    const data = path.join(home, 'Kriya');
    fs.mkdirSync(data, { recursive: true }); // existed before Kriya
    const app = setupMockApp(home);

    runNative(home, ['install', '--name', 't2-macf3c', '--data', data, '--app-root', app, '--no-launchd', '--no-agents', '--no-open']);
    assert.equal(fs.existsSync(path.join(data, '.kriya-created')), false, 'does not claim pre-existing folder');

    const un = runNative(home, ['uninstall', '--purge', '--name', 't2-macf3c', '--data', data, '--no-launchd']);
    assert.equal(un.status, 0, un.stderr + un.stdout);
    assert.equal(fs.existsSync(path.join(data, 't2-macf3c')), false);
    assert.equal(fs.existsSync(data), true, 'pre-existing folder is never removed');
  });

  test('real install.sh path sets .kriya-created and --purge removes $KDIR/app + empty $KDIR (but keeps user files or when another instance exists)', async () => {
    const tls = makeCert(ROOT);
    const ver = '9.7.1';
    const relDir = fs.mkdtempSync(path.join(ROOT, 'macf3-rel-'));
    const appSrc = path.join(relDir, `kriya-one-${ver}`);
    fs.mkdirSync(path.join(appSrc, 'server'), { recursive: true });
    fs.mkdirSync(path.join(appSrc, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(appSrc, 'deploy', 'one'), { recursive: true });
    fs.writeFileSync(path.join(appSrc, 'package.json'), JSON.stringify({ name: 'kriya-one', version: ver }));
    fs.writeFileSync(path.join(appSrc, 'server', 'main.ts'), '// mock\n');
    fs.writeFileSync(path.join(appSrc, 'scripts', 'native-start.mjs'), 'process.exit(0);\n');
    fs.copyFileSync(NATIVE_SH, path.join(appSrc, 'deploy', 'one', 'kriya-native.sh'));
    fs.chmodSync(path.join(appSrc, 'deploy', 'one', 'kriya-native.sh'), 0o755);

    const tgzName = `kriya-one-${ver}-source.tar.gz`;
    const tgzPath = path.join(relDir, tgzName);
    assert.equal(spawnSync('tar', ['-czf', tgzPath, '-C', relDir, `kriya-one-${ver}`]).status, 0);
    const tgzBuf = fs.readFileSync(tgzPath);
    const digest = crypto.createHash('sha256').update(tgzBuf).digest('hex');

    const port = await freePort(1);
    const manifest = {
      version: ver,
      assets: Object.fromEntries(
        ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'].map((k) => [
          k,
          { url: `https://127.0.0.1:${port}/rel/${tgzName}`, sha256: digest, size: tgzBuf.length, filename: tgzName },
        ]),
      ),
    };
    const srv = https.createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
      if (req.url === '/rel/latest.json') {
        const b = Buffer.from(JSON.stringify(manifest));
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': b.length });
        return void res.end(b);
      }
      if (req.url === '/rel/SHA256SUMS') {
        const b = Buffer.from(`${digest}  ${tgzName}\n`);
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': b.length });
        return void res.end(b);
      }
      if (req.url === `/rel/${tgzName}`) {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': tgzBuf.length });
        return void res.end(tgzBuf);
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(port, '127.0.0.1', r));

    const runInstall = async (home: string, args: string[]) => {
      const launchDir = path.join(home, 'Library', 'LaunchAgents');
      fs.mkdirSync(launchDir, { recursive: true });
      const copy = path.join(home, 'install.sh');
      fs.copyFileSync(INSTALL_SH, copy);
      return await runAsync(
        'sh',
        [copy, ...args],
        cleanEnv({
          HOME: home,
          TMUX_TMPDIR: home,
          CURL_CA_BUNDLE: tls.certFile,
          KRIYA_NATIVE_OS: 'Darwin',
          KRIYA_LAUNCH_AGENTS_DIR: launchDir,
          KRIYA_UPDATE_MANIFEST_URL: `https://127.0.0.1:${port}/rel/latest.json`,
          KRIYA_NO_OPEN: '1',
          KRIYA_NO_BROWSER_INSTALL: '1',
          KRIYA_NO_NODE_DOWNLOAD: '1',
          KRIYA_NODE_BIN: process.execPath,
          KRIYA_POLL_S: '0',
        }),
      );
    };

    try {
      // 1. Fresh ~/Kriya via real install.sh -> .kriya-created is written -> --uninstall --purge cleans app/ and ~/Kriya
      const h1 = fs.mkdtempSync(path.join(ROOT, 'macf3-real1-'));
      const k1 = path.join(h1, 'Kriya');
      await runInstall(h1, ['--name', 't2-real1', '--data', k1, '--no-open']);
      assert.equal(fs.existsSync(path.join(k1, '.kriya-created')), true, 'install.sh sets .kriya-created when it first makes $KDIR');
      assert.equal(fs.existsSync(path.join(k1, 'app', ver, '.release-sha256')), true);
      const u1 = await runInstall(h1, ['--uninstall', '--purge', '--name', 't2-real1', '--data', k1]);
      assert.equal(u1.status, 0, u1.stderr + u1.stdout);
      assert.equal(fs.existsSync(path.join(k1, 'app')), false, '--purge removes $KDIR/app when no other instance remains and only Kriya releases are inside');
      assert.equal(fs.existsSync(k1), false, '--purge removes empty $KDIR created by Kriya');

      // 2. User places a file in $KDIR/app/ -> --purge refuses to delete $KDIR/app and keeps $KDIR
      const h2 = fs.mkdtempSync(path.join(ROOT, 'macf3-real2-'));
      const k2 = path.join(h2, 'Kriya');
      await runInstall(h2, ['--name', 't2-real2', '--data', k2, '--no-open']);
      fs.writeFileSync(path.join(k2, 'app', 'user-note.txt'), 'do not delete\n');
      const u2 = await runInstall(h2, ['--uninstall', '--purge', '--name', 't2-real2', '--data', k2]);
      assert.equal(u2.status, 0, u2.stderr + u2.stdout);
      assert.equal(fs.existsSync(path.join(k2, 'app', 'user-note.txt')), true, 'never deletes anything a person put in $KDIR/app');
      assert.equal(fs.existsSync(k2), true);

      // 3. Second instance exists -> --purge on first keeps $KDIR/app and second instance
      const h3 = fs.mkdtempSync(path.join(ROOT, 'macf3-real3-'));
      const k3 = path.join(h3, 'Kriya');
      await runInstall(h3, ['--name', 't2-real3a', '--data', k3, '--no-open']);
      fs.mkdirSync(path.join(k3, 't2-real3b'), { recursive: true });
      fs.writeFileSync(path.join(k3, 't2-real3b', 'kriya-one.env'), 'KRIYA_ONE_NAME=t2-real3b\n');
      const u3 = await runInstall(h3, ['--uninstall', '--purge', '--name', 't2-real3a', '--data', k3]);
      assert.equal(u3.status, 0, u3.stderr + u3.stdout);
      assert.equal(fs.existsSync(path.join(k3, 'app', ver)), true, 'keeps $KDIR/app while another instance exists');
      assert.equal(fs.existsSync(path.join(k3, 't2-real3b', 'kriya-one.env')), true);

      // 4. Mac app first start (desktop/lib.mjs ensureKriyaDir): marks fresh folder, never marks pre-existing folder
      assert.equal(typeof desktopLib.ensureKriyaDir, 'function', 'desktop/lib.mjs exports ensureKriyaDir');
      const h4 = fs.mkdtempSync(path.join(ROOT, 'macf3-desk-'));
      const freshDir = path.join(h4, 'Kriya');
      desktopLib.ensureKriyaDir(freshDir);
      assert.equal(fs.existsSync(path.join(freshDir, '.kriya-created')), true);
      const existingDir = path.join(h4, 'PreExisting');
      fs.mkdirSync(existingDir);
      desktopLib.ensureKriyaDir(existingDir);
      assert.equal(fs.existsSync(path.join(existingDir, '.kriya-created')), false);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});

describe('MACF4: failed download is tried once more, then a clear message', { skip }, () => {
  let TLS: ReturnType<typeof makeCert>;
  const closers: (() => Promise<void>)[] = [];

  before(() => {
    TLS = makeCert(ROOT);
  });
  after(async () => {
    for (const c of closers) await c();
  });

  test('install-app.sh retries a failed app download once, succeeds on retry, and gives a clear message when both fail', async () => {
    const zipName = 'Kriya-One-9.6.0-arm64-unsigned.zip';
    const zipBytes = Buffer.from('fake-zip-payload-for-retry-test');
    const zipSha = crypto.createHash('sha256').update(zipBytes).digest('hex');

    let zipGets = 0;
    let failCount = 1; // first test: fail first non-range GET, succeed on retry
    const port = await freePort(1);
    const srv = https.createServer({ key: TLS.key, cert: TLS.cert }, (req, res) => {
      const u = String(req.url);
      if (u === '/ch/latest.json') {
        const b = Buffer.from(JSON.stringify({ version: '9.6.0' }));
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': b.length });
        return void res.end(b);
      }
      if (u === '/ch/SHA256SUMS') {
        const b = Buffer.from(`${zipSha}  ${zipName}\n`);
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': b.length });
        return void res.end(b);
      }
      if (u === `/ch/${zipName}`) {
        if (req.headers.range === 'bytes=0-0') {
          res.writeHead(206, { 'content-range': `bytes 0-0/${zipBytes.length}`, 'content-length': 1 });
          return void res.end(zipBytes.subarray(0, 1));
        }
        zipGets++;
        if (zipGets <= failCount) {
          res.writeHead(500);
          return void res.end('transient error');
        }
        res.writeHead(200, { 'content-length': zipBytes.length });
        return void res.end(zipBytes);
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(port, '127.0.0.1', r));
    closers.push(() => new Promise<void>((r) => srv.close(() => r())));

    const runApp = async (tag: string) => {
      const home = fs.mkdtempSync(path.join(ROOT, `macf4-${tag}-`));
      const apps = path.join(home, 'Applications');
      fs.mkdirSync(apps, { recursive: true });
      return await runAsync(
        'sh',
        [INSTALL_APP_SH, '--no-open', '--name', 't2-macf4'],
        cleanEnv({
          HOME: home,
          CURL_CA_BUNDLE: TLS.certFile,
          KRIYA_NATIVE_OS: 'Darwin',
          KRIYA_NATIVE_ARCH: 'arm64',
          KRIYA_MACOS_VERSION: '14.5',
          KRIYA_APPLICATIONS: apps,
          KRIYA_CHANNEL: `https://127.0.0.1:${port}/ch`,
          KRIYA_POLL_S: '0',
        }),
      );
    };

    // Case 1: first download fails (500), second succeeds (then fails at unzip because fake zip — proves SHA-256 passed!)
    const r1 = await runApp('once');
    assert.equal(zipGets, 2, 'download was tried once more');
    assert.match(r1.stdout + r1.stderr, /trying once more/i, 'tells the user it is retrying once');
    assert.doesNotMatch(r1.stderr, /download failed after retrying/i, 'retry succeeded past download');

    // Case 2: both attempts fail -> clear message saying nothing was changed
    zipGets = 0;
    failCount = 5;
    const r2 = await runApp('both');
    assert.notEqual(r2.status, 0);
    assert.equal(zipGets, 2, 'tried once + one retry = 2 attempts total');
    assert.match(r2.stderr, /download failed after retrying.*Nothing was changed/i);
  });

  test('kriya-native.sh Node.js download retries once on failure, then gives a clear message', async () => {
    const home = fs.mkdtempSync(path.join(ROOT, 'macf4-node-'));
    const data = path.join(home, 'Kriya');
    const app = path.join(home, 'app');
    fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(app, 'scripts', 'native-start.mjs'), '');
    const launchDir = path.join(home, 'Library', 'LaunchAgents');
    fs.mkdirSync(launchDir, { recursive: true });

    let hits = 0;
    const port = await freePort(1);
    const srv = https.createServer({ key: TLS.key, cert: TLS.cert }, (_req, res) => {
      hits++;
      res.writeHead(503);
      res.end('unavailable');
    });
    await new Promise<void>((r) => srv.listen(port, '127.0.0.1', r));
    closers.push(() => new Promise<void>((r) => srv.close(() => r())));

    // PATH without node so ensure_node triggers download
    const fakeBin = path.join(home, 'bin');
    fs.mkdirSync(fakeBin);
    for (const cmd of ['sh', 'curl', 'awk', 'sed', 'grep', 'mkdir', 'mktemp', 'rm', 'uname', 'dirname', 'basename', 'tr', 'id', 'cp', 'chmod', 'mv', 'date', 'cat', 'find', 'head', 'tar']) {
      const p = spawnSync('which', [cmd], { encoding: 'utf8' }).stdout.trim();
      if (p) fs.symlinkSync(p, path.join(fakeBin, cmd));
    }
    const r = await runAsync(
      'sh',
      [NATIVE_SH, 'prepare', '--name', 't2-macf4n', '--data', data, '--app-root', app],
      cleanEnv({
        PATH: fakeBin,
        HOME: home,
        CURL_CA_BUNDLE: TLS.certFile,
        KRIYA_NATIVE_OS: 'Darwin',
        KRIYA_NATIVE_ARCH: 'arm64',
        KRIYA_LAUNCH_AGENTS_DIR: launchDir,
        KRIYA_NODE_DIST_URL: `https://127.0.0.1:${port}/dist`,
      }),
    );
    assert.notEqual(r.status, 0);
    assert.equal(hits, 2, 'download_file tried once + one retry = 2');
    assert.match(r.stderr, /trying once more/i);
    assert.match(r.stderr, /after retrying.*Nothing was changed/i);
  });
});
