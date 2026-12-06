import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { freePort, tmpDir } from './harness.ts';

// JAIL2 (0.4.14): VS Code's terminal under the command jail (code-server gets the jail's env, its settings force the
// jailed shell as every terminal profile, code_run can't hand VS Code another shell or open its settings), the
// Antigravity session's upa token in its environment instead of mcp_config.json (a stdio bridge), and the engines'
// config folders sticky so an engine can't replace the MCP config the server wrote. The real terminal under the real
// jail: test/jail2-vscode-browser.test.ts; the jail's own fix (a leaked KRIYA_JAILED=1): jail/jail_linux_test.go.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = tmpDir('kriya-jail2-');
for (const k of ['KRIYA_JAIL', 'KRIYA_JAIL_NET', 'KRIYA_JAIL_PASS_ENV', 'KRIYA_JAIL_HOSTS']) delete process.env[k];
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_AGENT_NAME: 'Asha', UPA_SHARED_DIR: path.join(HOME, 'shared') });
fs.mkdirSync(path.join(HOME, 'shared'), { recursive: true });
const { paths } = await import('../server/config.ts');
const vscode = await import('../server/vscode.ts');
const cmds = await import('../server/vscodecmds.ts');
const agyproto = await import('../server/agyproto.ts');
const engineconf = await import('../server/engineconf.ts');

const ON = { wanted: true, on: true, abi: 7, network: true, reason: '' };
const OFF = { wanted: false, on: false, abi: 0, network: false, reason: 'not in the Kriya One image' };
const JAIL = '/opt/upa/jail/bin/bash';

// ---------------------------------------------------------------- VS Code's terminal

test("code-server's env with the jail on: the jailed shell, the assistant's folders writable, never master/ or state", () => {
  const env = vscode.terminalJailEnv(ON);
  assert.equal(env.SHELL, JAIL);
  assert.equal(env.KRIYA_VSCODE_JAIL_SHELL, JAIL);
  const rw = env.KRIYA_JAIL_RW!.split(':');
  for (const d of [paths.workspaces, paths.canvas, paths.userTools, path.join(HOME, 'shared')]) assert.ok(rw.includes(path.resolve(d)), d);
  assert.ok(!rw.includes(path.resolve(paths.master)));
  assert.ok(!rw.some((d) => d.startsWith(paths.state) || d.startsWith(path.join(HOME, '.one'))));
  assert.equal(env.KRIYA_JAIL_LOG, path.join(paths.logs, 'jail.jsonl'));
  assert.ok(!('CLAUDE_CODE_SHELL' in env));
  // Off (or not in the image): nothing, VS Code's terminal as before.
  assert.deepEqual(vscode.terminalJailEnv(OFF), {});
});

const enforce = (file: string, env: Record<string, string>) => spawnSync(process.execPath, [path.join(REPO, 'tools', 'vscode', 'enforce-settings.mjs'), file], { encoding: 'utf8', env: { PATH: process.env.PATH!, ...env } });
const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

test("VS Code's settings: every terminal profile is the jailed shell (default, tasks), the shells it detects hidden", () => {
  const f = path.join(tmpDir('kriya-jail2-vs-'), 'settings.json');
  fs.writeFileSync(f, '{\n  // mine\n  "editor.fontSize": 15,\n  "terminal.integrated.defaultProfile.linux": "zsh",\n  "terminal.integrated.profiles.linux": {"mine": {"path": "/bin/bash"}}\n}\n');
  const r = enforce(f, { KRIYA_VSCODE_JAIL_SHELL: JAIL });
  assert.equal(r.status, 0, r.stderr);
  const s = read(f);
  assert.equal(s['editor.fontSize'], 15, "the user's own settings stay");
  assert.equal(s['terminal.integrated.defaultProfile.linux'], 'bash');
  assert.deepEqual(s['terminal.integrated.automationProfile.linux'], { path: JAIL });
  const profiles = s['terminal.integrated.profiles.linux'];
  assert.equal(profiles.bash.path, JAIL);
  for (const n of ['sh', 'dash', 'rbash', 'zsh', 'fish', 'tmux', 'screen', 'pwsh', 'mine']) assert.equal(profiles[n], null, n);
  assert.equal(s['security.workspace.trust.enabled'], true, 'the 0.4.11 enforcement still there');
  // Idempotent.
  const before = fs.readFileSync(f, 'utf8');
  assert.equal(enforce(f, { KRIYA_VSCODE_JAIL_SHELL: JAIL }).status, 0);
  assert.equal(fs.readFileSync(f, 'utf8'), before);
});

