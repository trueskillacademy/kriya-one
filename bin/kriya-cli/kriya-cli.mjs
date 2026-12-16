// NAT-SHELL1 · `kriya-tool` and `kriya`: a Kriya session's MCP tools and its orchestrator channel as shell commands
// (docs/KRIYA-TOOL.md). Cross-platform Node, no FUSE: an MCP client of the very servers the session was configured with.
//
//   kriya-tool list [--server X]                       the tools this session may use, one line each
//   kriya-tool help <server.tool>                       description and arguments (--schema: the raw JSON schema)
//   kriya-tool call <server.tool> [--arg value …] [--json '{…}' | --json-file f|-]
//   kriya progress "<text>"
//   kriya ask "<question>" [--timeout 30m]              waits for the master's answer and prints it
//   kriya finish --status done|blocked|failed --summary "…" [--summary-file f] [--verification "…" | --verification-file f]
//                [--outputs a,b] [--learnings-file f]
//
// Environment (the session's): UPA_API + UPA_TOKEN (Kriya One's sessions), or KRIYA_MCP_URL + HW_TOKEN (a host
// worker's upa on /hw/mcp). The upa server is called over MCP (POST /mcp), the handler the engine's own MCP client
// calls: the same role filter, guard, approvals, deadlines. The session's other servers (its tools, code-graph) come
// from the cli-only verb kriya_tool_servers and are talked to over MCP as configured (Kriya's tools via the relay).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const EXIT = { ok: 0, toolError: 1, usage: 2, timeout: 3, unreachable: 4 };

export class CliError extends Error {
  constructor(message, code = EXIT.usage) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------- where the session's upa is

/** The session's connection: its token and upa's MCP URL; `rest` is the API base for the cli-only verbs (Kriya One). */
export function sessionEnv(env = process.env) {
  const token = env.UPA_TOKEN || env.HW_TOKEN || '';
  const api = (env.UPA_API || '').replace(/\/+$/, '');
  const mcpUrl = env.KRIYA_MCP_URL || (api ? `${api}/mcp` : '');
  if (!token) throw new CliError('no session token (UPA_TOKEN or HW_TOKEN) in the environment: run this inside a Kriya worker or master session', EXIT.unreachable);
  if (!mcpUrl) throw new CliError('no Kriya server in the environment (UPA_API, or KRIYA_MCP_URL for a host worker)', EXIT.unreachable);
  return { token, mcpUrl, rest: env.UPA_TOKEN && api ? api : '', host: !env.UPA_TOKEN && !!env.HW_TOKEN };
}

/** POST /api/agent/<verb> (the cli-only verbs: same token, same callVerb, never listed as MCP tools). */
export async function restVerb(s, verb, args, timeoutMs = 60_000) {
  if (!s.rest) throw new CliError(`${verb} needs Kriya One's API (UPA_API): not available here`, EXIT.unreachable);
  let r;
  try {
    r = await fetch(`${s.rest}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: JSON.stringify(args ?? {}), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new CliError(`can't reach the Kriya server at ${s.rest}: ${e?.cause?.message ?? e.message}`, EXIT.unreachable);
  }
  const body = await r.json().catch(() => ({}));
  if (r.status === 401) throw new CliError(`the Kriya server refused this session's token (${body.error ?? 401})`, EXIT.unreachable);
  if (!r.ok) throw new CliError(`${verb}: ${body.error ?? `HTTP ${r.status}`}`, EXIT.toolError);
  return body;
}

// ---------------------------------------------------------------- MCP connections

/** The servers this session has: upa first, then its tools (as the server says it was configured). */
export async function sessionServers(s) {
  const out = { upa: { type: 'http', url: s.mcpUrl, headers: { Authorization: `Bearer ${s.token}` } } };
  if (s.rest) {
    const r = await restVerb(s, 'kriya_tool_servers', {});
    for (const [k, v] of Object.entries(r.servers ?? {})) if (k !== 'upa') out[k] = v;
  }
  return out;
}

/** Connect to one server entry (http or stdio, as in an engine's MCP config). */
export async function connect(name, entry, { timeoutMs = 30_000, env = process.env } = {}) {
  const client = new Client({ name: 'kriya-tool', version: '1.0.0' });
  let transport;
  let stderr = '';
  if (entry.type === 'http' || entry.url) {
    transport = new StreamableHTTPClientTransport(new URL(entry.url), { requestInit: { headers: entry.headers ?? {} } });
  } else {
    if (typeof entry.command !== 'string') throw new CliError(`${name}: no command in its entry`, EXIT.unreachable);
    transport = new StdioClientTransport({ command: entry.command, args: entry.args ?? [], env: { ...cleanEnv(env), ...(entry.env ?? {}) }, cwd: entry.cwd, stderr: 'pipe' });
    transport.stderr?.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
  }
  const t = setTimeout(() => transport.close?.().catch(() => {}), timeoutMs);
  try {
    await client.connect(transport);
  } catch (e) {
    const why = stderr.trim().split('\n').slice(-3).join(' | ');
    throw new CliError(`${name}: can't start or reach its MCP server: ${e.message}${why ? ` (${why})` : ''}`, EXIT.unreachable);
  } finally {
    clearTimeout(t);
  }
  return { client, close: () => client.close().catch(() => {}), stderr: () => stderr };
}

const cleanEnv = (env) => Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === 'string'));

