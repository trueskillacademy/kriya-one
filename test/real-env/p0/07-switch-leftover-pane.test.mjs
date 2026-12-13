// RE-06 finding (the Linux test server, 12 Dec): switching the master from Claude Code to Codex or Antigravity leaves the
// Claude Code TUI running in tmux session upa-master (server/master.ts switchHarness() ends nothing; tmux outlives
// the backend restart by design), and Codex's / Antigravity's view() reports "working" whenever a upa-master session
// exists (server/codex.ts, server/agy.ts: live = busy || hasSession). The panel then shows "working" with no turn,
// until the next message (runTurn kills the session first). This test states the expected behaviour: after the switch
// no harness of the previous engine runs in the master's pane, and the master is idle without a new message.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHEAP, EFFORT, get, labUp, needs, post, record, shot, waitFor } from '../lib/lab.mjs';

test('RE-06 Claude → Codex: no Claude Code left in the master pane, the master idle without a new message', { timeout: 1_200_000 }, async (t) => {
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  const list = await get('/engines?fresh=1');
  const to = ['codex', 'agy'].find((id) => list.some((e) => e.id === id && e.available && e.signedIn));
  if (!needs(t, !!to, 'needs Codex or Antigravity signed in')) return;
  // start from Claude Code with its TUI up (a switch that needs no turn: no tokens)
  const m0 = await get('/sessions/master');
  if (m0.engine !== 'claude') {
    await post('/engine/switch', { engine: 'claude', model: CHEAP.claude, effort: EFFORT, wait: false });
  }
  await waitFor(() => get('/sessions/master').then((m) => (m.engine === 'claude' && m.pane && ['idle', 'attention'].includes(m.status) ? m : null)), { timeoutMs: 300_000, everyMs: 3000, what: 'Claude Code idle in the master pane' });
  const before = await get('/sessions/master');
  // the switch, as Settings does it, then 3 minutes without a message
  const t0 = Date.now();
  await post('/engine/switch', { engine: to, model: CHEAP[to], effort: EFFORT, wait: false });
  const idle = await waitFor(() => get('/sessions/master').then((m) => (m.engine === to && ['idle', 'attention'].includes(m.status) ? m : null)), { timeoutMs: 180_000, everyMs: 3000, what: `${to} idle` }).catch(() => null);
  const after = await get('/sessions/master');
  const leftover = (after.processTree ?? []).some((p) => p.comm === 'claude');
  await shot(`switch-leftover-${to}`);
  record('switch.leftover-pane', !leftover && !!idle, { from: 'claude', to, msToIdle: idle ? Date.now() - t0 : null, statusAfter3min: after.status, paneCmd: after.pane?.paneCmd ?? null, claudeStillRunning: leftover, beforePaneCmd: before.pane?.paneCmd ?? null });
  assert.equal(leftover, false, `Claude Code still runs in upa-master after switching to ${to}`);
  assert.ok(idle, `the master on ${to} never went idle without a message (status ${after.status})`);
});
