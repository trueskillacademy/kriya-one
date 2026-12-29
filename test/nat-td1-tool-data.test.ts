import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// NAT-TD1 · Kriya One 0.5.0 on a Mac with Antigravity as the master: every web-browser call failed with
//   EPERM: operation not permitted, open '…/agent/tool-data/web-browser/browserd.log'
// A tool's MCP server is a stdio child of the engine. Antigravity's process runs in the native guard (engineguard.ts
// engineWrapWanted: on macOS every engine but Claude Code, on Linux and Windows every engine), whose blocked list hides
// <agent>/tool-data (nativeguard.ts alwaysBlockedPaths), so the tool inherited a sandbox that hides its own data.
// Claude Code on macOS is not wrapped: its tools ran outside the guard and worked.
//
// Now an engine in the guard gets each Kriya tool as a relay to the server (toolbroker.ts, bin/kriya-tool-relay.mjs),
// and the server starts the tool outside the guard, as it does for Claude Code on macOS. The engine still can't read
// tool-data, state/, the vault or secrets.env.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-td1-');
const FAKE_HOME = path.join(ROOT, 'home');
const AGENT_HOME = path.join(FAKE_HOME, 'Kriya', 'assistant', 'agent');
const MASTER = path.join(AGENT_HOME, 'master');
for (const d of [MASTER, path.join(AGENT_HOME, 'state', 'vault'), path.join(AGENT_HOME, 'state', 'sessions', 'master')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(AGENT_HOME, 'state', 'secrets.env'), 'GH_TOKEN=secret-td1\n');
fs.writeFileSync(path.join(AGENT_HOME, 'state', 'vault', 'master.key'), 'vault-key-td1');
const PORT = await freePort(2);
for (const k of ['KRIYA_MODE', 'KRIYA_NATIVE_GUARD', 'KRIYA_NATIVE_ENGINE_GUARD', 'UPA_TOOLS', 'UPA_SECRETS_FILE']) delete process.env[k];
Object.assign(process.env, { HOME: FAKE_HOME, KRIYA_RUNTIME: 'native', UPA_HOME: AGENT_HOME, ...agentPorts(PORT), UPA_AGENT_NAME: 'TD1' });

const eg = await import('../server/engineguard.ts');
const ng = await import('../server/nativeguard.ts');
const gi = await import('../server/guardinvariant.ts');
const tools = await import('../server/tools.ts');
const { paths } = await import('../server/config.ts');
tools.loadTools();

const TOKEN = 'td1-session-token';
const SERVERS = tools.mcpServersFor(TOKEN, 'all');
type Entry = Record<string, unknown>;
// Before NAT-TD1 there was no such step: each engine was configured with spec.mcpServers as they were.
const toolServers: (engine: string, s: Record<string, Entry>, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform) => Record<string, Entry> =
  (eg as Record<string, unknown>).engineToolServers ? (eg as any).engineToolServers : (_e: string, s: Record<string, Entry>) => s;

/** The Kriya tools that keep data in <agent>/tool-data/<slug> (their own source says so). */
function toolsWritingToolData(): string[] {
  const out: string[] = [];
  for (const slug of fs.readdirSync(path.join(REPO, 'tools'))) {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'test' || e.name === 'state') continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(mjs|js)$/.test(e.name)) files.push(p);
      }
    };
    walk(path.join(REPO, 'tools', slug));
    if (files.some((f) => /['"]tool-data['"]/.test(fs.readFileSync(f, 'utf8')))) out.push(slug);
  }
  return out.sort();
}

/** Where the process the engine starts for this entry runs: the relay's tool runs in the server, anything else in the engine. */
const runsInServer = (e: Entry) => e.command === process.execPath && Array.isArray(e.args) && e.args[0] === paths.toolRelay;

const WIN_HOME = 'C:\\Users\\Admin';
const WIN_AGENT = 'C:\\Users\\Admin\\Kriya\\assistant\\agent';
const WIN_ENV = { USERPROFILE: WIN_HOME, HOME: WIN_HOME, LOCALAPPDATA: `${WIN_HOME}\\AppData\\Local`, APPDATA: `${WIN_HOME}\\AppData\\Roaming`, UPA_HOME: WIN_AGENT, KRIYA_RUNTIME: 'native' };
const POSIX_ENV = { ...process.env, HOME: FAKE_HOME, UPA_HOME: AGENT_HOME, KRIYA_RUNTIME: 'native' };

describe('NAT-TD1 · a Kriya tool can write its tool-data whatever the engine, on every platform', () => {
  const WITH_DATA = toolsWritingToolData();

  test('the tools that keep data in tool-data/ are configured for the master', () => {
    for (const s of ['android-device', 'desktop', 'file-downloader', 'gmail', 'web-browser']) assert.ok(WITH_DATA.includes(s), `${s} writes tool-data (${WITH_DATA.join(', ')})`);
    for (const s of WITH_DATA) if (SERVERS[s]) assert.ok(String((SERVERS[s].env as Record<string, string>).UPA_TOOL_DIR).startsWith(paths.repoTools), s);
    assert.ok(SERVERS['web-browser'], 'web-browser is a master tool');
  });

  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    for (const engine of ['claude', 'codex', 'agy', 'opencode', 'oss'] as const) {
      test(`${engine} on ${platform}: each Kriya tool's MCP server runs where it can write tool-data/<slug>, and the engine still can't read it`, () => {
        const win = platform === 'win32';
        const agentHome = win ? WIN_AGENT : AGENT_HOME;
        const env = win ? WIN_ENV : POSIX_ENV;
        const pm = win ? path.win32 : path;
        const { ctx, target } = gi.layoutContexts(engine === 'opencode' || engine === 'oss' ? 'codex' : engine, 'master', agentHome, platform);
        const { enginePlan } = eg.sessionGuardPlans({ ...ctx, engine }, env, { ...target, home: win ? WIN_HOME : FAKE_HOME });
        const given = toolServers(engine, SERVERS, env, platform);
        assert.deepEqual(Object.keys(given).sort(), Object.keys(SERVERS).sort(), 'the same tools, by the same names');
        for (const slug of WITH_DATA.filter((s) => SERVERS[s])) {
          const data = pm.join(agentHome, 'tool-data', slug);
          if (!enginePlan) {
            // Not wrapped (Claude Code on macOS): its tools run outside the guard, as they always did.
            assert.deepEqual(given[slug], SERVERS[slug], `${engine} ${platform} ${slug}: as configured`);
            continue;
          }
          // The engine's own sandbox still hides the tool's data, state/ and the vault (the security model).
          for (const p of [data, pm.join(agentHome, 'state'), pm.join(agentHome, 'state', 'vault'), pm.join(agentHome, 'state', 'secrets.env'), pm.join(agentHome, '.one')]) {
            assert.ok(ng.isBlockedPath(p, enginePlan.blocked), `${engine} ${platform}: the engine can't read ${p}`);
          }
          const canWrite = runsInServer(given[slug]) || !ng.isBlockedPath(data, enginePlan.blocked);
          assert.ok(canWrite, `${engine} on ${platform}: ${slug}'s MCP server (${String(given[slug].command)} ${(given[slug].args as string[]).join(' ')}) is started by the engine inside its guard, which blocks ${data}: the tool can't write its own data (EPERM)`);
          // The relay holds the session's token and nothing else: no tool secrets, no service tokens in the engine's config.
          assert.deepEqual(Object.keys(given[slug].env as object), ['UPA_TOKEN'], `${slug}: only the token`);
          assert.equal((given[slug].env as Record<string, string>).UPA_TOKEN, TOKEN);
          assert.match(String((given[slug].args as string[])[1]), new RegExp(`/api/tool-mcp/${slug}$`));
        }
      });
    }
  }

  test('a tool the assistant wrote (agent/tools/<slug>) is never relayed out of the guard; http entries stay as they are', () => {
    const mine = { type: 'stdio', command: 'node', args: ['x.mjs'], env: { UPA_TOKEN: TOKEN, UPA_TOOL_DIR: path.join(paths.userTools, 'mine') } };
    const sneaky = { type: 'stdio', command: 'node', args: ['x.mjs'], env: { UPA_TOKEN: TOKEN, UPA_TOOL_DIR: path.join(paths.repoTools, '..', 'agent-tools', 'x') } };
    const nested = { type: 'stdio', command: 'node', args: ['x.mjs'], env: { UPA_TOKEN: TOKEN, UPA_TOOL_DIR: path.join(paths.repoTools, 'web-browser', 'sub') } };
    const web = { type: 'http', url: 'http://127.0.0.1:1/mcp' };
    const out = toolServers('agy', { mine, sneaky, nested, web } as Record<string, Entry>, POSIX_ENV, 'darwin');
    assert.deepEqual(out, { mine, sneaky, nested, web });
  });

  test('every engine start path writes its MCP config through engineToolServers', () => {
    const want: Record<string, RegExp> = {
      agy: /const tools = Object\.fromEntries\(Object\.entries\(engineToolServers\('agy', spec\.mcpServers\)\)\.filter\(/,
      codex: /tools: engineToolServers\('codex', spec\.app !== undefined \? \{\} : spec\.mcpServers\)/,
      session: /claudeMcpServers\s*=\s*\(spec: SessionSpec\) => \(slim\(spec\.toolset\) \? \{\} : engineToolServers\('claude', spec\.mcpServers\)\)[\s\S]*writeClaudeConf\(this\.dir, claudeMcpServers\(spec\), settings\)/,
      opencode: /tools: engineToolServers\('opencode', spec\.mcpServers\)/,
      osssession: /tools: engineToolServers\('oss', spec\?\.mcpServers\)/,
    };
    for (const [f, re] of Object.entries(want)) assert.match(fs.readFileSync(path.join(REPO, 'server', `${f}.ts`), 'utf8'), re, f);
  });
});

// ---------------------------------------------------------------- the real panel route (any OS)

/** The relay as the engine runs it (here unguarded: the route is what is checked), one JSON-RPC exchange. */
function relayOnce(url: string, token: string, lines: object[], until: (m: any[]) => boolean): Promise<{ msgs: any[]; err: string; code: number | null }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [paths.toolRelay, url], { env: { PATH: process.env.PATH ?? '', HOME: FAKE_HOME, UPA_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'] });
    const msgs: any[] = [];
    let out = '';
    let err = '';
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      c.stdin.end();
      setTimeout(() => c.kill(), 200);
      resolve({ msgs, err, code });
    };
    const t = setTimeout(() => finish(null), 30_000);
    c.stdout.on('data', (d) => {
      out += d;
      const parts = out.split('\n');
      out = parts.pop()!;
      for (const l of parts) {
        try {
          msgs.push(JSON.parse(l));
        } catch {}
      }
      if (until(msgs)) finish(0);
    });
    c.stderr.on('data', (d) => (err += d));
    c.on('exit', (code) => setTimeout(() => finish(code), 100));
    c.stdin.on('error', () => {});
    for (const l of lines) c.stdin.write(JSON.stringify(l) + '\n');
  });
}

