// NAT-FV1 Layer 3: stateful model-based testing. Random action chains, one command per action of the Quint specs,
// run against the real code, with the specs' invariants (same names) checked after every step. fast-check shrinks a
// failure to the shortest chain that still fails.
//
// 1. specs/authTheme.qnt (module `fixed`) against a real Kriya Native server (pending first run) and the page's real
//    code: web/kit/theme.js, web/themeprefs.js and web/one/core.js run here in a minimal page (globals below), with
//    shell.js's save callback and state.js's load() as written there (checked to be unchanged). Navigations
//    (location.href, the server's 303s) are followed and counted.
//      clickThemeDark  → ClickTheme(mode)          TSKit.setMode: the ◐ flip / Settings → Appearance
//      restartApp      → Reload                    a user reload of /setup (the app window opening again)
//      claimBegin/End  → ClaimPassword, ConcurrentClaims   setup.js passwordSetup's api('/api/one/setup/password')
//      gatedAnswers    → GatedCall(route)          a pending page calling a signed-in route (state.js setMode …)
//      serverAnswers, followRedirect               the settle loop (answers, navigations, 303s)
//    Invariants: NoRedirectLoop, No401WhilePending, NoUnauthedWriteWhilePending, SavedMirrorTruthful,
//    OnlyOnePasswordSet, and the model's password state = the server's.
// 2. specs/nativeUpdater.qnt (module `fixed`) against the real server/nativeupdater.ts on a temporary instance folder,
//    the real single-instance lock (server/instancelock.ts) and the real launcher (deploy/one/kriya-native.sh recover):
//      apply/finishSwap → stageAndApply · crash (mid-swap: an injected SimulatedCrash after the first rename)
//      launcherRestore → kriya-native.sh recover · boot / duplicateLaunch → bootAfterLock (what main.ts runs)
//      confirmHealthy / soakFails → confirmAfterSoak (probe up / down) · badBuildDies
//    Invariants: AlwaysBootable, NeverKeepBadBuild, NeverRollBackGoodBuild, NoLostBuild, and the model's app / .prev /
//    status / attempts = what is on disk.
// Runs: KRIYA_MBT_AUTH_RUNS (default 100) and KRIYA_MBT_UPDATER_RUNS (default 300); KRIYA_MBT_SEED to replay.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import fc from 'fast-check';
import { tmpDir } from './harness.ts';
import { appVersion, makeAppTree, REPO, startNative, type NativeServer } from './formal-helpers.ts';
import * as updater from '../server/nativeupdater.ts';
import { acquireInstanceLock } from '../server/instancelock.ts';

const SEED = process.env.KRIYA_MBT_SEED ? Number(process.env.KRIYA_MBT_SEED) : undefined;
const AUTH_RUNS = Number(process.env.KRIYA_MBT_AUTH_RUNS || 100);
const UPDATER_RUNS = Number(process.env.KRIYA_MBT_UPDATER_RUNS || 300);
const realFetch = globalThis.fetch;
/** How often each spec action ran against the real code (a chain skips a command whose precondition is false). */
const ran = new Map<string, number>();
const count = (name: string) => ran.set(name, (ran.get(name) ?? 0) + 1);
const coverage = (names: string[]) => names.map((n) => `${n}×${ran.get(n) ?? 0}`).join(' ');
const src = (f: string) => fs.readFileSync(path.join(REPO, f), 'utf8');

// ================================================================ 1. auth + setup + theme

// The two lines of the page this harness re-creates (it can't import shell.js / state.js: they build the whole page).
const SHELL_SAVE = "keepTheme((theme) => (S ? api('/api/one/appearance', { theme }) : Promise.resolve()));";
const STATE_LOAD = 'if (st.pending) return (S = null);';

class Store {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}
class Meta {
  removed = false;
  name: string;
  content: string;
  constructor(name: string, content: string) {
    this.name = name;
    this.content = content;
  }
  getAttribute(k: string) {
    return k === 'content' ? this.content : null;
  }
  setAttribute(k: string, v: string) {
    if (k === 'content') this.content = String(v);
  }
  remove() {
    this.removed = true;
  }
}

