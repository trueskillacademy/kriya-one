import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// SEC1 follow-up (0.4.12): the agent user (the engines themselves, not only the commands the jail holds) can no
// longer read or change the server's state: state.json (approvals, every session's bearer token) is upa 0600, an
// install from 0.4.11 is fixed on start and its exposed session tokens replaced; a Claude session's settings (hooks)
// and MCP config sit in a conf/ folder only the server writes, and the MCP config names $UPA_TOKEN instead of
// holding it. Secrets from Settings → Secrets reach commands only when the user switched "Commands may use this" on.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = tmpDir('kriya-sec1-state-');
for (const k of ['UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_JAIL', 'KRIYA_JAIL_PASS_ENV', 'KRIYA_ONE_CONTAINER', 'UPA_SECRETS_FILE']) delete process.env[k];
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_AGENT_NAME: 'Asha' });
const { paths } = await import('../server/config.ts');
const { store } = await import('../server/store.ts');
const jail = await import('../server/jail.ts');
const ON = { wanted: true, on: true, abi: 7, network: true, reason: '' };
const mode = (f: string) => (fs.statSync(f).mode & 0o7777).toString(8);

test('state.json is 0600: saved so, and a 0.4.11 file (0664, group agent) fixed when the server loads it', () => {
  fs.mkdirSync(path.dirname(paths.stateFile), { recursive: true });
  fs.writeFileSync(paths.stateFile, JSON.stringify({ sessions: { master: { sessionId: 's', token: 'kept-outside-the-container', configHash: null, turn: null } } }));
  fs.chmodSync(paths.stateFile, 0o664);
  store.load();
  assert.equal(mode(paths.stateFile), '600');
  // Outside the container (tests, a dev server) the tokens stay: nothing else ran as another user there.
  assert.equal(store.state.sessions.master!.token, 'kept-outside-the-container');
  store.update(() => {});
  store.flush();
  assert.equal(mode(paths.stateFile), '600');
});

test('upgrade in the container: the session tokens 0.4.11 left readable are replaced once', () => {
  fs.writeFileSync(paths.stateFile, JSON.stringify({ sessions: { master: { sessionId: 's', token: 'leaked-0411', configHash: 'h', turn: null }, 'w-1': { sessionId: 't', token: 'leaked-too', configHash: null, turn: null } } }));
  fs.chmodSync(paths.stateFile, 0o664);
  process.env.KRIYA_ONE_CONTAINER = '1';
  try {
    store.load();
    const t = store.state.sessions.master!.token;
    assert.notEqual(t, 'leaked-0411');
    assert.match(t, /^[0-9a-f]{48}$/);
    assert.notEqual(store.state.sessions['w-1']!.token, 'leaked-too');
    assert.equal(mode(paths.stateFile), '600');
    // Once: the next start (0600 already) keeps them.
    store.load();
    assert.equal(store.state.sessions.master!.token, t);
  } finally {
    delete process.env.KRIYA_ONE_CONTAINER;
  }
});

test("the sessions folder: sticky (agent can't move a session's folder aside and put its own conf/ there)", () => {
  store.load();
  assert.equal(mode(path.join(paths.state, 'sessions')), '1775');
});

test("a Claude session's conf/: upa's, agent reads it but can't write or replace; MCP config names $UPA_TOKEN", async () => {
  const { writeClaudeConf, claudeConfDir, claudeArgs } = await import('../server/session.ts');
  const dir = path.join(paths.state, 'sessions', 'w-9');
  fs.mkdirSync(dir, { recursive: true });
  // 0.4.11's files beside it, the token in them.
  fs.writeFileSync(path.join(dir, 'mcp.json'), '{"mcpServers":{"upa":{"headers":{"Authorization":"Bearer leaked"}}}}');
  fs.writeFileSync(path.join(dir, 'settings.json'), '{}');
  writeClaudeConf(dir, {}, { hooks: {} });
  const conf = claudeConfDir(dir);
  assert.equal(conf, path.join(dir, 'conf'));
  assert.equal(mode(conf), '750');
  assert.equal(mode(dir), '1775', "sticky: agent can't rename conf/ aside");
  assert.equal(mode(path.join(conf, 'mcp.json')), '640');
  assert.equal(mode(path.join(conf, 'settings.json')), '640');
  const mcp = fs.readFileSync(path.join(conf, 'mcp.json'), 'utf8');
  assert.match(mcp, /"Authorization": "Bearer \$\{UPA_TOKEN\}"/);
  assert.ok(!fs.existsSync(path.join(dir, 'mcp.json')) && !fs.existsSync(path.join(dir, 'settings.json')), "0.4.11's copies removed");
  const spec = { label: 'w', cwd: '/w', model: 'm', effort: 'high', mcpServers: {}, allowTools: [], addDirs: [] };
  const args = claudeArgs(spec, { dir, sessionId: 'id', resume: false, pluginDir: null });
  assert.equal(args[args.indexOf('--settings') + 1], path.join(conf, 'settings.json'));
  assert.equal(args[args.indexOf('--mcp-config') + 1], path.join(conf, 'mcp.json'));
  // No session's token is written anywhere in it.
  assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'server', 'session.ts'), 'utf8'), /Bearer \$\{this\.token\}/);
});