async function withServer(name, entry, fn, opts) {
  const c = await connect(name, entry, opts);
  try {
    return await fn(c.client);
  } finally {
    await c.close();
  }
}

/** Every tool of one server (all pages). */
export async function listToolsOf(client) {
  const tools = [];
  let cursor;
  do {
    const r = await client.listTools(cursor ? { cursor } : {});
    tools.push(...(r.tools ?? []));
    cursor = r.nextCursor;
  } while (cursor);
  return tools;
}

// ---------------------------------------------------------------- names, arguments, schemas

/** "server.tool" → { server, tool }; a bare name is looked up among the servers later. */
export function splitName(full) {
  const s = String(full ?? '').trim();
  if (!s) throw new CliError('which tool? e.g. kriya-tool help upa.progress (kriya-tool list shows them)');
  const i = s.indexOf('.');
  return i > 0 ? { server: s.slice(0, i), tool: s.slice(i + 1) } : { server: null, tool: s };
}

/** The first sentence (or line) of a description, for `list`. */
export function firstLine(d, max = 110) {
  const t = String(d ?? '').replace(/\s+/g, ' ').trim();
  const m = t.match(/^(.+?[.!?])(\s|$)/);
  const one = m ? m[1] : t;
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

const typeOf = (p) => {
  if (!p || typeof p !== 'object') return 'any';
  if (Array.isArray(p.type)) return p.type.filter((t) => t !== 'null').join('|');
  if (p.type) return p.type;
  if (p.enum) return 'enum';
  if (p.anyOf || p.oneOf) return (p.anyOf ?? p.oneOf).map(typeOf).filter((t) => t !== 'null').join('|');
  return 'any';
};

/** A JSON schema's properties as readable lines (nested objects and array items indented). */
export function renderSchema(schema, indent = '  ') {
  const props = schema?.properties ?? {};
  const required = new Set(schema?.required ?? []);
  const lines = [];
  for (const [k, p] of Object.entries(props)) {
    let t = typeOf(p);
    if (t === 'array') t = `array of ${typeOf(p.items)}`;
    const bits = [];
    if (required.has(k)) bits.push('required');
    const en = p.enum ?? p.items?.enum;
    if (en) bits.push(`one of ${en.map((x) => JSON.stringify(x)).join(' | ')}`);
    if (p.default !== undefined) bits.push(`default ${JSON.stringify(p.default)}`);
    if (p.minimum !== undefined || p.maximum !== undefined) bits.push(`${p.minimum ?? ''}..${p.maximum ?? ''}`);
    if (p.maxLength !== undefined) bits.push(`≤ ${p.maxLength} chars`);
    lines.push(`${indent}--${k} <${t}>${bits.length ? `  (${bits.join('; ')})` : ''}`);
    if (p.description) lines.push(`${indent}    ${String(p.description).replace(/\s+/g, ' ').trim()}`);
    const nested = p.type === 'object' ? p : p.items?.type === 'object' ? p.items : null;
    if (nested?.properties) lines.push(...renderSchema(nested, `${indent}    `));
  }
  return lines;
}

export function renderHelp(server, tool) {
  const out = [`${server}.${tool.name}`, '', String(tool.description ?? '(no description)').trim(), ''];
  const args = renderSchema(tool.inputSchema);
  out.push(args.length ? 'Arguments:' : 'Arguments: none', ...args);
  out.push('', `Call: kriya-tool call ${server}.${tool.name}${Object.keys(tool.inputSchema?.properties ?? {}).length ? ' --<argument> <value> … (or --json \'{…}\')' : ''}`);
  return out.join('\n');
}

const coerce = (raw, p, name) => {
  const t = typeOf(p);
  if (raw === true) return t.includes('boolean') || t === 'any' ? true : raw;
  const s = String(raw);
  const json = () => {
    try {
      return JSON.parse(s);
    } catch {
      throw new CliError(`--${name}: not valid JSON for a${t === 'object' ? 'n object' : 'n array'}: ${s.slice(0, 80)}`);
    }
  };
  if (t.includes('integer') || t.includes('number')) {
    const n = Number(s);
    if (s.trim() === '' || !Number.isFinite(n)) {
      if (t.includes('string')) return s;
      throw new CliError(`--${name}: a number, not ${JSON.stringify(s)}`);
    }
    return n;
  }
  if (t === 'boolean') {
    if (/^(true|yes|1)$/i.test(s)) return true;
    if (/^(false|no|0)$/i.test(s)) return false;
    throw new CliError(`--${name}: true or false, not ${JSON.stringify(s)}`);
  }
  if (t === 'array') return s.trim().startsWith('[') ? json() : s.split(',').map((x) => x.trim()).filter(Boolean).map((x) => coerce(x, p.items ?? {}, name));
  if (t === 'object') return json();
  return s;
};

/**
 * `--arg value …`, `--arg=value`, `--flag` (true), `--json '{…}'`, `--json-file f` (- for stdin) → the tool's
 * arguments, typed by its schema (numbers, booleans, comma lists or JSON arrays, JSON objects). The flags win over
 * the JSON. A name with dashes matches the schema's underscore name (--draft-id → draft_id).
 */
export function parseArgs(argv, schema, readFile = (f) => (f === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(f, 'utf8'))) {
  const props = schema?.properties ?? {};
  let base = {};
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--') || a === '--') throw new CliError(`unexpected ${JSON.stringify(a)}: arguments are --name value`);
    let [k, v] = a.slice(2).split(/=(.*)/s, 2);
    if (v === undefined) v = i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    if (k === 'json' || k === 'json-file') {
      if (v === true) throw new CliError(`--${k} needs a value`);
      let parsed;
      try {
        parsed = JSON.parse(k === 'json' ? v : readFile(v));
      } catch (e) {
        throw new CliError(`--${k}: not valid JSON (${e.message})`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CliError(`--${k}: a JSON object, e.g. '{"a": 1}'`);
      base = { ...base, ...parsed };
      continue;
    }
    const name = k in props ? k : k.replace(/-/g, '_') in props ? k.replace(/-/g, '_') : k;
    const p = props[name] ?? {};
    const val = coerce(v, p, name);
    if (name in flags && typeOf(p) === 'array') flags[name] = [...flags[name], ...(Array.isArray(val) ? val : [val])];
    else flags[name] = val;
  }
  return { ...base, ...flags };
}

// ---------------------------------------------------------------- results

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'application/pdf': 'pdf' };

/** The folder images and other binary results go to (printed as paths). */
export const outDir = (env = process.env) => env.KRIYA_TOOL_OUT || path.join(os.tmpdir(), 'kriya-tool');

/** A tool result as text: text as is, images/audio/blobs saved to files (their paths printed), structured content as JSON. */
export function renderResult(r, { dir = outDir(), now = Date.now() } = {}) {
  const lines = [];
  let n = 0;
  const save = (data, mime, hint = 'result') => {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `${hint}-${now}-${++n}.${EXT[mime] ?? 'bin'}`);
    fs.writeFileSync(f, Buffer.from(String(data), 'base64'));
    return f;
  };
  for (const c of r?.content ?? []) {
    if (c.type === 'text') lines.push(c.text);
    else if (c.type === 'image' || c.type === 'audio') lines.push(`[${c.type} ${c.mimeType ?? ''} saved: ${save(c.data, c.mimeType, c.type)}]`);
    else if (c.type === 'resource') {
      const res = c.resource ?? {};
      if (typeof res.text === 'string') lines.push(res.text);
      else if (res.blob) lines.push(`[resource ${res.uri ?? ''} ${res.mimeType ?? ''} saved: ${save(res.blob, res.mimeType, 'resource')}]`);
    } else if (c.type === 'resource_link') lines.push(`[resource ${c.uri}${c.name ? ` (${c.name})` : ''}]`);
    else lines.push(JSON.stringify(c));
  }
  if (!lines.length && r?.structuredContent !== undefined) lines.push(JSON.stringify(r.structuredContent, null, 2));
  return lines.join('\n');
}

