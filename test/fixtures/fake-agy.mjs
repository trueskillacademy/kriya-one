#!/usr/bin/env node
// A fake Antigravity CLI (`agy`) for the harness tests (docs/HARNESSES.md). Print mode speaks agy 1.5.16's stream-json
// (`--input-format stream-json --output-format stream-json --print=`: NDJSON user messages in; init, step_update and
// result events out), calls the MCP servers of $HOME/.gemini/config/mcp_config.json over streamable HTTP as agy does,
// and says what agy says with no sign-in and no terminal. What a turn does comes from lines in the prompt:
//   FAKE progress <text> · FAKE ask <question> · FAKE finish <status> <summary> · FAKE say <text> (the response)
//   FAKE tool <upa tool> <json arguments> · FAKE sleep <ms> · FAKE limit · FAKE auth
//   FAKE context <tokens>: the answer's own model call reports usage as agy 1.5.28 does (per call, on its DONE
//   agent_response step: uncached input + cache reads + output = <tokens>), and the result the turn's (larger) sum.
// The sign-in is agy's own file, ~/.gemini/antigravity-cli/antigravity-oauth-token (its name in 1.5.16 and 1.5.28; the
// file store Kriya forces, NAT-AGY2), in the real home (reached through the session HOME's link):
// `agy` with no arguments is the sign-in screen of 1.5.16 (Enter, the Google URL, a pasted code: 4/fake-good… signs
// in; `/logout` signs out); `agy models` lists models when signed in.
// Each print run is logged to $FAKE_AGY_LOG (one JSON line: argv, cwd, HOME, prompt, conversation, the session files).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

process.title = 'agy';
const argv = process.argv.slice(2);
const HOME = process.env.HOME;
const app = path.join(HOME, '.gemini', 'antigravity-cli');
const marker = path.join(app, 'antigravity-oauth-token');
const signedIn = () => fs.existsSync(marker);
const out = (e) => process.stdout.write(JSON.stringify(e) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flag = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};

if (argv[0] === '--version') {
  console.log('1.5.16');
  process.exit(0);
}
if (argv[0] === 'models') {
  console.log('Fetching available models...');
  if (!signedIn()) {
    console.error('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.');
    process.exit(1);
  }
  // 1.5.16's format: `id<TAB>Display name` (test/fixtures/agy/models-1.5.16.txt is the real list).
  console.log('gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-carbon-medium\tGemini 4 Carbon (Medium)');
  process.exit(0);
}
// `agy -p /usage --output-format json`: agy answers its /usage slash command itself (the real answer of 1.5.16 in
// test/fixtures/agy/usage-1.5.16.json). Signed out, agy starts its sign-in (the fake: says so and fails at once).
if ((argv[0] === '-p' || argv[0] === '--print') && argv[1] === '/usage' && flag('--output-format') === 'json') {
  if (!signedIn()) {
    console.log('Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?client_id=fake\n');
    console.log(JSON.stringify({ conversation_id: '', status: 'ERROR', response: '', error: 'authentication failed or timed out', finished_reason: 'error' }));
    process.exit(1);
  }
  process.stdout.write(fs.readFileSync(path.join(import.meta.dirname, 'agy', 'usage-1.5.16.json'), 'utf8'));
  process.exit(0);
}

// ---- the interactive sign-in (agy with no arguments, in a terminal)
if (argv.length === 0) {
  const rl = readline.createInterface({ input: process.stdin });
  const lines = rl[Symbol.asyncIterator]();
  const next = async () => (await lines.next()).value ?? null;
  const main = () => console.log('\n > Ask anything, @ for files, / for commands\n');
  if (!signedIn()) {
    console.log('     ▄▀▀▄\n Welcome to the Antigravity CLI. You are currently not signed in.\n Select login method:\n > 1. Google OAuth\n   2. Use a Google Cloud project\n   ↑/↓ Navigate · enter Select');
    await next();
    console.log(' Your browser should open automatically. If not:\n https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=fake.apps.googleusercontent.com&code_challenge=fake&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=openid&state=fake\n If you aren\'t automatically redirected, paste the authorization code below:\n authorization code...');
    while (true) {
      const code = (await next())?.trim();
      if (code === null || code === undefined) process.exit(1);
      if (/^4\/fake-good/.test(code)) {
        fs.mkdirSync(app, { recursive: true });
        fs.writeFileSync(marker, 'fake', { mode: 0o600 });
        console.log(' Signed in as someone@example.com');
        break;
      }
      console.log(' Error: The authorization code is invalid or expired. Paste the code again:');
    }
  }
  main();
  while (true) {
    const l = await next();
    if (l === null) process.exit(0);
    if (l.trim() === '/logout') {
      fs.rmSync(marker, { force: true });
      console.log(' Signed out.');
    } else main();
  }
}

