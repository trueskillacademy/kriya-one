import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { freePort, tmpDir } from './harness.ts';

// A whole Kriya of its own in a temporary folder, for tests of what apps get (sdkclient, sdkcaptions-browser): own HOME,
// data, tmux socket and ports; the made-up `claude` of fixtures/fake-claude-sdk.mjs; speech is a stand-in unless `env` says else.

export const REPO = path.join(import.meta.dirname, '..');

export async function startKriya(name: string, more: NodeJS.ProcessEnv = {}, prepare?: (home: string) => void) {
  const root = tmpDir(`kriya-${name}-`);
  const port = await freePort(2);
  const url = `http://127.0.0.1:${port}`;
  const socket = `upa-test-${name}-${port}`;
  fs.mkdirSync(path.join(root, 'claude'), { recursive: true });
  fs.mkdirSync(path.join(root, 'home'));
  fs.writeFileSync(path.join(root, 'claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-for-a-test' } }));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: path.join(root, 'home'), KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_NATIVE_GUARD: 'unguarded', KRIYA_VOICE_MOCK: '1', KRIYA_VOICE_AUTOSETUP: '0', KRIYA_DIR: path.join(root, 'Kriya'), KRIYA_HOST_HOME: path.join(root, 'host'), KRIYA_LAUNCH_AGENTS_DIR: path.join(root, 'launch'), TMUX_TMPDIR: root, UPA_HOME: path.join(root, 'agent'), UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: path.join(REPO, 'test', 'fixtures', 'fake-claude-sdk.mjs'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), UPA_TMUX_SOCKET: socket };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k];
  Object.assign(env, more);
  prepare?.(env.UPA_HOME!);
  let server: ChildProcess;
  let out = '';
  let cookie = '';
  const up = async () => {
    let now = '';
    server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stderr!.on('data', (d) => ((out += d), (now += d)));
    await new Promise<void>((ok, no) => {
      server.stdout!.on('data', (d) => ((out += d), (now += d), now.includes('upa: http') && ok()));
      server.once('exit', (c) => no(new Error(`server exited ${c}: ${now}`)));
    });
  };
  const down = () => new Promise<void>((r) => (server.exitCode !== null ? r() : (server.once('exit', () => r()), server.kill())));
  const navigate = (p: string): Promise<string> =>
    new Promise((ok, no) => http.get(url + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8').on('data', (c) => (s += c)).on('end', () => ok(s));
    }).on('error', no));
  const owner = async (p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const panel = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
    const r = await fetch(url + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': panel, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return (await r.json().catch(() => ({}))) as any;
  };
  await up();
  await owner('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: 'sdk throwaway password' });
  await owner('/api/one/setup/finish', {});
  const makeKey = async (app: string, permissions: string[]) => {
    const r = await owner('/api/one/sdk/apps', { name: app, permissions });
    assert.ok(r.key, JSON.stringify(r));
    return { key: r.key as string, id: r.app.id as string };
  };
  return {
    root, url, socket, owner, makeKey, up, down,
    cookie: () => cookie,
    log: () => out,
    removeKey: (id: string) => owner(`/api/one/sdk/apps/${id}`, undefined, 'DELETE'),
    /** Ready models of an engine, once Kriya has looked. */
    models: async (engine = 'claude'): Promise<string[]> => {
      const { key, id } = await makeKey('Lists', ['worker']);
      let e: any;
      for (let i = 0; i < 100 && !(e?.ready && e.models.length > 1); i++, await new Promise((r) => setTimeout(r, 200))) e = ((await (await fetch(`${url}/api/sdk/v1/engines`, { headers: { authorization: `Bearer ${key}` } })).json()) as any).engines?.find((x: any) => x.id === engine);
      await owner(`/api/one/sdk/apps/${id}`, undefined, 'DELETE');
      assert.ok(e?.ready, JSON.stringify(e));
      return e.models.map((m: any) => m.id);
    },
    end: async () => {
      await down();
      spawnSync('tmux', ['-L', socket, 'kill-server'], { env });
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
