import fs from 'node:fs';
import path from 'node:path';
import { codeCalls } from './opencodeproto.ts';

// WT3 (0.4.15): "How it was done" and the Transcript for every engine, not only Claude Code. Codex, Antigravity,
// OpenCode, Pi and Qwen Code each write one turn's events as JSON lines (turn.jsonl, which Kriya follows:
// codexproto.ts followTurn) and start that file anew each turn. So:
//  1. turnRecorder() keeps every turn as Kriya follows it, with the time it saw each line, in the worker's steps.jsonl
//     (a container worker: its state folder; a host worker: Kriya's own copy, paths.hostWorkerDir): a turn marker (its
//     start and prompt), the events, its end. A turn followed again after a restart of Kriya isn't kept twice.
//  2. claudeLines() turns those events into the lines of a Claude Code session (assistant tool_use, user tool_result,
//     text, usage), with each engine's tool names and inputs mapped to Claude Code's (Read, Write, Edit, Bash, Glob,
//     Grep, WebFetch, WebSearch, TodoWrite, mcp__<server>__<tool>). The Transcript (workertranscript.ts parse) and the
//     timeline (workertimeline.ts summarize) then read them unchanged: the same rows, grouping, counts, denied and
//     failed, times.
// Times: the engine's own when it has them (Antigravity's "Created At"/"Completed At" and step durations, OpenCode's
// part times, Pi's message times), else when Kriya saw the line, else the turn's start. A worker from before 0.4.15
// has no steps.jsonl: its last turn (turn.jsonl) is read the same way (engineSession).

