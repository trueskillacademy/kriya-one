#!/usr/bin/env node
// A fake OpenAI Codex CLI for the harness tests (docs/HARNESSES.md): `codex exec --json [resume <thread>] -` with the
// same JSONL events as the real one (checked against codex-cli 0.166.0), calling the MCP servers in $CODEX_HOME/config.toml
// over streamable HTTP like Codex does. What it does comes from lines in the prompt:
//   FAKE progress <text> · FAKE ask <question> · FAKE finish <status> <summary> · FAKE say <text> (the final message)
//   FAKE tool <upa tool> <json arguments> (any other upa tool: a master's say, canvas_show …)
//   FAKE sleep <ms> · FAKE limit · FAKE auth
// `codex sandbox … -- true`: ok, or bwrap's error when `sandbox-fails` is next to $FAKE_CODEX_LOG.
// Each run is logged to $FAKE_CODEX_LOG (one JSON line: argv, cwd, prompt, thread, what CODEX_HOME held).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

process.title = 'codex';
const argv = process.argv.slice(2);
const out = (e) => process.stdout.write(JSON.stringify(e) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sign-in, as Settings → Providers runs it: `login --device-auth` prints the device screen of codex-cli 0.166.0 and
// signs in once `approve` appears in the Codex home (the user entering the code at OpenAI); `login --with-api-key`
// takes an sk-… key on stdin; `logout`.
const codexHome = process.env.CODEX_HOME || path.join(process.env.HOME, '.codex');
const authFile = path.join(codexHome, 'auth.json');
if (argv[0] === 'login' && argv[1] === 'status') {
  const ok = fs.existsSync(authFile);
  console.error(ok ? 'Logged in using an API key' : 'Not logged in');
  process.exit(ok ? 0 : 1);
}
if (argv[0] === 'login' && argv[1] === '--device-auth') {
  fs.mkdirSync(codexHome, { recursive: true });
  console.log('Welcome to Codex [v0.166.0]\nOpenAI\'s command-line coding agent\n\nFollow these steps to sign in with ChatGPT using device code authorization:\n\n1. Open this link in your browser and sign in to your account\n   https://auth.openai.com/codex/device\n\n2. Enter this one-time code (expires in 15 minutes)\n   FAKE-12345\n');
  for (let i = 0; i < 600; i++) {
    if (fs.existsSync(path.join(codexHome, 'approve'))) {
      fs.writeFileSync(authFile, '{"auth_mode":"chatgpt","tokens":"fake"}', { mode: 0o600 });
      fs.rmSync(path.join(codexHome, 'approve'));
      console.log('Successfully logged in');
      process.exit(0);
    }
    await sleep(100);
  }
  process.exit(1);
}
if (argv[0] === 'login' && argv[1] === '--with-api-key') {
  const key = fs.readFileSync(0, 'utf8').trim();
  if (!/^sk-fake-good/.test(key)) {
    console.error('Error: the API key was rejected (401)');
    process.exit(1);
  }
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(authFile, '{"auth_mode":"apikey","OPENAI_API_KEY":"(fake)"}', { mode: 0o600 });
  console.log('Successfully logged in');
  process.exit(0);
}
if (argv[0] === 'logout') {
  fs.rmSync(authFile, { force: true });
  console.log('Successfully logged out');
  process.exit(0);
}
// `sandbox -c sandbox_mode="workspace-write" -- true` (the launchpad's check, codexhost.ts hostCodexSandbox): fails as
// bubblewrap does without unprivileged user namespaces when a file `sandbox-fails` is next to $FAKE_CODEX_LOG.
if (argv[0] === 'sandbox') {
  if (process.env.FAKE_CODEX_LOG && fs.existsSync(path.join(path.dirname(process.env.FAKE_CODEX_LOG), 'sandbox-fails'))) {
    console.error('bwrap: setting up uid map: Permission denied');
    process.exit(1);
  }
  process.exit(argv.at(-1) === 'true' ? 0 : 2);
}
if (argv[0] === '--version') console.log(`codex-cli ${process.env.FAKE_CODEX_VERSION || '0.166.0'}`), process.exit(0);
if (argv[0] === 'app-server') {
  await (await import('./fake-codex-server.mjs')).serve(codexHome);
  process.exit(0);
}
if (argv[0] !== 'exec' || !argv.includes('--json')) {
  console.error(`fake codex: unsupported ${argv.join(' ')}`);
  process.exit(2);
}
const ri = argv.indexOf('resume');
const thread = ri >= 0 ? argv[ri + 1] : crypto.randomUUID();
const prompt = fs.readFileSync(0, 'utf8');
const home = process.env.CODEX_HOME;
const toml = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');

if (process.env.FAKE_CODEX_LOG) {
  const auth = path.join(home, 'auth.json');
  fs.appendFileSync(
    process.env.FAKE_CODEX_LOG,
    JSON.stringify({ argv, cwd: process.cwd(), prompt, thread, resumed: ri >= 0, agentsMd: fs.existsSync(path.join(home, 'AGENTS.md')) ? fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8') : null, authLinked: fs.existsSync(auth) && fs.lstatSync(auth).isSymbolicLink(), toml, tokenSet: !!process.env.UPA_TOKEN }) + '\n',
  );
}

// [mcp_servers.upa] url / bearer_token_env_var, as Codex reads them.
function server(name) {
  const sec = toml.split(/^\[/m).find((s) => s.startsWith(`mcp_servers.${name}]`)) ?? '';
  const get = (k) => sec.match(new RegExp(`^${k} = "([^"]*)"`, 'm'))?.[1];
  return { url: get('url'), tokenEnv: get('bearer_token_env_var') };
}

async function callTool(srv, tool, args) {
  const { url, tokenEnv } = server(srv);
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${process.env[tokenEnv]}` };
  const rpc = async (body) => {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const t = await r.text();
    return t ? JSON.parse(t.replace(/^data: /m, '').split('\n').find((l) => l.startsWith('{')) ?? '{}') : {};
  };
  await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '0.166.0' } } });
  const r = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
  return r.result ?? { isError: true, content: [{ type: 'text', text: JSON.stringify(r.error) }] };
}

out({ type: 'thread.started', thread_id: thread });
out({ type: 'turn.started' });
let n = 0;
let said = 'Done for now.';
// The text of an app (sdkworker.ts) comes as one JSON string.
const app = /Message from the app: ("(?:[^"\\]|\\.)*")$/.exec(prompt)?.[1];
for (const line of (app ? JSON.parse(app) : prompt).split('\n')) {
  const m = line.match(/^FAKE (\w+)\s*(.*)$/);
  if (!m) continue;
  const [, verb, rest] = m;
  if (verb === 'sleep') await sleep(Number(rest));
  else if (verb === 'say') said = rest;
  else if (verb === 'limit') {
    out({ type: 'error', message: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again in 1 minute." });
    out({ type: 'turn.failed', error: { message: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again in 1 minute." } });
    process.exit(1);
  } else if (verb === 'busy') {
    out({ type: 'turn.failed', error: { message: 'exceeded retry limit, last status: 429 Too Many Requests' } });
    process.exit(1);
  } else if (verb === 'item') {
    // Something Codex did by itself: FAKE item <type> <status> [server]
    const [type, status, server] = rest.split(' ');
    out({ type: 'item.completed', item: { id: `item_${n++}`, type, status, ...(server ? { server, tool: 'x' } : {}) } });
    await sleep(3000);
  } else if (verb === 'config') {
    said = toml;
  } else if (verb === 'auth') {
    console.error('ERROR: unexpected status 401 Unauthorized: Your authentication token has expired. Please try signing in again.');
    out({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } });
    process.exit(1);
  } else if (verb === 'tool') {
    const [, tool, json] = rest.match(/^(\S+)\s*(.*)$/) ?? [];
    const args = JSON.parse(json || '{}');
    const id = `item_${n++}`;
    out({ type: 'item.started', item: { id, type: 'mcp_tool_call', server: 'upa', tool, arguments: args, status: 'in_progress' } });
    const r = await callTool('upa', tool, args);
    out({ type: 'item.completed', item: { id, type: 'mcp_tool_call', server: 'upa', tool, arguments: args, result: r, status: r.isError ? 'failed' : 'completed' } });
  } else {
    const tool = { progress: 'progress', ask: 'ask_master', finish: 'finish' }[verb];
    if (!tool) continue;
    const args = verb === 'progress' ? { text: rest } : verb === 'ask' ? { question: rest } : { status: rest.split(' ')[0], summary: rest.split(' ').slice(1).join(' '), verification: 'checked by the fake', outputs: [] };
    const id = `item_${n++}`;
    out({ type: 'item.started', item: { id, type: 'mcp_tool_call', server: 'upa', tool, arguments: args, status: 'in_progress' } });
    const r = await callTool('upa', tool, args);
    out({ type: 'item.completed', item: { id, type: 'mcp_tool_call', server: 'upa', tool, arguments: args, result: r, status: r.isError ? 'failed' : 'completed' } });
  }
}
out({ type: 'item.completed', item: { id: `item_${n++}`, type: 'agent_message', text: said } });
out({ type: 'turn.completed', usage: { input_tokens: 1200, cached_input_tokens: 0, output_tokens: 34, reasoning_output_tokens: 0 } });