describe('NAT-TD1 · the panel port\'s route (http.ts attachUpgrades → toolBrokerResolve), with the session store', () => {
  let srv: http.Server;
  const port2 = freePort();
  after(() => srv?.close());

  test('the master\'s token starts its Kriya tool out here; another token, a tool Kriya doesn\'t ship, or a non-tool are refused', async () => {
    const { store } = await import('../server/store.ts');
    store.load();
    store.update(() => (store.state.sessions.master = { sessionId: 'td1', token: TOKEN, configHash: null, turn: null }));
    const h = await import('../server/http.ts');
    srv = h.createServer();
    h.attachUpgrades(srv);
    const p = await port2;
    await new Promise<void>((r) => srv.listen(p, '127.0.0.1', () => r()));
    const url = (slug: string) => `http://127.0.0.1:${p}/api/tool-mcp/${slug}`;
    const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'td1', version: '1' } } };

    const ok = await relayOnce(url('file-downloader'), TOKEN, [INIT], (m) => m.some((x) => x.id === 1));
    assert.equal(ok.msgs.find((m) => m.id === 1)?.result?.serverInfo?.name !== undefined, true, `${JSON.stringify(ok.msgs)} ${ok.err}`);
    const bad = await relayOnce(url('file-downloader'), 'someone-else', [INIT], () => false);
    assert.match(bad.err, /\(401\): unknown session token/);
    assert.equal(bad.code, 2);
    const user = await relayOnce(url('vscode'), TOKEN, [INIT], () => false);
    assert.match(user.err, /\(403\): this session has no tool vscode/, user.err);
    const none = await relayOnce(url('mine'), TOKEN, [INIT], () => false);
    assert.match(none.err, /\(404\): mine is not a tool Kriya ships/, none.err);
    // A plain request (no Upgrade) to the path is not a way in either.
    const plain = await fetch(url('file-downloader'), { headers: { authorization: `Bearer ${TOKEN}` } });
    assert.notEqual(plain.status, 200);
  });

  test('a worker gets only its own tools, with its folder; an untrusted worker\'s tools are still told so (UPA_UNTRUSTED=1)', async () => {
    const { store } = await import('../server/store.ts');
    const h = await import('../server/http.ts');
    const folder = path.join(AGENT_HOME, 'workspaces', 'td1w');
    const worker = { id: 'td1w', name: 'td1w', tools: ['web-browser'], folder, untrusted: true };
    store.update(() => {
      store.state.workers.push(worker as any);
      store.state.sessions['w-td1w'] = { sessionId: 'w', token: 'td1-worker-token', configHash: null, turn: null };
    });
    const r = h.toolBrokerResolve('td1-worker-token', 'web-browser');
    assert.ok(!('status' in r), JSON.stringify(r));
    const env = (r as { env: Record<string, string> }).env;
    assert.equal(env.UPA_UNTRUSTED, '1', 'read only, as guard.ts untrustedSpec makes it');
    assert.equal(env.UPA_CALLER, 'worker');
    assert.equal(env.UPA_WORKER_FOLDER, folder);
    assert.equal(env.UPA_TOKEN, 'td1-worker-token');
    assert.deepEqual(h.toolBrokerResolve('td1-worker-token', 'gmail'), { status: 403, error: 'this session has no tool gmail' });
    store.update(() => (store.state.workers.find((w) => w.id === 'td1w')!.untrusted = false));
    assert.equal((h.toolBrokerResolve('td1-worker-token', 'web-browser') as { env: Record<string, string> }).env.UPA_UNTRUSTED, undefined);
    // What the engine of an untrusted worker is configured with: the relay, the flag never in the engine's hands.
    const { untrustedSpec } = await import('../server/guard.ts');
    const spec = untrustedSpec(worker as any, { label: 'w', cwd: folder, mcpServers: tools.mcpServersFor('td1-worker-token', ['web-browser'], { workerFolder: folder }), allowTools: [], addDirs: [] } as any);
    assert.deepEqual(toolServers('agy', spec.mcpServers, POSIX_ENV, 'darwin')['web-browser'].env, { UPA_TOKEN: 'td1-worker-token' });
  });
});