export type EngineHarness = 'codex' | 'agy' | 'opencode' | 'pi' | 'qwen';
export const ENGINE_HARNESSES: EngineHarness[] = ['codex', 'agy', 'opencode', 'pi', 'qwen'];
export const isEngineHarness = (h: unknown): h is EngineHarness => ENGINE_HARNESSES.includes(h as EngineHarness);
export const ENGINE_LABEL: Record<EngineHarness, string> = { codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', pi: 'Pi', qwen: 'Qwen Code' };
/** WT3: what a step list that isn't there says, in both views (never an empty page). */
export const NO_STEPS_NOTE = (engine: string) => `The step list isn't available for ${engine} workers yet; the Screen tab shows what it did.`;

/** One turn: its start (ms), the prompt it was sent (when kept), its events (with the time Kriya saw each), its end. */
export type Turn = { at: number; end?: number; code?: number | null; prompt?: string; cut?: boolean; lines: { t?: number; e: any }[] };

/** A session file is never kept past this (the turn says so: cut). */
export const STEPS_MAX = 32 * 1024 * 1024;
const PROMPT_MAX = 8000;
export const STEPS_FILE = 'steps.jsonl';

export type Recorder = { line(l: string, t?: number): void; end(code: number | null, t?: number): void };

/**
 * Keeps one turn in `file` as it is followed. `prompt` null: a turn followed again (Kriya restarted mid-turn), whose
 * lines up to where the file has them are not kept again. Never throws: a turn runs whether it is kept or not.
 */
export function turnRecorder(file: string, sentAt: number, prompt: string | null, max = STEPS_MAX): Recorder {
  let size = 0;
  let skip = 0;
  let cut = false;
  let ok = true;
  const write = (o: unknown) => {
    if (!ok) return;
    const s = JSON.stringify(o) + '\n';
    try {
      fs.appendFileSync(file, s, { mode: 0o600 });
      size += Buffer.byteLength(s);
    } catch (e) {
      ok = false;
      console.error(`steps ${file}: ${(e as Error).message}`);
    }
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    size = Buffer.byteLength(raw);
    const last = readTurns(raw).at(-1);
    if (last && last.at === sentAt) {
      skip = last.lines.length;
      cut = !!last.cut;
    } else write({ k: 'turn', at: sentAt, ...(prompt ? { prompt: prompt.length > PROMPT_MAX ? `${prompt.slice(0, PROMPT_MAX - 1)}…` : prompt } : {}) });
  } catch (e) {
    ok = false;
    console.error(`steps ${file}: ${(e as Error).message}`);
  }
  return {
    line(l, t = Date.now()) {
      if (skip > 0) return void skip--;
      if (cut) return;
      let e: unknown;
      try {
        e = JSON.parse(l);
      } catch {
        return;
      }
      const s = JSON.stringify({ k: 'ev', t, e });
      if (size + s.length + 1 > max) {
        cut = true;
        write({ k: 'cut', at: t });
        return;
      }
      write({ k: 'ev', t, e });
    },
    end(code, t = Date.now()) {
      write({ k: 'end', at: t, code });
    },
  };
}

function readTurns(raw: string): Turn[] {
  const turns: Turn[] = [];
  for (const l of raw.split('\n')) {
    if (!l.trim()) continue;
    let r: any;
    try {
      r = JSON.parse(l);
    } catch {
      continue;
    }
    if (r?.k === 'turn' && typeof r.at === 'number') turns.push({ at: r.at, ...(typeof r.prompt === 'string' ? { prompt: r.prompt } : {}), lines: [] });
    else if (!turns.length) continue;
    else if (r?.k === 'ev' && r.e && typeof r.e === 'object') turns.at(-1)!.lines.push({ ...(typeof r.t === 'number' ? { t: r.t } : {}), e: r.e });
    else if (r?.k === 'end') Object.assign(turns.at(-1)!, { end: typeof r.at === 'number' ? r.at : undefined, code: typeof r.code === 'number' ? r.code : null });
    else if (r?.k === 'cut') turns.at(-1)!.cut = true;
  }
  return turns;
}

/** The turns kept in a session file (none when there is none). */
export function readSteps(file: string): Turn[] {
  try {
    return readTurns(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

/** One turn's turn.jsonl as it is (no times seen), started at `at`. */
export function rawTurn(lines: string[], at: number): Turn {
  const out: Turn['lines'] = [];
  for (const l of lines) {
    try {
      const e = JSON.parse(l);
      if (e && typeof e === 'object') out.push({ e });
    } catch {}
  }
  return { at, lines: out };
}

/**
 * A worker's session as Claude Code lines: its steps.jsonl in `dir` when Kriya kept one, else its last turn
 * (turn.jsonl, a worker from before 0.4.15), started at `anchor` (the worker's start). [] when there is neither. dir
 * null: no turn.jsonl here (the worker runs on another machine).
 */
export function engineSession(harness: EngineHarness, dir: string | null, anchor: number, stepsFile = dir ? path.join(dir, STEPS_FILE) : ''): string[] {
  const kept = stepsFile ? readSteps(stepsFile) : [];
  if (kept.length) return claudeLines(harness, kept);
  if (!dir) return [];
  let raw = '';
  try {
    raw = fs.readFileSync(path.join(dir, 'turn.jsonl'), 'utf8');
  } catch {
    return [];
  }
  const lines = raw.split('\n').filter((l) => l.trim());
  return lines.length ? claudeLines(harness, [rawTurn(lines, anchor)]) : [];
}

// ---------------------------------------------------------------- Claude Code lines

const iso = (ms: number) => new Date(ms).toISOString();
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));
const spaced = (s: string) => s.replace(/[_-]+/g, ' ').trim();

type Call = { name: string; input: Record<string, unknown> };

class Out {
  lines: string[] = [];
  private u = 0;
  private turn: number;
  constructor(turn: number) {
    this.turn = turn;
  }
  private push(o: unknown) {
    this.lines.push(JSON.stringify(o));
  }
  mark(ms: number) {
    this.push({ type: 'system', subtype: 'kriya_turn', timestamp: iso(ms) });
  }
  user(ms: number, text: string) {
    this.push({ type: 'user', timestamp: iso(ms), message: { role: 'user', content: text } });
  }
  text(ms: number, text: string) {
    if (text.trim()) this.push({ type: 'assistant', timestamp: iso(ms), message: { role: 'assistant', content: [{ type: 'text', text }] } });
  }
  tool(ms: number, id: string, c: Call) {
    this.push({ type: 'assistant', timestamp: iso(ms), message: { role: 'assistant', content: [{ type: 'tool_use', id: `${this.turn}:${id}`, name: c.name, input: c.input }] } });
  }
  result(ms: number, id: string, text: string, error: boolean) {
    this.push({ type: 'user', timestamp: iso(ms), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `${this.turn}:${id}`, content: text, is_error: error }] } });
  }
  usage(ms: number, input: number, output: number) {
    if (!input && !output) return;
    this.push({ type: 'assistant', timestamp: iso(ms), message: { id: `kriya-usage-${this.turn}-${this.u++}`, role: 'assistant', content: [], usage: { input_tokens: input, output_tokens: output } } });
  }
}

