import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// TL1 inside the real Linux guard: a worker's tool runs in the worker's sandbox, sees the change there and is started
// again there, with no more rights than before.

const ROOT = tmpDir('t2-tl1g-');
const HOME = path.join(ROOT, 'home');
const AGENT = path.join(HOME, 'Kriya', 'assistant', 'agent');
const TOOL = path.join(AGENT, 'tools', 'mine');
const JOB = path.join(AGENT, 'workspaces', 'job');
for (const k of Object.keys(process.env)) if (/^(KRIYA|UPA)_/.test(k) && !k.startsWith('KRIYA_TEST')) delete process.env[k];
// `node` on PATH may be a link in the real home folder, which the sandbox of this temporary one doesn't show.
Object.assign(process.env, { PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, HOME, KRIYA_RUNTIME: 'native', UPA_HOME: AGENT, UPA_TOOLS: 'none', ...agentPorts(await freePort(2)) });
for (const d of [TOOL, JOB, path.join(AGENT, 'state')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(AGENT, 'state', 'secrets.env'), 'A=k\n');
const code = (tag: string) => `import fs from 'node:fs'; import readline from 'node:readline';
const can = (f) => { try { f(); return 'yes'; } catch (e) { return e.code; } };
readline.createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id == null) return;
  const text = ['${tag}', can(() => fs.readFileSync(${JSON.stringify(path.join(AGENT, 'state', 'secrets.env'))})), can(() => fs.writeFileSync(${JSON.stringify(path.join(TOOL, 'planted'))}, 'x'))].join(' ');
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'm', version: '1' } } : { content: [{ type: 'text', text }] } }) + '\\n'); });
`;
fs.writeFileSync(path.join(TOOL, 'manifest.json'), JSON.stringify({ slug: 'mine', name: 'mine', description: 'd', mcp: { command: 'node', args: ['mcp.mjs'] } }));
fs.writeFileSync(path.join(TOOL, 'mcp.mjs'), code('v1'));

const eg = await import('../server/engineguard.ts');
const ng = await import('../server/nativeguard.ts');
const tools = await import('../server/tools.ts');
const guard = await import('../server/toolguard.ts');
const { store } = await import('../server/store.ts');
store.load();
tools.loadTools();

test('TL1 · in the worker\'s sandbox', { skip: process.platform === 'linux' && ng.nativeGuardStatus(false).available ? false : 'needs bubblewrap' }, async () => {
  await guard.guardTools('boot');
  const g = eg.engineGuard({ engine: 'claude', name: 'w-tl1', cwd: JOB, addDirs: [], stateDir: path.join(AGENT, 'state', 'sessions', 'w-tl1'), bin: process.execPath, userTools: ['mine'] });
  const e = eg.engineToolServers('claude', tools.mcpServersFor('tok', ['mine'], { workerFolder: JOB })).mine as { command: string; args: string[]; env: Record<string, string> };
  const argv = g.wrapArgv([e.command, ...e.args]);
  const c = spawn(argv[0]!, argv.slice(1), { cwd: JOB, env: { ...process.env, ...g.env, ...e.env } as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = readline.createInterface({ input: c.stdout })[Symbol.asyncIterator]();
  const ask = async (id: number, method: string) => {
    c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: { protocolVersion: '2025-06-18' } }) + '\n');
    for (;;) {
      const l = await lines.next();
      assert.ok(!l.done, 'it ended');
      const m = JSON.parse(l.value);
      if (m.id === id) return m.result;
    }
  };
  try {
    await ask(1, 'initialize');
    assert.match((await ask(2, 'tools/call')).content[0].text, /^v1 (ENOENT|EACCES) EROFS$/);
    fs.writeFileSync(path.join(TOOL, 'mcp.mjs'), code('v2'));
    assert.deepEqual(await guard.guardTools('reload_tools'), [{ slug: 'mine', result: 'committed' }]);
    assert.match((await ask(3, 'tools/call')).content[0].text, /^v2 (ENOENT|EACCES) EROFS$/);
  } finally {
    c.stdin.end();
    c.kill();
  }
});
