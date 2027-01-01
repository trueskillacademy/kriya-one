import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// Kriya One gap 3 (server/onehosts.ts): a machine joins Kriya One directly with Kriya Host, no launchpad. The real
// Kriya One server (KRIYA_MODE=one, no agents started) runs the launchpad's own hostlink.ts and hostworkers.ts in its
// process. The test walks the setup password, then Settings → Machines (a join code, the install script and binary
// served on the panel port). The real kriya-host binary (host/build.sh; built with Go or Docker when missing, else
// skipped) joins with a throwaway HOME and its own tmux socket, connects outward and reports its caps. Then the master
// (its session token) uses the verbs: list_machines; a task job whose folder is copied there from /shared and back; a
// host worker on the fake claude that asks, gets a message, finishes; one that is stopped; and an "ask me first"
// brief that goes through an approval. Each worker's news lands in the inbox. Last, Remove: the key stops working and
// kriya-host stops.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onehosts-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
const MACHINE_HOME = path.join(ROOT, 'machine-home');
// R14: a second Kriya Host beside the machine's own (KRIYA_HOST_HOME, as `kriya-host join` makes one when the machine
// is joined to another Kriya already): its state is not under ~/.kriya-host.
const MACHINE_BASE = path.join(MACHINE_HOME, '.kriya-host-second');
const DIST = path.join(ROOT, 'dist');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-onehosts-${PORT}`;
const HOST_SOCKET = `kriya-host-test-one-${PORT}`;
const PASSWORD = 'kriya one hosts password';
const MASTER_TOKEN = 'test-master-token-onehosts';
const ARCH = process.arch === 'arm64' ? 'arm64' : 'amd64';
const BIN_NAME = `kriya-host-linux-${ARCH}`;
const FAKE_CLAUDE = path.join(REPO, 'test', 'fixtures', 'fake-claude-host.mjs');

function binary(): string | null {
  if (process.platform !== 'linux') return null;
  const built = path.join(REPO, 'host-dist', BIN_NAME);
  const hostDir = path.join(REPO, 'host');
  const stale = () => fs.readdirSync(hostDir).some((f) => /\.(go|mod)$/.test(f) && fs.statSync(path.join(hostDir, f)).mtimeMs > fs.statSync(built).mtimeMs);
  if (!fs.existsSync(built) || stale()) spawnSync(path.join(REPO, 'host', 'build.sh'), [], { env: { ...process.env, KRIYA_HOST_TARGETS: `linux/${ARCH}` }, stdio: 'ignore', timeout: 300_000 });
  return fs.existsSync(built) ? built : null;
}
const BIN = binary();
const needBin = BIN ? {} : { skip: 'no kriya-host binary (host/build.sh needs Go or Docker)' };

const passOn = (...ks: string[]) => Object.fromEntries(ks.filter((k) => process.env[k]).map((k) => [k, process.env[k]!]));
const machineEnv = () => ({ PATH: process.env.PATH!, HOME: MACHINE_HOME, USER: process.env.USER ?? 'u', LANG: 'C.UTF-8', KRIYA_HOST_TMUX_SOCKET: HOST_SOCKET, KRIYA_HOST_HOME: MACHINE_BASE, ...passOn('XDG_RUNTIME_DIR', 'TMPDIR') });
const kriyaHost = (args: string[]) => spawnSync(BIN!, args, { env: machineEnv(), encoding: 'utf8', timeout: 30_000 });

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let token = '';
let machineProc: ChildProcess | null = null;
let machineOut = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  throw new Error(`timed out: ${what}\n--- server ---\n${out.slice(-3000)}\n--- machine ---\n${machineOut.slice(-1500)}`);
}

function navigate(p: string): Promise<{ status: number; html: string }> {
  return new Promise((resolve, reject) =>
    http
      .get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve({ status: r.statusCode ?? 0, html: s }));
      })
      .on('error', reject),
  );
}
async function api(p: string, body?: unknown, o: { method?: string; panel?: boolean } = {}) {
  const method = o.method ?? (body === undefined ? 'GET' : 'POST');
  const headers: Record<string, string> = { ...(cookie ? { cookie } : {}), ...(o.panel !== false && token ? { 'x-upa-panel': token } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
}
/** A verb as the master calls it (its session token). */
async function verb(name: string, args: Record<string, unknown> = {}) {
  const r = await fetch(`${BASE}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