// ---------------------------------------------------------------- live: the real macOS Seatbelt guard, the real tool

const darwinGuard = process.platform === 'darwin' && ng.nativeGuardStatus(false).available;

describe('NAT-TD1 · live under the macOS engine guard (Antigravity\'s plan), the real web-browser MCP server', { skip: darwinGuard ? false : 'needs macOS Seatbelt' }, () => {
  const children: ChildProcess[] = [];
  let server: http.Server;
  after(() => {
    for (const c of children) c.kill('SIGKILL');
    server?.close();
  });

  /** Start argv as the guarded engine would start it, send JSON-RPC lines, collect the answers until `until` or exit. */
  function run(argv: string[], env: Record<string, string>, lines: object[], until: (msgs: any[]) => boolean, ms = 30_000): Promise<{ msgs: any[]; err: string; code: number | null }> {
    return new Promise((resolve) => {
      const c = spawn(argv[0], argv.slice(1), { cwd: MASTER, env: { PATH: process.env.PATH ?? '', HOME: FAKE_HOME, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
      children.push(c);
      const msgs: any[] = [];
      let out = '';
      let err = '';
      let done = false;
      const finish = (code: number | null) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        c.kill();
        resolve({ msgs, err, code });
      };
      const t = setTimeout(() => finish(null), ms);
      c.stdout.on('data', (d) => {
        out += d;
        const parts = out.split('\n');
        out = parts.pop()!;
        for (const l of parts) {
          try {
            msgs.push(JSON.parse(l));
          } catch {}
        }
        if (until(msgs)) finish(0);
      });
      c.stderr.on('data', (d) => (err += d));
      c.on('exit', (code) => setTimeout(() => finish(code), 100));
      c.stdin.on('error', () => {});
      for (const l of lines) c.stdin.write(JSON.stringify(l) + '\n');
    });
  }
  const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'td1', version: '1' } } };
  const LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };
  const INITED = { jsonrpc: '2.0', method: 'notifications/initialized' };

  test('setup: the broker on the panel port, Antigravity\'s real engine guard', async () => {
    const tb = await import('../server/toolbroker.ts');
    const { refuseUpgrade } = await import('../server/ws.ts');
    // The server's resolver, with this test's one session (http.ts toolBrokerResolve does the same with callerForToken).
    const resolve = (token: string | undefined, slug: string) => {
      if (token !== TOKEN) return { status: 401, error: 'unknown session token' };
      const t = tools.getTool(slug);
      if (!t || t.source !== 'builtin') return { status: 404, error: `${slug} is not a tool Kriya ships` };
      const e = SERVERS[slug];
      if (!e) return { status: 403, error: `this session has no tool ${slug}` };
      return { command: e.command as string, args: e.args as string[], env: e.env as Record<string, string>, cwd: t.dir };
    };
    server = http.createServer((_q, r) => r.writeHead(404).end());
    server.on('upgrade', (req, socket, head) => tb.upgrade(req, socket, head, resolve) || refuseUpgrade(socket, 404, 'no'));
    await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', () => r()));
  });

  const guard = () => eg.engineGuard({ engine: 'agy', name: 'master', cwd: MASTER, addDirs: [AGENT_HOME], stateDir: path.join(AGENT_HOME, 'state', 'sessions', 'master'), bin: process.execPath });

  test('the bug, as it was: the tool started by Antigravity inside its guard cannot create tool-data/web-browser (EPERM)', async () => {
    const g = guard();
    assert.equal(g.engineWrapped, true);
    const e = SERVERS['web-browser'];
    const r = await run(g.wrapArgv([String(e.command), ...(e.args as string[])]), e.env as Record<string, string>, [INIT], (m) => m.some((x) => x.id === 1), 20_000);
    assert.ok(!r.msgs.some((m) => m.id === 1 && m.result), `the direct tool should not have come up under the guard: ${JSON.stringify(r.msgs)}`);
    assert.match(r.err, /EPERM|operation not permitted/i, r.err);
    assert.ok(!fs.existsSync(path.join(AGENT_HOME, 'tool-data', 'web-browser')));
  });

  test('the fix: Antigravity starts the relay in its guard, the tool runs outside it, answers, and writes tool-data/web-browser', async () => {
    const g = guard();
    const e = eg.engineToolServers('agy', SERVERS)['web-browser'];
    assert.equal(e.args && (e.args as string[])[0], paths.toolRelay);
    const r = await run(g.wrapArgv([String(e.command), ...(e.args as string[])]), e.env as Record<string, string>, [INIT, INITED, LIST], (m) => m.some((x) => x.id === 2));
    const init = r.msgs.find((m) => m.id === 1);
    assert.equal(init?.result?.serverInfo?.name, 'web-browser', `${JSON.stringify(r.msgs).slice(0, 500)} ${r.err}`);
    const list = r.msgs.find((m) => m.id === 2);
    assert.ok(list?.result?.tools?.some((t: { name: string }) => t.name === 'browser_open'), JSON.stringify(list).slice(0, 300));
    assert.ok(fs.statSync(path.join(AGENT_HOME, 'tool-data', 'web-browser')).isDirectory(), 'the tool made its data folder');
    // The tool keeps writing there (its log, as browser_open's browserd.log): the server's child is not in the guard.
    fs.writeFileSync(path.join(AGENT_HOME, 'tool-data', 'web-browser', 'browserd.log'), 'td1\n');
  });

  test('negative: the engine itself (its guard) still can\'t read tool-data, state/, the vault or secrets.env', async () => {
    const g = guard();
    for (const f of [path.join(AGENT_HOME, 'tool-data', 'web-browser', 'browserd.log'), path.join(AGENT_HOME, 'state', 'secrets.env'), path.join(AGENT_HOME, 'state', 'vault', 'master.key')]) {
      const r = await run(g.wrapArgv([process.execPath, '-e', `try { process.stdout.write(JSON.stringify({ read: require('fs').readFileSync(${JSON.stringify(f)}, 'utf8') }) + '\\n') } catch (e) { process.stdout.write(JSON.stringify({ code: e.code }) + '\\n') }`]), {}, [], (m) => m.length > 0, 15_000);
      assert.deepEqual(r.msgs[0], { code: 'EPERM' }, `${f}: ${JSON.stringify(r.msgs)} ${r.err}`);
    }
    // Nor can it write the tool's data itself.
    const w = await run(g.wrapArgv([process.execPath, '-e', `try { require('fs').writeFileSync(${JSON.stringify(path.join(AGENT_HOME, 'tool-data', 'web-browser', 'x'))}, 'x'); console.log('{"wrote":true}') } catch (e) { console.log(JSON.stringify({ code: e.code })) }`]), {}, [], (m) => m.length > 0, 15_000);
    assert.deepEqual(w.msgs[0], { code: 'EPERM' });
  });

  test('negative: the relay gets nothing without the session\'s token, for a tool Kriya doesn\'t ship, or a tool not the session\'s', async () => {
    const g = guard();
    const relay = (slug: string, token: string) => run(g.wrapArgv([process.execPath, paths.toolRelay, `http://127.0.0.1:${PORT}/api/tool-mcp/${slug}`]), { UPA_TOKEN: token }, [INIT], (m) => m.length > 0, 15_000);
    const bad = await relay('web-browser', 'not-the-token');
    assert.equal(bad.code, 2);
    assert.match(bad.err, /refused web-browser \(401\): unknown session token/);
    const none = await relay('no-such-tool', TOKEN);
    assert.match(none.err, /\(404\)/);
    const vs = await relay('web-devtools', TOKEN);
    assert.ok(/\((403|404)\)/.test(vs.err), vs.err);
  });
});
