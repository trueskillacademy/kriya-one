import { chooseClassic } from '../welcome.ts';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { freePort, tmpDir } from '../harness.ts';
import { ownHome } from '../ownhome.ts';

// 0.4.15 (JAIL3e): a real Kriya One server (KRIYA_MODE=one) with host workers on two machines joined with Kriya Host,
// each a fake speaking kriya-host's protocol over the real /host/connect WebSocket: "box" (proto 2: it answers
// worker.transcript from the sessions it holds, refusing a job it has no session recorded for, as host/transcript.go
// does) and "oldbox" (an older Kriya Host: no proto, "unknown call"). Seeded before the start: a finished Claude Code
// host worker whose session holds secrets, one still working, a task job, one on oldbox, and another agent's.

const REPO = path.resolve(import.meta.dirname, '..', '..');
export const S1 = '11111111-2222-4333-8444-555555555555';
export const S2 = '21111111-2222-4333-8444-555555555555';
export const SX = '31111111-2222-4333-8444-555555555555';
export const SECRET_VALUE = 'kriya-user-secret-value-42';
export const HW_TOKEN = 'hwtoken-' + 'q'.repeat(40);
export const MASTER = 'host-timeline-master-token';
export const WORKER = 'host-timeline-worker-token';
export const KEY_BOX = 'kh_' + 'b'.repeat(40);
export const KEY_OLD = 'kh_' + 'o'.repeat(40);
const sha = (s: string) => 'sha256:' + crypto.createHash('sha256').update(s).digest('hex');

const ts = (s: number) => new Date(Date.parse('2026-12-07T10:00:00Z') + s * 1000).toISOString();
const line = (o: object) => JSON.stringify(o);
const asst = (s: number, content: object[]) => line({ type: 'assistant', timestamp: ts(s), message: { role: 'assistant', content } });
const user = (s: number, content: object[] | string) => line({ type: 'user', timestamp: ts(s), message: { role: 'user', content } });
const tool = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
const result = (id: string, content: string, is_error = false) => ({ type: 'tool_result', tool_use_id: id, content, is_error });

/** The finished worker's session: a GPU service set up, with secrets in it. */
export const SESSION_DONE = [
  user(0, 'Set up the vLLM service on box and check it answers.'),
  asst(5, [tool('t1', 'mcp__upa__progress', { text: 'Looking at the machine' })]),
  user(6, [result('t1', '{"ok":true}')]),
  asst(10, [tool('t2', 'Bash', { command: 'nvidia-smi', description: 'Check the GPU' })]),
  user(12, [result('t2', 'GPU 0: NVIDIA GB10')]),
  asst(20, [tool('t3', 'Read', { file_path: '/home/u/kriya-jobs/vllm-1/.env' })]),
  user(21, [result('t3', `HF_TOKEN=hf_abcdefghijklmnopqrstuvwxyz\nANTHROPIC_API_KEY=sk-ant-api03-${'Z'.repeat(30)}\nMY=${SECRET_VALUE}\nMCP=${HW_TOKEN}\nMASTER=${MASTER}`)]),
  asst(30, [tool('t4', 'Write', { file_path: '/home/u/kriya-jobs/vllm-1/start.sh', content: 'vllm serve' })]),
  user(31, [result('t4', 'File created')]),
  asst(40, [tool('t5', 'Bash', { command: 'sudo systemctl restart docker' })]),
  user(41, [result('t5', 'sudo: permission denied by the guard', true)]),
  asst(50, [tool('t6', 'Bash', { command: 'curl -H "Authorization: Bearer abcdefghijklmnop" http://localhost:8000/v1/models', description: 'Check the server answers' })]),
  user(52, [result('t6', '{"data":[{"id":"qwen"}]}')]),
  asst(60, [tool('t7', 'mcp__upa__finish', { status: 'done', summary: 'vLLM serves qwen on :8000' })]),
  user(61, [result('t7', '{"ok":true}')]),
].join('\n') + '\n';

