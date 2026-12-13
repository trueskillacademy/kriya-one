#!/usr/bin/env node
// Kriya One Lab control sidecar (REPORT nat-sim-vs-real-gaps §6.3). A separate Node process, never a hook in Kriya:
// it drives the Lab through the app's public HTTP API (logged in like a browser), CDP into the real Electron window,
// the files the app writes (plans, status.json, logs) and the OS (ps, /proc, lsof, tmux, keyring names).
//
//   node server.mjs [--port 0]      listens on 127.0.0.1; writes ~/KriyaLab/lab-control/control.json { port, pid } and
//                                   a fresh bearer token to ~/KriyaLab/lab-control/token (0600) on every start.
// Requests need `Authorization: Bearer <token>`, a loopback Host header and no Origin (no browser can call it).
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { injectFault } from './faults.mjs';
import { agyProbePlan, paritySnapshot, planSummary, sessionGuard, statusInSessionGuard, statusOutside } from './guard.mjs';
import { KriyaClient } from './kriya.mjs';
import { artifactInfo, cdpEndpoint, install, installTarget, launch, quit, stopBackendNow, startBackendNow } from './lifecycle.mjs';
import { keyringInventory, paneText, procFiles, processes, tmuxInfo, tree } from './osinfo.mjs';
import { instancePaths, labPaths, readEnvFile, writePrivate } from './paths.mjs';
import { hash8, redactJson, redactText } from './redact.mjs';
import { click, screenshot, windowInfo } from './screens.mjs';

const lp = labPaths();
const inst = () => ({ ...instancePaths({ name: lp.name, dataDir: lp.dataDir }), appRoot: readEnvFile(lp.envFile).KRIYA_APP_ROOT || installTarget().appRoot });
const eventsFile = path.join(lp.controlDir, 'events.jsonl');
function event(e) {
  fs.mkdirSync(lp.controlDir, { recursive: true });
  fs.appendFileSync(eventsFile, JSON.stringify({ ts: new Date().toISOString(), ...redactJson(e) }) + '\n');
}
let client = null;
const kriya = () => {
  const i = inst();
  if (!client || client.port !== i.port) client = new KriyaClient({ base: i.base, port: i.port, controlDir: lp.controlDir, log: (e) => event({ src: 'kriya', ...e }) });
  return client;
};
const turns = new Map(); // user message id → { t0, text, costBefore }

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

/** Token and cost numbers from a session's status.json (Claude's statusline, Codex's and agy's own writers). */
function usageOf(session = 'master') {
  const s = readJson(path.join(inst().sessionsDir, session, 'status.json'));
  if (!s) return null;
  const out = {};
  const walk = (o, p = '') => {
    for (const [k, v] of Object.entries(o ?? {})) {
      const key = p ? `${p}.${k}` : k;
      if (typeof v === 'number' && /token|cost|usd|percent|pct|used|size/i.test(key)) out[key] = v;
      else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, key);
    }
  };
  walk(s);
  return out;
}

async function state() {
  const i = inst();
  const health = await kriya().health();
  const list = processes();
  const backend = list.find((p) => /server[/\\]main\.ts/.test(p.args) && p.args.includes(i.appRoot || '\u0000')) ?? list.find((p) => /server[/\\]main\.ts/.test(p.args) && /KriyaLab|Kriya One Lab/.test(p.args));
  const backendTree = backend ? tree(backend.pid, list) : [];
  const tm = tmuxInfo(i.tmuxSocket);
  const tmuxTree = tm.serverPid ? tree(tm.serverPid, list) : [];
  const seen = new Set();
  const procs = [...backendTree, ...tmuxTree]
    .filter((p) => !seen.has(p.pid) && seen.add(p.pid))
    .map((p) => ({ pid: p.pid, ppid: p.ppid, comm: p.comm, ...procFiles(p.pid) }));
  let appRootIno = null;
  try {
    appRootIno = fs.statSync(i.appRoot).ino;
  } catch {
    /* gone */
  }
  let master = null;
  if (health?.ok) master = await kriya().master().catch((e) => ({ error: e.message }));
  return {
    healthy: !!health?.ok,
    version: health?.version ?? null,
    build: health?.build ?? null,
    appStale: health?.appStale ?? null,
    health,
    appRoot: i.appRoot,
    appRootIno,
    backendPid: backend?.pid ?? null,
    processes: procs,
    tmux: { socket: tm.socket, running: tm.running, serverPid: tm.serverPid ?? null, serverCwd: tm.serverCwd ?? null, serverCwdDeleted: tm.serverCwdDeleted ?? false, sessions: tm.sessions },
    master,
    cdp: cdpEndpoint(),
  };
}

async function engines(fresh) {
  const r = await kriya().engines(fresh);
  return (r.engines || []).map((e) => ({ id: e.id, label: e.label, available: e.available, why: e.why ?? null, version: e.version ?? null, signedIn: e.signedIn, models: (e.models || []).map((m) => m.id), quota: e.quota?.line ?? null, checkedAt: e.checkedAt ?? null }));
}

