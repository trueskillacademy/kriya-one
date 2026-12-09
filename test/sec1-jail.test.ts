import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// SEC1 (0.4.12): the command jail as the server sets it up (server/jail.ts): which folders a session's commands may
// write, the shell the engines get, Claude Code's extra flags and deny rules, app backends; the vault key kept apart
// (onevault.ts moveKeyApart: an install from 0.4.11 keeps its vault); the image (one.Dockerfile: the jail, R23).
// The jail itself (Landlock, seccomp, env, network, canary) is tested in jail/ with Go, and in the real image by
// docker/jail/redteam.sh.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = tmpDir('kriya-sec1-');
for (const k of ['UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_VAULT_KEY_FILE', 'KRIYA_JAIL', 'KRIYA_JAIL_NET', 'KRIYA_JAIL_PASS_ENV', 'KRIYA_JAIL_HOSTS']) delete process.env[k];
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_AGENT_NAME: 'Asha' });
const { paths } = await import('../server/config.ts');
const jail = await import('../server/jail.ts');

const ON = { wanted: true, on: true, abi: 7, network: true, reason: '' };
const OFF = { wanted: false, on: false, abi: 0, network: false, reason: 'not in the Kriya One image' };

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

test('the session env: the jailed shell for the engine (Claude Code and the rest), nothing when off', () => {
  const env = jail.jailEnv({ cwd: path.join(paths.workspaces, 'w-1'), addDirs: [] }, ON);
  assert.equal(env.SHELL, '/opt/upa/jail/bin/bash');
  assert.equal(env.CLAUDE_CODE_SHELL, '/opt/upa/jail/bin/bash');
  assert.equal(env.KRIYA_JAIL_RW, path.join(paths.workspaces, 'w-1'));
  assert.equal(env.KRIYA_JAIL_LOG, path.join(paths.logs, 'jail.jsonl'));
  assert.ok(!('UPA_TOKEN' in env));
  assert.deepEqual(jail.jailEnv({ cwd: '/x', addDirs: [] }, OFF), {});
  // Outside the Kriya One image (tests, a dev server, the launchpad): not wanted, sessions unchanged.
  assert.equal(jail.jailWanted({ KRIYA_MODE: 'one' }), false);
  assert.equal(jail.jailWanted({ KRIYA_MODE: 'one', KRIYA_ONE_CONTAINER: '1', KRIYA_JAIL: 'off' }), false);
  assert.equal(jail.jailStatus(true).on, false);
});

test("Claude Code with the jail on: --setting-sources user (a work folder's .claude hooks never load) and deny rules", async () => {
  const { claudeArgs } = await import('../server/session.ts');
  const spec = { label: 'w', cwd: '/w', model: 'm', effort: 'high', mcpServers: {}, allowTools: [], addDirs: [] };
  const on = claudeArgs(spec, { dir: '/s', sessionId: 'id', resume: false, pluginDir: null, jailed: true });
  const i = on.indexOf('--setting-sources');
  assert.ok(i > 0 && on[i + 1] === 'user', on.join(' '));
  assert.ok(on.includes('--settings'), 'Kriya’s own settings (its hooks) still load');
  assert.ok(!claudeArgs(spec, { dir: '/s', sessionId: 'id', resume: false, pluginDir: null }).includes('--setting-sources'));
  const deny = jail.claudeDenyRules('/home/agent', '/agent');
  for (const r of ['Read(//home/agent/.claude/.credentials.json)', 'Read(//agent/.one/**)', 'Write(//home/agent/.claude/settings.json)', 'Edit(//agent/state/**)', 'Read(//agent/tool-data/**)']) assert.ok(deny.includes(r), r);
});

