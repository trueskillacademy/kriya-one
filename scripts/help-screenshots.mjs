#!/usr/bin/env node
// The Help's screenshots (web/help/img/*.webp, docs: web/help/README.md), taken from a real Kriya One with demo data:
//   node scripts/help-screenshots.mjs [--out DIR] [--extra DIR] [--keep]
// It starts this checkout's server (KRIYA_MODE=one, a fresh home in a temp folder, no agents: the stub master,
// UPA_STUB_MASTER), seeds made-up demo content (a week plan, a newsletter waiting for approval, memory, skills,
// workers; no real data, no secrets), signs in and captures each step in headless Chromium at 1440×900, light theme,
// as WebP (Chromium's own encoder: canvas.toDataURL('image/webp')). --extra DIR also saves the Help panel itself
// (light, dark, phone, the first-run highlight before and after, the guide's contents, ⋯ → Keyboard shortcuts and Settings →
// Code & files → VS Code, Settings → Devices with a joined machine and its dialog (Overview, Guard) and Settings →
// Assistant → Engines → Open source, Settings → Security & logins (Command jail, Secrets), and 0.4.14's Settings →
// Appearance, high-contrast chats, Memory → Changes, Code tools (gortex repos: it downloads gortex; Web DevTools),
// Machines' host-worker limit and File search's folder picker, in light and dark) for a report and the portal.
// Chromium: CHROMIUM_PATH, else the newest Playwright Chromium in ~/.cache/ms-playwright.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const OUT = path.resolve(arg('--out') ?? path.join(REPO, 'web', 'help', 'img'));
const EXTRA = arg('--extra') ? path.resolve(arg('--extra')) : null;
const KEEP = argv.includes('--keep');
// --sandbox: only Settings → Safety Shield → Command fence, light and dark, as this computer's OS guard really is (on Ubuntu
// 24.04+ without Kriya's AppArmor profile: the Linux sandbox step), into --extra as linux-sandbox-<theme>.webp.
const SANDBOX = argv.includes('--sandbox');
// --v057: only the screens new in 0.5.7 (NAT-HELPSHOTS1), light and dark, into --extra: hands-free (Settings → Voice,
// the calibration pop-up, voice-only mode's Hands-free / Tap to talk tabs), Settings → Voice → Dictation in any app
// (as the app shows it, with a stand-in for its bridge) and its pill, the Meeting Coach window and Settings → Meeting
// Coach, Settings → Updates → Roll back (and its question) and the Linux install.sh text, the clicker's full-screen
// actions in ⋯ → Keyboard shortcuts. A fake microphone (Chromium's) feeds the pop-up.
const V057 = argv.includes('--v057');
// --v059: only the OS view, light and dark, desktop and phone, into --extra: the question at the end of setup, the desktop,
// Files, Sheets, Presentation and Document with a made-up file each, and Add New App.
const V059 = argv.includes('--v059');
const W = 1440;
const H = 900;
const QUALITY = 0.8;

function chromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : [];
  for (const d of dirs) for (const sub of ['chrome-linux-arm64/chrome', 'chrome-linux64/chrome', 'chrome-linux/chrome']) if (fs.existsSync(path.join(base, d, sub))) return path.join(base, d, sub);
  throw new Error('no Chromium: set CHROMIUM_PATH');
}
const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-help-shots-'));
const HOME = path.join(ROOT, 'home');
const PASSWORD = 'demo password for screenshots';
const TOKEN = 'help-shots-master-token';
const PORT = await freePort();
let CPORT = await freePort();
while (CPORT === PORT) CPORT = await freePort();
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-help-shots-${PORT}`;

// ---------------------------------------------------------------- demo data (made up)

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
function seed() {
  // Owner-only, as an install writes them: a native server (KRIYA_RUNTIME=native) replaces the session token of a
  // state.json others can read, and the demo master's token would no longer work.
  process.umask(0o077);
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  const worker = (id, name, task, status, progress, result, model = 'sonnet', min = 30) => ({ id, name, task, approach: '', verification: '', folder: `/agent/workspaces/${id}`, model, effort: 'medium', tools: [], extraDirs: [], status, progress: progress.map(([m, text]) => ({ ts: ago(m), text })), result, pending: [], briefSent: true, nudges: 0, costUsd: 0.42, createdAt: ago(min), finishedAt: result ? ago(5) : null });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } },
    inbox: [], canvas: { items: [], focus: null }, approvals: [], carryOver: null,
    workers: [
      worker('w1', 'compare-note-apps', 'Compare three note-taking apps for a small team: price, offline use, sharing. One page with a recommendation.', 'done', [[28, 'Reading the pricing pages'], [16, 'Drafting the comparison table'], [6, 'Checked every price against its source']], { status: 'done', summary: 'Compared three apps; the comparison and a recommendation are on the canvas.', verification: 'Every price checked against the vendor page today.', outputs: [] }, 'sonnet', 34),
      worker('w2', 'tidy-expenses', 'Tidy the expenses sheet: one row per receipt, categories, a monthly total.', 'working', [[9, 'Read 46 receipts'], [3, 'Grouping them by category']], null, 'sonnet', 12),
    ],
  }, null, 2));
  // Files: an upload with the last request, and the result in Outputs (the shared folder, as in a real install).
  const SHARED = path.join(ROOT, 'shared');
  fs.mkdirSync(path.join(SHARED, 'Outputs'), { recursive: true });
  fs.mkdirSync(path.join(HOME, 'uploads'), { recursive: true });
  const upload = path.join(HOME, 'uploads', 'u1demo-receipts-november.csv');
  fs.writeFileSync(upload, 'date,shop,amount\n2026-11-02,Stationery shop,12.40\n2026-11-05,Train ticket,8.00\n');
  const out = path.join(SHARED, 'Outputs', 'expenses-november.csv');
  fs.writeFileSync(out, 'category,total\nTravel,96.00\nOffice,41.20\nFood,63.50\nTotal,200.70\n');
  const msgs = [
    ['user', 'Plan my week: three client calls, the newsletter on Thursday, and the gym on Monday, Wednesday and Friday.', 52],
    ['assistant', 'Here is your week on the canvas: **Week plan**. The calls are in the mornings, when you said you focus best, and Thursday afternoon is kept free for the newsletter.', 51],
    ['user', 'Draft this week\'s newsletter and ask me before it goes out.', 30],
    ['assistant', 'The draft is on the canvas (**Newsletter**, v2: a shorter intro and a clearer sign-up link). I have asked for your approval before it is sent to the 120 subscribers.', 28],
    ['user', 'Also make me a small habit tracker I can tick every day.', 16],
    ['assistant', 'Done: **Habit tracker** is a small app on the canvas. Tick a box and it remembers, even after a reload.', 15],
    ['user', 'Here are November\'s receipts. Make me an expenses sheet with a total per category.', 6, { attachments: [{ path: upload, name: 'receipts-november.csv' }] }],
    ['assistant', `Done: [Outputs/expenses-november.csv](/files?path=${encodeURIComponent(out)}) has 46 receipts in 3 categories, total 200.70. It is in your **Outputs** folder.`, 5],
  ];
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), msgs.map(([role, text, m, meta], i) => JSON.stringify({ id: `mdemo${i}`, ts: ago(m), role, text, ...(meta ? { meta } : {}) })).join('\n') + '\n');
  const mem = path.join(HOME, 'master', 'memory');
  fs.mkdirSync(mem, { recursive: true });
  fs.writeFileSync(path.join(mem, 'preferences.md'), '# Preferences\n\n- Short answers, with bullet points.\n- Mornings are for focused work; calls before 12:00.\n- The newsletter goes out on Thursdays, after my approval.\n- Write dates as 3 Dec 2026.\n');
  fs.writeFileSync(path.join(mem, 'projects.md'), '# Projects\n\n## Newsletter\nWeekly, about 120 subscribers. Tone: friendly, plain words, one call to action.\n\n## Habit tracker\nA canvas app: exercise, reading, water. Kept in the app itself.\n');
  const skill = (name, description, body) => {
    fs.mkdirSync(path.join(HOME, 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(HOME, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: "${description}"\nmetadata:\n  kriya-source: learned\n  kriya-updated: "${ago(60 * 24)}"\n---\n${body}\n`);
  };
  skill('weekly-newsletter', 'How to write and send the weekly newsletter: gather the week\'s news, draft in the house style, ask for approval, then send. Use every Thursday or when asked for the newsletter.', '# Weekly newsletter\n\n1. Collect the week\'s news from the chat and the task board.\n2. Draft: a two-line intro, three items, one call to action.\n3. Show it on the canvas and ask for approval.\n4. Send only after approval.');
  skill('week-plan', 'How to plan the user\'s week on the canvas: fixed events first, focus work in the mornings, exercise on Mon/Wed/Fri. Use when asked to plan a week.', '# Week plan\n\n1. Fixed events first.\n2. Calls in the mornings.\n3. A printable page on the canvas.');
}