/** A command's result as Claude Code words it: "Exit code N" first when it failed. */
const exitText = (code: number | null, out: string) => (code ? `Exit code ${code}\n${out}` : out);
const mcp = (server: string, tool: string, input: unknown): Call => ({ name: `mcp__${server}__${tool}`, input: input && typeof input === 'object' ? (input as Record<string, unknown>) : {} });

/** Every turn's events as Claude Code lines (each turn opens with its prompt, or a marker of its start). */
export function claudeLines(harness: EngineHarness, turns: Turn[]): string[] {
  const out: string[] = [];
  turns.forEach((turn, i) => {
    const o = new Out(i);
    if (turn.prompt) o.user(turn.at, turn.prompt);
    else o.mark(turn.at);
    CONVERT[harness](turn, o);
    if (turn.end) o.mark(turn.end);
    out.push(...o.lines);
  });
  return out;
}

const CONVERT: Record<EngineHarness, (t: Turn, o: Out) => void> = { agy, codex, opencode, pi, qwen };

// ---- Antigravity (agy --output-format stream-json: init, step_update {step_index, state, step_type, tool_info}, result)

const AGY_PATH = (a: any) => str(a.Path ?? a.AbsolutePath ?? a.TargetFile ?? a.File ?? a.FilePath ?? a.path ?? a.file_path);

function agyCall(name: string, a: any): Call {
  switch (name) {
    case 'read_file':
    case 'view_file':
    case 'view_file_outline':
    case 'view_code_item':
      return { name: 'Read', input: { file_path: AGY_PATH(a) } };
    case 'write_file':
    case 'write_to_file':
      return { name: 'Write', input: { file_path: AGY_PATH(a) } };
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content':
    case 'sed_file':
      return { name: 'Edit', input: { file_path: AGY_PATH(a) } };
    case 'run_command':
      return { name: 'Bash', input: { command: str(a.CommandLine ?? a.command ?? a.commandLine) } };
    case 'list_dir':
      return { name: 'LS', input: { path: str(a.DirectoryPath ?? a.Path ?? a.path) } };
    case 'find_by_name':
      return { name: 'Glob', input: { pattern: str(a.Pattern ?? a.pattern), path: str(a.SearchDirectory ?? '') } };
    case 'grep_search':
      return { name: 'Grep', input: { pattern: str(a.Query ?? a.query ?? a.pattern), path: str(a.SearchPath ?? '') } };
    case 'search_web':
      return { name: 'WebSearch', input: { query: str(a.query ?? a.Query) } };
    case 'read_url_content':
      return { name: 'WebFetch', input: { url: str(a.Url ?? a.url) } };
    case 'update_steps':
      return { name: 'TodoWrite', input: {} };
    case 'call_mcp_tool':
      return mcp(str(a.ServerName), str(a.ToolName), a.Arguments);
    case 'open_browser_url':
      return mcp('web-browser', 'browser_open', { url: str(a.Url ?? a.url) });
    case 'capture_browser_screenshot':
      return mcp('web-browser', 'browser_screenshot', {});
    case 'read_browser_page':
    case 'browser_get_dom':
      return mcp('web-browser', 'browser_read', {});
    case 'invoke_subagent':
    case 'browser_subagent':
      return { name: 'Agent', input: { description: str(a.Task ?? a.task ?? a.Role ?? a.description ?? 'a subagent') } };
  }
  // An MCP tool named for itself, mcp_<server>_<tool> (Kriya's server names have "-", never "_").
  const m = name.match(/^mcp_([A-Za-z0-9-]+)_(.+)$/);
  if (m) return mcp(m[1]!, m[2]!, a);
  return { name: spaced(name), input: a && typeof a === 'object' ? a : {} };
}

