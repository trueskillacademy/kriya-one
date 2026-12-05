import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// CX1 (0.4.12) through the real master loop (server/master.ts) and a fake `claude` in real tmux (as
// autocompact-loop.test.ts): a long session where the master is busy with back-to-back inbox items. A turn ends at 74%
// (threshold 70%) with an approval it asked for still pending and two more items already waiting: the compaction runs
// at the end of that turn, before the next item (the items wait in the inbox), instead of being held while the context
// keeps growing. The chat is archived (MEM1) before the compaction replaces it, and the panel's master view carries the
// context % and the level it compacts at.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-autocompact-queue-'));
const pctFile = path.join(tmp, 'pct');
const promptsFile = path.join(tmp, 'prompts.jsonl');
const delayFile = path.join(tmp, 'delay');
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
    const delay = Number(fs.existsSync(${JSON.stringify(delayFile)}) ? fs.readFileSync(${JSON.stringify(delayFile)}, 'utf8') : 0);
    setTimeout(() => {
      const pct = Number(fs.readFileSync(${JSON.stringify(pctFile)}, 'utf8'));
      const reply = text.includes('[upa · housekeeping]') ? 'SUMMARY: the user is testing auto-compact.' : 'Done.';
      process.stdout.write('● ' + reply + '\\n\\n');
      box();
      fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid, context_window: { used_percentage: pct } }));
      fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
    }, text.includes('[upa · housekeeping]') ? 0 : delay);
  }
});
`,
  { mode: 0o755 },
);
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = `upa-test-acqueue-${process.pid}`;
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

test('a long busy session: at the end of the turn over 70%, compacted before the next inbox item even with an approval pending', { timeout: 180_000 }, async () => {
  master.startMaster();
  await say('first: plan the launch');
  await say('second: draft the post');
  assert.equal(prompts().filter((p) => p.text.includes('[upa · housekeeping]')).length, 0);

  // A slow turn that ends at 74%; it asks for an approval, and two worker reports arrive while it runs.
  fs.writeFileSync(pctFile, '74');
  fs.writeFileSync(delayFile, '2500');
  store.postChat('user', 'third: publish it once I approve');
  enqueue('you', 'third: publish it once I approve');
  await until('the third turn', () => prompts().some((p) => p.text.includes('third: publish')));
  store.update((s) => s.approvals.push({ id: 'ap1', title: 'Publish the post', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: new Date().toISOString(), decidedAt: null }));
  enqueue('worker w1', 'Worker w1 finished: the images are resized.');
  enqueue('worker w2', 'Worker w2 finished: the captions are written.');
  assert.equal(store.state.inbox.length, 2, 'they wait while the turn runs');
  fs.writeFileSync(delayFile, '0');

  await until('the compaction', () => chat().some((m) => /^Auto-compacted at/.test(m.text)));
  await idle();
  const all = prompts();
  const at = all.findIndex((p) => p.text.includes('[upa · housekeeping]'));
  assert.ok(at > 0, 'compacted');
  assert.equal(all.filter((p) => p.text.includes('[upa · housekeeping]')).length, 1, 'once');
  assert.ok(all[at - 1].text.includes('third: publish'), 'right after the turn that crossed the threshold');
  const next = all[at + 1];
  assert.ok(next, 'the waiting items were delivered after it');
  assert.match(next.text, /\[upa · conversation compacted\][\s\S]*SUMMARY: the user is testing auto-compact\./);
  assert.match(next.text, /images are resized[\s\S]*captions are written/, 'both waiting items, in the first prompt of the new conversation');
  assert.notEqual(next.sid, all[at].sid, 'a fresh conversation');
  assert.equal(chat().find((m) => /^Auto-compacted at/.test(m.text))!.text, 'Auto-compacted at 74% (threshold 70%)');
  assert.ok(chat().some((m) => m.meta?.kind === 'approval' || store.state.approvals.some((a) => a.status === 'pending')), 'the approval is still pending');

  // MEM1: the chat as it was, archived before the compaction replaced it.
  const dir = path.join(process.env.UPA_HOME!, 'state', 'chat-archive');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  assert.equal(files.length, 1);
  const text = fs.readFileSync(path.join(dir, files[0]), 'utf8');
  for (const s of ['first: plan the launch', 'second: draft the post', 'third: publish it once I approve', 'Done.']) assert.ok(text.includes(s), `archived: ${s}`);
  assert.match(text, /reason: auto-compaction/);
  assert.equal(fs.statSync(path.join(dir, files[0])).mode & 0o777, 0o600);
  assert.ok(!chat().some((m) => m.text === 'first: plan the launch'), 'and the chat itself was compacted');

  // The panel's view of the master: the context % and the level it compacts at.
  const v = await master.masterView();
  assert.equal(v.contextPct, 74);
  assert.equal(v.autoCompactPct, 70);
});
