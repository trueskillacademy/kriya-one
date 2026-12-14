import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// NAT-PLAN1 · A Claude plan without Claude Code or without the model Kriya asks for (an Enterprise seat: "There's an
// issue with the selected model (…). It may not exist or you may not have access to it.") made the master exit at
// start, and the chat said only "session not ready (exited)". Now the screen Claude Code left is read: a plan/model
// problem is said plainly ("your Claude plan doesn't include Claude Code / this model: pick another model or engine"),
// in the chat (with the way to Settings → AI engines) and in Settings (the Claude sign-in box's note); any other exit
// at start carries what Claude Code said. A fake `claude` in real tmux, as test/signedout.test.ts.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-plan1-'));
const fake = path.join(tmp, 'fake-claude.mjs');
const MODE = path.join(tmp, 'mode');
const MODEL_ERR = "There's an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it. Run /model to pick a different model.";
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
import { readFileSync } from 'node:fs';
process.title = 'claude';
const mode = (() => { try { return readFileSync(${JSON.stringify(MODE)}, 'utf8').trim(); } catch { return ''; } })();
const rule = '─'.repeat(60);
const box = () => process.stdout.write(rule + '\\n❯ \\n' + rule + '\\n  assistant · Opus · $0 · context 0%\\n');
if (mode === 'exit-model') { process.stderr.write(${JSON.stringify(MODEL_ERR)} + '\\n'); process.exit(1); }
if (mode === 'exit-print') { process.stderr.write('Error: Input must be provided either through stdin or as a prompt argument when using --print\\n'); process.exit(1); }
if (mode === 'exit-other') { process.stderr.write('Error: EACCES: permission denied, open /x/settings.json\\n'); process.exit(1); }
if (mode === 'exit-silent') process.exit(1);
process.stdout.write(' Claude Code (fake)\\n\\n');
box();
process.stdin.setRawMode?.(true);
process.stdin.on('data', (d) => { if (String(d).includes('\\r')) { process.stdout.write('❯ hi\\n  ⎿  ' + ${JSON.stringify(MODEL_ERR)} + '\\n\\n'); box(); } });
`,
  { mode: 0o755 },
);
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = `upa-test-plan1-${process.pid}`;
process.env.UPA_API_ERROR_GRACE_MS = '500';
delete process.env.UPA_SESSION_USER;

const { Session } = await import('../server/session.ts');
const plan = await import('../server/claudeplan.ts');
const { tmux } = await import('../server/tmux.ts');

after(async () => {
  await tmux(['kill-server']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const spec = { label: 'assistant', cwd: path.join(tmp, 'home', 'master'), model: 'opus', effort: 'low', mcpServers: {}, allowTools: [], addDirs: [] };

test('reading what Claude Code said when it quit: plan / model access, no terminal, anything else, nothing', () => {
  const m = plan.explainClaudeExit(`some banner\n${MODEL_ERR}\n\n[claude exited; upa restarts it before the next turn]\nuser@host:~$ `);
  assert.equal(m.kind, 'plan');
  assert.match(m.text, /Claude plan doesn’t include Claude Code or this model/);
  assert.match(m.text, /another model|another engine/);
  assert.match(m.text, /Settings/);
  assert.equal(plan.explainClaudeExit('Your organization does not have access to Claude Code. Contact your admin.').kind, 'plan');
  const p = plan.explainClaudeExit('Error: Input must be provided either through stdin or as a prompt argument when using --print');
  assert.equal(p.kind, 'notty');
  assert.match(p.text, /terminal/);
  const o = plan.explainClaudeExit('Error: EACCES: permission denied, open /x/settings.json\n[claude exited; upa restarts it before the next turn]\n$ ');
  assert.equal(o.kind, 'other');
  assert.match(o.text, /EACCES: permission denied/);
  assert.doesNotMatch(o.text, /upa restarts/);
  const n = plan.explainClaudeExit('\n[claude exited; upa restarts it before the next turn]\nbash-5.2$ \n');
  assert.equal(n.kind, 'other');
  assert.match(n.text, /without saying why/);
  assert.equal(plan.isPlanText(MODEL_ERR), true);
  assert.equal(plan.isPlanText('API Error: 529 overloaded'), false);
});

test('a master that exits at start for want of model access: reason "plan" with the plain words, never a bare "session not ready (exited)"', async () => {
  fs.writeFileSync(MODE, 'exit-model');
  const s = new Session('plan-exit');
  const r = await s.runTurn(spec, 'hi', { timeoutMs: 60_000 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'plan', JSON.stringify(r));
  assert.equal(r.sent, false);
  assert.match(r.error!, /Claude plan doesn’t include Claude Code or this model/);
  assert.match(r.error!, /issue with the selected model/, 'what Claude Code said is kept');
  assert.match(plan.claudeProblem() ?? '', /Claude plan/, 'Settings gets it too');
});

test('any other exit at start carries what Claude Code said', async () => {
  for (const [mode, want] of [['exit-other', /EACCES: permission denied/], ['exit-print', /without a terminal/], ['exit-silent', /without saying why/]] as const) {
    fs.writeFileSync(MODE, mode);
    const s = new Session(`plan-${mode}`);
    const r = await s.runTurn(spec, 'hi', { timeoutMs: 60_000 });
    assert.equal(r.ok, false, mode);
    assert.notEqual(r.error, 'session not ready (exited)', mode);
    assert.match(r.error!, /^session not ready \(exited\): /, `${mode}: the workers' start retry still sees an exit`);
    assert.match(r.error!, want, `${mode}: ${r.error}`);
  }
});

test('the model refused mid-session (Claude Code stays up): the turn ends as "plan", not a 60-minute wait', async () => {
  fs.writeFileSync(MODE, 'idle');
  plan.noteClaudeProblem(null);
  const s = new Session('plan-idle');
  await s.ensure(spec);
  for (let i = 0; i < 50 && (await s.read()).status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 100));
  const t0 = Date.now();
  const r = await s.runTurn(spec, 'hi', { timeoutMs: 60_000 });
  assert.equal(r.reason, 'plan', JSON.stringify(r));
  assert.equal(r.sent, true);
  assert.match(r.error!, /Claude plan doesn’t include Claude Code or this model/);
  assert.ok(Date.now() - t0 < 30_000, 'no hang');
  assert.ok(plan.claudeProblem());
});

test('the chat line offers another engine, and Settings shows the note on Claude’s sign-in box', async () => {
  const { planChatLine, PLAN_HREF } = plan;
  const line = planChatLine('Claude Code', 'Your Claude plan doesn’t include Claude Code or this model: pick another model, or another engine.', false);
  assert.match(line.text, /Your message is kept/);
  assert.equal(line.meta.kind, 'engine-plan');
  assert.equal(line.meta.error, true);
  assert.match(PLAN_HREF, /#settings\//);
  const chat = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'app', 'chat.js'), 'utf8');
  assert.match(chat, /'engine-plan'/, 'the chat draws it with the way to Settings → AI engines');
  const login = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'enginelogin.ts'), 'utf8');
  assert.match(login, /claudeProblem\(\)/, 'the Claude sign-in box carries the note');
  const master = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'master.ts'), 'utf8');
  assert.match(master, /r\.reason === 'plan'/);
});
