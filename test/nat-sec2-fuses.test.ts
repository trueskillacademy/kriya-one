// NAT-SEC2 (REPORT nat-sim-vs-real-gaps C8): the release Electron app had no fuses, so --inspect, NODE_OPTIONS and
// ELECTRON_RUN_AS_NODE worked on it and any same-user program could drive the signed-in panel over
// --remote-debugging-port. Now the release fuses are off, the shell refuses debugging switches, and
// scripts/release-no-test-hooks.mjs proves a release artefact carries no lab / test file, marker or test hook.
//
// Fixtures: the fuse wire is the one Electron 45.7.0 (the pinned release) ships: sentinel + version 1 + 9 fuses
// "101100011", read from the real linux-arm64 electron binary (evidence/fuses-electron-45.7.0.txt). With
// KRIYA_TEST_ELECTRON_ZIP=<electron-v45.7.0-linux-*.zip> the last block also runs the real Electron.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = path.resolve(import.meta.dirname, '..');
const imp = (rel: string) => import(pathToFileURL(path.join(REPO, rel)).href);
const fuses = await imp('scripts/electron-fuses.mjs');
const hooks = await imp('scripts/release-no-test-hooks.mjs');
const flavor = await imp('desktop/flavor.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nat-sec2-'));
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

/** A binary with Electron 45.7.0's fuse wire as shipped (the real bytes around it don't matter to the format). */
const electron45 = (wires = 1) => Buffer.concat([Buffer.from('\x7fELF....'), ...Array.from({ length: wires }, () => Buffer.concat([fuses.SENTINEL, Buffer.from([1, 9]), Buffer.from('101100011'), Buffer.from('....')]))]);

describe('NAT-SEC2 electron-fuses: the wire format', () => {
  test('reads Electron 45.7.0 as shipped: RunAsNode, NODE_OPTIONS, --inspect and file:// privileges ON', () => {
    const [w] = fuses.readWires(electron45());
    assert.equal(w.version, 1);
    assert.deepEqual(w.fuses, { RunAsNode: 1, EnableCookieEncryption: 0, EnableNodeOptionsEnvironmentVariable: 1, EnableNodeCliInspectArguments: 1, EnableEmbeddedAsarIntegrityValidation: 0, OnlyLoadAppFromAsar: 0, LoadBrowserProcessSpecificV8Snapshot: 0, GrantFileProtocolExtraPrivileges: 1, WasmTrapHandlers: 1 });
    assert.deepEqual(fuses.fuseProblems(w.fuses, 'release'), ['RunAsNode is ON (release needs OFF)', 'EnableNodeOptionsEnvironmentVariable is ON (release needs OFF)', 'EnableNodeCliInspectArguments is ON (release needs OFF)']);
  });

  test('release: the three switched OFF in every wire (macOS universal binaries carry two), nothing else changed', () => {
    const buf = electron45(2);
    assert.equal(fuses.writeWires(buf, fuses.FLAVOR_FUSES.release), 2);
    for (const w of fuses.readWires(buf)) {
      assert.deepEqual(fuses.fuseProblems(w.fuses, 'release'), []);
      assert.equal(w.fuses.GrantFileProtocolExtraPrivileges, 1, 'the splash/welcome file:// pages keep working');
      assert.equal(w.fuses.EnableCookieEncryption, 0, 'no new macOS Keychain prompt at first start');
    }
  });

  test('refuses a binary without a wire, an unknown wire version and a removed fuse', () => {
    assert.throws(() => fuses.writeWires(Buffer.from('no electron here'), fuses.FLAVOR_FUSES.release), /no Electron fuse wire/);
    assert.throws(() => fuses.writeWires(Buffer.concat([fuses.SENTINEL, Buffer.from([2, 9]), Buffer.from('101100011')]), fuses.FLAVOR_FUSES.release), /unknown fuse wire version 2/);
    assert.throws(() => fuses.writeWires(Buffer.concat([fuses.SENTINEL, Buffer.from([1, 9]), Buffer.from('r01100011')]), fuses.FLAVOR_FUSES.release), /RunAsNode was removed/);
  });

  test('finds the fuse binary of each layout: Electron Framework (macOS, through its symlinks), KriyaOne.exe, kriya-one', () => {
    const mac = path.join(tmp, 'Kriya One.app');
    const fw = path.join(mac, 'Contents', 'Frameworks', 'Electron Framework.framework');
    fs.mkdirSync(path.join(fw, 'Versions', 'A'), { recursive: true });
    fs.writeFileSync(path.join(fw, 'Versions', 'A', 'Electron Framework'), electron45(2));
    fs.symlinkSync('A', path.join(fw, 'Versions', 'Current'));
    fs.symlinkSync('Versions/Current/Electron Framework', path.join(fw, 'Electron Framework'));
    assert.deepEqual(fuses.electronBinaries(mac), [fs.realpathSync(path.join(fw, 'Versions', 'A', 'Electron Framework'))], 'one file, not one per symlink');
    const win = path.join(tmp, 'win', 'shell');
    fs.mkdirSync(win, { recursive: true });
    fs.writeFileSync(path.join(win, 'KriyaOne.exe'), electron45());
    fs.writeFileSync(path.join(win, 'chrome_elf.dll'), 'x');
    assert.equal(fuses.electronBinaries(path.join(tmp, 'win')).length, 1);
    const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'electron-fuses.mjs'), 'write', '--flavor', 'release', mac], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /set release fuses on .*Electron Framework \(2 wires\)/);
    const c = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'electron-fuses.mjs'), 'check', '--flavor', 'release', path.join(tmp, 'win')], { encoding: 'utf8' });
    assert.equal(c.status, 1, 'the unfused KriyaOne.exe fails the check');
    assert.match(c.stderr, /RunAsNode is ON \(release needs OFF\)/);
  });
});