/** The master's inbox as the store has it on disk. */
const inbox = (): { from: string; text: string }[] => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')).inbox ?? [];
  } catch {
    return [];
  }
};
const inboxHas = (re: RegExp) => until(`inbox ${re}`, () => inbox().find((i) => re.test(i.from)) ?? null, 60_000);

// NAT-NODE22-1: on 15 Dec the Node 22 lane timed out here: the fake claude never started in its pane (the pane showed
// only `bash -l`), and each of the Claude host-worker tests below waited its full 30-60 s, so the file ran past the
// runner's 300 s and said only TIMEOUT. Now the first one says why (the pane, the fake's own log and env, the machine's
// output) within 45 s, and the others fail at once with that reason: a few seconds, one clear cause.
let workersBroken = '';
const needWorkers = () => {
  if (workersBroken) assert.fail(`not run: the first Claude Code host worker never started. ${workersBroken}`);
};
function workerDiagnosis(id: string): string {
  const job = path.join(MACHINE_BASE, 'jobs', id);
  const read = (f: string) => {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch (e) {
      return `(${(e as NodeJS.ErrnoException).code})`;
    }
  };
  const panes = spawnSync('tmux', ['-L', HOST_SOCKET, 'list-panes', '-a', '-F', '#{session_name} pid=#{pane_pid} dead=#{pane_dead} cmd=#{pane_current_command}'], { encoding: 'utf8' }).stdout;
  const screen = spawnSync('tmux', ['-L', HOST_SOCKET, 'capture-pane', '-p', '-t', `upa-hw-${id}`], { encoding: 'utf8' });
  const fakeEnv = read(path.join(job, 'fake-env.json'));
  return [
    `node ${process.version}; host worker ${id}`,
    `--- panes ---\n${panes || '(none)'}`,
    `--- its screen ---\n${(screen.stdout || screen.stderr || '').trim().slice(-1500)}`,
    `--- fake claude: fake.log ---\n${read(path.join(job, 'fake.log')).slice(-800)}`,
    `--- fake claude ran: ${fakeEnv.startsWith('(') ? `no fake-env.json ${fakeEnv}` : 'yes'}`,
    `--- machine ---\n${machineOut.slice(-1500)}`,
  ].join('\n');
}

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER_TOKEN, configHash: null, turn: null } } }));
  fs.mkdirSync(path.join(SHARED, 'host-jobs', 'tj'), { recursive: true });
  fs.writeFileSync(path.join(SHARED, 'host-jobs', 'tj', 'in.txt'), 'from the shared folder\n');
  fs.mkdirSync(DIST, { recursive: true });
  if (BIN) fs.copyFileSync(BIN, path.join(DIST, BIN_NAME));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    UPA_HOME: HOME, ...ownHome(HOME),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: SOCKET,
    UPA_SHARED_DIR: SHARED,
    KRIYA_HOST_DIST: DIST,
    LP_STALE_BUSY_MS: '1000',
    LP_READY_WAIT_MS: '6000',
    UPA_PROMPT_LOST_MS: '2000',
    HOSTS_STALE_BUSY_MS: '6000',
    LP_HOST_MIN_FREE_MB: '100000000',
  };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_BUSINESS_BRAND_DIR', 'UPA_AGENT_NAME', 'UPA_LAUNCHPAD_URL', 'UPA_HOST_WORKERS', 'LP_ROOT', 'KRIYA_DATA', 'LP_SHARED_DIR', 'LP_CLUSTER_JSON']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  token = (await navigate('/setup')).html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code, password: PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
});

