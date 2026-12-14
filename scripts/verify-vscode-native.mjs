#!/usr/bin/env node
// NAT-VSC1 real-device check (Mac, Windows, Linux): VS Code for the canvas fetched at run time, on this computer,
// without touching a running Kriya. Run from the repo (or the installed app's folder) with Node 24:
//   node scripts/verify-vscode-native.mjs            (downloads the pinned release, 200–220 MB by platform, into a temp folder)
//   node scripts/verify-vscode-native.mjs --keep     (keeps the temp folder to look at)
// It checks, and prints PASS/FAIL for each:
//   1. this OS and CPU have a pinned code-server (server/vscodeinstall.ts PINS);
//   2. the real install: download + SHA-256, unpack, licence check, Copilot out, CVE fixes from npm, kriya-control,
//      `lib/node <release> --version`;
//   3. tools/vscode/start.mjs starts it as Kriya does (KRIYA_TOOL_TOKEN: code-server on a private socket / named pipe
//      behind the token-checking front door on 127.0.0.1:$PORT): with the token the workbench page answers, without
//      it 401;
//   4. the desktop VS Code Kriya would offer as the fallback (found or not: information only).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const results = [];
const ok = (name, pass, detail = '') => {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
};

const inst = await import(path.join(ROOT, 'server', 'vscodeinstall.ts'));
// Not server/vscode.ts (it would load this computer's Kriya state): start.mjs has the same desktop VS Code lookup.
const { findDesktopVsCodeBin } = await import(path.join(ROOT, 'tools', 'vscode', 'start.mjs'));
const pin = inst.currentPin();
ok('a pinned code-server for this computer', !!pin, pin ? `${pin.platform} ${pin.version} (${Math.round(pin.size / 1048576)} MB)` : `${process.platform} ${process.arch}: none (Kriya offers the desktop VS Code)`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-vsc1-verify-'));
let child = null;
try {
  if (pin) {
    const t0 = Date.now();
    const timer = setInterval(() => {
      const s = inst.status();
      if (s.state === 'downloading') process.stdout.write(`\r      downloading ${Math.round((s.bytes ?? 0) / 1048576)} of ${Math.round(pin.size / 1048576)} MB   `);
    }, 2000);
    let dir = null;
    try {
      dir = await inst.install({ pin, home: tmp });
    } catch (e) {
      ok('install (download, SHA-256, unpack, licences, CVE fixes, --version)', false, e.message);
    } finally {
      clearInterval(timer);
      process.stdout.write('\r');
    }
    if (dir) {
      const m = JSON.parse(fs.readFileSync(path.join(dir, '.kriya-install.json'), 'utf8'));
      ok('install (download, SHA-256, unpack, licences, CVE fixes, --version)', true, `${Math.round((Date.now() - t0) / 1000)} s; patched: ${m.patched.join(', ') || 'nothing'}; ${m.licences.packages} packages, ${m.licences.extensions} extensions checked`);
      ok('Copilot left out', inst.TRIM.every((p) => !fs.existsSync(path.join(dir, ...p.split('/')))));
      ok("Kriya's extension in", fs.existsSync(path.join(dir, 'lib', 'vscode', 'extensions', 'kriya-control', 'extension.js')));

      // 3. start.mjs, as the server starts it.
      const port = await new Promise((r) => {
        const s = net.createServer().listen(0, '127.0.0.1', () => {
          const p = s.address().port;
          s.close(() => r(p));
        });
      });
      const token = crypto.randomBytes(24).toString('hex');
      const data = path.join(tmp, 'data');
      child = spawn(process.execPath, [path.join(ROOT, 'tools', 'vscode', 'start.mjs')], {
        env: { ...process.env, PORT: String(port), KRIYA_TOOL_TOKEN: token, KRIYA_CODE_SERVER_DIR: dir, KRIYA_VSCODE_DATA: data, KRIYA_VSCODE_KEY: 'verify', KRIYA_VSCODE_API: 'http://127.0.0.1:1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let log = '';
      child.stdout.on('data', (d) => (log += d));
      child.stderr.on('data', (d) => (log += d));
      let page = null;
      for (let i = 0; i < 120 && !page; i++) {
        await new Promise((r) => setTimeout(r, 500));
        try {
          const r = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-kriya-tool-token': token }, redirect: 'manual' });
          if (r.status === 302 || r.status === 200) page = r;
        } catch {}
      }
      if (page && page.status === 302) page = await fetch(new URL(page.headers.get('location'), `http://127.0.0.1:${port}/`), { headers: { 'x-kriya-tool-token': token } });
      const html = page ? await page.text() : '';
      ok('code-server answers through the front door (with the token)', !!page && /monaco-workbench|workbench/i.test(html), page ? `HTTP ${page.status}` : `no answer in 60 s; log: ${log.slice(-400)}`);
      const no = await fetch(`http://127.0.0.1:${port}/`).catch(() => null);
      ok('without the token: 401', no?.status === 401, `HTTP ${no?.status}`);
      ok('its data in the folder Kriya gives it', fs.existsSync(path.join(data, 'User', 'settings.json')));
    }
  }
  const desk = findDesktopVsCodeBin();
  console.log(`INFO  desktop VS Code (the fallback): ${desk ?? 'not found'}`);
} finally {
  if (child) {
    child.kill();
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (keep) console.log(`kept: ${tmp}`);
  else fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
const failed = results.filter((r) => !r.pass).length;
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
