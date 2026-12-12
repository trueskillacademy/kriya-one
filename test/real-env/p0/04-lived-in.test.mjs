// RE-05 lived-in fixtures (REPORT §5.1, C6/C7: the sim always starts clean; a person's machine never is).
//   - stale tmux server: a tmux server already running on the Lab's socket whose working folder no longer exists
//     (an app folder replaced by an upgrade, NAT-UPG1), then a backend restart: the master must come back and answer;
//   - the master's harness killed (crash / OOM), and the whole tmux server killed: Kriya must notice and recover;
//   - previous state dir: the Lab's own instance folder from earlier runs is reused as is (never wiped by the runner);
//   - old LaunchAgent (macOS): a LaunchAgent plist left pointing at a moved app: the next start must rewrite it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { tokensAllowed } from '../lib/budget.mjs';
import { LAB_DIR, get, labUp, needs, post, procCwd, realTurn, record, shot, waitFor } from '../lib/lab.mjs';

// back = idle in a live pane (a status read before the new pane exists is the old session's)
// Claude Code keeps a TUI in the master's pane; Codex and Antigravity start a process per turn (no pane while idle), so
// for them "back" is idle on a live tmux server that is not in a deleted folder.
const masterBack = async (what, timeoutMs = 300_000) => {
  let seen = null;
  try {
    return await waitFor(
      async () => {
        const m = await get('/sessions/master');
        const s = await get('/state');
        seen = { engine: m.engine, status: m.status, pane: m.pane?.name ?? null, tree: (m.processTree ?? []).map((p) => p.comm).slice(0, 4), tmux: { running: s.tmux.running, serverCwdDeleted: s.tmux.serverCwdDeleted, sessions: (s.tmux.sessions ?? []).map((x) => x.name) } };
        if (!['idle', 'attention'].includes(m.status)) return null;
        if (m.engine === 'claude') return m.pane && m.processTree.length ? m : null;
        // Codex / Antigravity: nothing runs between turns; a tmux server, if any, is not in a deleted folder
        return !s.tmux.serverCwdDeleted ? m : null;
      },
      { timeoutMs, everyMs: 3000, what },
    );
  } catch (e) {
    throw new Error(`${e.message} · last seen: ${JSON.stringify(seen)}`);
  }
};
/** Stop the backend through its manager, put `fixture` in place, start it the way the shell does at launch. */
const restartBackend = async (fixture = async () => null) => {
  const stopped = await post('/app/stop-backend');
  const fx = await fixture();
  const started = await post('/app/start-backend');
  await waitFor(() => get('/state').then((s) => (s.healthy ? s : null)), { timeoutMs: 300_000, everyMs: 3000, what: 'the Lab backend after the restart' });
  await post('/signin', {});
  return { stopped: stopped.stopped, started: started.started, fixture: fx };
};

test('RE-05 previous state dir: the Lab instance folder carries over from earlier runs', async (t) => {
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  const inst = path.join(LAB_DIR, 'lab');
  const age = fs.statSync(path.join(inst, 'kriya-one.env')).birthtimeMs || fs.statSync(path.join(inst, 'kriya-one.env')).mtimeMs;
  const sessions = fs.existsSync(path.join(inst, 'agent', 'state', 'sessions')) ? fs.readdirSync(path.join(inst, 'agent', 'state', 'sessions')) : [];
  record('lived-in.previous-state', true, { instanceAgeMin: Math.round((Date.now() - age) / 60_000), sessions });
});

test('RE-05 stale tmux server (deleted cwd) on the Lab socket, then a backend restart: the master comes back', { timeout: 900_000 }, async (t) => {
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  let before = null;
  const r = await restartBackend(async () => {
    // kriya-native.sh stop ends the instance's tmux sessions: the stale server goes in while the backend is down
    const killed = await post('/fault', { kind: 'kill-tmux' });
    const stale = await post('/fault', { kind: 'stale-tmux' });
    before = (await get('/state')).tmux;
    record('lived-in.stale-tmux.fixture', stale.done && before.serverCwdDeleted === true, { killed: killed.done, staleServerPid: before.serverPid, serverCwdDeleted: before.serverCwdDeleted });
    return stale;
  });
  const m = await masterBack('the master after a restart on a stale tmux server');
  const after = await get('/state');
  const cwd = after.tmux.serverPid ? procCwd(after.tmux.serverPid) : null;
  record('lived-in.stale-tmux', ['idle', 'attention'].includes(m.status) && after.tmux.serverCwdDeleted !== true, { stopped: r.stopped, started: r.started, master: m.status, staleServerReplaced: after.tmux.serverPid !== before?.serverPid, serverCwdDeletedAfter: after.tmux.serverCwdDeleted, serverCwd: cwd ? cwd.replace(os.homedir(), '~') : null });
  await shot('lived-in-stale-tmux');
  if (tokensAllowed()) await realTurn(m.engine, { test: 'after stale tmux' });
  assert.notEqual(after.tmux.serverCwdDeleted, true, 'the master runs on a tmux server whose folder is gone');
});

test('RE-05 the master\'s harness is killed: Kriya notices and the master answers again', { timeout: 900_000 }, async (t) => {
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  const f = await post('/fault', { kind: 'harness-exit' });
  if (!needs(t, f.done, `no harness process to kill (${f.why ?? ''})`)) return;
  const t0 = Date.now();
  const seen = await waitFor(() => get('/sessions/master').then((m) => (!['idle', 'working'].includes(m.status) ? m : null)), { timeoutMs: 60_000, everyMs: 1000, what: 'Kriya to notice the harness exit' }).catch(() => null);
  // a person's way back: the panel's restart of the session when it does not come back by itself
  let m = await masterBack('the master after the harness was killed', 120_000).catch(() => null);
  let how = 'by itself';
  if (!m) {
    await post('/sessions/master/clear').catch(() => {});
    m = await masterBack('the master after Clear');
    how = 'after Clear';
  }
  record('lived-in.harness-exit', !!m, { killed: f.comm, noticedAs: seen?.status ?? null, backMs: Date.now() - t0, how });
  await shot('lived-in-harness-exit');
  if (tokensAllowed()) await realTurn(m.engine, { test: 'after harness exit' });
});

test('RE-05 old LaunchAgent pointing at a moved app (macOS)', { timeout: 600_000 }, async (t) => {
  if (!needs(t, process.platform === 'darwin', 'macOS only (LaunchAgent)')) return;
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', 'in.getkriya.one.lab.plist');
  assert.ok(fs.existsSync(plist), 'the Lab LaunchAgent exists');
  const orig = fs.readFileSync(plist, 'utf8');
  const st = await get('/state');
  // an older install's plist: the same label, the app root of a bundle that is no longer there
  fs.writeFileSync(plist, orig.split(st.appRoot).join('/Applications/Kriya One Lab Old.app/Contents/Resources/kriya'));
  await post('/app/quit', { stopBackend: true });
  await post('/app/launch');
  await waitFor(() => get('/state').then((s) => (s.healthy ? s : null)), { timeoutMs: 300_000, everyMs: 3000, what: 'the Lab after relaunch with an old LaunchAgent' });
  const now = fs.readFileSync(plist, 'utf8');
  record('lived-in.old-launchagent', now.includes(st.appRoot) && !now.includes('Kriya One Lab Old.app'), { rewritten: now !== orig });
  assert.ok(now.includes(st.appRoot), 'the start rewrote the LaunchAgent to the app that is installed');
});
