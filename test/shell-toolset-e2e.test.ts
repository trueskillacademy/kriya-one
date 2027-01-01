import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// NAT-SHELL1 end-to-end integration test:
// Spawns real Kriya One (server/main.ts) with a user MCP tool (`t2-echo`), fake Claude Code (vision=true) and
// fake Pi (text-only model, vision=false) binaries, and verifies:
//   1. Claude Code worker with toolset="shell" gets argv `--tools Bash,Read`, `--strict-mcp-config`, no `--bare`,
//      no `--plugin-dir`, slim env (all 4 CLAUDE_CODE_* flags), `mcp.json` with ONLY `upa` (no `t2-echo`),
//      `settings.json` allow-list with ONLY `Bash, Read, mcp__upa__progress, mcp__upa__finish, mcp__upa__ask_master`,
//      and standing rules containing the `kriya` / `kriya-tool` paragraph (and no `code-graph` line outside indexed repos).
//   2. From its shell (using inherited PATH, no manual PATH edits), `kriya-tool list` lists ONLY the 3 `upa` essentials
//      plus `t2-echo.ping`, `kriya-tool call t2-echo.ping --msg ...` executes the tool, `kriya progress ...` records
//      progress, and `kriya finish ...` completes the worker and delivers the report to the master inbox.
//   3. Pi worker on a text-only LLM service (vision=false, context=1,048,576) with toolset="shell" gets argv
//      `--tools bash,mcp__upa__progress,mcp__upa__finish,mcp__upa__ask_master -ns -nc` (NO `read`), `models.json`
//      with `input: ["text"]` and `contextWindow: 1048576`, `mcp.json` with ONLY `upa`, and from its shell
//      `kriya-tool list`, `kriya progress`, and `kriya finish` all succeed end-to-end.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('t2-shell-e2e-');
const HOME = path.join(tmp, 'home');
const BIN = path.join(tmp, 'bin');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 't2-shell-e2e-master-token';
const SOCKET = `t2-shell-e2e-${PORT}`;
const TMUX_DIR = path.join(tmp, 'tmux');
let server: ChildProcess;
let fakeLlm: http.Server;

const agent = async (verb: string, args: unknown = {}) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  return { status: r.status, body: (await r.json()) as any };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const state = () => JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8'));
const inbox = (id: string) => ((state().inbox ?? []) as { from: string; text: string }[]).filter((i) => i.from.includes(id));

async function until<T>(what: string, fn: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await sleep(150);
  }
  assert.fail(`timed out: ${what}\ninbox: ${JSON.stringify(state().inbox)}`);
}

const fakeClaudePath = path.join(BIN, 'fake-claude.mjs');
const fakePiPath = path.join(BIN, 'fake-pi.mjs');

