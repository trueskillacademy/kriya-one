// The checksum of a download in what runs on a person's Windows. Windows PowerShell 5.1 started from PowerShell 7 gets the
// other one's module path and may not find Get-FileHash (GitHub's Windows, 2 Jan 2027: the first install stopped there).
// Real Windows PowerShell on Windows, PowerShell 7 elsewhere.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

const root = path.resolve(import.meta.dirname, '..');
const PS =
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), '/usr/bin/pwsh'].find((p) => p && fs.existsSync(p));
// Each script, and its line that uses the checksum: what differs, or can't be read, never goes on.
const SCRIPTS: [string, RegExp][] = [
  ['deploy/one/install-app.ps1', /^ *if \(\(Get-Sum \$part\) -ne \$Want\) \{.*Die .*\}$/m],
  ['deploy/one/install.ps1', /^ *if \(\(Get-Sum \$file\) -ne \$assetSha\) \{ Die .*\}$/m],
  ['deploy/one/kriya-native.ps1', /^ *\$actualHash = Get-Sum \$zipPath\n *if \(\$actualHash -ne \$expectedHash\) \{\n *Die .*\n *\}$/m],
  ['host/install/install.ps1', /^ *\$got = Get-Sum \$new\n *if \(\$got -ne \$Sha256\) \{.*Fail-Update .*\}$/m],
];

describe('the checksum of a download, without Get-FileHash', { skip: !PS && 'no PowerShell' }, () => {
  for (const [file, use] of SCRIPTS) {
    test(file, () => {
      const src = fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
      assert.doesNotMatch(src.replace(/#.*$/gm, ''), /Get-FileHash/);
      assert.match(src, /^\$ErrorActionPreference = 'Stop'$/m);
      const line = src.match(use)?.[0];
      assert.ok(line, 'the check');
      const dir = tmpDir('win-sum-');
      const good = path.join(dir, "the file's [1].bin");
      const bytes = Buffer.from([0, 255, 13, 10, 26, 7]);
      fs.writeFileSync(good, bytes);
      const sum = createHash('sha256').update(bytes).digest('hex');
      // The script's own function and line, with a download that is right, wrong, or not there.
      const run = (f: string, want: string) => {
        fs.writeFileSync(
          path.join(dir, 'run.ps1'),
          `$ErrorActionPreference = 'Stop'\nfunction Get-FileHash { throw 'not found' }\nfunction Die($t) { throw $t }\nfunction Fail-Update($t) { throw $t }
${src.match(/^function Get-Sum\b[\s\S]*?^\}/m)![0]}
$zipName = 'x'; $Version = '1'; $arch = 'x64'\n$part = $file = $zipPath = $new = '${f.replaceAll("'", "''")}'\n$Want = $assetSha = $expectedHash = $Sha256 = '${want}'\n${line}\n'WENT ON'`,
        );
        return spawnSync(PS!, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'run.ps1')], { encoding: 'utf8', timeout: 60_000 });
      };
      const ok = run(good, sum);
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /WENT ON/);
      for (const r of [run(path.join(dir, 'not there'), sum), run(good, 'a'.repeat(64)), run(path.join(dir, 'not there'), '')]) {
        assert.notEqual(r.status, 0);
        assert.doesNotMatch(r.stdout, /WENT ON/);
      }
    });
  }
});
