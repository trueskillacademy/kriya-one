#!/usr/bin/env node
// The manual end-to-end check of the Antigravity harness (item 107, docs/HARNESSES.md) on a machine where `agy` is
// installed and signed in (it uses that sign-in: two short real turns on your Google account's quota). It runs what
// Kriya runs for a worker, without Kriya: a throwaway upa-like MCP server on 127.0.0.1 (progress, finish), a session
// HOME made by server/agyproto.ts (its own mcp_config.json and GEMINI.md, the rest linked to your real home), and
// turnScript() twice: a brief that must call progress, write a file and call finish, then a second turn that resumes
// the same conversation. It checks the outcome and keeps the raw event streams for the parser.
//
//   node scripts/agy-e2e-check.mjs [--agy /path/to/agy] [--model "<name from agy models>"] [--out DIR]
//
// Linux or macOS with bash. Nothing is written outside a temp folder and --out (default ./agy-e2e-out); your
// ~/.gemini is only read through links (agy itself writes its conversation there, as it does when you use it).
import { spawn as spawnAsync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { AgyParser, mcpConfig, promptLine, ruleFiles, sessionHome, turnOutcome, turnScript } from '../server/agyproto.ts';
import { PROTOCOL, workerInstructions } from '../server/instructions.ts';

const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : d;
};
const AGY = arg('--agy', 'agy');
const MODEL = arg('--model', '');
const OUT = path.resolve(arg('--out', 'agy-e2e-out'));
const TOKEN = crypto.randomBytes(16).toString('hex'); // a throwaway bearer for this check only
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-e2e-'));
const dir = path.join(tmp, 'state');
const work = path.join(tmp, 'work');
fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
const say = (...a) => console.log('·', ...a);
const failures = [];
const check = (ok, what) => (ok ? say(`✓ ${what}`) : (failures.push(what), console.log(`✗ ${what}`)));

