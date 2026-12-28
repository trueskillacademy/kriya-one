#!/usr/bin/env node
// A stand-in for `agy` 1.6.4 as the worker of an SDK app (test/sdkagy.test.ts), as far as its protection goes: it starts
// only what mcp_config.json names, offers the tools of the agent file, asks Kriya's hook before each tool, and without a
// permission from it refuses, as the real one does in "request-review". What is let through is really done. The app's text
// is JSON: { try: [[tool, args], …] } · { list: true } · { env: true } · { say: text }. The real program: test/live/agy-live.ts sdk.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

process.title = 'agy';
const argv = process.argv.slice(2);
if (argv[0] === '--version') console.log('1.6.4'), process.exit(0);
if (argv[0] === 'models') console.log('gemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-4-neon-high\tGemini 4 Neon (High)'), process.exit(0);
if (argv.includes('/usage')) process.exit(1);
const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const out = (event, o) => process.stdout.write(JSON.stringify({ event, conversation_id: id, [event]: o }) + '\n');
const id = flag('--conversation') ?? crypto.randomUUID();
const G = path.join(process.env.HOME, '.gemini');
const read = (...p) => fs.readFileSync(path.join(G, 'config', ...p), 'utf8');
const settings = JSON.parse(flag('--settings') ?? '{}');
const free = argv.includes('--dangerously-skip-permissions');
const servers = JSON.parse(read('mcp_config.json')).mcpServers;
const hook = free ? null : JSON.parse(read('hooks.json')).kriya.PreToolUse[0].hooks[0].command;
const input = fs.readFileSync(0, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const prompt = input.map((m) => (typeof m.message.content === 'string' ? m.message.content : m.message.content.map((b) => b.text).join(''))).join('\n');
const ask = JSON.parse(JSON.parse(/Message from the app: ("(?:[^"\\]|\\.)*")$/.exec(prompt)[1]));

function mcp(name, method, params) {
  const s = servers[name];
  if (!s) return Promise.resolve({ isError: true, content: [{ type: 'text', text: `no server ${name}` }] });
  const c = spawn(s.command, s.args ?? [], { env: process.env, stdio: ['pipe', 'pipe', 'inherit'] });
  const send = (m) => c.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agy', version: '1' } } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method, params });
  return new Promise((ok) => {
    let buf = '';
    c.on('exit', () => ok({ isError: true, content: [{ type: 'text', text: 'the server ended' }] }));
    c.stdout.on('data', (d) => {
      buf += d;
      for (const l of buf.split('\n').slice(0, -1)) {
        const m = JSON.parse(l);
        if (m.id === 2) ok(m.result ?? { isError: true, content: [{ type: 'text', text: m.error.message }] }), c.kill();
      }
      buf = buf.slice(buf.lastIndexOf('\n') + 1);
    });
  });
}
const done = {
  run_command: (a) => execFileSync('sh', ['-c', a.CommandLine], { encoding: 'utf8' }),
  write_file: (a) => (fs.writeFileSync(a.Path, 'x'), 'written'),
  read_file: (a) => fs.readFileSync(a.Path, 'utf8'),
};

out('init', { permission_mode: free ? 'always-proceed' : settings.toolPermission });
const did = [];
let step = 0;
for (const [tool, args] of ask.try ?? []) {
  let ok = free;
  let text = 'refused';
  if (hook) {
    let r = {};
    try {
      r = JSON.parse(execFileSync('sh', ['-c', hook], { input: JSON.stringify({ toolCall: { name: tool, args }, cwd: process.cwd() }), encoding: 'utf8' }));
    } catch {}
    ok = r.decision === 'auto_approve';
    text = r.reason ?? text;
  }
  if (ok) {
    const r = tool === 'call_mcp_tool' ? await mcp(args.ServerName, 'tools/call', { name: args.ToolName, arguments: args.Arguments ?? {} }) : { content: [{ text: done[tool]?.(args) ?? 'done' }] };
    ok = !r.isError;
    text = r.content[0].text;
  }
  out('step_update', { step_index: ++step, step_type: 'tool', state: ok ? 'DONE' : 'ERROR', tool_name: tool, tool_info: { name: tool, parameters: args, ...(ok ? { output: text } : { error: { message: text } }) } });
  did.push({ tool: args.ToolName ?? tool, ok, text });
}
const says = ask.say ?? JSON.stringify(ask.list
  ? { servers: Object.keys(servers), agent: fs.readdirSync(path.join(G, 'config', 'agents')).map((f) => read('agents', f)).join(), deny: settings.permissions?.deny, args: argv, tools: Object.fromEntries(await Promise.all(Object.keys(servers).map(async (n) => [n, (await mcp(n, 'tools/list', {})).tools?.map((t) => t.name)]))), rules: fs.readFileSync(path.join(G, 'GEMINI.md'), 'utf8') }
  : ask.env ? { cli: fs.readdirSync(path.join(G, 'antigravity-cli')), again: argv.includes('--conversation') } : did);
out('step_update', { step_index: ++step, step_type: 'agent_response', state: 'DONE', text_delta: says });
out('result', { status: 'SUCCESS', response: says, usage: { input_tokens: 100, output_tokens: 10 } });
