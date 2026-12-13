import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.5.0 RC3 · autostart on oldwindows (RC2): `schtasks /Create /SC ONLOGON` answers "ERROR: Access is denied." for a
// user without admin rights (Windows lets only administrators make a logon-trigger task), and kriya-native.ps1 install
// falls back to a VBScript in the user's Startup folder, which Windows runs (wscript.exe) at every logon of that user.
// That is the supported non-admin outcome; this pins it:
//  - the fallback is taken on "Access is denied", and the launcher runs the same supervise command as the logon task;
//  - Windows Script Host reads a .vbs without a byte-order mark in the ANSI code page, so a UTF-8 file broke the
//    launcher for any user whose folders have a non-ASCII letter (C:\Users\José): it is now written as UTF-16 LE with
//    its BOM, which WSH reads as Unicode (both the Startup launcher and the logon task's kriya-autostart.vbs).
// Runs kriya-native.ps1 for real under pwsh, with a schtasks.exe stand-in.

const REPO = path.resolve(import.meta.dirname, '..');
const PS1 = path.join(REPO, 'deploy', 'one', 'kriya-native.ps1');
const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), ...(process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, 'pwsh'))].find((p) => p && fs.existsSync(p)) ?? '';

/** What WSH runs from a .vbs: UTF-16 LE when it starts with FF FE, else the ANSI code page (here: latin1, cp1252's
 *  superset for these letters). */
function wshRead(file: string): string {
  const b = fs.readFileSync(file);
  return b[0] === 0xff && b[1] === 0xfe ? b.subarray(2).toString('utf16le') : b.toString('latin1');
}
/** The command line the launcher hands WScript.Shell.Run. */
const runLine = (vbs: string) => {
  const m = /CreateObject\("WScript\.Shell"\)\.Run "(.*)", 0, False/.exec(vbs);
  return m ? m[1]!.replace(/""/g, '"') : null;
};

describe('RC3 autostart: the Startup-folder launcher when schtasks says "Access is denied"', { skip: !PWSH ? 'no PowerShell (pwsh) here' : false }, () => {
  const root = tmpDir('kriya-rc3-autostart-');
  const fakeBin = path.join(root, 'fake-bin');
  fs.mkdirSync(fakeBin, { recursive: true });
  const runPs = (args: string[], env: NodeJS.ProcessEnv) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      let out = '';
      const p = spawn(PWSH, ['-NoProfile', '-NonInteractive', '-File', PS1, ...args], { env: { ...process.env, KRIYA_NO_NODE_DOWNLOAD: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('close', (code) => resolve({ code, out }));
    });
  const schtasks = (create: 'denied' | 'ok') =>
    fs.writeFileSync(
      path.join(fakeBin, 'schtasks.exe'),
      `#!/bin/sh
case "$1" in /Query) exit 1;; /End|/Delete) exit 0;; esac
${create === 'denied' ? 'echo "ERROR: Access is denied." >&2; exit 1' : 'exit 0'}
`,
      { mode: 0o755 },
    );
  const install = async (name: string, create: 'denied' | 'ok') => {
    schtasks(create);
    const data = path.join(root, name, 'Usuários', 'José', 'Kriya'); // a profile folder with non-ASCII letters
    const appdata = path.join(root, name, 'appdata');
    const r = await runPs(['install', '-NoStart', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', '18813'], { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, APPDATA: appdata });
    return { r, data, appdata, log: fs.readFileSync(path.join(data, 'assistant', 'logs', 'kriya-native.log'), 'utf8') };
  };

  test('"Access is denied" → the Startup VBScript, which WSH reads as the supervise command with the exact (non-ASCII) folders', { timeout: 120_000 }, async () => {
    const { r, data, appdata, log } = await install('denied', 'denied');
    assert.equal(r.code, 0, r.out);
    assert.match(log, /schtasks unavailable \(.*Access is denied/);
    assert.match(log, /install: auto-start StartupVBS/);
    const vbs = path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'KriyaOneNative-assistant.vbs');
    assert.ok(fs.existsSync(vbs), 'the launcher is in the Startup folder');
    assert.ok(!fs.existsSync(path.join(data, 'assistant', 'kriya-autostart.vbs')), 'no task launcher left behind');
    const raw = fs.readFileSync(vbs);
    assert.deepEqual([raw[0], raw[1]], [0xff, 0xfe], 'UTF-16 LE with its BOM: WSH reads it as Unicode');
    const line = runLine(wshRead(vbs));
    assert.ok(line, wshRead(vbs));
    assert.match(line!, /^"[^"]*powershell(\.exe)?" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "[^"]*kriya-native\.ps1" supervise -Name assistant -Port 18813 -Bind 127\.0\.0\.1 /);
    assert.ok(line!.includes(`-Data "${data}"`), `WSH must see the data folder as it is: ${line}`);
    assert.ok(line!.includes(`-AppRoot "${REPO}"`), line!);
    // status reports it
    const st = await runPs(['status', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', '18813', '-Json'], { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, APPDATA: appdata });
    assert.match(st.out, /"autoStart":\s*"StartupVBS"/);
  });

  test('the logon task\'s own launcher (kriya-autostart.vbs) is UTF-16 LE too', { timeout: 120_000 }, async () => {
    const { r, data, log } = await install('task', 'ok');
    assert.equal(r.code, 0, r.out);
    assert.match(log, /install: auto-start ScheduledTask/);
    const wrapper = path.join(data, 'assistant', 'kriya-autostart.vbs');
    const raw = fs.readFileSync(wrapper);
    assert.deepEqual([raw[0], raw[1]], [0xff, 0xfe]);
    assert.ok(runLine(wshRead(wrapper))!.includes(`-Data "${data}"`));
  });
});