/** GET with the exact headers given (a browser navigation's). */
function navGet(url: URL, headers: Record<string, string>): Promise<{ status: number; location: string | null; setCookie: string[]; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, location: (res.headers.location as string) ?? null, setCookie: (res.headers['set-cookie'] as string[]) ?? [], body }));
    });
    req.on('error', reject);
    req.end();
  });
}

type Req = { method: string; path: string; status: number; code?: string; pendingAtSend: boolean };

/** A browser (its cookie jar and localStorage) with one tab on the Kriya One server, running the page's real code. */
class Browser {
  cookies = new Map<string, string>();
  local = new Store();
  session = new Store();
  gen = 0;
  page: 'setup' | 'login' | 'other' = 'other';
  meta: Meta | null = null;
  S: unknown = null;
  inflight = 0;
  navTo: string | null = null;
  autoNavs = 0;
  maxAutoNavs = 0;
  reqs: Req[] = [];
  api!: (p: string, body?: unknown, method?: string) => Promise<any>;
  base: string;
  pendingNow: () => boolean;
  constructor(base: string, pendingNow: () => boolean) {
    this.base = base;
    this.pendingNow = pendingNow;
  }

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  keepCookies(res: Response) {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      this.cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
  }
  /** fetch for the page of generation `gen`: a page that was navigated away from never hears back (it is gone). */
  pageFetch(gen: number) {
    return async (input: string, init: RequestInit = {}) => {
      if (gen !== this.gen) return new Promise<Response>(() => {});
      const url = new URL(input, this.base);
      const method = (init.method ?? 'GET').toUpperCase();
      const pendingAtSend = this.pendingNow();
      this.inflight++;
      try {
        const res = await realFetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: this.cookieHeader() }, redirect: 'manual' });
        this.keepCookies(res);
        const body = await res.text();
        let code: string | undefined;
        try {
          code = JSON.parse(body).code;
        } catch {}
        this.reqs.push({ method, path: url.pathname, status: res.status, code, pendingAtSend });
        if (gen !== this.gen) return new Promise<Response>(() => {});
        return new Response(body, { status: res.status, headers: res.headers });
      } finally {
        this.inflight--;
      }
    };
  }

  /** A real navigation to `p` (the server's 303s followed, each counted when `auto`); /setup loads the page. */
  async navigate(p: string, auto: boolean) {
    this.gen++;
    this.S = null;
    let url = p;
    for (let hops = 0; hops < 10; hops++) {
      // node:http, not fetch: fetch drops the Sec-Fetch-* headers a real navigation carries (the panel token needs them).
      const res = await navGet(new URL(url, this.base), { cookie: this.cookieHeader(), 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' });
      for (const c of res.setCookie) {
        const [kv] = c.split(';');
        const i = kv.indexOf('=');
        this.cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
      }
      if (res.status === 401) this.reqs.push({ method: 'GET', path: new URL(url, this.base).pathname, status: 401, pendingAtSend: this.pendingNow() });
      if (res.status >= 300 && res.status < 400 && res.location) {
        url = res.location;
        if (auto) this.bump();
        continue;
      }
      const html = res.body;
      const pathname = new URL(url, this.base).pathname;
      if (pathname === '/setup' && res.status === 200) return this.loadSetup(html);
      this.page = pathname === '/login' ? 'login' : 'other';
      return;
    }
    throw new Error(`more than 10 redirects from ${p}`);
  }
  /** This page's panel token (core.js read and removed the meta: it is kept here for raw requests). */
  token() {
    return this.panelToken;
  }
  panelToken = '';
  bump() {
    this.autoNavs++;
    this.maxAutoNavs = Math.max(this.maxAutoNavs, this.autoNavs);
  }

  /** The page's head and modules, in the browser's order: theme.js, core.js, shell.js's keepTheme, one.js's load(). */
  async loadSetup(html: string) {
    const gen = this.gen;
    const saved = html.match(/<meta name="ts-theme-saved" content="([^"]*)">/);
    const panel = html.match(/<meta name="upa-panel" content="([^"]*)">/);
    this.meta = saved ? new Meta('ts-theme-saved', saved[1]) : null;
    const metas: Record<string, Meta | null> = { 'ts-theme-saved': this.meta, 'upa-panel': panel ? new Meta('upa-panel', panel[1]) : null };
    this.panelToken = panel?.[1] ?? '';
    const target = new EventTarget();
    const self = this;
    const g = globalThis as any;
    g.window = globalThis;
    g.top = globalThis;
    g.addEventListener = target.addEventListener.bind(target);
    g.removeEventListener = target.removeEventListener.bind(target);
    g.dispatchEvent = target.dispatchEvent.bind(target);
    g.localStorage = this.local;
    g.sessionStorage = this.session;
    g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    g.getComputedStyle = () => ({ getPropertyValue: () => '' });
    g.document = {
      documentElement: { dataset: {} as Record<string, string> },
      visibilityState: 'visible',
      addEventListener() {},
      querySelector(sel: string) {
        const m = sel.match(/^meta\[name="([^"]+)"\]$/);
        const meta = m ? metas[m[1]] : null;
        return meta && !meta.removed ? meta : null;
      },
      querySelectorAll: () => [],
    };
    g.location = {
      pathname: '/setup',
      get href() {
        return `${self.base}/setup`;
      },
      set href(v: string) {
        if (gen === self.gen) self.navTo = String(v);
      },
      reload() {
        if (gen === self.gen) self.navTo = '/setup';
      },
    };
    delete g.TSKit;
    vm.runInThisContext(src('web/kit/theme.js'), { filename: 'web/kit/theme.js' });
    g.fetch = this.pageFetch(gen);
    try {
      const core = await import(`${pathToFileURL(path.join(REPO, 'web/one/core.js')).href}?page=${gen}-${Math.random()}`);
      const prefs = await import(`${pathToFileURL(path.join(REPO, 'web/themeprefs.js')).href}?page=${gen}-${Math.random()}`);
      this.api = core.api;
      this.page = 'setup';
      // shell.js (at import, before one.js loads the state): SHELL_SAVE
      prefs.keepTheme((theme: string) => (self.S ? core.api('/api/one/appearance', { theme }) : Promise.resolve()));
      // one.js start() → state.js load(): STATE_LOAD
      const st = await (await core.nativeFetch('/api/one/status', { credentials: 'same-origin' })).json();
      this.S = st.pending ? null : await core.api('/api/one/state');
    } finally {
      g.fetch = realFetch;
    }
  }

  /** Answers come in, navigations happen: until the page is quiet (or a loop is plain). */
  async settle() {
    for (let i = 0; i < 40; i++) {
      for (let w = 0; w < 300 && this.inflight > 0; w++) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, 15));
      if (this.inflight > 0) continue;
      if (!this.navTo) return;
      const to = this.navTo;
      this.navTo = null;
      this.bump();
      if (this.autoNavs > 6) return; // a loop: the invariant check reports it
      await this.navigate(to, true);
    }
  }
  /** The theme the server keeps, as it renders it into a fresh page for this browser. */
  async serverTheme(): Promise<string> {
    const res = await realFetch(`${this.base}/setup`, { headers: { cookie: this.cookieHeader() }, redirect: 'manual' });
    const html = await res.text();
    return html.match(/<meta name="ts-theme-saved" content="([^"]*)">/)?.[1] ?? '';
  }
}

