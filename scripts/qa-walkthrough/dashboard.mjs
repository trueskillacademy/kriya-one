#!/usr/bin/env node
// NAT-QA2 dashboard: one Kriya-branded HTML page (light + dark) from a run's artifacts.
//
//   node dashboard.mjs --run <out-dir> [--verdicts <verdicts.json>] [--tokens /opt/upa/brands/kriya/tokens.css]
//
// Reads <out>/run-report.json, <out>/shard-summary.json (shard.mjs) and the jury's verdicts.json when there is one;
// copies the Kriya tokens.css next to it and writes <out>/dashboard.html (screenshots linked relatively, so the folder
// can be zipped, published or opened from disk). Sections: KPI strip · Defects first · OS-Spy proofs · gallery.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_TOKENS = '/opt/upa/brands/kriya/tokens.css';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The combined status a checkpoint shows: the worst of deterministic and jury. */
export function overallOf(cp, jury) {
  if (cp.status === 'FAIL') return 'FAIL';
  if (jury?.status === 'DEFECT') return 'DEFECT';
  if (cp.status === 'BLOCKED') return 'BLOCKED';
  if (jury?.status === 'WARN' || cp.anomalies?.some((a) => a.severity === 'warn')) return 'WARN';
  return 'PASS';
}

const RANK = { FAIL: 0, DEFECT: 1, BLOCKED: 2, WARN: 3, PASS: 4 };
const TONE = { FAIL: 'danger', DEFECT: 'danger', BLOCKED: 'info', WARN: 'warning', PASS: 'success', CACHED_PASS: 'success' };

export function computeKpis(report, summary, verdicts) {
  const cps = report.checkpoints ?? [];
  const jury = new Map((verdicts?.verdicts ?? []).map((v) => [v.id, v]));
  const count = (f) => cps.filter(f).length;
  const vc = (s) => (verdicts?.verdicts ?? []).filter((v) => v.status === s).length;
  const cached = summary?.counts?.CACHED_PASS ?? 0;
  return {
    journeys: new Set(cps.map((c) => c.journey)).size,
    checkpoints: cps.length,
    detPass: count((c) => c.status === 'PASS'),
    detFail: count((c) => c.status === 'FAIL'),
    detBlocked: count((c) => c.status === 'BLOCKED'),
    osSpyProofs: cps.reduce((n, c) => n + (c.asserts ?? []).filter((a) => a.name.startsWith('osSpy') && a.ok).length, 0),
    juryPass: vc('PASS') + cached,
    juryWarn: vc('WARN'),
    juryDefect: vc('DEFECT'),
    juryPending: verdicts ? 0 : Math.max(0, (summary?.tokens?.judgedScreens ?? 0)),
    juryDone: !!verdicts,
    cached,
    savingVsNaivePct: summary?.tokens?.savingVsNaivePct ?? null,
    savingFromCachePct: summary?.tokens?.savingFromCachePct ?? null,
    tokensWithCache: summary?.tokens?.shardedWithCache ?? null,
    tokensNaive: summary?.tokens?.naiveSingleContext ?? null,
    overall: cps.map((c) => overallOf(c, jury.get(c.key))),
  };
}

const fmt = (n) => (n == null ? '–' : Number(n).toLocaleString('en-US'));
const pill = (status) => `<span class="pill ${TONE[status] ?? 'info'}">${esc(status.replace('_', ' '))}</span>`;

function kpi(label, value, sub = '', tone = '') {
  return `<div class="kpi ${tone}"><span class="kpi-label">${esc(label)}</span><span class="kpi-value">${value}</span>${sub ? `<span class="kpi-sub">${sub}</span>` : ''}</div>`;
}

function anomaliesList(cp) {
  const a = cp.anomalies ?? [];
  if (!a.length) return '<p class="muted small">Deterministic checks clean: 0 HTTP errors, 0 console errors, 0 text leaks, no overflow, no reload loop.</p>';
  return `<ul class="anoms">${a.map((x) => `<li><span class="tag ${x.severity === 'error' ? 'danger' : x.severity === 'env' ? 'info' : 'warning'}">${esc(x.kind)}</span> ${esc(x.detail)}</li>`).join('')}</ul>`;
}

function assertsList(cp) {
  const a = cp.asserts ?? [];
  if (!a.length) return '';
  return `<ul class="asserts">${a.map((x) => `<li class="${x.ok ? 'ok' : 'bad'}"><span aria-hidden="true">${x.ok ? '✓' : '✗'}</span> <b>${esc(x.name)}</b> <span class="muted">${esc(x.detail)}</span></li>`).join('')}</ul>`;
}

