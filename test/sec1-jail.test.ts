import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// SEC1, native only (Workstream 4): the rules the OS guard and Claude Code share (server/jail.ts): which folders a
// session's commands may write, Claude Code's extra flags and deny rules, app backends' folders; the vault key kept
// apart (onevault.ts moveKeyApart: an install from 0.4.11 keeps its vault). The guard itself is nativeguard.ts
// (test/native-w2-security*.test.ts, test/native-linux.test.ts …).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = tmpDir('kriya-sec1-');
for (const k of ['UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_VAULT_KEY_FILE', 'KRIYA_JAIL', 'KRIYA_JAIL_NET', 'KRIYA_JAIL_PASS_ENV', 'KRIYA_JAIL_HOSTS']) delete process.env[k];
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_AGENT_NAME: 'Asha' });
const { paths } = await import('../server/config.ts');
const jail = await import('../server/jail.ts');

test('a worker writes only its own job folder and the folders its brief adds', () => {
  const rw = jail.jailRw({ cwd: path.join(paths.workspaces, 'w-12'), addDirs: ['/shared', 'relative'] });
  assert.deepEqual(rw, [path.join(paths.workspaces, 'w-12'), '/shared']);
});

test("the master's commands write its working folders, never master/ itself (CLAUDE.md, memory/)", () => {
  const rw = jail.jailRw({ cwd: paths.master, addDirs: ['/shared'] });
  for (const d of [paths.workspaces, paths.canvas, paths.userTools, paths.uploads, paths.public, path.join(paths.master, 'drafts'), '/shared']) assert.ok(rw.includes(path.resolve(d)), d);
  assert.ok(!rw.includes(path.resolve(paths.master)));
  assert.ok(!rw.some((d) => d.startsWith(path.join(paths.home, 'state')) || d.startsWith(path.join(paths.home, '.one'))));
});

test("Claude Code with the jail on: --setting-sources user (a work folder's .claude hooks never load) and deny rules", async () => {
  const { claudeArgs, sessionJailed } = await import('../server/session.ts');
  const spec = { label: 'w', cwd: '/w', model: 'm', effort: 'high', mcpServers: {}, allowTools: [], addDirs: [] };
  const on = claudeArgs(spec, { dir: '/s', sessionId: 'id', resume: false, pluginDir: null, name: 'w-1', jailed: true });
  const i = on.indexOf('--setting-sources');
  assert.ok(i > 0 && on[i + 1] === 'user', on.join(' '));
  assert.ok(on.includes('--settings'), 'Kriya’s own settings (its hooks) still load');
  assert.ok(!claudeArgs(spec, { dir: '/s', sessionId: 'id', resume: false, pluginDir: null }).includes('--setting-sources'));
  // NAT-CLAUDE1: master NEVER passes --setting-sources user (so master/CLAUDE.md and SAY: rules ALWAYS load!),
  // while untrusted workers DO pass --setting-sources user when native guard is available.
  assert.equal(sessionJailed('master', true, true), false, 'master is never restricted with --setting-sources user');
  assert.equal(sessionJailed('w-123', true, true), true, 'worker keeps --setting-sources user when native guard is available');
  assert.equal(sessionJailed('w-123', false, true), false);
  const masterArgs = claudeArgs(spec, { dir: '/s', sessionId: 'id', resume: false, pluginDir: null, name: 'master', jailed: true });
  assert.ok(!masterArgs.includes('--setting-sources'), `master must never pass --setting-sources user: ${masterArgs.join(' ')}`);
  const workerArgs = claudeArgs(spec, { dir: '/s', sessionId: 'id', resume: false, pluginDir: null, name: 'w-abc', jailed: sessionJailed('w-abc', true, true) });
  const wi = workerArgs.indexOf('--setting-sources');
  assert.ok(wi > 0 && workerArgs[wi + 1] === 'user', `worker must pass --setting-sources user: ${workerArgs.join(' ')}`);
  const deny = jail.claudeDenyRules('/home/agent', '/agent');
  for (const r of ['Read(//home/agent/.claude/.credentials.json)', 'Read(//agent/.one/**)', 'Edit(//home/agent/.claude/settings.json)', 'Edit(//agent/state/**)', 'Read(//agent/tool-data/**)']) assert.ok(deny.includes(r), r);
  assert.ok(!deny.some((r) => r.startsWith('Write(')), 'Edit(...) covers Write without redundant Write(...) warnings');
});