type AuthModel = { password: boolean; localTheme: string; passwordSets: number };
type AuthReal = { srv: NativeServer; b: Browser; dirty: { v: boolean } };

async function checkAuth(m: AuthModel, r: AuthReal, label: string) {
  const { b } = r;
  assert.ok(b.maxAutoNavs <= 2, `NoRedirectLoop after ${label}: ${b.maxAutoNavs} navigations without a user action`);
  const pending401 = b.reqs.filter((q) => q.status === 401 && q.pendingAtSend);
  assert.equal(pending401.length, 0, `No401WhilePending after ${label}: ${JSON.stringify(pending401)}`);
  const pendingWrites = b.reqs.filter((q) => q.method === 'POST' && q.path === '/api/one/appearance' && q.pendingAtSend);
  assert.equal(pendingWrites.length, 0, `NoUnauthedWriteWhilePending after ${label}`);
  assert.ok(m.passwordSets <= 1, `OnlyOnePasswordSet after ${label}`);
  const st = await (await realFetch(`${r.srv.base}/api/one/status`)).json();
  assert.equal(st.pending, !m.password, `model password state = server's after ${label}`);
  if (b.page === 'setup' && b.inflight === 0 && b.meta) assert.equal(b.meta.content, await b.serverTheme(), `SavedMirrorTruthful after ${label}: the page's <meta ts-theme-saved> = what the server keeps`);
}