test("app backends: a user tool's and a canvas item's run in the jail; Kriya's bundled tools as before", () => {
  const t = jail.userToolJail({ slug: 'notes', dir: path.join(paths.userTools, 'notes') });
  assert.deepEqual(t, { rw: [path.join(paths.userTools, 'notes')], own: [path.join(paths.home, 'tool-data', 'notes')] });
  assert.equal(jail.userToolJail({ slug: 'web-browser', dir: '/opt/upa/tools/web-browser' }), undefined);
  assert.equal(jail.userToolJail({ slug: 'x', dir: paths.userTools + '-evil/x' }), undefined);
  assert.deepEqual(jail.jailedCommand('bash', ['start.sh'], ON), { cmd: '/opt/upa/jail/kriya-jail', args: ['run', '--', 'bash', 'start.sh'] });
  assert.deepEqual(jail.jailedCommand('bash', ['start.sh'], OFF), { cmd: 'bash', args: ['start.sh'] });
  const http = fs.readFileSync(path.join(REPO, 'server', 'http.ts'), 'utf8');
  // SB1 (0.4.16): the canvas route starts the app through canvas.startCanvasApp, still jailed (its folder + $APP_DATA).
  assert.match(http, /canvas\.startCanvasApp\(id, n\)/);
  assert.match(fs.readFileSync(path.join(REPO, 'server', 'canvas.ts'), 'utf8'), /ensureApp\(appKey\(id, n\)[^\n]*\{ rw: \[v\.dir, data\] \}\)/);
  assert.match(http, /ensureApp\(`tool-[^\n]*userToolJail\(tool\)\)/);
});

test('every engine session gets the jail env (Claude Code, Codex, Antigravity, OpenCode, Pi/Qwen)', () => {
  for (const f of ['session.ts', 'codex.ts', 'agy.ts', 'opencode.ts', 'osssession.ts']) {
    assert.match(fs.readFileSync(path.join(REPO, 'server', f), 'utf8'), /\.\.\.jailEnv\((spec\)|\{ \.\.\.spec, )/, f); // session.ts adds its Claude Code home (0.4.17)
  }
});

test('the canary alert names the file and what to do, never its content', () => {
  const t = jail.canaryText({ kind: 'read', at: '2026-12-05T10:00:00Z', path: '/home/agent/.aws/credentials' });
  assert.match(t, /canary credentials file \/home\/agent\/\.aws\/credentials was opened/);
  assert.match(t, /Tell the user/);
  assert.doesNotMatch(t, /AKIA/);
});

test('the image: kriya-jail built and installed root-owned, agent’s login shell is the jail, R23 home ownership', () => {
  const df = fs.readFileSync(path.join(REPO, 'docker', 'one.Dockerfile'), 'utf8');
  assert.match(df, /AS jailbuild/);
  assert.match(df, /COPY --from=jailbuild \/out\/kriya-jail \/opt\/upa\/jail\/kriya-jail/);
  assert.match(df, /usermod -s \/opt\/upa\/jail\/bin\/bash agent/);
  assert.match(df, /ln -sfn \.\.\/kriya-jail \/opt\/upa\/jail\/bin\/bash/);
  assert.match(df, /find \/home\/agent -mindepth 1 \\! -user agent -exec chown -h agent:agent/);
  assert.match(df, /SHELL=\/bin\/bash/);
  // R23's fix comes after every step that runs npm or codex as root.
  assert.ok(df.indexOf('-user agent -exec chown') > df.lastIndexOf('npm install -g'));
  assert.ok(df.indexOf('-user agent -exec chown') > df.lastIndexOf('codex --version'));
  assert.match(fs.readFileSync(path.join(REPO, 'docker', 'one.Dockerfile.dockerignore'), 'utf8'), /^!jail\/$/m);
  const pol = JSON.parse(fs.readFileSync(path.join(REPO, 'docker', 'jail', 'policy.json'), 'utf8'));
  for (const h of ['${HOME}/.claude', '${HOME}/.codex', '${HOME}/.gemini', '${UPA_HOME}/.one', '${UPA_HOME}/state', '${UPA_HOME}/tool-data', '${HOME}/.ssh']) assert.ok(pol.hide.includes(h), h);
  const ep = fs.readFileSync(path.join(REPO, 'docker', 'entrypoint'), 'utf8');
  assert.match(ep, /\.aws\/\.kriya-canary/);
  assert.match(ep, /KRIYA_ONE_VAULT_KEY_FILE/);
});

test('the installer keeps the vault key apart on request (--vault-key-dir, saved for upgrades)', () => {
  const sh = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'install.sh'), 'utf8');
  assert.match(sh, /--vault-key-dir DIR/);
  assert.match(sh, /-v "\$VAULT_KEY_DIR:\/vault-key" -e KRIYA_ONE_VAULT_KEY_FILE=\/vault-key\/vault\.key/);
  assert.match(sh, /echo "KRIYA_ONE_VAULT_KEY_DIR=\$\{VAULT_KEY_DIR:-\}"/);
  assert.match(sh, /KRIYA_ONE_VAULT_KEY_DIR\) \[ -n "\$\{VAULT_KEY_DIR:-\}" \] \|\| VAULT_KEY_DIR=\$_v ;;/);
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
    // A Docker secret the user made from the old key (read-only, already there) and the old copy still in .one/: the copy goes.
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
