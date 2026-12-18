// NAT-D1: after `apt remove kriya-one` the per-user unit ~/.config/systemd/user/kriya-one-<name>.service stayed enabled;
// at the next login it failed with 203/EXEC (its node under /opt was gone) and restarted every 3 s forever. Now:
// the unit is skipped (not failed) when its app is gone and has a start limit; kriya-native.sh start refreshes a unit an
// older 0.5.x wrote; the .deb's prerm/postrm stop and disable the package's units for every user (data stays).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
// @ts-expect-error: a plain .mjs module, no types
const { renderSystemdUnit } = await import('../scripts/native-start.mjs');

const base = { name: 'assistant', instanceDir: '/home/me/Kriya/assistant', port: 8810, bind: '127.0.0.1', nodeVersion: '24.24.0' };

function section(unit: string, name: string): string {
  const m = unit.match(new RegExp(`^\\[${name}\\]\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'm'));
  return m ? m[1] : '';
}

test('renderSystemdUnit: skipped when its node or app is gone, and a start limit that RestartSec=3 can reach', () => {
  const unit = renderSystemdUnit({ ...base, appRoot: '/opt/kriya-one/resources/kriya', nodeBin: '/opt/kriya-one/resources/node/bin/node' });
  const u = section(unit, 'Unit');
  assert.match(u, /^ConditionPathExists=\/opt\/kriya-one\/resources\/node\/bin\/node$/m);
  assert.match(u, /^ConditionPathExists=\/opt\/kriya-one\/resources\/kriya\/server\/main\.ts$/m);
  const iv = Number(u.match(/^StartLimitIntervalSec=(\d+)$/m)?.[1]);
  const burst = Number(u.match(/^StartLimitBurst=(\d+)$/m)?.[1]);
  const rs = Number(unit.match(/^RestartSec=(\d+)$/m)?.[1]);
  assert.ok(burst >= 2 && iv > 0 && burst * rs < iv, `burst ${burst} × RestartSec ${rs} must fit in ${iv}s`);
  assert.doesNotMatch(section(unit, 'Service'), /StartLimit|ConditionPathExists/);
  // A path with a space or a % (a specifier in systemd) is taken literally.
  const odd = renderSystemdUnit({ ...base, appRoot: '/home/me/My Apps/100%/kriya', nodeBin: '/home/me/My Apps/100%/node/bin/node' });
  assert.match(odd, /^ConditionPathExists=\/home\/me\/My Apps\/100%%\/node\/bin\/node$/m);
  assert.match(odd, /^ConditionPathExists=\/home\/me\/My Apps\/100%%\/kriya\/server\/main\.ts$/m);
});

/** A stub systemctl that logs its arguments; `is-enabled` answers $STUB_ENABLED (default: not enabled). */
function stubBin(d: string): { bin: string; log: string } {
  const bin = path.join(d, 'bin');
  const log = path.join(d, 'calls.log');
  fs.mkdirSync(bin, { recursive: true });
  const sh = (n: string, body: string) => fs.writeFileSync(path.join(bin, n), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  sh('systemctl', `echo "systemctl $*" >>"${log}"\ncase " $* " in *" is-enabled "*) [ "\${STUB_ENABLED:-0}" = 1 ] ;; *) exit 0 ;; esac`);
  sh('runuser', `echo "runuser $*" >>"${log}"\nexit 0`);
  sh('curl', 'exit 0'); // kriya-native.sh's /healthz wait: the (stub) unit "answers"
  sh('timeout', 'shift; exec "$@"'); // scripts/deb-user-units.sh runs `timeout 30 systemctl …`; macOS has no timeout
  return { bin, log };
}

test('kriya-native.sh start: a unit an older 0.5.x wrote gets the new lines, is enabled again, its start limit reset', () => {
  // NAT-TESTSAFE1: a t2-* name (kriya-native.sh refuses "assistant" under node:test); systemctl is a stub here.
  const d = tmpDir('kriya-d1-start-');
  const { bin, log } = stubBin(d);
  const kdir = path.join(d, 'Kriya');
  const inst = path.join(kdir, 't2-d1');
  fs.mkdirSync(inst, { recursive: true });
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), `KRIYA_APP_ROOT=${REPO}\nKRIYA_ONE_NAME=t2-d1\nKRIYA_ONE_PORT=18999\nKRIYA_ONE_BIND=127.0.0.1\n`);
  const xdg = path.join(d, 'xdg');
  const uf = path.join(xdg, 'systemd', 'user', 'kriya-one-t2-d1.service');
  fs.mkdirSync(path.dirname(uf), { recursive: true });
  const old = '[Unit]\nDescription=Kriya One Native (t2-d1)\n\n[Service]\nExecStart=/old/node /old/server/main.ts\nRestart=on-failure\nRestartSec=3\n\n[Install]\nWantedBy=default.target\n';
  fs.writeFileSync(uf, old);
  // NAT-TESTSAFE2: the Linux path of kriya-native.sh wherever this runs (it is the systemd unit under test, with a stub
  // systemctl), and a KRIYA_LAUNCH_AGENTS_DIR of its own so a Mac `npm test` is never refused nor near ~/Library/LaunchAgents.
  const env = { ...process.env, PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: d, XDG_CONFIG_HOME: xdg, KRIYA_NO_NODE_DOWNLOAD: '1', KRIYA_NODE_BIN: process.execPath, KRIYA_NATIVE_OS: 'Linux', KRIYA_LAUNCH_AGENTS_DIR: path.join(d, 'LaunchAgents') };
  const run = () => spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'start', '--name', 't2-d1', '--data', kdir, '--app-root', REPO], { env, encoding: 'utf8' });
  const r = run();
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const now = fs.readFileSync(uf, 'utf8');
  assert.match(now, /^StartLimitBurst=\d+$/m);
  assert.match(now, new RegExp(`^ConditionPathExists=${process.execPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.match(now, /^Environment=UPA_PORT=18999$/m);
  const calls = fs.readFileSync(log, 'utf8');
  assert.match(calls, /systemctl --user daemon-reload/);
  assert.match(calls, /systemctl --user enable kriya-one-t2-d1\.service/);
  assert.match(calls, /systemctl --user reset-failed kriya-one-t2-d1\.service/);
  assert.match(calls, /systemctl --user start kriya-one-t2-d1\.service/);
  // A current unit is left as it is (no rewrite, no reload) and an enabled one is not enabled again.
  fs.writeFileSync(log, '');
  fs.writeFileSync(uf, `${now}# mine\n`);
  const r2 = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'start', '--name', 't2-d1', '--data', kdir, '--app-root', REPO], { env: { ...env, STUB_ENABLED: '1' }, encoding: 'utf8' });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(fs.readFileSync(uf, 'utf8'), `${now}# mine\n`);
  const calls2 = fs.readFileSync(log, 'utf8');
  assert.doesNotMatch(calls2, /daemon-reload|--user enable/);
  assert.match(calls2, /systemctl --user start kriya-one-t2-d1\.service/);
});