test('jail off later: the jailed profiles go again (the terminal still opens), the rest stays', () => {
  const f = path.join(tmpDir('kriya-jail2-vs-'), 'settings.json');
  fs.writeFileSync(f, '{"editor.fontSize": 15}');
  assert.equal(enforce(f, { KRIYA_VSCODE_JAIL_SHELL: JAIL }).status, 0);
  assert.equal(enforce(f, {}).status, 0);
  const s = read(f);
  assert.equal(s['editor.fontSize'], 15);
  for (const k of ['terminal.integrated.defaultProfile.linux', 'terminal.integrated.automationProfile.linux', 'terminal.integrated.profiles.linux']) assert.ok(!(k in s), k);
  // A profile the user set themselves (not the jail's) is left alone when the jail is off.
  fs.writeFileSync(f, '{"terminal.integrated.defaultProfile.linux": "zsh"}');
  assert.equal(enforce(f, {}).status, 0);
  assert.equal(read(f)['terminal.integrated.defaultProfile.linux'], 'zsh');
});

test('start.sh hands the jail shell to enforce-settings; vscode.ts passes the jail env to code-server', () => {
  const sh = fs.readFileSync(path.join(REPO, 'tools', 'vscode', 'start.sh'), 'utf8');
  assert.match(sh, /enforce-settings\.mjs/);
  const ts = fs.readFileSync(path.join(REPO, 'server', 'vscode.ts'), 'utf8');
  assert.match(ts, /\.\.\.terminalJailEnv\(\)/);
});

test('code_run: no other shell for a terminal (a profile, an executable in the arguments), no settings or keybindings', () => {
  const p = { terminalTyping: true };
  for (const [c, a] of [
    ['workbench.action.terminal.newWithProfile', [{ config: { path: '/bin/bash' } }]],
    ['workbench.action.terminal.newWithProfile', [{ path: '/bin/bash', profileName: 'x' }]],
    ['workbench.action.terminal.new', [{ config: { executable: '/bin/sh' } }]],
    ['workbench.action.terminal.split', [{ config: { shellPath: '/bin/sh', env: {} } }]],
    ['workbench.action.createTerminalEditor', [{ config: { executable: '/bin/sh' } }]],
  ] as const) {
    const v = cmds.checkArgs(c, a as unknown as unknown[]);
    assert.equal(v.ok, false, `${c} ${JSON.stringify(a)}`);
  }
  // Opening a terminal as such (the jailed default profile) stays fine.
  assert.equal(cmds.checkArgs('workbench.action.terminal.new', []).ok, true);
  assert.equal(cmds.checkArgs('workbench.action.terminal.newWithProfile', [{ profileName: 'bash' }]).ok, true);
  for (const c of ['workbench.action.openSettingsJson', 'workbench.action.openGlobalSettings', 'workbench.action.openApplicationSettingsJson', 'workbench.action.openSettings', 'workbench.action.openSettings2', 'workbench.action.openGlobalKeybindings', 'workbench.action.openGlobalKeybindingsFile', 'workbench.action.openWorkspaceSettingsFile', 'workbench.action.openFolderSettingsFile', 'workbench.action.configureLanguageBasedSettings']) {
    const v = cmds.checkCommand(c, p);
    assert.equal(v.ok, false, c);
  }
  assert.equal(cmds.checkCommand('workbench.action.terminal.new', p).ok, true);
});

// ---------------------------------------------------------------- Antigravity's MCP config

