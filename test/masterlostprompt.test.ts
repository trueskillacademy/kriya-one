import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// COMPACT-STUCK1 for the assistant itself: its first prompt after a compaction (summary + the waiting message) is lost by
// the fresh session. The real master loop (server/master.ts) on a fake Claude Code in real tmux.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-masterlost-'));
const fakeDir = path.join(tmp, 'fake');
fs.mkdirSync(fakeDir);
const bin = path.join(tmp, 'claude.mjs');
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'fake-claude-delivery.mjs'), bin);
fs.chmodSync(bin, 0o755);
Object.assign(process.env, { UPA_HOME: path.join(tmp, 'home'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), UPA_CLAUDE_BIN: bin, UPA_TMUX_SOCKET: `upa-test-masterlost-${process.pid}`, UPA_WATCHDOG_MIN: '0', UPA_PROMPT_LOST_MS: '1000' });
for (const k of ['UPA_NO_AGENTS', 'UPA_SESSION_USER', 'UPA_LAUNCHPAD_URL']) delete process.env[k];

const { store } = await import('../server/store.ts');
store.load();
(await import('../server/tools.ts')).loadTools();
const { enqueue } = await import('../server/inbox.ts');
const master = await import('../server/master.ts');
const { tmux } = await import('../server/tmux.ts');

after(async () => {
  await master.masterSession.kill().catch(() => {});
  await tmux(['kill-server']).catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

const lines = (f: string) => (fs.existsSync(path.join(fakeDir, f)) ? fs.readFileSync(path.join(fakeDir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { sid: string; text: string }) : []);
async function until(what: string, fn: () => boolean, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (fn()) return;
  assert.fail(`timed out: ${what}\n${JSON.stringify(store.chatMessages(50).map((m) => m.text))}`);
}

// Lost 3 times: the session's own two more pastes don't help either, so the loop tries once more on a session started afresh.
for (const lost of [1, 3]) {
  test(`the first prompt after a compaction is lost ${lost} time(s): it still arrives, once, with the summary`, { timeout: 90_000 }, async () => {
    const n = lines('prompts.jsonl').length;
    const gone = lines('dropped.jsonl').length;
    fs.writeFileSync(path.join(fakeDir, 'master'), ['reply:90', 'reply:90', ...Array(lost).fill('drop'), 'reply:3'].join('\n') + '\n');
    delete store.state.autoCompact;
    if (!n) master.startMaster();
    enqueue('you', `question ${lost}`);
    await until('the turn', () => lines('prompts.jsonl').length === n + 1);
    enqueue('you', `follow-up ${lost}`, { waits: true }); // not into the turn that runs (sendnow.ts): this is about the prompt after the compaction
    await until('the follow-up in the fresh session', () => lines('prompts.jsonl').length === n + 3);
    const [, summary, next] = lines('prompts.jsonl').slice(n);
    assert.match(summary!.text, /housekeeping/);
    assert.match(next!.text, new RegExp(`SUMMARY: half of the report[\\s\\S]*follow-up ${lost}`));
    assert.notEqual(next!.sid, summary!.sid);
    assert.equal(lines('dropped.jsonl').length, gone + lost);
    await until('idle, nothing waiting', () => !master.masterSession.isBusy && !store.state.inbox.length);
    assert.equal(lines('prompts.jsonl').length, n + 3, 'not sent twice');
    assert.equal(store.state.carryOver, null);
  });
}
