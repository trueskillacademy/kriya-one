import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
// @ts-expect-error: a plain browser module without types (web/one/routes.js has no DOM and no imports)
import * as R from '../web/one/routes.js';
import { ownHome } from './ownhome.ts';

// SET2: Settings in two modes, Express (plain business words) and Advanced (every technical control), over one
// registry (web/one/routes.js), and the account's choice on the server (server/one.ts prefs.settingsMode, POST
// /api/one/prefs) with the assistant's INSTRUCTIONS.md behind "How it should work". The browser half is
// test/set2-settings-modes-browser.test.ts.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-set2-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-set2-${PORT}`;
const PASSWORD = 'set2 unit password';
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

const ALL36 = Object.entries(R.LEGACY as Record<string, string[]>).flatMap(([cat, keys]) => keys.map((k) => [cat, k] as const));

// ---------------------------------------------------------------- the registry, the routes, the search (no server)

test('the older Settings had 36 cards; every one has a place in Advanced, and Advanced is a superset of Express', () => {
  assert.equal(ALL36.length, 36);
  assert.equal(new Set(ALL36.map(([, k]) => k)).size, 36);
  const ctx = { coach: true, connectors: { gmail: true, instagram: true } };
  for (const [, k] of ALL36) assert.ok(R.homeOf(R.cardKeyOf(k), 'advanced', ctx), `${k} has a home in Advanced`);
  // Every card Express shows is in Advanced too (Express-only views of the same data aside: its simple Voice, Its AI
  // brain), and every Express section maps to an Advanced place when switching.
  const exprOnly = new Set(['voicesimple', 'brain']);
  for (const sec of R.sectionsFor('express', ctx)) {
    for (const sub of sec.subs) {
      for (const c of sub.cards) if (!exprOnly.has(c)) assert.ok(R.homeOf(c, 'advanced', ctx), `${c} (Express ${sec.id}/${sub.key}) is in Advanced`);
      assert.notEqual(R.switchTarget({ sec, sub }, 'advanced', ctx), '#settings', `${sec.id}/${sub.key} has an Advanced place`);
    }
  }
  assert.ok(R.sectionsFor('express', ctx).length <= 10, 'Express: 10 sections at most');
  assert.equal(R.sectionsFor('advanced', ctx).length, 15, 'Advanced: 15 sections');
});