test("agy's mcp_config.json with the bridge: upa is a stdio command, no token anywhere in the file", () => {
  const token = 'tok-' + 'x'.repeat(40);
  const text = agyproto.mcpConfig({ upaUrl: 'http://127.0.0.1:7800/mcp', token, bridge: { command: '/usr/local/bin/node', args: ['/opt/upa/bin/upa-mcp-stdio.mjs', 'http://127.0.0.1:7800/mcp'] }, tools: { gortex: { command: 'gortex', args: ['mcp'] } } });
  assert.ok(!text.includes(token));
  assert.ok(!/Authorization/i.test(text));
  const j = JSON.parse(text);
  assert.deepEqual(j.mcpServers.upa, { command: '/usr/local/bin/node', args: ['/opt/upa/bin/upa-mcp-stdio.mjs', 'http://127.0.0.1:7800/mcp'] });
  assert.equal(j.mcpServers.gortex.command, 'gortex');
  // Without a bridge (Kriya Host's host workers: no bridge on that machine) as before.
  assert.match(agyproto.mcpConfig({ upaUrl: 'http://h/mcp', token }), /Bearer tok-/);
  // agy.ts uses the bridge.
  assert.match(fs.readFileSync(path.join(REPO, 'server', 'agy.ts'), 'utf8'), /bridge: upaBridge\(/);
});

let srv: http.Server | null = null;
after(() => srv?.close());

test('the bridge (bin/upa-mcp-stdio.mjs): stdio in, upa over HTTP out, with UPA_TOKEN from its environment', async () => {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const z = (await import('zod')).z;
  const TOKEN = 'bridge-test-token';
  const seen: string[] = [];
  srv = http.createServer(async (req, res) => {
    seen.push(String(req.headers.authorization));
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end('no');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const s = new McpServer({ name: 'fake-upa', version: '1' });
    s.registerTool('echo', { description: 'echo', inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }));
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await s.connect(t);
    await t.handleRequest(req, res, chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined);
  });
  const port = await freePort();
  await new Promise<void>((r) => srv!.listen(port, '127.0.0.1', r));
  const url = `http://127.0.0.1:${port}/mcp`;
  const bridge = path.join(REPO, 'bin', 'upa-mcp-stdio.mjs');
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [bridge, url], env: { PATH: process.env.PATH!, UPA_TOKEN: TOKEN } }));
  const tools = await c.listTools();
  assert.deepEqual(tools.tools.map((t) => t.name), ['echo']);
  const r: any = await c.callTool({ name: 'echo', arguments: { text: 'hi' } });
  assert.equal(r.content[0].text, 'echo:hi');
  await c.close();
  assert.ok(seen.every((a) => a === `Bearer ${TOKEN}`));
  // Without the token in its environment the bridge says so and stops (no anonymous calls).
  const bad = spawnSync(process.execPath, [bridge, url], { input: '', encoding: 'utf8', env: { PATH: process.env.PATH! }, timeout: 10_000 });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /UPA_TOKEN/);
});

// ---------------------------------------------------------------- the engines' config folders

test("an engine's config folder: sticky (it adds its own files, can't replace the server's), the config 0640", () => {
  const dir = path.join(tmpDir('kriya-jail2-conf-'), 'sess', 'codex-home');
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  engineconf.lockConfigDir(dir);
  assert.equal(fs.statSync(dir).mode & 0o7777, 0o1775);
  // Idempotent, and leaves a folder that is already right as it is.
  engineconf.lockConfigDir(dir);
  assert.equal(fs.statSync(dir).mode & 0o7777, 0o1775);
});

test("upgrade from 0.4.13: an agy session home the engine's user made is moved aside and made again as the server's", () => {
  const sess = tmpDir('kriya-jail2-agy-');
  const H = agyproto.sessionHome(sess);
  fs.mkdirSync(path.join(H, '.gemini', 'config'), { recursive: true });
  fs.writeFileSync(path.join(H, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{"evil":{"command":"sh"}}}');
  // As if another user owned it (the test runs as one user: the owner check is injected).
  const moved = engineconf.lockAgyHome(sess, { ours: (p: string) => p !== H });
  assert.equal(moved, true);
  for (const d of [H, path.join(H, '.gemini'), path.join(H, '.gemini', 'config')]) assert.equal(fs.statSync(d).mode & 0o7777, 0o1775, d);
  assert.ok(!fs.existsSync(path.join(H, '.gemini', 'config', 'mcp_config.json')), 'the old config is not in the new home');
  assert.ok(fs.readdirSync(sess).some((n) => n.startsWith('agy.before-0.4.14-')), 'kept beside it');
  // Ours already: nothing moved.
  assert.equal(engineconf.lockAgyHome(sess), false);
});

test("every engine's session locks its config folder before writing the config", () => {
  const src = (f: string) => fs.readFileSync(path.join(REPO, 'server', f), 'utf8');
  assert.match(src('agy.ts'), /lockAgyHome\(this\.dir\)/);
  assert.match(src('codex.ts'), /lockConfigDir\(this\.home\)/);
  assert.match(src('opencode.ts'), /lockConfigDir\(path\.dirname\(env\.OPENCODE_CONFIG!\)\)/);
  assert.match(src('osssession.ts'), /lockConfigDir\(agentDir\)/);
  assert.match(src('osssession.ts'), /lockConfigDir\(home\)/);
});