async function engineDetail(id, fresh) {
  const e = (await engines(fresh)).find((x) => x.id === id);
  if (!e) throw Object.assign(new Error(`no engine ${id}`), { status: 404 });
  const i = inst();
  const probePlan = id === 'agy' ? agyProbePlan(i) : null;
  const sec = await kriya().oneState().then((s) => s.nativeSecurity ?? null).catch(() => null);
  return { ...e, probe: id === 'agy' ? { guarded: !!probePlan, plan: planSummary(probePlan), homeHash: null } : null, guard: sec?.engines?.find((x) => x.id === id) ?? null, guardState: sec?.guard ?? null };
}

async function sessionView(name = 'master') {
  const i = inst();
  const g = sessionGuard(i, name);
  const m = await kriya().master();
  return { engine: m?.harness ?? null, model: m?.model ?? null, modelId: m?.modelId ?? null, status: m?.status ?? null, contextPct: m?.contextPct ?? null, costUsd: m?.costUsd ?? null, processTree: g.processTree, usage: usageOf(name), pane: g.pane };
}

async function throwaway(engine) {
  const home = path.join(lp.throwawayDir, engine);
  // a sign-in FILE, not just the CLI's folder (agy creates ~/.gemini/antigravity-cli on its first run, signed in or not)
  const ready = keyringInventory({ home, codexHome: path.join(home, '.codex') }).some((i) => i.engine === engine && i.store === 'file' && i.name.startsWith(home));
  // agy's keyring item and Claude's macOS Keychain item are per OS user, not per home (REPORT §6.2)
  const perUser = (engine === 'agy' && process.platform !== 'linux') || (engine === 'claude' && process.platform === 'darwin');
  return { engine, home, ready, keyringIsThrowaway: !perUser };
}

// ---------------------------------------------------------------- routes

const routes = [
  ['GET', /^\/lab\/state$/, () => state()],
  ['GET', /^\/lab\/engines$/, (_m, q) => engines(q.get('fresh') === '1')],
  ['GET', /^\/lab\/engines\/(\w+)$/, (m, q) => engineDetail(m[1], q.get('fresh') === '1')],
  ['POST', /^\/lab\/engines\/(\w+)\/status-in-session-guard$/, (m, _q, b) => statusInSessionGuard(inst(), m[1], { session: b.session || 'master' })],
  ['POST', /^\/lab\/engines\/(\w+)\/status-outside$/, (m, _q, b) => statusOutside(m[1], b.home ? { home: b.home } : {})],
  ['GET', /^\/lab\/guard\/([\w.-]+)$/, (m) => {
    const g = sessionGuard(inst(), m[1]);
    return { ...g, shellPlan: planSummary(g.shellPlan), enginePlan: planSummary(g.enginePlan), shellPlanRaw: g.shellPlan ? hash8(JSON.stringify(g.shellPlan)) : null };
  }],
  ['GET', /^\/lab\/parity-snapshot$/, (_m, q) => paritySnapshot(q.get('instance') ? { ...instancePaths({ name: q.get('instance'), dataDir: q.get('data') || lp.dataDir }), appRoot: q.get('appRoot') || '' } : inst(), q.get('session') || 'master')],
  ['GET', /^\/lab\/pane\/([\w.-]+)$/, (m, q) => ({ text: redactText(paneText(inst().tmuxSocket, `upa-${m[1]}`, Number(q.get('lines') || 200))) })],
  ['GET', /^\/lab\/keyring-inventory$/, (_m, q) => keyringInventory(q.get('home') ? { home: q.get('home'), codexHome: path.join(q.get('home'), '.codex') } : {})],
  ['GET', /^\/lab\/sessions\/([\w.-]+)$/, (m) => sessionView(m[1])],
  ['POST', /^\/lab\/sessions\/master\/clear$/, () => kriya().clear()],
  ['POST', /^\/lab\/sessions\/master\/compact$/, () => kriya().compact()],
  ['POST', /^\/lab\/chat$/, async (_m, _q, b) => {
    const before = await kriya().master().catch(() => null);
    const msg = await kriya().chat(String(b.text || ''));
    turns.set(msg.id, { t0: Date.now(), costBefore: before?.costUsd ?? null, usageBefore: usageOf() });
    event({ src: 'chat', turnId: msg.id, chars: String(b.text || '').length });
    return { turnId: msg.id };
  }],
  ['GET', /^\/lab\/turn\/([\w.-]+)$/, async (m) => {
    const t = await kriya().turn(m[1]);
    const meta = turns.get(m[1]);
    if (t.done) {
      const usage = usageOf();
      const cost = t.master?.costUsd ?? null;
      const res = { ...t, ms: meta ? Date.now() - meta.t0 : null, usage, costUsd: cost, costDeltaUsd: cost !== null && meta?.costBefore !== null && meta?.costBefore !== undefined ? +(cost - meta.costBefore).toFixed(6) : null, contextPct: t.master?.contextPct ?? null };
      event({ src: 'turn', turnId: m[1], ok: !t.error, ms: res.ms, costDeltaUsd: res.costDeltaUsd });
      return res;
    }
    return t;
  }],
  ['POST', /^\/lab\/engine\/switch$/, (_m, _q, b) => kriya().switchEngine(b.engine, b.model, b.effort ?? 'low', { wait: b.wait !== false })],
  ['GET', /^\/lab\/security$/, async () => (await kriya().oneState()).nativeSecurity ?? null],
  ['GET', /^\/lab\/one-state$/, async () => {
    const st = await kriya().state();
    return { history: (st.chat || []).map((x) => ({ id: x.id, role: x.role, ts: x.ts })), engines: await engines(false), master: st.master };
  }],
  ['GET', /^\/lab\/screenshot$/, async (_m, q) => {
    const target = q.get('target') || 'electron';
    if (target.startsWith('pane:')) return { kind: 'text', data: redactText(paneText(inst().tmuxSocket, `upa-${target.slice(5)}`, 300)) };
    const k = kriya();
    if (!k.cookie) await k.signIn();
    return screenshot({ appRoot: inst().appRoot, base: k.base, cookie: k.cookie });
  }],
  ['GET', /^\/lab\/window$/, () => windowInfo(inst().appRoot)],
  ['POST', /^\/lab\/ui\/click$/, (_m, _q, b) => click({ appRoot: inst().appRoot, selector: b.selector, confirm: !!b.confirm })],
  ['POST', /^\/lab\/app\/install$/, (_m, _q, b) => install({ artifact: b.artifact, overwrite: b.overwrite !== false })],
  ['POST', /^\/lab\/app\/launch$/, () => launch()],
  ['POST', /^\/lab\/app\/quit$/, (_m, _q, b) => quit({ stopBackend: !!b.stopBackend })],
  ['POST', /^\/lab\/app\/stop-backend$/, () => ({ stopped: stopBackendNow() })],
  ['POST', /^\/lab\/app\/start-backend$/, () => ({ started: startBackendNow() })],
  ['GET', /^\/lab\/artifact-info$/, (_m, q) => artifactInfo(q.get('path'))],
  ['POST', /^\/lab\/signin$/, (_m, _q, b) => kriya().signIn(b)],
  ['POST', /^\/lab\/fault$/, (_m, _q, b) => injectFault(inst(), b)],
  ['GET', /^\/lab\/throwaway\/(\w+)$/, (m) => throwaway(m[1])],
  ['GET', /^\/lab\/events$/, (_m, q) => {
    const since = q.get('since') || '';
    const lines = fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.ts > since) : [];
    let log = '';
    try {
      log = fs.readFileSync(path.join(inst().logsDir, 'server.log'), 'utf8').split('\n').slice(-Number(q.get('logLines') || 80)).join('\n');
    } catch {
      /* none */
    }
    return { events: lines, serverLogTail: redactText(log) };
  }],
];