test('all 36 legacy #settings/<cat>/<card> routes resolve in both modes; Advanced-only ones carry the banner in Express', () => {
  const ctx = {};
  for (const mode of R.MODES as string[]) {
    for (const [cat, key] of ALL36) {
      const r = R.resolve(`#settings/${cat}/${key}`, mode, ctx);
      assert.ok(!r.home, `${mode}: #settings/${cat}/${key} resolves`);
      const card = R.cardKeyOf(key);
      assert.ok(r.sub.cards.includes(card), `${mode}: ${cat}/${key} → a subsection with ${card} (got ${r.sec.id}/${r.sub.key})`);
      const inExpress = R.inExpress(card, ctx);
      assert.equal(r.adv, mode === 'express' && !inExpress, `${mode}: ${cat}/${key} banner`);
      if (mode === 'advanced') assert.equal(r.adv, false);
    }
    // A category alone (#settings/security) and an old anchor (#vault) resolve too; a removed one is rewritten.
    for (const cat of Object.keys(R.LEGACY)) assert.ok(!R.resolve(`#settings/${cat}`, mode, ctx).home, `${mode}: #settings/${cat}`);
    assert.equal(R.resolve('#vault', mode, ctx).key, 'vault');
    assert.match(R.resolve('#settings/later/deferred', mode, ctx).replace, /^#settings\/shield\/codes$/);
    assert.match(R.resolve('#settings/accounts/engine-accounts', mode, ctx).replace, /^#settings\/computers\/map$/);
    assert.match(R.resolve('#settings/assistant/engine', mode, ctx).replace, /^#settings\/engines\/engines$/);
    assert.ok(R.resolve('#settings/nope', mode, ctx).home);
  }
  // A few by hand: Express keeps the business card where it has one, and opens the technical one with the banner.
  assert.deepEqual(pick(R.resolve('#settings/security/password', 'express', ctx)), ['safety', 'password', false]);
  assert.deepEqual(pick(R.resolve('#settings/security/jail', 'express', ctx)), ['shield', 'jail', true]);
  assert.deepEqual(pick(R.resolve('#settings/voice/voice', 'express', ctx)), ['voice', 'voice', true]);
  assert.deepEqual(pick(R.resolve('#settings/voice', 'express', ctx)), ['voice', 'basics', false]);
  assert.deepEqual(pick(R.resolve('#settings/voice/models', 'express', ctx)), ['voice', 'models', true]);
  assert.deepEqual(pick(R.resolve('#settings/devices/https', 'express', ctx)), ['devices', 'https', false]);
  assert.deepEqual(pick(R.resolve('#settings/devices/https', 'advanced', ctx)), ['remote', 'https', false]);
  assert.deepEqual(pick(R.resolve('#settings/assistant/brain', 'advanced', ctx)), ['engines', 'engines', false]);
  assert.equal(R.resolve('#settings/voice/mic-level', 'advanced', ctx).key, 'mic-level');
});
const pick = (r: { sec: { id: string }; sub: { key: string }; adv: boolean }) => [r.sec.id, r.sub.key, r.adv];

test('switching modes keeps the same subsection when the other mode has it, else the nearest', () => {
  const at = (h: string, m: string) => R.resolve(h, m, {});
  assert.equal(R.switchTarget(at('#settings/files/filesearch', 'express'), 'advanced', {}), '#settings/files/filesearch');
  assert.equal(R.switchTarget(at('#settings/safety/password', 'express'), 'advanced', {}), '#settings/shield/password');
  assert.equal(R.switchTarget(at('#settings/shield/password', 'advanced'), 'express', {}), '#settings/safety/password');
  assert.equal(R.switchTarget(at('#settings/updates', 'express'), 'advanced', {}), '#settings/system/version');
  assert.equal(R.switchTarget(at('#settings/voice/basics', 'express'), 'advanced', {}), '#settings/voice/voice');
  assert.equal(R.switchTarget(at('#settings/voice/how', 'advanced'), 'express', {}), '#settings/voice/basics');
  assert.equal(R.switchTarget(at('#settings/devices/https', 'express'), 'advanced', {}), '#settings/remote/https');
  assert.equal(R.switchTarget(at('#settings/remote/network', 'advanced'), 'express', {}), '#settings/devices/https');
  assert.equal(R.switchTarget({ home: true }, 'advanced', {}), '#settings');
});

test('Express search: Express hits first, then "More in Advanced" (technical words still find their setting)', () => {
  for (const q of ['onnx', 'jail', 'gortex']) {
    const r = R.search(q, 'express', {});
    assert.equal(r.here.length, 0, `${q}: nothing in Express`);
    assert.ok(r.more.length > 0, `${q}: found under More in Advanced`);
  }
  const v = R.search('voice', 'express', {});
  assert.ok(v.here.some((e: { key: string }) => e.key === 'voicesimple'));
  assert.ok(v.more.some((e: { key: string }) => e.key === 'voicemap'));
  assert.ok(!v.more.some((e: { key: string }) => v.here.some((x: { key: string }) => x.key === e.key)), 'no hit twice');
  const a = R.search('voice', 'advanced', {});
  assert.equal(a.more.length, 0, 'Advanced has one group');
  assert.ok(a.here.some((e: { key: string }) => e.key === 'voicemap'));
  assert.deepEqual(R.search('  ', 'express', {}), { here: [], more: [] });
});

test('flags: Meeting Coach is in Express only once a Mac is paired; Gmail / Instagram only with their connectors', () => {
  const ids = (ctx: object) => R.sectionsFor('express', ctx).map((s: { id: string }) => s.id);
  assert.ok(!ids({}).includes('coach'));
  assert.ok(ids({ coach: true }).includes('coach'));
  assert.ok(R.sectionsFor('advanced', {}).some((s: { id: string }) => s.id === 'coach'));
  const subs = (ctx: object) => R.sectionsFor('express', ctx).find((s: { id: string }) => s.id === 'signins').subs.map((x: { key: string }) => x.key);
  assert.ok(!subs({}).includes('email'));
  assert.ok(subs({ connectors: { gmail: true } }).includes('email'));
  // A deep link to the coach in Express without a Mac still opens it (with the banner).
  assert.equal(R.resolve('#settings/coach/coach', 'express', {}).adv, true);
});

test('the removed parts are gone from the registry: Coming later, the old desktop pairing, Local models as a section', () => {
  const all = R.sectionsFor('advanced', { coach: true }).flatMap((s: { subs: { cards: string[] }[] }) => s.subs.flatMap((x) => x.cards));
  for (const k of ['deferred', 'engine-accounts']) assert.ok(!all.includes(k), `${k} is not a card any more`);
  assert.ok(!R.sectionsFor('advanced', {}).some((s: { id: string }) => ['later', 'models'].includes(s.id)));
  const own = R.sectionsFor('advanced', {}).find((s: { id: string }) => s.id === 'engines').subs.find((x: { key: string }) => x.key === 'local-models');
  assert.equal(own.title, 'Your own models');
  const src = fs.readFileSync(path.join(REPO, 'web/one/cards/desktop.js'), 'utf8');
  assert.doesNotMatch(src, /legacyDesktopPairing|Pair Kriya Desktop/);
  assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'web/one/cards/system.js'), 'utf8'), /deferredCard/);
});