class ClickTheme implements fc.AsyncCommand<AuthModel, AuthReal> {
  mode: string;
  constructor(mode: string) {
    this.mode = mode;
  }
  check = () => true;
  async run(m: AuthModel, r: AuthReal) {
    if (r.b.page !== 'setup') await r.b.navigate('/setup', false);
    r.b.autoNavs = 0;
    (globalThis as any).TSKit.setMode(this.mode);
    m.localTheme = this.mode === 'system' ? '' : this.mode;
    await r.b.settle();
    assert.equal(r.b.local.getItem('ts-theme') ?? '', m.localTheme, 'localStorage keeps the pick');
    await checkAuth(m, r, this.toString());
  }
  toString = () => `clickTheme(${this.mode})`;
}
class Reload implements fc.AsyncCommand<AuthModel, AuthReal> {
  check = () => true;
  async run(m: AuthModel, r: AuthReal) {
    r.b.autoNavs = 0;
    await r.b.navigate('/setup', false);
    await r.b.settle();
    await checkAuth(m, r, this.toString());
  }
  toString = () => 'restartApp';
}
class ClaimPassword implements fc.AsyncCommand<AuthModel, AuthReal> {
  check = (m: Readonly<AuthModel>) => !m.password;
  async run(m: AuthModel, r: AuthReal) {
    if (r.b.page !== 'setup') await r.b.navigate('/setup', false);
    r.b.autoNavs = 0;
    r.dirty.v = true;
    await r.b.api('/api/one/setup/password', { code: '', password: 'mbt-password-1' });
    m.password = true;
    m.passwordSets++;
    // setup.js: history.replaceState, then load() and render().
    r.b.S = await r.b.api('/api/one/state');
    await r.b.settle();
    await checkAuth(m, r, this.toString());
  }
  toString = () => 'claimBegin;claimEnd';
}
class ConcurrentClaims implements fc.AsyncCommand<AuthModel, AuthReal> {
  check = (m: Readonly<AuthModel>) => !m.password;
  async run(m: AuthModel, r: AuthReal) {
    if (r.b.page !== 'setup') await r.b.navigate('/setup', false);
    r.b.autoNavs = 0;
    r.dirty.v = true;
    // Adversarial timing: both posts send their headers, wait, then their bodies, so both are inside the handler's
    // `await readJson` at the same time (the TOCTOU window of F7), with the page's own token and cookie.
    const token = r.b.token();
    const post = (password: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const body = JSON.stringify({ code: '', password });
        const req = http.request(new URL('/api/one/setup/password', r.b.base), { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), 'x-upa-panel': token, cookie: r.b.cookieHeader() } }, (res) => {
          let t = '';
          res.on('data', (d) => (t += d));
          res.on('end', () => {
            for (const c of (res.headers['set-cookie'] as string[]) ?? []) {
              const [kv] = c.split(';');
              const i = kv.indexOf('=');
              r.b.cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
            }
            resolve({ status: res.statusCode ?? 0, body: t });
          });
        });
        req.on('error', reject);
        req.flushHeaders();
        setTimeout(() => req.end(body), 150);
      });
    const both = await Promise.all([post('mbt-password-A'), post('mbt-password-B')]);
    for (const x of both) r.b.reqs.push({ method: 'POST', path: '/api/one/setup/password', status: x.status, pendingAtSend: true });
    const won = both.filter((x) => x.status === 200).length;
    m.password = true;
    m.passwordSets += won;
    assert.equal(won, 1, `F7: exactly one of two concurrent first-run password posts wins (${JSON.stringify(both)})`);
    assert.ok(both.every((x) => x.status === 200 || x.status === 409), `the loser is told 409 (${JSON.stringify(both)})`);
    r.b.S = await r.b.api('/api/one/state');
    await r.b.settle();
    await checkAuth(m, r, this.toString());
  }
  toString = () => 'claimBegin;claimBegin;claimEnd;claimEnd';
}
class GatedCall implements fc.AsyncCommand<AuthModel, AuthReal> {
  route: string;
  method: string;
  constructor(route: string, method: string) {
    this.route = route;
    this.method = method;
  }
  check = () => true;
  async run(m: AuthModel, r: AuthReal) {
    if (r.b.page !== 'setup') await r.b.navigate('/setup', false);
    r.b.autoNavs = 0;
    const before = r.b.reqs.length;
    const res = await r.b.api(this.route, this.method === 'POST' ? { settingsMode: 'express' } : undefined, this.method).then(() => 'ok', (e: Error) => e.message);
    await r.b.settle();
    const answer = r.b.reqs.slice(before).find((q) => q.path === this.route);
    if (!m.password) {
      assert.notEqual(res, 'ok', `${this} while pending fails`);
      assert.equal(answer?.status, 409, `${this} while pending: 409`);
      assert.equal(answer?.code, 'pending', `${this} while pending: code 'pending'`);
      assert.equal(r.b.maxAutoNavs, 0, `${this} while pending: the page stays (F3)`);
    } else assert.equal(res, 'ok', `${this} once signed in`);
    await checkAuth(m, r, this.toString());
  }
  toString = () => `gatedAnswers(${this.method} ${this.route})`;
}

