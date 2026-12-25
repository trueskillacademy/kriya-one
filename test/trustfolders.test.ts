import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Claude Code asks about folders it doesn't know, before the first request: "Trust this folder?" for the one it starts
// in, "Adding a new directory" for each one added (seen with 2.1.358 in new homes, 25 Dec 2026). Kriya notes its folders
// as trusted before every start. A note that is not there (another Claude Code saved its own copy of the file at that
// moment) is made again once; a question that still comes is told, never left waiting. Escape would end Claude Code.

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upa-trustfolders-')));
const fake = path.join(tmp, 'fake-claude.mjs');
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
process.title = 'claude';
const args = process.argv, arg = (n) => args[args.indexOf(n) + 1];
const id = args.includes('--resume') ? arg('--resume') : arg('--session-id');
const label = arg('--name'), state = path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
fs.appendFileSync(path.join(${JSON.stringify(tmp)}, label + '.starts'), 'x');
const starts = fs.readFileSync(path.join(${JSON.stringify(tmp)}, label + '.starts'), 'utf8').length;
const added = args.flatMap((a, i) => (args[i - 1] === '--add-dir' ? [a] : []));
if (label === 'always' || (label === 'once' && starts === 1)) { const j = JSON.parse(fs.readFileSync(state, 'utf8')); for (const d of added) delete j.projects[d]; fs.writeFileSync(state, JSON.stringify(j)); }
const known = JSON.parse(fs.readFileSync(state, 'utf8')).projects;
const rule = '─'.repeat(60);
const show = (l) => process.stdout.write('\\x1b[2J\\x1b[H' + l.join('\\r\\n'));
const ask = added.find((d) => !known[d]?.hasTrustDialogAccepted);
process.stdin.setRawMode?.(true);
if (ask) {
  show([rule, ' Adding a new directory:', '', ' ' + ask, '', " This session hasn't worked here before. Is this a directory you created or one you trust?", '', ' ❯ No, start without it', '   Yes, add it', '', ' enter to confirm · esc to exit']);
  process.stdin.on('data', (d) => (fs.appendFileSync(path.join(${JSON.stringify(tmp)}, label + '.keys'), d), process.exit(1)));
} else {
  const draw = (lines) => show([...lines, '', rule, '❯ ', rule, "  ⏵⏵ don't ask on (shift+tab to cycle)"]);
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(process.cwd()).replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
  const log = (o) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\\n'));
  draw(['ready']);
  let buf = '';
  process.stdin.on('data', (d) => {
    for (const c of String(d).replace(/\\x1b\\[20[01]~/g, '')) {
      if (c !== '\\r') { buf += c; continue; }
      if (!buf.trim()) continue;
      log({ type: 'user', message: { content: buf } });
      log({ type: 'assistant', message: { content: [{ type: 'text', text: 'did ' + buf }] } });
      draw(['● did ' + buf]);
      const settings = JSON.parse(fs.readFileSync(arg('--settings'), 'utf8'));
      for (const g of settings.hooks.Stop) for (const h of g.hooks) execFileSync('sh', ['-c', h.command], { input: JSON.stringify({ session_id: id, last_assistant_message: 'did ' + buf }) });
      buf = '';
    }
  });
}
`,
  { mode: 0o755 },
);
process.env.KRIYA_RUNTIME = 'native';
process.env.KRIYA_NATIVE_GUARD = 'unguarded'; // the fake lives outside what the guard shows
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = `upa-test-trustfolders-${process.pid}`;
delete process.env.UPA_SESSION_USER;

const { Session } = await import('../server/session.ts');
const { seedClaudeOnboarding } = await import('../server/claudeseed.ts');
const { readScreen } = await import('../server/screen.ts');
const { tmux } = await import('../server/tmux.ts');

after(async () => {
  await tmux(['kill-server']);
  fs.rmSync(tmp, { recursive: true, force: true });
});
const shared = path.join(tmp, 'shared');
fs.mkdirSync(shared);
const spec = (n: string) => ({ label: n, cwd: path.join(tmp, 'home', n), model: 'opus', effort: 'low', mcpServers: {}, allowTools: [], addDirs: [shared] });
const starts = (n: string) => fs.readFileSync(path.join(tmp, `${n}.starts`), 'utf8').length;
const keys = (n: string) => fs.existsSync(path.join(tmp, `${n}.keys`));

test('a folder reached through a link is noted under both its names: Claude Code looks for the real one', { skip: process.platform === 'win32' && 'links' }, () => {
  const dir = path.join(tmp, 'seed');
  const link = path.join(tmp, 'link');
  fs.mkdirSync(path.join(tmp, 'disk', 'work'), { recursive: true });
  fs.symlinkSync(path.join(tmp, 'disk'), link);
  const { file } = seedClaudeOnboarding([path.join(link, 'work'), path.join(link, 'not-there-yet')], { configDir: dir });
  const { projects } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(projects).sort(), [path.join(link, 'work'), path.join(link, 'not-there-yet'), path.join(tmp, 'disk', 'work')].sort());
  assert.equal(seedClaudeOnboarding([path.join(link, 'work')], { configDir: dir }).changed, false);
});

const question = (folder: string[]) => ['─'.repeat(60), ' Adding a new directory:', '', ...folder.map((l) => ` ${l}`), '', " This session hasn't worked here before. Is this a", ' directory you created or one you trust?', '', ' ❯ No, start without it', '   Yes, add it', '', ' enter to confirm · esc to exit'].join('\n');
test('the question about an added folder is known, with its folder; the same words in a reply are not', () => {
  const r = readScreen(question(['/Users/a/My Files']), true);
  assert.deepEqual([r.status, r.addDirPrompt, r.trustPrompt], ['attention', '/Users/a/My Files', undefined]);
  const rule = '─'.repeat(60);
  assert.equal(readScreen(`● It said "Adding a new directory:"\n\n${rule}\n❯ \n${rule}\n  ⏵⏵ don't ask on (shift+tab to cycle)`, true).addDirPrompt, undefined);
});

test('the note was lost before the first start: it is made again and the request is done; no key was pressed', async () => {
  const s = new Session('once');
  const r = await s.runTurn(spec('once'), 'the first request', { timeoutMs: 20_000 });
  assert.deepEqual([r.ok, r.text, r.error], [true, 'did the first request', undefined]);
  assert.deepEqual([starts('once'), keys('once')], [2, false]);
});

test('it asks again all the same: the request says so with the folder, soon, and nothing is left waiting', async () => {
  const s = new Session('always');
  const t0 = Date.now();
  const r = await s.runTurn(spec('always'), 'the first request', { timeoutMs: 20_000 });
  assert.deepEqual([r.ok, r.sent], [false, false]);
  assert.match(r.error ?? '', /^Claude Code asks if it may use the folder .*shared.*trust/s);
  assert.ok(r.error!.includes(shared));
  assert.ok(Date.now() - t0 < 15_000, `${Date.now() - t0} ms`);
  assert.deepEqual([starts('always'), keys('always')], [2, false]);
  assert.equal((await s.read()).exists, false, 'the next request starts it again');
});
