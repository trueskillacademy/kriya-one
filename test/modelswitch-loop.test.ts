import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// The model switch through the real master loop (item 76, server/master.ts + modelswitch.ts): a fake `claude` in real
// tmux records the --model / --effort it was started with. switch_model saves memory and compacts (or clears, or
// keeps), restarts the session on the new model, posts one line, waits while an approval or a review is pending, and
// sticks across a restart.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-modelswitch-loop-'));
const pctFile = path.join(tmp, 'pct');
const promptsFile = path.join(tmp, 'prompts.jsonl');
const fake = path.join(tmp, 'fake-claude.mjs');
const startsFile = path.join(tmp, 'starts.jsonl');
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
process.title = 'claude';
const args = process.argv.slice(2);
if (args.includes('stream-json')) {
  // The model list Kriya asks for (server/claudemodels.ts).
  console.log(JSON.stringify({ type: 'control_response', response: { response: { models: [{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5' }, { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' }] } } }));
  process.exit(0);
}
const sid = args[args.indexOf('--session-id') + 1] && args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : args[args.indexOf('--resume') + 1];
const state = process.env.UPA_STATE;
fs.appendFileSync(${JSON.stringify(startsFile)}, JSON.stringify({ sid, model: args[args.indexOf('--model') + 1], effort: args[args.indexOf('--effort') + 1], resume: args.includes('--resume') }) + '\\n');
const rule = '─'.repeat(60);
const box = () => process.stdout.write(rule + '\\n❯ \\n' + rule + '\\n  assistant · Opus · $0\\n');
process.stdout.write(' Claude Code (fake)\\n\\n');
box();
process.stdin.setRawMode?.(true);
process.stdout.write('\\x1b[?2004h'); // bracketed paste on, as Claude Code does: a multi-line prompt arrives in one piece
let buf = '';
let pasting = false;
let prompt = '';
process.stdin.on('data', (d) => {
  buf += String(d);
  for (;;) {
    if (pasting) {
      const end = buf.indexOf('\\x1b[201~');
      if (end === -1) return;
      prompt += buf.slice(0, end);
      buf = buf.slice(end + 6);
      pasting = false;
      continue;
    }
    const start = buf.indexOf('\\x1b[200~');
    const cr = buf.indexOf('\\r');
    if (start !== -1 && (cr === -1 || start < cr)) {
      prompt += buf.slice(0, start);
      buf = buf.slice(start + 6);
      pasting = true;
      continue;
    }
    if (cr === -1) return;
    prompt += buf.slice(0, cr);
    buf = buf.slice(cr + 1);
    const text = prompt.replace(/\\r/g, '\\n').trim();
    prompt = '';
    if (!text) continue;
    fs.appendFileSync(${JSON.stringify(promptsFile)}, JSON.stringify({ sid, text }) + '\\n');
    const pct = Number(fs.readFileSync(${JSON.stringify(pctFile)}, 'utf8'));
    const reply = text.includes('[upa · housekeeping]') ? 'SUMMARY: the user is testing the model switch.' : 'Done.';
    process.stdout.write('● ' + reply + '\\n\\n');
    box();
    fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid, context_window: { used_percentage: pct } }));
    fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
  }
});
`,
  { mode: 0o755 },
);
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = `upa-test-modelswitch-${process.pid}`;
process.env.UPA_WATCHDOG_MIN = '0';
delete process.env.UPA_NO_AGENTS;
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_LAUNCHPAD_URL;
fs.writeFileSync(pctFile, '40');
process.env.UPA_MASTER_MODEL = 'claude-opus-5-5';
process.env.UPA_MASTER_EFFORT = 'medium';

const { store } = await import('../server/store.ts');
store.load();
const { loadTools } = await import('../server/tools.ts');
loadTools();
const { enqueue } = await import('../server/inbox.ts');
const master = await import('../server/master.ts');
const ac = await import('../server/autocompact.ts');
const { tmux } = await import('../server/tmux.ts');
ac.setThresholds({ master: 0 });
const { callVerb } = await import('../server/verbs.ts');

after(async () => {
  await master.masterSession.kill().catch(() => {});
  await tmux(['kill-server']).catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const prompts = () => (fs.existsSync(promptsFile) ? fs.readFileSync(promptsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { sid: string; text: string }) : []);
const chat = () => store.chatMessages(1000);
async function until(what: string, fn: () => boolean, ms = 40_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(150);
  }
  assert.fail(`timed out: ${what}\nchat: ${JSON.stringify(chat().map((m) => m.text))}\nscreen:\n${await master.masterSession.screen(40).catch(() => '')}`);
}
const idle = async () => {
  for (let i = 0; i < 3; i++) {
    await until('the master is idle', () => !master.masterSession.isBusy && !store.state.inbox.length);
    await sleep(800);
  }
  return (await master.masterView()).op;
};
async function say(text: string) {
  const n = prompts().length;
  store.postChat('user', text);
  enqueue('you', text);
  await until(`the turn for "${text}"`, () => prompts().length > n);
  await idle();
}

const starts = () => (fs.existsSync(startsFile) ? fs.readFileSync(startsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { sid: string; model: string; effort: string; resume: boolean }) : []);
const housekeeping = () => prompts().filter((p) => p.text.includes('[upa · housekeeping]')).length;
const switchLines = () => chat().filter((m) => m.meta?.kind === 'model-switch');
const lastStartFor = (sid: string) => starts().findLast((s) => s.sid === sid);

test('switch_model: validated, queued behind holds, compact / keep / clear, sticky, shown on the chip and logged', { timeout: 300_000 }, async () => {
  master.startMaster();
  await say('first');
  await say('second');
  await say('third');
  assert.equal(starts().at(-1)?.model, 'claude-opus-5-5');
  assert.equal((await master.masterView()).model, 'Opus 5.5', 'the chip');
  await (await import('../server/claudemodels.ts')).claudeModels(true);

  // An unknown model is refused by the verb, nothing queued.
  const caller = { role: 'master' as const, session: 'master', workerId: null };
  const verb = (name: string, args: unknown) => callVerb(name, args, caller, 'mcp');
  await assert.rejects(verb('switch_model', { model: 'gpt-5' }), /isn't a model/);
  await assert.rejects(verb('switch_model', { model: 'sonnet', mode: 'wipe' }));

  // 1. Sonnet low, compact (the default): memory saved, summary kept, a new session on Sonnet, one line in the chat.
  const r = (await verb('switch_model', { model: 'Sonnet 5.5', effort: 'low' })) as Record<string, unknown>;
  assert.equal(r.ok, true);
  assert.equal(r.model, 'claude-sonnet-5-5');
  await until('the switch line', () => switchLines().length === 1);
  assert.equal(switchLines()[0].text, "Now on Sonnet 5.5 (low); say 'back to Opus' to return");
  assert.equal(housekeeping(), 1, 'memory saved and compacted first');
  assert.ok(chat().some((m) => m.meta?.kind === 'compact'));
  await say('fourth, on sonnet');
  const fourth = prompts().find((p) => p.text.includes('fourth'))!;
  assert.match(fourth.text, /SUMMARY: the user is testing the model switch\./, 'the summary carried over');
  assert.deepEqual({ ...lastStartFor(fourth.sid), sid: undefined }, { sid: undefined, model: 'claude-sonnet-5-5', effort: 'low', resume: false });
  const v = await master.masterView();
  assert.equal(v.model, 'Sonnet 5.5', 'the chip shows the new model');
  assert.equal(v.effort, 'low');
  assert.equal(store.state.modelSwitch?.model, 'claude-sonnet-5-5', 'kept in the agent state');
  assert.equal(store.state.modelLog?.at(-1)?.to, 'claude-sonnet-5-5', 'logged');
  const usage = (await verb('usage_today', {})) as { model: { current: string; switches_today: number }; summary: string };
  assert.equal(usage.model.current, 'Sonnet 5.5');
  assert.equal(usage.model.switches_today, 1);
  assert.match(usage.summary, /Model: Sonnet 5\.5 now · 1 switch today/);
  assert.match(fs.readFileSync(path.join(process.env.UPA_HOME!, 'master', 'CLAUDE.md'), 'utf8'), /You run on Sonnet 5\.5 \(effort low\)\. `switch_model/);

  // 2. Back to Opus, keep, while an approval asked for in the last turn is pending: it waits, then runs.
  store.update((s) => s.approvals.push({ id: 'ap1', title: 'Publish', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: new Date().toISOString(), decidedAt: null }));
  const held = master.requestModelSwitch({ model: 'opus', mode: 'keep', effort: 'medium' }, 'ui') as Record<string, unknown>;
  assert.equal(held.waitsFor, 'approval');
  await sleep(2500);
  assert.equal(switchLines().length, 1, 'held while the approval is pending');
  assert.equal((await master.masterView()).switchPending?.waitsFor, 'approval');
  // A canvas review holds it too, after the approval is decided.
  store.update((s) => {
    s.approvals[0].status = 'approved';
    s.canvas.review = { on: true, seq: 1, by: 'user', at: new Date().toISOString() };
  });
  master.kickMaster();
  await sleep(2000);
  assert.equal(switchLines().length, 1, 'held while the canvas review is on');
  assert.equal((await master.masterView()).switchPending?.waitsFor, 'review');
  store.update((s) => (s.canvas.review = { on: false, seq: 2, by: 'user', at: new Date().toISOString() }));
  master.kickMaster();
  await until('the second switch', () => switchLines().length === 2);
  assert.equal(switchLines()[1].text, "Now on Opus 5.5 (medium); say 'back to Sonnet' to return");
  assert.equal(housekeeping(), 1, 'keep: no compaction');
  assert.equal(store.state.modelSwitch ?? null, null, 'back on the setting: no override');
  const sidBefore = prompts().at(-1)!.sid;
  await say('fifth, on opus');
  const fifth = prompts().find((p) => p.text.includes('fifth'))!;
  assert.equal(fifth.sid, sidBefore, 'keep: the same conversation');
  assert.deepEqual(lastStartFor(fifth.sid)!.model, 'claude-opus-5-5');
  // (Claude Code is started with --resume <the same id> when its transcript exists; the fake writes none.)

  // 3. Haiku, clear, asked while an awaited watch's reply is due: it waits for that, then compacts (memory saved) and
  // empties the chat; only the markers and the line remain.
  const watch = { id: 'w1', what: 'the seo worker', checkBy: null, until: new Date(Date.now() + 3600_000).toISOString(), createdAt: new Date().toISOString(), awaited: true };
  store.update((s) => (s.watchdog = { log: [], ...(s.watchdog ?? {}), watches: [watch] }));
  assert.equal((master.requestModelSwitch({ model: 'claude-haiku-5-5', effort: 'high', mode: 'clear' }, 'ui') as Record<string, unknown>).waitsFor, 'awaited');
  await sleep(2000);
  assert.ok(!switchLines().at(-1)!.text.startsWith('Now on Haiku'), 'held while the awaited watch is due');
  store.update((s) => (s.watchdog!.watches = []));
  master.kickMaster();
  await until('the third switch', () => switchLines().length >= 1 && switchLines().at(-1)!.text.startsWith('Now on Haiku'));
  assert.equal(housekeeping(), 2, 'memory saved before the clear');
  assert.deepEqual(chat().map((m) => m.meta?.kind), ['clear', 'model-switch']);
  await say('sixth, on haiku');
  const sixth = prompts().find((p) => p.text.includes('sixth'))!;
  assert.doesNotMatch(sixth.text, /SUMMARY/, 'clear: no summary carried over');
  assert.equal(lastStartFor(sixth.sid)!.model, 'claude-haiku-5-5');

  // 4. Sticky: a restart of the session (and the state file, which a server restart reads back) stays on Haiku.
  await master.restartMaster();
  await say('seventh, after a restart');
  const seventh = prompts().find((p) => p.text.includes('seventh'))!;
  assert.deepEqual({ model: lastStartFor(seventh.sid)!.model, effort: lastStartFor(seventh.sid)!.effort }, { model: 'claude-haiku-5-5', effort: 'high' });
  store.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.UPA_HOME!, 'state', 'state.json'), 'utf8'));
  assert.equal(saved.modelSwitch.model, 'claude-haiku-5-5');
  assert.equal(saved.modelLog.length, 3);
});