type AgyStep = { idx: number; type: string; name?: string; params?: any; state: string; output?: string; error?: string; dur: number; seen?: number; done?: number; text: string; subagent?: any };

function agy(turn: Turn, o: Out) {
  const steps = new Map<number, AgyStep>();
  let usage: { input: number; output: number } | null = null;
  let sum = { input: 0, output: 0 };
  let resultAt: number | undefined;
  for (const { t, e } of turn.lines) {
    if (e?.event === 'result') {
      const u = e.result?.usage;
      if (u) usage = { input: Number(u.input_tokens) || 0, output: (Number(u.output_tokens) || 0) + (Number(u.thinking_tokens) || 0) };
      resultAt = t;
      continue;
    }
    if (e?.event !== 'step_update') continue;
    const b = e.step_update ?? {};
    const idx = Number(b.step_index);
    if (!Number.isFinite(idx)) continue;
    let s = steps.get(idx);
    if (!s) steps.set(idx, (s = { idx, type: String(b.step_type ?? ''), state: '', dur: 0, text: '' }));
    s.state = String(b.state ?? s.state);
    if (t !== undefined && s.seen === undefined) s.seen = t;
    const ti = b.tool_info ?? {};
    if (b.tool_name || ti.name) s.name = String(ti.name ?? b.tool_name);
    if (ti.parameters !== undefined) s.params = ti.parameters;
    if (b.subagent_info) s.subagent = b.subagent_info;
    if (typeof b.text_delta === 'string') s.text += b.text_delta;
    if (s.state === 'DONE' || s.state === 'ERROR') {
      s.done = t;
      s.dur = Number(b.duration_seconds) || 0;
      if (ti.output !== undefined) s.output = str(ti.output);
      if (ti.error) s.error = str(ti.error.message ?? ti.error);
      if (b.step_type === 'agent_response' && b.usage) sum = { input: sum.input + (Number(b.usage.input_tokens) || 0), output: sum.output + (Number(b.usage.output_tokens) || 0) + (Number(b.usage.thinking_tokens) || 0) };
    }
  }
  // Times: Antigravity's own (Created At / Completed At of a command or a plan update), else when Kriya saw the step,
  // else from the durations: the tool calls of one response run side by side, from when that response ended.
  const own = (s: AgyStep) => ({ created: Date.parse(s.output?.match(/^Created At: (\S+)/m)?.[1] ?? ''), completed: Date.parse(s.output?.match(/^Completed At: (\S+)/m)?.[1] ?? '') });
  const seenStart = (s: AgyStep) => (s.seen !== undefined && (s.done === undefined || s.done > s.seen) ? s.seen : s.done !== undefined ? s.done - s.dur * 1000 : undefined);
  let clock = turn.at;
  let batch: AgyStep[] = [];
  const flush = () => {
    if (!batch.length) return;
    const anchors = batch.map((s) => own(s).created).filter(Number.isFinite);
    const from = anchors.length ? Math.min(...anchors) : clock;
    let to = from;
    for (const s of batch) {
      const { created, completed } = own(s);
      const start = Number.isFinite(created) ? created : seenStart(s) ?? from;
      const end = Number.isFinite(completed) ? completed : s.done ?? start + s.dur * 1000;
      const sub = s.subagent?.subagents?.[0];
      const call = s.type === 'subagent' && !s.params ? { name: 'Agent', input: { description: str(sub?.role ?? sub?.type_name ?? 'a subagent') } } : agyCall(s.name ?? 'tool', s.params ?? {});
      const id = `s${s.idx}`;
      o.tool(start, id, call);
      if (s.state === 'ERROR') o.result(end, id, s.error || 'failed', true);
      else if (s.state !== 'DONE') continue;
      else if (s.name === 'run_command') {
        const code = num(Number(s.output?.match(/Command exited with code (-?\d+)/)?.[1]));
        const body = (s.output ?? '').split(/\n\s*Command output:\n/)[1] ?? (s.output ?? '').replace(/^(Created|Completed) At: .*\n/gm, '');
        o.result(end, id, exitText(code, body.replace(/\r/g, '')), !!code);
      } else o.result(end, id, (s.output ?? '').replace(/^(Created|Completed) At: .*\n/gm, ''), false);
      to = Math.max(to, end);
    }
    clock = Math.max(clock, to);
    batch = [];
  };
  for (const s of [...steps.values()].sort((a, b) => a.idx - b.idx)) {
    if (s.type === 'tool' || s.type === 'subagent') {
      batch.push(s);
      continue;
    }
    flush();
    const over = s.state === 'DONE' || s.state === 'ERROR';
    const start = seenStart(s) ?? clock;
    const end = s.done ?? start + s.dur * 1000;
    if (s.type === 'agent_response' && over) o.text(end, s.text);
    if (over) clock = Math.max(clock, end);
  }
  flush();
  const u = usage ?? (sum.input || sum.output ? sum : null);
  if (u) o.usage(resultAt ?? clock, u.input, u.output);
}

