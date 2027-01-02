import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext } from 'playwright-core';
import { launchChromium } from './fixtures.ts';
import { agentPorts, freePort, killTracked, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';

// A whole Kriya One, set up and signed in, for the OS view's tests (universe-entry-browser, universe-panels-browser):
// no engine runs; 24 workers in its list, one of them with a live terminal. Its owner chose Classic, so that / is Classic for
// the tests; `fresh`: nobody chose anything.

const REPO = path.resolve(import.meta.dirname, '..');
const worker = (id: string, name: string, o: object) => ({ id, name, task: 'x', approach: '', verification: '', folder: '/tmp', model: 'sonnet', effort: 'low', tools: [], extraDirs: [], status: 'done', progress: [], result: { status: 'done', summary: 'ok', verification: 'ok', outputs: [] }, pending: [], briefSent: true, nudges: 0, costUsd: 0, createdAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T11:00:00.000Z', ...o });

export async function kriyaOne({ userHome, fresh = false, engine = false, pace = 1, testApps = true, tools = 'none', prepare, main = path.join(REPO, 'server', 'main.ts') }: { /** The user's home, made by the test. */ userHome?: string; /** Which bundled tools it has (UPA_TOOLS). */ tools?: string; fresh?: boolean; /** What is started instead of server/main.ts: that, with something put in its place first. */ main?: string; /** Puts something into its home before it starts. */ prepare?: (home: string) => void; /** Claude Code, played by fixtures/fake-claude-universe.mjs. */ engine?: boolean; pace?: number; testApps?: boolean } = {}) {
  const home = tmpDir('universe-panel');
  const port = await freePort(2);
  const base = `http://localhost:${port}`;
  const socket = `upa-test-uni-${port}`;
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.mkdirSync(path.join(home, '.one'), { recursive: true });
  fs.mkdirSync(path.join(home, 'jobs'), { recursive: true });
  if (!fresh) chooseClassic(home);
  fs.writeFileSync(path.join(home, 'state', 'state.json'), JSON.stringify({
    sessions: { 'w-wtax1': { sessionId: '00000000-0000-4000-8000-000000000000', token: 'replaced-at-start', configHash: null, turn: null } }, // it puts things on the canvas
    // A folder of its own for each: Kriya looks for a named file in its workers' folders, and other tests run beside this one.
    workers: [
      ...Array.from({ length: 22 }, (_, i) => worker(`wdone${i}`, `Old job ${i + 1}`, { finishedAt: `2026-12-01T11:${String(i).padStart(2, '0')}:00.000Z` })),
      worker('wtax1', 'Tax research', { status: 'idle', finishedAt: null, result: null }),
      worker('wcode1', 'Build the site', { status: 'idle', finishedAt: null, result: null, harness: 'agy' }),
    ].map((w) => ({ ...w, folder: path.join(home, 'jobs') })),
  }));
  for (const [id, line] of [['wtax1', 'reading page']]) {
    const r = spawnSync('tmux', ['-L', socket, 'new-session', '-d', '-s', `upa-w-${id}`, '-x', '120', '-y', '30', `i=0; while :; do i=$((i+1)); echo "${line} $i"; sleep 0.3; done`]);
    assert.equal(r.status, 0, String(r.stderr));
  }
  prepare?.(home);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_UNIVERSE_TEST: '1', UPA_HOME: home, KRIYA_DIR: path.join(home, 'Kriya'), ...agentPorts(port), UPA_NO_AGENTS: '1', UPA_TOOLS: tools, UPA_TMUX_SOCKET: socket };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  // A home of its own for the engines: the check at the start would else run Codex and Antigravity on the real sign-ins of who runs the tests.
  const own = userHome ?? path.join(home, 'engine-home');
  fs.mkdirSync(path.join(own, '.codex'), { recursive: true });
  Object.assign(env, { HOME: own, USERPROFILE: own, UPA_CODEX_AUTH_DIR: path.join(own, '.codex'), UPA_AGY_HOME: own });
  let out = '';
  if (!testApps) delete env.KRIYA_UNIVERSE_TEST;
  if (engine) {
    const cfg = path.join(home, 'claude');
    fs.mkdirSync(cfg);
    fs.writeFileSync(path.join(cfg, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-for-a-test' } }));
    Object.assign(env, { UPA_CLAUDE_BIN: path.join(REPO, 'test', 'fixtures', 'fake-claude-universe.mjs'), CLAUDE_CONFIG_DIR: cfg, FAKE_PACE: String(pace), KRIYA_NATIVE_GUARD: 'unguarded' }); // no real engine: a machine whose sandbox is not set up can run it
    delete env.UPA_NO_AGENTS;
  }
  let server!: ChildProcess;
  const start = async () => {
    let now = '';
    server = spawn('node', [main], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    server.stderr!.on('data', (d) => ((out += d), (now += d)));
    await new Promise<void>((ok, no) => {
      server.stdout!.on('data', (d) => ((out += d), (now += d), now.includes('upa: http') && ok()));
      server.on('exit', (c) => no(new Error(`server exited ${c}: ${now}`)));
    });
  };
  await start();
  const browser = await launchChromium({ mic: true });
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: 1400, height: 860 }, permissions: ['microphone'], reducedMotion: 'reduce' });
  ctx.setDefaultTimeout(8000);
  const nav = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };
  const token = async () => (await ctx.request.get(`${base}/setup`, { headers: nav }).then((x) => x.text())).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const code = out.match(/setup code: ([\w-]+)/)?.[1] ?? '';
  const pw = await ctx.request.post(`${base}/api/one/setup/password`, { headers: { 'x-upa-panel': await token(), 'content-type': 'application/json' }, data: { code, password: 'universe-test-password' } });
  assert.equal(pw.status(), 200, await pw.text());
  await ctx.request.post(`${base}/api/one/setup/finish`, { headers: { 'x-upa-panel': await token(), 'content-type': 'application/json' }, data: {} });
  const errors: string[] = [];
  return {
    base, ctx, errors, home, log: () => out,
    page: async (at: string) => {
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errors.push(`${at}: ${e.message}`));
      await p.goto(base + at);
      return p;
    },
    agent: async (verb: string, args: unknown) => (await fetch(`${base}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${JSON.parse(fs.readFileSync(path.join(home, 'state', 'state.json'), 'utf8')).sessions['w-wtax1'].token}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })).json() as Promise<any>,
    /** As Kriya's own session: its token, read when it is needed. */
    master: async (verb: string, args: unknown) => (await fetch(`${base}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${JSON.parse(fs.readFileSync(path.join(home, 'state', 'state.json'), 'utf8')).sessions.master.token}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })).json() as Promise<any>,
    /** Kriya goes down and comes up again with what it had kept. */
    async restart(meanwhile?: () => void) {
      await killTracked(server);
      meanwhile?.();
      await start();
    },
    /** Kriya's server stands still: its connections stay open, nothing is answered. */
    freeze: (on: boolean) => process.kill(server.pid!, on ? 'SIGSTOP' : 'SIGCONT'),
    async close() {
      await browser.close().catch(() => {});
      await killTracked(server);
      spawnSync('tmux', ['-L', socket, 'kill-server']);
    },
  };
}