test('deb maintainer scripts: every user\'s unit of the package stopped and disabled; others, unit files and data left', () => {
  const d = tmpDir('kriya-d1-deb-');
  const { bin, log } = stubBin(d);
  const run = path.join(d, 'run-user');
  const app = '/opt/kriya-one';
  const user = (n: string, uid: number, root: string, running: boolean) => {
    const home = path.join(d, 'home', n);
    const ud = path.join(home, '.config', 'systemd', 'user');
    fs.mkdirSync(path.join(ud, 'default.target.wants'), { recursive: true });
    fs.mkdirSync(path.join(home, 'Kriya', 'assistant'), { recursive: true });
    fs.writeFileSync(path.join(home, 'Kriya', 'assistant', 'kriya-one.env'), 'x\n');
    fs.writeFileSync(path.join(ud, 'kriya-one-assistant.service'), `[Service]\nEnvironment=KRIYA_APP_ROOT=${root}/resources/kriya\nExecStart=${root}/resources/node/bin/node ${root}/resources/kriya/server/main.ts\n`);
    fs.symlinkSync(path.join(ud, 'kriya-one-assistant.service'), path.join(ud, 'default.target.wants', 'kriya-one-assistant.service'));
    if (running) fs.mkdirSync(path.join(run, String(uid), 'systemd'), { recursive: true });
    return { home, ud, line: `${n}:x:${uid}:${uid}::${home}:/bin/bash` };
  };
  const alice = user('alice', 1001, app, true); // logged in: her systemd stops and disables it
  const bob = user('bob', 1002, app, false); // not logged in: the wants link goes
  const carol = user('carol', 1003, path.join(d, 'home', 'carol', 'Kriya', 'app', '0.5.0'), true); // one-line installer
  const passwd = path.join(d, 'passwd');
  fs.writeFileSync(passwd, ['root:x:0:0::/nonexistent:/bin/sh', alice.line, bob.line, carol.line, 'odd:x:1004:1004::/:/bin/false', ''].join('\n'));
  const lib = path.join(REPO, 'scripts', 'deb-user-units.sh');
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, KRIYA_DEB_PASSWD: passwd, KRIYA_DEB_RUN_USER: run };
  const r = spawnSync('sh', ['-c', `set -e; . "${lib}"; kriya_deb_user_units`], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const calls = fs.readFileSync(log, 'utf8');
  assert.match(calls, /^systemctl --user -M alice@ disable --now kriya-one-assistant\.service$/m);
  assert.doesNotMatch(calls, /bob|carol/);
  const wants = (u: { ud: string }) => fs.existsSync(path.join(u.ud, 'default.target.wants', 'kriya-one-assistant.service'));
  assert.equal(wants(alice), false);
  assert.equal(wants(bob), false);
  assert.equal(wants(carol), true);
  for (const u of [alice, bob, carol]) {
    assert.ok(fs.existsSync(path.join(u.ud, 'kriya-one-assistant.service')));
    assert.ok(fs.existsSync(path.join(u.home, 'Kriya', 'assistant', 'kriya-one.env')));
  }
  assert.match(r.stderr, /alice/);
  // When `systemctl -M` can't reach her manager, runuser does it as her.
  fs.writeFileSync(log, '');
  fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\necho "systemctl $*" >>"${log}"\ncase " $* " in *" -M "*) exit 1 ;; esac\nexit 0\n`, { mode: 0o755 });
  fs.symlinkSync(path.join(alice.ud, 'kriya-one-assistant.service'), path.join(alice.ud, 'default.target.wants', 'kriya-one-assistant.service'));
  const r2 = spawnSync('sh', ['-c', `. "${lib}"; kriya_deb_user_units`], { env, encoding: 'utf8' });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(fs.readFileSync(log, 'utf8'), new RegExp(`^runuser -u alice -- env XDG_RUNTIME_DIR=${run}/1001 systemctl --user disable --now kriya-one-assistant\\.service$`, 'm'));
  assert.equal(wants(alice), false);
});

test('package-linux-native.sh: the .deb\'s prerm (remove) and postrm (purge) run kriya_deb_user_units; the scripts parse', () => {
  const src = fs.readFileSync(path.join(REPO, 'scripts', 'package-linux-native.sh'), 'utf8');
  assert.match(src, /scripts\/deb-user-units\.sh/);
  assert.match(src, /DEBIAN\/prerm/);
  assert.match(src, /chmod 0755 "\$stage\/DEBIAN\/postinst" "\$stage\/DEBIAN\/prerm" "\$stage\/DEBIAN\/postrm"/);
  const fn = src.match(/^write_deb_maintainer_scripts\(\) \{[\s\S]*?\n {2}chmod 0755 [^\n]*\n\}$/m)?.[0];
  assert.ok(fn, 'write_deb_maintainer_scripts()');
  const d = tmpDir('kriya-d1-pkg-');
  fs.mkdirSync(path.join(d, 'DEBIAN'));
  const r = spawnSync('bash', ['-c', `set -euo pipefail; REPO="$1"; ${fn}\nwrite_deb_maintainer_scripts "$2"`, 'x', REPO, d], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  for (const s of ['prerm', 'postrm']) {
    const body = fs.readFileSync(path.join(d, 'DEBIAN', s), 'utf8');
    assert.match(body, /^#!\/bin\/sh\n/);
    assert.match(body, /^kriya_deb_user_units\(\) \{/m);
    assert.equal(spawnSync('sh', ['-n', path.join(d, 'DEBIAN', s)]).status, 0, `${s} parses`);
  }
  assert.match(fs.readFileSync(path.join(d, 'DEBIAN', 'prerm'), 'utf8'), /if \[ "\$1" = remove \]; then\n {2}kriya_deb_user_units \|\| true/);
  assert.match(fs.readFileSync(path.join(d, 'DEBIAN', 'postrm'), 'utf8'), /if \[ "\$1" = purge \]; then\n {2}kriya_deb_user_units \|\| true/);
  // prerm on upgrade leaves the units alone (the new version runs from the same /opt).
  const stub = stubBin(d);
  const r2 = spawnSync('sh', [path.join(d, 'DEBIAN', 'prerm'), 'upgrade', '0.5.1'], { env: { ...process.env, PATH: `${stub.bin}:/usr/bin:/bin`, KRIYA_DEB_PASSWD: '/nonexistent' }, encoding: 'utf8' });
  assert.equal(r2.status, 0, r2.stderr);
});
