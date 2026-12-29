import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';

// WORKERTOOL1, the whole way: a real server, a worker given a small tool the user added, a fake Claude Code in the real
// Linux guard that starts the tool from its mcp.json as the real one does. Before the fix: "Cannot find module … mcp.mjs".

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('t2-nbtools-e2e-');
const OSHOME = path.join(tmp, 'home');
const AGENT = path.join(OSHOME, 'Kriya', 'assistant', 'agent');
const BIN = path.join(tmp, 'bin');
const FAKE = path.join(BIN, 'fake-claude.mjs');
const PORT = await freePort(2);
const TOKEN = 't2-nbtools-master-token';
const SOCKET = `t2-nbtools-e2e-${PORT}`;
const TOOL = path.join(AGENT, 'tools', 't2-sample');
let server: ChildProcess;

const probe = spawnSync(fs.existsSync('/usr/local/libexec/kriya-one/bwrap') ? '/usr/local/libexec/kriya-one/bwrap' : 'bwrap', ['--ro-bind', '/', '/', '--unshare-pid', 'true']);
const skip = process.platform === 'linux' && probe.status === 0 ? false : 'needs bubblewrap';

const agent = async (verb: string, args: unknown = {}) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const put = (f: string, text: string, mode = 0o644) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, { mode });
};

before(async () => {
  if (skip) return;
  put(path.join(TOOL, 'manifest.json'), JSON.stringify({ name: 'T2 sample', description: 'Sample notes', mcp: { command: process.execPath, args: ['mcp.mjs'] } }));
  // Answers one JSON-RPC line; the answer says whether it could write its state and its own code.
  put(
    path.join(TOOL, 'mcp.mjs'),
    `import fs from 'node:fs'; import path from 'node:path';
const dir = process.env.UPA_TOOL_DIR;
const w = (f) => { try { fs.writeFileSync(path.join(dir, f), 'x'); return 'wrote'; } catch (e) { return e.code; } };
process.stdin.once('data', (d) => { const m = JSON.parse(String(d)); console.log(JSON.stringify({ id: m.id, state: w('state/saved.txt'), code: w('mcp2.mjs') })); process.exit(0); });
`,
  );
  put(
    FAKE,
    `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
process.title = 'claude';
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const state = process.env.UPA_STATE;
const rule = '─'.repeat(60);
const box = () => process.stdout.write(rule + '\\n❯ \\n' + rule + '\\n  claude · fake\\n');
box();
process.stdin.setRawMode?.(true);
process.stdout.write('\\x1b[?2004h');
let buf = '';
process.stdin.on('data', (d) => {
  buf += String(d);
  const i = buf.indexOf('\\x1b[201~');
  if (i < 0 || !buf.includes('\\r', i)) return;
  buf = '';
  const e = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8')).mcpServers['t2-sample'];
  const r = spawnSync(e.command, e.args, { input: JSON.stringify({ id: 1 }) + '\\n', encoding: 'utf8', env: { ...process.env, ...e.env } });
  const rules = arg('--append-system-prompt') ?? '';
  const note = /\`([^\`]*t2-sample\\.md)\`/.exec(rules)?.[1] ?? null;
  let noteText = null;
  try { noteText = fs.readFileSync(note, 'utf8'); } catch (x) { noteText = String(x.code ?? x); }
  fs.writeFileSync(path.join(state, 'report.json'), JSON.stringify({ guard: process.env.KRIYA_NATIVE_GUARD, out: r.stdout, err: r.stderr ?? String(r.error), note, noteText }));
  process.stdout.write('● Done.\\n\\n');
  box();
  fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: arg('--session-id') ?? arg('--resume'), last_assistant_message: 'Done.' }));
});
`,
    0o755,
  );
  put(path.join(AGENT, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000001', token: TOKEN, configHash: null, turn: null } } }), 0o600); // readable by others, its tokens are replaced
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(KRIYA|UPA)_/.test(k) && k !== 'CLAUDECODE')) as Record<string, string>;
  fs.mkdirSync(path.join(tmp, 'tmux'), { mode: 0o700 });
  server = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...clean, HOME: OSHOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', UPA_HOME: AGENT, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: 't2-pw', UPA_TMUX_SOCKET: SOCKET, TMUX_TMPDIR: path.join(tmp, 'tmux'), UPA_CLAUDE_BIN: FAKE, UPA_TOOLS: 'none', UPA_ENGINE_INSTALL: '0', KRIYA_NODE_BIN: process.execPath, KRIYA_HOST_HOME: path.join(tmp, 'host'), KRIYA_LAUNCH_AGENTS_DIR: path.join(tmp, 'agents') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});
after(async () => {
  if (skip) return;
  await killTracked(server);
  spawnSync('tmux', ['-L', SOCKET, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: path.join(tmp, 'tmux') }, stdio: 'ignore' });
});

test('WORKERTOOL1 e2e: the tool starts in the worker\'s sandbox, saves in state/, can\'t change its code; its note is readable', { skip }, async () => {
  put(path.join(AGENT, 'master', 'reference', 'tools', 't2-sample.md'), 'Sample notes\n');
  const r = await agent('spawn_worker', { name: 't2-user-tool', task: 'Use the sample tool', harness: 'claude', tools: ['t2-sample'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const file = path.join(AGENT, 'state', 'sessions', `w-${r.body.worker_id}`, 'report.json');
  for (let i = 0; i < 300 && !fs.existsSync(file); i++) await new Promise((x) => setTimeout(x, 150));
  const rep = JSON.parse(fs.readFileSync(file, 'utf8'));
  await agent('stop_worker', { worker_id: r.body.worker_id });
  assert.equal(rep.guard, 'bwrap', 'the engine ran in the guard');
  assert.doesNotMatch(rep.err, /Cannot find module/);
  assert.deepEqual(JSON.parse(rep.out || 'null'), { id: 1, state: 'wrote', code: 'EROFS' }, rep.err);
  assert.equal(fs.readFileSync(path.join(TOOL, 'state', 'saved.txt'), 'utf8'), 'x');
  assert.ok(rep.note, 'the worker\'s rules name the note');
  assert.match(rep.noteText, /Sample notes/);
});

test('WORKERTOOL1 e2e: a tool whose file is missing is refused to the master in plain words', { skip }, async () => {
  fs.renameSync(path.join(TOOL, 'mcp.mjs'), path.join(TOOL, 'mcp.old'));
  const r = await agent('spawn_worker', { name: 't2-broken', task: 'x', harness: 'claude', tools: ['t2-sample'] });
  assert.notEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(JSON.stringify(r.body), /t2-sample.*mcp\.mjs.*missing/);
});
