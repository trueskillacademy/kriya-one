import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, spawnTracked, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// A Kriya One (KRIYA_MODE=one, no agents, a password set) with machines joined over the real /host/connect WebSocket,
// and Chromium signed in to it: for the browser tests of Settings → Machines and → Disk.

const REPO = path.resolve(import.meta.dirname, '..');
export const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
export type Fake = { id: string; calls: { op: string; args: any }[]; hello: (version: string) => void; close: () => void };

export async function rig(o: { env?: Record<string, string> } = {}) {
  const root = tmpDir('kriya-mrig-');
  const home = path.join(root, 'agent');
  const port = await freePort(2);
  const base = `http://127.0.0.1:${port}`;
  const socket = `upa-mrig-${port}`;
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.writeFileSync(path.join(home, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'mrig-master', configHash: null, turn: null } } }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(UPA_|LP_|HW_)/.test(k) && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: home, ...ownHome(home), UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: socket, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(root, 'shared'), KRIYA_HOST_DIST: path.join(root, 'dist'), ...o.env });
  let out = '';
  const server: ChildProcess = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  let cookie = '';
  let panel = '';
  const api = async (p: string, body?: unknown) => {
    const r = await fetch(base + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, 'x-upa-panel': panel, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
  };
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${base}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  panel = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code: out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '', password: 'kriya machine rig password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);

  /** A joined machine speaking kriya-host's protocol. `answer`: what a call returns there. */
  const join = async (name: string, m: { version?: string; os?: string; caps?: Record<string, unknown>; answer?: (op: string, args: any) => unknown } = {}): Promise<Fake> => {
    const c = await api('/api/one/machines/join-code', { label: name, base });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    let info = { hostname: name, os: m.os ?? 'linux', arch: 'arm64', version: m.version ?? '0.5.11', url: base, root: '/home/u/kriya-jobs', stateRoot: '/home/u/.kriya-host/jobs', home: '/home/u' };
    const jr = await fetch(`${base}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info }) });
    const j = (await jr.json()) as any;
    assert.equal(jr.status, 200, JSON.stringify(j));
    const ws = new WebSocket(`ws://127.0.0.1:${port}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
    await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
    const calls: Fake['calls'] = [];
    const caps = { cpus: 8, jobs: ['claude', 'task'], tmux: true, engines: [{ id: 'claude', found: true, version: '2.1.322', signedIn: true }], ...m.caps };
    ws.onmessage = async (ev) => {
      const q = JSON.parse(String(ev.data));
      if (q.t !== 'call') return;
      calls.push({ op: q.op, args: q.args });
      try {
        ws.send(JSON.stringify({ t: 'result', id: q.id, ok: true, result: (await m.answer?.(q.op, q.args)) ?? { ok: true } }));
      } catch (e) {
        ws.send(JSON.stringify({ t: 'result', id: q.id, ok: false, error: (e as Error).message }));
      }
    };
    const hello = (version: string) => {
      info = { ...info, version };
      ws.send(JSON.stringify({ t: 'hello', info, caps }));
    };
    hello(info.version);
    return { id: j.machine.id, calls, hello, close: () => ws.close() };
  };

  const { chromium } = await import('playwright-core');
  const browser: Browser = await chromium.launch({ executablePath: CHROME });
  const errors: string[] = [];
  const open = async (o2: { dark?: boolean; phone?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> => {
    const ctx = await browser.newContext({ viewport: o2.phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, colorScheme: o2.dark ? 'dark' : 'light' });
    const i = cookie.indexOf('=');
    await ctx.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: base }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    return { ctx, page };
  };
  const stop = async () => {
    await browser.close().catch(() => {});
    if (server.exitCode === null) await new Promise<void>((res) => (server.once('exit', () => res()), server.kill()));
    spawnSync('tmux', ['-L', socket, 'kill-server']);
  };
  return { root, home, base, api, join, open, errors, stop, log: () => out };
}

export async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}

/** A picture for the person who reviews (KRIYA_SHOTS=<folder>), once the opening movements are over. */
export async function shot(page: Page, name: string) {
  if (!process.env.KRIYA_SHOTS) return;
  await page.evaluate(() => Promise.race([new Promise((r) => setTimeout(r, 1500)), Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))]));
  await page.screenshot({ path: path.join(process.env.KRIYA_SHOTS, name) });
}