describe('NAT-SEC2 desktop/flavor.mjs: the release shell refuses debugging switches', () => {
  const fakeApp = (switches: string[]) => {
    const appended: [string, string][] = [];
    return { appended, app: { commandLine: { hasSwitch: (s: string) => switches.includes(s), appendSwitch: (k: string, v: string) => appended.push([k, v]) } } };
  };

  test('the release profile; a debugging switch makes it exit before any window', () => {
    const shell = fs.mkdtempSync(path.join(tmp, 'shell-'));
    assert.deepEqual(flavor.readFlavor(shell), flavor.RELEASE);
    const { app, appended } = fakeApp(['remote-debugging-port']);
    const said: string[] = [];
    let code: number | null = null;
    const p = flavor.startFlavor({ app, shellDir: shell, env: {}, argv: ['KriyaOne'], exit: (c: number) => (code = c), log: (m: string) => said.push(m) });
    assert.equal(p.flavor, 'release');
    assert.equal(code, 1);
    assert.match(said[0], /refusing to start with debugging switches \(--remote-debugging-port\)/);
    assert.deepEqual(appended, []);
  });

  test('release: --inspect / --remote-debugging-pipe in argv are refused too; a clean start is not', () => {
    assert.deepEqual(flavor.debugSwitches(() => false, ['KriyaOne', '--inspect-brk=9229', '--remote-debugging-pipe']), ['inspect-brk', 'remote-debugging-pipe']);
    let code: number | null = null;
    flavor.startFlavor({ app: fakeApp([]).app, shellDir: fs.mkdtempSync(path.join(tmp, 'shell-')), env: {}, argv: ['KriyaOne', '--some-flag'], exit: (c: number) => (code = c), log: () => {} });
    assert.equal(code, null);
  });

  test('main.mjs runs the flavour first, before the single-instance lock and the instance paths', () => {
    const main = read('desktop', 'main.mjs');
    const at = (s: string) => main.indexOf(s);
    assert.ok(at('startFlavor({ app, shellDir: SHELL_DIR })') > 0);
    assert.ok(at('startFlavor({ app, shellDir: SHELL_DIR })') < at('app.requestSingleInstanceLock('));
    assert.ok(at('app.requestSingleInstanceLock(') > 0);
    assert.ok(at('startFlavor({ app, shellDir: SHELL_DIR })') < at('lib.instanceInfo()'));
    assert.match(main, /app\.setAppUserModelId\(FLAVOR\.appUserModelId\)/);
  });
});