function juryBlock(v) {
  if (!v) return '<p class="muted small">Vision jury: not judged in this run (cached or pending).</p>';
  return `<div class="jury"><p>${pill(v.status)} <b>Vision jury</b>${v.escalated ? ' <span class="muted small">(Opus second opinion)</span>' : ''}: ${esc(v.summary)}</p>${
    v.issues?.length ? `<ul class="issues">${v.issues.map((i) => `<li><span class="tag ${i.severity === 'DEFECT' ? 'danger' : 'warning'}">${esc(i.category)}</span> <b>${esc(i.where)}</b>: ${esc(i.what)} <span class="muted">Fix: ${esc(i.fix)}</span></li>`).join('')}</ul>` : ''
  }</div>`;
}

function telemetryLine(cp) {
  const t = cp.telemetry ?? {};
  return `<p class="telemetry mono small">url ${esc(t.url ?? '–')} · nav ${t.navigations ?? 0} · idle ${t.idleReqPerSec ?? 0} req/s · overflow ${t.overflowPx ?? 0}px · ${cp.durationMs ?? 0} ms · dom ${esc(cp.domHash ?? '–')}</p>`;
}

const shot = (cp, cls = '') => (cp.screenshot ? `<a href="${esc(cp.screenshot)}" target="_blank" rel="noopener"><img class="shot ${cls}" src="${esc(cp.screenshot)}" alt="${esc(cp.title)} (${esc(cp.theme)})" loading="lazy" decoding="async" width="${cp.viewport?.width ?? 1280}" height="${cp.viewport?.height ?? 800}"></a>` : '<div class="noshot">No screenshot</div>');

