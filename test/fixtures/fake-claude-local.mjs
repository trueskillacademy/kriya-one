#!/usr/bin/env node
// A stand-in for `claude` under the local harness (docs/HARNESSES.md): an input box like the TUI; a prompt (bracketed
// paste + Enter) runs a small agent loop against ANTHROPIC_BASE_URL/v1/messages, as Claude Code would on a local model:
// it offers the upa MCP tools (from --mcp-config), runs each tool_use there, sends the tool_result back, and stops at
// end_turn, then writes stop.json and status.json as the hooks do. It records what it was started with
// (fake-env.json in UPA_STATE or HW_STATE): its argv, the env the tests check, and whether its Claude Code home holds a
// login.
import fs from 'node:fs';
import path from 'node:path';

process.title = 'claude';
// NAT-SW5: like a Claude Code behind the engine guard's wrapper, the hang-up of its tmux pane need not reach it.
if (process.env.FAKE_CLAUDE_IGNORE_HUP === '1') process.on('SIGHUP', () => {});
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const sid = arg('--session-id') ?? arg('--resume');
const state = process.env.UPA_STATE || process.env.HW_STATE;
// ${VAR} in the file expanded from the environment, as Claude Code does (the session's token is in $UPA_TOKEN).
const mcp = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8').replace(/\$\{(\w+)\}/g, (_, k) => process.env[k] ?? '')).mcpServers.upa;
const cfg = process.env.CLAUDE_CONFIG_DIR ?? '';
const pick = (k) => (k in process.env ? process.env[k] : null);
fs.writeFileSync(
  path.join(state, 'fake-env.json'),
  JSON.stringify({
    argv: args,
    cwd: process.cwd(),
    env: Object.fromEntries(
      ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'].map((k) => [k, pick(k)]),
    ),
    seeded: fs.existsSync(path.join(cfg, '.claude.json')) ? JSON.parse(fs.readFileSync(path.join(cfg, '.claude.json'), 'utf8')) : null,
    loginInHome: fs.existsSync(path.join(cfg, '.credentials.json')),
  }),
);

let rpc = 0;
async function callTool(name, input) {
  const r = await fetch(mcp.url, {
    method: 'POST',
    headers: { ...mcp.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: name.replace(/^mcp__upa__/, ''), arguments: input } }),
  });
  const t = await r.text();
  return t.slice(0, 500);
}

// A worker's tools, and a master's (say, canvas_show: the local master of item 46).
const TOOLS = ['progress', 'ask_master', 'finish', 'say', 'canvas_show'].map((n) => ({ name: `mcp__upa__${n}`, description: n, input_schema: { type: 'object' } }));

async function turn(prompt) {
  const messages = [{ role: 'user', content: prompt }];
  let last = '';
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${process.env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.ANTHROPIC_AUTH_TOKEN}`, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL, max_tokens: 1024, messages, tools: TOOLS }),
    });
    if (!r.ok) return `API Error: ${r.status} ${await r.text()}`;
    const m = await r.json();
    messages.push({ role: 'assistant', content: m.content });
    last = m.content.filter((c) => c.type === 'text').map((c) => c.text).join('') || last;
    const uses = m.content.filter((c) => c.type === 'tool_use');
    if (m.stop_reason !== 'tool_use' || !uses.length) return last;
    const results = [];
    for (const u of uses) results.push({ type: 'tool_result', tool_use_id: u.id, content: await callTool(u.name, u.input) });
    messages.push({ role: 'user', content: results });
  }
  return last;
}

const rule = '─'.repeat(60);
const box = () => process.stdout.write(rule + '\n❯ \n' + rule + `\n  local · ${process.env.ANTHROPIC_MODEL}\n`);
process.stdout.write(' Claude Code (fake, local)\n\n');
box();
process.stdin.setRawMode?.(true);
process.stdout.write('\x1b[?2004h');
let buf = '';
let pasting = false;
let prompt = '';
process.stdin.on('data', async (d) => {
  buf += String(d);
  for (;;) {
    if (pasting) {
      const end = buf.indexOf('\x1b[201~');
      if (end === -1) return;
      prompt += buf.slice(0, end);
      buf = buf.slice(end + 6);
      pasting = false;
      continue;
    }
    const start = buf.indexOf('\x1b[200~');
    const cr = buf.indexOf('\r');
    if (start !== -1 && (cr === -1 || start < cr)) {
      prompt += buf.slice(0, start);
      buf = buf.slice(start + 6);
      pasting = true;
      continue;
    }
    if (cr === -1) return;
    prompt += buf.slice(0, cr);
    buf = buf.slice(cr + 1);
    const text = prompt.replace(/\r/g, '\n').trim();
    prompt = '';
    if (!text) continue;
    process.stdout.write('✢ Thinking… (1s)\n');
    const reply = await turn(text).catch((e) => `error: ${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.message})` : ""}`);
    process.stdout.write('● ' + reply + '\n\n');
    box();
    // The transcript where Claude Code keeps it (CLAUDE_CONFIG_DIR/projects/<cwd>/<session>.jsonl): its presence is
    // what makes the next start a --resume.
    const tdir = path.join(cfg, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(tdir, { recursive: true });
    fs.appendFileSync(path.join(tdir, `${sid}.jsonl`), JSON.stringify({ type: 'assistant', sessionId: sid, message: { role: 'assistant', content: [{ type: 'text', text: reply }] } }) + '\n');
    fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid, model: { id: process.env.ANTHROPIC_MODEL, display_name: process.env.ANTHROPIC_MODEL }, cost: { total_cost_usd: 1.23 }, context_window: { used_percentage: 4 } }));
    fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
  }
});
