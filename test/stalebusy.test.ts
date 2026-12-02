import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// #43: the master printed a watchdog digest quoting a worker's "esc to interrupt"; the quote stayed on screen, the
// session read as working for 6 hours and every message got "session not ready (working)". A fake `claude` in real
// tmux, named by --name: "quoted" ends its reply with that quote; "frozen" leaves a spinner on a screen that no longer
// changes after its Stop hook. Both must take the next message.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-stalebusy-'));
const fake = path.join(tmp, 'fake-claude.mjs');
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
process.title = 'claude'; // what the server looks for in the pane (Node's own name is MainThread)
const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
const mode = arg('--name');
const settings = JSON.parse(fs.readFileSync(arg('--settings'), 'utf8'));
const stop = (text) => { for (const g of settings.hooks.Stop) for (const h of g.hooks) execFileSync('sh', ['-c', h.command], { input: JSON.stringify({ session_id: arg('--session-id'), last_assistant_message: text }) }); };
const rule = '─'.repeat(60);
const draw = (lines) => process.stdout.write('\\x1b[H' + [...lines, '', rule, '❯ ', rule, '  assistant · Opus · $0 · context 1%', "  ⏵⏵ don't ask on (shift+tab to cycle)"].map((l) => l + '\\x1b[K').join('\\r\\n') + '\\x1b[J');
const digest = ['● Watchdog digest: kriya-b3-handoffs says "✻ Rendering carousel… (12s · esc to interrupt)"', '  - kriya-b3-automations: · Pollinating… (7m 16s · ↓ 3.9k tokens) · esc to interrupt'];
if (mode === 'quoted') draw(['❯ how are the workers?', ...digest, '', '✻ Baked for 4s · done 9:21 AM']);
if (mode === 'frozen') {
  draw(['❯ how are the workers?', ...digest, '', '✢ Grooving… (46s · ↓ 3.6k tokens)', '  ⎿  Tip: Use /btw to ask a quick side question']);
  stop('digest sent');
}
let buf = '';
process.stdin.setRawMode?.(true);
process.stdin.on('data', (d) => {
  for (const c of String(d).replace(/\\x1b\\[20[01]~/g, '')) {
    if (c !== '\\r') { buf += c; continue; }
    const prompt = buf.trim();
    buf = '';
    if (!prompt) continue;
    draw(['❯ ' + prompt, '● got: ' + prompt]);
    stop('got: ' + prompt);
  }
});
`,
  { mode: 0o755 },
);
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = `upa-test-stalebusy-${process.pid}`;
process.env.UPA_STALE_BUSY_MS = '3000';
delete process.env.UPA_SESSION_USER;

const { Session } = await import('../server/session.ts');
const { tmux } = await import('../server/tmux.ts');

after(async () => {
  await tmux(['kill-server']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const spec = (label: string) => ({ label, cwd: path.join(tmp, 'home', label), model: 'opus', effort: 'low', mcpServers: {}, allowTools: [], addDirs: [] });

async function started(s: InstanceType<typeof Session>, label: string) {
  await s.ensure(spec(label));
  for (let i = 0; i < 50 && ['starting', 'exited'].includes((await s.read()).status); i++) await new Promise((r) => setTimeout(r, 100));
}

test('a reply quoting "esc to interrupt" is idle at once: the next message is taken', async () => {
  const s = new Session('quoted');
  await started(s, 'quoted');
  const r0 = await s.read();
  assert.equal(r0.status, 'idle');
  assert.equal(r0.staleBusy, undefined);
  const r = await s.runTurn(spec('quoted'), 'hello', { timeoutMs: 30_000 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.text, 'got: hello');
});

test('a spinner frozen on screen after the Stop hook: idle once the screen has not changed for UPA_STALE_BUSY_MS', async () => {
  const s = new Session('frozen');
  await started(s, 'frozen');
  assert.equal((await s.read()).status, 'working');
  const r = await s.runTurn(spec('frozen'), 'hello again', { timeoutMs: 30_000 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.text, 'got: hello again');
});