// ---- print mode
const printArg = argv.find((a) => a === '-p' || a === '--print' || a.startsWith('--print=') || a.startsWith('-p='));
if (!printArg || flag('--output-format') !== 'stream-json' || flag('--input-format') !== 'stream-json') {
  console.error(`fake agy: unsupported ${argv.join(' ')}`);
  process.exit(2);
}
const input = fs.readFileSync(0, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const prompt = input.filter((m) => m.event === 'user').map((m) => (typeof m.message.content === 'string' ? m.message.content : m.message.content.map((b) => b.text).join(''))).join('\n');
const cfgDir = path.join(HOME, '.gemini', 'config');
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const mcp = JSON.parse(read(path.join(cfgDir, 'mcp_config.json')) ?? '{"mcpServers":{}}');
const conversation = flag('--conversation') ?? crypto.randomUUID();
const resumed = argv.includes('--conversation');

if (process.env.FAKE_AGY_LOG) {
  const rulesDir = path.join(cfgDir, 'rules');
  fs.appendFileSync(
    process.env.FAKE_AGY_LOG,
    JSON.stringify({
      argv,
      cwd: process.cwd(),
      home: HOME,
      prompt,
      conversation,
      resumed,
      geminiMd: read(path.join(HOME, '.gemini', 'GEMINI.md')),
      rules: fs.existsSync(rulesDir) ? fs.readdirSync(rulesDir) : [],
      mcp,
      appLinked: fs.existsSync(app) && fs.lstatSync(app).isSymbolicLink(),
      autoUpdateOff: process.env.AGY_CLI_DISABLE_AUTO_UPDATE === 'true',
      fileTokenStore: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true',
      projectRules: fs.existsSync(path.join(process.cwd(), 'GEMINI.md')) || fs.existsSync(path.join(process.cwd(), 'AGENTS.md')),
    }) + '\n',
  );
}

// agy refuses a model that carries its own effort (an id ending -low…-xhigh, a "(High)" name) with --effort.
{
  const m = flag('--model') ?? '';
  const e = flag('--effort');
  if (e && (/-(low|medium|high|xhigh|max)$/i.test(m) || /\((low|medium|high|xhigh|max)\)$/i.test(m))) {
    console.error(`Error: --model ${m} conflicts with --effort=${e}`);
    process.exit(1);
  }
}

const usage = { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 };
const result = (r) => out({ event: 'result', result: { conversation_id: conversation, status: 'SUCCESS', response: '', duration_seconds: 1, num_turns: 1, usage, ...r } });
if (!signedIn()) {
  console.error("Error: authentication required. Run 'agy' to log in, then retry.\nerror: authentication failed or timed out");
  out({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'authentication failed or timed out', duration_seconds: 0, num_turns: 0, usage, finished_reason: 'error' } });
  process.exit(1);
}

// A stdio server (command/args, agy's own environment, as agy 1.5.16 starts one): newline-delimited JSON-RPC.
async function callStdio(s, tool, args) {
  const { spawn } = await import('node:child_process');
  const c = spawn(s.command, s.args ?? [], { env: { ...process.env, ...(s.env ?? {}) }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const answer = new Promise((resolve) => {
    c.stdout.on('data', (d) => {
      buf += d;
      for (const l of buf.split('\n').slice(0, -1)) {
        try {
          const m = JSON.parse(l);
          if (m.id === 2) resolve(m);
        } catch {}
      }
      buf = buf.slice(buf.lastIndexOf('\n') + 1);
    });
    c.on('exit', () => resolve({ error: { message: 'the stdio server exited' } }));
  });
  const send = (m) => c.stdin.write(JSON.stringify(m) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'antigravity', version: '1.5.16' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
  const r = await answer;
  c.stdin.end();
  c.kill();
  return r.result ?? { isError: true, content: [{ type: 'text', text: JSON.stringify(r.error) }] };
}

async function callTool(srv, tool, args) {
  const s = mcp.mcpServers?.[srv] ?? {};
  if (s.command) return callStdio(s, tool, args);
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(s.headers ?? {}) };
  const rpc = async (body) => {
    const r = await fetch(s.url ?? s.serverUrl, { method: 'POST', headers, body: JSON.stringify(body) });
    const t = await r.text();
    return t ? JSON.parse(t.replace(/^data: /m, '').split('\n').find((l) => l.startsWith('{')) ?? '{}') : {};
  };
  await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'antigravity', version: '1.5.16' } } });
  const r = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
  return r.result ?? { isError: true, content: [{ type: 'text', text: JSON.stringify(r.error) }] };
}

