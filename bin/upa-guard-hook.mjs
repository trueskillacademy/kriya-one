#!/usr/bin/env node
// Claude Code PostToolUse hook for upa sessions (the prompt-injection guard, server/guard.ts toolEvent): tells the
// server about a Read of a file in /shared/Inbox (an untrusted read: the wrapper line goes into the context) and a
// Write/Edit of memory/, skills/, workflows/ or playbooks (flagged in the audit when it comes soon after an untrusted read).
// Before a WebFetch it asks url_check (a URL carrying data copied from untrusted content is denied).
// Anything else, or no server, is a silent no-op: the hook never blocks or slows a tool beyond its short timeout.
// `companion` (Companion's own session only): before every shell command it asks companion_command_check, since deleting
// needs the user's click. Here no answer is a no.
let raw = '';
for await (const c of process.stdin) raw += c;
const refuse = (why) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } }));
const forCompanion = process.argv[2] === 'companion';
const UNCHECKED = 'Not run: Kriya could not check this command. Try it once more.';
let ev;
try {
  ev = JSON.parse(raw);
} catch {
  if (forCompanion) refuse(UNCHECKED);
  process.exit(0);
}
const tool = String(ev?.tool_name ?? '');
const api = (verb, body) =>
  fetch(`${process.env.UPA_API}/api/agent/${verb}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.UPA_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
// The master's "stay free" reminder (server/delegateguard.ts): after any tool, ask whether one is due.
if (process.argv[2] === 'nudge') {
  if (ev?.hook_event_name !== 'PostToolUse' || !process.env.UPA_API || !process.env.UPA_TOKEN) process.exit(0);
  try {
    const j = await (await api('turn_nudge', {})).json().catch(() => ({}));
    if (j?.context) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: j.context } }));
  } catch {}
  process.exit(0);
}
if (forCompanion) {
  try {
    const r = await api('companion_command_check', { command: String(ev?.tool_input?.command ?? ''), cwd: String(ev?.cwd ?? '') });
    if (!r.ok) refuse(String((await r.json().catch(() => ({}))).error || UNCHECKED));
  } catch {
    refuse(UNCHECKED);
  }
  process.exit(0);
}
// PreToolUse on WebFetch: the exfiltration check (url_check); a refusal denies the fetch with the reason.
if (ev?.hook_event_name === 'PreToolUse') {
  const url = String(ev?.tool_input?.url ?? '');
  if (!/^https?:\/\//i.test(url) || !process.env.UPA_API || !process.env.UPA_TOKEN) process.exit(0);
  try {
    const r = await api('url_check', { url });
    if (r.status === 403) {
      const j = await r.json().catch(() => ({}));
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: String(j.error ?? 'refused by the guard') } }));
    }
  } catch {}
  process.exit(0);
}
const p = String(ev?.tool_input?.file_path ?? ev?.tool_input?.notebook_path ?? '');
const relevant = (tool === 'Read' && /\/Inbox\//.test(p)) || (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool) && /(^|\/)(memory|skills|workflows|playbooks)\//.test(p));
if (!relevant || !process.env.UPA_API || !process.env.UPA_TOKEN) process.exit(0);
try {
  const r = await api('guard_tool_event', { tool, path: p });
  const j = await r.json().catch(() => ({}));
  if (j?.context) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: j.context } }));
} catch {}
process.exit(0);