export function renderDashboard({ report, summary = null, verdicts = null, tokensHref = 'tokens.css' }) {
  const cps = [...(report.checkpoints ?? [])];
  const jury = new Map((verdicts?.verdicts ?? []).map((v) => [v.id, v]));
  const cache = new Map((summary?.decisions ?? []).map((d) => [d.key, d]));
  const k = computeKpis(report, summary, verdicts);
  const rows = cps.map((cp) => ({ cp, v: jury.get(cp.key), status: overallOf(cp, jury.get(cp.key)), cache: cache.get(cp.key) }));
  const triage = rows.filter((r) => r.status !== 'PASS').sort((a, b) => RANK[a.status] - RANK[b.status]);
  const areas = [...new Set(cps.map((c) => c.area))];
  const spy = cps.flatMap((c) => (c.telemetry?.osSpy ?? []).map((e) => ({ ...e, key: c.key })));

  const kpis = [
    kpi('Journeys', fmt(k.journeys), `${fmt(k.checkpoints)} checkpoints · ${esc((report.themes ?? []).join(' + '))}`),
    kpi('Deterministic', `<span class="ok-t">${k.detPass}</span> / <span class="bad-t">${k.detFail}</span>`, `pass / fail${k.detBlocked ? ` · ${k.detBlocked} blocked by environment` : ''}`, k.detFail ? 'danger' : 'success'),
    kpi('OS-Spy proofs', fmt(k.osSpyProofs), 'openExternal · pickFolder at the OS boundary', k.osSpyProofs ? 'success' : ''),
    kpi('Vision jury', k.juryDone ? `${k.juryPass} · ${k.juryWarn} · ${k.juryDefect}` : `${fmt(k.cached)} cached`, k.juryDone ? 'pass (incl. cached) · warn · defect' : `${fmt(summary?.tokens?.judgedScreens ?? 0)} screens in ${fmt(summary?.shards?.length ?? 0)} shards awaiting the jury`, k.juryDefect ? 'danger' : k.juryWarn ? 'warning' : ''),
    kpi('Token savings', k.savingVsNaivePct == null ? '–' : `${k.savingVsNaivePct}%`, k.tokensWithCache == null ? 'run shard.mjs' : `${fmt(k.tokensWithCache)} vs ${fmt(k.tokensNaive)} tokens single-context · cache ${k.savingFromCachePct}%`, 'brand'),
  ].join('');

  const triageHtml = triage.length
    ? triage
        .map(
          ({ cp, v, status }) => `<article class="triage-card" id="t-${esc(cp.key)}">
  <header><h3>${pill(status)} ${esc(cp.title)}</h3><p class="muted small">${esc(cp.area)} · ${esc(cp.theme)} · <code>${esc(cp.key)}</code></p></header>
  <div class="triage-body">${shot(cp, 'big')}<div class="triage-text"><p class="intent"><b>Intent.</b> ${esc(cp.intent)}</p>${cp.error ? `<p class="err small"><b>Stopped at:</b> ${esc(cp.error)}</p>` : ''}${anomaliesList(cp)}${assertsList(cp)}${juryBlock(v)}${telemetryLine(cp)}</div></div>
</article>`,
        )
        .join('\n')
    : '<p class="empty">Nothing to triage: every checkpoint passed the deterministic checks and the jury.</p>';

  const spyHtml = spy.length
    ? `<table><caption class="k-sr">OS boundary calls</caption><thead><tr><th scope="col">Checkpoint</th><th scope="col">Call</th><th scope="col">Launcher</th><th scope="col">Target</th><th scope="col">Source</th></tr></thead><tbody>${spy
        .map((e) => `<tr><td><code>${esc(e.key)}</code></td><td>${esc(e.kind)}</td><td class="mono">${esc(e.file)}</td><td class="mono wrap">${esc(e.url ?? (e.args ?? []).join(' ').slice(0, 120))}</td><td>${esc(e.source)}</td></tr>`)
        .join('')}</tbody></table>`
    : '<p class="empty">No OS-boundary calls recorded.</p>';

  const gallery = rows
    .map(
      ({ cp, v, status, cache: c }) => `<details class="g-item" data-status="${esc(status)}" data-theme-shot="${esc(cp.theme)}" data-area="${esc(cp.area)}">
  <summary>${pill(status)} <span class="g-title">${esc(cp.title)}</span> <span class="muted small">${esc(cp.theme)}${c ? ` · ${esc(c.decision.replace('_', ' ').toLowerCase())}` : ''}</span></summary>
  <div class="g-body">${shot(cp)}<div><p class="intent small">${esc(cp.intent)}</p>${anomaliesList(cp)}${assertsList(cp)}${juryBlock(v)}${telemetryLine(cp)}</div></div>
</details>`,
    )
    .join('\n');

  const radios = (name, opts) => `<fieldset class="pills"><legend class="k-sr">${esc(name)}</legend>${opts.map(([val, label], i) => `<label><input type="radio" name="${esc(name)}" value="${esc(val)}"${i === 0 ? ' checked' : ''}>${esc(label)}</label>`).join('')}</fieldset>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<script>try{var t=localStorage.getItem('natqa2-theme');if(t){document.documentElement.dataset.theme=t;document.querySelector('meta[name="color-scheme"]').content=t;}}catch(e){}</script>
<title>Kriya · NAT-QA2 founder walkthrough · ${esc(report.commit ?? '')}</title>
<link rel="stylesheet" href="${esc(tokensHref)}">
<style>
:root{color-scheme:light dark}
:root[data-theme="light"]{color-scheme:light}
:root[data-theme="dark"]{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:var(--ts-bg);color:var(--ts-text);font:14px/1.5 var(--ts-font-sans);font-variant-numeric:tabular-nums}
h1,h2,h3{font-family:var(--ts-font-display);margin:0;line-height:1.2}
h2{font-size:1.25rem;margin-bottom:12px}
h3{font-size:1rem;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
code,.mono{font-family:var(--ts-font-mono);font-size:.8125rem}
.muted{color:var(--ts-text-muted)}.small{font-size:.8125rem}
a{color:var(--ts-link)}
.k-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.top{background:var(--ts-gradient-depth,var(--ts-primary));color:var(--ts-text-on-brand);padding:16px 24px;display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.top h1{font-size:1.25rem;color:var(--ts-text-on-brand)}
.top p{margin:2px 0 0;color:rgba(255,255,255,.78);font-size:.8125rem}
.theme-btn{background:rgba(255,255,255,.12);color:var(--ts-text-on-brand);border:1px solid rgba(255,255,255,.35);border-radius:var(--ts-radius-full);padding:6px 14px;font:inherit;cursor:pointer}
.theme-btn:focus-visible,summary:focus-visible,.pills input:focus-visible+*{outline:2px solid var(--ts-focus);outline-offset:2px}
main{max-width:1320px;margin:0 auto;padding:20px 24px 48px;display:grid;gap:28px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.kpi{background:var(--ts-surface);border:1px solid var(--ts-border);border-radius:var(--ts-radius-md);padding:14px 16px;display:grid;gap:2px;border-top:3px solid var(--ts-border-strong)}
.kpi.success{border-top-color:var(--ts-success)}.kpi.danger{border-top-color:var(--ts-danger)}.kpi.warning{border-top-color:var(--ts-accent)}.kpi.brand{border-top-color:var(--ts-primary)}
.kpi-label{font-size:.75rem;text-transform:uppercase;letter-spacing:.04em;color:var(--ts-text-muted);font-weight:600}
.kpi-value{font-family:var(--ts-font-display);font-size:1.75rem;font-weight:700}
.kpi-sub{font-size:.75rem;color:var(--ts-text-muted)}
.ok-t{color:var(--ts-success)}.bad-t{color:var(--ts-danger)}
.pill{display:inline-block;border-radius:var(--ts-radius-full);padding:1px 10px;font-size:.75rem;font-weight:600;font-family:var(--ts-font-sans);white-space:nowrap}
.pill.success,.tag.success{background:var(--ts-success-bg);color:var(--ts-success)}
.pill.danger,.tag.danger{background:var(--ts-danger-bg);color:var(--ts-danger)}
.pill.warning,.tag.warning{background:var(--ts-warning-bg);color:var(--ts-warning)}
.pill.info,.tag.info{background:var(--ts-info-bg);color:var(--ts-info)}
.tag{border-radius:var(--ts-radius-xs);padding:0 6px;font-size:.75rem;font-weight:600}
section{display:grid;gap:12px}
.triage-card{background:var(--ts-surface);border:1px solid var(--ts-border);border-radius:var(--ts-radius-lg);padding:16px;display:grid;gap:12px}
.triage-body{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:16px;align-items:start}
@media (width < 900px){.triage-body,.g-body{grid-template-columns:1fr}}
.shot{width:100%;height:auto;border:1px solid var(--ts-border);border-radius:var(--ts-radius-sm);display:block;background:var(--ts-surface-sunken)}
.noshot{border:1px dashed var(--ts-border-strong);border-radius:var(--ts-radius-sm);padding:40px;text-align:center;color:var(--ts-text-muted)}
.intent{margin:0}.err{color:var(--ts-danger);margin:0}
ul.anoms,ul.asserts,ul.issues{margin:0;padding-left:18px;display:grid;gap:4px;overflow-wrap:anywhere}
ul.asserts{list-style:none;padding:0}
.asserts .ok span:first-child{color:var(--ts-success)}.asserts .bad span:first-child{color:var(--ts-danger)}
.jury p{margin:0 0 4px}
.telemetry{margin:0;color:var(--ts-text-subtle);overflow-wrap:anywhere}
table{width:100%;border-collapse:collapse;background:var(--ts-surface);border:1px solid var(--ts-border);border-radius:var(--ts-radius-md);overflow:hidden}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--ts-border);vertical-align:top}
th{font-size:.75rem;text-transform:uppercase;letter-spacing:.04em;color:var(--ts-text-muted);background:var(--ts-surface-sunken)}
td.wrap{overflow-wrap:anywhere}
.filters{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
.pills{border:0;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.pills label{cursor:pointer}
.pills input{position:absolute;opacity:0;pointer-events:none}
.pills label:has(input){display:inline-block;border:1px solid var(--ts-border-strong);border-radius:var(--ts-radius-full);padding:3px 12px;font-size:.8125rem;background:var(--ts-surface);color:var(--ts-text)}
.pills label:has(input:checked){background:var(--ts-primary);border-color:var(--ts-primary);color:var(--ts-text-on-brand)}
.pills label:has(input:focus-visible){outline:2px solid var(--ts-focus);outline-offset:2px}
.gallery{display:grid;gap:8px}
.g-item{background:var(--ts-surface);border:1px solid var(--ts-border);border-radius:var(--ts-radius-md)}
.g-item summary{padding:10px 14px;cursor:pointer;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.g-title{font-weight:600}
.g-body{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;padding:0 14px 14px}
.empty{background:var(--ts-surface);border:1px dashed var(--ts-border-strong);border-radius:var(--ts-radius-md);padding:16px;color:var(--ts-text-muted);margin:0}
.meta{display:flex;flex-wrap:wrap;gap:6px 18px}
footer{color:var(--ts-text-subtle);font-size:.75rem}
@media (prefers-reduced-motion: no-preference){.g-item summary,.pills label{transition:background-color var(--ts-dur-micro) var(--ts-ease-in)}}
</style>
</head>
<body>
<header class="top">
  <div><h1>Kriya One Native · founder walkthrough QA</h1>
  <p>NAT-QA2 · commit <b>${esc(report.commit ?? 'unknown')}</b> · Kriya ${esc(report.kriyaVersion ?? '')} · ${esc(report.startedAt ?? '')}${report.netBridge ? ' · Node network bridge' : ''}</p></div>
  <button type="button" class="theme-btn" id="theme-btn" aria-label="Switch light or dark theme">◐ <span id="theme-label">Theme</span></button>
</header>
<main>
  <section aria-labelledby="h-kpi"><h2 id="h-kpi" class="k-sr">Summary</h2><div class="kpis">${kpis}</div></section>
  <section aria-labelledby="h-triage"><h2 id="h-triage">Defects first <span class="muted small">(${triage.length})</span></h2>${triageHtml}</section>
  <section aria-labelledby="h-spy"><h2 id="h-spy">OS-Spy: calls that left the app</h2>${spyHtml}</section>
  <section aria-labelledby="h-gal"><h2 id="h-gal">All checkpoints <span class="muted small">(${rows.length})</span></h2>
    <div class="filters">${radios('status', [['all', 'All'], ['FAIL', 'Fail'], ['DEFECT', 'Defect'], ['WARN', 'Warn'], ['BLOCKED', 'Blocked'], ['PASS', 'Pass']])}${radios('shot-theme', [['all', 'Light + dark'], ['light', 'Light'], ['dark', 'Dark']])}${radios('area', [['all', 'All areas'], ...areas.map((a) => [a, a])])}</div>
    <p class="muted small" id="g-count" role="status"></p>
    <div class="gallery" id="gallery">${gallery}</div>
  </section>
  <footer><div class="meta"><span>Viewport ${esc(report.viewport?.width)}×${esc(report.viewport?.height)}</span><span>Chromium ${esc(path.basename(report.chromium ?? ''))}</span><span>Shards: ${fmt(summary?.shards?.length ?? 0)} of ≤${esc(summary?.shardSize ?? 3)}</span><span>Generated by dashboard.mjs</span></div></footer>
</main>
<script>
(() => {
  const root = document.documentElement, meta = document.querySelector('meta[name="color-scheme"]');
  const sys = () => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const label = () => (document.getElementById('theme-label').textContent = (root.dataset.theme || sys()) === 'dark' ? 'Dark' : 'Light');
  document.getElementById('theme-btn').addEventListener('click', () => {
    const next = (root.dataset.theme || sys()) === 'dark' ? 'light' : 'dark';
    try { next === sys() ? localStorage.removeItem('natqa2-theme') : localStorage.setItem('natqa2-theme', next); } catch {}
    if (next === sys()) { delete root.dataset.theme; meta.content = 'light dark'; } else { root.dataset.theme = next; meta.content = next; }
    label();
  });
  addEventListener('storage', (e) => { if (e.key === 'natqa2-theme') location.reload(); });
  label();
  const items = [...document.querySelectorAll('.g-item')];
  const val = (n) => document.querySelector('input[name="' + n + '"]:checked').value;
  const apply = () => {
    const s = val('status'), t = val('shot-theme'), a = val('area');
    let n = 0;
    for (const el of items) {
      const show = (s === 'all' || el.dataset.status === s) && (t === 'all' || el.dataset.themeShot === t) && (a === 'all' || el.dataset.area === a);
      el.hidden = !show; n += show;
    }
    document.getElementById('g-count').textContent = n + ' of ' + items.length + ' checkpoints shown';
  };
  document.querySelector('.filters').addEventListener('change', apply);
  apply();
})();
</script>
</body>
</html>
`;
}