// ---------------------------------------------------------------- the server

let server = null;
let log = '';
async function start() {
  for (const d of ['Docs', 'Outputs', 'Company/Invoices', 'Company/Contracts', 'projects']) fs.mkdirSync(path.join(ROOT, 'shared', d), { recursive: true });
  const fake = path.join(ROOT, 'fake-claude.mjs');
  // Its model list is a recorded answer (the header's chip and menu name the models).
  fs.writeFileSync(fake, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.354 (Claude Code)'); process.exit(0); }\nif (process.argv.includes('stream-json')) { console.log(${JSON.stringify(JSON.stringify({ type: 'control_response', response: { response: { models: JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'claude-models-2.1.354.json'), 'utf8')) } } }))}); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
  const claudeDir = path.join(ROOT, 'claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.writeFileSync(path.join(claudeDir, '.credentials.json'), '{"fake":true}');
  const env = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(CPORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '50', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: fake, CLAUDE_CONFIG_DIR: claudeDir, UPA_TMUX_SOCKET: SOCKET, UPA_SHARED_DIR: path.join(ROOT, 'shared'), UPA_FILE_ROOTS: path.join(ROOT, 'shared'), TZ: 'Asia/Kolkata' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_NAME', 'KRIYA_ONE_DISPLAY_NAME', 'KRIYA_ONE_ACCENT']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  server.stderr.on('data', (d) => (log += d));
  await new Promise((ok, no) => {
    server.stdout.on('data', (d) => ((log += d), String(log).includes('upa: http') && ok()));
    server.on('exit', (c) => no(new Error(`server exited ${c}: ${log}`)));
  });
}
function stop() {
  if (server) try { process.kill(-server.pid, 'SIGTERM'); } catch {}
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  if (!KEEP) fs.rmSync(ROOT, { recursive: true, force: true });
}
process.on('exit', stop);
process.on('SIGINT', () => process.exit(130));

let cookie = '';
function panelToken() {
  // A real navigation (Sec-Fetch-*): fetch() may not send those headers, node:http does.
  return new Promise((ok, no) =>
    http.get(`${BASE}/setup`, { headers: { cookie, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => ok(s.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? ''));
    }).on('error', no));
}
async function post(p, body) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { cookie, 'x-upa-panel': await panelToken(), 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  if (r.status >= 300) throw new Error(`${p}: ${r.status} ${await r.text()}`);
  return r.json().catch(() => ({}));
}
async function send(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: { cookie, 'x-upa-panel': await panelToken(), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`);
  return r.json().catch(() => ({}));
}
const verb = async (name, args) => {
  const r = await fetch(`${BASE}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`${name}: ${r.status} ${await r.text()}`);
  return r.json();
};

/** A made-up machine joined over /host/connect, as kriya-host would (its guard, engines and harnesses; no jobs). */
async function demoMachine(name) {
  const c = await post('/api/one/machines/join-code', { label: name, base: BASE });
  const info = { hostname: name, os: 'linux', arch: 'x86_64', version: fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim(), url: BASE, root: '/home/demo/.kriya-host/root' };
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.code, name, info }) });
  const j = await r.json();
  if (r.status !== 200) throw new Error(`join: ${r.status} ${JSON.stringify(j)}`);
  const ws = new WebSocket(`ws://localhost:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } });
  await new Promise((ok, no) => ((ws.onopen = () => ok()), (ws.onerror = () => no(new Error('ws refused')))));
  const caps = {
    cpus: 16, docker: true, gpus: [{ name: 'NVIDIA RTX 4090', memMiB: 24564 }], jobs: ['claude', 'codex', 'opencode', 'pi', 'qwen', 'task'], tmux: true,
    guard: { available: true, backend: 'landlock', reason: '', hint: '', landlockAbi: 7, bwrap: '', blocked: ['~/.ssh', '~/.gnupg', '~/.aws', '~/.config/gcloud', '~/.kriya-host'] },
    claude: { found: true, path: '/home/demo/.local/bin/claude', login: 'credentials', version: '2.1.322' },
    engines: [
      { id: 'claude', found: true, version: '2.1.322', signedIn: true, by: 'user' },
      { id: 'codex', found: true, version: '0.166.0', signedIn: true, by: 'user' },
      { id: 'opencode', found: true, version: '1.19.6', by: 'kriya' },
      { id: 'pi', found: false },
      { id: 'qwen', found: false },
    ],
    harnessSetup: { node: 'v24.1.0', npm: true, prefix: '/home/demo/.kriya-host/harnesses', native: true, gortex: '', installs: [] },
  };
  ws.send(JSON.stringify({ t: 'hello', info, caps }));
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.t === 'call') ws.send(JSON.stringify({ t: 'result', id: m.id, ok: true, result: null }));
  };
  await new Promise((ok) => setTimeout(ok, 500));
  return ws;
}

const page = (title, body, css = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:28px 32px;color:#1d2440;background:#fbfaf7}h1{font-size:24px;margin:0 0 4px}p.sub{color:#667;margin:0 0 18px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #e3e1da;padding:8px 10px;text-align:left;vertical-align:top}th{background:#f1efe8}td.call{background:#eef3ff}td.gym{background:#eefaf1}td.news{background:#fff5e6}${css}</style></head><body>${body}</body></html>`;

async function seedCanvas() {
  const day = (d, slots) => `<tr><th>${d}</th>${slots.map(([c, t]) => `<td class="${c}">${t}</td>`).join('')}</tr>`;
  await verb('canvas_show', { title: 'Week plan', note: 'First plan', html: page('Week plan', `<h1>Week plan</h1><p class="sub">Calls in the mornings, the newsletter on Thursday, the gym on Mon/Wed/Fri.</p><table><tr><th></th><th>Morning</th><th>Afternoon</th><th>Evening</th></tr>${[
    day('Mon', [['call', 'Client call: website review'], ['', 'Focus work'], ['gym', 'Gym']]),
    day('Tue', [['call', 'Client call: quarterly plan'], ['', 'Email and admin'], ['', '']]),
    day('Wed', [['', 'Focus work'], ['', 'Focus work'], ['gym', 'Gym']]),
    day('Thu', [['call', 'Client call: onboarding'], ['news', 'Write and send the newsletter'], ['', '']]),
    day('Fri', [['', 'Weekly review'], ['', 'Plan next week'], ['gym', 'Gym']]),
  ].join('')}</table>`) });
  const news = await verb('canvas_show', { title: 'Newsletter', note: 'First draft', markdown: '# This week at the studio\n\nHello! A short one this week.\n\n- New evening classes start on Monday.\n- The workshop on 12 December has five places left.\n- Thank you for 120 subscribers!\n\n[Sign up for the workshop](https://example.com)' });
  await verb('canvas_show', { item_id: news.item_id, title: 'Newsletter', note: 'Shorter intro, clearer sign-up link', markdown: '# This week at the studio\n\nHello! Three things this week.\n\n1. **New evening classes** start on Monday at 18:30.\n2. **The workshop on 12 December** has five places left.\n3. **Thank you** for 120 subscribers!\n\n**[Book your workshop place →](https://example.com)**\n\nSee you soon.' });
  await verb('canvas_show', { title: 'Habit tracker', note: 'A small app that remembers', html: page('Habit tracker', `<h1>Habit tracker</h1><p class="sub">Tick a box: it is saved in the app.</p><table id="t"></table><script>
const days=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'],habits=['Exercise','Read 20 min','Water 2 l'];const k='habits';const s=JSON.parse(localStorage.getItem(k)||'{"Exercise-Mon":1,"Read 20 min-Mon":1,"Water 2 l-Mon":1,"Exercise-Tue":0,"Read 20 min-Tue":1,"Water 2 l-Tue":1}');
const t=document.getElementById('t');t.innerHTML='<tr><th></th>'+days.map(d=>'<th>'+d+'</th>').join('')+'</tr>'+habits.map(h=>'<tr><th>'+h+'</th>'+days.map(d=>'<td><input type=checkbox data-k="'+h+'-'+d+'" '+(s[h+'-'+d]?'checked':'')+'></td>').join('')+'</tr>').join('');
t.onchange=e=>{s[e.target.dataset.k]=e.target.checked?1:0;localStorage.setItem(k,JSON.stringify(s))};</script>`, 'td{text-align:center}input{width:20px;height:20px}') });
  await verb('request_approval', { title: 'Send the newsletter to 120 subscribers', details: 'Newsletter v2: a shorter intro and a clearer sign-up link.', item_id: news.item_id });
  return news.item_id;
}

// ---------------------------------------------------------------- capture

const { chromium: pw } = await import('playwright-core');
let browser;
// The pictures show the folders as a user sees them (/shared/..., the app's folder), not this run's temporary copy and
// checkout: every page of every context rewrites the text that names them (shown only; what the pages send is untouched).
async function realPaths(context) {
  // This checkout's own folder (e.g. in the Linux sandbox step's command) reads as an installed app's (docs/install.md).
  await context.addInitScript((pairs) => {
    const swap = (t) => pairs.reduce((a, [from, to]) => a.split(from).join(to), t);
    const has = (t) => pairs.some(([from]) => t.includes(from));
    const fix = (n) => {
      if (n.nodeType === 3) {
        if (has(n.data)) n.data = swap(n.data);
      } else if (n.nodeType === 1) {
        for (const a of ['title', 'placeholder']) if (has(n.getAttribute?.(a) ?? '')) n.setAttribute(a, swap(n.getAttribute(a)));
        const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
        for (let t = w.nextNode(); t; t = w.nextNode()) if (has(t.data)) t.data = swap(t.data);
      }
    };
    new MutationObserver((ms) => { for (const m of ms) { if (m.type === 'characterData') fix(m.target); else m.addedNodes.forEach(fix); } })
      .observe(document, { subtree: true, childList: true, characterData: true });
  }, [[path.join(ROOT, 'shared'), '/shared'], [REPO, '/home/you/Kriya/app/current']]);
}

async function webp(page, png, file) {
  const url = await page.evaluate(async ({ b64, q }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/webp', q);
  }, { b64: png.toString('base64'), q: QUALITY });
  if (!url.startsWith('data:image/webp')) throw new Error('this Chromium cannot encode WebP');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
  console.log(`  ${path.relative(process.cwd(), file)}  ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
}
/** A soft ring around what the step is about (drawn in the page for the screenshot only). */
async function ring(page, selector, pad = 6) {
  await page.evaluate(({ selector, pad }) => {
    document.querySelectorAll('.shot-ring').forEach((x) => x.remove());
    for (const sel of [].concat(selector)) {
      const e = document.querySelector(sel);
      if (!e) continue;
      const r = e.getBoundingClientRect();
      const d = document.createElement('div');
      d.className = 'shot-ring';
      Object.assign(d.style, { position: 'fixed', left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px`, border: '3px solid #F5A524', borderRadius: '12px', boxShadow: '0 0 0 4px rgba(245,165,36,.25)', zIndex: 99999, pointerEvents: 'none' });
      document.body.append(d);
    }
  }, { selector, pad });
}
const noRing = (page) => page.evaluate(() => document.querySelectorAll('.shot-ring').forEach((x) => x.remove()));

