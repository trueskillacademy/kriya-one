// NAT-TEST1 (REPORT nat-sim-vs-real-gaps §6): "Kriya One Lab", the release build with lab-flavor.json next to the
// shell: its own name, app id, instance, data folder, port and tmux socket, CDP on 127.0.0.1, the --inspect fuse on
// (RunAsNode and NODE_OPTIONS off as in release), the control sidecar in the app. The packagers build it with
// --flavor lab / -Flavor lab; release-no-test-hooks --expect lab is the mirror check. NAT-SEC2's own tests are in
// test/nat-sec2-fuses.test.ts.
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
const labIss = await imp('scripts/windows-lab-iss.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nat-test1-'));
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

/** A binary with Electron 45.7.0's fuse wire as shipped. */
const electron45 = (wires = 1) => Buffer.concat([Buffer.from('\x7fELF....'), ...Array.from({ length: wires }, () => Buffer.concat([fuses.SENTINEL, Buffer.from([1, 9]), Buffer.from('101100011'), Buffer.from('....')]))]);

describe('NAT-TEST1 electron-fuses: the lab flavour', () => {
  test('lab: RunAsNode and NODE_OPTIONS OFF as in release (same backend launch), the --inspect fuse ON', () => {
    const buf = electron45();
    fuses.writeWires(buf, fuses.FLAVOR_FUSES.lab);
    const [w] = fuses.readWires(buf);
    assert.deepEqual(fuses.fuseProblems(w.fuses, 'lab'), []);
    assert.equal(w.fuses.EnableNodeCliInspectArguments, 1);
    assert.deepEqual(fuses.fuseProblems(w.fuses, 'release'), ['EnableNodeCliInspectArguments is ON (release needs OFF)']);
  });

  test('the lab fuse set differs from release only in the --inspect fuse', () => {
    assert.deepEqual(fuses.FLAVOR_FUSES.lab, { ...fuses.FLAVOR_FUSES.release, EnableNodeCliInspectArguments: 1 });
  });
});

describe('NAT-TEST1 desktop/flavor.mjs: the lab profile', () => {
  const fakeApp = (switches: string[]) => {
    const appended: [string, string][] = [];
    return { appended, app: { commandLine: { hasSwitch: (s: string) => switches.includes(s), appendSwitch: (k: string, v: string) => appended.push([k, v]) } } };
  };

  test('lab: its own name, app id, instance, data folder and port forced into the env; CDP on 127.0.0.1', () => {
    const shell = fs.mkdtempSync(path.join(tmp, 'shell-'));
    fs.writeFileSync(path.join(shell, 'lab-flavor.json'), JSON.stringify({ flavor: 'lab', title: 'Kriya One Lab', appUserModelId: 'in.getkriya.one.lab', instance: 'lab', dataDirName: 'KriyaLab', port: 8830, cdpPort: 0, commit: 'abc' }));
    const env: Record<string, string> = { HOME: '/home/u', KRIYA_ONE_NAME: 'assistant', KRIYA_DIR: '/home/u/Kriya', KRIYA_ONE_PORT: '8810' };
    const { app, appended } = fakeApp(['remote-debugging-port']);
    let code: number | null = null;
    const p = flavor.startFlavor({ app, shellDir: shell, env, argv: ['x'], exit: (c: number) => (code = c), log: () => {} });
    assert.equal(code, null, 'the lab may be debugged');
    assert.equal(p.title, 'Kriya One Lab');
    assert.equal(p.appUserModelId, 'in.getkriya.one.lab');
    assert.deepEqual(env, { HOME: '/home/u', KRIYA_ONE_NAME: 'lab', KRIYA_DIR: path.join('/home/u', 'KriyaLab'), KRIYA_ONE_PORT: '8830' }, 'a person\'s assistant instance is never what the lab starts');
    assert.deepEqual(appended, [['remote-debugging-address', '127.0.0.1'], ['remote-debugging-port', '0']]);
  });

  test('a lab profile can never point at the release instance, folder or port', () => {
    const shell = fs.mkdtempSync(path.join(tmp, 'shell-'));
    fs.writeFileSync(path.join(shell, 'lab-flavor.json'), JSON.stringify({ flavor: 'lab', instance: 'whatever-ok', dataDirName: 'Kriya', port: 8810, title: 'Kriya One', appUserModelId: 'in.getkriya.one' }));
    const p = flavor.readFlavor(shell);
    assert.deepEqual([p.dataDirName, p.port, p.title, p.appUserModelId], ['KriyaLab', 8830, 'Kriya One Lab', 'in.getkriya.one.lab']);
    fs.writeFileSync(path.join(shell, 'lab-flavor.json'), JSON.stringify({ flavor: 'lab', instance: 'assistant' }));
    assert.throws(() => flavor.readFlavor(shell), /must not use the release instance/);
    fs.writeFileSync(path.join(shell, 'lab-flavor.json'), JSON.stringify({ flavor: 'release' }));
    assert.throws(() => flavor.readFlavor(shell), /flavor must be "lab"/);
  });

});

