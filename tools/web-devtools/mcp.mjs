// web-devtools (DT1, Kriya One 0.4.14): Chrome DevTools for the web apps a worker builds, on a clean test browser.
// This is the session's MCP server as Claude Code (or another engine) starts it, running as the session user. It
// relays MCP (newline-delimited JSON-RPC) to Google's chrome-devtools-mcp (lib/devtoolsd.mjs), with its own throwaway
// Chromium: no logins, no profile shared with the web-browser tool, loopback pages only, never the vault.
// Before a call reaches it the relay refuses what the test browser never does (lib/policy.mjs refusal: file:,
// chrome:, data: or non-loopback pages; files outside its own folder) and says why in plain words.
// It runs as the caller, in its own state folder (nativeStateRoot), inside the engine's OS guard.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { nativeStateRoot } from './lib/devtoolsd.mjs';
import { jobFolder, jobTarget, saveInto } from './lib/jobfiles.mjs';
import { refusal } from './lib/policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const NOTES =
  'Kriya: this is a clean TEST Chromium for the web app you are building, separate from the web-browser tool: no logins, a fresh profile every start, ' +
  'only pages on this machine (http://localhost:<port> or 127.0.0.1); anything else, file: pages and files outside its own folder are refused (screenshots, traces and reports: also your job folder). ' +
  'Start the app\'s dev server first. For an audit: new_page({url}), performance_start_trace({reload: true, autoStop: true}) (LCP, CLS, insights), ' +
  'list_console_messages, list_network_requests; emulate for a slow CPU/network or a phone. Leave filePath out to get screenshots and traces inline. ' +
  'Pause continuous WebGL render loops before taking screenshots in CPU-only headless Chrome so software rendering does not stall or spike memory.';

/** How the server starts: as the caller, on this computer (its own throwaway profile and state folder). */
export function placement(key, env = process.env, platform = process.platform, getuid = process.getuid) {
  const isolated = false;
  const pm = platform === 'win32' ? path.win32 : path;
  const root = nativeStateRoot(env, platform, getuid);
  return { isolated, command: process.execPath, args: [path.join(HERE, 'lib', 'devtoolsd.mjs'), key], workspace: pm.join(root, `s-${key}`, 'files') };
}

function main() {
  const key = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const p = placement(key);
  process.stderr.write('web-devtools: the test browser runs as this user, on this computer\n');
  const child = spawn(p.command, p.args, {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: process.env,
    windowsHide: true,
  });
  const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
  const inits = new Set();
  // GUARD-RELAX1 (a): calls that save in the worker's job folder: the server writes in its own, then they are copied.
  const job = jobFolder();
  const saving = new Map();
  const saved = (m) => {
    const { stage, dir } = saving.get(m.id);
    saving.delete(m.id);
    try {
      if (!m.result) return;
      saveInto(stage, dir, job);
      for (const c of m.result.content ?? []) if (typeof c.text === 'string') c.text = c.text.replaceAll(stage, dir);
    } catch (e) {
      m.result.content = [...(m.result.content ?? []), { type: 'text', text: `Error: ${e.message}.` }];
      m.result.isError = true;
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  };

  readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
    if (!line.trim()) return;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return void child.stdin.write(line + '\n');
    }
    if (m?.method === 'initialize' && m.id != null) inits.add(m.id);
    if (m?.method === 'tools/call' && m.id != null) {
      const why = refusal(String(m.params?.name ?? ''), m.params?.arguments ?? {}, { workspace: p.workspace, job });
      if (why) return void out({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `Refused: ${why}.` }], isError: true } });
      const t = jobTarget(String(m.params?.name ?? ''), m.params?.arguments, job);
      if (t) {
        // Made by the server's start; a call can come before it is there.
        fs.mkdirSync(p.workspace, { recursive: true });
        const stage = fs.realpathSync(fs.mkdtempSync(path.join(p.workspace, 'job-')));
        saving.set(m.id, { stage, dir: t.dir });
        m.params.arguments[t.key] = t.name === null ? stage : path.join(stage, t.name);
        return void child.stdin.write(JSON.stringify(m) + '\n');
      }
    }
    child.stdin.write(line + '\n');
  }).on('close', () => {
    child.stdin.end();
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }, 5000).unref();
  });

  readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    if (inits.size) {
      try {
        const m = JSON.parse(line);
        if (inits.has(m?.id) && m.result) {
          inits.delete(m.id);
          m.result.instructions = `${NOTES}\n\n${m.result.instructions ?? ''}`.trim();
          return void out(m);
        }
      } catch {}
    }
    if (saving.size) {
      try {
        const m = JSON.parse(line);
        if (saving.has(m?.id) && !m.method) {
          saved(m);
          return void out(m);
        }
      } catch {}
    }
    process.stdout.write(line + '\n');
  });
  child.on('error', (e) => {
    process.stderr.write(`web-devtools: ${e.message}\n`);
    process.exit(1);
  });
  child.on('exit', (code) => process.exit(code ?? 1));
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => child.kill('SIGTERM'));
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};
if (isMain()) main();