async function main() {
  seed();
  if (V059) seedTasks();
  await start();
  const code = log.match(/setup code: ([\w-]+)/)?.[1];
  await post('/api/one/setup/password', { code, password: PASSWORD });
  await post('/api/one/setup/finish', {});
  // 0.4.14: the theme is kept for the user on the server and wins over a browser's copy: "Follow my system", so each
  // browser context below shows its own colorScheme (light for the steps, dark for the dark shots).
  await post('/api/one/appearance', { theme: 'system' });
  await seedCanvas();
  if (V059) return v059();
  // The steps show Classic; Kriya opens in the OS view.
  await post('/api/os/desk/view', { view: 'classic' });

  browser = await pw.launch({ executablePath: chromium() });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: 'light', deviceScaleFactor: 1 });
  await realPaths(ctx);
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('ts-theme', 'light');
    } catch {}
  });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  const chat = async () => {
    await p.goto(`${BASE}/`);
    await p.waitForSelector('body:not(.booting) #messages .msg, body:not(.booting) #messages > *', { timeout: 30_000 });
    await p.waitForSelector('#btn-help');
    await p.waitForTimeout(900);
  };
  const shot = async (id, sel) => {
    if (sel) await ring(p, sel);
    await p.waitForTimeout(250);
    await webp(p, await p.screenshot({ type: 'png' }), path.join(OUT, `${id}.webp`));
    await noRing(p);
  };
  const tab = (title) => p.locator('#item-tabs button', { hasText: title }).first().click().then(() => p.waitForTimeout(900));
  const menuView = async (label) => {
    await p.locator('.lp-more, #lp-more, button[aria-label="More"]').first().click();
    await p.locator('[role=menu] button, .lp-menu button', { hasText: label }).first().click();
    await p.waitForTimeout(900);
  };

  if (SANDBOX) {
    if (!EXTRA) throw new Error('--sandbox needs --extra DIR');
    await post('/api/one/prefs', { settingsMode: 'advanced' });
    const dctx = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: 'dark', storageState: await ctx.storageState() });
    await realPaths(dctx);
    await dctx.addInitScript(() => localStorage.setItem('ts-theme', 'dark'));
    for (const [q, theme] of [[p, 'light'], [await dctx.newPage(), 'dark']]) {
      await q.goto(`${BASE}/setup#settings/shield/jail`);
      await q.reload();
      await q.locator('[data-setting=jail]').first().waitFor({ timeout: 30_000 });
      await q.waitForTimeout(1200);
      await q.locator('[data-act=sandbox-check]').first().scrollIntoViewIfNeeded().catch(() => {});
      await q.waitForTimeout(400);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `linux-sandbox-${theme}.webp`));
    }
    return void (await browser.close());
  }
  if (V057) {
    if (!EXTRA) throw new Error('--v057 needs --extra DIR');
    await browser.close();
    await v057(await ctx.storageState().catch(() => null));
    return;
  }
  console.log('steps →', OUT);
  await chat();
  // Extra: the first-run highlight before Help is opened.
  if (EXTRA) {
    await webp(p, await p.screenshot({ type: 'png', clip: { x: W - 640, y: 0, width: 640, height: 120 } }), path.join(EXTRA, 'highlight-before.webp'));
    await webp(p, await p.screenshot({ type: 'png' }), path.join(EXTRA, 'chat-highlight-before.webp'));
  }
  await tab('Week plan');
  await shot('chat', ['#composer']);
  await shot('talk', ['#btn-talk']);
  await tab('Habit tracker');
  await shot('canvas', ['#item-tabs', '#canvas-body']);
  await tab('Newsletter');
  await shot('approvals', ['.approval-bar', '#messages .approval, #messages [class*=approval]']);
  await menuView('Memory');
  await p.locator('text=preferences.md').first().click().catch(() => {});
  await p.waitForTimeout(600);
  await shot('memory', ['#canvas-body']);
  await menuView('Workers');
  await p.locator('#canvas-body', { hasText: 'compare-note-apps' }).locator('text=compare-note-apps').first().click().catch(() => {});
  await p.waitForTimeout(700);
  await shot('workers', ['#canvas-body']);
  await chat();
  await tab('Week plan');
  await shot('files', ['#composer .attach', '#messages a[href*="expenses-november"]', '#messages a.att']);
  await p.goto(`${BASE}/setup`);
  await p.waitForSelector('a.tile');
  await p.waitForTimeout(600);
  await shot('settings', ['a.tile[href*="assistant"]', 'a.tile[href*="signins"]', 'a.tile[href*="voice"]']);
  // SET2: Skills and the device cards are Advanced settings (Express shows a "switch to Advanced" note over them).
  await post('/api/one/prefs', { settingsMode: 'advanced' });
  await p.goto(`${BASE}/setup#settings/work/skills`);
  await p.reload();
  await p.waitForSelector('[data-setting=skills]');
  await p.waitForTimeout(900);
  await shot('skills', ['[data-setting=skills]']);
  await p.goto(`${BASE}/setup#settings/devices/phone`);
  await p.waitForSelector('[data-setting=phone]');
  await p.waitForTimeout(900);
  await shot('devices', ['[data-setting=phone]']);

  if (EXTRA) {
    console.log('the Help panel →', EXTRA);
    await chat();
    await p.click('#btn-help');
    await p.waitForSelector('.help-step img');
    await p.waitForTimeout(1200);
    await webp(p, await p.screenshot({ type: 'png' }), path.join(EXTRA, 'help-light.webp'));
    await p.click('.help-tab[data-view=guide]');
    await p.waitForSelector('.help-toc a');
    await p.waitForTimeout(600);
    await webp(p, await p.screenshot({ type: 'png' }), path.join(EXTRA, 'guide-toc-light.webp'));
    await p.fill('.help-search-in', 'approve');
    await p.waitForSelector('.help-hits a');
    await p.waitForTimeout(400);
    await webp(p, await p.screenshot({ type: 'png' }), path.join(EXTRA, 'help-search.webp'));
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
    await webp(p, await p.screenshot({ type: 'png', clip: { x: W - 640, y: 0, width: 640, height: 120 } }), path.join(EXTRA, 'highlight-after.webp'));
    await p.reload();
    await p.waitForSelector('#btn-help');
    await p.waitForTimeout(800);
    await webp(p, await p.screenshot({ type: 'png' }), path.join(EXTRA, 'chat-highlight-after-reload.webp'));
    // Dark.
    await p.evaluate(() => localStorage.setItem('ts-theme', 'dark'));
    const dctx = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: 'dark', storageState: await ctx.storageState() });
    await realPaths(dctx);
    await dctx.addInitScript(() => localStorage.setItem('ts-theme', 'dark'));
    const d = await dctx.newPage();
    await d.goto(`${BASE}/`);
    await d.waitForSelector('#btn-help');
    await d.waitForTimeout(900);
    await d.click('#btn-help');
    await d.waitForSelector('.help-step img');
    await d.waitForTimeout(1200);
    await webp(d, await d.screenshot({ type: 'png' }), path.join(EXTRA, 'help-dark.webp'));
    await d.click('.help-tab[data-view=guide]');
    await d.waitForSelector('.help-toc a');
    await d.waitForTimeout(600);
    await webp(d, await d.screenshot({ type: 'png' }), path.join(EXTRA, 'guide-dark.webp'));
    // ⋯ → Keyboard shortcuts and Settings → Code & files → VS Code, light and dark.
    for (const [q, theme] of [[p, 'light'], [d, 'dark']]) {
      await q.goto(`${BASE}/`);
      await q.waitForSelector('#btn-more');
      await q.waitForTimeout(900);
      await q.click('#btn-more');
      await q.locator('.lp-menu [data-app="shortcuts"]').click();
      await q.locator('dialog.ks-dialog').waitFor();
      await q.waitForTimeout(500);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `shortcuts-${theme}.webp`));
      await q.goto(`${BASE}/setup#settings/code/vscode`);
      await q.locator('#vscode-bridge input[name=vscode-terminal-typing]').waitFor({ timeout: 30_000 });
      await q.locator('#vscode-bridge').scrollIntoViewIfNeeded();
      await q.waitForTimeout(600);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `vscode-settings-${theme}.webp`));
    }
    // A machine joined with Kriya Host (made up, speaking kriya-host's protocol): Settings → Devices with the machine's
    // row, its dialog (Overview, Guard), and Settings → Assistant → Engines → Open source, light and dark.
    const ws = await demoMachine('studio-pc');
    for (const [q, theme] of [[p, 'light'], [d, 'dark']]) {
      await q.goto(`${BASE}/setup#settings/devices/machines`); // SET2: Your computers → Map & computers
      const row = q.locator('#machines li.mc-row').first();
      await row.waitFor({ timeout: 30_000 });
      await q.waitForTimeout(900);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `devices-machines-${theme}.webp`));
      await row.locator('button.mc-row-trigger').click();
      const dlg = q.locator('dialog.mc-dialog[open]');
      await dlg.waitFor();
      await q.waitForTimeout(700);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `machine-dialog-overview-${theme}.webp`));
      await dlg.locator('[role=tab][data-tab=guard]').click();
      await q.waitForTimeout(600);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `machine-dialog-guard-${theme}.webp`));
      await q.keyboard.press('Escape');
      await q.goto(`${BASE}/setup#settings/assistant/engines`);
      const oss = q.locator('[data-setting=engines] [role=tab][data-tab=oss]');
      await oss.waitFor({ timeout: 30_000 });
      await oss.click();
      await q.waitForTimeout(1200);
      await q.locator('[data-setting=engines]').scrollIntoViewIfNeeded();
      await q.waitForTimeout(400);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `engines-open-source-${theme}.webp`));
    }
    ws.close();
    // Settings → Security & logins: the Protection card (the native OS guard's status) and Secrets with "Commands may
    // use this", light and dark.
    const putSecret = async (name, value) => {
      const r = await fetch(`${BASE}/api/one/secrets`, { method: 'PUT', headers: { cookie, 'x-upa-panel': await panelToken(), 'content-type': 'application/json' }, body: JSON.stringify({ name, value }) });
      if (!r.ok) throw new Error(`PUT /api/one/secrets ${name}: ${r.status} ${await r.text()}`);
    };
    await putSecret('GH_TOKEN', 'demo-not-a-real-token');
    await post('/api/one/secrets/commands', { name: 'GH_TOKEN', on: true });
    await putSecret('NEWSLETTER_API_KEY', 'demo-not-a-real-key');
    for (const [q, theme] of [[p, 'light'], [d, 'dark']]) {
      await q.goto(`${BASE}/setup#settings/security/jail`);
      await q.reload(); // a hash-only goto keeps the page (and its settings snapshot, without the secrets just added)
      const card = q.locator('[data-setting=jail]');
      await card.waitFor({ timeout: 30_000 });
      await q.waitForTimeout(900);
      await card.scrollIntoViewIfNeeded();
      await q.waitForTimeout(400);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `security-jail-secrets-${theme}.webp`));
    }
    // NETOPEN (0.4.17)'s "Network for commands" went with the container jail (native-only 0.5.0): no picture.
    // 0.4.14: Assistant → Engines → Workers use by default, with an Effort per kind, light and dark.
    await post('/api/one/engines/settings', { workerDefaults: { coding: { engine: 'claude', model: 'opus', effort: 'high' }, research: { engine: 'claude', model: 'sonnet', effort: 'medium' }, mechanical: { engine: 'claude', model: 'haiku', effort: 'low' } } }).catch((e) => console.log('worker defaults:', e.message));
    for (const [q, theme] of [[p, 'light'], [d, 'dark']]) {
      await q.goto(`${BASE}/setup#settings/assistant/engines`);
      await q.reload();
      const tab = q.locator('[data-setting=engines] [role=tab][data-tab=defaults]');
      await tab.waitFor({ timeout: 30_000 });
      await tab.click();
      await q.waitForTimeout(1200);
      await q.locator('[data-setting=engines]').scrollIntoViewIfNeeded();
      await q.waitForTimeout(400);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `engines-worker-effort-${theme}.webp`));
    }
    // 0.5.0: Sign-ins → AI accounts and AI engines & models → Signed-in engines (their Sign out buttons) and Voice →
    // Models (the models with their sizes), light and dark. (The Agent console's Verbose / Compact switch shows only for
    // Codex and Antigravity, which the demo's stub master is not: its pictures come from a real Mac.)
    for (const [q, theme] of [[p, 'light'], [d, 'dark']]) {
      for (const [hash, sel, file, scrollTo] of [
        ['#settings/signins/accounts', '[data-setting=signins]', `signins-signout-${theme}.webp`, '[data-setting=signins] [data-act^=signin-signout]'],
        ['#settings/engines/engines', '[data-setting=engines]', `engines-signout-${theme}.webp`, '[data-setting=engines] [data-act=eng-signout]'],
        ['#settings/voice/models', '[data-setting=voicemodels]', `voice-models-${theme}.webp`, '[data-setting=voicemodels]'],
      ]) {
        await q.goto(`${BASE}/setup${hash}`);
        await q.reload();
        await q.locator(sel).first().waitFor({ timeout: 30_000 });
        await q.waitForTimeout(900);
        await q.locator(scrollTo).first().scrollIntoViewIfNeeded().catch(() => {});
        await q.waitForTimeout(400);
        await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, file));
      }
    }
    // 0.4.14: Settings → Appearance (the theme picker), the chat in the high-contrast themes, Memory → Changes, Code
    // tools (gortex's repos, Web DevTools for workers), Machines with "Most host workers at once", File search with
    // its folder picker; light and dark.
    await send('PUT', '/api/memory/file?path=memory/preferences.md', { text: `${fs.readFileSync(path.join(HOME, 'master', 'memory', 'preferences.md'), 'utf8')}- Newsletter drafts: short paragraphs, one link per item.\n` });
    const tiny = path.join(ROOT, 'shared', 'projects', 'habit-tracker');
    fs.mkdirSync(path.join(tiny, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tiny, 'src', 'habits.js'), 'export function streak(days) {\n  let n = 0;\n  for (const d of days) n = d ? n + 1 : 0;\n  return n;\n}\nexport const today = () => new Date().toISOString().slice(0, 10);\n');
    fs.writeFileSync(path.join(tiny, 'src', 'app.js'), "import { streak, today } from './habits.js';\nexport const view = (h) => `${h.name}: ${streak(h.days)} days (as of ${today()})`;\n");
    spawnSync('git', ['init', '-q', tiny]);
    spawnSync('git', ['-C', tiny, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', 'Habit tracker', '--allow-empty']);
    spawnSync('git', ['-C', tiny, 'add', '-A']);
    spawnSync('git', ['-C', tiny, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', 'Streaks']);
    await post('/api/one/codetools', { gortex: true, devtools: 'workers' }).catch((e) => console.log('code tools:', e.message));
    await post('/api/one/codetools/repos', { folder: tiny }).catch((e) => console.log('gortex repo:', e.message));
    for (let i = 0; i < 120; i++) {
      const g = (await send('GET', '/api/one/codetools').catch(() => null))?.gortex;
      if (g?.repos?.some((r) => r.indexed)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    await post('/api/one/machines/settings', { maxHostWorkers: 4 }).catch((e) => console.log('machines:', e.message));
    await post('/api/one/files', { folders: { [path.join(ROOT, 'shared', 'Docs')]: true, [path.join(ROOT, 'shared', 'Company', 'Contracts')]: false } }).catch((e) => console.log('file search:', e.message));
    const card = async (q, hash, sel, file, scrollTo) => {
      await q.goto(`${BASE}/setup${hash}`);
      await q.reload();
      const c = q.locator(sel).first();
      await c.waitFor({ timeout: 30_000 });
      await q.waitForTimeout(900);
      await q.locator(scrollTo ?? sel).first().scrollIntoViewIfNeeded();
      await q.waitForTimeout(400);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, file));
    };
    for (const [q, theme] of [[p, 'light'], [d, 'dark']]) {
      await card(q, '#settings/appearance/theme', '[data-setting=theme]', `appearance-${theme}.webp`);
      await card(q, '#settings/code/codetools', '[data-setting=codetools]', `codetools-gortex-${theme}.webp`, '[data-setting=codetools] h3');
      await card(q, '#settings/code/codetools', '[data-setting=codetools]', `codetools-devtools-${theme}.webp`, '[data-setting=codetools] input[name=devtools]');
      await card(q, '#settings/devices/machines', '#machines li.mc-row', `machines-host-workers-${theme}.webp`, 'input[name=hw-low-memory]');
      await card(q, '#settings/code/filesearch', '[data-setting=filesearch]', `filesearch-${theme}.webp`, '[data-setting=filesearch] h3');
      await q.locator('[data-setting=filesearch] button[name=add-folder]').click();
      await q.locator('[data-files=picker] button[name=open-folder]').first().waitFor({ timeout: 15_000 });
      await q.locator('[data-files=picker] button[name=open-folder]').first().click(); // the shared folder
      await q.locator('[data-files=picker] button[name=open-folder]', { hasText: 'Company' }).first().click();
      await q.locator('[data-files=picker] button[name=pick-folder]').waitFor({ timeout: 15_000 });
      await q.waitForTimeout(500);
      await q.locator('[data-files=picker]').scrollIntoViewIfNeeded();
      await q.waitForTimeout(300);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `filesearch-picker-${theme}.webp`));
      await q.goto(`${BASE}/#memory=:changes`);
      await q.waitForSelector('.mem-log [role=listitem], .mem-log > *', { timeout: 30_000 });
      await q.locator('.mem-log > *').first().click().catch(() => {});
      await q.waitForTimeout(1200);
      await webp(q, await q.screenshot({ type: 'png' }), path.join(EXTRA, `memory-changes-${theme}.webp`));
    }
    // The high-contrast themes (the user's pick wins over the browser's colour scheme), then back to the system.
    for (const t of ['hc-light', 'hc-dark']) {
      await post('/api/one/appearance', { theme: t });
      await p.goto(`${BASE}/`);
      await p.waitForSelector('#btn-help');
      await p.waitForTimeout(900);
      await p.locator('#item-tabs button', { hasText: 'Week plan' }).first().click().catch(() => {});
      await p.waitForTimeout(900);
      await webp(p, await p.screenshot({ type: 'png' }), path.join(EXTRA, `chat-${t}.webp`));
    }
    await post('/api/one/appearance', { theme: 'system' });
    // A phone.
    const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light', storageState: await ctx.storageState() });
    await realPaths(mctx);
    await mctx.addInitScript(() => localStorage.setItem('ts-theme', 'light'));
    const m = await mctx.newPage();
    await m.goto(`${BASE}/`);
    await m.waitForSelector('#btn-help');
    await m.waitForTimeout(900);
    await webp(m, await m.screenshot({ type: 'png' }), path.join(EXTRA, 'mobile-chat.webp'));
    await m.click('#btn-help');
    await m.waitForSelector('.help-step img');
    await m.waitForTimeout(1200);
    await webp(m, await m.screenshot({ type: 'png' }), path.join(EXTRA, 'help-mobile.webp'));
    await m.click('.help-tab[data-view=guide]');
    await m.waitForSelector('.help-toc a');
    await m.waitForTimeout(600);
    await webp(m, await m.screenshot({ type: 'png' }), path.join(EXTRA, 'guide-mobile.webp'));
    await m.goto(`${BASE}/help#memory`);
    await m.waitForSelector('#help-memory');
    await m.waitForTimeout(800);
    await webp(m, await m.screenshot({ type: 'png' }), path.join(EXTRA, 'help-page-mobile-memory.webp'));
  }
  await browser.close();
}

