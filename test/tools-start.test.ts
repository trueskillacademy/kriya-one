// Every tool that ships with Kriya starts with the modules folder Kriya gives it (UPA_NODE_MODULES, a plain path). On
// Windows file-search and music-player ended at once (2 Jan 2027): import('C:\…') is no URL.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const tools = fs.readdirSync(path.join(REPO, 'tools')).filter((t) => {
  const f = path.join(REPO, 'tools', t, 'manifest.json');
  const mcp = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).mcp : null;
  return mcp?.command === 'node' && mcp.args?.[0] === 'mcp.mjs';
});

for (const t of tools)
  test(`${t} answers initialize`, async () => {
    const home = tmpDir(`tool-start-${t}-`);
    const p = spawn(process.execPath, ['mcp.mjs'], {
      cwd: path.join(REPO, 'tools', t),
      env: { ...process.env, UPA_HOME: home, UPA_TOOL_DATA: home, TOOL_DATA: home, UPA_NODE_MODULES: path.join(REPO, 'node_modules') },
      windowsHide: true,
    });
    let out = '';
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    const done = new Promise<void>((resolve) => {
      p.stdout.on('data', (d) => (out += d, out.includes('\n') && resolve()));
      p.on('exit', () => resolve());
      setTimeout(resolve, 20_000).unref();
    });
    p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })}\n`);
    await done;
    p.kill();
    assert.ok(JSON.parse(out.split('\n')[0] || '{}').result?.serverInfo, `${t}: ${out.slice(0, 300)}${err.slice(-1500)}`);
  });
