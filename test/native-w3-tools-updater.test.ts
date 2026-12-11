import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

// Workstream 3 Comprehensive Verification Suite:
// U1, U2, U4, U5 · T1–T7 · O1, O3, O5, O6, C2, L8

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-w3-'));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

function startHttpServer(handler: http.RequestListener): Promise<{ server: http.Server; url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

/** Build a valid single-entry ZIP archive in pure Node (used to test pure-Node DOCX extraction without external `zip`). */
function buildMinimalZip(entryName: string, data: Buffer): Buffer {
  const nameBuf = Buffer.from(entryName, 'utf8');
  const compressed = zlib.deflateRawSync(data);
  // CRC-32
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i]!;
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4); // version needed
  localHeader.writeUInt16LE(0, 6); // flags
  localHeader.writeUInt16LE(8, 8); // deflate
  localHeader.writeUInt32LE(crc, 14);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(data.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  localHeader.writeUInt16LE(0, 28);

  const cdOffset = localHeader.length + nameBuf.length + compressed.length;
  const cdHeader = Buffer.alloc(46);
  cdHeader.writeUInt32LE(0x02014b50, 0);
  cdHeader.writeUInt16LE(20, 4);
  cdHeader.writeUInt16LE(20, 6);
  cdHeader.writeUInt16LE(0, 8);
  cdHeader.writeUInt16LE(8, 10);
  cdHeader.writeUInt32LE(crc, 16);
  cdHeader.writeUInt32LE(compressed.length, 20);
  cdHeader.writeUInt32LE(data.length, 24);
  cdHeader.writeUInt16LE(nameBuf.length, 28);
  cdHeader.writeUInt32LE(0, 42); // local header offset

  const cdSize = cdHeader.length + nameBuf.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([localHeader, nameBuf, compressed, cdHeader, nameBuf, eocd]);
}

// ---------------------------------------------------------------- U1 & U2: Native Self-Updater & Manifest