/** NAT-HELPSHOTS1 (0.5.7): the new screens, light and dark (--v057 --extra DIR). */
async function v057() {
  fs.mkdirSync(EXTRA, { recursive: true });
  const b = await pw.launch({ executablePath: chromium(), args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  browser = b;
  const out = (f) => path.join(EXTRA, f);
  const at = new Date(Date.now() - 26 * 3600_000).toISOString();
  const shots = [];
  const save = async (q, file, clip) => {
    await q.waitForTimeout(400);
    await webp(q, await q.screenshot({ type: 'png', ...(clip ? { clip } : {}) }), out(file));
    shots.push(file);
  };
  for (const theme of ['light', 'dark']) {
    const ctx = await b.newContext({ viewport: { width: W, height: H }, colorScheme: theme, deviceScaleFactor: 1, permissions: ['microphone'] });
    await realPaths(ctx);
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem('ts-theme', t);
      } catch {}
    }, theme);
    await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
    const p = await ctx.newPage();
    await p.goto(`${BASE}/login`);
    await p.fill('input[type=password]', PASSWORD);
    await p.press('input[type=password]', 'Enter');
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));
    const settings = async (hash, sel, file, scrollTo) => {
      await p.goto(`${BASE}/setup${hash}`);
      await p.reload();
      await p.locator(sel).first().waitFor({ timeout: 30_000 });
      await p.waitForTimeout(900);
      await p.locator(scrollTo ?? sel).first().scrollIntoViewIfNeeded().catch(() => {});
      await save(p, file);
    };
    // Settings → Voice (Express): "Hands-free: send automatically when I stop talking".
    await post('/api/one/prefs', { settingsMode: 'express' });
    await settings('#settings/voice/basics', 'input[name=simple-handsfree]', `v057-settings-voice-handsfree-${theme}.webp`);
    // Voice-only mode: the Hands-free / Tap to talk tabs, then Hands-free's calibration pop-up and Listening.
    await p.evaluate(() => (localStorage.setItem('upa.voiceOnly', '1'), localStorage.setItem('upa.voiceOnlyMode', 'tap')));
    await p.goto(`${BASE}/`);
    await p.locator('[data-vom-mode=tap]').waitFor({ timeout: 30_000 });
    await p.waitForTimeout(900);
    await save(p, `v057-voice-only-tabs-${theme}.webp`);
    await p.locator('[data-vom-mode=hands-free]').click();
    await p.locator('#hf-popover[data-phase=calibrating]').waitFor({ timeout: 10_000 }).catch(() => console.log('no calibrating pop-up seen'));
    await save(p, `v057-handsfree-calibrating-${theme}.webp`);
    await p.locator('#hf-popover[data-phase=listening]').waitFor({ timeout: 10_000 }).catch(() => console.log('no listening pop-up seen'));
    await save(p, `v057-handsfree-listening-${theme}.webp`);
    await p.locator('[data-vom-mode=tap]').click().catch(() => {});
    await p.evaluate(() => (localStorage.setItem('upa.voiceOnly', '0'), localStorage.removeItem('upa.voiceOnlyMode')));
    // Settings → Meeting Coach (Open the Meeting Coach; the older Mac app folded), and the coach window itself.
    await settings('#settings/coach/coach', '[data-act=open-coach]', `v057-settings-meeting-coach-${theme}.webp`);
    const cp = await ctx.newPage();
    await cp.setViewportSize({ width: 420, height: 860 });
    await cp.goto(`${BASE}/coach`);
    await cp.locator('[data-coach-conn=on]').waitFor({ timeout: 15_000 }).catch(() => console.log('coach: not connected'));
    await save(cp, `v057-meeting-coach-window-${theme}.webp`);
    await cp.close();
    // Settings → Updates: Roll back to 0.5.6 (Kriya Native, updated from 0.5.6), then its question.
    const native = async (status) => {
      await p.route(/\/api\/one\/version$/, async (route) => {
        const r = await route.fetch();
        route.fulfill({ response: r, json: { ...(await r.json()), version: '0.5.7', runtime: 'native', platform: 'linux', selfUpdateSupported: false, portal: 'https://getkriya.in' } });
      });
      await p.route(/\/api\/one\/update\/status$/, (route) => route.fulfill({ json: { supported: false, current: '0.5.7', pending: null, lastCheck: null, inFlight: false, ...status } }));
    };
    await native({ previous: { version: '0.5.6', id: '20261217T101500Z-0.5.6', at, how: 'install.sh', app: '/home/me/Kriya/app/0.5.6' }, installer: 'install.sh', instance: 'assistant' });
    await settings('#settings/system/version', '[data-key="rollback-previous-row"]', `v057-settings-updates-rollback-${theme}.webp`);
    await p.locator('[data-key="rollback-previous-row"] button').click();
    await p.locator('dialog.k-dialog[open]').waitFor({ timeout: 10_000 });
    await p.waitForTimeout(600);
    await save(p, `v057-settings-updates-rollback-confirm-${theme}.webp`);
    await p.keyboard.press('Escape');
    await p.unrouteAll({ behavior: 'ignoreErrors' });
    // Linux, installed with the one-line installer: how to update it (another instance name).
    await native({ previous: null, installer: 'install.sh', instance: 'work' });
    await settings('#settings/system/version', '[data-update-how=install-sh]', `v057-settings-updates-installsh-${theme}.webp`);
    await p.unrouteAll({ behavior: 'ignoreErrors' });
    await p.close();
    // Settings → Voice → Dictation in any app, as the Kriya One app shows it (a stand-in for its bridge), and the pill.
    const actx = await b.newContext({ viewport: { width: W, height: H }, colorScheme: theme, deviceScaleFactor: 1, storageState: await ctx.storageState() });
    await realPaths(actx);
    await actx.addInitScript((t) => {
      try {
        localStorage.setItem('ts-theme', t);
      } catch {}
      let st = { ok: true, enabled: true, hotkey: 'CommandOrControl+Shift+Space', defaultHotkey: 'CommandOrControl+Shift+Space', stopOnSilence: true, registered: true, error: '', state: 'idle', platform: 'linux', paste: 'auto', accessibility: 'n/a' };
      const dictation = Object.freeze({ get: async () => st, set: async (q) => (st = { ...st, ...Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)) }), openAccessibility: async () => ({ ok: true }) });
      Object.defineProperty(window, 'kriyaDesktop', { value: Object.freeze({ isElectron: true, mode: 'local', platform: 'linux', dictation }) });
    }, theme);
    const a = await actx.newPage();
    await a.goto(`${BASE}/setup#settings/voice/dictation`);
    await a.locator('[data-dictation-status]').waitFor({ timeout: 30_000 });
    await a.waitForTimeout(900);
    await a.locator('#dictation-card').scrollIntoViewIfNeeded();
    await save(a, `v057-settings-dictation-${theme}.webp`);
    for (const state of ['listening', 'transcribing']) {
      await a.goto(`${BASE}/ui/dictatepill.html?demo=${state}`);
      await a.waitForTimeout(600);
      const box = await a.locator('#pill').boundingBox();
      await save(a, `v057-dictation-pill-${state}-${theme}.webp`, box ? { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 12), width: box.width + 24, height: box.height + 24 } : undefined);
    }
    await actx.close();
    await ctx.close();
  }
  await b.close();
  console.log(`0.5.7 screens → ${EXTRA}:\n${shots.map((f) => `  ${f}`).join('\n')}`);
}