after(async () => {
  machineProc?.kill();
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', HOST_SOCKET, 'kill-server']);
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

describe('Kriya One: machines with Kriya Host', () => {
  test('on in mode=one: state under .one/hosts (0700), the agent and its one owner', () => {
    assert.match(out, /Kriya Host machines on \(0 joined/);
    const dir = path.join(HOME, '.one', 'hosts');
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    const agent = JSON.parse(fs.readFileSync(path.join(dir, 'agents', 'one', 'agent.json'), 'utf8'));
    assert.equal(agent.hostWorkers, true);
    assert.equal(agent.owner, 'u_one_owner');
  });

  test('Settings → Machines: empty, a join code with the commands; changes need the panel token', async () => {
    const v = await api('/api/one/machines');
    assert.equal(v.status, 200);
    assert.deepEqual(v.body.machines, []);
    assert.deepEqual(v.body.settings, { ask: false, autoAllow: false, maxHostWorkers: 0, lowMemoryGuard: false, autoUpdateHost: true });
    assert.deepEqual(v.body.built, BIN ? [BIN_NAME] : []);
    assert.equal((await api('/api/one/machines/join-code', { label: 'probe' }, { panel: false })).status, 403);
    const anon = await fetch(`${BASE}/api/one/machines`);
    assert.equal(anon.status, 401);
    const c = await api('/api/one/machines/join-code', { label: 'probe', base: 'http://10.0.0.20:8810' });
    assert.equal(c.status, 201);
    assert.match(c.body.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    assert.equal(c.body.sh, `curl -fsSL http://10.0.0.20:8810/host/install.sh | sh -s -- --join ${c.body.code}`);
    assert.equal(c.body.join, `kriya-host join --url http://10.0.0.20:8810 --code ${c.body.code}`);
    assert.equal(c.body.npx, `npx -y https://getkriya.in/kriya-host.tgz join http://10.0.0.20:8810 ${c.body.code}`);
    assert.equal((await api('/api/one/machines/join-code', { base: 'javascript:alert(1)' })).status, 400);
    assert.equal((await api('/api/one/machines')).body.codes.length, 1);
  });

  test('the machines’ own routes on the panel port, no cookie: install script, binary, join refused for a bad code', async () => {
    const sh = await fetch(`${BASE}/host/install.sh`);
    assert.equal(sh.status, 200);
    const text = await sh.text();
    assert.ok(text.includes(`${BASE}`) || text.includes(`127.0.0.1:${PORT}`), 'the script names this Kriya One');
    assert.equal((await fetch(`${BASE}/host/bin/kriya-host-plan9-amd64`)).status, 404);
    if (BIN) assert.equal((await fetch(`${BASE}/host/bin/${BIN_NAME}`, { method: 'HEAD' })).status, 200);
    const bad = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'AAAA-BBBB-CCCC' }) });
    assert.equal(bad.status, 403);
    // The worker MCP endpoint wants a worker's token.
    assert.equal((await fetch(`${BASE}/hw/mcp`, { method: 'POST', body: '{}' })).status, 401);
    // Not on the canvas origin.
    assert.equal((await fetch(`http://127.0.0.1:${PORT + 1}/host/install.sh`)).status, 404);
  });

  test('kriya-host joins and connects; list_machines shows what it can do', needBin, async () => {
    const c = await api('/api/one/machines/join-code', { label: 'Test box', base: BASE });
    const r = kriyaHost(['join', '--url', BASE, '--code', c.body.code, '--name', 'testbox', '--root', path.join(MACHINE_HOME, 'jobs'), '--claude', FAKE_CLAUDE, '--no-start']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Joined .* as "testbox"/);
    machineProc = spawn(BIN!, ['run'], { env: machineEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    machineProc.stderr!.on('data', (d) => (machineOut += d));
    const m = await until('the machine online', async () => (await api('/api/one/machines')).body.machines.find((x: any) => x.id === 'testbox' && x.online && x.caps));
    assert.equal(m.label, 'Test box');
    assert.equal(m.info.root, path.join(MACHINE_HOME, 'jobs'));
    assert.deepEqual(m.caps.claude, { path: FAKE_CLAUDE, found: true, login: 'launcher' });
    const l = await verb('list_machines');
    assert.equal(l.status, 200, JSON.stringify(l.body));
    const lm = l.body.find((x: any) => x.id === 'testbox');
    assert.equal(lm.online, true);
    assert.equal(lm.share, 'joined');
    assert.ok(lm.jobs.includes('task'), JSON.stringify(lm));
  });

  test('a task job: the folder copied there from /shared, the script run, copied back, the news in the inbox', needBin, async () => {
    const r = await verb('spawn_host_worker', { kind: 'task', name: 'tj', script: 'cat in.txt > out.txt; echo task ran here; uname -s >> out.txt' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.machine, 'testbox', 'the one joined machine is the default target');
    assert.equal(r.body.kind, 'task');
    assert.equal(r.body.sharedFolder, path.join(SHARED, 'host-jobs', 'tj').replace(SHARED, '/shared'));
    const item = await inboxHas(/host worker "tj" .* finished: done/);
    assert.match(item.text, /task ran here/);
    assert.match(item.text, /copied back/);
    const back = fs.readFileSync(path.join(SHARED, 'host-jobs', 'tj', 'out.txt'), 'utf8');
    assert.match(back, /from the shared folder/);
    assert.match(back, /Linux/);
    // It ran on the machine, under its root.
    assert.ok(fs.existsSync(path.join(MACHINE_HOME, 'jobs', 'host-jobs', 'tj', 'out.txt')));
  });

  test('HY1: the machine tells what is left over; today’s job is kept, only the user on the page can ask', needBin, async () => {
    const id = (await api('/api/one/machines')).body.machines[0].id;
    const folder = path.join(MACHINE_HOME, 'jobs', 'host-jobs', 'tj');
    const l = await api(`/api/one/machines/${id}/leftovers`, { action: 'list' });
    assert.equal(l.status, 200, JSON.stringify(l.body));
    const k = l.body.kept.find((x: any) => x.path === folder);
    // Kriya made it and it was copied back whole: only its age keeps it.
    assert.match(k?.why ?? '', /used less than a day ago/, JSON.stringify(l.body));
    assert.deepEqual(l.body.items, []);
    const r = await api(`/api/one/machines/${id}/leftovers`, { action: 'remove', list: l.body.list, items: [k.id] });
    assert.equal(r.status, 409);
    // The master's own token, without the page.
    const m = await fetch(`${BASE}/api/one/machines/${id}/leftovers`, { method: 'POST', headers: { authorization: `Bearer ${MASTER_TOKEN}`, 'content-type': 'application/json' }, body: '{"action":"list"}' });
    assert.ok(m.status >= 400, String(m.status));
    assert.ok(fs.existsSync(path.join(folder, 'out.txt')));
  });

  test('a Claude Code host worker: asks, gets the master’s answer, finishes; get with its screen', needBin, async () => {
    const r = await verb('spawn_host_worker', { name: 'asker', task: 'scenario:ask', model: 'haiku', effort: 'low' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.host_worker_id;
    assert.match(id, /^hw[0-9a-z]{6}$/);
    const ask = await until('the fake claude asks', () => inbox().find((i) => /host worker "asker" .* asks/.test(i.from)) ?? null, 45_000).catch((e) => {
      workersBroken = workerDiagnosis(id);
      throw new Error(`${workersBroken}\n${(e as Error).message}`);
    });
    assert.match(ask.text, /Which port/);
    const g = await verb('get_host_worker', { host_worker_id: id, screen: true });
    assert.equal(g.body.awaitingAnswer, true);
    assert.equal(g.body.machine, 'testbox');
    assert.equal(typeof g.body.screen, 'string');
    const m = await verb('message_host_worker', { host_worker_id: id, text: 'port 9123' });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    const done = await inboxHas(/host worker "asker" .* finished: done/);
    assert.match(done.text, /answer was: port 9123/);
    const list = await verb('list_host_workers');
    assert.ok(list.body.some((w: any) => w.id === id && w.status === 'done'));
    // The fake claude got the brief for a joined machine of Kriya One, with Kriya One's address to report to.
    const env = JSON.parse(fs.readFileSync(path.join(MACHINE_BASE, 'jobs', id, 'fake-env.json'), 'utf8'));
    const mcp = JSON.parse(fs.readFileSync(env.argv[env.argv.indexOf('--mcp-config') + 1], 'utf8'));
    assert.equal(mcp.mcpServers.upa.url, `${BASE}/hw/mcp`);
    await verb('stop_host_worker', { host_worker_id: id });
  });

  test('R12–R14: finish, then the turn goes on: working until it ends, a message typed in, one report, the late file copied back; a message resumes it', needBin, async () => {
    needWorkers();
    const r = await verb('spawn_host_worker', { name: 'late', task: 'scenario:finishlate', model: 'haiku', effort: 'low' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.host_worker_id;
    const reports = () => inbox().filter((i) => /host worker "late" .* finished:/.test(i.from));
    // R12: it called finish, but its turn goes on: still working, nothing reported yet.
    const g = await until('finish called', async () => {
      const v = (await verb('get_host_worker', { host_worker_id: id })).body;
      return v.result ? v : null;
    });
    assert.equal(g.status, 'working', 'working until the turn ends, not done at finish');
    assert.equal(reports().length, 0, 'no report before the turn ends');
    // R13: a message meanwhile is typed into the running turn (not queued for a turn that never comes).
    const m = await verb('message_host_worker', { host_worker_id: id, text: 'mid' });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    assert.equal(m.body.delivery, 'typed-in', JSON.stringify(m.body));
    fs.writeFileSync(path.join(MACHINE_BASE, 'jobs', id, 'go'), '');
    // R14: the turn's end is seen (the Stop hook of a second Kriya Host), so the report arrives: exactly one, the last.
    const done = await inboxHas(/host worker "late" .* finished: done/);
    assert.match(done.text, /answer was: mid/);
    assert.match(done.text, /copied back/);
    // R12: copied back at the turn's end: with the file written after finish.
    assert.equal(fs.readFileSync(path.join(SHARED, 'host-jobs', 'late', 'late.txt'), 'utf8'), 'written after finish\n');
    assert.equal((await verb('get_host_worker', { host_worker_id: id })).body.status, 'done');
    await sleep(3000);
    assert.equal(reports().length, 1, JSON.stringify(reports()));
    // R13: a message to the finished worker resumes it, and it reports again.
    const again = await verb('message_host_worker', { host_worker_id: id, text: 'again' });
    assert.equal(again.body.delivery, 'resumed', JSON.stringify(again.body));
    await until('a second report', () => reports().length === 2 || null);
    assert.match(reports()[1]!.text, /answer was: again/);
    assert.equal((await verb('get_host_worker', { host_worker_id: id })).body.status, 'done');
  });

  test('COMPACT-STUCK1: a prompt the session lost is sent again; stopped with a message it never got, it is resumed with it', needBin, async () => {
    needWorkers();
    const r = await verb('spawn_host_worker', { name: 'lossy', task: 'scenario:ask loses:1', model: 'haiku', effort: 'low' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.host_worker_id;
    const log = () => fs.readFileSync(path.join(MACHINE_BASE, 'jobs', id, 'fake.log'), 'utf8');
    await inboxHas(/host worker "lossy" .* asks/);
    assert.equal(log().match(/^lost: /gm)?.length, 1, log());

    // Every prompt is lost from here on: the message is not in the session when the worker is stopped.
    const lose = path.join(MACHINE_BASE, 'jobs', id, 'lose');
    fs.writeFileSync(lose, '');
    await verb('message_host_worker', { host_worker_id: id, text: 'port 9123' });
    await until('the message is lost', () => /lost: .*port 9123/.test(log()));
    const s = await verb('stop_host_worker', { host_worker_id: id });
    assert.equal(s.body.queued, 1, JSON.stringify(s.body));
    fs.rmSync(lose);
    const m = await verb('message_host_worker', { host_worker_id: id, text: 'go on' });
    assert.equal(m.body.delivery, 'resumed', JSON.stringify(m.body));
    const done = await inboxHas(/host worker "lossy" .* finished: done/);
    assert.match(done.text, /answer was: .*go on/);
    assert.match(log(), /prompt: \[master\] port 9123/);
    await verb('stop_host_worker', { host_worker_id: id });
  });

  test('UI5: a turn whose Stop hook never fires is over once its screen is quiet: the worker gets its reminder', needBin, async () => {
    needWorkers();
    const r = await verb('spawn_host_worker', { name: 'nohook', task: 'scenario:nohook', model: 'haiku', effort: 'low' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.host_worker_id;
    const log = path.join(MACHINE_BASE, 'jobs', id, 'fake.log');
    await until('the reminder', () => fs.existsSync(log) && (fs.readFileSync(log, 'utf8').match(/^prompt: /gm)?.length ?? 0) >= 2, 45_000);
    await verb('stop_host_worker', { host_worker_id: id });
  });

  // 0.4.14: a message to a busy host worker (5 Dec, hotfix-04121): between the launchpad's turns the session was
  // working on its own (Claude Code starts a turn by itself when a background task it started ends); the message was
  // queued, its turn waited for a ready screen for 90 s and reported "stalled: session not ready (working)" while the
  // worker went on. Now it waits, quietly, while the session works, and the message goes in when its turn ends.
  test('a message to a busy host worker waits for its turn to end: no false "stalled", its answer arrives', needBin, async () => {
    needWorkers();
    const r = await verb('spawn_host_worker', { name: 'busy', task: 'scenario:selfwake', model: 'haiku', effort: 'low' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.host_worker_id;
    const dir = path.join(MACHINE_BASE, 'jobs', id);
    await inboxHas(/host worker "busy" .* asks/);
    // It works on its own now (the fake's background turn, until `go`).
    await until('busy on its own', async () => /Background build/.test((await verb('get_host_worker', { host_worker_id: id, screen: true })).body.screen ?? '') || null);
    const m = await verb('message_host_worker', { host_worker_id: id, text: 'main' });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    // Longer than the ready wait (LP_READY_WAIT_MS: 6 s in this test, 90 s for real).
    const stalled = () => inbox().filter((i) => /host worker "busy" .* stalled/.test(i.from));
    const end = Date.now() + 12_000;
    while (Date.now() < end) {
      assert.deepEqual(stalled(), [], 'no stalled alert while it works');
      await sleep(500);
    }
    assert.notEqual((await verb('get_host_worker', { host_worker_id: id })).body.status, 'stalled');
    // The master is told it waits for the turn that is running (not "now").
    assert.equal(m.body.delivery, 'next-turn', JSON.stringify(m.body));
    fs.writeFileSync(path.join(dir, 'go'), '');
    const done = await inboxHas(/host worker "busy" .* finished: done/);
    assert.match(done.text, /answer was: main/);
    assert.deepEqual(stalled(), []);
  });

  // 0.4.14: no fixed cap on host workers (it was 6 per agent). Settings → Machines, "Most host workers at once": 0 = no
  // limit, the default (and after an upgrade); over a cap the user set, a new one waits in a queue, never refused; task
  // jobs never count. The low-memory guard (off by default) queues too.
  test('settings: "Most host workers at once" 0 (no limit) and the low-memory guard off, by default', needBin, async () => {
    const l = await verb('settings_list', { category: 'devices' });
    const v = Object.fromEntries(l.body.settings.map((x: any) => [x.key, x]));
    assert.equal(v['machines.maxHostWorkers'].value, 0);
    assert.equal(v['machines.maxHostWorkers'].approval, 'none');
    assert.equal(v['machines.lowMemoryGuard'].value, false);
    assert.equal(v['machines.lowMemoryGuard'].approval, 'none');
    let st = (await api('/api/one/machines')).body.settings;
    assert.equal(st.maxHostWorkers, 0);
    assert.equal(st.lowMemoryGuard, false);
    // An upgrade from 0.4.13: its settings.json has only ask and autoAllow; it reads as no limit, the guard off, and
    // (KH1) Kriya Host kept up to date automatically.
    const file = path.join(HOME, '.one', 'hosts', 'settings.json');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    fs.writeFileSync(file, JSON.stringify({ ask: false, autoAllow: false }));
    st = (await api('/api/one/machines')).body.settings;
    assert.deepEqual(st, { ask: false, autoAllow: false, maxHostWorkers: 0, lowMemoryGuard: false, autoUpdateHost: true });
    if (before !== null) fs.writeFileSync(file, before);
    // A bad value is refused with a plain message; nothing changes.
    const bad = await api('/api/one/machines/settings', { maxHostWorkers: 2.5 });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /whole number from 0 \(no limit\)/);
    assert.ok(!fs.readFileSync(path.join(REPO, 'server', 'hosts', 'hostworkers.ts'), 'utf8').includes('MAX_ACTIVE_PER_AGENT'), 'the fixed cap is gone');
  });

  test('no limit: more than 6 host workers run at once', needBin, async () => {
    needWorkers();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await verb('spawn_host_worker', { name: `many${i}`, task: 'scenario:slow', model: 'haiku', effort: 'low' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.notEqual(r.body.status, 'queued', JSON.stringify(r.body));
      ids.push(r.body.host_worker_id);
    }
    for (const id of ids) await until(`${id} works`, async () => (await verb('get_host_worker', { host_worker_id: id })).body.progress?.length > 0, 60_000);
    for (const id of ids) await verb('stop_host_worker', { host_worker_id: id });
  });

  test('a cap the user set: the next one waits in the queue with a clear message, starts when one ends; task jobs never count', needBin, async () => {
    needWorkers();
    const c = await verb('settings_change', { key: 'machines.maxHostWorkers', value: 1, reason: 'test' });
    assert.equal(c.body.applied, true, JSON.stringify(c.body));
    const a = await verb('spawn_host_worker', { name: 'capA', task: 'scenario:slow', model: 'haiku', effort: 'low' });
    const aid = a.body.host_worker_id;
    await until('A works', async () => (await verb('get_host_worker', { host_worker_id: aid })).body.progress?.length > 0);
    const b = await verb('spawn_host_worker', { name: 'capB', task: 'scenario:finish', model: 'haiku', effort: 'low' });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.status, 'queued', JSON.stringify(b.body));
    assert.match(b.body.note, /waits.*1 host worker.*at once.*Settings → Machines.*starts when one ends/i);
    const bid = b.body.host_worker_id;
    const gb = (await verb('get_host_worker', { host_worker_id: bid })).body;
    assert.equal(gb.status, 'queued');
    assert.match(gb.queuedBecause, /at once/);
    // A task job at the cap: not counted, it runs.
    const t = await verb('spawn_host_worker', { kind: 'task', name: 'captask', script: 'echo task at the cap > out.txt' });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.notEqual(t.body.status, 'queued');
    await inboxHas(/host worker "captask" .* finished: done/);
    assert.equal((await verb('get_host_worker', { host_worker_id: bid })).body.status, 'queued', 'still waiting');
    // A ends: B starts and finishes.
    await verb('stop_host_worker', { host_worker_id: aid });
    await inboxHas(/host worker "capB" .* finished: done/);
    // Back to no limit.
    assert.equal((await verb('settings_change', { key: 'machines.maxHostWorkers', value: 0, reason: 'test' })).body.applied, true);
    assert.equal((await verb('settings_change', { key: 'machines.maxHostWorkers', value: -1, reason: 'test' })).body.ok, false);
  });

  test('the low-memory guard (on): a new host worker waits while the machine is low on memory, never refused; off again, it starts', needBin, async () => {
    needWorkers();
    // LP_HOST_MIN_FREE_MB in this server's env is far above any machine's free memory.
    assert.equal((await verb('settings_change', { key: 'machines.lowMemoryGuard', value: true, reason: 'test' })).body.applied, true);
    const r = await verb('spawn_host_worker', { name: 'memq', task: 'scenario:finish', model: 'haiku', effort: 'low' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'queued', JSON.stringify(r.body));
    assert.match(r.body.note, /free memory/i);
    // A task job is not held by it either.
    const t = await verb('spawn_host_worker', { kind: 'task', name: 'memtask', script: 'echo ok > out.txt' });
    assert.notEqual(t.body.status, 'queued');
    await inboxHas(/host worker "memtask" .* finished: done/);
    assert.equal((await api('/api/one/machines/settings', { lowMemoryGuard: false })).body.lowMemoryGuard, false);
    await inboxHas(/host worker "memq" .* finished: done/);
  });

  test('stop: a running host worker ends; the panel’s Workers view lists host workers', needBin, async () => {
    needWorkers();
    const r = await verb('spawn_host_worker', { name: 'slowpoke', task: 'scenario:slow', model: 'haiku', effort: 'low' });
    const id = r.body.host_worker_id;
    await until('it works', async () => (await verb('get_host_worker', { host_worker_id: id })).body.progress?.length > 0);
    // R7b: while it works, the panel's list has it as running, with the machine's name (the header chip counts it).
    const running = (await api('/api/state')).body.hostWorkers.workers.find((w: any) => w.id === id);
    assert.ok(running, 'the running host worker is in the panel state');
    assert.ok(['starting', 'working', 'idle'].includes(running.status), running.status);
    assert.equal(running.machine, 'testbox');
    assert.equal(running.machineLabel, 'Test box');
    const s = await verb('stop_host_worker', { host_worker_id: id });
    assert.equal(s.body.status, 'stopped');
    const st = await api('/api/state');
    assert.ok(st.body.hostWorkers.workers.some((w: any) => w.id === id && w.status === 'stopped'), JSON.stringify(st.body.hostWorkers));
    assert.equal(st.body.hostWorkers.note, null);
    const has = spawnSync('tmux', ['-L', HOST_SOCKET, 'has-session', '-t', `=upa-hw-${id}`]);
    assert.notEqual(has.status, 0, 'its tmux session is gone');
  });

  test('"Ask me before each host worker": an approval, then exactly the approved brief runs', needBin, async () => {
    needWorkers();
    assert.deepEqual((await api('/api/one/machines/settings', { ask: true })).body, { ask: true, autoAllow: false, maxHostWorkers: 0, lowMemoryGuard: false, autoUpdateHost: true });
    const r = await verb('spawn_host_worker', { name: 'approved', task: 'scenario:finish', model: 'haiku', effort: 'low' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.approval_id, JSON.stringify(r.body));
    assert.match(r.body.why ?? '', /asks the user before each host worker/);
    const early = await verb('spawn_host_worker', { approval_id: r.body.approval_id });
    assert.notEqual(early.status, 200);
    assert.match(early.body.error, /still pending/);
    const d = await api(`/api/approvals/${r.body.approval_id}`, { decision: 'approve' });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    const s = await verb('spawn_host_worker', { approval_id: r.body.approval_id });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.approved, true);
    await inboxHas(/host worker "approved" .* finished: done/);
    const again = await verb('spawn_host_worker', { approval_id: r.body.approval_id });
    assert.match(again.body.error, /already used/);
    // A guard rail lifted: always asks (autoAllow off), even with ask off.
    await api('/api/one/machines/settings', { ask: false });
    const lifted = await verb('spawn_host_worker', { name: 'lifted', task: 'scenario:finish', model: 'haiku', effort: 'low', allow: ['delete-outside-folder'] });
    assert.ok(lifted.body.approval_id, JSON.stringify(lifted.body));
  });

  test('Remove: the key stops working, kriya-host stops, the machine is gone', needBin, async () => {
    const r = await api('/api/one/machines/testbox/remove', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await until('kriya-host exits', () => machineProc!.exitCode !== null || null, 20_000);
    assert.match(machineOut, /revoked/);
    assert.deepEqual((await api('/api/one/machines')).body.machines, []);
    const l = await verb('list_machines');
    assert.deepEqual(l.body, []);
    const s = await verb('spawn_host_worker', { name: 'after', task: 'x', model: 'haiku', effort: 'low' });
    assert.match(s.body.error, /no machine is joined/);
  });
});