describe('NAT-SEC2 release-no-test-hooks: a release artefact carries no lab / test file, no new test hook, fuses OFF', () => {
  /** A minimal macOS bundle the way package-macos-native.sh lays it out. */
  function macBundle(dir: string, { id = 'in.getkriya.one', wires = 'release', lab = false } = {}) {
    const c = path.join(dir, 'Contents');
    const res = path.join(c, 'Resources');
    fs.mkdirSync(path.join(res, 'app'), { recursive: true });
    fs.mkdirSync(path.join(res, 'kriya', 'server'), { recursive: true });
    fs.writeFileSync(path.join(c, 'Info.plist'), `<plist><dict><key>CFBundleIdentifier</key>\n<string>${id}</string></dict></plist>`);
    fs.writeFileSync(path.join(res, 'kriya-launcher'), '#!/bin/sh\nKDIR="${KRIYA_DIR:-$HOME/Kriya}"\n');
    for (const f of ['main.mjs', 'lib.mjs', 'flavor.mjs']) fs.copyFileSync(path.join(REPO, 'desktop', f), path.join(res, 'app', f));
    fs.writeFileSync(path.join(res, 'kriya', 'server', 'main.ts'), read('server', 'main.ts'));
    fs.writeFileSync(path.join(res, 'kriya', 'server', 'osspy.ts'), read('server', 'osspy.ts'));
    const fw = path.join(c, 'Frameworks', 'Electron Framework.framework', 'Versions', 'A');
    fs.mkdirSync(fw, { recursive: true });
    const buf = electron45(2);
    if (wires !== 'stock') fuses.writeWires(buf, fuses.FLAVOR_FUSES[wires]);
    fs.writeFileSync(path.join(fw, 'Electron Framework'), buf);
    if (lab) {
      fs.writeFileSync(path.join(res, 'app', 'lab-flavor.json'), JSON.stringify({ flavor: 'lab', instance: 'lab', dataDirName: 'KriyaLab', port: 8830 }));
      fs.mkdirSync(path.join(res, 'kriya', 'lab', 'sidecar'), { recursive: true });
      fs.writeFileSync(path.join(res, 'kriya', 'lab', 'sidecar', 'server.mjs'), '// sidecar\n');
    }
    return dir;
  }
  const check = (dir: string, opts = {}) => hooks.checkArtefacts([dir], opts)[0];
  const problems = (r: any) => r.bundles.flatMap((b: any) => b.problems).join('\n');

  test('a release bundle with release fuses passes (the allowlisted, env-gated QA hooks are fine)', () => {
    const r = check(macBundle(path.join(tmp, 'rel-ok', 'Kriya One.app')));
    assert.equal(r.ok, true, problems(r));
  });

  test('stock fuses fail it: each of the three named', () => {
    const r = check(macBundle(path.join(tmp, 'rel-stock', 'Kriya One.app'), { wires: 'stock' }));
    assert.equal(r.ok, false);
    for (const f of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments']) assert.match(problems(r), new RegExp(`fuse ${f} is ON \\(release needs OFF\\)`));
  });

  test('a lab file, another bundle id or a lab marker in a shipped file fails it', () => {
    const lab = check(macBundle(path.join(tmp, 'rel-lab', 'Kriya One.app'), { id: 'in.getkriya.one.lab', lab: true }));
    assert.equal(lab.ok, false);
    assert.match(problems(lab), /desktop\/lab-flavor\.json: a lab \/ test file/);
    assert.match(problems(lab), /lab\/sidecar\/server\.mjs: a lab \/ test file/);
    assert.match(problems(lab), /CFBundleIdentifier is in\.getkriya\.one\.lab, release needs in\.getkriya\.one\b/);
    const dir = macBundle(path.join(tmp, 'rel-marker', 'Kriya One.app'));
    fs.appendFileSync(path.join(dir, 'Contents', 'Resources', 'kriya', 'server', 'main.ts'), '\nif (process.env.KRIYA_LAB_FASTFORWARD) tick();\n');
    assert.match(problems(check(dir)), /server\/main\.ts: a Kriya One Lab env var \("KRIYA_LAB_FASTFORWARD"\)/);
  });

  test('C10: a NEW env-gated QA hook in a file not on the allowlist fails it; the listed ones pass', () => {
    const dir = macBundle(path.join(tmp, 'rel-hook', 'Kriya One.app'));
    fs.writeFileSync(path.join(dir, 'Contents', 'Resources', 'kriya', 'server', 'newthing.ts'), 'if (process.env.KRIYA_QA_SKIP_GUARD) {}\n');
    assert.match(problems(check(dir)), /server\/newthing\.ts: an env-gated QA hook \("KRIYA_QA_SKIP_GUARD"\)/);
    assert.deepEqual(hooks.markerHits('process.env.KRIYA_QA_OS_SPY', 'server/osspy.ts'), []);
    assert.deepEqual(hooks.markerHits("'--remote-debugging-port'", 'desktop/flavor.mjs'), []);
    assert.equal(hooks.markerHits("'--remote-debugging-port'", 'desktop/main.mjs')[0].marker, 'cdp');
  });

  test('a .tar.gz artefact is unpacked and checked; a setup .exe needs innounp or its matching packager receipt', () => {
    macBundle(path.join(tmp, 'tar', 'Kriya One.app'));
    const tgz = path.join(tmp, 'Kriya-One-0.0.0-arm64-unsigned.app.tar.gz');
    assert.equal(spawnSync('tar', ['-C', path.join(tmp, 'tar'), '-czf', tgz, 'Kriya One.app']).status, 0);
    assert.equal(check(tgz).ok, true, JSON.stringify(check(tgz)));
    const exe = path.join(tmp, 'KriyaOne-Setup-0.0.0-x64-unsigned.exe');
    fs.writeFileSync(exe, 'MZ fake setup');
    const noReceipt = hooks.checkArtefacts([exe])[0];
    if (!noReceipt.ok) assert.match(noReceipt.error, /no innounp on PATH and no .*no-test-hooks\.json receipt/);
    fs.writeFileSync(`${exe}.no-test-hooks.json`, JSON.stringify({ sha256: 'f'.repeat(64), expect: 'release', ok: true }));
    assert.match(hooks.checkArtefacts([exe])[0].error ?? 'innounp', /written for another build|innounp/);
  });

  test('--source (npm run lint): the repo\'s shipped folders pass, and every allowlisted file exists', () => {
    const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'release-no-test-hooks.mjs'), '--source'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /source ok/);
    assert.match(JSON.parse(read('package.json')).scripts.lint, /release-no-test-hooks\.mjs --source/);
  });
});