const authCommands = [
  fc.constantFrom('light', 'dark', 'hc-dark', 'system').map((t) => new ClickTheme(t)),
  fc.constant(new Reload()),
  fc.constant(new ClaimPassword()),
  fc.constant(new ConcurrentClaims()),
  fc.constantFrom(['/api/one/prefs', 'POST'], ['/api/one/state', 'GET'], ['/api/one/appearance', 'GET'], ['/api/one/prefs', 'GET']).map(([p, mth]) => new GatedCall(p, mth)),
];

describe('NAT-FV1 MBT: specs/authTheme.qnt against the real server and page code', () => {
  let srv: NativeServer | null = null;
  const dirty = { v: true };
  after(async () => {
    await srv?.stop();
  });

  test('the page code the harness re-creates is unchanged (spec ↔ code binding)', () => {
    assert.ok(src('web/one/shell.js').includes(SHELL_SAVE), 'web/one/shell.js save callback');
    assert.ok(src('web/one/state.js').includes(STATE_LOAD), 'web/one/state.js load()');
    const spec = src('specs/authTheme.qnt');
    for (const name of ['clickThemeDark', 'restartApp', 'claimBegin', 'claimEnd', 'gatedAnswers', 'serverAnswers', 'followRedirect', 'NoRedirectLoop', 'No401WhilePending', 'NoUnauthedWriteWhilePending', 'SavedMirrorTruthful', 'OnlyOnePasswordSet']) assert.ok(spec.includes(name), `specs/authTheme.qnt names ${name}`);
  });

  test(`${AUTH_RUNS} random action chains: every invariant after every step`, { timeout: 900_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.commands(authCommands, { maxCommands: 12, size: '+1' }), async (cmds) => {
        if (dirty.v || !srv) {
          await srv?.stop();
          srv = await startNative();
          dirty.v = false;
        }
        const s = srv;
        let pending = true;
        const b = new Browser(s.base, () => pending);
        // pendingAtSend uses the model's view: refreshed from the model after every command (below).
        const model: AuthModel = { password: false, localTheme: '', passwordSets: 0 };
        await b.navigate('/setup', false);
        const real: AuthReal = { srv: s, b, dirty };
        const wrapped = [...cmds].map((c) => ({
          check: (mm: Readonly<AuthModel>) => c.check(mm),
          run: async (mm: AuthModel, rr: AuthReal) => {
            count(c.toString().replace(/\(.*$/, ''));
            pending = !mm.password;
            await c.run(mm, rr);
            pending = !mm.password;
          },
          toString: () => c.toString(),
        }));
        await fc.asyncModelRun(() => ({ model, real }), wrapped as fc.AsyncCommand<AuthModel, AuthReal>[]);
      }),
      { numRuns: AUTH_RUNS, ...(SEED !== undefined ? { seed: SEED } : {}), endOnFailure: true },
    );
    const names = ['clickTheme', 'restartApp', 'claimBegin;claimEnd', 'claimBegin;claimBegin;claimEnd;claimEnd', 'gatedAnswers'];
    console.log(`authTheme MBT: ${AUTH_RUNS} chains; actions run against the real code: ${coverage(names)}`);
    for (const n of names) assert.ok((ran.get(n) ?? 0) > 0, `the chains exercised ${n}`);
  });
});

