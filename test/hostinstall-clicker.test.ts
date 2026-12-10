import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// A clicker-only computer joins without Node.js (0.4.7 Q1): host/install/install.sh --clicker-only downloads the
// kriya-host binary from Kriya One and runs `kriya-host join … --clicker-only`. Here curl and the binary are fakes:
// the fake binary records the arguments it is run with.

const SCRIPT = path.resolve(import.meta.dirname, '..', 'host', 'install', 'install.sh');

function run(extra: string[]) {
  const dir = tmpDir('kriya-hostinstall-');
  const fakeBin = path.join(dir, 'fakebin');
  fs.mkdirSync(fakeBin);
  const log = path.join(dir, 'calls.log');
  // curl … -o FILE: FILE becomes a kriya-host that logs its arguments.
  fs.writeFileSync(
    path.join(fakeBin, 'curl'),
    `#!/bin/sh\nout=""\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done\nprintf '#!/bin/sh\\necho "$*" >> ${log}\\n' > "$out"\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(fakeBin, 'sleep'), '#!/bin/sh\n', { mode: 0o755 });
  const r = spawnSync('sh', [SCRIPT, '--url', 'https://kriya.example', '--join', 'ABCD-EFGH-JKLM', ...extra], {
    env: { PATH: `${fakeBin}:/usr/bin:/bin`, HOME: dir, KRIYA_HOST_HOME: path.join(dir, '.kriya-host') },
    encoding: 'utf8',
  });
  return { r, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] };
}

test('install.sh --clicker-only: joins as a clicker only, no Node.js involved', () => {
  const { r, calls } = run(['--clicker-only', '--name', 'tv']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls[0], 'join --url https://kriya.example --code ABCD-EFGH-JKLM --no-start --name tv --clicker-only');
  assert.deepEqual(calls.slice(1), ['install-service', 'status']);
  assert.match(r.stdout, /clicker learn/);
  assert.doesNotMatch(r.stderr, /tmux/, 'a clicker-only machine runs no jobs: no tmux note');
});

test('install.sh --clicker: a jobs machine that also reads the presenter', () => {
  const { r, calls } = run(['--clicker']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls[0], 'join --url https://kriya.example --code ABCD-EFGH-JKLM --no-start --clicker');
});

test('install.sh without a clicker option: as before', () => {
  const { r, calls } = run([]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls[0], 'join --url https://kriya.example --code ABCD-EFGH-JKLM --no-start');
  assert.doesNotMatch(r.stdout, /clicker learn/);
});

test('install.ps1 knows -Clicker and -ClickerOnly', () => {
  const ps = fs.readFileSync(path.join(path.dirname(SCRIPT), 'install.ps1'), 'utf8');
  assert.match(ps, /\[switch\]\$ClickerOnly/);
  assert.match(ps, /if \(\$ClickerOnly\) \{ \$a \+= @\('--clicker-only'\) \} elseif \(\$Clicker\) \{ \$a \+= @\('--clicker'\) \}/);
});

// 0.4.8 H2: a second Kriya Host (KRIYA_HOST_HOME) never touches the machine's own: its binary goes to its own folder,
// and the service it installs is its own (the binary refuses another folder's service unless --replace).
test('install.sh with KRIYA_HOST_HOME: the binary in that folder, not ~/.kriya-host', () => {
  const dir = tmpDir('kriya-hostinstall-home-');
  const fakeBin = path.join(dir, 'fakebin');
  fs.mkdirSync(fakeBin);
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(
    path.join(fakeBin, 'curl'),
    `#!/bin/sh\nout=""\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done\nprintf '#!/bin/sh\\necho "$0 $*" >> ${log}\\n' > "$out"\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(fakeBin, 'sleep'), '#!/bin/sh\n', { mode: 0o755 });
  const r = spawnSync('sh', [SCRIPT, '--url', 'https://kriya.example', '--join', 'ABCD-EFGH-JKLM', '--replace'], {
    env: { PATH: `${fakeBin}:/usr/bin:/bin`, HOME: dir, KRIYA_HOST_HOME: '~/.kriya-host-professional' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const bin = path.join(dir, '.kriya-host-professional', 'bin', 'kriya-host');
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), [
    `${bin} join --url https://kriya.example --code ABCD-EFGH-JKLM --no-start`,
    `${bin} install-service --replace`,
    `${bin} status`,
  ]);
  assert.ok(!fs.existsSync(path.join(dir, '.kriya-host')), 'the machine’s own folder is untouched');
});

test('install.sh without --replace: install-service as before', () => {
  const { r, calls } = run([]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls[1], 'install-service');
});

test('install.ps1: its own folder and task with $env:KRIYA_HOST_HOME, never ends KriyaHost, -Replace', () => {
  const ps = fs.readFileSync(path.join(path.dirname(SCRIPT), 'install.ps1'), 'utf8');
  const code = ps.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  assert.match(code, /if \(\$env:KRIYA_HOST_HOME\) \{ \$khome = \$env:KRIYA_HOST_HOME/);
  assert.match(code, /\$dir = Join-Path \$khome 'bin'/);
  assert.match(code, /Test-Path \(Join-Path \$khome 'config\.json'\)/);
  assert.doesNotMatch(code, /schtasks/, 'the binary handles the task (and refuses another folder’s)');
  assert.doesNotMatch(code, /\.kriya-host\\\\(bin|config)/);
  assert.match(code, /\[switch\]\$Replace/);
  assert.match(code, /if \(\$Replace\) \{ & \$exe install-service --replace \} else \{ & \$exe install-service \}/);
});

// WIN8: re-running the Windows one-liner after a partial install (joined, then service install failed) skips join
// when config.json in $khome is already validly joined to the same Kriya URL, instead of burning a join code.
test('install.ps1: idempotent join skips join when config.json already joined to same URL', () => {
  const ps = fs.readFileSync(path.join(path.dirname(SCRIPT), 'install.ps1'), 'utf8');
  const code = ps.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  assert.match(code, /ConvertFrom-Json/);
  assert.match(code, /\$cfg\.url\.TrimEnd\('\/'\) -eq \$Url/);
  assert.match(code, /\$cfg\.key/);
  assert.match(code, /-not \$cfg\.revoked/);
  assert.match(code, /skipJoin\s*=\s*\$true/);
});
