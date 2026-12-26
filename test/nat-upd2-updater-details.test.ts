// NAT-UPD2 · updater and restart details from the 0.5.1 field tests:
//   1. newer() ignored pre-release tags, so 0.5.1-dev.3 was never offered over 0.5.1-dev.2: semver ordering now
//      (0.5.1-dev.2 < 0.5.1-dev.3 < 0.5.1-dev.10 < 0.5.1-rc.1 < 0.5.1), in the server and in the desktop app alike.
//   2. NAT-UPG5: a turn in flight when the new build started was awaited before the loop looked at the build, so
//      "restarting it once it is idle" was never logged: the loop now looks (and says so) first.
//   3. The macOS LaunchAgent had no KRIYA_DIR, so a --data instance's VS Code landed in ~/Kriya/vscode.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ov = await import('../server/oneversion.ts');
const desk = await import(pathToFileURL(path.join(REPO, 'desktop', 'updater.mjs')).href);
const ns = await import(pathToFileURL(path.join(REPO, 'scripts', 'native-start.mjs')).href);

// Each newer than all before it.
const ORDER = ['0.4.19', '0.5.0', 'v0.5.1-alpha', '0.5.1-alpha.1', '0.5.1-alpha.beta', '0.5.1-beta', '0.5.1-dev.2', '0.5.1-dev.3', '0.5.1-dev.10', '0.5.1-rc.1', '0.5.1', '0.5.2-dev.1', '0.5.2', '0.10.0', '1.0.0'];

for (const [name, newer] of [['server/oneversion.ts', ov.newer], ['desktop/updater.mjs', desk.newer]] as const) {
  describe(`NAT-UPD2 ${name} newer(): semver with pre-release ordering`, () => {
    test('a later dev build is offered over an earlier one; a release over its pre-releases', () => {
      assert.equal(newer('0.5.1-dev.3', '0.5.1-dev.2'), true, 'dev.3 over dev.2 (the field case)');
      assert.equal(newer('0.5.1-dev.2', '0.5.1-dev.3'), false);
      assert.equal(newer('0.5.1-dev.10', '0.5.1-dev.9'), true, 'numeric identifiers compare as numbers');
      assert.equal(newer('0.5.1', '0.5.1-rc.1'), true, 'the release over its release candidate');
      assert.equal(newer('0.5.1-rc.1', '0.5.1'), false, 'never a pre-release over its own release');
      assert.equal(newer('0.5.1-dev.1', '0.5.0'), true);
      assert.equal(newer('0.5.1-dev.3', '0.5.1-dev.3'), false, 'the same is not newer');
      assert.equal(newer('v0.5.1', '0.5.1+abc'), false, 'build metadata and a leading v are ignored');
    });

    test('the whole order, pairwise', () => {
      for (let i = 0; i < ORDER.length; i++)
        for (let j = 0; j < ORDER.length; j++) assert.equal(newer(ORDER[i]!, ORDER[j]!), i > j, `${ORDER[i]} vs ${ORDER[j]}`);
    });
  });
}

describe('NAT-UPD2 the CHANGELOG sections between two dev builds', () => {
  test('changesBetween takes the newer pre-release sections', () => {
    const text = '## 0.5.1-dev.3\n- three\n\n## 0.5.1-dev.2\n- two\n\n## 0.5.0\n- zero\n';
    assert.deepEqual(ov.changesBetween(text, '0.5.1-dev.2', '0.5.1-dev.3'), ['## 0.5.1-dev.3', '- three']);
  });
});

describe('NAT-UPD2 NAT-UPG5: the loop says it will restart the session once it is idle, also during a turn in flight', () => {
  test('the loop looks at the build before it waits for the turn that was in flight at start', () => {
    const m = fs.readFileSync(path.join(REPO, 'server', 'master.ts'), 'utf8');
    const loop = m.slice(m.indexOf('async function loop()'), m.indexOf('/** Why the assistant could not start its turn'));
    const firstLook = loop.indexOf('restartForNewBuild(masterSession, config.build, buildLog)');
    const inflight = loop.indexOf('await runTurn(null);');
    assert.ok(firstLook > 0 && inflight > firstLook, `look ${firstLook} before the in-flight turn ${inflight}`);
  });

  test('a session in a turn on the old build: "restarting it once it is idle" is logged, nothing is killed', async () => {
    const { restartForNewBuild } = await import('../server/buildrestart.ts');
    const log: string[] = [];
    let killed = false;
    const s = { read: async () => ({ exists: true, status: 'working' }), isBusy: false, record: { build: 'old', turn: { id: 't1' } }, kill: async () => void (killed = true) };
    assert.equal(await restartForNewBuild(s, 'new', (l) => log.push(l)), 'wait');
    assert.equal(killed, false);
    assert.match(log.join('\n'), /restarting it once it is idle \(NAT-UPG5\)/);
  });
});

describe('NAT-UPD2 the macOS LaunchAgent carries KRIYA_DIR (a --data instance keeps everything there)', () => {
  test('--print-plist keeps an install of its own apart: its Applications, LaunchAgents and tmux folders; a usual install gets none of them', () => {
    const run = (extra: Record<string, string>) => {
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: '/Users/x', ...extra };
      for (const k of ['KRIYA_APPLICATIONS', 'KRIYA_LAUNCH_AGENTS_DIR', 'TMUX_TMPDIR']) if (!(k in extra)) delete env[k];
      const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'native-start.mjs'), '--name', 't2-own', '--port', '19820', '--data', '/Users/x/t2-own', '--print-plist'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const own = run({ KRIYA_APPLICATIONS: '/Users/x/t2/Apps & more', KRIYA_LAUNCH_AGENTS_DIR: '/Users/x/t2/LaunchAgents', TMUX_TMPDIR: '/Users/x/t2/tmux' });
    assert.match(own, /<key>KRIYA_APPLICATIONS<\/key>\n\s*<string>\/Users\/x\/t2\/Apps &amp; more<\/string>/);
    assert.match(own, /<key>KRIYA_LAUNCH_AGENTS_DIR<\/key>\n\s*<string>\/Users\/x\/t2\/LaunchAgents<\/string>/);
    assert.match(own, /<key>TMUX_TMPDIR<\/key>\n\s*<string>\/Users\/x\/t2\/tmux<\/string>/);
    const usual = run({});
    assert.doesNotMatch(usual, /KRIYA_APPLICATIONS|KRIYA_LAUNCH_AGENTS_DIR|TMUX_TMPDIR/);
    // A TMUX_TMPDIR of the user's shell alone changes nothing: the sessions that run now stay found.
    assert.equal(run({ TMUX_TMPDIR: '/Users/x/shell' }), usual);
  });

  test('renderLaunchdPlist sets KRIYA_DIR to the instance’s data folder, as the systemd unit does', () => {
    const opts = { name: 'work', appRoot: '/Applications/Kriya One.app/Contents/Resources/app', instanceDir: '/Volumes/Data/KriyaWork/work', nodeBin: '/opt/homebrew/bin/node', port: 8820, bind: '127.0.0.1', home: '/Users/alice' };
    const plist = ns.renderLaunchdPlist(opts);
    assert.ok(plist.includes('<key>KRIYA_DIR</key>\n    <string>/Volumes/Data/KriyaWork</string>'), plist);
    const unit = ns.renderSystemdUnit({ ...opts, envFile: '/Volumes/Data/KriyaWork/work/kriya-one.env' });
    assert.match(unit, /Environment="?KRIYA_DIR=\/Volumes\/Data\/KriyaWork"?/);
  });
});