// ================================================================ 2. the native updater

type UModel = { app: 'old' | 'new' | 'none'; prev: 'old' | 'none'; status: string; attempts: number; alive: boolean; booted: boolean; swapping: boolean; kills: number; newIsBad: boolean };
type UReal = { inst: string; appDir: string; tgz: string; kdir: string; name: string; lockFile: string; pid: number; held: ReturnType<typeof acquireInstanceLock> | null; pendingApply: boolean };

const OLD = '1.0.0';
const NEW = '2.0.0';
const asApp = (v: string) => (v === OLD ? 'old' : v === NEW ? 'new' : 'none');
const SIM_ALIVE = new Set<number>();

function realState(r: UReal) {
  const st = updater.readPendingState(r.inst);
  return { app: asApp(appVersion(r.appDir)), prev: asApp(appVersion(`${r.appDir}.prev`)), status: st?.status ?? 'none', attempts: st?.attempts ?? 0 };
}
function checkUpdater(m: UModel, r: UReal, label: string) {
  // Right after `apply` the renames haven't happened on disk yet (they happen with the next step: finishSwap, or a
  // crash between them), so the disk is still the state checked one step before.
  if (r.pendingApply) return;
  const real = realState(r);
  if (!m.swapping) {
    assert.equal(real.app, m.app, `app after ${label}`);
    assert.equal(real.prev, m.prev, `.prev after ${label}`);
    assert.equal(real.status, m.status, `status after ${label}`);
    assert.equal(real.attempts, m.attempts, `attempts after ${label}`);
  }
  const canStart = real.app !== 'none' || real.prev !== 'none';
  assert.ok(m.alive || canStart, `AlwaysBootable after ${label} (${JSON.stringify(real)})`);
  assert.ok(!(real.status === 'confirmed' && real.app === 'new' && m.newIsBad), `NeverKeepBadBuild after ${label}`);
  assert.ok(!(real.status === 'rolled_back' && !m.newIsBad) || m.kills >= 2, `NeverRollBackGoodBuild after ${label} (kills ${m.kills})`);
  assert.ok(!(real.app === 'none' && real.prev === 'none') || m.swapping, `NoLostBuild after ${label}`);
}
const launch = (r: UReal) => {
  const pid = ++r.pid;
  return { pid, lock: () => acquireInstanceLock(r.lockFile, { pid, isAlive: (p) => SIM_ALIVE.has(p) }) };
};
const die = (r: UReal) => {
  for (const p of [...SIM_ALIVE]) if (p !== 0) SIM_ALIVE.delete(p);
  r.held = null;
};
function stage(r: UReal, crash: boolean) {
  r.pendingApply = false;
  try {
    updater.stageAndApply({ instDir: r.inst, appDir: r.appDir, fromVersion: OLD, toVersion: NEW, sourcePath: r.tgz, maxAttempts: 2, onRestart: () => {}, ...(crash ? { fault: (p) => { if (p === 'after-rename-1') throw new updater.SimulatedCrash(p); } } : {}) });
  } catch (e) {
    if (!(e instanceof updater.SimulatedCrash)) throw e;
  }
}