describe('U1 & U2: Native release manifest channel, SHA-256 verification, atomic swap & rollback', () => {
  test('U1: native manifest check returns platform asset + notesUrl and view() omits Docker CLI commands', async () => {
    const v = await import('../server/oneversion.ts');
    assert.equal(v.nativePlatformKey('darwin', 'arm64'), 'darwin-arm64');
    assert.equal(v.nativePlatformKey('darwin', 'x64'), 'darwin-x64');
    assert.equal(v.nativePlatformKey('win32', 'x64'), 'win32-x64');
    assert.equal(v.nativePlatformKey('linux', 'arm64'), 'linux-arm64');
    assert.equal(v.nativePlatformKey('linux', 'x64'), 'linux-x64');

    const digest = 'a'.repeat(64);
    const manifest = {
      version: '0.5.0',
      revision: 'abc1234',
      notes: 'Native self-updater release',
      notesUrl: 'https://github.com/trueskillacademy/kriya-one/releases/tag/v0.5.0',
      changes: ['## 0.5.0', '- Native self-updater'],
      assets: {
        'darwin-arm64': { url: 'https://example.invalid/kriya-darwin-arm64.tar.gz', sha256: digest, size: 12345 },
        'win32-x64': { url: 'https://example.invalid/kriya-win32-x64.zip', sha256: digest, size: 23456 },
        'linux-arm64': { url: 'https://example.invalid/kriya-linux-arm64.tar.gz', sha256: digest, size: 34567 },
      },
    };
    const srv = await startHttpServer((req, res) => {
      if (req.url === '/latest.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(manifest));
        return;
      }
      res.writeHead(404).end();
    });

    try {
      v.resetCheckCache();
      const env: NodeJS.ProcessEnv = {
        KRIYA_RUNTIME: 'native',
        KRIYA_ONE_VERSION: '0.4.19',
        KRIYA_UPDATE_MANIFEST_URL: `${srv.url}/latest.json`,
      };
      const chk = await v.check(true, { env, platform: 'darwin', arch: 'arm64' });
      assert.equal(chk.channel, 'native');
      assert.equal(chk.latest, '0.5.0');
      assert.equal(chk.newer, true);
      assert.equal(chk.platform, 'darwin-arm64');
      assert.equal(chk.asset?.sha256, digest);
      assert.equal(chk.asset?.size, 12345);
      assert.equal(chk.notesUrl, manifest.notesUrl);
      assert.equal(chk.error, null);

      const vw = v.view(env, 'darwin', 'arm64');
      assert.equal(vw.runtime, 'native');
      assert.equal(vw.channel, 'native');
      assert.equal(vw.selfUpdateSupported, true);
      assert.equal(vw.sharesApi, true);
      assert.equal(vw.command, null, 'must never tell native users to run kriya-one update');
      assert.equal(vw.checkCommand, null);
      assert.equal(vw.addShare, null, 'must never tell native users to run kriya-one config --add-share');
      assert.equal(vw.removeShare, null);
    } finally {
      await srv.close();
      v.resetCheckCache();
    }
  });

  test('U2: downloadAndVerify accepts matching SHA-256 and refuses tampered payload', async () => {
    const updater = await import('../server/nativeupdater.ts');
    const payload = Buffer.from('authentic-kriya-release-bytes-v0.5.0', 'utf8');
    const goodSha = crypto.createHash('sha256').update(payload).digest('hex');
    const tampered = Buffer.from('tampered-kriya-release-bytes-evil!!', 'utf8');

    const srv = await startHttpServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(req.url === '/good.tar.gz' ? payload : tampered);
    });

    const dlDir = path.join(tmpRoot, 'u2-dl');
    try {
      const ok = await updater.downloadAndVerify(
        { url: `${srv.url}/good.tar.gz`, sha256: goodSha, size: payload.length },
        dlDir,
      );
      assert.equal(ok.sha256, goodSha);
      assert.equal(ok.bytes, payload.length);
      assert.ok(fs.existsSync(ok.filePath));

      // Tampered payload with original manifest digest MUST be rejected and partial file deleted
      await assert.rejects(
        () => updater.downloadAndVerify({ url: `${srv.url}/bad.tar.gz`, sha256: goodSha, size: payload.length }, dlDir),
        (e: any) => e instanceof updater.UpdaterError && e.code === 'sha256_mismatch',
      );
      const leftover = fs.readdirSync(dlDir).filter((f) => f.includes('bad.tar.gz'));
      assert.deepEqual(leftover, [], 'tampered partial file must be removed');
    } finally {
      await srv.close();
    }
  });

  test('U2: atomic swap + rollback drill (0.4.19 -> 0.4.20 -> forced bad build -> automatic rollback)', async () => {
    const updater = await import('../server/nativeupdater.ts');
    const instDir = path.join(tmpRoot, 'u2-drill-inst');
    const appDir = path.join(tmpRoot, 'u2-drill-app');
    const newBuildSrc = path.join(tmpRoot, 'u2-drill-v2-src');
    const tgzPath = path.join(tmpRoot, 'kriya-0.4.20.tar.gz');

    // Create v0.4.19 current app
    fs.mkdirSync(path.join(appDir, 'server'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'kriya-one', version: '0.4.19' }));
    fs.writeFileSync(path.join(appDir, 'server', 'main.ts'), 'export const ver = "0.4.19";\n');

    // Create v0.4.20 archive
    fs.mkdirSync(path.join(newBuildSrc, 'server'), { recursive: true });
    fs.writeFileSync(path.join(newBuildSrc, 'package.json'), JSON.stringify({ name: 'kriya-one', version: '0.4.20' }));
    fs.writeFileSync(path.join(newBuildSrc, 'server', 'main.ts'), 'export const ver = "0.4.20";\n');
    execFileSync('tar', ['-czf', tgzPath, '-C', newBuildSrc, '.']);

    let restartExitCode = -1;
    const applied = updater.stageAndApply({
      instDir,
      appDir,
      fromVersion: '0.4.19',
      toVersion: '0.4.20',
      sourcePath: tgzPath,
      maxAttempts: 2,
      onRestart: (code) => {
        restartExitCode = code;
      },
    });
    assert.equal(applied.ok, true);
    assert.equal(restartExitCode, 75, 'must trigger exit code 75 restart');
    assert.equal(JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version, '0.4.20');
    assert.equal(JSON.parse(fs.readFileSync(path.join(`${appDir}.prev`, 'package.json'), 'utf8')).version, '0.4.19');
    assert.equal(updater.readPendingState(instDir)?.status, 'pending');

    // Simulate forced bad build: 2 crashes before /healthz confirms, then 3rd boot triggers automatic rollback!
    const b1 = await updater.confirmOrRollbackOnBoot({ instDir, phase: 'boot' });
    assert.equal(b1.action, 'pending');
    assert.equal(b1.state?.attempts, 1);

    const b2 = await updater.confirmOrRollbackOnBoot({ instDir, phase: 'boot' });
    assert.equal(b2.action, 'pending');
    assert.equal(b2.state?.attempts, 2);

    const b3 = await updater.confirmOrRollbackOnBoot({ instDir, phase: 'boot' });
    assert.equal(b3.action, 'rolled_back');
    assert.equal(b3.state?.status, 'rolled_back');
    assert.equal(JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version, '0.4.19', 'previous 0.4.19 build must be restored');

    // Also verify happy-path confirmation cleans up staging
    const applied2 = updater.stageAndApply({
      instDir,
      appDir,
      fromVersion: '0.4.19',
      toVersion: '0.4.20',
      sourcePath: tgzPath,
    });
    assert.equal(applied2.ok, true);
    const confirmed = await updater.confirmOrRollbackOnBoot({ instDir, phase: 'healthy', healthProbe: async () => true });
    assert.equal(confirmed.action, 'confirmed');
    assert.equal(updater.readPendingState(instDir)?.status, 'confirmed');
    assert.equal(fs.existsSync(path.join(instDir, updater.STAGING_DIR)), false, 'staging dir cleaned after confirmation');
  });
});

// ---------------------------------------------------------------- U4 & U5: Migration & macOS LaunchAgent Self-Heal