out({ event: 'init', conversation_id: conversation, init: { cwd: process.cwd(), tools: ['run_command', 'view_file', ...Object.keys(mcp.mcpServers ?? {}).map((s) => `mcp_${s}`)], permission_mode: argv.includes('--dangerously-skip-permissions') ? 'always-proceed' : 'request-review', ...(flag('--model') ? { model: flag('--model') } : {}) } });
let step = 0;
const stepOut = (s) => out({ event: 'step_update', step_update: { conversation_id: conversation, step_index: step, ...s } });
stepOut({ state: 'DONE', step_type: 'user_input' });
let said = 'Done for now.';
let context = 0;
for (const line of prompt.split('\n')) {
  const m = line.match(/^FAKE (\w+)\s*(.*)$/);
  if (!m) continue;
  const [, verb, rest] = m;
  if (verb === 'sleep') await sleep(Number(rest));
  else if (verb === 'context') context = Number(rest) || 0;
  else if (verb === 'say') said = rest;
  else if (verb === 'limit') {
    result({ status: 'ERROR', error: 'You have exhausted your quota on this model.', finished_reason: 'error' });
    process.exit(1);
  } else if (verb === 'auth') {
    console.error("Error: authentication required. Run 'agy' to log in, then retry.");
    result({ status: 'ERROR', error: 'authentication failed or timed out', finished_reason: 'error' });
    process.exit(1);
  } else {
    let tool, args;
    if (verb === 'tool') {
      const [, t, json] = rest.match(/^(\S+)\s*(.*)$/) ?? [];
      tool = t;
      args = JSON.parse(json || '{}');
    } else {
      tool = { progress: 'progress', ask: 'ask_master', finish: 'finish' }[verb];
      if (!tool) continue;
      args = verb === 'progress' ? { text: rest } : verb === 'ask' ? { question: rest } : { status: rest.split(' ')[0], summary: rest.split(' ').slice(1).join(' '), verification: 'checked by the fake', outputs: [] };
    }
    step++;
    const name = `mcp_upa_${tool}`;
    stepOut({ state: 'ACTIVE', step_type: 'tool', tool_name: name, tool_info: { name, parameters: args } });
    const r = await callTool('upa', tool, args);
    stepOut({ state: 'DONE', step_type: 'tool', tool_name: name, tool_info: { name, parameters: args, output: JSON.stringify(r.content ?? []), ...(r.isError ? { error: { type: 'tool_error', message: 'failed' } } : {}) } });
  }
}
step++;
stepOut({ state: 'ACTIVE', step_type: 'agent_response', text_delta: said.slice(0, 3) });
if (context > 0) {
  // One call's prompt and answer (the context), and a turn total that counts an earlier call of the turn too.
  const call = { input_tokens: Math.round(context * 0.1), cache_read_tokens: context - Math.round(context * 0.1) - 200, output_tokens: 200, thinking_tokens: 50 };
  stepOut({ state: 'DONE', step_type: 'agent_response', text_delta: said.slice(3), usage: { ...call, total_tokens: call.input_tokens + call.output_tokens } });
  Object.assign(usage, { input_tokens: call.input_tokens * 2 + call.cache_read_tokens * 2, output_tokens: 400, thinking_tokens: 100, cache_read_tokens: call.cache_read_tokens * 2, total_tokens: 0 });
} else {
  stepOut({ state: 'DONE', step_type: 'agent_response', text_delta: said.slice(3) });
  Object.assign(usage, { input_tokens: 2400, output_tokens: 30, thinking_tokens: 12, total_tokens: 2442 });
}
result({ response: said });