export function buildDashboard({ run, verdicts = '', tokens = DEFAULT_TOKENS }) {
  const dir = path.resolve(run);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'run-report.json'), 'utf8'));
  const sf = path.join(dir, 'shard-summary.json');
  const summary = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : null;
  const vf = verdicts || path.join(dir, 'verdicts.json');
  const v = fs.existsSync(vf) ? JSON.parse(fs.readFileSync(vf, 'utf8')) : null;
  if (fs.existsSync(tokens)) fs.copyFileSync(tokens, path.join(dir, 'tokens.css'));
  else if (!fs.existsSync(path.join(dir, 'tokens.css'))) throw new Error(`Kriya tokens.css not found at ${tokens} (pass --tokens)`);
  const html = renderDashboard({ report, summary, verdicts: v });
  const out = path.join(dir, 'dashboard.html');
  fs.writeFileSync(out, html);
  return { out, kpis: computeKpis(report, summary, v) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const get = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : '');
  if (!get('--run')) {
    console.error('node dashboard.mjs --run <out-dir> [--verdicts <verdicts.json>] [--tokens <tokens.css>]');
    process.exit(2);
  }
  const r = buildDashboard({ run: get('--run'), verdicts: get('--verdicts'), tokens: get('--tokens') || DEFAULT_TOKENS });
  const { overall, ...k } = r.kpis;
  console.log(JSON.stringify({ dashboard: r.out, ...k }, null, 2));
}