describe('NAT-TEST1 release-no-test-hooks --expect lab: the mirror check', () => {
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


  test('the mirror check (--expect lab) fails a release bundle and passes the Lab', () => {
    assert.match(problems(check(macBundle(path.join(tmp, 'mir-rel', 'Kriya One.app')), { expect: 'lab' })), /lab-flavor\.json is missing next to the shell/);
    const r = check(macBundle(path.join(tmp, 'mir-lab', 'Kriya One Lab.app'), { id: 'in.getkriya.one.lab', wires: 'lab', lab: true }), { expect: 'lab' });
    assert.equal(r.ok, true, problems(r));
  });

  test('the release check fails the Lab bundle: lab files, the lab bundle id, the --inspect fuse', () => {
    const r = check(macBundle(path.join(tmp, 'rel-on-lab', 'Kriya One Lab.app'), { id: 'in.getkriya.one.lab', wires: 'lab', lab: true }));
    assert.equal(r.ok, false);
    assert.match(problems(r), /lab-flavor\.json: a lab \/ test file/);
    assert.match(problems(r), /CFBundleIdentifier is in\.getkriya\.one\.lab/);
    assert.match(problems(r), /EnableNodeCliInspectArguments is ON \(release needs OFF\)/);
  });
});

describe('NAT-TEST1 packagers: --flavor lab', () => {
  test('macOS: Kriya One Lab.app (in.getkriya.one.lab), lab launcher defaults, lab-flavor.json + sidecar; release unchanged', () => {
    const run = (flavorName: string) =>
      spawnSync('bash', [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--flavor', flavorName, '--out', path.join(tmp, `mac-${flavorName}`), '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'], { encoding: 'utf8', env: { ...process.env, KRIYA_PACKAGE_OS: 'Linux' } });
    const rel = run('release');
    assert.equal(rel.status, 0, `${rel.stdout}${rel.stderr}`);
    assert.match(rel.stdout, /PASS release/);
    const rc = path.join(tmp, 'mac-release', 'Kriya One.app', 'Contents');
    assert.match(fs.readFileSync(path.join(rc, 'Info.plist'), 'utf8'), /<key>CFBundleIdentifier<\/key>\s*<string>in\.getkriya\.one<\/string>/);
    assert.ok(fs.existsSync(path.join(rc, 'Resources', 'app', 'flavor.mjs')), 'main.mjs imports flavor.mjs: it ships in both');
    assert.ok(!fs.existsSync(path.join(rc, 'Resources', 'app', 'lab-flavor.json')));
    assert.match(fs.readFileSync(path.join(rc, 'Resources', 'kriya-launcher'), 'utf8'), /^NAME="\$\{KRIYA_ONE_NAME:-assistant\}"$/m);
    const lab = run('lab');
    assert.equal(lab.status, 0, `${lab.stdout}${lab.stderr}`);
    assert.match(lab.stdout, /PASS lab/);
    const lc = path.join(tmp, 'mac-lab', 'Kriya One Lab.app', 'Contents');
    const plist = fs.readFileSync(path.join(lc, 'Info.plist'), 'utf8');
    assert.match(plist, /<key>CFBundleIdentifier<\/key>\s*<string>in\.getkriya\.one\.lab<\/string>/);
    assert.match(plist, /<key>CFBundleName<\/key>\s*<string>Kriya One Lab<\/string>/);
    const launcher = fs.readFileSync(path.join(lc, 'Resources', 'kriya-launcher'), 'utf8');
    assert.match(launcher, /^KDIR="\$HOME\/KriyaLab"$/m);
    assert.match(launcher, /^NAME=lab$/m);
    assert.match(launcher, /^PORT="\$\{KRIYA_ONE_PORT:-8830\}"$/m);
    assert.equal(JSON.parse(fs.readFileSync(path.join(lc, 'Resources', 'app', 'lab-flavor.json'), 'utf8')).instance, 'lab');
    assert.ok(fs.existsSync(path.join(lc, 'Resources', 'kriya', 'lab', 'sidecar', 'server.mjs')));
    // the two builds hold the same app code: only the flavour files differ
    const diff = spawnSync('diff', ['-rq', path.join(rc, 'Resources', 'kriya', 'server'), path.join(lc, 'Resources', 'kriya', 'server')], { encoding: 'utf8' });
    assert.equal(diff.stdout, '', 'same server code in release and lab');
    assert.notEqual(run('bogus').status, 0);
  });

  test('Windows: the Lab .iss is made from the release one: own AppId, exe, AUMID, folder; every kriya-native.ps1 call on instance lab', () => {
    const rel = read('deploy', 'one', 'windows', 'kriya-one-native.iss');
    const lab: string = labIss.labIss(rel);
    assert.match(lab, /#define MyAppName "Kriya One Lab"/);
    assert.match(lab, /AppId=\{\{8F6C4B9A-6D3E-4E21-9A2B-13D13A0E1AB0\}/);
    assert.match(lab, /DefaultDirName=\{localappdata\}\\Programs\\Kriya One Lab/);
    assert.doesNotMatch(lab, /KriyaOne\.exe/, 'the uninstaller never taskkills a person\'s KriyaOne.exe');
    assert.match(lab, /taskkill\.exe"; Parameters: "\/F \/T \/IM KriyaOneLab\.exe/);
    assert.equal((lab.match(/AppUserModelID: "in\.getkriya\.one\.lab"/g) ?? []).length, 2);
    const calls = lab.split('\n').filter((l: string) => l.includes('kriya-native.ps1""'));
    assert.equal(calls.length, 5);
    for (const l of calls) assert.ok(l.includes('kriya-native.ps1"" -Name lab -Data ""{%USERPROFILE}\\KriyaLab"" -Port 8830 '), l);
    assert.match(lab, /'" stop -Name lab -Data "' \+ ExpandConstant\('\{%USERPROFILE\}\\KriyaLab'\) \+ '" -Port 8830 -AppRoot "'/);
    assert.throws(() => labIss.labIss(rel.replace('AppId={{8F6C4B9A-6D3E-4E21-9A2B-13D13A0E0001}', 'AppId={{X}')), /expected 1 of/, 'a changed release .iss stops the lab build, not a silent half-lab');
    const ps = read('scripts', 'package-windows-native.ps1');
    assert.match(ps, /\[ValidateSet\('release', 'lab'\)\]/);
    assert.match(ps, /'main\.mjs', 'lib\.mjs', 'flavor\.mjs'/);
    assert.match(ps, /electron-fuses\.mjs'\) write --flavor \$Flavor \$StageShell/);
    assert.match(ps, /release-no-test-hooks\.mjs'\), '--expect', \$Flavor/);
    assert.match(ps, /\$exePath\.no-test-hooks\.json/);
  });
});

describe('NAT-TEST1 real Electron, lab fuses (KRIYA_TEST_ELECTRON_ZIP)', () => {
  const zip = process.env.KRIYA_TEST_ELECTRON_ZIP || '';
  test('the lab fuses: no Electron-as-Node and no NODE_OPTIONS (as in release), --inspect open', (t) => {
    if (!zip || process.platform !== 'linux') return t.skip('set KRIYA_TEST_ELECTRON_ZIP to a pinned electron-v45.7.0-linux-*.zip');
    const probeApp = path.join(tmp, 'probe-app-lab');
    fs.mkdirSync(probeApp, { recursive: true });
    fs.writeFileSync(path.join(probeApp, 'package.json'), '{"name":"p","main":"main.js"}');
    fs.writeFileSync(path.join(probeApp, 'main.js'), "console.log('PROBE inspector=' + (require('node:inspector').url() ? 'open' : 'closed') + ' node_options=' + (globalThis.__p || 'no')); process.exit(0);");
    fs.writeFileSync(path.join(tmp, 'p.cjs'), 'globalThis.__p="yes"');
    const got: Record<string, string> = {};
    for (const f of ['release', 'lab']) {
      const d = path.join(tmp, `e-${f}`);
      assert.equal(spawnSync('unzip', ['-q', '-o', zip, '-d', d]).status, 0);
      fuses.applyFlavor(d, f);
      const asNode = spawnSync(path.join(d, 'electron'), ['-e', 'console.log("RAN_AS_NODE")'], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000 });
      const app = spawnSync(path.join(d, 'electron'), ['--no-sandbox', '--ozone-platform=headless', '--inspect=0', probeApp], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `--require ${path.join(tmp, 'p.cjs')}` }, timeout: 30_000 });
      got[f] = `${/RAN_AS_NODE/.test(asNode.stdout) ? 'node' : 'no-node'} ${(app.stdout.match(/PROBE (.*)/) ?? [])[1]}`;
    }
    assert.deepEqual(got, { release: 'no-node inspector=closed node_options=no', lab: 'no-node inspector=open node_options=no' });
  });
});
