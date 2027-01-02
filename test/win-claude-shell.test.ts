import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// A Windows PC without Git for Windows (a new one): Claude Code has only its PowerShell tool there, and runs the hooks
// in PowerShell; with Git Bash it has both, and runs them in Git Bash. Kriya must work with either.
const root = tmpDir('kriya-winshell-');
process.env.HOSTS_ROOT = root;
fs.mkdirSync(path.join(root, '_launchpad'), { recursive: true });
const pc = (id: string, os: string, home: string, exe: string) => ({
  id, label: id, owner: 'u1', users: [], keyHash: 'sha256:x', createdAt: '2027-01-01T10:00:00.000Z', revokedAt: null, sudo: false,
  info: { version: '0.5.15', hostname: id, os, arch: 'amd64', user: 'a', home, exe, root: home, stateRoot: '', url: 'https://kriya.example/' },
  caps: { jobs: ['claude', 'task'] }, lastSeen: null,
  guard: { allowAll: false, rw: [], ro: [], blocked: [], network: 'full', unguarded: false, updatedAt: '2027-01-01T10:00:00.000Z' },
});
fs.writeFileSync(path.join(root, '_launchpad', 'host-machines.json'), JSON.stringify({ machines: [
  pc('winbox', 'windows', 'C:\\Users\\Ana B', 'C:\\Users\\Ana B\\.kriya-host\\bin\\kriya-host.exe'),
  pc('linbox', 'linux', '/home/a', '/home/a/.kriya-host/bin/kriya-host'),
], codes: [] }));
const hw = await import('../server/hosts/hostworkers.ts');
const { winHookWord } = await import('../server/claudecode.ts');
const session = await import('../server/session.ts');
const ts = await import('../server/toolset.ts');
const worker = (machine: string, more: object = {}): any => ({ id: 'w1', agent: 'a1', name: 'n', task: 't', approach: '', verification: '', folder: '/x', extraDirs: [], model: 'haiku', effort: 'low', allow: [], status: 'working', progress: [], pending: [], machine, token: 't', createdAt: '', ...more });

test('a host worker on Windows may use PowerShell as well as Bash; elsewhere nothing changes', () => {
  const win = hw.settingsFor(worker('winbox')).permissions;
  assert.ok(win.allow.includes('Bash') && win.allow.includes('PowerShell'), win.allow.join());
  const lin = hw.settingsFor(worker('linbox')).permissions;
  assert.ok(lin.allow.includes('Bash') && !lin.allow.includes('PowerShell'));
  assert.ok(!lin.deny.some((d: string) => /PowerShell|runas/i.test(d)));
  // A shell-only worker too: the tool has to be given and allowed.
  const shell = worker('winbox', { toolset: 'shell' });
  assert.deepEqual(hw.settingsFor(shell).permissions.allow.slice(0, 2), ['Bash', 'PowerShell']);
  const args = hw.claudeArgs(shell, 'C:\\x', false);
  assert.match(args[args.indexOf('--tools') + 1]!, /^Bash,PowerShell,/);
});

test('without the admin approval a Windows worker may not ask for admin rights, from either shell', () => {
  const deny = hw.settingsFor(worker('winbox')).permissions.deny;
  for (const r of ['PowerShell(sudo:*)', 'PowerShell(runas:*)', 'PowerShell(*-Verb*RunAs*)', 'Bash(sudo:*)', 'Bash(runas:*)', 'Bash(*-Verb*RunAs*)']) assert.ok(deny.includes(r), r);
  const asked = hw.settingsFor(worker('winbox', { allow: ['sudo'] })).permissions.deny;
  assert.ok(!asked.some((d: string) => /sudo|runas/i.test(d)));
});

test('the hook of a Windows host worker is one word that both shells run', () => {
  const s = hw.settingsFor(worker('winbox'));
  const cmd = s.hooks.Stop[0]!.hooks[0]!.command;
  assert.equal(cmd, "C:/Users/Ana' 'B/.kriya-host/bin/kriya-host.exe hook stop");
  assert.equal(s.statusLine.command, "C:/Users/Ana' 'B/.kriya-host/bin/kriya-host.exe hook statusline");
});