test('the setup (UX-SETUP1) is untouched: no theme, voice or business step comes back', () => {
  const src = fs.readFileSync(path.join(REPO, 'web/one/setup.js'), 'utf8');
  assert.doesNotMatch(src, /settingsMode|modeOf|setMode/, 'the setup does not switch modes');
});

test('the new code uses brand tokens only: no raw colours, no --ts-ink', () => {
  const files = ['web/one/routes.js', 'web/one/cards/glance.js', 'web/one/cards/signins.js', 'web/one/cards/voicesimple.js', 'web/one/cards/instructions.js', 'web/one/cards/startup.js', 'web/one/cards/awake.js', 'web/one/cards/voicemap.js', 'web/one/cards/computersmap.js', 'web/one/cards/shield.js'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(REPO, f), 'utf8');
    assert.doesNotMatch(src, /#[0-9a-fA-F]{3,8}\b(?![\w-]*['"]?\s*[:}])|rgb\(|hsl\(|--ts-ink/, f);
  }
  const css = fs.readFileSync(path.join(REPO, 'web/one/settings.css'), 'utf8');
  const set2 = css.slice(css.indexOf('SET2: two modes'));
  assert.ok(set2.length > 1000);
  assert.doesNotMatch(set2, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|--ts-ink/);
});

// ---------------------------------------------------------------- the server: prefs.settingsMode, INSTRUCTIONS.md

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let token = '';
const FAKE = path.join(ROOT, 'fake-agy.sh');

