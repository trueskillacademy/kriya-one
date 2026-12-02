import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The agent's own tools (UPA_HOME/tools/<slug>) are git repositories: made on first load, a commit on every change
// (reload_tools, boot). Before a change takes effect the tool's data (its state/ folder) is snapshotted (the last 5
// kept); when the new code fails its start-up check, the data snapshot is restored, the code is rolled back with a
// revert commit and the master is told.

const HOME = tmpDir('upa-toolguard-');
const TOOL = path.join(HOME, 'tools', 'note-keeper');
const master = { session: 'master', role: 'master' as const, workerId: null };

// A minimal stdio MCP server: answers initialize. `broken` writes over the tool's data and exits instead.
const GOOD = (tag: string) => `// ${tag}
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: {}, serverInfo: { name: 'note-keeper', version: '1' } } }) + '\\n');
});
`;
const BROKEN = `import fs from 'node:fs';
fs.writeFileSync(new URL('./state/notes.json', import.meta.url), '{"notes":"migrated badly"}');
throw new Error('this upgrade is broken');
`;

let verbs: typeof import('../server/verbs.ts');
let guard: typeof import('../server/toolguard.ts');
let store: typeof import('../server/store.ts').store;

const git = (...args: string[]) => spawnSync('git', ['-C', TOOL, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).stdout.trim();
const backups = () => (fs.existsSync(path.join(HOME, 'state', 'tool-backups', 'note-keeper')) ? fs.readdirSync(path.join(HOME, 'state', 'tool-backups', 'note-keeper')).sort() : []);
const reload = () => verbs.callVerb('reload_tools', {}, master, 'mcp');

before(async () => {
  process.env.UPA_HOME = HOME;
  process.env.UPA_TOOLS = 'none'; // no first-party tools: only ours
  fs.mkdirSync(path.join(TOOL, 'state'), { recursive: true });
  fs.writeFileSync(path.join(TOOL, 'manifest.json'), JSON.stringify({ slug: 'note-keeper', name: 'Note keeper', description: 'keeps notes', mcp: { command: 'node', args: ['mcp.mjs'] } }));
  fs.writeFileSync(path.join(TOOL, 'mcp.mjs'), GOOD('v1'));
  fs.writeFileSync(path.join(TOOL, 'state', 'notes.json'), '{"notes":"one"}');
  verbs = await import('../server/verbs.ts');
  guard = await import('../server/toolguard.ts');
  store = (await import('../server/store.ts')).store;
  store.load();
  (await import('../server/tools.ts')).loadTools();
});

test('a tool folder becomes a git repo on first load, committed as Kriya, its data left out', async () => {
  await guard.guardTools('boot');
  assert.ok(fs.existsSync(path.join(TOOL, '.git')));
  assert.equal(git('log', '-1', '--format=%an <%ae>'), 'Kriya <kriya@localhost>');
  assert.equal(git('status', '--porcelain'), '');
  assert.match(fs.readFileSync(path.join(TOOL, '.gitignore'), 'utf8'), /^state\/$/m);
  assert.equal(git('ls-files'), ['.gitignore', 'manifest.json', 'mcp.mjs'].join('\n'));
});

test('reload_tools commits a change, after a snapshot of the data', async () => {
  fs.writeFileSync(path.join(TOOL, 'mcp.mjs'), GOOD('v2'));
  fs.writeFileSync(path.join(TOOL, 'state', 'notes.json'), '{"notes":"two"}');
  const before = Number(git('rev-list', '--count', 'HEAD'));
  await reload();
  assert.equal(Number(git('rev-list', '--count', 'HEAD')), before + 1);
  assert.match(git('log', '-1', '--format=%s'), /note-keeper.*reload_tools/);
  assert.equal(git('status', '--porcelain'), '');
  const b = backups();
  assert.equal(b.length, 1);
  assert.equal(fs.readFileSync(path.join(HOME, 'state', 'tool-backups', 'note-keeper', b[0]!, 'files', 'state', 'notes.json'), 'utf8'), '{"notes":"two"}');
  // Nothing changed: no commit, no snapshot.
  await reload();
  assert.equal(Number(git('rev-list', '--count', 'HEAD')), before + 1);
  assert.equal(backups().length, 1);
});

test('a broken upgrade: the data snapshot is restored, the code rolled back, the master told', async () => {
  const good = fs.readFileSync(path.join(TOOL, 'mcp.mjs'), 'utf8');
  fs.writeFileSync(path.join(TOOL, 'state', 'notes.json'), '{"notes":"three"}');
  fs.writeFileSync(path.join(TOOL, 'mcp.mjs'), BROKEN);
  const inboxBefore = store.state.inbox.length;
  await reload();
  assert.equal(fs.readFileSync(path.join(TOOL, 'state', 'notes.json'), 'utf8'), '{"notes":"three"}', 'the data as it was before');
  assert.equal(fs.readFileSync(path.join(TOOL, 'mcp.mjs'), 'utf8'), good, 'the code as it was before');
  assert.match(git('log', '-1', '--format=%s'), /^Revert/);
  assert.equal(git('status', '--porcelain'), '');
  const told = store.state.inbox.slice(inboxBefore);
  assert.equal(told.length, 1);
  assert.match(told[0]!.from, /^tool "note-keeper"/);
  assert.match(told[0]!.text, /failed its start-up check: its MCP server exited/);
  assert.match(told[0]!.text, /this upgrade is broken/);
  assert.match(told[0]!.text, /rolled back/);
});

test('the last 5 snapshots are kept', async () => {
  for (let i = 0; i < 6; i++) {
    fs.writeFileSync(path.join(TOOL, 'mcp.mjs'), GOOD(`loop ${i}`));
    await reload();
  }
  assert.equal(backups().length, 5);
  assert.deepEqual(Object.keys(guard.TIERS), ['files', 'sqlite']);
});

test('the sqlite tier ("data": "sqlite"): a consistent copy of each database (VACUUM INTO), restored over a broken one', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = path.join(HOME, 'tools', 'ledger');
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug: 'ledger', name: 'Ledger', description: 'x', data: 'sqlite' }));
  const dbFile = path.join(dir, 'state', 'ledger.db');
  const db = new DatabaseSync(dbFile);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('kept')");
  fs.writeFileSync(path.join(dir, 'state', 'notes.json'), '{"n":1}');
  const tool = { slug: 'ledger', name: 'Ledger', description: 'x', data: 'sqlite', dir, source: 'user' } as any;
  assert.deepEqual(guard.tiersFor(tool), ['files', 'sqlite']);
  assert.deepEqual(guard.tiersFor({ ...tool, data: undefined }), ['files']);
  const snap = await guard.snapshotData(tool, 'test');
  const meta = JSON.parse(fs.readFileSync(path.join(snap, 'meta.json'), 'utf8'));
  assert.deepEqual(meta.tiers, ['files', 'sqlite']);
  assert.ok(fs.existsSync(path.join(snap, 'sqlite', 'state', 'ledger.db')), 'the database, vacuumed into the snapshot');
  assert.ok(!fs.existsSync(path.join(snap, 'files', 'state', 'ledger.db')), 'not also copied raw by the files tier');
  assert.ok(fs.existsSync(path.join(snap, 'files', 'state', 'notes.json')), 'the other files are');
  // The open connection still writes (WAL); a bad migration later.
  db.exec("UPDATE t SET v = 'migrated badly'");
  db.close();
  fs.writeFileSync(path.join(dir, 'state', 'notes.json'), '{"n":"bad"}');
  await guard.restoreData(tool, snap);
  const back = new DatabaseSync(dbFile);
  assert.equal((back.prepare('SELECT v FROM t').get() as any).v, 'kept');
  back.close();
  assert.equal(fs.readFileSync(path.join(dir, 'state', 'notes.json'), 'utf8'), '{"n":1}');
});