// ---- a minimal streamable-HTTP MCP server: initialize, tools/list, tools/call (progress, finish)
const calls = [];
const TOOLS = [
  { name: 'progress', description: 'One-line progress update for the master.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'finish', description: 'Report the end of the job, exactly once.', inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['done', 'failed', 'blocked'] }, summary: { type: 'string' }, verification: { type: 'string' }, outputs: { type: 'array', items: { type: 'string' } } }, required: ['status', 'summary'] } },
  { name: 'ask_master', description: 'Ask the master a question when blocked.', inputSchema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } },
];
const mcp = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end('{"error":"bad token"}');
  if (req.method !== 'POST') return res.writeHead(405).end();
  let m;
  try {
    m = JSON.parse(body);
  } catch {
    return res.writeHead(400).end();
  }
  const reply = (result) => res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'e2e' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
  if (m.id === undefined) return res.writeHead(202).end();
  if (m.method === 'initialize') return reply({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'upa-e2e', version: '1' } });
  if (m.method === 'tools/list') return reply({ tools: TOOLS });
  if (m.method === 'tools/call') {
    calls.push({ tool: m.params?.name, args: m.params?.arguments });
    say(`  MCP ${m.params?.name} ${JSON.stringify(m.params?.arguments).slice(0, 160)}`);
    return reply({ content: [{ type: 'text', text: 'ok' }] });
  }
  if (m.method === 'ping') return reply({});
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no such method' } }));
});
await new Promise((r) => mcp.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${mcp.address().port}/mcp`;

// ---- the session HOME, as agy.ts writes it
const g = path.join(sessionHome(dir), '.gemini');
fs.mkdirSync(path.join(g, 'config'), { recursive: true });
fs.writeFileSync(path.join(g, 'config', 'mcp_config.json'), mcpConfig({ upaUrl: url, token: TOKEN }), { mode: 0o600 });
for (const r of ruleFiles(workerInstructions('agy', undefined, PROTOCOL))) fs.writeFileSync(path.join(g, r.file), r.content);

async function turn(n, prompt, conversationId) {
  for (const f of ['turn.exit', 'turn.jsonl', 'turn.err']) fs.rmSync(path.join(dir, f), { force: true });
  fs.writeFileSync(path.join(dir, 'prompt.jsonl'), promptLine(prompt));
  const script = turnScript({ bin: AGY, dir, cwd: work, realHome: os.homedir(), conversationId, model: MODEL || undefined, effort: 'low', install: false });
  say(`turn ${n}: running agy${conversationId ? ` (resuming ${conversationId})` : ''}…`);
  const t0 = Date.now();
  // Asynchronously, so the MCP server above keeps answering agy while the turn runs.
  await new Promise((resolve) => {
    const p = spawnAsync('bash', ['-c', script]);
    p.on('close', resolve);
  });
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '');
  fs.writeFileSync(path.join(OUT, `turn${n}.jsonl`), read('turn.jsonl'));
  fs.writeFileSync(path.join(OUT, `turn${n}.err`), read('turn.err'));
  const parser = new AgyParser();
  const tools = new Set();
  for (const l of read('turn.jsonl').split('\n').filter(Boolean)) for (const e of parser.feed(l)) if (e.kind === 'tool') tools.add(e.name);
  const code = Number(read('turn.exit').trim());
  const o = turnOutcome({ reason: 'done', parser, code: Number.isFinite(code) ? code : null, stderr: read('turn.err') });
  say(`turn ${n}: ${((Date.now() - t0) / 1000).toFixed(1)} s, exit ${code}, status ${parser.status}, conversation ${parser.threadId}, tools ${[...tools].join(', ') || 'none'}, usage ${JSON.stringify(parser.usage)}`);
  say(`turn ${n} said: ${(o.text || o.error || '').slice(0, 300)}`);
  return { o, parser, tools };
}
try {
  const v = spawnSync(AGY, ['--version'], { encoding: 'utf8' });
  say(`agy ${String(v.stdout).trim() || '(not found)'} at ${AGY}`);
  check(v.status === 0, 'agy runs');
  const brief = [
    '# Brief from the master assistant',
    '',
    'An end-to-end check of the Kriya harness. Do exactly this:',
    '1. Call the upa MCP tool `progress` with text "e2e started".',
    `2. Create the file ${path.join(work, 'hello.txt')} containing the single line: hi from agy`,
    `3. Call the upa MCP tool \`finish\` with status "done", summary "e2e ok", verification "read hello.txt back", outputs ["${path.join(work, 'hello.txt')}"].`,
    '4. Then reply with one short sentence.',
    '',
    PROTOCOL,
    // (Checking this script itself against test/fixtures/fake-agy.mjs: its FAKE lines.)
    ...(process.env.AGY_E2E_EXTRA ? ['', process.env.AGY_E2E_EXTRA] : []),
  ].join('\n');
  const t1 = await turn(1, brief, null);
  check(t1.o.ok && t1.o.kind === 'done', 'turn 1 ended SUCCESS (exit 0, a result event)');
  check(!!t1.parser.threadId, 'turn 1 named its conversation id');
  check(calls.some((c) => c.tool === 'progress' && /e2e started/.test(String(c.args?.text))), 'the upa MCP server got progress("e2e started") with the bearer token from mcp_config.json');
  check(calls.some((c) => c.tool === 'finish' && c.args?.status === 'done'), 'finish(done) arrived');
  check(fs.existsSync(path.join(work, 'hello.txt')) && /hi from agy/.test(fs.readFileSync(path.join(work, 'hello.txt'), 'utf8')), 'hello.txt written in the work folder');
  check(!fs.existsSync(path.join(work, 'GEMINI.md')) && !fs.existsSync(path.join(work, 'AGENTS.md')), 'nothing written into the project folder as rules');
  const t2 = await turn(2, '[master] Which file did you create in the previous turn? Answer with its file name only.', t1.parser.threadId);
  check(t2.o.ok, 'turn 2 (resumed) ended SUCCESS');
  check(t2.parser.threadId === t1.parser.threadId, 'turn 2 kept the same conversation id');
  check(/hello\.txt/i.test(t2.o.text), 'turn 2 remembered turn 1 (named hello.txt)');
} finally {
  mcp.close();
  say(`raw events kept in ${OUT} (turn1.jsonl, turn2.jsonl, .err); the temp folder ${tmp} is removed`);
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (failures.length) {
  console.log(`\nFAILED ${failures.length}: ${failures.join('; ')}\nSend ${OUT} back with this output.`);
  process.exit(1);
}
console.log('\nALL PASSED: the Antigravity harness works end to end on this machine.');