// A real navigation (fetch() would set its own sec-fetch-* headers): the page carries its panel token.
function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { ...NAV, ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  if (method !== 'GET') token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? token;
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function start() {
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_MASTER_HARNESS: 'agy', UPA_AGY_BIN: FAKE, UPA_AGY_HOME: path.join(ROOT, 'agyhome'), KRIYA_ONE_HEALTH_MS: '0' };
  for (const k of ['UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'UPA_BRAND', 'INVOCATION_ID', 'XPC_SERVICE_NAME']) delete env[k];
  out = '';
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
}
async function stop() {
  if (!server) return;
  await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  server = null;
}

before(async () => {
  fs.writeFileSync(FAKE, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  await start();
});
after(async () => {
  await stop();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('a new install: no mode before setup, Express once set up; POST /api/one/prefs keeps the choice across a restart', async () => {
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code);
  assert.equal((await call('/api/one/setup/password', { code, password: PASSWORD })).status, 200);
  assert.deepEqual((await call('/api/one/state')).body.prefs, {}, 'not chosen yet: the page falls back to this browser, then Express');
  assert.equal((await call('/api/one/setup/finish', {})).status, 200);
  assert.equal((await call('/api/one/state')).body.prefs.settingsMode, 'express', 'new installs start in Express');
  // A wrong mode is refused, and changes nothing.
  const bad = await call('/api/one/prefs', { settingsMode: 'expert' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /express or advanced/);
  const ok = await call('/api/one/prefs', { settingsMode: 'advanced' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { prefs: { settingsMode: 'advanced' } });
  assert.equal((await call('/api/one/prefs')).body.prefs.settingsMode, 'advanced');
  // Switching writes only the view: the other settings stay as they were.
  const before = (await call('/api/one/state')).body;
  await call('/api/one/prefs', { settingsMode: 'express' });
  await call('/api/one/prefs', { settingsMode: 'advanced' });
  const after2 = (await call('/api/one/state')).body;
  for (const k of ['voice', 'engine', 'name', 'jail', 'https', 'automations', 'vocab']) assert.deepEqual(after2[k]?.mode ?? after2[k]?.chosen ?? after2[k], before[k]?.mode ?? before[k]?.chosen ?? before[k], `${k} unchanged`);
  // Kept in one.json: a restart keeps it.
  await stop();
  await start();
  await navigate('/login');
  const login = await fetch(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `password=${encodeURIComponent(PASSWORD)}`, redirect: 'manual' });
  cookie = (login.headers.get('set-cookie') ?? cookie).split(';')[0]!;
  assert.equal((await call('/api/one/state')).body.prefs.settingsMode, 'advanced');
  const saved = JSON.parse(fs.readFileSync(path.join(HOME, '.one', 'one.json'), 'utf8'));
  assert.equal(saved.prefs.settingsMode, 'advanced');
});

test('"How it should work" reads and writes the assistant\'s INSTRUCTIONS.md (one source of truth), safely', async () => {
  const file = path.join(HOME, 'master', 'INSTRUCTIONS.md');
  // What it reads at the start (MEMCAP1): on an engine without Claude Code's transcript nothing counts as measured.
  const size = await call('/api/one/startup');
  assert.equal(size.status, 200);
  assert.equal(size.body.measured, null);
  assert.equal(size.body.parts.at(-1).tokens, null, 'no number for an engine Kriya can’t count');
  assert.ok(size.body.parts.some((p: { id: string; tokens: number }) => p.id === 'instructions' && p.tokens > 3000));
  assert.equal(size.body.index.limit, 5000);
  assert.equal((await call('/api/one/startup', { indexTokens: 8000 })).body.index.limit, 8000);
  assert.equal((await call('/api/one/startup', { indexTokens: 3 })).status, 400);
  assert.equal((await call('/api/one/startup')).body.index.limit, 8000);

  const first = await call('/api/one/instructions');
  assert.equal(first.status, 200);
  assert.equal(first.body.file, 'INSTRUCTIONS.md');
  const text = 'Reply in a friendly tone.\r\nNever send an email without asking me.';
  const w = await call('/api/one/instructions', { text });
  assert.equal(w.status, 200);
  assert.equal(fs.readFileSync(file, 'utf8'), 'Reply in a friendly tone.\nNever send an email without asking me.\n');
  assert.equal((await call('/api/one/instructions')).body.text, fs.readFileSync(file, 'utf8'));
  assert.equal((await call('/api/one/instructions', { text: 42 })).status, 400);
  assert.equal((await call('/api/one/instructions', { text: 'x'.repeat(70 * 1024) })).status, 413);
  assert.equal(fs.readFileSync(file, 'utf8'), 'Reply in a friendly tone.\nNever send an email without asking me.\n', 'a refused write changes nothing');
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp')), [], 'no temp file left');
  // A change needs the page's panel token, as every other setting.
  const r = await fetch(`${BASE}/api/one/instructions`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hijack' }) });
  assert.equal(r.status, 403);
  // Gmail / Instagram stay hidden without their connectors.
  assert.deepEqual((await call('/api/one/state')).body.connectors, { gmail: false, instagram: false });
});

test('System & diagnostics: GET /api/one/logs shows the console with secrets hidden, the settings page only', async () => {
  const secret = 'sk-ant-set2secretvalue0123456789';
  assert.equal((await call('/api/one/secrets', { name: 'SET2_TEST_KEY', value: secret }, 'PUT')).status, 200);
  const r = await call('/api/one/logs?lines=50');
  assert.equal(r.status, 200);
  assert.equal(r.body.source, 'memory', 'no <instance>/logs here: this run, kept in memory');
  assert.ok(r.body.lines.length > 0 && r.body.lines.length <= 50);
  const all = r.body.lines.map((l: { text: string }) => l.text).join('\n');
  assert.match(all, /upa: http/);
  assert.doesNotMatch(all, /sk-ant-[A-Za-z0-9]{8}/);
  // Without the page's token (another tab, a script): refused.
  const bare = await fetch(`${BASE}/api/one/logs`, { headers: { cookie } });
  assert.equal(bare.status, 403);
  // Kriya Native's files when they are there: <instance>/logs/server.log and server.err.log, setup code hidden.
  const dir = path.join(ROOT, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.log'), `line one\nsetup code: abc-def-ghi\ntoken=supersecretvalue\nthe key ${secret} leaked\n`);
  fs.writeFileSync(path.join(dir, 'server.err.log'), 'oops\n');
  const f = await call('/api/one/logs?lines=10');
  assert.equal(f.body.source, 'files');
  assert.deepEqual(f.body.files, ['server.log', 'server.err.log']);
  const t = f.body.lines.map((l: { stream: string; text: string }) => `${l.stream}:${l.text}`).join('|');
  assert.match(t, /out:line one/);
  assert.match(t, /err:oops/);
  assert.doesNotMatch(t, /abc-def-ghi|supersecretvalue|set2secretvalue/);
  assert.match(t, /the key .+ leaked/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('"Restart Kriya" works outside the container: Kriya Native started by hand comes back by itself', async () => {
  const before = (await call('/api/one/restart')).body;
  assert.equal(before.how, 'relaunch');
  const r = await call('/api/one/restart', {});
  assert.equal(r.status, 200);
  assert.equal(r.body.how, 'relaunch');
  await new Promise<void>((res) => (server!.once('exit', () => res())));
  server = null;
  let pid = 0;
  for (let i = 0; i < 120 && !pid; i++) {
    await new Promise((res) => setTimeout(res, 500));
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) pid = (await call('/api/one/restart')).body.pid;
    } catch {
      // still coming back
    }
  }
  assert.ok(pid && pid !== before.pid, `a new process (${before.pid} → ${pid})`);
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 40; i++) {
    await new Promise((res) => setTimeout(res, 250));
    try { process.kill(pid, 0); } catch { break; }
  }
});
