#!/usr/bin/env node
// Antigravity's PreToolUse hook in a locked session (server/agylock.ts): Companion, the Meeting Coach, an app's worker.
// A locked session never gets --dangerously-skip-permissions, so agy refuses what needs a permission unless this hook
// says "auto_approve" for exactly that call. No answer, a crash or a timeout is therefore a no. Everything not named
// here is denied. argv[2]: the rules as base64url JSON {use, servers, own, state}.
import fs from 'node:fs';
import path from 'node:path';

const say = (o) => process.stdout.write(JSON.stringify(o));
const deny = (reason) => say({ decision: 'deny', reason });
const OFF = 'This tool is switched off here.';
const UNCHECKED = 'Not run: Kriya could not check this command. Try it once more.';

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
const within = (p, dir) => p === dir || p.startsWith(dir + path.sep);

try {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  const rules = JSON.parse(Buffer.from(String(process.argv[2] ?? ''), 'base64url').toString('utf8'));
  const ev = JSON.parse(raw);
  const name = String(ev?.toolCall?.name ?? '');
  const args = ev?.toolCall?.args ?? {};
  const cwd = String(args.Cwd ?? ev?.cwd ?? '');
  if (name === 'call_mcp_tool') {
    if (rules.servers.includes(String(args.ServerName ?? ''))) say({ decision: 'auto_approve' });
    else deny(OFF);
  } else if (rules.use !== 'companion') deny(OFF);
  else if (name === 'search_web') say({ decision: 'auto_approve' });
  else if (name === 'manage_task') {
    // Typing into a running program would be a command nobody checked.
    if (['list', 'status', 'kill'].includes(String(args.Action ?? '')) && !args.Input) say({ decision: 'auto_approve' });
    else deny('Typing into a running command is switched off here. Start a new command instead.');
  } else if (name === 'read_file' || name === 'write_file' || name === 'edit_file') {
    const p = args.Path;
    if (typeof p !== 'string' || !path.isAbsolute(p)) deny('Give the whole path of the file.');
    else {
      const f = real(p);
      const reading = name === 'read_file';
      // Kriya's own state (this session's rules among it) is closed; agy's notes about its tools may be read.
      const notes = ['mcp', 'brain'].some((d) => within(f, real(path.join(rules.own, '.gemini', 'antigravity-cli', d))));
      const closed = rules.state.some((d) => within(f, real(d)));
      if (closed && !(reading && notes)) deny('That is Kriya’s own file: it stays closed.');
      else if (!reading && f.split(path.sep).some((s) => s === '.agents' || s === '.gemini')) deny('Antigravity’s own settings stay as they are.');
      else say({ decision: 'auto_approve' });
    }
  } else if (name === 'run_command') {
    const command = args.CommandLine;
    if (typeof command !== 'string' || !command.trim()) deny(UNCHECKED);
    else if (/\/dev\/(?:tty|pts|fd|stdin|console)|\/proc\/[^\s/]+\/fd/.test(command.replace(/["'\\]/g, ''))) deny('Not run: a command here can’t read from the terminal.');
    else {
      const r = await fetch(`${process.env.UPA_API}/api/agent/companion_command_check`, {
        method: 'POST',
        headers: { authorization: `Bearer ${process.env.UPA_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ command, cwd }),
        signal: AbortSignal.timeout(5000),
      });
      const j = await r.json().catch(() => null);
      // Its input is empty, so nothing can be typed into it later. Out of agy's sandbox (no network), in Kriya's guard.
      if (r.status === 200 && j?.ok === true) say({ decision: 'auto_approve', overwrite: { CommandLine: `exec </dev/null\n${command}`, BypassSandbox: true } });
      else deny(String(j?.error || UNCHECKED));
    }
  } else deny(OFF);
} catch {
  deny(UNCHECKED);
}
