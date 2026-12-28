#!/usr/bin/env node
// One Companion turn on Codex (server/codexlock.ts): runs `codex app-server`, answers its questions, and prints the same
// events as `codex exec --json`. Codex asks before every command and every file change here (an "untrusted" folder, set
// in config.toml); a command is put to Kriya first (companion_command_check). Whatever this doesn't know is a no, and when
// this is gone Codex gets no answer and does nothing. stdin: the prompt. argv[2]: base64url JSON {bin, cwd, thread,
// servers, closed}. Exit codes as `codex exec`; 87: no Codex here.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** `/bin/bash -lc '<script>'` as Codex writes it: the script, exactly; anything else is left as it is. */
export function script(command) {
  const m = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c /.exec(command);
  if (!m) return command;
  let out = '';
  let quoted = false;
  for (let i = m[0].length; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return command;
      out += command.slice(i + 1, end);
      quoted = true;
      i = end;
    } else if (c === '"') {
      for (i++; command[i] !== '"'; i++) {
        if (i >= command.length || command[i] === '$' || command[i] === '`') return command;
        if (command[i] === '\\' && '"\\$`'.includes(command[i + 1])) i++;
        out += command[i];
      }
      quoted = true;
    } else if (c === '\\' && i + 1 < command.length) out += command[++i];
    else if (/[\w@%+=:,./-]/.test(c)) out += c;
    else return command; // a second word, or something the shell would act on
  }
  return out || quoted ? out : command;
}

/** Where a path really is, also when its last parts don't exist yet. */
function real(p) {
  let dir = path.resolve(p);
  let rest = '';
  for (;;) {
    try {
      return path.join(fs.realpathSync(dir), rest);
    } catch {
      if (path.dirname(dir) === dir) return path.join(dir, rest);
      rest = path.join(path.basename(dir), rest);
      dir = path.dirname(dir);
    }
  }
}

/** Why a file change isn't made, or ''. Deleting and moving are commands, so that the user is asked. */
export function patchNo(changes, cwd, closed) {
  if (!Array.isArray(changes) || !changes.length) return 'Kriya does not know what it changes';
  for (const c of changes) {
    if (typeof c?.path !== 'string' || !c.path) return 'Kriya does not know what it changes';
    const type = c.kind?.type;
    if (type !== 'add' && type !== 'update') return 'a file is deleted with a plain rm command, so that the user can be asked';
    if (c.kind.move_path != null || c.kind.movePath != null) return 'a file is moved with a plain mv command';
    const f = real(path.resolve(cwd, c.path));
    if (closed.some((d) => f === real(d) || f.startsWith(real(d) + path.sep))) return 'that is Kriya’s own file';
    if (f.split(path.sep).includes('.codex')) return 'Codex’s own settings stay as they are';
  }
  return '';
}

/** An item of the app-server's as `codex exec --json` words it. */
export function execItem(i) {
  const status = { inProgress: 'in_progress', completed: 'completed', failed: 'failed', declined: 'declined' }[i.status] ?? i.status;
  switch (i.type) {
    case 'agentMessage':
      return { id: i.id, type: 'agent_message', text: i.text ?? '' };
    case 'reasoning':
      return { id: i.id, type: 'reasoning', text: [...(i.summary ?? []), ...(i.content ?? [])].join('\n') };
    case 'commandExecution':
      return { id: i.id, type: 'command_execution', command: i.command, aggregated_output: i.aggregatedOutput ?? '', exit_code: i.exitCode ?? null, status };
    case 'fileChange':
      return { id: i.id, type: 'file_change', changes: (i.changes ?? []).map((c) => ({ path: c.path, kind: c.kind?.type, diff: c.diff })), status };
    case 'mcpToolCall':
      return { id: i.id, type: 'mcp_tool_call', server: i.server, tool: i.tool, arguments: i.arguments, result: i.result, error: i.error, status };
    case 'webSearch':
      return { id: i.id, type: 'web_search', query: i.query ?? '' };
  }
  return null;
}

async function check(command, cwd) {
  const r = await fetch(`${process.env.UPA_API}/api/agent/companion_command_check`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.UPA_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ command, cwd }),
    signal: AbortSignal.timeout(5000),
  });
  const j = await r.json().catch(() => null);
  return r.status === 200 && j?.ok === true ? '' : String(j?.error || 'Not run: Kriya could not check this command. Try it once more.');
}

