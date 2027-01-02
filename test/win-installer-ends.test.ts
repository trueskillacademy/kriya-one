// The one-line Windows installer never ended (2 Jan 2027, a new Windows 11): Start-Process -Wait waits for Setup AND for
// every process Setup started, and Setup starts Kriya itself, which stays. install-app.ps1 must wait for Setup alone,
// say that it is still working, and get Setup's exit code. Real PowerShell; "Setup" is a Node script that leaves a child.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

const SCRIPT = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'deploy', 'one', 'install-app.ps1'), 'utf8');
const PS = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '';

test('install-app.ps1 never waits for the whole process tree', () => {
  assert.doesNotMatch(SCRIPT, /^(?!\s*#).*Start-Process[^\r\n]*\s-Wait\b/m);
});

test('a first install answers on the port Setup chose, not always on 8810 (another program had it)', { skip: !PS && 'Windows only' }, () => {
  const fn = SCRIPT.match(/^function Read-Port[\s\S]*?^\}/m)?.[0];
  assert.ok(fn, 'the function');
  const dir = tmpDir('win-inst-port-');
  fs.writeFileSync(path.join(dir, 'kriya-one.env'), 'KRIYA_RUNTIME=native\r\nKRIYA_ONE_PORT=8811\r\n');
  fs.writeFileSync(path.join(dir, 'run.ps1'), `Set-StrictMode -Version 2
${fn}
$EnvFile = '${path.join(dir, 'none.env')}'; "A $(Read-Port)"
$EnvFile = '${path.join(dir, 'kriya-one.env')}'; "B $(Read-Port)"`);
  const r = spawnSync(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'run.ps1')], { encoding: 'utf8', timeout: 30_000 });
  assert.match(r.stdout, /A 8810\s+B 8811/, r.stdout + r.stderr);
  const setup = SCRIPT.indexOf('$code = Invoke-Setup');
  assert.ok(SCRIPT.indexOf('$Port = Read-Port', setup) > setup, 'read again once Setup has written it');
});

test('Invoke-Setup ends with Setup, not with the Kriya it started, and gives its exit code', { skip: !PS && 'Windows only' }, () => {
  const fn = SCRIPT.match(/^function Invoke-Setup[\s\S]*?^\}/m)?.[0];
  assert.ok(fn, 'the function');
  const dir = tmpDir('win-inst-ends-');
  const pid = path.join(dir, 'pid');
  const setup = path.join(dir, 'setup.cjs');
  fs.writeFileSync(setup, `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', detached: true });
require('fs').writeFileSync(${JSON.stringify(pid)}, String(c.pid)); setTimeout(() => process.exit(7), 2500);`);
  const ps1 = path.join(dir, 'run.ps1');
  fs.writeFileSync(ps1, `Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
function Step([string]$phase, [string]$text) { Write-Output "STEP $phase $text" | Out-Host }
${fn}
"CODE $(Invoke-Setup '${process.execPath}' @('"${setup}"') 1)"
"CODE $(Invoke-Setup '${path.join(dir, 'none.exe')}' @('x') 1)"
`);
  const t0 = Date.now();
  const r = spawnSync(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1], { encoding: 'utf8', timeout: 40_000 });
  const took = Date.now() - t0;
  try {
    assert.match(r.stdout, /CODE 7\b/, r.stdout + r.stderr);
    assert.match(r.stdout, /STEP install .*still/i, 'it shows that it works');
    assert.match(r.stdout, /CODE could not start: /);
    assert.ok(took < 30_000, `${took} ms`);
    process.kill(Number(fs.readFileSync(pid, 'utf8')), 0); // the program Setup started is still there
  } finally {
    try {
      process.kill(Number(fs.readFileSync(pid, 'utf8')));
    } catch {}
  }
});
