import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { deletion } from '../server/companiondelete.ts';

// Which shell commands Companion's delete check asks about (server/companiondelete.ts), and the hook that asks before each
// one (bin/upa-guard-hook.mjs companion): no answer from Kriya means the command doesn't run.

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upa-companiondelete-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const own = path.join(TMP, 'companion');
const docs = path.join(TMP, 'Documents');
for (const d of [path.join(own, 'tmp'), docs]) fs.mkdirSync(d, { recursive: true });
fs.symlinkSync(docs, path.join(own, 'link'));
const d = (cmd: string, cwd = own, platform: NodeJS.Platform = 'linux') => deletion(cmd, { cwd, own, platform });

test('a command that deletes nothing passes', () => {
  for (const c of ['ls -la', 'python3 make.py > out.csv', 'mv a b', 'cat form.txt', 'grep -r firm .', 'git status && git log', 'echo done', 'mkdir -p x/y', 'cp a.xlsx b.xlsx', 'open -a TextEdit alarm.txt']) assert.equal(d(c), null, c);
});

test('deleting is seen, however it is written', () => {
  for (const c of [
    'rm x', '/bin/rm -rf x', 'sudo rm x', 'cd /a && rm x', 'ls | xargs rm', 'find . -name "*.tmp" -delete', 'find . -exec rm {} +', 'r\\m x', "'rm' x", 'sh -c "rm x"', 'echo $(rm x)', 'true;rm x', 'rmdir x', 'unlink x', 'shred -u x',
    'gio trash x', 'git clean -fd', 'git rm x', 'rsync -a --delete a/ b/', 'truncate -s 0 x', 'mv x /dev/null', 'python3 -c "import os; os.remove(\'x\')"', 'python3 -c "import shutil; shutil.rmtree(\'x\')"', 'python3 - <<E\nfrom pathlib import Path\nPath("x").unlink()\nE',
    'node -e "fs.rmSync(\'x\')"', 'node -e "fs.unlinkSync(\'x\')"', 'perl -e "unlink \'x\'"',
  ]) assert.ok(d(c, docs) && !d(c, docs)!.own, c);
  assert.ok(d('del x', docs, 'win32'));
  assert.ok(d('powershell -c "Remove-Item x"', docs, 'win32'));
  // Companion's shell on a PC without Git Bash is PowerShell.
  for (const c of ['Get-ChildItem *.tmp | Remove-Item', 'gci | % { $_.Delete() }', "[System.IO.File]::Delete('x')", "[IO.Directory]::Delete('x', $true)", 'Re`move-Item x', 'Microsoft.PowerShell.Management\\Remove-Item x', 'Clear-Content x', 'clc x', 'Clear-RecycleBin -Force', 'ri x', 'RM x'])
    assert.ok(d(c, docs, 'win32') && !d(c, docs, 'win32')!.own, c);
  for (const c of ['Get-ChildItem', 'Get-Content form.txt', 'Write-Output deleted', 'Get-Process | Sort-Object CPU', 'Copy-Item a b']) assert.equal(d(c, docs, 'win32'), null, c);
});

test('its own folder needs no question; anything that might be elsewhere does', () => {
  for (const c of ['rm a.txt', 'rm -rf tmp', 'rm -f tmp/*.png b.txt', `rm "${own}/a b.txt"`, 'python3 x.py && rm tmp/x', 'rm link']) assert.equal(d(c)?.own, true, c);
  for (const c of ['rm ../Documents/x', `rm ${docs}/x`, `rm a.txt ${docs}/x`, 'rm link/x', 'rm -r link/', 'rm ~/x', 'rm $HOME/x', 'rm "$X"', 'rm `cat l`', 'cd .. && rm x', 'rm -rf .', `rm -rf ${own}`, 'rm */x', 'find . -delete', 'cat l | xargs rm', 'rm {a,/b}', `sh -c "rm ${docs}/x"`]) assert.equal(d(c)?.own, false, c);
  assert.equal(d('rm x', docs)?.own, false, 'where it runs counts');
  assert.deepEqual(d(`rm -f ${docs}/a.txt "${docs}/b c.txt"`)?.targets, [`${docs}/a.txt`, `${docs}/b c.txt`]);
  assert.equal(d('find . -delete')?.targets, null, 'it can’t be told what goes');
});

test('the hook: refused with Kriya’s words, let through when it may, and refused when Kriya does not answer', async () => {
  let status = 200;
  const got: any[] = [];
  const srv = http.createServer(async (q, r) => {
    let b = '';
    for await (const c of q) b += c;
    got.push([q.url, JSON.parse(b)]);
    r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(status === 200 ? { ok: true } : { error: 'asked the user' }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const api = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const run = (input: string, env: object = { UPA_API: api, UPA_TOKEN: 't' }) =>
    new Promise<string>((ok) => {
      const { UPA_API: _a, UPA_TOKEN: _t, ...clean } = process.env;
      const k = execFile(process.execPath, [path.resolve(import.meta.dirname, '../bin/upa-guard-hook.mjs'), 'companion'], { env: { ...clean, ...env } as NodeJS.ProcessEnv }, (_e, out) => ok(out ? JSON.parse(out).hookSpecificOutput.permissionDecision + ': ' + JSON.parse(out).hookSpecificOutput.permissionDecisionReason : ''));
      k.stdin!.end(input);
    });
  const ev = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: '/w', tool_input: { command: 'rm x' } });
  assert.equal(await run(ev), '');
  assert.deepEqual(got[0], ['/api/agent/companion_command_check', { command: 'rm x', cwd: '/w' }]);
  status = 403;
  assert.equal(await run(ev), 'deny: asked the user');
  srv.closeAllConnections();
  await new Promise((r) => srv.close(r));
  for (const [i, e] of [[ev, undefined], [ev, {}], ['not json', undefined]] as const) assert.match(await run(i, e), /^deny: /, i);
});
