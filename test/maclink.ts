// A whole Kriya One with a stand-in Mac on the real machine link, for test/osnewapp-mac-link.test.ts (REMOTENATIVE1). The
// Mac joins with a code, has a key, a WebSocket and fetches files by their one-time address, as kriya-host does; what it
// would do with an app (host/macapp.go) is played. Kriya can be started again on the same data.
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { writePng } from '../server/osnewappicon.ts';
import { freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';
import { until as wait } from './machinerig.ts';
import { ownHome } from './ownhome.ts';

const REPO = path.resolve(import.meta.dirname, '..');
export const PNG = writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) });

export async function machine() {
  const root = tmpDir('kriya-maclink-');
  const home = path.join(root, 'agent');
  const port = await freePort(2);
  const base = `http://127.0.0.1:${port}`;
  const socket = `upa-maclink-${port}`;
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.writeFileSync(path.join(home, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'maclink-master', configHash: null, turn: null } } }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(UPA_|LP_|HW_)/.test(k) && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: home, ...ownHome(home), UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: socket, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(root, 'shared'), KRIYA_HOST_DIST: path.join(root, 'dist') });
  let server: ChildProcess;
  let out = '';
  const start = async () => {
    server = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((ok, no) => {
      server.stdout!.on('data', (d) => ((out += d), String(d).includes('upa: http') && ok()));
      server.on('exit', (c) => no(new Error(`server exited ${c}: ${out}`)));
    });
  };
  await start();

  let cookie = '';
  let panel = '';
  /** `near`: as from the computer Kriya runs on. Otherwise as through tailscale serve, from another computer. */
  const ask = (p: string, o: { body?: unknown; panel?: string; near?: boolean; key?: string; page?: boolean } = {}) =>
    new Promise<{ status: number; set: string; body: any; raw: Buffer }>((ok, no) => {
      const headers: Record<string, string> = { 'content-type': 'application/json', ...(cookie && !o.key ? { cookie } : {}), ...(o.key ? { authorization: `Bearer ${o.key}` } : { 'x-upa-panel': o.panel ?? panel }), ...(o.near || o.key ? {} : { host: 'box.example.ts.net', 'x-forwarded-for': '100.64.0.9', 'x-forwarded-proto': 'https' }), ...(o.page ? { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } : {}) };
      const q = http.request(base + p, { method: o.body === undefined ? 'GET' : 'POST', headers }, (r) => {
        const all: Buffer[] = [];
        r.on('data', (d) => all.push(d));
        r.on('end', () => {
          const raw = Buffer.concat(all);
          let body: any = null;
          try {
            body = JSON.parse(raw.toString());
          } catch {}
          ok({ status: r.statusCode!, set: String(r.headers['set-cookie'] ?? ''), body, raw });
        });
      }).on('error', no);
      q.end(o.body === undefined ? undefined : JSON.stringify(o.body));
    });
  const page = async (at = '/') => {
    const t = (await ask(at, { page: true, near: true })).raw.toString().match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1];
    if (!t) throw new Error(`no panel token from ${at}`);
    return t;
  };
  panel = await page('/setup');
  const set = await ask('/api/one/setup/password', { near: true, body: { code: out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '', password: 'kriya mac link password' } });
  if (set.status !== 200) throw new Error(JSON.stringify(set.body));
  cookie = set.set.split(';')[0]!;
  await ask('/api/one/setup/finish', { near: true, body: {} });
  panel = await page();

  const APPS = { v: 1, only: true, shell: true, swift: 'none', minimum: '14.0' };
  async function join(name: string, system: string) {
    const c = await ask('/api/one/machines/join-code', { near: true, body: { label: name, base } });
    const info = { hostname: name, os: system, arch: 'arm64', version: '0.5.15', url: base, root: '/Users/u/kriya-jobs', stateRoot: '/Users/u/.kriya-host/jobs', home: '/Users/u' };
    const j = (await ask('/host/join', { key: 'none', body: { code: c.body.code, name, info } })).body;
    if (!j?.key) throw new Error(JSON.stringify(j));
    const calls: { op: string; args: any }[] = [];
    let ws: WebSocket | null = null;
    const me = {
      id: j.machine.id as string, key: j.key as string, calls,
      /** What it does when it is given an app. */
      app: (async () => ({ ok: true })) as (args: any) => Promise<unknown>,
      close: () => ws?.close(),
      async connect(apps: object | undefined = APPS) {
        ws = new WebSocket(`ws://127.0.0.1:${port}/host/connect`, { headers: { authorization: `Bearer ${me.key}` } } as any);
        const w = ws;
        await new Promise<void>((ok, no) => ((w.onopen = () => ok()), (w.onerror = () => no(new Error('ws refused')))));
        w.onmessage = async (ev) => {
          const q = JSON.parse(String(ev.data));
          if (q.t !== 'call') return;
          calls.push({ op: q.op, args: q.args });
          w.send(JSON.stringify({ t: 'result', id: q.id, ok: true, result: q.op === 'app' ? await me.app(q.args) : { ok: true } }));
        };
        w.send(JSON.stringify({ t: 'hello', info, caps: { jobs: [], ...(apps ? { apps } : {}) } }));
      },
    };
    await me.connect();
    return me;
  }
  let owner: string | null = null;
  const mac = await join('studio', 'darwin');
  const linux = await join('rack', 'linux');

  return {
    root, home, mac, linux, page, ask, log: () => out,
    call: (name: string, body?: unknown, o: { panel?: string; near?: boolean } = {}) => ask(`/api/os/${name}`, { ...o, body }),
    create: (b: object, o: { panel?: string; near?: boolean } = {}) => ask('/api/os/newapp/create', { ...o, body: { kind: 'native', where: 'mac', name: 'Tea Timer', want: 'A tea timer', icon: { glyph: 'star', colour: 'sea', png: `data:image/png;base64,${PNG.toString('base64')}` }, ...b } }),
    here: async (secret: string, key = mac.key) => (await ask('/host/here', { key, body: { secret } })).status,
    /** While Kriya is off: the machine belongs to somebody else (null: to the owner again). */
    ownerOf(id: string, who: string | null) {
      const f = path.join(home, '.one', 'hosts', 'agents', '_launchpad', 'host-machines.json');
      const s = JSON.parse(fs.readFileSync(f, 'utf8'));
      const j = s.machines.find((x: any) => x.id === id);
      owner ??= j.owner;
      j.owner = who ?? owner;
      fs.writeFileSync(f, JSON.stringify(s));
    },
    remove: (id: string) => ask(`/api/one/machines/${id}/remove`, { near: true, body: {} }),
    until: (fn: () => Promise<unknown>) => wait('the Mac', fn),
    /** Kriya ends, `change` happens to its data, Kriya starts again. The page is loaded again too. */
    async again(change: () => void) {
      await killTracked(server);
      change();
      await start();
      panel = await page();
    },
    async stop() {
      mac.close();
      linux.close();
      await killTracked(server);
      spawnSync('tmux', ['-L', socket, 'kill-server']);
    },
  };
}
/** The names in a tar.gz or tar. */
export function namesIn(raw: Buffer): string[] {
  const t = raw[0] === 0x1f ? zlib.gunzipSync(raw) : raw;
  const names: string[] = [];
  for (let i = 0; i + 512 <= t.length && t[i]; ) {
    names.push(t.subarray(i, i + 100).toString().replace(/\0.*$/s, ''));
    i += 512 + Math.ceil(parseInt(t.subarray(i + 124, i + 136).toString(), 8) / 512) * 512;
  }
  return names;
}
