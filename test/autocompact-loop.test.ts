import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Auto-compact through the real master loop (server/master.ts): a fake `claude` in real tmux answers each prompt,
// writes the Stop hook's stop.json and a status line whose context_window.used_percentage the test sets. When it
// crosses 70% during a turn, exactly one compaction runs after that turn (memory prompt, summary carried over) and the
// chat says "Auto-compacted at 71% (threshold 70%)"; a pending approval asked for in the last turn holds it.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-autocompact-loop-'));
const pctFile = path.join(tmp, 'pct');
const promptsFile = path.join(tmp, 'prompts.jsonl');
const fake = path.join(tmp, 'fake-claude.mjs');
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
process.title = 'claude';
const args = process.argv.slice(2);
const sid = args[args.indexOf('--session-id') + 1] && args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : args[args.indexOf('--resume') + 1];
const state = process.env.UPA_STATE;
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
    const reply = text.includes('[upa · housekeeping]') ? 'SUMMARY: the user is testing auto-compact.' : 'Done.';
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
process.env.UPA_TMUX_SOCKET = `upa-test-autocompact-${process.pid}`;
process.env.UPA_WATCHDOG_MIN = '0';
delete process.env.UPA_NO_AGENTS;
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_LAUNCHPAD_URL;
fs.writeFileSync(pctFile, '40');

const { store } = await import('../server/store.ts');
store.load();
const { loadTools } = await import('../server/tools.ts');
loadTools();
const { enqueue } = await import('../server/inbox.ts');
const master = await import('../server/master.ts');
const ac = await import('../server/autocompact.ts');
const { tmux } = await import('../server/tmux.ts');
ac.setThresholds({ master: 70 });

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

test('crossing 70% between turns compacts exactly once, after the turn, with the chat note; an approval holds it', { timeout: 180_000 }, async () => {
  master.startMaster();
  await say('first');
  await say('second');
  assert.equal(prompts().filter((p) => p.text.includes('[upa · housekeeping]')).length, 0, 'below the threshold: nothing');

  // This turn ends with the context at 71%; it asks for an approval in it, so the compaction waits.
  fs.writeFileSync(pctFile, '71');
  store.postChat('user', 'third');
  enqueue('you', 'third');
  await until('the third turn', () => prompts().some((p) => p.text.includes('third')));
  store.update((s) => s.approvals.push({ id: 'ap1', title: 'Publish', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: new Date().toISOString(), decidedAt: null }));
  await idle();
  await sleep(1500);
  assert.equal(prompts().filter((p) => p.text.includes('[upa · housekeeping]')).length, 0, 'held while the approval is pending');
  assert.deepEqual(ac.checkMaster({ pct: () => 71, busy: () => false, run: () => assert.fail('must not run') }), { due: false, why: 'approval' });

  // Decided: the next look between turns compacts, once, before the next message is sent.
  store.update(() => (store.state.approvals[0].status = 'approved'));
  await say('fourth (after the approval)');
  await until('the compaction', () => chat().some((m) => /^Auto-compacted at/.test(m.text)));
  await idle();
  const housekeeping = prompts().filter((p) => p.text.includes('[upa · housekeeping]'));
  assert.equal(housekeeping.length, 1, 'exactly one compaction');
  const notes = chat().filter((m) => /^Auto-compacted at/.test(m.text));
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, 'Auto-compacted at 71% (threshold 70%)');
  assert.ok(chat().some((m) => m.meta?.kind === 'compact'), 'the usual "Conversation compacted · memory saved" marker');
  // It ran between two turns (third, then the compaction, then fourth in a fresh conversation from the summary).
  const all = prompts();
  const at = all.findIndex((p) => p.text.includes('[upa · housekeeping]'));
  assert.ok(all[at - 1].text.includes('third'));
  const fourth = all[at + 1];
  assert.ok(fourth?.text.includes('fourth'), JSON.stringify(all.map((p) => [p.sid.slice(0, 6), p.text.slice(-60)])) + JSON.stringify(chat().map((m) => m.text)));
  assert.match(fourth.text, /\[upa · conversation compacted\][\s\S]*SUMMARY: the user is testing auto-compact\./);
  assert.notEqual(fourth.sid, all[at].sid, 'a fresh conversation');
  assert.ok(chat().some((m) => m.role === 'assistant' && m.text === 'Done.' && Date.parse(m.ts) > Date.parse(notes[0].ts)), 'the fourth message was answered');
  // The new conversation stays over the threshold for a moment (status says 71 again): not again within 10 minutes.
  await say('fifth');
  assert.equal(prompts().filter((p) => p.text.includes('[upa · housekeeping]')).length, 1, 'still one');
});