before(async () => {
  fs.mkdirSync(BIN, { recursive: true });
  fs.mkdirSync(TMUX_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(TMUX_DIR, 0o700);
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.mkdirSync(path.join(HOME, '.one'), { recursive: true });

  // Custom user MCP tool (`t2-echo`) installed in UPA_HOME/tools/t2-echo.
  const toolDir = path.join(HOME, 'tools', 't2-echo');
  fs.mkdirSync(toolDir, { recursive: true });
  fs.writeFileSync(
    path.join(toolDir, 'manifest.json'),
    JSON.stringify({
      name: 'T2 Echo',
      description: 'Echo tool for shell-toolset e2e test',
      mcp: { command: process.execPath, args: ['mcp.mjs'] },
    }),
  );
  fs.writeFileSync(
    path.join(toolDir, 'mcp.mjs'),
    `import { McpServer } from ${JSON.stringify(path.join(REPO, 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm', 'server', 'mcp.js'))};
import { StdioServerTransport } from ${JSON.stringify(path.join(REPO, 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm', 'server', 'stdio.js'))};
import { z } from ${JSON.stringify(path.join(REPO, 'node_modules', 'zod', 'index.js'))};

const server = new McpServer({ name: 't2-echo', version: '1.0.0' });
server.registerTool(
  'ping',
  { description: 'Return pong:<msg>', inputSchema: { msg: z.string().describe('Text to echo') } },
  async ({ msg }) => ({ content: [{ type: 'text', text: \`pong:\${msg}\` }] }),
);
await server.connect(new StdioServerTransport());
`,
  );

  // Tiny local fake LLM endpoint so oneservices's health check sees it as reachable.
  fakeLlm = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/v1/models') return void res.end(JSON.stringify({ object: 'list', data: [{ id: 't2-deepseek', context_length: 1_048_576 }] }));
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => fakeLlm.listen(0, '127.0.0.1', () => r()));
  const llmUrl = `http://127.0.0.1:${(fakeLlm.address() as { port: number }).port}/v1`;

  // Seed a text-only LLM service (vision: false, context: 1,048,576) and a Pi OSS engine with toolset: "shell".
  fs.writeFileSync(
    path.join(HOME, '.one', 'registry.json'),
    JSON.stringify({
      version: 1,
      services: [
        {
          id: 't2-text-llm',
          kind: 'llm',
          label: 'T2 Text LLM',
          url: llmUrl,
          typed: llmUrl,
          health_path: '/health',
          addedBy: 'user',
          addedAt: new Date().toISOString(),
          model: 't2-deepseek',
          api: 'openai',
          apis: { openai: true, anthropic: false, responses: false },
          context: 1_048_576,
          vision: false,
          enabled: true,
          default: true,
          lastCheck: { at: new Date().toISOString(), ok: true, ms: 5 },
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(HOME, '.one', 'oss-engines.json'),
    JSON.stringify({
      version: 1,
      engines: [
        {
          id: 'pi·t2-text-llm',
          harness: 'pi',
          model: 't2-text-llm',
          name: '',
          toolset: 'shell',
          workers: true,
          createdAt: new Date().toISOString(),
        },
      ],
    }),
  );

  // Fake Claude Code binary: records argv/env/mcp.json/settings.json, then runs kriya-tool & kriya from its shell.
  fs.writeFileSync(
    fakeClaudePath,
    `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

process.title = 'claude';
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const sid = arg('--session-id') ?? arg('--resume');
const state = process.env.UPA_STATE;
const mcpJson = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8'));
const settingsJson = JSON.parse(fs.readFileSync(arg('--settings'), 'utf8'));

const sh = (cmd) => {
  const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env: process.env });
  return { status: r.status, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim() };
};

const rule = '─'.repeat(60);
const box = () => process.stdout.write(rule + '\\n❯ \\n' + rule + '\\n  claude · fake\\n');
process.stdout.write(' Claude Code (fake, shell e2e)\\n\\n');
box();
process.stdin.setRawMode?.(true);
process.stdout.write('\\x1b[?2004h');

let buf = '';
let pasting = false;
let prompt = '';
process.stdin.on('data', (d) => {
  buf += String(d);
  for (;;) {
    if (pasting) {
      const end = buf.indexOf('\\x1b[201~');
      if (end === -1) return;
      prompt += buf.slice(0, end);
      buf = buf.slice(end + 6);
      pasting = false;
      continue;
    }
    const start = buf.indexOf('\\x1b[200~');
    const cr = buf.indexOf('\\r');
    if (start !== -1 && (cr === -1 || start < cr)) {
      prompt += buf.slice(0, start);
      buf = buf.slice(start + 6);
      pasting = true;
      continue;
    }
    if (cr === -1) return;
    prompt += buf.slice(0, cr);
    buf = buf.slice(cr + 1);
    const text = prompt.replace(/\\r/g, '\\n').trim();
    prompt = '';
    if (!text) continue;

    // Run kriya-tool & kriya (and verify node/npm from NAT-TOOLS1) directly from the worker's shell (inherited PATH).
    const which = sh('command -v kriya-tool && command -v kriya && command -v node && command -v npm');
    const list = sh('kriya-tool list');
    const call = sh('kriya-tool call t2-echo.ping --msg hello-from-shell');
    const prog = sh('kriya progress "Shell worker running via kriya CLI"');
    const fin = sh('kriya finish --status done --summary "Shell e2e completed" --verification "Ran kriya-tool list, call, kriya progress and kriya finish"');

    fs.writeFileSync(
      path.join(state, 'fake-shell-report.json'),
      JSON.stringify({
        argv: args,
        appendSystemPrompt: arg('--append-system-prompt'),
        env: {
          CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: process.env.CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT ?? null,
          CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: process.env.CLAUDE_CODE_DISABLE_BUNDLED_SKILLS ?? null,
          CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS: process.env.CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS ?? null,
          CLAUDE_CODE_DISABLE_CLAUDE_MDS: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS ?? null,
          UPA_API: process.env.UPA_API ?? null,
          hasToken: Boolean(process.env.UPA_TOKEN),
          PATH: process.env.PATH ?? '',
        },
        mcpJson,
        settingsJson,
        shell: { which, list, call, prog, fin },
      }, null, 2),
    );

    const reply = 'Done via shell CLI.';
    process.stdout.write('● ' + reply + '\\n\\n');
    box();
    fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
  }
});
`,
    { mode: 0o755 },
  );

  // Fake Pi binary: handles `--version`, records argv/files, runs kriya-tool & kriya from shell, emits valid Pi JSONL.
  fs.writeFileSync(
    fakePiPath,
    `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('1.8.0\\n');
  process.exit(0);
}

const state = process.env.UPA_STATE;
const agentDir = process.env.PI_CODING_AGENT_DIR;
const sh = (cmd) => {
  const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env: process.env });
  return { status: r.status, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim() };
};

const list = sh('kriya-tool list');
const prog = sh('kriya progress "Pi text-only shell progress"');
const fin = sh('kriya finish --status done --summary "Pi shell e2e completed" --verification "Ran kriya-tool list, kriya progress and kriya finish"');

fs.writeFileSync(
  path.join(state, 'fake-pi-report.json'),
  JSON.stringify({
    argv: args,
    mcpJson: JSON.parse(fs.readFileSync(path.join(agentDir, 'mcp.json'), 'utf8')),
    settingsJson: JSON.parse(fs.readFileSync(path.join(agentDir, 'settings.json'), 'utf8')),
    modelsJson: JSON.parse(fs.readFileSync(path.join(agentDir, 'models.json'), 'utf8')),
    rules: fs.existsSync(path.join(agentDir, 'KRIYA-RULES.md')) ? fs.readFileSync(path.join(agentDir, 'KRIYA-RULES.md'), 'utf8') : '',
    shell: { list, prog, fin },
  }, null, 2),
);

const lines = [
  JSON.stringify({ type: 'session', version: 3, id: 't2-pi-session-1', timestamp: new Date().toISOString(), cwd: process.cwd() }),
  JSON.stringify({ type: 'agent_start' }),
  JSON.stringify({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'Pi shell worker finished.' }],
      usage: { input: 100, output: 20, totalTokens: 120 },
      stopReason: 'stop',
    },
  }),
  JSON.stringify({ type: 'agent_end', messages: [] }),
];
process.stdout.write(lines.join('\\n') + '\\n');
`,
    { mode: 0o755 },
  );

  fs.writeFileSync(
    path.join(HOME, 'state', 'state.json'),
    JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000001', token: TOKEN, configHash: null, turn: null } } }),
  );

  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    KRIYA_MODE: 'one',
    UPA_HOME: HOME, ...ownHome(HOME),
    ...agentPorts(PORT),
    UPA_NO_AGENTS: '1',
    UPA_PASSWORD: 't2-pw-shell-e2e',
    UPA_TMUX_SOCKET: SOCKET,
    TMUX_TMPDIR: TMUX_DIR,
    UPA_CLAUDE_BIN: fakeClaudePath,
    UPA_PI_BIN: fakePiPath,
    UPA_TOOLS: 'none',
    UPA_ENGINE_INSTALL: '0',
    KRIYA_NODE_BIN: process.execPath,
    KRIYA_NATIVE_GUARD: 'unguarded',
  };
  delete env.UPA_SESSION_USER;
  delete env.UPA_LAUNCHPAD_URL;

  server = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(async () => {
  await killTracked(server);
  fakeLlm?.close();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: TMUX_DIR } });
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('NAT-SHELL1 E2E (Claude Code, vision=true): argv/env/mcp/settings slimmed; kriya-tool list+call, kriya progress, kriya finish work from shell', async () => {
  const folder = path.join(tmp, 'work', 't2-claude-shell');
  const r = await agent('spawn_worker', {
    name: 't2-claude-shell',
    task: 'Verify shell-only toolset and kriya CLI end-to-end',
    harness: 'claude',
    toolset: 'shell',
    tools: ['t2-echo'],
    folder,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const id = r.body.worker_id as string;
  assert.equal(r.body.toolset, 'shell-web');

  const reportFile = path.join(HOME, 'state', 'sessions', `w-${id}`, 'fake-shell-report.json');
  await until('Claude shell worker finishes and delivers inbox report', () => {
    if (!fs.existsSync(reportFile)) return null;
    const hit = inbox(id).find((i) => i.from.includes('finished: done'));
    return hit ?? null;
  });

  const rep = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  // 1. argv & env: only Bash,Read,WebSearch,WebFetch (vision=true), strict MCP, no --bare, no --plugin-dir, slim env
  const toolsIdx = rep.argv.indexOf('--tools');
  assert.ok(toolsIdx >= 0, 'argv must include --tools');
  assert.equal(rep.argv[toolsIdx + 1], 'Bash,Read,WebSearch,WebFetch');
  assert.ok(rep.argv.includes('--strict-mcp-config'));
  assert.ok(!rep.argv.includes('--bare'), 'never --bare');
  assert.ok(!rep.argv.includes('--plugin-dir'), 'no skills plugin on slim toolset');
  assert.equal(rep.env.CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT, '1');
  assert.equal(rep.env.CLAUDE_CODE_DISABLE_BUNDLED_SKILLS, '1');
  assert.equal(rep.env.CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS, '1');
  assert.equal(rep.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
  assert.equal(rep.env.hasToken, true);

  // Standing rules include kriya / kriya-tool instructions, and omit code-graph outside indexed repos
  assert.match(rep.appendSystemPrompt, /kriya progress .*kriya ask .*kriya finish/);
  assert.match(rep.appendSystemPrompt, /kriya-tool list/);
  assert.doesNotMatch(rep.appendSystemPrompt, /code-graph\.search_symbols/);

  // 2. Model's MCP config and permissions: ONLY upa + Bash/Read/WebSearch/WebFetch + the 3 essentials
  assert.deepEqual(Object.keys(rep.mcpJson.mcpServers), ['upa'], 't2-echo is NOT declared in mcp.json');
  assert.deepEqual(rep.settingsJson.permissions.allow, ['Bash', 'Read', 'WebSearch', 'WebFetch', 'mcp__upa__progress', 'mcp__upa__finish', 'mcp__upa__ask_master']);

  // 3. Shell CLI commands (kriya-tool, kriya, node, npm) all succeeded using inherited PATH
  assert.equal(rep.shell.which.status, 0, `kriya-tool/kriya/node/npm not on PATH: ${JSON.stringify(rep.shell.which)}`);
  assert.equal(rep.shell.list.status, 0, `kriya-tool list failed: ${JSON.stringify(rep.shell.list)}`);
  const listLines = rep.shell.list.stdout.split('\n').map((l: string) => l.trim()).filter(Boolean);
  const upaListed = listLines.filter((l: string) => l.startsWith('upa.')).map((l: string) => l.split(/\s+/)[0]).sort();
  assert.deepEqual(upaListed, ['upa.ask_master', 'upa.finish', 'upa.progress'], 'slim worker lists ONLY the 3 upa essentials');
  assert.ok(listLines.some((l: string) => l.startsWith('t2-echo.ping ')), `kriya-tool list should include t2-echo.ping; got:\n${rep.shell.list.stdout}`);

  assert.equal(rep.shell.call.status, 0, `kriya-tool call failed: ${JSON.stringify(rep.shell.call)}`);
  assert.equal(rep.shell.call.stdout, 'pong:hello-from-shell');

  assert.equal(rep.shell.prog.status, 0, `kriya progress failed: ${JSON.stringify(rep.shell.prog)}`);
  assert.equal(rep.shell.fin.status, 0, `kriya finish failed: ${JSON.stringify(rep.shell.fin)}`);

  // 4. Server worker state reflects progress, result, and card toolsShown
  const w = (await agent('get_worker', { worker_id: id })).body;
  assert.equal(w.status, 'done');
  assert.equal(w.toolset, 'shell-web');
  assert.equal(w.toolsShown, 'shell + image + web: shell (Bash), image viewer (Read), web (WebSearch, WebFetch) + Kriya: progress, finish, ask_master');
  assert.ok(w.progress.some((p: any) => p.text === 'Shell worker running via kriya CLI'));
  assert.equal(w.result.status, 'done');
  assert.equal(w.result.summary, 'Shell e2e completed');
});

test('NAT-SHELL1 + NAT-PI1 E2E (Pi, vision=false): --tools bash (no read), contextWindow 1M, kriya-tool & kriya work from shell', async () => {
  const folder = path.join(tmp, 'work', 't2-pi-shell');
  const r = await agent('spawn_worker', {
    name: 't2-pi-shell',
    task: 'Verify Pi text-only shell toolset end-to-end',
    engine: 'pi·t2-text-llm',
    tools: ['t2-echo'],
    folder,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const id = r.body.worker_id as string;
  assert.equal(r.body.toolset, 'shell-web');

  const reportFile = path.join(HOME, 'state', 'sessions', `w-${id}`, 'fake-pi-report.json');
  await until('Pi shell worker finishes and delivers inbox report', () => {
    if (!fs.existsSync(reportFile)) return null;
    const hit = inbox(id).find((i) => i.from.includes('finished: done'));
    return hit ?? null;
  });

  const rep = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  const toolsIdx = rep.argv.indexOf('--tools');
  assert.ok(toolsIdx >= 0, 'Pi argv must include --tools');
  assert.equal(rep.argv[toolsIdx + 1], 'bash,mcp__upa__progress,mcp__upa__finish,mcp__upa__ask_master', 'text-only model gets bash only (no read)');
  assert.ok(rep.argv.includes('-ns') && rep.argv.includes('-nc') && rep.argv.includes('-na'));

  assert.deepEqual(Object.keys(rep.mcpJson.mcpServers), ['upa']);
  assert.equal(rep.mcpJson.mcpServers.upa.exposure, 'hidden');
  assert.deepEqual(rep.mcpJson.mcpServers.upa.toolExposure, { progress: 'direct', finish: 'direct', ask_master: 'direct' });
  assert.deepEqual(rep.settingsJson.defaultTools, ['bash']);
  assert.deepEqual(rep.modelsJson.providers.kriya.models[0].input, ['text']);
  assert.equal(rep.modelsJson.providers.kriya.models[0].contextWindow, 1_048_576);
  assert.match(rep.rules, /kriya-tool list/);

  assert.equal(rep.shell.list.status, 0, JSON.stringify(rep.shell.list));
  assert.match(rep.shell.list.stdout, /upa\.progress/);
  assert.match(rep.shell.list.stdout, /t2-echo\.ping/);
  assert.equal(rep.shell.prog.status, 0, JSON.stringify(rep.shell.prog));
  assert.equal(rep.shell.fin.status, 0, JSON.stringify(rep.shell.fin));

  const w = (await agent('get_worker', { worker_id: id })).body;
  assert.equal(w.status, 'done');
  assert.match(w.toolsShown, /^shell \+ image \+ web: shell \(bash\), web \(none in this harness\) \+ Kriya: progress, finish, ask_master \(no image viewer/);
  assert.ok(w.progress.some((p: any) => p.text === 'Pi text-only shell progress'));
  assert.equal(w.result.summary, 'Pi shell e2e completed');
});