// ---------------------------------------------------------------- commands

const takeFlag = (argv, name) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) {
    const j = argv.findIndex((a) => a.startsWith(`--${name}=`));
    if (j < 0) return undefined;
    const v = argv[j].slice(name.length + 3);
    argv.splice(j, 1);
    return v;
  }
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) throw new CliError(`--${name} needs a value`);
  argv.splice(i, 2);
  return v;
};

const takeAllFlags = (argv, name) => {
  const out = [];
  for (;;) {
    const v = takeFlag(argv, name);
    if (v === undefined) break;
    out.push(v);
  }
  return out;
};

/** Connect to the server that owns `full` and keep the connection open until the caller closes it (single spawn). */
async function openTool(servers, full, opts) {
  const { server, tool } = splitName(full);
  const names = server ? [server] : Object.keys(servers);
  if (server && !servers[server]) throw new CliError(`no server ${server} in this session (it has: ${Object.keys(servers).join(', ')})`);
  for (const name of names) {
    let conn;
    try {
      conn = await connect(name, servers[name], opts);
      const hit = (await listToolsOf(conn.client)).find((t) => t.name === tool) ?? null;
      if (hit) return { server: name, tool: hit, client: conn.client, close: conn.close };
      await conn.close();
    } catch (e) {
      await conn?.close?.();
      if (server) throw e;
    }
  }
  throw new CliError(`no tool ${full} in this session (kriya-tool list shows them)`);
}