abstract class UCmd implements fc.AsyncCommand<UModel, UReal> {
  abstract check(m: Readonly<UModel>): boolean;
  abstract act(m: UModel, r: UReal): Promise<void> | void;
  async run(m: UModel, r: UReal) {
    count(this.toString());
    await this.act(m, r);
    checkUpdater(m, r, this.toString());
  }
  abstract toString(): string;
}
class Apply extends UCmd {
  check = (m: Readonly<UModel>) => m.alive && m.app === 'old' && !m.swapping && m.status !== 'pending';
  act(m: UModel, r: UReal) {
    r.pendingApply = true; // the renames happen with the next step: finishSwap, or a crash between them
    Object.assign(m, { status: 'pending', attempts: 0, app: 'none', prev: 'old', swapping: true, kills: 0 });
  }
  toString = () => 'apply';
}
class FinishSwap extends UCmd {
  check = (m: Readonly<UModel>) => m.swapping && m.alive;
  act(m: UModel, r: UReal) {
    stage(r, false);
    die(r); // exit 75
    Object.assign(m, { app: 'new', swapping: false, alive: false, booted: false });
  }
  toString = () => 'finishSwap';
}
class Crash extends UCmd {
  check = (m: Readonly<UModel>) => m.alive;
  act(m: UModel, r: UReal) {
    if (m.swapping) stage(r, true);
    die(r);
    if (m.status === 'pending' && m.booted && m.app !== 'none') m.kills++;
    Object.assign(m, { alive: false, swapping: false, booted: false });
  }
  toString = () => 'crash';
}
class LauncherRestore extends UCmd {
  check = (m: Readonly<UModel>) => !m.alive && m.app === 'none' && m.prev !== 'none';
  act(m: UModel, r: UReal) {
    const res = spawnSync('sh', [path.join(REPO, 'deploy/one/kriya-native.sh'), 'recover', '--name', r.name, '--data', r.kdir, '--app-root', r.appDir], { encoding: 'utf8', env: { ...process.env, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` } });
    assert.equal(res.status, 0, `kriya-native.sh recover: ${res.stderr}`);
    Object.assign(m, { app: m.prev, prev: 'none', status: 'interrupted', alive: false, booted: false, swapping: false });
  }
  toString = () => 'launcherRestore';
}
class Boot extends UCmd {
  dup: boolean;
  constructor(dup: boolean) {
    super();
    this.dup = dup;
  }
  check = (m: Readonly<UModel>) => (this.dup ? m.alive : !m.alive) && m.app !== 'none';
  async act(m: UModel, r: UReal) {
    const l = launch(r);
    const res = await updater.bootAfterLock({ native: true, instDir: r.inst, acquireLock: l.lock });
    if (this.dup) {
      assert.equal(res.locked, false, 'a duplicate launch does not get the lock');
      assert.equal(res.update, null, 'F6: a duplicate launch counts nothing');
      return; // model: unchanged
    }
    assert.equal(res.locked, true);
    if (m.status === 'pending' && m.prev === 'none') {
      assert.equal(res.update?.action, 'interrupted');
      Object.assign(m, { status: 'interrupted', alive: true, booted: true });
    } else if (m.status === 'pending' && m.attempts + 1 > 2) {
      assert.equal(res.update?.action, 'rolled_back');
      Object.assign(m, { app: m.prev, prev: 'none', status: 'rolled_back', alive: false, booted: false });
      return; // exit 75: the lock dies with the process
    } else {
      if (m.status === 'pending') m.attempts++;
      Object.assign(m, { alive: true, booted: true });
    }
    SIM_ALIVE.add(l.pid);
    r.held = res.lock;
  }
  toString = () => (this.dup ? 'duplicateLaunch' : 'boot');
}
class ConfirmHealthy extends UCmd {
  check = (m: Readonly<UModel>) => m.alive && m.booted && m.status === 'pending' && !m.swapping && (m.app !== 'new' || !m.newIsBad);
  async act(m: UModel, r: UReal) {
    const res = await updater.confirmAfterSoak({ instDir: r.inst, soakMs: 0, probe: () => true });
    assert.equal(res.action, 'confirmed');
    m.status = 'confirmed';
  }
  toString = () => 'confirmHealthy';
}
class SoakFails extends UCmd {
  check = (m: Readonly<UModel>) => m.alive && m.booted && m.status === 'pending' && m.app === 'new' && m.newIsBad;
  async act(m: UModel, r: UReal) {
    // The bad build's own /healthz self-check fails (or it dies during the soak): rolled back at once.
    const res = await updater.confirmAfterSoak({ instDir: r.inst, soakMs: 0, probe: () => false });
    assert.equal(res.action, 'rolled_back');
    die(r);
    Object.assign(m, { app: m.prev, prev: 'none', status: 'rolled_back', alive: false, booted: false });
  }
  toString = () => 'soakFails';
}
class BadBuildDies extends UCmd {
  check = (m: Readonly<UModel>) => m.alive && m.app === 'new' && m.newIsBad;
  act(m: UModel, r: UReal) {
    die(r);
    Object.assign(m, { alive: false, booted: false });
  }
  toString = () => 'badBuildDies';
}

const updaterCommands: UCmd[] = [new Apply(), new FinishSwap(), new Crash(), new LauncherRestore(), new Boot(false), new Boot(true), new ConfirmHealthy(), new SoakFails(), new BadBuildDies()];

describe('NAT-FV1 MBT: specs/nativeUpdater.qnt against the real updater, lock and launcher', () => {
  const root = tmpDir('kriya-mbt-updater-');
  const src2 = path.join(root, 'new-src');
  makeAppTree(src2, NEW);
  const tgz = path.join(root, 'kriya-new.tar.gz');
  spawnSync('tar', ['-czf', tgz, '-C', src2, '.']);

  test('spec ↔ code binding: every Quint action and invariant has its command / check here', () => {
    const spec = src('specs/nativeUpdater.qnt');
    for (const name of ['apply', 'finishSwap', 'crash', 'launcherRestore', 'boot', 'duplicateLaunch', 'confirmHealthy', 'soakFails', 'badBuildDies', 'AlwaysBootable', 'NeverKeepBadBuild', 'NeverRollBackGoodBuild', 'NoLostBuild']) assert.match(spec, new RegExp(`\\b${name}\\b`), `specs/nativeUpdater.qnt names ${name}`);
  });

  test(`${UPDATER_RUNS} random action chains (good and bad builds): disk = model, every invariant after every step`, { timeout: 600_000 }, async () => {
    let n = 0;
    await fc.assert(
      // A random walk over the spec's enabled actions (like `quint run`): each number picks one of the actions whose
      // precondition holds in the model's state. fast-check shrinks the numbers, so a failure shrinks to a short walk.
      fc.asyncProperty(fc.boolean(), fc.array(fc.nat(), { minLength: 4, maxLength: 30 }), async (bad, picks) => {
        const dir = path.join(root, `run-${++n}`);
        const kdir = path.join(dir, 'Kriya');
        const name = 'mbt';
        const inst = path.join(kdir, name);
        const appDir = path.join(dir, 'app');
        makeAppTree(appDir, OLD);
        fs.mkdirSync(path.join(inst, 'agent', 'state'), { recursive: true });
        SIM_ALIVE.clear();
        const real: UReal = { inst, appDir, tgz, kdir, name, lockFile: path.join(inst, 'agent', 'state', 'kriya-one.lock'), pid: 1000, held: null, pendingApply: false };
        // init: Kriya runs the old build (it holds the lock).
        const first = launch(real);
        real.held = first.lock();
        SIM_ALIVE.add(first.pid);
        const model: UModel = { app: 'old', prev: 'none', status: 'none', attempts: 0, alive: true, booted: true, swapping: false, kills: 0, newIsBad: bad };
        const walk: string[] = [];
        try {
          for (const k of picks) {
            const enabled = updaterCommands.filter((c) => c.check(model));
            if (!enabled.length) break;
            const c = enabled[k % enabled.length];
            walk.push(c.toString());
            try {
              await c.run(model, real);
            } catch (e) {
              throw new Error(`${(e as Error).message}\n  walk (newIsBad=${bad}): ${walk.join(' → ')}`);
            }
          }
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: UPDATER_RUNS, ...(SEED !== undefined ? { seed: SEED } : {}), endOnFailure: true },
    );
    const names = ['apply', 'finishSwap', 'crash', 'launcherRestore', 'boot', 'duplicateLaunch', 'confirmHealthy', 'soakFails', 'badBuildDies'];
    console.log(`nativeUpdater MBT: ${UPDATER_RUNS} chains; actions run against the real code: ${coverage(names)}`);
    for (const n of names) assert.ok((ran.get(n) ?? 0) >= Math.min(5, UPDATER_RUNS / 20), `the chains exercised ${n} (${ran.get(n) ?? 0}×)`);
  });
});