// ---- Codex (codex exec --json: thread.started, item.started / item.completed {command_execution, file_change, …})

/** `/bin/bash -lc '<script>'`: the script (Codex runs every command so). */
export function unwrapShell(cmd: string): string {
  const m = cmd.match(/^(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh\s+-l?c\s+([\s\S]+)$/);
  if (!m) return cmd;
  const w = m[1]!.trim();
  if (w.length >= 2 && w[0] === "'" && w.endsWith("'")) return w.slice(1, -1).replace(/'\\''/g, "'");
  if (w.length >= 2 && w[0] === '"' && w.endsWith('"')) return w.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
  return w;
}

function codexCalls(item: any): { id: string; call: Call }[] {
  const id = str(item.id);
  switch (item?.type) {
    case 'command_execution':
      return [{ id, call: { name: 'Bash', input: { command: unwrapShell(str(item.command)) } } }];
    case 'file_change':
      return (Array.isArray(item.changes) ? item.changes : []).map((c: any, k: number) => ({
        id: `${id}#${k}`,
        call: c?.kind === 'delete' ? { name: 'Bash', input: { command: `rm ${str(c.path)}` } } : { name: c?.kind === 'add' ? 'Write' : 'Edit', input: { file_path: str(c?.path) } },
      }));
    case 'mcp_tool_call':
      return [{ id, call: mcp(str(item.server), str(item.tool), item.arguments) }];
    case 'web_search':
      return [{ id, call: { name: 'WebSearch', input: { query: str(item.query) } } }];
    case 'todo_list':
      return [{ id, call: { name: 'TodoWrite', input: {} } }];
  }
  return [];
}

function codexResult(item: any): { text: string; error: boolean } {
  const bad = item.status === 'failed' || item.status === 'declined';
  switch (item.type) {
    case 'command_execution': {
      const code = num(item.exit_code);
      const out = str(item.aggregated_output);
      if (item.status === 'declined') return { text: `Not allowed by Codex's sandbox: ${out}`.trim(), error: true };
      return { text: exitText(code ?? (bad ? 1 : 0), out), error: bad || !!code };
    }
    case 'file_change':
      return { text: bad ? `The change wasn't made (${item.status})` : 'Done', error: bad };
    case 'mcp_tool_call': {
      if (item.error) return { text: str(item.error.message ?? item.error), error: true };
      const c = item.result?.content;
      const text = Array.isArray(c) ? c.map((x: any) => (x?.type === 'text' ? str(x.text) : '')).join('\n') : str(item.result ?? '');
      return { text, error: bad };
    }
  }
  return { text: '', error: bad };
}

function codex(turn: Turn, o: Out) {
  const started = new Set<string>();
  let clock = turn.at;
  for (const { t, e } of turn.lines) {
    const ms = t ?? clock;
    clock = Math.max(clock, ms);
    if (e?.type === 'turn.completed' && e.usage) o.usage(ms, Number(e.usage.input_tokens) || 0, Number(e.usage.output_tokens) || 0);
    if (e?.type !== 'item.started' && e?.type !== 'item.completed') continue;
    const item = e.item ?? {};
    if (item.type === 'agent_message') {
      if (e.type === 'item.completed') o.text(ms, str(item.text));
      continue;
    }
    const calls = codexCalls(item);
    for (const c of calls) {
      if (!started.has(c.id)) o.tool(ms, c.id, c.call), started.add(c.id);
    }
    if (e.type === 'item.completed' && calls.length) {
      const r = codexResult(item);
      for (const c of calls) o.result(ms, c.id, r.text, r.error);
    }
  }
}

// ---- OpenCode (opencode run --format json: text, tool_use {part: {tool, state: {status, input, output, time}}}, step_finish)

function opencodeCalls(tool: string, a: any): Call[] {
  const fp = str(a.filePath ?? a.path ?? a.file_path);
  switch (tool) {
    case 'bash':
    case 'shell':
      return [{ name: 'Bash', input: { command: str(a.command), ...(a.description ? { description: str(a.description) } : {}) } }];
    case 'read':
      return [{ name: 'Read', input: { file_path: fp } }];
    case 'write':
      return [{ name: 'Write', input: { file_path: fp } }];
    case 'edit':
    case 'patch':
    case 'multiedit':
      return [{ name: 'Edit', input: { file_path: fp } }];
    case 'glob':
      return [{ name: 'Glob', input: { pattern: str(a.pattern) } }];
    case 'grep':
      return [{ name: 'Grep', input: { pattern: str(a.pattern), path: str(a.path ?? '') } }];
    case 'list':
      return [{ name: 'LS', input: { path: str(a.path ?? '') } }];
    case 'todowrite':
    case 'todoread':
      return [{ name: 'TodoWrite', input: {} }];
    case 'webfetch':
      return [{ name: 'WebFetch', input: { url: str(a.url) } }];
    case 'websearch':
      return [{ name: 'WebSearch', input: { query: str(a.query) } }];
    case 'task':
      return [{ name: 'Agent', input: { description: str(a.description ?? a.prompt) } }];
    case 'execute': {
      // V2's code mode: a script calling MCP tools, each a step.
      const calls = codeCalls(a.code);
      return calls.length ? calls.map(([s, t]) => mcp(s, t, {})) : [{ name: 'Execute', input: {} }];
    }
  }
  const i = tool.indexOf('_');
  if (i > 0) return [mcp(tool.slice(0, i), tool.slice(i + 1), a)];
  return [{ name: spaced(tool), input: a && typeof a === 'object' ? a : {} }];
}

function opencode(turn: Turn, o: Out) {
  let clock = turn.at;
  let tokens = { input: 0, output: 0 };
  for (const { t, e } of turn.lines) {
    const ms = num(e?.timestamp) ?? t ?? clock;
    clock = Math.max(clock, ms);
    const part = e?.part ?? {};
    if (e?.type === 'text') o.text(ms, str(part.text));
    else if (e?.type === 'step_finish') {
      const tk = part.tokens ?? {};
      tokens = { input: tokens.input + (Number(tk.input) || 0) + (Number(tk.cache?.read) || 0) + (Number(tk.cache?.write) || 0), output: tokens.output + (Number(tk.output) || 0) + (Number(tk.reasoning) || 0) };
    } else if (e?.type === 'tool_use') {
      const st = part.state ?? {};
      const start = num(st.time?.start) ?? ms;
      const end = num(st.time?.end) ?? ms;
      const id = str(part.callID ?? part.id);
      // Code mode (execute): the calls its script made, as OpenCode lists them, each with its own status.
      const made: any[] | null = part.tool === 'execute' && Array.isArray(st.metadata?.metadata?.toolCalls) && st.metadata.metadata.toolCalls.length ? st.metadata.metadata.toolCalls : null;
      const calls = made
        ? made.map((c): Call => {
            const n = str(c?.tool);
            const dot = n.indexOf('.');
            return dot > 0 ? mcp(n.slice(0, dot), n.slice(dot + 1), c?.input) : { name: n === 'search' ? 'tool search' : spaced(n), input: c?.input && typeof c.input === 'object' ? c.input : {} };
          })
        : opencodeCalls(str(part.tool), st.input ?? {});
      calls.forEach((c, k) => o.tool(start, `${id}#${k}`, c));
      if (st.status === 'completed' || st.status === 'error') {
        const code = num(st.metadata?.exit ?? st.metadata?.metadata?.exit);
        const error = st.status === 'error' || !!code;
        const text = st.status === 'error' ? str(st.error ?? 'failed') : exitText(code, str(st.output));
        calls.forEach((_, k) => o.result(end, `${id}#${k}`, text, error || made?.[k]?.status === 'error'));
      }
    }
  }
  o.usage(clock, tokens.input, tokens.output);
}

// ---- Pi (pi --mode json: message_end, tool_execution_start {toolName, args}, tool_execution_end {result, isError})

function piCall(tool: string, a: any): Call {
  const fp = str(a.path ?? a.file_path);
  switch (tool) {
    case 'bash':
    case 'powershell':
      return { name: 'Bash', input: { command: str(a.command) } };
    case 'read':
      return { name: 'Read', input: { file_path: fp } };
    case 'write':
      return { name: 'Write', input: { file_path: fp } };
    case 'edit':
      return { name: 'Edit', input: { file_path: fp } };
    case 'grep':
      return { name: 'Grep', input: { pattern: str(a.pattern), path: str(a.path ?? '') } };
    case 'find':
      return { name: 'Glob', input: { pattern: str(a.pattern ?? a.path) } };
    case 'ls':
      return { name: 'LS', input: { path: str(a.path ?? '') } };
    case 'codemode':
      return { name: 'Execute', input: {} };
  }
  const m = tool.match(/^mcp__([A-Za-z0-9_-]+?)__(.+)$/);
  // Pi turns "-" into "_" in a server's name (code-graph → code_graph).
  if (m) return mcp(m[1]!.replace(/_/g, '-'), m[2]!, a);
  return { name: spaced(tool), input: a && typeof a === 'object' ? a : {} };
}

function pi(turn: Turn, o: Out) {
  let clock = turn.at;
  const calls = new Map<string, Call>();
  for (const { t, e } of turn.lines) {
    if (t !== undefined) clock = Math.max(clock, t);
    if (e?.type === 'message_end' && e.message?.role === 'assistant') {
      const m = e.message;
      const ms = num(m.timestamp) ?? t ?? clock;
      clock = Math.max(clock, ms);
      const text = (Array.isArray(m.content) ? m.content : []).filter((c: any) => c?.type === 'text').map((c: any) => str(c.text)).join('\n');
      o.text(ms, text);
      const u = m.usage ?? {};
      o.usage(ms, (Number(u.input) || 0) + (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0), Number(u.output) || 0);
    } else if (e?.type === 'tool_execution_start') {
      const id = str(e.toolCallId);
      const c = piCall(str(e.toolName), e.args ?? {});
      calls.set(id, c);
      o.tool(t ?? clock, id, c);
    } else if (e?.type === 'tool_execution_end') {
      const id = str(e.toolCallId);
      if (!calls.has(id)) o.tool(t ?? clock, id, piCall(str(e.toolName), e.args ?? {}));
      const end = t ?? clock + (Number(e.durationMs) || 0);
      clock = Math.max(clock, end);
      const r = e.result ?? {};
      const code = num(r.structuredContent?.exit_code);
      const text = Array.isArray(r.content) ? r.content.map((c: any) => (c?.type === 'text' ? str(c.text) : '')).join('\n') : str(r);
      o.result(end, id, exitText(code, text), e.isError === true || !!code);
    }
  }
}

// ---- Qwen Code (qwen -o stream-json: Claude Code's own shape, Qwen's tool names)

function qwenCall(tool: string, a: any): Call {
  switch (tool) {
    case 'run_shell_command':
      return { name: 'Bash', input: { command: str(a.command), ...(a.description ? { description: str(a.description) } : {}) } };
    case 'read_file':
      return { name: 'Read', input: { file_path: str(a.absolute_path ?? a.file_path ?? a.path) } };
    case 'read_many_files':
      return { name: 'Read', input: { file_path: Array.isArray(a.paths) ? a.paths.join(', ') : str(a.paths ?? a.path) } };
    case 'write_file':
      return { name: 'Write', input: { file_path: str(a.file_path ?? a.path) } };
    case 'edit':
    case 'replace':
      return { name: 'Edit', input: { file_path: str(a.file_path ?? a.path) } };
    case 'glob':
      return { name: 'Glob', input: { pattern: str(a.pattern) } };
    case 'grep_search':
      return { name: 'Grep', input: { pattern: str(a.pattern), path: str(a.path ?? '') } };
    case 'list_directory':
      return { name: 'LS', input: { path: str(a.path) } };
    case 'todo_write':
      return { name: 'TodoWrite', input: {} };
    case 'web_fetch':
      return { name: 'WebFetch', input: { url: str(a.url) } };
    case 'web_search':
      return { name: 'WebSearch', input: { query: str(a.query) } };
    case 'tool_call': {
      let args: unknown = a.arguments;
      try {
        if (typeof args === 'string') args = JSON.parse(args);
      } catch {}
      if (typeof a.name === 'string') return qwenCall(a.name, args ?? {});
    }
  }
  const m = tool.match(/^mcp__([A-Za-z0-9_-]+?)__(.+)$/);
  if (m) return mcp(m[1]!, m[2]!, a);
  return { name: spaced(tool), input: a && typeof a === 'object' ? a : {} };
}

function qwen(turn: Turn, o: Out) {
  let clock = turn.at;
  const ids = new Set<string>();
  for (const { t, e } of turn.lines) {
    const ms = t ?? clock;
    clock = Math.max(clock, ms);
    if (e?.parent_tool_use_id) continue; // a subagent's own steps
    const content = Array.isArray(e?.message?.content) ? e.message.content : [];
    if (e?.type === 'assistant') {
      for (const c of content) {
        if (c?.type === 'text') o.text(ms, str(c.text));
        else if (c?.type === 'tool_use' && c.name !== 'tool_search') ids.add(str(c.id)), o.tool(ms, str(c.id), qwenCall(str(c.name), c.input ?? {}));
      }
    } else if (e?.type === 'user') {
      for (const c of content) {
        if (c?.type !== 'tool_result' || !ids.has(str(c.tool_use_id))) continue;
        const text = Array.isArray(c.content) ? c.content.map((x: any) => (x?.type === 'text' ? str(x.text) : '')).join('\n') : str(c.content);
        o.result(ms, str(c.tool_use_id), text, c.is_error === true);
      }
    } else if (e?.type === 'result' && e.usage) o.usage(ms, Number(e.usage.input_tokens) || 0, Number(e.usage.output_tokens) || 0);
  }
}