export async function cmdList(argv, io, env) {
  const a = [...argv];
  const only = takeFlag(a, 'server');
  if (a.length) throw new CliError(`unexpected ${JSON.stringify(a[0])}`);
  const s = sessionEnv(env);
  const servers = await sessionServers(s);
  if (only && !servers[only]) throw new CliError(`no server ${only} in this session (it has: ${Object.keys(servers).join(', ')})`);
  const names = only ? [only] : Object.keys(servers);
  const results = await Promise.all(
    names.map(async (name) => {
      try {
        return { name, tools: await withServer(name, servers[name], listToolsOf, { timeoutMs: 30_000, env }) };
      } catch (e) {
        return { name, error: e.message };
      }
    }),
  );
  let failed = 0;
  for (const r of results) {
    if (r.error) {
      failed++;
      io.err(`# ${r.name}: unavailable: ${r.error}`);
      continue;
    }
    for (const t of r.tools) io.out(`${r.name}.${t.name} — ${firstLine(t.description)}`);
    if (servers[r.name].withheld?.length) io.err(`# ${r.name}: started without ${servers[r.name].withheld.join(', ')} (secrets commands may not use: allow them in Settings, or use it as an MCP tool)`);
  }
  return failed === results.length && results.length ? EXIT.unreachable : EXIT.ok;
}

export async function cmdHelp(argv, io, env) {
  const raw = argv.includes('--schema');
  const name = argv.filter((a) => a !== '--schema')[0];
  if (!name) return io.out(USAGE_TOOL), EXIT.ok;
  const s = sessionEnv(env);
  const found = await openTool(await sessionServers(s), name, { env });
  try {
    io.out(raw ? JSON.stringify(found.tool.inputSchema ?? {}, null, 2) : renderHelp(found.server, found.tool));
  } finally {
    await found.close();
  }
  return EXIT.ok;
}

