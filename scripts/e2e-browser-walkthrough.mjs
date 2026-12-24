#!/usr/bin/env node
// E2E-BR1 · the release's real-device browser walkthrough, per engine (docs/RELEASING.md, step 5b). Against a RUNNING
// Kriya One, for each master engine signed in there (claude, codex, agy; "SKIP: not signed in" otherwise), it:
//   switches the master to that engine (POST /api/one/engine, and POST /api/one/restart when the panel would),
//   starts a fresh conversation (POST /api/master/clear), asks in plain words
//     "Open https://example.com in the web browser, click the 'Learn more' link, and tell me the page title and
//      the first heading."
//   and waits (3 min at most) for the reply. PASS when the turn shows web-browser tool calls, browser_open and a
//   click (browser_act), none of them failed; the reply names the IANA page (/IANA|Example Domains/i); and the tool
//   wrote its data folder (<agent>/tool-data/web-browser: browserd.log when the browser started in this run, else the
//   files it writes on every page, active.json / event.json). NAT-TD1 shipped in 0.5.0 because no release check made
//   a guarded engine drive a Kriya tool: this one does, on every OS and engine.
// The master engine that was chosen before is put back at the end. Results: e2e-browser-<time>.json and .md in --out;
// on a FAIL also the turn's tool steps, the error events, the console tail and the engine's own tool errors.
//
//   node scripts/e2e-browser-walkthrough.mjs --auto [--list] [--yes] [--engines claude,codex,agy] [--out DIR]
//   node scripts/e2e-browser-walkthrough.mjs --instance ~/Kriya/assistant [--engines claude,codex,agy] [--out DIR]
//   node scripts/e2e-browser-walkthrough.mjs --url http://127.0.0.1:8810 --password … --home ~/Kriya/assistant/agent
//   node scripts/e2e-browser-walkthrough.mjs --list [--instance … | --auto]   the plan and the engines' sign-in, changes nothing
//   node scripts/e2e-browser-walkthrough.mjs --help                           copy-pasteable Mac and Windows commands
//
// --auto             find the default Kriya One native install on this Mac, Windows or Linux computer (~/Kriya/assistant)
//
// --instance DIR     a native install's folder (kriya-one.env: KRIYA_ONE_PORT or UPA_PORT, else 8810; UPA_HOME; CRLF on
//                    Windows is fine, e.g. --instance %USERPROFILE%\Kriya\assistant); the sign-in cookie is made from
//                    its settings key (<UPA_HOME>/.one/one.json cookieKey) — run it as the install's user
// --url, --password  (or KRIYA_URL, KRIYA_PASSWORD) any instance, signed in with its password; --home its agent folder
// --key KEY          (or KRIYA_SETTINGS_KEY) the settings key instead of the password
// --timeout S        per engine (default 180)    --yes   no 5 s pause before the conversation is cleared
// It clears the master's conversation once per engine (the memory files stay): run it on a throwaway install or one
// whose chat you don't need. No dependencies beyond Node 22+.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const PROMPT = "Open https://example.com in the web browser, click the 'Learn more' link, and tell me the page title and the first heading.";
export const ENGINES = ['claude', 'codex', 'agy'];
export const REPLY_RE = /IANA|Example Domains/i;
const OPEN_RE = /^browser_open$/;
const CLICK_RE = /^browser_(act|click)$/;
/** The panel port when the install's env file names none: kriya-native.ps1 / kriya-native.sh's default. */
export const DEFAULT_PORT = 8810;

const argv = process.argv.slice(2);
const has = (n) => argv.includes(n);
const arg = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const expand = (p) => (p && p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);

/** kriya-one.env → its values (KEY=value, quotes stripped, comments skipped). Windows writes it with CRLF
 *  (kriya-native.ps1); a BOM, if an editor added one, is skipped. */
