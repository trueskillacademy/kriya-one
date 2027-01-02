import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Companion needs two things of a Claude Code session: a message handed to the turn that runs (Session.steer), and an
// end that leaves no command running. A fake `claude` in real tmux writes the transcript lines the real one wrote on
// 25 Dec 2026 (2.1.358): a message taken between two steps is an attachment "queued_command"; one that came too late is
// a user line of its own after the turn's Stop, and runs as another turn by itself.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-companionsession-'));
const fake = path.join(tmp, 'fake-claude.mjs');
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
process.title = 'claude';
const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
const id = process.argv.includes('--resume') ? arg('--resume') : arg('--session-id');
const settings = JSON.parse(fs.readFileSync(arg('--settings'), 'utf8'));
const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(process.cwd()).replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
const log = (o) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\\n'));
const stop = (text) => { for (const g of settings.hooks.Stop) for (const h of g.hooks) execFileSync('sh', ['-c', h.command], { input: JSON.stringify({ session_id: id, last_assistant_message: text }) }); };
const rule = '─'.repeat(60);
const draw = (lines) => process.stdout.write('\\x1b[H' + [...lines, '', rule, '❯ ', rule, "  ⏵⏵ don't ask on (shift+tab to cycle)"].map((l) => l + '\\x1b[K').join('\\r\\n') + '\\x1b[J');
draw(['ready']);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let queued = [], busy = false;
async function turn(prompt) {
  busy = true;
  log({ type: 'user', message: { content: prompt } });
  draw(['❯ ' + prompt, '✢ Grooving… (4s · ↓ 1k tokens)']);
  if (prompt.startsWith('write ')) spawn('sh', ['-c', 'sleep 3; echo late > ' + prompt.slice(6)], { detached: true, stdio: 'ignore' });
  const took = [];
  for (let i = 0; i < (prompt.startsWith('write ') ? 40 : 10); i++) {
    await wait(250);
    if (prompt === 'steps') for (const q of queued.splice(0)) (took.push(q), log({ type: 'attachment', attachment: { type: 'queued_command', prompt: q } }));
  }
  const text = 'did ' + [prompt, ...took].join(' + ');
  log({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  draw(['❯ ' + prompt, '● ' + text]);
  stop(text);
  busy = false;
  if (queued.length) void turn(queued.shift());
}
let buf = '';
process.stdin.setRawMode?.(true);
process.stdin.on('data', (d) => {
  for (const c of String(d).replace(/\\x1b\\[20[01]~/g, '')) {
    if (c !== '\\r') { buf += c; continue; }
    const p = buf.trim();
    buf = '';
    if (p) busy ? queued.push(p) : void turn(p);
  }
});
`,
  { mode: 0o755 },
);
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = `upa-test-companionsession-${process.pid}`;
delete process.env.UPA_SESSION_USER;

const { Session } = await import('../server/session.ts');
const { tmux, paneInfo } = await import('../server/tmux.ts');
const { killBelow } = await import('../server/killtree.ts');

after(async () => {
  await tmux(['kill-server']);
  fs.rmSync(tmp, { recursive: true, force: true });
});
const spec = (n: string) => ({ label: n, cwd: path.join(tmp, 'home', n), model: 'opus', effort: 'low', mcpServers: {}, allowTools: [], addDirs: [] });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const running = async (s: InstanceType<typeof Session>) => {
  for (let i = 0; i < 200 && !fs.existsSync(s.transcriptFile(path.join(tmp, 'home', s.name))); i++) await wait(50);
  await wait(300);
};

test('a message during the turn reaches it: one turn, one answer with both', async () => {
  const s = new Session('in');
  assert.equal(await s.steer('too early'), false, 'no turn runs');
  const t = s.runTurn(spec('in'), 'steps', { timeoutMs: 40_000 });
  await running(s);
  assert.equal(await s.steer('and\n the   rent'), true);
  const r = await t;
  assert.equal(r.text, 'did steps + and the rent', JSON.stringify(r));
  assert.equal(await s.steer('too late'), false, 'the turn is over');
});

test('a message the turn could not take any more runs as its own: runTurn ends after that one, not before', async () => {
  const s = new Session('late');
  const t = s.runTurn(spec('late'), 'essay', { timeoutMs: 40_000 });
  await running(s);
  assert.equal(await s.steer('also a poem'), true);
  const r = await t;
  assert.deepEqual([r.ok, r.text], [true, 'did also a poem']);
});

test('ended in the middle of a command: the command dies with it, though it has a process group of its own', async () => {
  const s = new Session('kill');
  const out = path.join(tmp, 'late.txt');
  const t = s.runTurn(spec('kill'), `write ${out}`, { timeoutMs: 40_000 });
  await running(s);
  const t0 = Date.now();
  const gone = await killBelow((await paneInfo(s.tmuxName))?.pid);
  await s.kill();
  assert.ok(gone.length >= 2, String(gone));
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  assert.equal((await t).ok, false);
  await wait(3500);
  assert.equal(fs.existsSync(out), false, 'nothing was written afterwards');
});

test('stopped while it starts: Companion’s request is not sent; any other session’s is, as before (its caller would send it again)', async () => {
  for (const companion of [true, undefined]) {
    const s = new Session(companion ? 'startc' : 'starto');
    const ready = s.waitReady.bind(s);
    s.waitReady = async () => { // Stop comes just as Claude Code is up
      const r = await ready();
      await s.interrupt();
      return r;
    };
    const t = s.runTurn({ ...spec(s.name), ...(companion ? { companion } : {}) }, 'essay', { timeoutMs: 40_000 });
    const r = await t;
    assert.deepEqual([r.reason, r.sent], ['cancelled', !companion], r.error);
    await s.kill();
  }
});

test('only Companion’s session has the check before each shell command', async () => {
  for (const companion of [true, undefined]) {
    const s = new Session(companion ? 'hookc' : 'hooko');
    await s.ensure({ ...spec(s.name), ...(companion ? { companion } : {}) });
    const file = fs.readdirSync(s.dir, { recursive: true }).map(String).find((x) => x.endsWith('settings.json'))!;
    const hooks = JSON.parse(fs.readFileSync(path.join(s.dir, file), 'utf8')).hooks.PreToolUse;
    assert.deepEqual(hooks.map((h: any) => h.matcher), companion ? ['WebFetch', process.platform === 'win32' ? 'Bash|PowerShell' : 'Bash'] : ['WebFetch']);
    if (companion) assert.match(hooks[1].hooks[0].command, /upa-guard-hook\.mjs['"]? companion$/);
    await s.kill();
  }
});
