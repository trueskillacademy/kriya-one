// An update after the web browser was used (2 Jan 2027, Windows 11): its helper outlives Kriya and runs on the app's
// node.exe, so Setup ended with code 5; the previous version was then put back inside what was left (app\app) and Kriya
// did not start any more. Real PowerShell on real processes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

const one = path.resolve(import.meta.dirname, '..', 'deploy', 'one');
const read = (f: string) => fs.readFileSync(path.join(one, f), 'utf8').replaceAll('\r\n', '\n');
const fn = (src: string, name: string) => src.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^\\}`, 'm'))![0];
const PS = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const ps = (args: string[], cwd?: string) => spawnSync(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { encoding: 'utf8', timeout: 40_000, cwd });

/** A stand-in for the helper, run by `node`. */
async function helper(dir: string, name: string, node = process.execPath) {
  const f = path.join(dir, 'web-browser', 'lib', name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, 'console.log(1); setTimeout(() => {}, 60000);');
  const c = spawn(node, [f], { stdio: ['ignore', 'pipe', 'ignore'] });
  const gone = once(c, 'exit');
  await once(c.stdout, 'data');
  return { c, ended: () => Promise.race([gone.then(() => true), new Promise((r) => setTimeout(() => r(false), 1000))]) };
}

describe('the web browser\'s helper and an update', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  test('stop ends this Kriya\'s helper; a pid file that names another program is left alone', async () => {
    const src = read('kriya-native.ps1');
    assert.match(src.slice(src.indexOf("\n    'stop' {"), src.indexOf("\n    'restart' {")), /Stop-KriyaBrowserHelper \$instDir/);
    const dir = tmpDir('win-helper-');
    const state = path.join(dir, 'agent', 'tool-data', 'web-browser');
    fs.mkdirSync(path.join(state, 'browserd'), { recursive: true });
    const [b, g, other] = [await helper(dir, 'browserd.mjs'), await helper(dir, 'guard.mjs'), await helper(dir, 'other.mjs')];
    const run = (guard: number) => {
      fs.writeFileSync(path.join(state, 'browserd', 'browserd.json'), JSON.stringify({ pid: b.c.pid }));
      fs.writeFileSync(path.join(state, 'guard.pid'), String(guard));
      fs.writeFileSync(path.join(dir, 'run.ps1'), `function Write-KriyaNativeLog($t) {}\n${fn(src, 'Get-KriyaCommandLine')}\n${fn(src, 'Stop-KriyaBrowserHelper')}\nStop-KriyaBrowserHelper '${dir}'`);
      return ps(['-File', path.join(dir, 'run.ps1')]);
    };
    try {
      run(other.c.pid!);
      assert.equal(await b.ended(), true, 'browserd');
      assert.equal(await other.ended(), false, 'not ours');
      run(g.c.pid!);
      assert.equal(await g.ended(), true, 'guard');
    } finally {
      for (const x of [b, g, other]) x.c.kill();
    }
  });

  test('Setup itself ends the helper an older Kriya left on its node.exe, and no other node', async () => {
    const iss = read('windows/kriya-one-native.iss');
    const line = iss.match(/'-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "([\s\S]*?)"',\n/)?.[1];
    assert.ok(line, 'the command');
    const app = path.join(tmpDir('win-setup-'), "O'Brien");
    const node = path.join(app, 'runtime', 'node', 'node.exe');
    fs.mkdirSync(path.dirname(node), { recursive: true });
    fs.copyFileSync(process.execPath, node);
    const cmd = line.replaceAll("''", "'"); // Inno Setup's Pascal: '' is one quote
    assert.match(iss.slice(iss.indexOf(line) + line.length), /^"',\n\s*ExpandConstant\('\{app\}\\runtime\\node'\)/, 'where it runs');
    // The folder's two names, where it has two (GitHub's temporary folder: RUNNER~1): Setup may have one, the process the other.
    const long = fs.realpathSync.native(node);
    for (const [runs, setup] of [[node, node], [node, long], [long, node]]) {
      const [ours, theirs] = [await helper(app, 'browserd.mjs', runs), await helper(app, 'browserd.mjs')];
      try {
        const r = ps(['-Command', cmd], path.dirname(setup));
        if (!(await ours.ended())) assert.fail(`${runs} still runs; Setup's folder ${setup}\n${r.stdout}${r.stderr}\n${ps(['-Command', `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Format-List ProcessId, ExecutablePath, CommandLine`]).stdout}`);
        assert.equal(await theirs.ended(), false);
      } finally {
        ours.c.kill();
        theirs.c.kill();
      }
    }
  });

  test('the previous version goes back into its folder although a file there is in use', async () => {
    const app = tmpDir('win-back-');
    const keep = `${app}.rollback`;
    for (const d of [app, keep]) {
      fs.mkdirSync(path.join(d, 'app', 'tools'), { recursive: true });
      fs.writeFileSync(path.join(d, 'app', 'BUILD_ID'), d === app ? 'new' : 'old');
    }
    fs.copyFileSync(process.execPath, path.join(app, 'app', 'tools', 'busy.exe'));
    const busy = await helper(app, 'browserd.mjs', path.join(app, 'app', 'tools', 'busy.exe'));
    try {
      fs.writeFileSync(path.join(app, 'run.ps1'), `$ErrorActionPreference = 'Stop'\n$AppDir = '${app}'; $Keep = '${keep}'; $Parts = @('app')\n${fn(read('install-app.ps1'), 'Get-Sum')}\n${fn(read('install-app.ps1'), 'Put-Back')}\nPut-Back`);
      const r = ps(['-File', path.join(app, 'run.ps1')]);
      assert.equal(fs.readFileSync(path.join(app, 'app', 'BUILD_ID'), 'utf8'), 'old', r.stderr);
      assert.equal(fs.existsSync(path.join(app, 'app', 'app')), false);
      assert.equal(fs.existsSync(keep), false);
    } finally {
      busy.c.kill();
      await busy.ended();
    }
  });

  // GitHub's Windows, 2 Jan 2027: app\\LICENSE open in another program ended the roll back there and then.
  test('a file another program has open stops only itself', async () => {
    const app = tmpDir('win-held-');
    const keep = `${app}.previous`;
    for (const d of [app, keep]) {
      fs.mkdirSync(path.join(d, 'app'), { recursive: true });
      fs.writeFileSync(path.join(d, 'app', 'LICENSE'), 'the same');
      fs.writeFileSync(path.join(d, 'app', 'VERSION'), d === app ? 'new' : 'old');
    }
    const held = path.join(app, 'app', 'LICENSE');
    const hold = spawn(PS, ['-NoProfile', '-NonInteractive', '-Command', `$s = [IO.File]::Open('${held}', 'Open', 'Read', 'Read'); 'held'; Start-Sleep 60`], { stdio: ['ignore', 'pipe', 'ignore'] });
    const gone = once(hold, 'exit');
    await once(hold.stdout, 'data');
    try {
      fs.writeFileSync(path.join(app, 'run.ps1'), `$ErrorActionPreference = 'Stop'\n$AppDir = '${app}'; $Keep = '${keep}'; $Parts = @('app')\n${fn(read('install-app.ps1'), 'Get-Sum')}\n${fn(read('install-app.ps1'), 'Put-Back')}\nPut-Back`);
      const r = ps(['-File', path.join(app, 'run.ps1')]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(fs.readFileSync(path.join(app, 'app', 'VERSION'), 'utf8'), 'old');
      assert.equal(fs.existsSync(keep), false, `not put back: ${r.stdout}${r.stderr}`);
    } finally {
      hold.kill();
      await gone;
    }
  });
});
