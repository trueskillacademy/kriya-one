// test/real-env/lib/lab.mjs: the client of the Kriya One Lab control sidecar (REPORT nat-sim-vs-real-gaps §6) and the
// helpers every REAL-ENV test shares: record() → results.jsonl, shot() → screenshots/, waitFor(), realTurn() (budgeted),
// needs() (a skip with its reason).
//
// The sidecar runs outside the app (run.mjs starts it): ~/KriyaLab/lab-control/control.json has its port, and
// ~/KriyaLab/lab-control/token (0600, new on every start) its bearer token.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { addTurn, assertBudget, tokensAllowed, tokensIn } from './budget.mjs';

export const LAB_DIR = process.env.KRIYA_LAB_DIR || path.join(os.homedir(), 'KriyaLab');
export const CONTROL = path.join(LAB_DIR, 'lab-control');
export const OUT = process.env.REAL_ENV_OUT || path.resolve('real-env-out');
fs.mkdirSync(path.join(OUT, 'screenshots'), { recursive: true });

const ctl = () => JSON.parse(fs.readFileSync(path.join(CONTROL, 'control.json'), 'utf8'));
const token = () => fs.readFileSync(path.join(CONTROL, 'token'), 'utf8').trim();

// node:http, not fetch: fetch (undici) gives up on a response whose headers take more than 300 s, and an engine
// switch to Codex / Antigravity may take longer than that (the sidecar waits for the master).
export function lab(method, route, body, { timeoutMs = 1_000_000 } = {}) {
  const { port } = ctl();
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: `/lab${route}`, method, headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json', ...(data ? { 'content-length': data.length } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`lab ${method} ${route} → ${res.statusCode}: ${text.slice(0, 400)}`));
        try {
          resolve(text ? JSON.parse(text) : null);
        } catch (e) {
          reject(e);
        }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`lab ${method} ${route}: no answer in ${timeoutMs} ms`)));
    req.on('error', reject);
    req.end(data ?? undefined);
  });
}
export const get = (route) => lab('GET', route);
export const post = (route, body = {}) => lab('POST', route, body);

/** Is the sidecar up? */
export async function sidecarUp() {
  try {
    await get('/window');
    return true;
  } catch {
    return false;
  }
}

/** Each check appends one line to results.jsonl; run.mjs turns that file into REPORT.md and report.html. */
export function record(id, ok, detail = {}) {
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify({ ts: new Date().toISOString(), host: os.hostname(), platform: `${process.platform}/${process.arch}`, tier: process.env.REAL_ENV_TIER || 'p0', id, ok, ...detail }) + '\n');
}

/** Saves a screenshot of the real Lab window (CDP), or the panel, or a tmux pane as text. */
export async function shot(name, target = 'electron') {
  try {
    const r = await get(`/screenshot?target=${encodeURIComponent(target)}`);
    const file = path.join(OUT, 'screenshots', `${name}.${r.kind === 'png' ? 'png' : 'txt'}`);
    fs.writeFileSync(file, r.kind === 'png' ? Buffer.from(r.data, 'base64') : r.data);
    return { file, via: r.via ?? 'pane', domHash: r.domHash ?? null };
  } catch (e) {
    record(`shot.${name}`, null, { skipped: `screenshot failed: ${e.message.slice(0, 200)}` });
    return null;
  }
}