test("app backends: a user tool's and a canvas item's run in the jail; Kriya's bundled tools as before", () => {
  const t = jail.userToolJail({ slug: 'notes', dir: path.join(paths.userTools, 'notes') });
  assert.deepEqual(t, { rw: [path.join(paths.userTools, 'notes')], own: [path.join(paths.home, 'tool-data', 'notes')] });
  assert.equal(jail.userToolJail({ slug: 'web-browser', dir: '/opt/upa/tools/web-browser' }), undefined);
  assert.equal(jail.userToolJail({ slug: 'x', dir: paths.userTools + '-evil/x' }), undefined);
  const http = fs.readFileSync(path.join(REPO, 'server', 'http.ts'), 'utf8');
  // SB1 (0.4.16): the canvas route starts the app through canvas.startCanvasApp, still jailed (its folder + $APP_DATA).
  assert.match(http, /canvas\.startCanvasApp\(id, n\)/);
  assert.match(fs.readFileSync(path.join(REPO, 'server', 'canvas.ts'), 'utf8'), /ensureApp\(appKey\(id, n\)[^\n]*\{ rw: \[v\.dir, data\] \}\)/);
  assert.match(http, /ensureApp\(`tool-[^\n]*userToolJail\(tool\)\)/);
});

test('no container jail is left: no kriya-jail, no jail env, no sudo to a session user', () => {
  for (const name of ['jailEnv', 'jailStatus', 'jailBin', 'jailedCommand', 'reapSession', 'watchCanary']) assert.ok(!(name in jail), name);
  assert.ok(!fs.existsSync(path.join(REPO, 'jail')), 'the jail/ Go module is retired');
  for (const f of ['session.ts', 'codex.ts', 'agy.ts', 'opencode.ts', 'osssession.ts', 'safeenv.ts', 'apps.ts']) {
    const src = fs.readFileSync(path.join(REPO, 'server', f), 'utf8');
    assert.doesNotMatch(src, /jailEnv\(|asSessionUser|kriya-jail|sudoBin/, f);
  }
});

test('upgrade from 0.4.11: the vault key moves apart and the vault still opens; nothing lost when not asked', async () => {
  const one = await import('../server/one.ts');
  one.init();
  const v = await import('../server/onevault.ts');
  // 0.4.11: the key in .one/vault.key, a sealed value.
  const legacy = one.oneFile('vault.key');
  const sealed = v.seal('e1', 'password', 'hunter2');
  assert.ok(fs.existsSync(legacy));
  const oldKey = fs.readFileSync(legacy);
  // No KRIYA_ONE_VAULT_KEY_FILE (an upgrade without --vault-key-dir): nothing moves.
  assert.equal(v.moveKeyApart(), 'none');
  assert.ok(fs.existsSync(legacy));
  // --vault-key-dir: the key moves out, read back, the old copy removed, the value still opens.
  const apart = tmpDir('kriya-sec1-key-');
  process.env.KRIYA_ONE_VAULT_KEY_FILE = path.join(apart, 'vault.key');
  try {
    assert.equal(v.moveKeyApart(), 'moved');
    assert.ok(!fs.existsSync(legacy), 'the data folder no longer holds the key');
    assert.ok(fs.readFileSync(process.env.KRIYA_ONE_VAULT_KEY_FILE).equals(oldKey));
    assert.equal((fs.statSync(process.env.KRIYA_ONE_VAULT_KEY_FILE).mode & 0o777).toString(8), '600');
    assert.equal(v.open('e1', sealed), 'hunter2');
    assert.equal(v.moveKeyApart(), 'none');
    // A key file the user made from the old key (read-only, already there) and the old copy still in .one/: the copy goes.
    fs.writeFileSync(legacy, oldKey, { mode: 0o600 });
    assert.equal(v.moveKeyApart(), 'removed-copy');
    assert.ok(!fs.existsSync(legacy));
    // A different key there: both kept, nothing overwritten.
    const other = Buffer.alloc(32, 7);
    fs.writeFileSync(legacy, other, { mode: 0o600 });
    assert.equal(v.moveKeyApart(), 'kept');
    assert.ok(fs.readFileSync(legacy).equals(other));
    assert.ok(fs.readFileSync(process.env.KRIYA_ONE_VAULT_KEY_FILE).equals(oldKey));
  } finally {
    delete process.env.KRIYA_ONE_VAULT_KEY_FILE;
  }
});
