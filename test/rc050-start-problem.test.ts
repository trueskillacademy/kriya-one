import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// The founder's chat said "Not running" while the server was fine and no engine was usable (none signed in, the agy
// probe blocked). The status now says what is wrong; "Not running" stays for a session that really isn't there.
process.env.UPA_HOME = path.join(tmpDir('upa-rc050-problem-'), 'home');
process.env.UPA_NO_AGENTS = '1';
const master = await import('../server/master.ts');

test('a turn that could not start because no engine is signed in reads "No AI engine is ready …"', () => {
  assert.equal(master.startProblemOf('signed-out', 'Not signed in to Claude: …'), master.NO_ENGINE_READY);
  assert.equal(master.startProblemOf('error', 'Codex is not signed in'), master.NO_ENGINE_READY);
  assert.match(master.NO_ENGINE_READY, /^No AI engine is ready: sign in to one in Settings → Sign-ins → AI accounts$/);
  assert.equal(master.startProblemOf('error', 'Kriya’s sandbox (bubblewrap) is blocked here'), 'The assistant can’t start: Kriya’s sandbox (bubblewrap) is blocked here');
  assert.equal(master.startProblemOf('done', undefined), null);
});

test('the status shows the problem instead of "Not running"; with no problem, "Not running" stays', () => {
  const dot = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'app', 'status-dot.js'), 'utf8');
  assert.match(dot, /if \(m\.problem && \(m\.status === 'stopped'[^\n]*return \['error', m\.problem\]/);
  assert.ok(dot.indexOf("m.problem &&") < dot.indexOf("return ['off', 'Not running']"));
  const bar = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'app', 'master-status.js'), 'utf8');
  assert.match(bar, /const label = m\.problem && \(\['stopped', 'idle', 'exited'\]\.includes\(m\.status\) \|\| \(m\.status === 'attention' && m\.problemHref\)\) \? m\.problem : stateLabel;/);
});

test('masterView carries the problem (null while nothing is wrong)', async () => {
  const v = await master.masterView();
  assert.equal(v.problem, null);
});

test('NAT-UX7: no engine ready → the chat says so once with the way to Settings → Sign-ins (never "Kriya is not running")', () => {
  assert.equal(master.NO_ENGINE_HREF, '/setup#settings/signins/accounts');
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'master.ts'), 'utf8');
  assert.ok(src.includes("if (problem === NO_ENGINE_READY && startProblem !== NO_ENGINE_READY && r.reason !== 'signed-out') store.postChat('event', NO_ENGINE_READY, { kind: 'no-engine', error: true });"));
  assert.match(src, /problemHref: startProblem === NO_ENGINE_READY \? NO_ENGINE_HREF : null/);
  const chat = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'app', 'chat.js'), 'utf8');
  assert.match(chat, /const NO_ENGINE_HREF = '\/setup#settings\/signins\/accounts';/);
  assert.match(chat, /meta\.kind === 'no-engine'[\s\S]{0,300}h\('a', \{ href: NO_ENGINE_HREF \}, 'Open Settings → Sign-ins'\)/);
  const bar = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'app', 'master-status.js'), 'utf8');
  assert.match(bar, /const problemChip = \(m, label\) => \(m\.problemHref && label === m\.problem \? h\('a'/);
  assert.equal(bar.match(/\['problem', problemChip\(m, label\)\]/g)?.length, 2, 'in both bar layouts');
  // A signed-out turn's own note carries the link (kind no-engine); the loop adds its line only for other causes.
  assert.ok(src.includes("if (r.reason === 'signed-out' && !r.sent && masterHarness !== 'local') store.postChat('event', `No AI engine is ready: ${r.error ?? "), 'an unsent signed-out turn: No AI engine is ready, with the link');
  assert.ok(src.includes("error: true, kind: 'no-engine', ...turnOrigin() });"));
  assert.match(src, /startProblem !== NO_ENGINE_READY && r\.reason !== 'signed-out'\) store\.postChat/);
  for (const f of ['web/app/chat.js', 'web/app/master-status.js', 'web/app/status-dot.js', 'server/master.ts']) {
    assert.doesNotMatch(fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8'), /Kriya is not running/);
  }
});

test('NAT-UX7: masterView has no link while nothing is wrong', async () => {
  const v = await master.masterView();
  assert.equal(v.problemHref, null);
});

test('NAT-UX7: Claude Code quitting at once because nobody signed in (reason "exited") is the no-engine case too', () => {
  const exited: { ok: boolean; sent: boolean; text: string; reason: string; error?: string } = { ok: false, sent: false, text: '', reason: 'exited' };
  const out = [{ id: 'claude', signedIn: false }, { id: 'codex', signedIn: true }] as never;
  const r = master.notSignedInExit(exited, 'claude', out);
  assert.equal(r.reason, 'signed-out');
  assert.equal(master.startProblemOf(r.reason, r.error), master.NO_ENGINE_READY);
  // Signed in (or not known): an exit stays an exit; a turn that was sent or finished is never re-labelled.
  assert.equal(master.notSignedInExit(exited, 'codex', out).reason, 'exited');
  assert.equal(master.notSignedInExit(exited, 'agy', out).reason, 'exited');
  assert.equal(master.notSignedInExit({ ...exited, sent: true }, 'claude', out).reason, 'exited');
  assert.equal(master.notSignedInExit({ ...exited, reason: 'timeout' }, 'claude', out).reason, 'timeout');
});