/** A small app of the person's own for the OS view's pictures: a list that shows changes by itself. */
const TASKS = path.join(HOME, 'tools', 'workshop-list');
const tasks = (list) => fs.writeFileSync(path.join(TASKS, 'state', 'items.json'), JSON.stringify(list.map((text) => ({ text }))));
const FIRST = ['Order clay for Saturday', 'Print the name badges', 'Ask Asha about the kiln'];
function seedTasks() {
  fs.cpSync(path.join(REPO, 'test', 'fixtures', 'taskbook'), TASKS, { recursive: true });
  const page = path.join(TASKS, 'index.html');
  fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace("HOW = 'plain'", "HOW = 'listens'"));
  fs.writeFileSync(path.join(TASKS, 'manifest.json'), JSON.stringify({ slug: 'workshop-list', name: 'Workshop list', description: 'What is still to do.', summary: 'What is still to do.', app: { start: 'start.mjs' }, window: { width: 420, height: 420 }, secrets: [], workers: false }));
  fs.mkdirSync(path.join(TASKS, 'state'), { recursive: true });
  tasks(FIRST);
}

/** 0.5.9: the OS view, light and dark, at desktop and phone width (--v059 --extra DIR). */
async function v059() {
  if (!EXTRA) throw new Error('--v059 needs --extra DIR');
  const dir = path.join(HOME, 'universe', 'files');
  fs.mkdirSync(dir, { recursive: true });
  const lib = (f) => import(path.join(REPO, 'web', 'vendor', 'ooxml-make', f));
  const { default: Pptx } = await lib('pptxgenjs.mjs');
  const D = await lib('docx.mjs');
  const deck = new Pptx();
  const first = deck.addSlide();
  first.background = { color: '102672' };
  first.addText('Workshop season', { x: 0.7, y: 1.7, w: 8.6, h: 1, fontSize: 44, bold: true, color: 'FFFFFF' });
  first.addText('What we learned, and what comes next', { x: 0.7, y: 2.8, w: 8.6, h: 0.6, fontSize: 20, color: 'F5A524' });
  deck.addSlide().addText('Three workshops, 64 people', { x: 0.7, y: 0.6, w: 8.6, h: 0.8, fontSize: 32, bold: true });
  fs.writeFileSync(path.join(dir, 'Workshop season.pptx'), await deck.write({ outputType: 'nodebuffer' }));
  const para = (t) => new D.Paragraph({ text: t, spacing: { after: 160 } });
  fs.writeFileSync(path.join(dir, 'Welcome letter.docx'), await D.Packer.toBuffer(new D.Document({ sections: [{ children: [
    new D.Paragraph({ text: 'Welcome to the workshop', heading: D.HeadingLevel.HEADING_1, spacing: { after: 200 } }),
    para('We start on Saturday at ten. The room is open from half past nine, and there is tea.'),
    para('Bring an apron and something to write with. Clay, tools and glazes are there.'),
    para('If you can’t come, tell us by Thursday, so someone from the waiting list can have your place.'),
  ] }] })));
  const cmds = path.join(ROOT, 'sheet.json');
  fs.writeFileSync(cmds, JSON.stringify([
    { op: 'set', at: 'A1', rows: [['Workshop', 'October', 'November', 'December', 'Total'], ['Pottery', 412, 455, 498], ['Weaving', 388, 402, 431], ['Printing', 295, 318, 340]] },
    { op: 'fill', at: 'E2:E4', formula: '=SUM(B2:D2)' },
    { op: 'format', at: 'A1:E1', bold: true },
  ]));
  const made = spawnSync('node', [path.join(REPO, 'server', 'officemake.ts'), 'sheet', cmds, path.join(dir, 'Workshop income.xlsx')], { encoding: 'utf8' });
  if (made.status) throw new Error(`the sheet: ${made.stdout}${made.stderr}`);
  browser = await pw.launch({ executablePath: chromium() });
  // The phone's 2x from the command line as well: with the emulated one alone, headless Chromium gives a sandboxed frame
  // (Sheets, Presentation, Document) half its width.
  const sharp = await pw.launch({ executablePath: chromium(), args: ['--force-device-scale-factor=2'] });
  const errors = [];
  const looks = [];
  let state;
  for (const [size, viewport] of [['desktop', { width: W, height: H }], ['phone', { width: 390, height: 844 }]]) for (const theme of ['light', 'dark']) {
    const phone = size === 'phone';
    const ctx = await (phone ? sharp : browser).newContext({ viewport, colorScheme: theme, deviceScaleFactor: phone ? 2 : 1, ...(phone ? { isMobile: true, hasTouch: true } : {}), storageState: state });
    await realPaths(ctx);
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(`${size} ${theme}: ${e.message}`));
    if (!state) {
      await p.goto(`${BASE}/login`);
      await p.fill('input[type=password]', PASSWORD);
      await p.press('input[type=password]', 'Enter');
      await p.waitForURL((u) => !u.pathname.startsWith('/login'));
      state = await ctx.storageState();
    }
    looks.push({ p, phone, save: async (name) => (await p.waitForTimeout(700), webp(p, await p.screenshot({ type: 'png' }), path.join(EXTRA, `os-view-${name}-${size}-${theme}.webp`))) });
  }
  for (const { p, save } of looks) {
    await p.goto(`${BASE}/setup#settings/look`);
    await p.waitForSelector('[data-card="view"] [aria-pressed="true"]');
    await save('choice');
    await p.goto(`${BASE}/setup#settings/signins/apps`);
    await p.reload();
    await p.locator('h2', { hasText: 'Connected apps' }).first().scrollIntoViewIfNeeded();
    await save('connected-apps');
    // 0.5.12: the lists with a page of their own, and the mail accounts.
    for (const [hash, name] of [['work/skills/all', 'skills-list'], ['work/automations/all', 'automations-list'], ['voice/vocab/all', 'vocabulary'], ['signins/mail', 'mail-accounts']]) {
      await p.goto(`${BASE}/setup#settings/${hash}`);
      await p.reload();
      await p.waitForTimeout(900);
      await save(name);
    }
  }
  for (const { p, phone, save } of looks) {
    await p.bringToFront();
    await p.goto(`${BASE}/universe`);
    await p.waitForSelector('.d-ico[data-id="files"]');
    await p.waitForTimeout(1200);
    await save('desktop');
    // 0.5.11: from the state's word in Kriya's window to its row in AI Workforce; the chat in full screen; the target button.
    if (phone) await p.click('[data-tab-to="kriya"]');
    await p.locator(phone ? '#conv .k-talk .k-see' : '#kriya .k-talk .k-see').click();
    await p.locator('#win-workforce .w-row[data-id="kriya"]').waitFor({ state: 'attached' });
    await save('console');
    await p.locator('#win-workforce [data-win="close"]').click();
    if (!phone) {
      await p.locator('#kriya .k-full-btn').click();
      await save('chat-full');
      await p.locator('#kriya .k-full-btn').click();
    } else await p.click('[data-tab-to="desk"]');
    await p.waitForTimeout(600);
    await p.reload();
    await p.waitForSelector('.d-ico[data-id="files"]');
    await p.waitForTimeout(1200);
    // Add New App: the kinds, then the words.
    if (phone) await p.click('.strip [data-more]');
    else await p.mouse.click(560, 640, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Add New App' }).click();
    await p.getByRole('button', { name: /Kriya desktop app/ }).waitFor();
    await save('new-app');
    // 0.5.12: the form of a web app; then the third kind, as a Mac with Apple's tools shows it (the answer is played: this may run on Linux).
    await p.getByRole('button', { name: /Publishable web app/ }).click();
    await p.getByLabel('What should it do?').waitFor();
    await save('new-app-web');
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('dialog[open]'));
    await p.route('**/api/os/newapp/**', async (r) => {
      const a = await r.fetch();
      const j = await a.json().catch(() => null);
      return j && 'swift' in j ? r.fulfill({ json: { ...j, system: 'Mac', swift: { ready: true, note: null } } }) : r.fulfill({ response: a });
    });
    await p.reload();
    await p.waitForSelector('.d-ico[data-id="files"]');
    await p.waitForTimeout(1200);
    if (phone) await p.click('.strip [data-more]');
    else await p.mouse.click(560, 640, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Add New App' }).click();
    await p.getByRole('button', { name: /Native OS app/ }).click();
    await p.getByLabel('What should it do?').waitFor();
    await save('new-app-native');
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('dialog[open]'));
    await p.unrouteAll({ behavior: 'ignoreErrors' });
    // Beside the apps, not over them: with a question waiting, the floating window covers a part of Files.
    if (!phone) await p.click('#kriya [data-form="right"]');
    for (const [file, app] of [['Workshop income.xlsx', 'sheet'], ['Workshop season.pptx', 'presentation'], ['Welcome letter.docx', 'document']]) {
      if (phone && app !== 'sheet') {
        await p.click('[data-tab-to="desk"]');
        const home = p.locator('.win:not(.off) [data-win="home"]');
        if (await home.count()) await home.click();
      }
      await p.click('.dock [data-id="files"]');
      const own = p.locator('#win-files .osp-list').getByText('Made in the OS view', { exact: true });
      await p.waitForTimeout(500);
      for (const back of ['Back to the folder', 'All folders']) if (phone && !(await own.isVisible())) await p.locator('#win-files button:visible', { hasText: back }).or(p.locator(`#win-files button[aria-label="${back}"]:visible`)).first().click({ timeout: 2000 }).catch(() => {});
      await own.click();
      await p.locator(`#win-files .f-it[data-name="${file}"]`).click();
      if (app === 'sheet') await save('files');
      await p.locator('#win-files').getByRole('button', { name: /^Open in / }).click();
      await p.locator(`#win-${app} header`, { hasText: file }).waitFor();
      await p.waitForTimeout(900);
      await save(app);
    }
    if (phone) {
      await p.click('[data-tab-to="desk"]');
      const home = p.locator('.win:not(.off) [data-win="home"]');
      if (await home.count()) await home.click();
    } else await p.click('#dock [data-id="desktop"], #dock [data-act="desktop"], #dock [aria-label*="desktop" i]');
    // An open app follows what changes behind it: before and after.
    const press = (id) => p.evaluate((x) => document.querySelector(`[data-id="${x}"]`).click(), id);
    await press('tool:workshop-list');
    const list = p.locator('#win-tool-workshop-list iframe.tool-frame:not([style*="hidden"])').contentFrame();
    await list.locator('li', { hasText: 'kiln' }).waitFor();
    await save('live-before');
    tasks([...FIRST, 'Buy tea and biscuits']);
    await list.locator('li', { hasText: 'biscuits' }).waitFor();
    await save('live-after');
    tasks(FIRST);
    if (!phone) {
      // Several windows, one of them pulled wider at its corner.
      await press('files');
      await p.waitForTimeout(500);
      const at = await p.locator('#win-tool-workshop-list').boundingBox();
      await press('tool:workshop-list');
      await p.mouse.move(at.x + at.width + 4, at.y + at.height + 4);
      await p.mouse.down();
      await p.mouse.move(at.x + at.width + 90, at.y + at.height + 60, { steps: 6 });
      await save('resize');
      await p.mouse.up();
      await save('windows');
      await p.click('#win-tool-workshop-list [data-win="own"]');
    } else await p.locator('.win:not(.off) [data-win="home"]').click();
    await press('whiteboard');
    await p.waitForSelector('.wbx .tabs');
    await save('whiteboard');
  }
  await browser.close();
  await sharp.close();
  if (errors.length) throw new Error(`page errors:\n${errors.join('\n')}`);
}

main().then(() => process.exit(0), (e) => {
  console.error(e);
  console.error(log.split('\n').slice(-30).join('\n'));
  browser?.close().catch(() => {});
  process.exit(1);
});