describe('U4 & U5: Docker-to-Native migration & macOS App Translocation / LaunchAgent self-heal', () => {
  test('U4: detects legacy Docker kriya-one.env, avoids port 8810 clobbering, and rewrites host.docker.internal', async () => {
    const mig = await import('../server/nativemigrate.ts');
    const legacyBase = path.join(tmpRoot, 'u4-legacy');
    const legacyInst = path.join(legacyBase, 'assistant');
    const targetBase = path.join(tmpRoot, 'u4-native');

    fs.mkdirSync(path.join(legacyInst, 'agent', '.one'), { recursive: true });
    fs.mkdirSync(path.join(legacyInst, 'agent', 'skills', 'greet'), { recursive: true });
    fs.mkdirSync(path.join(legacyInst, 'shared'), { recursive: true });
    fs.writeFileSync(
      path.join(legacyInst, 'kriya-one.env'),
      [
        'KRIYA_ONE_NAME=assistant',
        'KRIYA_ONE_IMAGE=ghcr.io/trueskillacademy/kriya-one:0.4.18',
        'KRIYA_ONE_PORT=8810',
        'KRIYA_ONE_BIND=127.0.0.1',
        'KRIYA_ONE_CONTAINER=1',
      ].join('\n') + '\n',
    );
    fs.writeFileSync(
      path.join(legacyInst, 'agent', '.one', 'services.json'),
      JSON.stringify({ services: { llm: { url: 'http://host.docker.internal:11434' } } }),
    );
    fs.writeFileSync(path.join(legacyInst, 'agent', 'skills', 'greet', 'SKILL.md'), '# Greet\n');
    fs.writeFileSync(path.join(legacyInst, 'shared', 'note.txt'), 'hello legacy');

    // Simulate port 8810 occupied by running Docker container
    const busyPorts = new Set([8810]);
    const probe = async (p: number) => !busyPorts.has(p);

    const detected = await mig.detectLegacyDockerInstalls({ searchRoots: [legacyBase], probePort: probe });
    assert.equal(detected.found, true);
    assert.equal(detected.instances.length, 1);
    assert.equal(detected.instances[0]!.portInUse, true);
    assert.equal(detected.instances[0]!.recommendedPort, 8811);

    const res = await mig.migrateLegacyInstall({
      sourceDir: legacyInst,
      targetBaseDir: targetBase,
      probePort: probe,
    });
    assert.equal(res.ok, true);
    assert.equal(res.port, 8811, 'must avoid clobbering busy port 8810');
    assert.equal(res.canvasPort, 8911);
    assert.equal(res.portShifted, true);
    assert.equal(res.rewrittenUrls, 1);

    const migratedSvc = JSON.parse(fs.readFileSync(path.join(res.targetDir, 'agent', '.one', 'services.json'), 'utf8'));
    assert.equal(migratedSvc.services.llm.url, 'http://127.0.0.1:11434');
    assert.ok(fs.existsSync(path.join(res.targetDir, 'agent', 'skills', 'greet', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(res.targetDir, 'shared', 'note.txt')));
    assert.ok(fs.existsSync(path.join(legacyInst, 'kriya-one.env')), 'legacy Docker dir must remain untouched');
  });

  test('U5: macOS KriyaOne launcher detects App Translocation / Volumes DMG and rewrites stale LaunchAgent plist paths', async () => {
    const outDir = path.join(tmpRoot, 'u5-macos-out');
    const pkg = spawnSync(
      'bash',
      [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', outDir, '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'],
      { encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(pkg.status, 0, `packager failed:\n${pkg.stdout}\n${pkg.stderr}`);

    const launcher = path.join(outDir, 'Kriya One.app', 'Contents', 'MacOS', 'KriyaOne');
    const realAppRoot = fs.realpathSync(path.join(outDir, 'Kriya One.app', 'Contents', 'Resources', 'kriya'));

    // 1. App Translocation detection
    const transRes = spawnSync('sh', [launcher], {
      encoding: 'utf8',
      env: {
        ...process.env,
        KRIYA_MACOS_SELF_DIR: '/private/var/folders/xx/AppTranslocation/ABC123/d/Kriya One.app/Contents/MacOS',
      },
      timeout: 10_000,
    });
    assert.notEqual(transRes.status, 0);
    assert.match(transRes.stderr, /App Translocation/i);

    // 2. Mounted DMG (/Volumes/...) detection
    const dmgRes = spawnSync('sh', [launcher], {
      encoding: 'utf8',
      env: {
        ...process.env,
        KRIYA_MACOS_SELF_DIR: '/Volumes/Kriya One 0.4.19/Kriya One.app/Contents/MacOS',
      },
      timeout: 10_000,
    });
    assert.notEqual(dmgRes.status, 0);
    assert.match(dmgRes.stderr, /Volumes|disk image/i);

    // 3. Stale LaunchAgent plist rewrite when bundle path changed
    const laDir = path.join(tmpRoot, 'u5-launchagents');
    const kDir = path.join(tmpRoot, 'u5-kdir');
    fs.mkdirSync(laDir, { recursive: true });
    fs.mkdirSync(path.join(kDir, 'u5test'), { recursive: true });
    const plistPath = path.join(laDir, 'in.getkriya.one.u5test.plist');
    fs.writeFileSync(
      plistPath,
      `<plist><dict><key>KRIYA_APP_ROOT</key><string>/Users/old/Downloads/Kriya One.app/Contents/Resources/app</string></dict></plist>\n`,
    );

    // Spin up a local /healthz responder so launcher proceeds past sync_launch_agent_plist without launching full server
    const srv = await startHttpServer((req, res) => {
      if (req.url === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404).end();
    });
    const port = (srv.server.address() as net.AddressInfo).port;
    try {
      const run = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn('sh', [launcher], {
          env: {
            ...process.env,
            KRIYA_DIR: kDir,
            KRIYA_ONE_NAME: 'u5test',
            KRIYA_ONE_PORT: String(port),
            KRIYA_ONE_BIND: '127.0.0.1',
            KRIYA_LAUNCH_AGENTS_DIR: laDir,
            KRIYA_NO_OPEN: '1',
          },
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => (stdout += d));
        child.stderr.on('data', (d) => (stderr += d));
        const t = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`launcher timed out\nstdout: ${stdout}\nstderr: ${stderr}`));
        }, 15_000);
        child.on('error', (e) => (clearTimeout(t), reject(e)));
        child.on('close', (status) => (clearTimeout(t), resolve({ status, stdout, stderr })));
      });
      assert.equal(run.status, 0, `launcher failed:\n${run.stdout}\n${run.stderr}`);
      const rewritten = fs.readFileSync(plistPath, 'utf8');
      assert.ok(rewritten.includes(`<string>${realAppRoot}</string>`), 'LaunchAgent plist must be rewritten to current APP_ROOT');
      assert.ok(rewritten.includes(`<string>${path.join(realAppRoot, 'server', 'main.ts')}</string>`));
    } finally {
      await srv.close();
    }
  });
});