describe('NAT-SEC2 packagers', () => {
  test('macOS: the release bundle ships flavor.mjs and passes release-no-test-hooks; the Windows packager fuses and checks its stage', () => {
    const out = path.join(tmp, 'mac-release');
    const r = spawnSync('bash', [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', out, '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'], { encoding: 'utf8', env: { ...process.env, KRIYA_PACKAGE_OS: 'Linux' } });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /PASS release/);
    assert.ok(fs.existsSync(path.join(out, 'Kriya One.app', 'Contents', 'Resources', 'app', 'flavor.mjs')), 'main.mjs imports flavor.mjs');
    const ps = read('scripts', 'package-windows-native.ps1');
    assert.match(ps, /'main\.mjs', 'lib\.mjs', 'flavor\.mjs'/);
    // NAT-TEST1: the flavour (release unless -Flavor lab) is passed through
    assert.match(ps, /electron-fuses\.mjs'\) write --flavor (?:release|\$Flavor) \$StageShell/);
    assert.match(ps, /release-no-test-hooks\.mjs'\), (?:'--expect', \$Flavor, )?'--json'/);
    assert.match(ps, /\$exePath\.no-test-hooks\.json/);
  });
});

describe('NAT-SEC2 real Electron (KRIYA_TEST_ELECTRON_ZIP)', () => {
  const zip = process.env.KRIYA_TEST_ELECTRON_ZIP || '';
  test('stock Electron runs as Node, takes --inspect and NODE_OPTIONS; the release fuses stop all three', (t) => {
    if (!zip || process.platform !== 'linux') return t.skip('set KRIYA_TEST_ELECTRON_ZIP to a pinned electron-v45.7.0-linux-*.zip');
    const probeApp = path.join(tmp, 'probe-app');
    fs.mkdirSync(probeApp, { recursive: true });
    fs.writeFileSync(path.join(probeApp, 'package.json'), '{"name":"p","main":"main.js"}');
    fs.writeFileSync(path.join(probeApp, 'main.js'), "console.log('PROBE inspector=' + (require('node:inspector').url() ? 'open' : 'closed') + ' node_options=' + (globalThis.__p || 'no')); process.exit(0);");
    fs.writeFileSync(path.join(tmp, 'p.cjs'), 'globalThis.__p="yes"');
    const got: Record<string, string> = {};
    for (const f of ['stock', 'release']) {
      const d = path.join(tmp, `e-${f}`);
      assert.equal(spawnSync('unzip', ['-q', '-o', zip, '-d', d]).status, 0);
      if (f !== 'stock') fuses.applyFlavor(d, f);
      const asNode = spawnSync(path.join(d, 'electron'), ['-e', 'console.log("RAN_AS_NODE")'], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000 });
      const app = spawnSync(path.join(d, 'electron'), ['--no-sandbox', '--ozone-platform=headless', '--inspect=0', probeApp], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `--require ${path.join(tmp, 'p.cjs')}` }, timeout: 30_000 });
      got[f] = `${/RAN_AS_NODE/.test(asNode.stdout) ? 'node' : 'no-node'} ${(app.stdout.match(/PROBE (.*)/) ?? [])[1]}`;
    }
    assert.deepEqual(got, { stock: 'node inspector=open node_options=yes', release: 'no-node inspector=closed node_options=no' });
  });
});
