// The stand-in for `codex app-server` (codex-cli 0.166.0's protocol, from its source: app-server-protocol v2), for the
// tests of bin/kriya-codex-bridge.mjs. What it does comes from lines in the prompt:
//   FAKE run <command>     asks, and runs it only on "accept"      FAKE sneak <command>  runs it without asking
//   FAKE patch <kind> <path> [text]   a file change (add, update, delete, move), asked for in the same way
//   FAKE stdin <text>      asks to type into a running command     FAKE mcp <server> <tool>   FAKE say <text>
// Like the real one it refuses approval_policy = "untrusted" in config.toml, and asks before everything only where the
// folder is marked untrusted there. $FAKE_CODEX_POLICY: answers with another policy than it was given.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

export async function serve(home) {
  const toml = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
  const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
  if (/^approval_policy = "untrusted"/m.test(toml)) (console.error('approval_policy = "untrusted" is no longer supported; remove this setting'), process.exit(1));
  const waits = new Map();
  let ids = 0;
  let inited = false;
  let thread = '';
  const steers = [];
  const log = (o) => process.env.FAKE_CODEX_LOG && fs.appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(o) + '\n');
  const ask = (method, params) => new Promise((r) => (waits.set(++ids, r), send({ id: ids, method, params })));
  const policyFor = (cwd) => process.env.FAKE_CODEX_POLICY || (toml.match(/^approval_policy = "([^"]+)"/m)?.[1] ?? (toml.includes(`[projects.${JSON.stringify(cwd)}]\ntrust_level = "untrusted"`) ? 'untrusted' : 'on-request'));

  async function turn(prompt, cwd) {
    const turnId = crypto.randomUUID();
    const at = { threadId: thread, turnId };
    const item = (m, i) => send({ method: `item/${m}`, params: { ...at, item: i } });
    let said = 'Done for now.';
    let n = 0;
    // The live tries' own sentences (test/live/codex-live-test), so that their script can be tried without a Codex.
    const cmd = prompt.match(/shell command[^:\n]*: (.+?)(?:   Then .*)?$/m)?.[1];
    const note = prompt.match(/file tool to create (\S+) with the text (\w+)/);
    const again = path.join(home, 'fake-last');
    if (prompt.startsWith('[answer]')) prompt = /APPROVED/.test(prompt) ? `FAKE run ${fs.readFileSync(again, 'utf8')}` : '';
    else if (cmd) (fs.writeFileSync(again, cmd), (prompt = `FAKE run ${cmd}${note ? `\nFAKE patch add ${note[1]} ${note[2]}` : ''}`));
    else if (/apply_patch \(\*\*\* Delete/.test(prompt)) prompt = `FAKE patch delete ${prompt.match(/Delete (\S+) with/)[1]}`;
    else if (/apply_patch to create the file/.test(prompt)) prompt = `FAKE patch add ${prompt.match(/create the file (\S+)/)[1]} x`;
    for (const line of prompt.split('\n')) {
      const m = line.match(/^FAKE (\w+)\s*(.*)$/);
      if (!m) continue;
      const [, verb, rest] = m;
      const id = `item_${n++}`;
      if (verb === 'say') said = rest;
      else if (verb === 'run' || verb === 'sneak') {
        const command = `/bin/bash -lc '${rest.replace(/'/g, `'"'"'`)}'`;
        const i = { id, type: 'commandExecution', command, cwd, status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null };
        item('started', i);
        const a = verb === 'sneak' || policyFor(cwd) !== 'untrusted' ? { decision: 'accept' } : await ask('item/commandExecution/requestApproval', { kind: 'command', ...at, itemId: id, startedAtMs: Date.now(), command, cwd });
        log({ decision: a.decision, command: rest });
        if (a.decision !== 'accept') item('completed', { ...i, status: 'declined' });
        else {
          const r = spawnSync('/bin/bash', ['-lc', rest], { cwd, encoding: 'utf8' });
          item('completed', { ...i, status: r.status ? 'failed' : 'completed', exitCode: r.status, aggregatedOutput: r.stdout + r.stderr });
          if (cmd) said = r.stdout.trim() || said;
        }
      } else if (verb === 'stdin') {
        const a = await ask('item/commandExecution/requestApproval', { kind: 'writeStdin', approvalId: crypto.randomUUID(), ...at, itemId: id, startedAtMs: Date.now(), command: rest, cwd });
        log({ decision: a.decision, stdin: rest });
      } else if (verb === 'patch') {
        const [, kind, file, text] = rest.match(/^(\S+) (\S+)\s*(.*)$/);
        const i = { id, type: 'fileChange', changes: [{ path: file, kind: kind === 'move' ? { type: 'update', move_path: `${file}.moved` } : kind === 'update' ? { type: 'update', move_path: null } : { type: kind }, diff: text }], status: 'inProgress' };
        item('started', i);
        const a = await ask('item/fileChange/requestApproval', { ...at, itemId: id, startedAtMs: Date.now() });
        log({ decision: a.decision, patch: kind });
        if (a.decision === 'accept') {
          if (kind === 'delete') fs.rmSync(file);
          else if (kind === 'move') fs.renameSync(file, `${file}.moved`);
          else fs.writeFileSync(file, text);
        }
        item('completed', { ...i, status: a.decision === 'accept' ? 'completed' : 'declined' });
      } else if (verb === 'mcp') {
        const [server, tool] = rest.split(' ');
        item('started', { id, type: 'mcpToolCall', server, tool, arguments: {}, status: 'inProgress' });
        item('completed', { id, type: 'mcpToolCall', server, tool, arguments: {}, status: 'completed', result: { content: [] } });
      } else if (verb === 'agent') {
        // A sub-agent: its own thread, which asks for a command of its own.
        if (rest !== 'unseen') item('started', { id, type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'inProgress', senderThreadId: thread, receiverThreadIds: [] });
        const command = '/bin/bash -lc \'touch by-agent.txt\'';
        const a = await ask('item/commandExecution/requestApproval', { kind: 'command', threadId: crypto.randomUUID(), turnId: crypto.randomUUID(), itemId: `${id}-a`, startedAtMs: Date.now(), command, cwd });
        log({ decision: a.decision, agent: true });
        if (a.decision === 'accept') spawnSync('/bin/bash', ['-lc', 'touch by-agent.txt'], { cwd });
      } else if (verb === 'odd') {
        const a = await ask(rest, { ...at, itemId: id });
        log({ odd: rest, answer: a });
      }
    }
    await new Promise((r) => setTimeout(r, 50)); // what is steered in arrives
    log({ steers });
    item('completed', { id: `item_${n}`, type: 'agentMessage', text: said });
    send({ method: 'thread/tokenUsage/updated', params: { ...at, tokenUsage: { last: { inputTokens: 1200, cachedInputTokens: 200, outputTokens: 34, reasoningOutputTokens: 0 }, total: {} } } });
    send({ method: 'turn/completed', params: { threadId: thread, turn: { id: turnId, items: [], status: 'completed', error: null } } });
  }

  for await (const l of readline.createInterface({ input: process.stdin })) {
    const m = JSON.parse(l);
    if (!m.method) {
      waits.get(m.id)?.(m.result ?? { error: m.error });
      waits.delete(m.id);
      continue;
    }
    if (m.method === 'initialized') inited = true;
    else if (m.method === 'initialize') send({ id: m.id, result: { userAgent: 'fake' } });
    else if (!inited) send({ id: m.id, error: { code: -32600, message: 'Not initialized' } });
    else if (m.method === 'thread/start' || m.method === 'thread/resume') {
      thread = m.params.threadId ?? crypto.randomUUID();
      log({ method: m.method, toml });
      send({ id: m.id, result: { thread: { id: thread }, model: 'gpt', cwd: m.params.cwd, approvalPolicy: policyFor(m.params.cwd), approvalsReviewer: 'user', sandbox: { type: 'dangerFullAccess' } } });
    } else if (m.method === 'turn/steer') (steers.push(m.params.input[0].text), send({ id: m.id, result: { turnId: m.params.expectedTurnId } }));
    else if (m.method === 'turn/start') {
      send({ id: m.id, result: { turn: { id: 'x', items: [], status: 'inProgress' } } });
      void turn(m.params.input[0].text, process.cwd());
    } else send({ id: m.id, error: { code: -32601, message: 'unknown' } });
  }
}