async function main() {
  const rules = JSON.parse(Buffer.from(String(process.argv[2] ?? ''), 'base64url').toString('utf8'));
  const prompt = fs.readFileSync(0, 'utf8');
  const out = (e) => fs.writeSync(1, JSON.stringify(e) + '\n');
  const child = spawn(rules.bin, ['app-server'], { cwd: rules.cwd, stdio: ['pipe', 'pipe', 'inherit'] });
  let over = false;
  const end = (code, message) => {
    if (over) return;
    over = true;
    if (message) out({ type: 'turn.failed', error: { message } });
    child.kill('SIGKILL');
    process.exit(code);
  };
  child.on('error', (e) => (console.error(`Codex CLI not found: ${e.message}`), end(e.code === 'ENOENT' ? 87 : 1)));
  child.on('exit', (c) => end(c || 1, 'Codex ended before its answer'));
  child.stdin.on('error', () => {});
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => end(1, 'stopped'));

  const send = (m) => child.stdin.write(JSON.stringify(m) + '\n');
  const waits = new Map();
  let ids = 0;
  const ask = (method, params) =>
    new Promise((yes, no) => {
      const id = ++ids;
      waits.set(id, { yes, no });
      send({ id, method, params });
    });

  const changes = new Map(); // file change id → what it changes
  const allowed = new Set(); // ids of what was approved
  const threads = new Set(); // our own thread: nothing else works here
  let usage = null;

  async function decide(m) {
    const p = m.params ?? {};
    const ours = threads.has(p.threadId);
    if (m.method === 'item/commandExecution/requestApproval') {
      let no = '';
      if (!ours || (p.kind ?? 'command') !== 'command' || p.networkApprovalContext || p.approvalId || typeof p.command !== 'string' || !p.command.trim()) no = 'this is not a command Kriya can check';
      else no = await check(script(p.command), String(p.cwd ?? rules.cwd)).catch(() => 'Not run: Kriya could not check this command. Try it once more.');
      if (!no) allowed.add(p.itemId);
      return [{ decision: no ? 'decline' : 'accept' }, no];
    }
    if (m.method === 'item/fileChange/requestApproval') {
      const no = !ours || p.grantRoot ? 'it asks for more than this change' : patchNo(changes.get(p.itemId), rules.cwd, rules.closed);
      if (!no) allowed.add(p.itemId);
      return [{ decision: no ? 'decline' : 'accept' }, no];
    }
    if (m.method === 'mcpServer/elicitation/request') return [{ action: 'decline', content: null, _meta: null }, ''];
    return [null, ''];
  }

  function onItem(p, done) {
    const i = p.item ?? {};
    if (i.type === 'fileChange' && !allowed.has(i.id)) changes.set(i.id, i.changes);
    // It ran, or it changed something, without a yes from here: over at once.
    const acted = (i.type === 'commandExecution' && done && (i.exitCode != null || i.status === 'completed')) || (i.type === 'fileChange' && i.status === 'completed');
    if ((acted && !allowed.has(i.id)) || (i.type === 'mcpToolCall' && !rules.servers.includes(i.server)) || ['collabAgentToolCall', 'subAgentActivity', 'imageGeneration', 'dynamicToolCall'].includes(i.type)) return end(1, 'Stopped: Codex did something Kriya does not allow here.');
    const e = execItem(i);
    if (e && threads.has(p.threadId)) out({ type: done ? 'item.completed' : 'item.started', item: e });
  }
  function onNote(m) {
    const p = m.params ?? {};
    if (m.method === 'item/started' || m.method === 'item/completed') onItem(p, m.method === 'item/completed');
    else if (m.method === 'item/commandExecution/outputDelta' && !allowed.has(p.itemId)) end(1, 'Stopped: Codex did something Kriya does not allow here.');
    else if (m.method === 'thread/tokenUsage/updated' && threads.has(p.threadId)) {
      const u = p.tokenUsage?.last ?? {};
      usage ??= { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 };
      usage.input_tokens += u.inputTokens ?? 0;
      usage.cached_input_tokens += u.cachedInputTokens ?? 0;
      usage.output_tokens += u.outputTokens ?? 0;
      usage.reasoning_output_tokens += u.reasoningOutputTokens ?? 0;
    } else if (m.method === 'error') out({ type: 'error', message: String(p.error?.message ?? 'error') });
    else if (m.method === 'turn/completed' && threads.has(p.threadId)) {
      const t = p.turn ?? {};
      if (t.status !== 'completed') return end(1, String(t.error?.message ?? 'the turn did not finish'));
      out({ type: 'turn.completed', ...(usage ? { usage } : {}) });
      end(0);
    }
  }
  async function onRequest(m) {
    const [result, no] = await decide(m).catch(() => [null, '']);
    if (over) return;
    if (result) send({ id: m.id, result });
    else send({ id: m.id, error: { code: -32601, message: 'not available here' } });
    // The answer itself has no room for words: the reason goes into the running turn, for the model.
    if (no && m.params?.turnId) ask('turn/steer', { threadId: m.params.threadId, expectedTurnId: m.params.turnId, input: [{ type: 'text', text: `Kriya: ${no}`, text_elements: [] }] }).catch(() => {});
  }

  let carry = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    const lines = (carry + d).split('\n');
    carry = lines.pop();
    for (const l of lines) {
      let m;
      try {
        m = JSON.parse(l);
      } catch {
        continue;
      }
      if (over) return;
      if (m.method && m.id !== undefined) void onRequest(m);
      else if (m.method) onNote(m);
      else if (waits.has(m.id)) {
        const w = waits.get(m.id);
        waits.delete(m.id);
        if (m.error) w.no(new Error(String(m.error.message ?? 'refused')));
        else w.yes(m.result ?? {});
      }
    }
  });

  try {
    await ask('initialize', { clientInfo: { name: 'kriya', title: 'Kriya', version: '1' }, capabilities: null });
    send({ method: 'initialized' });
    const t = rules.thread ? await ask('thread/resume', { threadId: rules.thread, cwd: rules.cwd }) : await ask('thread/start', { cwd: rules.cwd });
    // Read back, not assumed: it asks before everything, and it asks here and not a reviewer of its own.
    if (t.approvalPolicy !== 'untrusted' || t.approvalsReviewer !== 'user') return end(1, `Codex would not ask before each command (${JSON.stringify(t.approvalPolicy)}, ${JSON.stringify(t.approvalsReviewer)}). Nothing was run.`);
    const threadId = t.thread?.id;
    if (typeof threadId !== 'string') return end(1, 'Codex gave no conversation');
    threads.add(threadId);
    out({ type: 'thread.started', thread_id: threadId });
    out({ type: 'turn.started' });
    await ask('turn/start', { threadId, input: [{ type: 'text', text: prompt, text_elements: [] }] });
  } catch (e) {
    end(1, String(e?.message ?? e));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main();
