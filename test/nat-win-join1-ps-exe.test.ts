import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// NAT-WIN-JOIN1: install.ps1 downloaded Kriya Host to "$exe.new" (kriya-host.exe.new) and then ran
// `& "$exe.new" version`. Windows PowerShell runs only files whose extension is in PATHEXT; anything else is a
// "document" it hands to the shell ("Cannot run a document in the middle of a pipeline"), so Add machine failed on
// every Windows PC that got Kriya Host from the portal. Every file install.ps1 runs must end in .exe, and the download
// is still checked (SHA-256) before it is ever run, its version checked, then renamed into place (rollback kept).

const PS1 = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'host', 'install', 'install.ps1'), 'utf8');
const code = PS1.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

// $name = Join-Path <dir> '<file>' → { name: file }
const joined = new Map<string, string>();
for (const m of code.matchAll(/\$(\w+)\s*=\s*Join-Path\s+\$\w+\s+'([^']+)'/g)) joined.set(m[1]!, m[2]!);

test('no file name is built by appending to kriya-host.exe ("$exe.new" ran as a document on Windows)', () => {
  assert.doesNotMatch(code, /"\$exe\.new"/);
  assert.doesNotMatch(code, /kriya-host\.exe\.new/);
});

test('every program install.ps1 runs with & is a file ending in .exe', () => {
  const runs = [...code.matchAll(/&\s+(?:"\$(\w+)(\.[^"]*)?"|\$(\w+)|'\$(\w+)')/g)];
  assert.ok(runs.length >= 4, `found ${runs.length} & calls`);
  for (const m of runs) {
    const v = m[1] ?? m[3] ?? m[4]!;
    const suffix = m[2] ?? '';
    const file = joined.get(v);
    assert.ok(file, `& $${v}${suffix}: $${v} is not a Join-Path file name`);
    assert.match(file + suffix, /\.exe$/i, `& $${v}${suffix} runs ${file}${suffix}, which Windows would open as a document`);
  }
});

test('the download goes to kriya-host.new.exe: checksum before the run, version check, rename into place, cleanup', () => {
  const tmp = [...joined].find(([, f]) => f === 'kriya-host.new.exe')?.[0];
  assert.ok(tmp, 'a $<name> = Join-Path $dir kriya-host.new.exe');
  const v = `\\$${tmp}\\b`;
  // both downloads (the install's own, the portal's) land there
  assert.equal([...code.matchAll(new RegExp(`-OutFile ${v}`, 'g'))].length, 2);
  const hash = code.search(new RegExp(`Get-FileHash -Algorithm SHA256 ${v}`));
  const run = code.search(new RegExp(`& ${v} version`));
  const swap = code.search(new RegExp(`Move-Item -Force ${v} \\$exe\\b`));
  assert.ok(hash > 0 && run > hash && swap > run, `hash ${hash} < run ${run} < swap ${swap}`);
  // a failed download, a checksum mismatch or a wrong version removes it
  assert.ok([...code.matchAll(new RegExp(`Remove-Item -Force(?: -ErrorAction SilentlyContinue)? ${v}`, 'g'))].length >= 3);
  // the rollback of a failed update still has the previous kriya-host.exe to put back
  assert.match(code, /Move-Item -Force \$old \$exe/);
  assert.match(code, /rolled back to the previous Kriya Host/);
});

test('an update whose logon task can’t be installed goes back to the previous Kriya Host too, and says so to Kriya One', () => {
  const failed = code.slice(code.search(/install-service --replace/), code.search(/\$exe status/));
  assert.match(failed, /if \(\$CheckToken\)[\s\S]*Restore-Previous[\s\S]*Fail-Update/);
  assert.match(failed, /throw "the logon task was not installed/, 'a first join still stops with the plain reason');
});