export function startSidecar({ port = 0 } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const server = http.createServer(async (req, res) => {
    const send = (code, v) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(v));
    };
    const addr = server.address();
    const host = String(req.headers.host || '');
    if (host !== `127.0.0.1:${addr.port}` && host !== `localhost:${addr.port}`) return send(421, { error: 'loopback only' });
    if (req.headers.origin) return send(403, { error: 'no browsers' });
    const auth = String(req.headers.authorization || '');
    const want = `Bearer ${token}`;
    if (auth.length !== want.length || !crypto.timingSafeEqual(Buffer.from(auth), Buffer.from(want))) return send(401, { error: 'bearer token required (lab-control/token)' });
    const url = new URL(req.url, `http://${host}`);
    const route = routes.find(([m, re]) => m === req.method && re.test(url.pathname));
    if (!route) return send(404, { error: `no route ${req.method} ${url.pathname}` });
    let body = {};
    if (req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {
        return send(400, { error: 'body must be JSON' });
      }
    }
    try {
      const v = await route[2](url.pathname.match(route[1]), url.searchParams, body);
      send(200, v ?? null);
    } catch (e) {
      event({ src: 'error', route: url.pathname, error: e.message });
      send(e.status || 500, { error: redactText(e.message) });
    }
  });
  return new Promise((resolve) =>
    server.listen(port, '127.0.0.1', () => {
      const p = server.address().port;
      writePrivate(path.join(lp.controlDir, 'token'), token + '\n');
      writePrivate(path.join(lp.controlDir, 'control.json'), JSON.stringify({ port: p, pid: process.pid, flavor: 'lab', instance: lp.name, startedAt: new Date().toISOString() }, null, 2) + '\n');
      event({ src: 'sidecar', started: p, pid: process.pid });
      resolve({ server, port: p, token });
    }),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--port');
  const { port } = await startSidecar({ port: i > 0 ? Number(process.argv[i + 1]) : 0 });
  console.log(`kriya-lab-sidecar listening on 127.0.0.1:${port} (control: ${path.join(lp.controlDir, 'control.json')})`);
}
