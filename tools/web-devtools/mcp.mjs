// web-devtools (DT1, Kriya One 0.4.14): Chrome DevTools for the web apps a worker builds, on a clean test browser.
// This is the session's MCP server as Claude Code (or another engine) starts it, running as the session user. It
// relays MCP (newline-delimited JSON-RPC) to Google's chrome-devtools-mcp, which runs as the user `kriya-devtools`
// in the jail (sudo -n -u kriya-devtools bin/kriya-devtoolsd: the one command allowed) with its own throwaway
// Chromium: no logins, no profile shared with the web-browser tool, loopback pages only, never the vault.
// Before a call reaches it the relay refuses what the test browser never does (lib/policy.mjs refusal: file:,
// chrome:, data: or non-loopback pages; files outside its own folder) and says why in plain words.
// Without that user (a dev checkout) the server runs as the caller, in its temp folder, the same way.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { nativeStateRoot } from './lib/devtoolsd.mjs';
import { refusal } from './lib/policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEVTOOLS_USER = 'kriya-devtools';
const DAEMON = '/opt/upa/tools/web-devtools/bin/kriya-devtoolsd';

export const NOTES =
  'Kriya: this is a clean TEST Chromium for the web app you are building, separate from the web-browser tool: no logins, a fresh profile every start, ' +
  'only pages on this machine (http://localhost:<port> or 127.0.0.1); anything else, file: pages and files outside its own folder are refused. ' +
  'Start the app\'s dev server first. For an audit: new_page({url}), performance_start_trace({reload: true, autoStop: true}) (LCP, CLS, insights), ' +
  'list_console_messages, list_network_requests; emulate for a slow CPU/network or a phone. Leave filePath out to get screenshots and traces inline.';

export function hasUser(name = DEVTOOLS_USER, passwd = '/etc/passwd') {
  try {
    return fs.readFileSync(passwd, 'utf8').split('\n').some((l) => l.split(':')[0] === name);
  } catch {
    return false;
  }
}

/** How the server starts: isolated (its own user, through sudo) when the image has that user, else as the caller (native / dev). */
export function placement(key, env = process.env, platform = process.platform, getuid = process.getuid) {
  const native = env.KRIYA_RUNTIME === 'native' || platform === 'win32';
  const isolated = !native && env.WEB_DEVTOOLS_ISOLATE !== '0' && hasUser() && fs.existsSync(DAEMON);
  if (isolated) return { isolated, command: 'sudo', args: ['-n', '-u', DEVTOOLS_USER, DAEMON, key], workspace: `/var/lib/kriya-devtools/s-${key}/files` };
  const pm = platform === 'win32' ? path.win32 : path;
  const root = nativeStateRoot(env, platform, getuid);
  return { isolated, command: process.execPath, args: [path.join(HERE, 'lib', 'devtoolsd.mjs'), key], workspace: pm.join(root, `s-${key}`, 'files') };
}

function main() {
  const key = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const p = placement(key);
  if (!p.isolated) {
    process.stderr.write(
      process.env.KRIYA_RUNTIME === 'native'
        ? 'web-devtools: native runtime: the test browser runs as this user\n'
        : 'web-devtools: no kriya-devtools user here (a dev checkout): the test browser runs as this user\n',
    );
  }
  const child = spawn(p.command, p.args, {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: p.isolated ? { PATH: process.env.PATH || '/usr/bin:/bin' } : process.env,
    windowsHide: true,
  });
  const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
  const inits = new Set();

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
      const why = refusal(String(m.params?.name ?? ''), m.params?.arguments ?? {}, { workspace: p.workspace });
      if (why) return void out({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `Refused: ${why}.` }], isError: true } });
    }
    child.stdin.write(line + '\n');
  }).on('close', () => child.stdin.end());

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