// ---------------------------------------------------------------- T1–T7: MCP Tool Native Parity

describe('T1–T7: Built-in MCP tools native parity across macOS, Windows, and Linux', () => {
  test('T1 & T6: web-devtools runs cleanly without kriya-devtools uid / getuid() and guides Safari-only Macs', async () => {
    const dtMcp = await import(path.join(REPO, 'tools', 'web-devtools', 'mcp.mjs'));
    const dtd = await import(path.join(REPO, 'tools', 'web-devtools', 'lib', 'devtoolsd.mjs'));

    // Windows (no process.getuid) + native mode
    const pWin = dtMcp.placement(
      'sess1',
      { KRIYA_RUNTIME: 'native', KRIYA_AGENT_ROOT: 'C:\\Users\\alice\\Kriya\\assistant\\agent' },
      'win32',
      undefined,
    );
    assert.equal(pWin.isolated, false);
    assert.ok(!pWin.workspace.includes('/var/lib/kriya-devtools'));
    assert.ok(pWin.workspace.includes('devtools-tmp'));

    // Brave discovery on Windows + Linux (T6)
    const winBrave = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
    assert.equal(
      dtd.findChromium(false, { KRIYA_RUNTIME: 'native', ProgramFiles: 'C:\\Program Files' }, 'win32', (p: string) => p === winBrave, () => []),
      winBrave,
    );
    assert.equal(
      dtd.findChromium(false, { KRIYA_RUNTIME: 'native' }, 'linux', (p: string) => p === '/usr/bin/brave-browser', () => []),
      '/usr/bin/brave-browser',
    );

    // Safari-only Mac guidance (T1/T6)
    const macHint = dtd.missingBrowserGuidance('darwin', { KRIYA_RUNTIME: 'native' });
    assert.match(macHint, /Safari/i);
    assert.match(macHint, /chromium-headless-shell/i);
  });

  test('T2 & T6: web-browser uses loopback TCP + token on Windows and discovers Chrome/Edge/Brave across OSes', async () => {
    const sockcdp = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'sockcdp.mjs'));
    const browser = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'browser.mjs'));

    const winPlace = sockcdp.placement('C:\\Users\\alice\\Kriya\\assistant\\agent\\tool-data\\web-browser', { KRIYA_RUNTIME: 'native' }, 'win32');
    assert.equal(winPlace.isolated, false);
    assert.equal(winPlace.transport, 'tcp');
    assert.ok(winPlace.socket.endsWith('browserd.endpoint.json'));

    // Live loopback TCP + token round-trip (pass + bad token rejection)
    const token = crypto.randomBytes(16).toString('hex');
    const epDir = path.join(tmpRoot, 't2-tcp');
    fs.mkdirSync(epDir, { recursive: true });
    const epFile = path.join(epDir, 'browserd.endpoint.json');

    const mockBroker = net.createServer((c) => {
      c.on(
        'data',
        sockcdp.framer((raw: string) => {
          const msg = JSON.parse(raw);
          if (msg.token !== token) {
            c.write(sockcdp.frame({ error: 'unauthorized' }));
            return c.end();
          }
          if (msg.json === '/json/version') {
            c.write(sockcdp.frame({ ok: { Browser: 'Chrome/140.0', webSocketDebuggerUrl: 'kriya-browser:browser' } }));
            return c.end();
          }
        }),
      );
    });
    await new Promise<void>((r) => mockBroker.listen(0, '127.0.0.1', () => r()));
    const tcpPort = (mockBroker.address() as net.AddressInfo).port;
    fs.writeFileSync(epFile, JSON.stringify({ host: '127.0.0.1', port: tcpPort, token }), { mode: 0o600 });

    try {
      const ver = await sockcdp.jsonRequest(epFile, '/json/version', 2000);
      assert.equal(ver.Browser, 'Chrome/140.0');

      const badFile = path.join(epDir, 'bad.endpoint.json');
      fs.writeFileSync(badFile, JSON.stringify({ host: '127.0.0.1', port: tcpPort, token: 'wrong-token' }));
      await assert.rejects(() => sockcdp.jsonRequest(badFile, '/json/version', 2000), /unauthorized/);
    } finally {
      await new Promise<void>((r) => mockBroker.close(() => r()));
    }

    // Cross-OS Brave/Edge/Chrome discovery (T6)
    const winBrave = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
    assert.equal(
      browser.chromePath({ KRIYA_RUNTIME: 'native', ProgramFiles: 'C:\\Program Files' }, 'win32', (p: string) => p === winBrave, () => []),
      winBrave,
    );
    assert.match(browser.browserMissingHint('darwin'), /Safari/i);
  });

  test('T3: file-downloader handles missing ffmpeg/ffprobe gracefully without failing downloads', async () => {
    const media = await import(path.join(REPO, 'tools', 'file-downloader', 'lib', 'media.mjs'));
    const enoentRunner = async () => {
      throw Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });
    };
    const probed = await media.probeMedia('/tmp/demo.mp4', enoentRunner);
    assert.equal(probed.ffprobeMissing, true);
    assert.equal(probed.duration_s, null);

    const poster = await media.generatePoster('/tmp/demo.mp4', { mtimeMs: 1234 }, 10, path.join(tmpRoot, 't3-thumbs'), enoentRunner);
    assert.equal(poster.poster, null);
    assert.equal(poster.ffmpegMissing, true);
    assert.match(poster.previewNote, /ffmpeg is optional/i);

    assert.deepEqual(media.splitFileRoots('C:\\Users\\alice\\Docs;D:\\Projects', 'win32'), ['C:\\Users\\alice\\Docs', 'D:\\Projects']);
  });

  test('T4: vscode falls back cleanly to native desktop VS Code when /opt/code-server is absent', async () => {
    const vs = await import('../server/vscode.ts');
    const vsStart = await import(path.join(REPO, 'tools', 'vscode', 'start.mjs'));

    const macCode = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
    assert.equal(vs.findDesktopVsCode({}, 'darwin', (p: string) => p === macCode), macCode);
    assert.equal(vsStart.findDesktopVsCodeBin({}, 'darwin', (p: string) => p === macCode), macCode);

    const winCode = 'C:\\Users\\alice\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd';
    assert.equal(
      vs.findDesktopVsCode({ LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' }, 'win32', (p: string) => p === winCode),
      winCode,
    );

    const calls: { bin: string; args: string[] }[] = [];
    const opened = vs.openDesktopVsCode('/tmp/my-proj', {
      file: '/tmp/my-proj/index.ts',
      line: 12,
      column: 4,
      platform: 'darwin',
      exists: (p: string) => p === macCode,
      spawner: ((bin: string, args: string[]) => {
        calls.push({ bin, args });
        return { unref() {} };
      }) as any,
    });
    assert.equal(opened.mode, 'desktop');
    assert.equal(opened.binary, macCode);
    assert.deepEqual(calls, [{ bin: macCode, args: ['/tmp/my-proj', '--goto', '/tmp/my-proj/index.ts:12:4'] }]);
  });

  test('T5: android-device keeps ADB/bridge parity and returns clear Linux-only message for Cuttlefish on macOS/Windows', async () => {
    const helperMod = await import(path.join(REPO, 'tools', 'android-device', 'lib', 'helper.mjs'));
    assert.equal(helperMod.isEmulatorSupported('linux', {}), true);
    assert.equal(helperMod.isEmulatorSupported('darwin', { KRIYA_RUNTIME: 'native' }), false);
    assert.equal(helperMod.isEmulatorSupported('win32', { KRIYA_RUNTIME: 'native' }), false);
    assert.equal(helperMod.isEmulatorSupported('darwin', { ANDROID_HELPER_URL: 'http://192.168.1.50:6580' }), true);

    await assert.rejects(
      () => helperMod.helper('/start', 'POST', 1000, { platform: 'darwin', env: { KRIYA_RUNTIME: 'native' } }),
      /Emulator requires a Linux machine/,
    );
    await assert.rejects(
      () => helperMod.helper('/status', 'GET', 1000, { platform: 'win32', env: { KRIYA_RUNTIME: 'native' } }),
      /Emulator requires a Linux machine/,
    );
  });

  test('T7: desktop OS capability, file-search pure-Node DOCX/PDF extraction, and gmail native shared path', async () => {
    // 1. desktop capability off Linux GNOME
    const deskMod = await import(path.join(REPO, 'tools', 'desktop', 'lib', 'desktop.mjs'));
    const macCap = deskMod.desktopOsCapability('darwin', {});
    assert.equal(macCap.localSupported, false);
    assert.match(macCap.message, /Linux GNOME/i);
    assert.match(macCap.message, /macOS/i);
    assert.equal(deskMod.desktopOsCapability('linux', { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', WAYLAND_DISPLAY: 'wayland-0' }).localSupported, true);

    // 2. file-search pure-Node DOCX extraction (no external unzip)
    const extMod = await import(path.join(REPO, 'tools', 'file-search', 'lib', 'extract.mjs'));
    const docXml = Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><w:document><w:body><w:p><w:r><w:t>Hello Pure Node DOCX</w:t></w:r></w:p><w:p><w:r><w:t>Second &amp; line</w:t></w:r></w:p></w:body></w:document>',
      'utf8',
    );
    const docxPath = path.join(tmpRoot, 't7-sample.docx');
    fs.writeFileSync(docxPath, buildMinimalZip('word/document.xml', docXml));
    const docxOut = await extMod.extract(docxPath, 'docx');
    assert.equal(docxOut, 'Hello Pure Node DOCX\nSecond & line');

    // 3. file-search pure-Node PDF extraction (FlateDecode compressed stream, zero pdftotext)
    const pdfStreamContent = Buffer.from('BT /F1 12 Tf (Hello Pure Node PDF) Tj T* [(Second ) -10 (Line)] TJ ET', 'latin1');
    const compressedPdfStream = zlib.deflateSync(pdfStreamContent);
    const pdfBuf = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + compressedPdfStream.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
      compressedPdfStream,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const pdfPath = path.join(tmpRoot, 't7-sample.pdf');
    fs.writeFileSync(pdfPath, pdfBuf);
    const pdfOut = await extMod.extract(pdfPath, 'pdf', { usePdftotext: false });
    assert.ok(pdfOut && pdfOut.includes('Hello Pure Node PDF') && pdfOut.includes('Second Line'), `got: ${pdfOut}`);

    // 4. gmail native shared path (no hardcoded /shared)
    const gmailMod = await import(path.join(REPO, 'tools', 'gmail', 'mcp.mjs'));
    assert.equal(
      gmailMod.resolveGmailDownloadsDir({ KRIYA_RUNTIME: 'native', KRIYA_SHARED_ROOT: '/Users/alice/Kriya/assistant/shared' }, 'darwin'),
      '/Users/alice/Kriya/assistant/shared/Downloads',
    );
    assert.equal(
      gmailMod.resolveGmailDownloadsDir({ KRIYA_RUNTIME: 'native', USERPROFILE: 'C:\\Users\\alice', KRIYA_ONE_NAME: 'work' }, 'win32'),
      'C:\\Users\\alice\\Kriya\\work\\shared\\Downloads',
    );
  });
});

// ---------------------------------------------------------------- O1, O3, O5, O6, C2, L8: Native Operations

describe('O1, O3, O5, O6, C2, L8: Tray helpers, log rotation, backup/restore, port picker, native shares & stall diagnostics', () => {
  test('O1: Windows tray PS1 & macOS/Linux menubar helper have zero Electron bloat and valid CLI/menu items', () => {
    const ps1 = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-tray.ps1'), 'utf8');
    assert.ok(ps1.includes('System.Windows.Forms.NotifyIcon'));
    for (const item of ['Open Kriya', 'Restart', 'View Logs', 'Quit']) {
      assert.ok(ps1.includes(item), `missing tray menu item: ${item}`);
    }
    assert.ok(!/electron/i.test(ps1.replace(/0 Electron bloat/gi, '')), 'must have zero Electron dependencies');

    const mb = path.join(REPO, 'scripts', 'native-tray', 'kriya-menubar.sh');
    const syn = spawnSync('sh', ['-n', mb], { encoding: 'utf8' });
    assert.equal(syn.status, 0, `menubar sh -n failed: ${syn.stderr}`);

    const sb = spawnSync('sh', [mb, 'swiftbar', '--name', 'demo', '--port', '19991', '--data', path.join(tmpRoot, 'o1-data')], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(sb.status, 0, `menubar swiftbar failed: ${sb.stderr}`);
    for (const item of ['Open Kriya', 'Restart', 'View Logs', 'Quit']) {
      assert.ok(sb.stdout.includes(item), `swiftbar output missing ${item}`);
    }
  });

  test('O3: automatic log rotation uses copytruncate safely with open file descriptor and keeps 3 archives', async () => {
    const lr = await import('../server/logrotate.ts');
    const logsDir = path.join(tmpRoot, 'o3-logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const logFile = path.join(logsDir, 'server.log');
    const fd = fs.openSync(logFile, 'a');
    try {
      for (let round = 1; round <= 4; round++) {
        fs.writeSync(fd, `round-${round}-` + 'x'.repeat(2048) + '\n');
        const results = lr.rotateLogsDir(logsDir, { maxBytes: 1024, keep: 3 });
        assert.equal(results[0]!.rotated, true);
        assert.equal(fs.statSync(logFile).size, 0, 'active log truncated in-place via copytruncate');
      }
      // Subsequent write to the same open descriptor still lands cleanly in server.log!
      fs.writeSync(fd, 'after-rotation-line\n');
      assert.match(fs.readFileSync(logFile, 'utf8'), /after-rotation-line/);
      assert.ok(fs.existsSync(`${logFile}.1`));
      assert.ok(fs.existsSync(`${logFile}.2`));
      assert.ok(fs.existsSync(`${logFile}.3`));
      assert.equal(fs.existsSync(`${logFile}.4`), false, 'must keep at most 3 rotated archives');
    } finally {
      fs.closeSync(fd);
    }
  });

  test('O5: backup export/restore preserves portable state, strips secrets, and rejects path traversal', async () => {
    const bk = await import('../server/onebackup.ts');
    const srcHome = path.join(tmpRoot, 'o5-src');
    const dstHome = path.join(tmpRoot, 'o5-dst');

    fs.mkdirSync(path.join(srcHome, '.one'), { recursive: true });
    fs.mkdirSync(path.join(srcHome, 'skills', 'daily'), { recursive: true });
    fs.mkdirSync(path.join(srcHome, 'master', 'memory'), { recursive: true });
    fs.mkdirSync(path.join(srcHome, 'state'), { recursive: true });

    fs.writeFileSync(
      path.join(srcHome, '.one', 'one.json'),
      JSON.stringify({ version: 1, name: 'Nova', password: { scrypt: { hash: 'SECRET_HASH' } }, cookieKey: 'SECRET_COOKIE_KEY_1234567890123456' }),
    );
    fs.writeFileSync(path.join(srcHome, '.one', 'secrets.json'), JSON.stringify({ API_KEY: 'TOP_SECRET' }));
    fs.writeFileSync(path.join(srcHome, '.one', 'vault.json'), JSON.stringify({ entries: [] }));
    fs.writeFileSync(path.join(srcHome, 'state', 'state.json'), JSON.stringify({ token: 'LIVE_SESSION_TOKEN' }));
    fs.writeFileSync(path.join(srcHome, 'skills', 'daily', 'SKILL.md'), '# Daily Skill\n');
    fs.writeFileSync(path.join(srcHome, 'master', 'memory', 'prefs.md'), 'Likes concise answers\n');
    fs.writeFileSync(path.join(srcHome, 'master', 'CLAUDE.md'), '# Standing instructions\n');

    const bundle = bk.exportBackup({ homeDir: srcHome });
    assert.equal(bundle.format, bk.BACKUP_FORMAT);
    const pathsExported = bundle.entries.map((e) => e.path);
    assert.ok(pathsExported.includes('.one/one.json'));
    assert.ok(pathsExported.includes('skills/daily/SKILL.md'));
    assert.ok(pathsExported.includes('master/memory/prefs.md'));
    assert.ok(pathsExported.includes('master/CLAUDE.md'));
    assert.ok(!pathsExported.some((p) => p.includes('secrets.json') || p.includes('vault.json') || p.startsWith('state/')));
    assert.ok(bundle.stats.skippedSecrets >= 2);

    // Ensure one.json password & cookieKey were redacted
    const exportedOne = JSON.parse(bundle.entries.find((e) => e.path === '.one/one.json')!.content);
    assert.equal(exportedOne.name, 'Nova');
    assert.equal(exportedOne.password, undefined);
    assert.equal(exportedOne.cookieKey, undefined);

    // Pre-seed destination with existing auth credentials and restore
    fs.mkdirSync(path.join(dstHome, '.one'), { recursive: true });
    fs.writeFileSync(
      path.join(dstHome, '.one', 'one.json'),
      JSON.stringify({ version: 1, name: 'Old', password: { scrypt: { hash: 'KEEP_ME' } }, cookieKey: 'KEEP_COOKIE_KEY_1234567890123456' }),
    );
    const restored = bk.restoreBackup(bundle, { homeDir: dstHome });
    assert.equal(restored.ok, true);
    assert.ok(restored.restored.includes('skills/daily/SKILL.md'));
    const dstOne = JSON.parse(fs.readFileSync(path.join(dstHome, '.one', 'one.json'), 'utf8'));
    assert.equal(dstOne.name, 'Nova');
    assert.equal(dstOne.password.scrypt.hash, 'KEEP_ME', 'existing auth password must be preserved on restore');

    // Path-traversal and secret-injection attacks MUST fail before writing anything
    for (const badPath of ['../escape.txt', 'skills/../../escape.txt', '/etc/passwd', 'C:\\Windows\\evil.txt', '.one/secrets.json']) {
      const evilBundle = {
        format: bk.BACKUP_FORMAT,
        version: '0.4.19',
        createdAt: new Date().toISOString(),
        stats: { files: 1, bytes: 4, skippedSecrets: 0 },
        entries: [{ path: badPath, encoding: 'utf8', content: 'evil', size: 4 }],
      };
      assert.throws(() => bk.restoreBackup(evilBundle, { homeDir: dstHome }), bk.BackupError, `expected rejection for ${badPath}`);
    }
    assert.equal(fs.existsSync(path.join(tmpRoot, 'escape.txt')), false);

    // Clean native uninstall planner
    const plan = bk.planNativeUninstall({ instanceDir: '/Users/alice/Kriya/assistant', platform: 'darwin', homeDir: '/Users/alice', purge: false });
    assert.equal(plan.dataPreserved, true);
    assert.ok(plan.serviceArtifacts[0]!.includes('in.getkriya.one.assistant.plist'));
  });

  test('O6: multi-instance port collision picker avoids active listeners and sibling instance env ports', async () => {
    const ns = await import(path.join(REPO, 'scripts', 'native-start.mjs'));
    const dataBase = path.join(tmpRoot, 'o6-data');
    fs.mkdirSync(path.join(dataBase, 'first'), { recursive: true });

    // Bind a live TCP port on 127.0.0.1
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
    const p0 = (blocker.address() as net.AddressInfo).port;
    // Also reserve p0+1 in sibling kriya-one.env
    fs.writeFileSync(path.join(dataBase, 'first', 'kriya-one.env'), `KRIYA_ONE_PORT=${p0 + 1}\n`);

    try {
      const picked = await ns.pickAvailablePortPair({ startPort: p0, bind: '127.0.0.1', dataBase, excludeName: 'second' });
      assert.equal(picked.collided, true);
      assert.ok(picked.port >= p0 + 2, `expected port >= ${p0 + 2}, got ${picked.port}`);
      assert.equal(picked.canvasPort, picked.port + 100);
      assert.ok(picked.skipped.includes(p0));
      assert.ok(picked.skipped.includes(p0 + 1));
    } finally {
      await new Promise<void>((r) => blocker.close(() => r()));
    }
  });

  test('C2: native shared folders API validates paths, persists to one.json, and live-updates UPA_FILE_ROOTS', async () => {
    const sh = await import('../server/oneshares.ts');
    const docsDir = path.join(tmpRoot, 'c2-docs');
    const sshDir = path.join(tmpRoot, '.ssh');
    fs.mkdirSync(docsDir, { recursive: true });
    fs.mkdirSync(sshDir, { recursive: true });

    let persisted: any[] = [];
    const env: NodeJS.ProcessEnv = {
      KRIYA_RUNTIME: 'native',
      KRIYA_SHARED_ROOT: path.join(tmpRoot, 'c2-shared'),
      UPA_SHARED_DIR: path.join(tmpRoot, 'c2-shared'),
    };
    sh.init(
      {
        readShares: () => persisted,
        writeShares: (list) => {
          persisted = list;
        },
      },
      env,
    );

    // Add valid host folder
    const added = sh.addShare({ path: docsDir, name: 'docs', mode: 'ro' }, { env, homeDir: path.join(tmpRoot, 'c2-agent') });
    assert.equal(added.share.name, 'docs');
    assert.equal(added.share.mode, 'ro');
    assert.equal(persisted.length, 1);
    assert.ok(env.UPA_FILE_ROOTS!.includes(fs.realpathSync(docsDir)));
    assert.ok(env.KRIYA_ONE_SHARES!.includes(':docs:ro'));

    // Reject sensitive .ssh directory and missing paths
    assert.throws(() => sh.addShare({ path: sshDir }, { env, homeDir: path.join(tmpRoot, 'c2-agent') }), sh.SharesError);
    assert.throws(() => sh.addShare({ path: path.join(tmpRoot, 'does-not-exist') }, { env, homeDir: path.join(tmpRoot, 'c2-agent') }), sh.SharesError);
    assert.throws(() => sh.addShare({ path: 'relative/path' }, { env, homeDir: path.join(tmpRoot, 'c2-agent') }), sh.SharesError);

    // Delete share live-updates env + persistence
    const removed = sh.removeShare('docs', { env });
    assert.equal(removed.removed.name, 'docs');
    assert.equal(persisted.length, 0);
    assert.equal(env.KRIYA_ONE_SHARES, undefined);
    assert.ok(!env.UPA_FILE_ROOTS!.includes(fs.realpathSync(docsDir)));
  });

  test('L8: cross-OS event-loop stall diagnostics uses process.report.writeReport() into <instDir>/logs/ without Windows SIGUSR2', async () => {
    const health = await import('../server/health.ts');
    health._resetStallState();

    const instDir = path.join(tmpRoot, 'l8-inst');
    const logsDir = path.join(instDir, 'logs');
    const fakeReport: any = { directory: '', signal: '', reportOnSignal: true, excludeEnv: false };

    // On Windows: SIGUSR2 must NOT be enabled
    const winCfg = health.configureStallDiagnostics({
      platform: 'win32',
      env: { KRIYA_RUNTIME: 'native', KRIYA_AGENT_ROOT: path.join(instDir, 'agent') },
      reportObj: fakeReport,
    });
    assert.equal(winCfg.dir, logsDir);
    assert.equal(winCfg.signalEnabled, false);
    assert.equal(fakeReport.reportOnSignal, false);
    assert.equal(fakeReport.excludeEnv, true);

    // Real cross-OS process.report.writeReport() into <instDir>/logs/
    const rep = health.writeStallReport({
      dir: logsDir,
      reason: 'unit-test stall drill',
      stallMs: 6500,
      force: true,
      maxReports: 2,
    });
    assert.equal(rep.ok, true);
    assert.ok(rep.file && fs.existsSync(rep.file), 'diagnostic report file must be written on disk');
    const parsed = JSON.parse(fs.readFileSync(rep.file!, 'utf8'));
    assert.ok(parsed.header && parsed.javascriptStack, 'written file must be a valid Node diagnostic report');
  });
});