export async function cmdCall(argv, io, env) {
  const [name, ...rest] = argv;
  if (!name || name.startsWith('--')) throw new CliError('usage: kriya-tool call <server.tool> [--arg value …] [--json \'{…}\' | --json-file f]');
  const s = sessionEnv(env);
  const servers = await sessionServers(s);
  const found = await openTool(servers, name, { env });
  let r;
  try {
    const args = parseArgs(rest, found.tool.inputSchema);
    r = await found.client.callTool({ name: found.tool.name, arguments: args }, undefined, { timeout: 20 * 60_000, resetTimeoutOnProgress: true });
  } finally {
    await found.close();
  }
  const text = renderResult(r, { dir: outDir(env) });
  if (r.isError) {
    io.err(text);
    return EXIT.toolError;
  }
  if (text) io.out(text);
  return EXIT.ok;
}

/** One upa verb over MCP (progress, finish …): the same tools/call the engine's MCP client makes. */
export async function upaCall(s, name, args, env = process.env) {
  const r = await withServer('upa', { type: 'http', url: s.mcpUrl, headers: { Authorization: `Bearer ${s.token}` } }, (client) => client.callTool({ name, arguments: args }, undefined, { timeout: 20 * 60_000 }), { env });
  return { text: renderResult(r, { dir: outDir(env) }), isError: !!r.isError };
}

/** "90", "90s", "30m", "2h" → seconds. */
export function parseDuration(v) {
  const m = String(v ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*(s|m|h)?$/i);
  if (!m) throw new CliError(`--timeout: a duration like 90s, 30m or 2h, not ${JSON.stringify(v)}`);
  return Math.round(Number(m[1]) * ({ s: 1, m: 60, h: 3600 }[(m[2] ?? 's').toLowerCase()]));
}

const readText = (f) => {
  try {
    return f === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(f, 'utf8');
  } catch (e) {
    throw new CliError(`can't read ${f}: ${e.message}`);
  }
};

/** A learnings file: a JSON array ([{text, tags?}] or strings), else one learning per paragraph. */
export function parseLearnings(text) {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith('[')) {
    let a;
    try {
      a = JSON.parse(t);
    } catch (e) {
      throw new CliError(`--learnings-file: not valid JSON (${e.message})`);
    }
    return a.map((x) => (typeof x === 'string' ? { text: x } : { text: String(x.text ?? ''), ...(Array.isArray(x.tags) ? { tags: x.tags.map(String) } : {}) })).filter((x) => x.text.trim());
  }
  return t.split(/\n\s*\n/).map((p) => ({ text: p.replace(/^\s*[-*]\s+/, '').trim() })).filter((x) => x.text);
}

export function finishArgs(argv) {
  const a = [...argv];
  const status = takeFlag(a, 'status');
  const summary = takeFlag(a, 'summary');
  const summaryFile = takeFlag(a, 'summary-file');
  const verification = takeFlag(a, 'verification');
  const verificationFile = takeFlag(a, 'verification-file');
  const outputsList = takeAllFlags(a, 'outputs');
  const learningsFile = takeFlag(a, 'learnings-file');
  if (a.length) throw new CliError(`unexpected ${JSON.stringify(a[0])}`);
  if (!['done', 'blocked', 'failed'].includes(status ?? '')) throw new CliError('--status done, blocked or failed');
  const sum = [summary, summaryFile ? readText(summaryFile) : undefined].filter((x) => x !== undefined).join('\n\n').trim();
  if (!sum) throw new CliError('--summary "…" (or --summary-file f): what you did and found');
  const ver = [verification, verificationFile ? readText(verificationFile) : undefined].filter((x) => x !== undefined).join('\n\n').trim();
  const out = { status, summary: sum, verification: ver };
  const outputs = outputsList.flatMap((o) => o.split(',')).map((x) => x.trim()).filter(Boolean);
  if (outputs.length) out.outputs = outputs;
  if (learningsFile) out.learnings = parseLearnings(readText(learningsFile));
  return out;
}

export async function cmdProgress(argv, io, env) {
  const text = argv.join(' ').trim();
  if (!text) throw new CliError('usage: kriya progress "<one line>"');
  return report(await upaCall(sessionEnv(env), 'progress', { text }, env), io);
}

export async function cmdFinish(argv, io, env) {
  return report(await upaCall(sessionEnv(env), 'finish', finishArgs(argv), env), io);
}

function report(r, io) {
  if (r.isError) {
    io.err(r.text);
    return EXIT.toolError;
  }
  io.out(r.text);
  return EXIT.ok;
}

