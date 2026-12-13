// RE-04 upgrade in place (REPORT §5.1, C5/C6; NAT-UPG1/NAT-UPG2): a person's way of updating, on the real app.
//   1. replace while running: the Lab (window + backend on build N) is overwritten by N+1; the old backend keeps
//      serving and says its app folder was replaced (/healthz appStale); quit + open the app: the shell restarts the
//      backend on N+1, the master comes back on a live tmux server and answers;
//   2. stale server + upgrade again: the window is quit, the backend left running (Cmd+Q / tray Quit), N+2 is
//      installed over N+1, the app opened: the backend still running from the replaced folder is found stale and
//      restarted on N+2.
// N+1 and N+2 are Lab builds of the same commit with their own build stamps (run.mjs --build-linux makes them;
// REAL_ENV_BUILD_N1 / REAL_ENV_BUILD_N2 otherwise).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { tokensAllowed } from '../lib/budget.mjs';
import { get, labUp, needs, post, realTurn, record, shot, waitFor } from '../lib/lab.mjs';

const N1 = process.env.REAL_ENV_BUILD_N1 || '';
const N2 = process.env.REAL_ENV_BUILD_N2 || '';
const buildOf = async (art) => (await get(`/artifact-info?path=${encodeURIComponent(art)}`))?.build ?? null;
const onBuild = (build, what) => waitFor(() => get('/state').then((s) => (s.healthy && s.build === build ? s : null)), { timeoutMs: 900_000, everyMs: 3000, what });
const masterBack = (what) => waitFor(() => get('/sessions/master').then((m) => (['idle', 'attention'].includes(m.status) ? m : null)), { timeoutMs: 300_000, everyMs: 3000, what });

async function relaunch({ stopBackend = false } = {}) {
  await post('/app/quit', { stopBackend });
  await waitFor(() => get('/window').then((w) => (!w.up ? w : null)), { timeoutMs: 60_000, everyMs: 1000, what: 'the Lab window to close' }).catch(() => null);
  await post('/app/launch');
}

test('RE-04a replace while running (N → N+1), then quit + open: the backend restarts on N+1', { timeout: 1_800_000 }, async (t) => {
  if (!needs(t, !!N1 && fs.existsSync(N1), 'no N+1 Lab build (REAL_ENV_BUILD_N1 / run.mjs --n1 / --build-linux)')) return;
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  const before = await get('/state');
  const want = await buildOf(N1);
  assert.ok(want && want !== before.build, `N+1 (${want}) is another build than the running one (${before.build})`);
  const t0 = Date.now();
  const inst = await post('/app/install', { artifact: N1, overwrite: true });
  const during = await waitFor(() => get('/state').then((s) => (s.healthy && s.appStale === true ? s : null)), { timeoutMs: 60_000, everyMs: 2000, what: 'the old backend to see its app folder replaced' }).catch(() => null);
  const now = during ?? (await get('/state'));
  // server/config.ts appRootStamp() is the folder's dev:inode; a delete-then-copy replace on ext4 / APFS can hand the
  // new folder the inode the old one just freed, and then the old backend never sees that it was replaced
  const inodeReused = !!before.appRootIno && before.appRootIno === now.appRootIno;
  record('upgrade.replace-running.stale-seen', !!during, { from: before.build, to: want, oldBackendStillServing: !!now.healthy, oldBackendBuild: now.build, appStale: now.appStale, replaced: inst.replaced, appRootIno: { before: before.appRootIno, after: now.appRootIno }, inodeReused });
  await relaunch();
  const after = await onBuild(want, `the backend on N+1 (${want})`);
  const m = await masterBack('the master after the upgrade');
  record('upgrade.replace-running', after.build === want && after.backendPid !== before.backendPid, { ms: Date.now() - t0, backendPid: { before: before.backendPid, after: after.backendPid }, tmuxServerCwdDeleted: after.tmux.serverCwdDeleted, master: m.status });
  await shot('upgrade-n1');
  assert.notEqual(after.tmux.serverCwdDeleted, true, 'after the upgrade the master runs on a tmux server in a deleted folder');
  if (tokensAllowed()) await realTurn(m.engine, { test: 'after upgrade N+1' });
});

test('RE-04b stale server + upgrade again: window quit, backend left running, N+2 installed, app opened', { timeout: 1_800_000 }, async (t) => {
  if (!needs(t, !!N2 && fs.existsSync(N2), 'no N+2 Lab build (REAL_ENV_BUILD_N2 / run.mjs --n2 / --build-linux)')) return;
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  const before = await get('/state');
  const want = await buildOf(N2);
  assert.ok(want && want !== before.build, `N+2 (${want}) is another build than the running one (${before.build})`);
  const t0 = Date.now();
  await post('/app/quit', { stopBackend: false });
  await waitFor(() => get('/window').then((w) => (!w.up ? w : null)), { timeoutMs: 60_000, everyMs: 1000, what: 'the Lab window to close' }).catch(() => null);
  const quitState = await get('/state');
  record('upgrade.stale-server.backend-kept', quitState.healthy && quitState.backendPid === before.backendPid, { backendPid: quitState.backendPid });
  await post('/app/install', { artifact: N2, overwrite: true });
  const stale = await get('/state');
  await post('/app/launch');
  const after = await onBuild(want, `the stale backend replaced by N+2 (${want})`);
  const m = await masterBack('the master after upgrading again');
  record('upgrade.stale-server-upgrade-again', after.build === want, { ms: Date.now() - t0, staleSeen: stale.appStale, from: before.build, to: after.build, backendPid: { before: before.backendPid, after: after.backendPid }, tmuxServerCwdDeleted: after.tmux.serverCwdDeleted, master: m.status });
  await shot('upgrade-n2');
  assert.notEqual(after.tmux.serverCwdDeleted, true);
  if (tokensAllowed()) await realTurn(m.engine, { test: 'after upgrade N+2' });
});