export function readEnvFile(file) {
  const out = {};
  for (const l of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/** The sign-in cookie's value for a settings key (server/http.ts: HMAC-SHA256(key, "upa-auth")). */
export const cookieValue = (key) => crypto.createHmac('sha256', key).update('upa-auth').digest('hex');

/** The Kriya web-browser verb of an activity step (browser_open …), or null: every engine names it
 *  mcp__web-browser__<verb> (Antigravity too, since 0.5.0 RC3: ACT1); agy's older mcp_web-browser_<verb>. Not agy's
 *  own built-in browser (browser_click_element …) or a web fetch. */
export function browserVerb(step) {
  return String(step?.tool ?? '').match(/^mcp__?web-browser__?(browser_[a-z_]+)$/)?.[1] ?? null;
}

/** Did this turn drive the browser? Its activity steps ({tool, text, ok}) → the checks. */
export function judgeSteps(steps) {
  const browser = steps.filter((s) => browserVerb(s));
  const failed = browser.filter((s) => s.ok === false);
  return { browser, failed, opened: browser.some((s) => OPEN_RE.test(browserVerb(s)) && s.ok !== false), clicked: browser.some((s) => CLICK_RE.test(browserVerb(s)) && s.ok !== false) };
}

/** Files in the web-browser tool's data folder changed since `since` (ms), browserd.log first. */
export function toolDataWritten(agentHome, since) {
  const dir = path.join(agentHome, 'tool-data', 'web-browser');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { dir, browserdLog: false, written: [] };
  }
  const written = names.filter((n) => {
    try {
      return fs.statSync(path.join(dir, n)).mtimeMs >= since;
    } catch {
      return false;
    }
  });
  return { dir, browserdLog: written.includes('browserd.log'), written };
}

// ---------------------------------------------------------------- the instance

const portOf = (v) => {
  const n = Number.parseInt(String(v ?? '').trim(), 10);
  return Number.isInteger(n) && n >= 1024 && n <= 65000 ? n : null;
};

/** Where Kriya is and how to sign in: --instance DIR (its kriya-one.env; the port as kriya-native.ps1 / .sh and the
 *  desktop app read it: KRIYA_ONE_PORT, UPA_PORT, else 8810), or --url with --password / --key. */
export function resolveTarget(o = {}) {
  const inst = expand(o.instance || '');
  let url = o.url || '';
  let home = expand(o.home || '');
  let cookiePort = '';
  let key = o.key || '';
  if (inst) {
    let env = {};
    try {
      env = readEnvFile(path.join(inst, 'kriya-one.env'));
    } catch {}
    const port = portOf(env.KRIYA_ONE_PORT) ?? portOf(env.UPA_PORT) ?? DEFAULT_PORT;
    const bind = env.KRIYA_ONE_BIND === 'localhost' ? 'localhost' : '127.0.0.1';
    url ||= `http://${bind}:${port}`;
    home ||= env.UPA_HOME || env.KRIYA_AGENT_ROOT || path.join(inst, 'agent');
    cookiePort = String(port);
    if (!key) {
      try {
        key = JSON.parse(fs.readFileSync(path.join(home, '.one', 'one.json'), 'utf8')).cookieKey || '';
      } catch {}
    }
  }
  if (url && !cookiePort) cookiePort = new URL(url).port;
  return { url: url.replace(/\/$/, ''), home, key, password: o.password || '', cookiePort };
}

/** Discover the default Kriya One native install directory on macOS, Windows, or Linux (or '' if none found). */
export function discoverDefaultInstance({ homedir = os.homedir(), platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  const candidates = [path.join(homedir, 'Kriya', 'assistant')];
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(homedir, 'AppData', 'Local');
    candidates.push(path.join(local, 'Kriya', 'assistant'));
  }
  for (const dir of candidates) {
    if (exists(path.join(dir, 'kriya-one.env')) || exists(path.join(dir, 'agent', '.one', 'one.json'))) return dir;
  }
  return '';
}

const targetFromArgs = () => {
  const explicit = arg('--instance', process.env.KRIYA_INSTANCE || '');
  const instance = explicit || (has('--auto') ? discoverDefaultInstance() : '');
  return resolveTarget({
    instance,
    url: arg('--url', process.env.KRIYA_URL || ''),
    home: arg('--home', process.env.KRIYA_AGENT_HOME || ''),
    key: arg('--key', process.env.KRIYA_SETTINGS_KEY || ''),
    password: arg('--password', process.env.KRIYA_PASSWORD || ''),
  });
};

class Kriya {
  constructor(t) {
    this.base = t.url;
    this.t = t;
    this.cookie = t.key ? [`kriya_one_auth_${t.cookiePort}`, 'kriya_one_auth'].map((n) => `${n}=${cookieValue(t.key)}`).join('; ') : '';
  }
  async login() {
    if (this.cookie || !this.t.password) return;
    const r = await fetch(`${this.base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ password: this.t.password }) });
    const set = r.headers.get('set-cookie');
    if (!set || /failed/.test(r.headers.get('location') ?? '')) throw new Error(`sign-in refused (${r.status})`);
    this.cookie = set.split(';')[0];
  }
  /** The panel token: issued on a page navigation (node:http sends the Sec-Fetch-* that fetch() may drop). */
  panel() {
    return new Promise((ok, no) =>
      http
        .get(`${this.base}/setup`, { headers: { cookie: this.cookie, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (r) => {
          let s = '';
          r.setEncoding('utf8');
          r.on('data', (c) => (s += c));
          r.on('end', () => ok(s.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? ''));
        })
        .on('error', no),
    );
  }
  async get(p) {
    const r = await fetch(this.base + p, { headers: { cookie: this.cookie } });
    if (!r.ok) throw new Error(`GET ${p}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
  }
  async post(p, body = {}, panel = p.startsWith('/api/one/')) {
    const headers = { cookie: this.cookie, 'content-type': 'application/json', ...(panel ? { 'x-upa-panel': await this.panel() } : {}) };
    const r = await fetch(this.base + p, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`POST ${p}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json().catch(() => ({}));
  }
  async status() {
    try {
      const r = await fetch(`${this.base}/api/one/status`, { signal: AbortSignal.timeout(3000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.log(...a);

/** Choose `engine` (and restart when the panel would); resolves once the running engine is it. */
async function switchEngine(k, engine, model = '', effort = 'medium') {
  const r = await k.post('/api/one/engine', { id: engine, model, effort });
  if (r.restart) {
    say(`  restarting Kriya onto ${engine} …`);
    await k.post('/api/one/restart', {});
    await sleep(3000);
  }
  const until = Date.now() + 180_000;
  for (;;) {
    const s = await k.status();
    if (s?.engine === engine) return;
    if (Date.now() > until) throw new Error(`Kriya did not come back on ${engine} within 3 min (status: ${JSON.stringify(s)})`);
    await sleep(2000);
  }
}

async function waitIdle(k, ms) {
  const until = Date.now() + ms;
  for (;;) {
    const st = await k.get('/api/state').catch(() => null);
    const m = st?.master;
    if (m && !m.op && m.status !== 'working' && !(m.inbox > 0)) return st;
    if (Date.now() > until) return st;
    await sleep(1500);
  }
}

/** An error as words: a string, or an object's message (agy's {type, message}), never "[object Object]". */
export function errorWords(e) {
  if (e == null) return '';
  if (typeof e === 'string') return e;
  if (typeof e === 'object') return String(e.message ?? e.error ?? e.detail ?? JSON.stringify(e));
  return String(e);
}

/** The engine's own record of a failed tool call (agy/codex steps.jsonl), the last few of this turn (events seen at
 *  or after `since`, ms): an earlier turn's errors are not this run's. agy's MCP calls are named server.tool. */
export function engineToolErrors(home, engine, since = 0) {
  const out = [];
  try {
    if (engine !== 'claude') {
      const lines = fs.readFileSync(path.join(home, 'state', 'sessions', 'master', 'steps.jsonl'), 'utf8').trim().split(/\r?\n/).slice(-2000);
      for (const l of lines) {
        let rec;
        try {
          rec = JSON.parse(l);
        } catch {
          continue;
        }
        if (rec?.k !== 'ev' || !(Number(rec.t) >= since)) continue;
        const e = rec.e;
        const s = e?.step_update;
        if (s?.tool_info?.error || (s?.step_type === 'tool' && s?.state === 'ERROR')) {
          const p = s.tool_info?.parameters ?? {};
          const name = (s.tool_name ?? s.tool_info?.name) === 'call_mcp_tool' && p.ServerName ? `${p.ServerName}.${p.ToolName}` : (s.tool_name ?? s.tool_info?.name ?? 'tool');
          out.push(`${name}: ${errorWords(s.tool_info?.error ?? s.tool_info?.output ?? 'failed').slice(0, 400)}`);
        }
        if (e?.event === 'result' && e.result?.status && e.result.status !== 'SUCCESS') out.push(`turn: ${e.result.status} ${errorWords(e.result.error).slice(0, 300)}`);
        const item = e?.item ?? e?.msg;
        if (item && /error/i.test(String(item.status ?? item.type ?? '')) && /browser/.test(JSON.stringify(item))) out.push(JSON.stringify(item).slice(0, 400));
      }
    }
  } catch {}
  return out.slice(-10);
}

async function runEngine(k, t, engine, timeoutS) {
  const r = { engine, result: 'FAIL', checks: {}, reply: '', steps: [], errors: [], startedAt: new Date().toISOString(), seconds: 0 };
  const t0 = Date.now();
  try {
    await switchEngine(k, engine);
    await waitIdle(k, 30_000);
    await k.post('/api/master/clear', {});
    await waitIdle(k, 60_000);
    const since = Date.now();
    const sent = (await k.post('/api/chat', { text: PROMPT })).message;
    const sentTs = Date.parse(sent?.ts ?? new Date(since).toISOString());
    const until = since + timeoutS * 1000;
    let reply = null;
    let errorEvents = [];
    let steps = [];
    for (;;) {
      const st = await k.get('/api/state');
      const after = (st.chat ?? []).filter((m) => Date.parse(m.ts) >= sentTs && m.id !== sent?.id);
      steps = after.filter((m) => m.role === 'activity').flatMap((m) => m.meta?.steps ?? []);
      errorEvents = after.filter((m) => m.role === 'event' && m.meta?.error).map((m) => m.text);
      reply = after.filter((m) => m.role === 'assistant' && !m.meta?.progress).at(-1) ?? null;
      const m = st.master ?? {};
      const settled = m.status !== 'working' && !m.op && !(m.inbox > 0);
      if ((reply || errorEvents.length) && settled) break;
      if (Date.now() > until) {
        r.errors.push(`no finished reply within ${timeoutS} s (master: ${m.status}${m.problem ? `, ${m.problem}` : ''})`);
        break;
      }
      await sleep(2000);
    }
    const j = judgeSteps(steps);
    const data = t.home ? toolDataWritten(t.home, since) : null;
    r.reply = reply?.text ?? '';
    r.steps = steps;
    r.errors.push(...errorEvents, ...j.failed.map((s) => `${s.tool} failed: ${s.text}`));
    r.checks = {
      browserOpen: j.opened,
      click: j.clicked,
      noToolError: j.failed.length === 0 && errorEvents.length === 0,
      replyNamesIana: REPLY_RE.test(r.reply),
      toolDataWritten: data ? data.written.length > 0 : null,
      browserdLogWritten: data ? data.browserdLog : null,
    };
    r.toolData = data;
    const pass = r.checks.browserOpen && r.checks.click && r.checks.noToolError && r.checks.replyNamesIana && r.checks.toolDataWritten === true;
    r.result = pass ? 'PASS' : 'FAIL';
    if (!pass) {
      r.consoleTail = await k
        .get('/api/master/screen')
        .then((s) => String(s.screen ?? '').split('\n').slice(-80).join('\n'))
        .catch((e) => `(no console: ${e.message})`);
      if (t.home) r.engineToolErrors = engineToolErrors(t.home, engine, since);
    }
  } catch (e) {
    r.errors.push(errorWords(e?.message ?? e));
  }
  r.seconds = Math.round((Date.now() - t0) / 1000);
  return r;
}

function writeReport(out, report) {
  fs.mkdirSync(out, { recursive: true });
  const stamp = report.startedAt.replace(/[:.]/g, '-');
  const json = path.join(out, `e2e-browser-${stamp}.json`);
  const md = path.join(out, `e2e-browser-${stamp}.md`);
  fs.writeFileSync(json, JSON.stringify(report, null, 2) + '\n');
  const yes = (v) => (v === true ? '✓' : v === false ? '✗' : '–');
  const lines = [
    `# Browser walkthrough · ${report.instance} · ${report.startedAt}`,
    '',
    `Kriya ${report.version ?? '?'} on ${report.platform}. Prompt: “${PROMPT}”`,
    '',
    '| Engine | Result | browser_open | click | no tool error | reply names IANA | tool-data written (browserd.log) | s |',
    '|---|---|---|---|---|---|---|---|',
    ...report.engines.map((e) => (e.result === 'SKIP' ? `| ${e.engine} | SKIP: ${e.why} | | | | | | |` : `| ${e.engine} | **${e.result}** | ${yes(e.checks.browserOpen)} | ${yes(e.checks.click)} | ${yes(e.checks.noToolError)} | ${yes(e.checks.replyNamesIana)} | ${yes(e.checks.toolDataWritten)} (${yes(e.checks.browserdLogWritten)}) | ${e.seconds} |`)),
    '',
    `Master engine restored to: ${report.restored ?? 'not changed'}`,
  ];
  for (const e of report.engines.filter((x) => x.result === 'FAIL')) {
    lines.push('', `## ${e.engine}: FAIL`, '', `Failed checks: ${Object.entries(e.checks ?? {}).filter(([n, v]) => v === false && n !== 'browserdLogWritten').map(([n]) => n).join(', ') || '(none: see the errors)'}`, '', '**Errors**', '', ...e.errors.map((x) => `- ${x}`), '', '**Tool steps**', '', ...e.steps.map((s) => `- ${s.tool}${s.ok === false ? ' ✗' : ''}: ${s.text}`), '', '**Reply**', '', '```', e.reply || '(none)', '```');
    if (e.engineToolErrors?.length) lines.push('', '**The engine’s tool errors**', '', ...e.engineToolErrors.map((x) => `- ${x}`));
    if (e.consoleTail) lines.push('', '**Console tail**', '', '```', e.consoleTail, '```');
  }
  fs.writeFileSync(md, lines.join('\n') + '\n');
  return { json, md };
}

async function main() {
  if (has('--help') || has('-h')) {
    say(`Kriya One · Real-device browser walkthrough (NAT-E2EWALK2)

Runs against a running, signed-in Kriya One install on macOS, Windows or Linux.
For each signed-in engine (claude, codex, agy), it opens https://example.com,
clicks 'Learn more', checks the IANA reply and verifies tool-data/web-browser writes.

Quick start (macOS / Linux):
  node scripts/e2e-browser-walkthrough.mjs --auto --list
  node scripts/e2e-browser-walkthrough.mjs --auto --yes --out ./e2e-browser-out

Quick start (Windows PowerShell / Command Prompt):
  node scripts\\e2e-browser-walkthrough.mjs --auto --list
  node scripts\\e2e-browser-walkthrough.mjs --auto --yes --out .\\e2e-browser-out

Options:
  --auto              Auto-detect ~/Kriya/assistant (or %USERPROFILE%\\Kriya\\assistant)
  --instance DIR      Use a specific native install folder (e.g. ~/Kriya/relcheck)
  --url URL           Target a server URL directly (with --password or --key and --home)
  --engines LIST      Comma-separated engines (default: claude,codex,agy)
  --list              Show which engines are signed in and exit without changing anything
  --yes               Skip the 5 s countdown before clearing the conversation
  --timeout S         Seconds per engine (default: 180)
  --out DIR           Report output folder (default: e2e-browser-out)`);
    return;
  }
  const t = targetFromArgs();
  const list = has('--list');
  const wanted = arg('--engines', ENGINES.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  const timeoutS = Number(arg('--timeout', '180'));
  const out = path.resolve(expand(arg('--out', 'e2e-browser-out')));
  say(`e2e-browser-walkthrough: engines ${wanted.join(', ')}, ${timeoutS} s each`);
  say(`  prompt: ${PROMPT}`);
  say(`  pass: browser_open + browser_act ok, no tool error, the reply matches ${REPLY_RE}, ${t.home ? path.join(t.home, 'tool-data', 'web-browser') : '<agent>/tool-data/web-browser'} written`);
  if (!t.url) {
    if (list) return say('  (no instance given: --auto, --instance DIR or --url; nothing else to list)');
    throw new Error('which Kriya? Pass --auto (auto-detect ~/Kriya/assistant), --instance DIR, or --url with --password / --key');
  }
  const k = new Kriya(t);
  await k.login();
  if (!k.cookie) throw new Error('no settings key or password: --key / --password, or --instance run as the install’s user');
  const st0 = await k.status();
  if (!st0) throw new Error(`no Kriya answering at ${t.url}`);
  const oneState = await k.get('/api/one/state').catch(() => ({}));
  const chosen = oneState.engine?.chosen ?? { id: st0.engine, model: '', effort: 'medium' };
  const engines = (await k.get('/api/one/engines?refresh=1')).engines ?? [];
  const how = await k.get('/api/one/restart').catch(() => ({}));
  say(`  instance ${t.url} (agent ${t.home || '?'}), running engine ${st0.engine}, chosen ${chosen.id}${chosen.model ? ` · ${chosen.model}` : ''}; restarts by ${how.how ?? '?'}`);
  const plan = wanted.map((id) => {
    const e = engines.find((x) => x.id === id);
    const why = !e ? 'not offered here' : !e.available ? `not installed (${e.why ?? 'no CLI'})` : e.signedIn !== true ? 'not signed in' : '';
    say(`  ${id}: ${why ? `SKIP: ${why}` : `will run (${e.label ?? id}${e.version ? ` ${e.version}` : ''})`}`);
    return { id, why };
  });
  if (list) return;
  if (!has('--yes')) {
    say('  this clears the master’s conversation once per engine (memory stays); Ctrl-C now to stop …');
    await sleep(5000);
  }
  const report = { instance: t.url, platform: `${process.platform}-${process.arch}`, version: (await fetch(`${t.url}/healthz`).then((r) => r.json()).catch(() => ({}))).version ?? null, startedAt: new Date().toISOString(), prompt: PROMPT, original: chosen, engines: [], restored: null };
  try {
    for (const p of plan) {
      if (p.why) {
        report.engines.push({ engine: p.id, result: 'SKIP', why: p.why });
        continue;
      }
      say(`▶ ${p.id}`);
      const r = await runEngine(k, t, p.id, timeoutS);
      report.engines.push(r);
      say(`  ${r.result === 'PASS' ? '✓' : '✗'} ${p.id}: ${r.result} in ${r.seconds} s ${JSON.stringify(r.checks)}${r.errors.length ? `\n    ${r.errors.join('\n    ')}` : ''}`);
    }
  } finally {
    try {
      const now = await k.status();
      if (now?.engine !== chosen.id || report.engines.some((e) => e.result !== 'SKIP')) {
        await switchEngine(k, chosen.id, chosen.model ?? '', chosen.effort ?? 'medium');
        report.restored = `${chosen.id}${chosen.model ? ` · ${chosen.model}` : ''}`;
      }
    } catch (e) {
      report.restored = `FAILED: ${e.message}`;
    }
    const files = writeReport(out, report);
    say(`  results: ${files.md}\n           ${files.json}`);
  }
  const failed = report.engines.filter((e) => e.result === 'FAIL').length;
  say(failed ? `FAIL: ${failed} engine(s)` : report.engines.some((e) => e.result === 'PASS') ? 'PASS' : 'nothing ran (every engine skipped)');
  process.exitCode = failed ? 1 : report.engines.some((e) => e.result === 'PASS') ? 0 : 2;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('e2e-browser-walkthrough.mjs')) {
  main().catch((e) => {
    console.error(`e2e-browser-walkthrough: ${e.message}`);
    process.exit(2);
  });
}