type Fake = { id: string; calls: { op: string; args: any }[]; sessions: Map<string, { sid: string; data: string }>; turns: Map<string, string>; connect: () => Promise<void>; close: () => Promise<void>; online: () => boolean };

export type Server = {
  base: string;
  home: string;
  hostsState: string;
  api: (p: string, o?: { panel?: boolean; cookie?: boolean }) => Promise<{ status: number; body: any }>;
  verb: (name: string, args: Record<string, unknown>, token?: string) => Promise<{ status: number; body: any }>;
  box: Fake;
  oldbox: Fake;
  cookie: string;
  out: () => string;
  stop: () => Promise<void>;
};

const mk = (id: string, key: string) => ({
  id, label: id, owner: 'u_one_owner', users: [], keyHash: sha(key), createdAt: '2026-12-01T10:00:00.000Z', revokedAt: null, sudo: false,
  info: { version: '0.4.15', hostname: id, os: 'linux', arch: 'arm64', user: 'u', home: '/home/u', exe: '/home/u/.kriya-host/bin/kriya-host', root: '/home/u/kriya-jobs', stateRoot: '/home/u/.kriya-host/jobs', url: '' },
  caps: { jobs: ['claude', 'task'] }, lastSeen: null,
  guard: { allowAll: false, rw: [], ro: [], blocked: [], network: 'full', unguarded: false, updatedAt: '2026-12-01T10:00:00.000Z' },
});

const hw = (o: Record<string, unknown>) => ({
  agent: 'one', approvalId: '', task: 'Set up the vLLM service on box and check it answers.', approach: 'pip, a systemd user unit', verification: 'curl /v1/models',
  folder: '/srv/shared/vllm-1', extraDirs: [], model: 'opus', effort: 'high', allow: [], machine: 'box', synced: true, remoteFolder: '/home/u/kriya-jobs/vllm-1', reportUrl: '',
  status: 'done', progress: [{ ts: ts(5), text: 'Looking at the machine' }], result: null, pending: [], briefSent: true, nudges: 0, awaitingAnswer: false, finishedThisTurn: false, turn: null,
  token: crypto.randomBytes(24).toString('base64url'), createdAt: ts(0), finishedAt: ts(62), ...o,
});

/** o.remoteRoot: the job root the workers' folders are under (a real Kriya Host's, for the end-to-end test); o.fakeBox:
 * false leaves "box" to a real kriya-host (its key is KEY_BOX). */
/** WT3: engine workers to add (own and host), and what to put in place before the server starts. */
export type Extra = { workers?: Record<string, unknown>[]; sessions?: Record<string, unknown>; hostWorkers?: Record<string, unknown>[]; before?: (home: string, launchpad: string) => void };
export { hw as hostWorker };