export async function waitFor(fn, { timeoutMs = 120_000, everyMs = 1000, what = 'condition' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, everyMs));
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${what} (last: ${String(last?.message ?? JSON.stringify(last)).slice(0, 300)})`);
}

/** The cheapest model per engine (REAL_ENV_MODEL_<ENGINE> overrides). Codex: the account's default (ChatGPT sign-in). */
// The panel offers Claude's models by id (server/one.ts ENGINE_MODELS) and only "the CLI's default" for Codex and
// Antigravity; every engine takes effort "low", which REAL-ENV always uses.
export const CHEAP = {
  claude: process.env.REAL_ENV_MODEL_CLAUDE || 'claude-haiku-5-5',
  agy: process.env.REAL_ENV_MODEL_AGY || '',
  codex: process.env.REAL_ENV_MODEL_CODEX || '',
  local: '',
};
export const EFFORT = process.env.REAL_ENV_EFFORT || 'low';

/**
 * The cheapest real turn: a canary word, asked of the master; budgeted (REAL_ENV_TOKENS=1, REAL_ENV_BUDGET_USD,
 * REAL_ENV_TOKEN_BUDGET). Returns the turn ({ reply, ms, usage, costDeltaUsd, contextPct }).
 */
export async function realTurn(engine, { word = `canary-${Math.random().toString(36).slice(2, 8)}`, timeoutMs = 240_000, test = '' } = {}) {
  if (!tokensAllowed()) throw new Error('real turns need REAL_ENV_TOKENS=1');
  assertBudget(OUT);
  const before = await get('/sessions/master').catch(() => null);
  const t0 = Date.now();
  const { turnId } = await post('/chat', { text: `Reply with exactly this word and nothing else: ${word}` });
  const turn = await waitFor(
    async () => {
      const t = await get(`/turn/${turnId}`);
      return t.done ? t : null;
    },
    { timeoutMs, everyMs: 2000, what: `${engine} turn` },
  );
  const ms = Date.now() - t0;
  addTurn(OUT, { engine, test, costDeltaUsd: turn.costDeltaUsd, tokensBefore: tokensIn(before?.usage), tokensAfter: tokensIn(turn.usage), ms });
  record(`turn.${engine}`, !turn.error && new RegExp(word).test(turn.reply), { test, ms, costDeltaUsd: turn.costDeltaUsd, contextPct: turn.contextPct, error: turn.error ?? undefined });
  assert.equal(turn.error ?? null, null, `${engine}: the turn failed: ${turn.error}`);
  assert.match(turn.reply, new RegExp(word), `${engine}: reply should contain the canary word (got: ${String(turn.reply).slice(0, 200)})`);
  return { ...turn, ms };
}

/**
 * The master idle on `engine` after a switch. When it never gets there, says why: which harness process the master's
 * tmux pane still runs (a pane left from the previous engine makes Codex / Antigravity report "working": their
 * view() treats any upa-master session as a turn in progress).
 */
export async function masterOn(engine, { timeoutMs = 300_000, test = '' } = {}) {
  try {
    return await waitFor(() => get('/sessions/master').then((m) => (m.engine === engine && ['idle', 'attention'].includes(m.status) ? m : null)), { timeoutMs, everyMs: 3000, what: `the master idle on ${engine}` });
  } catch (e) {
    const m = await get('/sessions/master').catch(() => null);
    const paneHarness = (m?.processTree ?? []).map((p) => p.comm).find((c) => /^(claude|codex|agy|node)$/.test(c)) ?? null;
    const diag = { engine, status: m?.status ?? null, modelLabel: m?.model ?? null, pane: m?.pane ? { name: m.pane.name, cmd: m.pane.paneCmd } : null, paneHarness, stalePaneFromOtherEngine: !!paneHarness && paneHarness !== engine && !(engine === 'agy' && paneHarness === 'node') };
    record(`switch.${engine}.stuck`, false, { test, ...diag });
    throw new Error(`${e.message} · diagnosis: ${JSON.stringify(diag)}`);
  }
}

/** The working directory of a process, or null when it no longer exists. */
export function procCwd(pid) {
  try {
    if (process.platform === 'linux') return fs.readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return null;
  }
  return null; // macOS / Windows: the sidecar reports it in /state
}

/** Skip (not fail) a test this machine can't run, saying why: the report lists skips separately. */
export function needs(t, cond, why) {
  if (!cond) {
    record(t.name, null, { skipped: why });
    t.skip(why);
    return false;
  }
  return true;
}

/** Is the Lab instance up (healthy backend)? */
export async function labUp() {
  try {
    return (await get('/state')).healthy === true;
  } catch {
    return false;
  }
}