test('winHookWord', () => {
  assert.equal(winHookWord('C:\\a\\node.exe'), 'C:/a/node.exe');
  assert.equal(winHookWord("C:\\O'Neil (x) & $y\\n.exe"), `C:/O"'"Neil' ('x') & $'y/n.exe`);
  // PowerShell takes the typographic apostrophes for quotes too: inside '…' one would end the word.
  assert.equal(winHookWord('C:\\Jane’s PC\\n.exe'), `C:/Jane"’"s' 'PC/n.exe`);
});

test('Kriya’s own chat on Windows: PowerShell wherever Bash is allowed', () => {
  const spec: any = { mcpServers: {}, allowTools: [] };
  assert.ok(session.claudeAllow(spec, 'win32').includes('PowerShell'));
  assert.ok(!session.claudeAllow(spec, 'linux').includes('PowerShell'));
  assert.ok(!session.claudeAllow({ ...spec, builtinAllow: ['Read'] }, 'win32').includes('PowerShell'), 'no shell, no PowerShell');
  const slim = { ...spec, toolset: ts.resolveToolset('shell-web', 'claude', true) };
  assert.deepEqual(session.claudeAllow(slim, 'win32').slice(0, 2), ['Bash', 'PowerShell']);
});

test('a session that may not use Bash may not use PowerShell either (Live review, the meeting coach, untrusted reading)', () => {
  const deny = session.claudeDeny({ deny: ['Bash', 'WebFetch', 'Bash(git push:*)'] } as any, 'win32');
  for (const r of ['Bash', 'PowerShell', 'WebFetch', 'Bash(git push:*)', 'PowerShell(git push:*)']) assert.ok(deny.includes(r), r);
  assert.ok(!session.claudeDeny({ deny: ['Bash'] } as any, 'linux').includes('PowerShell'));
  assert.ok(!session.claudeDeny({} as any, 'win32').includes('PowerShell'), 'a session with a shell keeps it');
});

describe('for real, on Windows', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const shells: [string, string, string[]][] = [
    ['PowerShell', 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command']],
    ['Git Bash', session.detectWindowsBash() ?? '', ['-c']],
  ];
  for (const [name, exe, args] of shells)
    test(`Kriya's Stop hook and status line run in ${name}`, { skip: !exe && 'not on this PC' }, () => {
      const dir = path.join(tmpDir('hook-'), "Ana O'Neil (ö) & $x");
      fs.mkdirSync(dir, { recursive: true });
      const hook = path.join(dir, 'upa-hook.mjs');
      fs.copyFileSync(path.join(import.meta.dirname, '..', 'bin', 'upa-hook.mjs'), hook);
      const run = (kind: string, input: string) => spawnSync(exe, [...args, session.formatHookCommand(process.execPath, hook, [kind])], { input, encoding: 'utf8', env: { ...process.env, UPA_STATE: dir, UPA_LABEL: 'me' } });
      const r = run('stop', '{"session_id":"s1"}');
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'stop.json'), 'utf8').replace(/^\uFEFF/, '')), { session_id: 's1' });
      assert.match(run('statusline', '{"model":{"display_name":"Haiku"}}').stdout, /^me · Haiku/);
    });
});

// 2 Jan 2027: the chat of a new install stood still at "Adding a new directory": Claude Code looks a folder up as
// C:/Users/… in .claude.json, and Kriya had noted C:\Users\….
test('a folder is noted as trusted the way Claude Code on Windows spells it', async () => {
  const { claudeFolderName, seedClaudeOnboarding } = await import('../server/claudeseed.ts');
  assert.equal(claudeFolderName('C:\\Users\\Ann B\\Kriya', 'win32'), 'C:/Users/Ann B/Kriya');
  assert.equal(claudeFolderName('/home/ann/a\\b', 'linux'), '/home/ann/a\\b');
  const dir = tmpDir('claude-seed-');
  const { file } = seedClaudeOnboarding([dir], { configDir: dir });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).projects[claudeFolderName(dir)]?.hasTrustDialogAccepted, true);
});