export async function startServer(o: { remoteRoot?: string; fakeBox?: boolean; extra?: Extra } = {}): Promise<Server> {
  const ROOT = tmpDir('kriya-host-timeline-');
  const HOME = path.join(ROOT, 'agent');
  const PORT = await freePort(2);
  const BASE = `http://127.0.0.1:${PORT}`;
  const SOCKET = `upa-htl-${PORT}`;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'secrets.env'), `MY_SECRET=${SECRET_VALUE}\n`);
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null }, 'w-wk00helper': { sessionId: '00000000-0000-4000-8000-000000000001', token: WORKER, configHash: null, turn: null }, ...(o.extra?.sessions ?? {}) },
    workers: [...(o.extra?.workers ?? []), { id: 'wk00helper', name: 'helper', status: 'done', harness: 'claude', model: 'sonnet', effort: 'low', folder: path.join(HOME, 'helper'), tools: [], task: 'help', approach: '', verification: '', progress: [], result: { status: 'done', summary: 'ok', verification: '', outputs: [] }, pending: [], createdAt: ts(0), finishedAt: ts(1), costUsd: 0 }],
  }));
  const lp = path.join(HOME, '.one', 'hosts', 'agents', '_launchpad');
  fs.mkdirSync(lp, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(lp, 'host-machines.json'), JSON.stringify({ machines: [mk('box', KEY_BOX), mk('oldbox', KEY_OLD)], codes: [] }));
  // No Kriya Host updates here (KH1): a real kriya-host of this tree reports a test version.
  fs.writeFileSync(path.join(HOME, '.one', 'hosts', 'settings.json'), JSON.stringify({ autoUpdateHost: false }));
  const rf = (name: string) => path.posix.join(o.remoteRoot ?? '/home/u/kriya-jobs', name);
  fs.writeFileSync(path.join(lp, 'host-workers.json'), JSON.stringify({
    workers: [
      hw({ id: 'hwdone01', name: 'vllm-setup', remoteFolder: rf('vllm-1'), sessionId: S1, token: HW_TOKEN, result: { status: 'done', summary: `vLLM serves qwen on :8000 (key ${SECRET_VALUE})`, verification: 'curl', outputs: [] } }),
      hw({ id: 'hwlive01', name: 'still-going', remoteFolder: rf('live-1'), sessionId: S2, status: 'idle', finishedAt: null }),
      hw({ id: 'hwtask01', name: 'gpu-check', status: 'failed', kind: 'task', script: 'nvidia-smi --query-gpu=name --format=csv\necho done', timeoutS: 600, taskStarted: true, sessionId: crypto.randomUUID(), task: 'Task job: check the GPU', finishedAt: ts(9),
        result: { status: 'failed', summary: 'Task job exit code 3. The end of its output:\nname\nNVIDIA GB10\nerror: driver mismatch', verification: 'kriya-host on box reported exit code 3', outputs: [] } }),
      hw({ id: 'hwold001', name: 'on-old-box', machine: 'oldbox', sessionId: crypto.randomUUID(), result: { status: 'done', summary: 'Done on oldbox', verification: '', outputs: [] } }),
      hw({ id: 'hwother1', name: 'not-mine', agent: 'someoneelse', sessionId: SX }),
      ...(o.extra?.hostWorkers ?? []),
    ],
    relays: [], usedApprovals: [],
  }));

  o.extra?.before?.(HOME, lp);
  let out = '';
  chooseClassic(HOME); // these tests look at Classic
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && !k.startsWith('HOSTS_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', KRIYA_ONE_VERSION: '0.4.15', KRIYA_PORTAL_URL: 'http://127.0.0.1:1', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_HOST_DIST: path.join(ROOT, 'dist') });
  const server: ChildProcess = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  // The owner's login (setup code → password), for the panel's API.
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  const panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': panelToken }, body: JSON.stringify({ code, password: 'kriya host timeline password' }) });
  if (r.status !== 200) throw new Error(`setup: ${r.status} ${await r.text()}`);
  const cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  const api = async (p: string, o: { panel?: boolean; cookie?: boolean } = {}) => {
    const headers: Record<string, string> = {};
    if (o.cookie !== false) headers.cookie = cookie;
    if (o.panel !== false) headers['x-upa-panel'] = panelToken;
    const res = await fetch(BASE + p, { headers });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  await fetch(`${BASE}/api/one/setup/finish`, { method: 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: '{}' });
  const verb = async (name: string, args: Record<string, unknown>, token = MASTER) => {
    const res = await fetch(`${BASE}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };

  /** A joined machine over /host/connect. proto 2 answers worker.transcript like host/transcript.go; else "unknown call". */
  function fake(id: string, key: string, proto: number | null): Fake {
    const calls: { op: string; args: any }[] = [];
    const sessions = new Map<string, { sid: string; data: string }>();
    // WT3: an engine job's turn.jsonl, as `enginestate` answers it (a chunk from an offset, base64).
    const turns = new Map<string, string>();
    let ws: WebSocket | null = null;
    let open = false;
    const answer = (m: any) => {
      if (m.op === 'worker.transcript') {
        if (!proto) return { ok: false, error: `unknown call "${m.op}"` };
        const s = sessions.get(m.args.job);
        if (!s) return { ok: false, error: `no session recorded for ${m.args.job} on this Kriya Host (it isn't one of this Kriya One's workers here, or it started before Kriya Host was updated)` };
        const off = Math.min(Number(m.args.offset ?? 0), s.data.length);
        const chunk = s.data.slice(off, off + 2048);
        const end = chunk.lastIndexOf('\n');
        const data = end >= 0 ? chunk.slice(0, end + 1) : '';
        return { ok: true, result: { sessionId: s.sid, exists: true, size: s.data.length, offset: off, next: off + data.length, eof: off + data.length >= s.data.length, data, skipped: 0 } };
      }
      if (m.op === 'enginestate') {
        const data = Buffer.from(turns.get(m.args.job) ?? '');
        const off = Math.min(Number(m.args.offset ?? 0), data.length);
        const chunk = data.subarray(off, off + 4096);
        return { ok: true, result: { exists: turns.has(m.args.job), running: false, size: data.length, offset: off, chunk: chunk.toString('base64'), exit: '0', stderr: '' } };
      }
      if (m.op === 'jobstate') return { ok: true, result: { exists: true, running: false, output: '' } };
      if (m.op === 'pane') return { ok: true, result: { exists: true, running: true, text: '' } };
      return { ok: true, result: { ok: true, code: 0, stdout: '', stderr: '' } };
    };
    return {
      id, calls, sessions, turns,
      online: () => open,
      connect: async () => {
        ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${key}` } } as any);
        await new Promise<void>((resolve, reject) => ((ws!.onopen = () => resolve()), (ws!.onerror = () => reject(new Error('ws refused')))));
        open = true;
        ws.onclose = () => (open = false);
        ws.send(JSON.stringify({ t: 'hello', info: { hostname: id, os: 'linux', arch: 'arm64', version: proto ? '0.4.15' : '0.4.14', url: BASE, root: '/home/u/kriya-jobs', stateRoot: '/home/u/.kriya-host/jobs', ...(proto ? { proto } : {}) }, caps: { cpus: 4, jobs: ['claude', 'task'], tmux: true, pty: 'tmux', shell: 'sh', claude: { found: true, path: '/u/claude', login: 'credentials' } } }));
        ws.onmessage = (ev) => {
          const m = JSON.parse(String(ev.data));
          if (m.t !== 'call') return;
          calls.push({ op: m.op, args: m.args });
          ws!.send(JSON.stringify({ t: 'result', id: m.id, ...answer(m) }));
        };
      },
      close: async () => {
        if (!ws) return;
        const w = ws;
        await new Promise<void>((r) => ((w.onclose = () => ((open = false), r())), w.close()));
      },
    };
  }
  const box = fake('box', KEY_BOX, 2);
  box.sessions.set('hwdone01', { sid: S1, data: SESSION_DONE });
  box.sessions.set('hwlive01', { sid: S2, data: SESSION_DONE.split('\n').slice(0, 5).join('\n') + '\n' });
  box.sessions.set('hwother1', { sid: SX, data: user(0, 'another agent’s session') + '\n' });
  const oldbox = fake('oldbox', KEY_OLD, null);
  if (o.fakeBox !== false) await box.connect();
  await oldbox.connect();

  return {
    base: BASE, home: HOME, hostsState: lp, api, verb, box, oldbox, cookie, out: () => out,
    stop: async () => {
      await box.close().catch(() => {});
      await oldbox.close().catch(() => {});
      await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
      spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
      fs.rmSync(ROOT, { recursive: true, force: true });
    },
  };
}
