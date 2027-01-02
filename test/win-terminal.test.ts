import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { winGuardBin } from '../server/nativeguard.ts';
import { DirectSessionHost, noPtyMessage, ptyCommand, TermScreen } from '../server/sessionhost.ts';

// The chat with Claude Code on Windows: the direct host's terminal is `kriya-win-guard.exe pty` (ConPTY), which is what
// script(1) is elsewhere. The tests with a real terminal run on Windows with a built helper (KRIYA_WIN_GUARD_BIN, or
// host-dist\kriya-win-guard.exe), as .github/workflows/build-windows-native.yml has it.

const GUARD = 'C:\\Kriya One\\bin\\kriya-win-guard.exe';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => Promise<boolean> | boolean, ms = 15_000) => {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) if (await f()) return true;
  return false;
};

test('ptyCommand on Windows: the program as it is, behind the helper’s pty mode, 200x50', () => {
  const env = { A: '1' };
  const p = ptyCommand(['C:\\x y\\claude.exe', '--append-system-prompt', 'say "hi"\nplease'], env, 'win32', (b) => (b === 'kriya-win-guard' ? GUARD : null))!;
  assert.equal(p.file, GUARD);
  assert.deepEqual(p.args, ['pty', '--cols', '200', '--rows', '50', '--', 'C:\\x y\\claude.exe', '--append-system-prompt', 'say "hi"\nplease']);
  assert.deepEqual(p.env, env);
  assert.equal(ptyCommand(['claude.exe'], {}, 'win32', () => null), null);
});

test('without the helper the chat says what is wrong on Windows: no tmux, no script', async () => {
  assert.doesNotMatch(noPtyMessage('win32'), /tmux|script/);
  assert.match(noPtyMessage('win32'), /kriya-win-guard\.exe.*[Rr]einstall Kriya One/s);
  assert.match(noPtyMessage('linux'), /tmux/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'winterm-none-'));
  const host = new DirectSessionHost({ platform: 'win32', findBin: () => null });
  try {
    await host.startDirect('none', { file: process.execPath, args: [], cwd: dir, env: {}, tty: true });
    assert.equal(await host.capturePane('none'), noPtyMessage('win32'));
    assert.equal(await host.hasSession('none'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('TermScreen with what a pseudo-console writes', () => {
  test('a row is counted from the top of the screen, also after an erase further up', () => {
    const t = new TermScreen(20, 4);
    t.write('1\r\n2\r\n3\r\n4\r\n5\r\n6'); // 1 and 2 scrolled away
    t.write('\x1b[2;1H\x1b[J'); // the screen is 3 4 5 6: from 4 on, erased
    assert.equal(t.text(9), '1\n2\n3');
    t.write('\x1b[3;1Hfive\x1b[1;1Hthree');
    assert.equal(t.text(9), '1\n2\nthree\n\nfive');
  });
  test('erase characters, go to a row, delete and insert', () => {
    const t = new TermScreen(20, 4);
    t.write('abcdef\x1b[3G\x1b[2X');
    assert.equal(t.text(1), 'ab  ef');
    t.write('\x1b[2P');
    assert.equal(t.text(1), 'abef');
    t.write('\x1b[2@');
    assert.equal(t.text(1), 'ab  ef');
    t.write('\x1b[3dx');
    assert.equal(t.text(3), 'ab  ef\n\n  x');
    t.write('\x1b[2;1H\x1b[L1\x1b[3;1H2');
    assert.equal(t.text(9), 'ab  ef\n1\n2\n  x');
    t.write('\x1b[2;1H\x1b[2M');
    assert.equal(t.text(9), 'ab  ef\n  x');
  });
});

const helper = process.platform === 'win32' ? winGuardBin() : '';
describe('a real pseudo-console', { skip: !helper && 'Windows with a built kriya-win-guard.exe only' }, () => {
  // Claude Code's stand-in: raw keys, bracketed paste, a child of its own.
  const PROGRAM = `
    const { spawn } = require('node:child_process');
    if (!process.stdin.isTTY || !process.stdout.isTTY) { console.log('no terminal'); process.exit(1); }
    const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    process.stdin.setRawMode(true);
    process.stdout.write('\\x1b[?2004h');
    console.log('TTY ' + process.stdout.columns + 'x' + process.stdout.rows + ' pids ' + process.pid + ' ' + kid.pid + ' .');
    process.stdin.on('data', (d) => { console.log('got ' + JSON.stringify(String(d))); if (String(d) === 'x') process.exit(5); });`;
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const open = async (name: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'winterm é '));
    const js = path.join(dir, 'program.cjs');
    fs.writeFileSync(js, PROGRAM);
    const host = new DirectSessionHost();
    await host.startDirect(name, { file: process.execPath, args: [js], cwd: dir, env: {}, tty: true, exitFile: path.join(dir, 'exit') });
    assert.ok(await until(async () => /pids \d+ \d+ \./.test(await host.capturePane(name))), await host.capturePane(name));
    const s = await host.capturePane(name);
    const pids = /pids (\d+) (\d+)/.exec(s)!.slice(1).map(Number);
    const close = async () => {
      await host.killAll();
      await until(() => !pids.some(alive), 3000);
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    };
    return { dir, host, pids, close, saw: (re: RegExp) => until(async () => re.test(await host.capturePane(name))), screen: () => host.capturePane(name) };
  };

  test('keys, a paste of two lines and Enter reach the program; its exit code comes back; nothing stays', async () => {
    const s = await open('win-keys');
    try {
      assert.match(await s.screen(), /TTY 200x50/);
      await s.host.sendKeys('win-keys', 'Escape');
      assert.ok(await s.saw(/got "\\u001b"/), await s.screen());
      await s.host.sendKeys('win-keys', 'C-c');
      assert.ok(await s.saw(/got "\\u0003"/), await s.screen());
      await s.host.pasteAndSubmit('win-keys', 'größe 你好\nline two');
      assert.ok(await s.saw(/\\u001b\[200~größe 你好[\s\S]*line two\\u001b\[201~/), await s.screen());
      assert.ok(await s.saw(/got "\\r"/), await s.screen());
      await s.host.sendText('win-keys', 'x');
      assert.ok(await until(() => fs.existsSync(path.join(s.dir, 'exit'))));
      assert.equal(fs.readFileSync(path.join(s.dir, 'exit'), 'utf8').trim(), '5');
      assert.ok(await until(() => !s.pids.some(alive), 5000), 'its child ended too');
    } finally {
      await s.close();
    }
  });

  test('ending the session ends the whole tree', async () => {
    const s = await open('win-kill');
    try {
      await s.host.killSession('win-kill');
      assert.ok(await until(() => !s.pids.some(alive), 5000));
      assert.equal(await s.host.hasSession('win-kill'), false);
    } finally {
      await s.close();
    }
  });
});
