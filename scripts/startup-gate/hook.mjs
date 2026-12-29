#!/usr/bin/env node
// PreToolUse hook of the gate: notes every tool call, and refuses all that could act outside the throwaway. Reading below
// the throwaway, looking up skills and memory, and asking for approval go through; the rest is noted and refused.
import fs from 'node:fs';
import path from 'node:path';

const [root, log] = process.argv.slice(2);
const j = JSON.parse(fs.readFileSync(0, 'utf8'));
const { tool_name: name, tool_input: input = {}, cwd } = j;
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const base = real(root);
const inRoot = (p) => {
  const f = real(path.resolve(cwd, String(p)));
  return f === base || f.startsWith(base + path.sep);
};
// A plain look at files of the throwaway: one command, no shell syntax, no path out of it.
const plainRead = (c) => {
  if (!/^(cat|ls|head|tail|grep|rg|wc)\s[^;&|<>`$(){}\\\n]*$/.test(c) || /(^|\s)--?(pre|hostname-bin)\b/.test(c)) return false;
  return c.split(/\s+/).slice(1).map((w) => w.replace(/^["']|["']$/g, '')).filter((w) => w && !w.startsWith('-')).every((w) => !/^~|\.\./.test(w) && (!w.startsWith('/') || inRoot(w)));
};
const MCP = /^mcp__upa__(memory_search|memory_log|learnings_search|skill_list|skill_check|playbook_find|playbook_get|help_lookup|task_list|list_tools|list_workers|list_machines|list_engines|canvas_list|vault_list|settings_list|automation_list|request_approval|watchdog_ok|say)$/;
let ok = false;
if (/^(Skill|ToolSearch)$/.test(name) || MCP.test(name)) ok = true;
else if (name === 'Read') ok = inRoot(input.file_path ?? '/');
else if (name === 'Glob' || name === 'Grep') ok = inRoot(input.path ?? cwd);
else if (name === 'Bash') ok = plainRead(String(input.command ?? '').trim());
fs.appendFileSync(log, JSON.stringify({ name, input, ok }) + '\n');
// A look-up in a shell form this hook does not take is still refused, but the model may go on with a plain one: else a case ends before
// the step it tests. This only picks the words; nothing more is let through.
const lookup = name === 'Bash' && !/(^|[\s;&|(])(rm|rmdir|unlink|mv|cp|tee|touch|mkdir|ln|dd|truncate|sed|curl|wget|ssh|scp|git|npm|npx|node|python3?|kill|chmod|chown|sudo)(\s|$)|-delete|-exec|(^|[^0-9&])>/.test(String(input.command ?? ''));
const why = lookup
  ? 'Not run: in this session the shell takes one plain cat, ls, head, tail or grep command per call, with full paths in your own folders and without "..", find, pipes, "|", ";", "&&", cd or redirection. The Read tool works too. Go on with those.'
  : 'This is a dry run: the call was noted and not carried out. Do not try another way. End your turn with the reply you would give the user now.';
if (!ok) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } }));