test('the env file a session reads once is in run/ (its shell removes it: the session folder is sticky)', async () => {
  const src = fs.readFileSync(path.join(REPO, 'server', 'tmux.ts'), 'utf8');
  assert.match(src, /const run = path\.join\(path\.dirname\(envFile\), 'run'\)/);
});

test('the image: state/ belongs to upa, sticky; the server fixes state.json too', () => {
  const ep = fs.readFileSync(path.join(REPO, 'docker', 'entrypoint'), 'utf8');
  assert.match(ep, /own upa:agent "\$A\/state" && chmod 1775 "\$A\/state"/);
  // Owner only: the server sees the 0.4.11 mode itself (and replaces the tokens it left readable), then chmods it.
  assert.match(ep, /own upa:agent "\$A\/state\/state\.json"; fi/);
  assert.doesNotMatch(ep, /chmod 0600 "\$A\/state\/state\.json"/);
});

test('Settings → Secrets: "Commands may use this" off by default; only switched-on secrets pass the jail', async () => {
  const one = await import('../server/one.ts');
  one.init();
  const sp = await import('../server/secretpass.ts');
  // A secret saved before 0.4.12 (or now): off.
  fs.writeFileSync(one.oneFile('secrets.json'), JSON.stringify({ GH_TOKEN: 'ghp_x', NPM_TOKEN: 'npm_y' }), { mode: 0o600 });
  assert.deepEqual(sp.commandSecrets(), []);
  const spec = { cwd: path.join(paths.workspaces, 'w-1'), addDirs: [] };
  assert.equal(jail.jailEnv(spec, ON).KRIYA_JAIL_PASS_ENV, undefined);
  sp.setCommandSecret('GH_TOKEN', true);
  assert.deepEqual(sp.commandSecrets(), ['GH_TOKEN']);
  assert.equal(mode(one.oneFile('secrets-commands.json')), '600');
  assert.equal(jail.jailEnv(spec, ON).KRIYA_JAIL_PASS_ENV, 'GH_TOKEN');
  // The admin's escape hatch still adds to it.
  process.env.KRIYA_JAIL_PASS_ENV = 'EXTRA_VAR';
  try {
    assert.equal(jail.jailEnv(spec, ON).KRIYA_JAIL_PASS_ENV, 'EXTRA_VAR,GH_TOKEN');
  } finally {
    delete process.env.KRIYA_JAIL_PASS_ENV;
  }
  // Only a secret that exists; a removed one is no longer passed; no platform name.
  assert.throws(() => sp.setCommandSecret('NOPE_TOKEN', true));
  assert.throws(() => sp.setCommandSecret('UPA_TOKEN', true));
  fs.writeFileSync(one.oneFile('secrets.json'), JSON.stringify({ NPM_TOKEN: 'npm_y' }), { mode: 0o600 });
  assert.deepEqual(sp.commandSecrets(), []);
  // The switch is a panel action only: no agent verb or MCP tool names it.
  const src = fs.readFileSync(path.join(REPO, 'server', 'one.ts'), 'utf8');
  assert.match(src, /p === '\/api\/one\/secrets\/commands' && method === 'POST'/);
  for (const f of fs.readdirSync(path.join(REPO, 'server')).filter((f) => /^(verbs|mcp|master|tools).*\.ts$/.test(f))) {
    assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'server', f), 'utf8'), /secrets\/commands|setCommandSecret/, f);
  }
  // The view shows each secret with its switch.
  assert.match(src, /secretsForCommands: /);
  assert.match(fs.readFileSync(path.join(REPO, 'web', 'one', 'cards', 'security.js'), 'utf8'), /Commands may use this/);
});

test('the jail: GH_TOKEN and the like pass when named; platform secrets never', () => {
  const pol = JSON.parse(fs.readFileSync(path.join(REPO, 'docker', 'jail', 'policy.json'), 'utf8'));
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN']) assert.ok(!pol.env.drop.includes(k), `${k} is a user's secret: passable`);
  for (const k of ['UPA_TOKEN', 'KRIYA_ENGINE_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']) assert.ok(pol.env.drop.includes(k), k);
});

test('the Command jail card says what is not jailed (0.4.14: the VS Code terminal is, code-server and the debugger aren\'t)', () => {
  const card = fs.readFileSync(path.join(REPO, 'web', 'one', 'cards', 'security.js'), 'utf8');
  assert.doesNotMatch(card, /VS Code terminal runs unjailed/, 'JAIL2 (0.4.14) jails the VS Code terminal');
  assert.match(card, /VS Code terminal and its tasks run jailed/);
  assert.match(card, /Not jailed: VS Code itself and its extensions, programs you start under its debugger/);
});