/**
 * `kriya ask`: the question to the master (ask_master), then wait for the answer in chunks (ask_master_wait), print
 * it and say it was taken (ack). Past --timeout: stop waiting (give_up), so the answer arrives as the next message.
 */
export async function cmdAsk(argv, io, env, { chunkS = 60 } = {}) {
  const a = [...argv];
  const t = takeFlag(a, 'timeout');
  const total = t === undefined ? 30 * 60 : parseDuration(t);
  const question = a.join(' ').trim();
  if (!question) throw new CliError('usage: kriya ask "<question>" [--timeout 30m]');
  const s = sessionEnv(env);
  const wait = async (args) => {
    if (s.rest) return restVerb(s, 'ask_master_wait', args, ((args.timeout_s ?? 0) + 60) * 1000);
    const r = await upaCall(s, 'ask_master_wait', args, env);
    if (r.isError) throw new CliError(r.text, EXIT.toolError);
    return JSON.parse(r.text);
  };
  const end = Date.now() + total * 1000;
  let first = true;
  while (true) {
    const left = Math.max(1, Math.min(chunkS, Math.ceil((end - Date.now()) / 1000)));
    const r = await wait(first ? { question, timeout_s: left } : { timeout_s: left });
    first = false;
    if (r.answered) {
      await wait({ ack: true }).catch(() => {});
      io.out(r.answer);
      return EXIT.ok;
    }
    if (Date.now() >= end) {
      await wait({ give_up: true }).catch(() => {});
      io.err(`kriya ask: no answer within ${total} s. The question stays with the master; end your turn and the answer arrives as your next message.`);
      return EXIT.timeout;
    }
  }
}

export const USAGE_TOOL = `kriya-tool: this session's tools as shell commands (the same tools, approvals and checks as its MCP tools)

  kriya-tool list [--server X]          the tools you may use, one line each (server.tool — what it does)
  kriya-tool help <server.tool>         its description and arguments (--schema: the raw JSON schema)
  kriya-tool call <server.tool> [--arg value …] [--json '{…}' | --json-file f|-]
                                        call it; prints the result (images are saved, their paths printed)

Arguments are typed by the tool's schema: numbers, true/false, comma lists or JSON arrays, JSON objects.
Exit status: 0 ok, 1 the tool said error, 2 usage, 4 the session's Kriya server is unreachable.
Docs: docs/KRIYA-TOOL.md`;

export const USAGE_KRIYA = `kriya: report to the master from the shell (the progress / ask_master / finish tools)

  kriya progress "<one line>"           where you are, at milestones
  kriya ask "<question>" [--timeout 30m]
                                        ask the master and wait for the answer (printed); on timeout (exit 3)
                                        end your turn: the answer then arrives as your next message
  kriya finish --status done|blocked|failed --summary "…" [--summary-file f]
               [--verification "…" | --verification-file f] [--outputs /abs/a,/abs/b] [--learnings-file f]
                                        exactly once, at the end

Other tools: kriya-tool list, kriya-tool help <server.tool>, kriya-tool call <server.tool> …`;

const COMMANDS = {
  'kriya-tool': { list: cmdList, help: cmdHelp, call: cmdCall },
  kriya: { progress: cmdProgress, ask: cmdAsk, finish: cmdFinish },
};

/** Run one command line; returns the exit status. `io` takes the output (tests), stdout/stderr by default. */
export async function main(prog, argv, io = { out: (s) => process.stdout.write(`${s}\n`), err: (s) => process.stderr.write(`${s}\n`) }, env = process.env) {
  const usage = prog === 'kriya' ? USAGE_KRIYA : USAGE_TOOL;
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || (cmd === 'help' && prog === 'kriya')) return io.out(usage), EXIT.ok;
  // `kriya tool …` = `kriya-tool …`
  if (prog === 'kriya' && cmd === 'tool') return main('kriya-tool', rest, io, env);
  const fn = COMMANDS[prog]?.[cmd];
  if (!fn) {
    io.err(`${prog}: unknown command ${JSON.stringify(cmd)}\n\n${usage}`);
    return EXIT.usage;
  }
  try {
    return await fn(rest, io, env);
  } catch (e) {
    io.err(`${prog} ${cmd}: ${e.message}`);
    return e instanceof CliError ? e.code : EXIT.toolError;
  }
}

