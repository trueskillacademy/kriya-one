// browser_network and flow_to_tool (docs/NETWORK-CAPTURE.md): record a session's network (lib/netlog.mjs), review it
// in small redacted pages, export it as a HAR, and turn the flow into a Kriya tool (lib/flowtool.mjs) whose verbs run
// inside the user's logged-in browser (lib/flowruntime.mjs). Kept out of mcp.mjs so that file only registers it.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { STATE } from './browser.mjs';
import { SHARED, checkFile, freeName } from './files.mjs';
import { analyse, generate, report, slugify } from './flowtool.mjs';
import { Recorder, detail, fromHar, listRows, redactAll, redactUrl, secretsOf, sweeper, toHar } from './netlog.mjs';

const recorders = new Map();
const rec = (s) => (recorders.has(s) ? recorders.get(s) : recorders.set(s, new Recorder(s)).get(s));
export const toolsDir = (env = process.env) => env.FLOW_TOOLS_DIR || (env.UPA_HOME ? path.join(env.UPA_HOME, 'tools') : path.join(STATE, 'generated-tools'));

/** The capture's site: the host of its last page load, else its most frequent host. */
function siteOf(entries) {
  const doc = [...entries].reverse().find((e) => String(e.type).toLowerCase() === 'document');
  if (doc) return new URL(doc.url).host;
  const n = {};
  for (const e of entries) { try { const h = new URL(e.url).host; n[h] = (n[h] ?? 0) + 1; } catch {} }
  return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'site';
}

/** In the page: the web-storage key (and JSON path) that holds `v`, or null. `v` is compared there and not returned. */
const JS_STORAGE_OF = `(v) => { const find = (o, p) => { if (o == null) return null; if (typeof o === 'object') { for (const [k, x] of Object.entries(o)) { const r = find(x, p ? p + '.' + k : k); if (r !== null) return r; } return null; } return String(o) === v ? p : null; };
  for (const s of [localStorage, sessionStorage]) { try { for (let i = 0; i < s.length; i++) { const k = s.key(i); const raw = s.getItem(k); if (raw === v) return { storage: k }; let j; try { j = JSON.parse(raw); } catch { continue; } const p = find(j, ''); if (p) return { storage: k, json: p }; } } catch {} }
  const m = [...document.querySelectorAll('meta[name]')].find((x) => x.content === v); if (m) return { meta: m.name };
  const i = [...document.querySelectorAll('input[name]')].find((x) => x.value === v); if (i) return { input: i.name };
  return null; }`;

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const parse = (s) => { try { return JSON.parse(s); } catch { return undefined; } };
function pathOf(o, v, at = '') {
  if (Array.isArray(o)) return null;
  if (o && typeof o === 'object') { for (const [k, x] of Object.entries(o)) { const p = pathOf(x, v, at ? `${at}.${k}` : k); if (p) return p; } return null; }
  return String(o) === v ? at : null;
}

/**
 * Where the page keeps each secret the recorded calls sent (CSRF header or field, bearer token): its NAME only (a meta
 * tag, a cookie, a storage key, a hidden input, or the JSON path of an earlier GET). Values are compared and dropped.
 */
export async function hintsFrom(raw, tab) {
  const hints = { headers: {}, fields: {} };
  const docs = raw.filter((e) => String(e.type).toLowerCase() === 'document' && typeof e.body === 'string');
  const sweep = sweeper(new Set(raw.flatMap((e) => [...secretsOf(e)])));
  const source = async (v, auth) => {
    if (!v || v.length < 6) return null;
    if (!auth) {
      for (const d of docs) {
        const m = d.body.match(new RegExp(`<meta[^>]+name=["']([^"']+)["'][^>]*content=["']${escRe(v)}["']`, 'i')) || d.body.match(new RegExp(`<meta[^>]+content=["']${escRe(v)}["'][^>]*name=["']([^"']+)["']`, 'i'));
        if (m) return { meta: m[1] };
      }
      for (const e of raw) for (const part of String(Object.entries(e.reqHeaders ?? {}).find(([k]) => k.toLowerCase() === 'cookie')?.[1] ?? '').split(/;\s*/)) {
        const i = part.indexOf('=');
        if (i > 0 && (part.slice(i + 1) === v || decodeURIComponent(part.slice(i + 1)) === v)) return { cookie: part.slice(0, i) };
      }
    }
    if (tab) { try { const r = await tab.js(JS_STORAGE_OF, v, 5000); if (r) return r; } catch {} }
    for (const e of raw) {
      if (e.method !== 'GET' || typeof e.body !== 'string') continue;
      const j = parse(e.body);
      const p = j !== undefined && pathOf(j, v);
      if (p) return { fetch: { url: redactUrl(e.url, sweep), path: p } };
    }
    return null;
  };
  for (const e of raw) {
    if (!/^(xhr|fetch)$/i.test(e.type ?? '')) continue;
    for (const [k0, v] of Object.entries(e.reqHeaders ?? {})) {
      const k = k0.toLowerCase();
      if (hints.headers[k] || k === 'cookie') continue;
      if (k === 'authorization' || /api[-_]?key/.test(k)) { const s = await source(String(v).replace(/^(bearer|token|basic)\s+/i, ''), true); if (s) hints.headers[k] = s; }
      else if (/csrf|xsrf|token/.test(k)) { const s = await source(String(v), false); if (s) hints.headers[k] = s; }
    }
    const fields = parse(e.postData) ?? (e.postData && /^[\w.%-]+=/.test(e.postData) ? Object.fromEntries(new URLSearchParams(e.postData)) : null);
    if (fields && typeof fields === 'object') for (const [k, v] of Object.entries(fields)) {
      if (hints.fields[k] || typeof v !== 'string' || !/csrf|xsrf|authenticity|token/i.test(k)) continue;
      const s = await source(v, false);
      if (s) hints.fields[k] = s;
    }
  }
  return hints;
}

/** Run a generated tool's HAR replay test; one line. */
export function runReplay(dir) {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'test/replay-test.mjs'], { cwd: dir, encoding: 'utf8', timeout: 60000, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NODE_TEST'))) });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const n = (k) => Number(out.match(new RegExp(`^# ${k} (\\d+)`, 'm'))?.[1] ?? 0);
  const fail = n('fail');
  const first = fail ? (out.match(/^not ok .*$/m)?.[0] ?? '') + ' ' + (out.match(/error: .*$/m)?.[0] ?? '') : '';
  return { ok: r.status === 0 && !fail, pass: n('pass'), fail, line: `replay test: ${n('pass')} passed, ${fail} failed${first ? ` (${first.trim().slice(0, 300)})` : ''}` };
}

export function registerNetworkTools(server, { z, serial, text, upa, wrapped, SESSION, S }) {
  server.registerTool(
    'browser_network',
    {
      description:
        'Record and inspect the network of your browser session (the CDP Network domain), for any site the user uses with their own account. ' +
        'action "start" (records from now, clears the last capture), "stop", "list" (20 rows a page: id, method, status, type, size, ms, host+path with the query shortened; `filter` {host, type: xhr|fetch|document, method, text, status}; `page`), ' +
        '"get" (`id`: headers and the request body and the response body cut to ~2 KB, JSON pretty-printed), "export" (a HAR to /shared/Outputs/network/<site>-<time>.har). ' +
        'Cookies, authorization headers and tokens are always [REDACTED] (in results, the HAR and logs); a raw HAR needs `raw: true` and the approval_id of an APPROVED request_approval with action "web-browser.network_export_raw" and target = the site host. ' +
        'The capture is kept in memory only. To turn a flow into a tool: flow_to_tool.' + S,
      inputSchema: {
        action: z.enum(['start', 'stop', 'list', 'get', 'export']),
        filter: z.object({ host: z.string().max(200).optional(), type: z.string().max(40).optional(), method: z.string().max(10).optional(), text: z.string().max(200).optional(), status: z.union([z.string(), z.number()]).optional() }).optional(),
        page: z.number().int().min(1).optional(),
        id: z.number().int().optional(),
        raw: z.boolean().optional(),
        approval_id: z.string().optional(),
        session: SESSION,
      },
    },
    serial(async (a, tab, s) => {
      const r = rec(s);
      if (a.action === 'start') {
        await tab.attach();
        tab.onAttach = (t) => r.attach(t);
        await r.start(tab);
        return text(`recording the network of session "${s}" (in memory, redacted when shown). Do the task in the browser, then browser_network({action: "list"}).`);
      }
      await r.settle();
      if (a.action === 'stop') {
        r.stop();
        return text(`stopped: ${r.raw().length} requests kept for list/get/export/flow_to_tool${r.dropped ? ` (the oldest ${r.dropped} were dropped)` : ''}`);
      }
      const raw = r.raw();
      if (!raw.length) return text(r.on ? 'nothing recorded yet: do the task in the browser, then list again' : `nothing recorded in session "${s}": browser_network({action: "start"}) first`);
      const entries = redactAll(raw);
      const source = `network of ${siteOf(raw)} (session ${s})`;
      if (a.action === 'list') {
        const l = listRows(entries, a.filter ?? {}, a.page ?? 1);
        return text(await wrapped(tab, source, `${l.text}${l.page < l.pages ? `\nmore: page ${l.page + 1}` : ''}${r.on ? '' : '\n(recording stopped)'}`), 4000);
      }
      if (a.action === 'get') {
        const e = entries.find((x) => x.id === a.id);
        if (!e) return text(`no request ${a.id} (ids 1–${raw[raw.length - 1].id}: browser_network list)`);
        return text(await wrapped(tab, source, detail(e)), 5000);
      }
      // export
      const pick = (l) => l.filter((e) => !a.filter || listRows([e], a.filter).total);
      const site = siteOf(raw);
      let list = pick(entries);
      if (a.raw) {
        const ask = `request_approval({title: "Export the raw (unredacted) network capture of ${site}", details: "It contains the cookies, tokens and authorization headers of the user's session.", action: "web-browser.network_export_raw", target: "${site}"})`;
        if (!a.approval_id) return text(`not exported: a raw HAR holds the session's credentials. Ask the user first: ${ask}, end your turn, then export again with raw: true and approval_id.`, 900);
        try { await upa('outward_check', { approval_id: a.approval_id, action: 'web-browser.network_export_raw', tool: 'web-browser', target: site }); } catch (e) { return text(`not exported: ${e.message}`, 900); }
        list = pick(raw);
      }
      const dir = fs.existsSync(SHARED) ? path.join(SHARED, 'Outputs', 'network') : path.join(STATE, 'network');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = freeName(dir, `${site.replace(/[^\w.-]+/g, '_')}-${stamp}${a.raw ? '-RAW' : ''}.har`);
      fs.writeFileSync(file, JSON.stringify(toHar(list, { page: site, raw: !!a.raw }), null, 1));
      return text(`exported ${list.length} requests${a.raw ? ' RAW (contains credentials: keep it private, delete it when done)' : ' (redacted)'} → ${file}`);
    }),
  );

  server.registerTool(
    'flow_to_tool',
    {
      description:
        'Turn a recorded website flow into a small Kriya tool: groups the API calls, keeps the ones that carry the task (drops static files, telemetry, sign-in plumbing, third parties), infers parameters (path, query, body; which values came from earlier responses) and response shapes, ' +
        'and writes <UPA_HOME>/tools/<slug> (manifest, mcp.mjs, flow.json, runtime.mjs, README, test/replay-test.mjs against the recorded HAR), then runs that test. ' +
        'Every generated verb runs as fetch() inside the user\'s logged-in browser session (no credentials stored); reads run directly, verbs that change data need an approval ({action: "<slug>.<verb>", target}). ' +
        'Workflow: browser_network start → do the task → browser_network list (review with the user) → flow_to_tool dry_run → flow_to_tool → reload_tools. ' +
        'Input: your recording (`session`) or a HAR file (`har`); `include`/`exclude`: request ids or verb names.' + S,
      inputSchema: {
        name: z.string().min(2).max(60).describe('Tool name, e.g. "Acme Orders"; its slug is the folder name'),
        description: z.string().min(5).max(400),
        har: z.string().max(500).optional().describe('A HAR file instead of the session recording'),
        include: z.array(z.union([z.string(), z.number()])).max(100).optional(),
        exclude: z.array(z.union([z.string(), z.number()])).max(100).optional(),
        dry_run: z.boolean().optional().describe('Only the analysis, to review'),
        replace: z.boolean().optional().describe('Overwrite an existing tool of that slug'),
        session: SESSION,
      },
    },
    serial(async (a, tab, s) => {
      let entries, hints = {}, from, source;
      if (a.har) {
        const file = checkFile(a.har);
        entries = redactAll(fromHar(JSON.parse(fs.readFileSync(file, 'utf8'))));
        from = `HAR ${path.basename(file)}`;
        source = `HAR ${path.basename(file)}`;
      } else {
        const r = rec(s);
        await r.settle();
        const raw = r.raw();
        if (!raw.length) return text(`nothing recorded in session "${s}": browser_network({action: "start"}), do the task, then flow_to_tool`);
        try { await tab.attach(); } catch {}
        hints = await hintsFrom(raw, tab.c ? tab : null);
        entries = redactAll(raw);
        from = `recorded in browser session ${s}`;
        source = `network of ${siteOf(raw)} (session ${s})`;
      }
      const analysis = analyse(entries, { hints, include: (a.include ?? []).map(String), exclude: (a.exclude ?? []).map(String) });
      if (a.dry_run) return text(await wrapped(tab, source, `${report(analysis)}\n(dry run: nothing written)`), 3000);
      const slug = slugify(a.name);
      const dir = path.join(toolsDir(), slug);
      const g = generate({ dir, name: a.name, description: a.description, analysis, entries, from, replace: !!a.replace });
      const t = runReplay(dir);
      const next = t.ok
        ? `Next: show the user the verbs, then reload_tools; try a read verb first. Verbs that change data ask for request_approval({action: "${slug}.<verb>", target}).`
        : 'Fix flow.json (or record again), run `node --test test/replay-test.mjs` in the folder, then reload_tools.';
      return text(await wrapped(tab, source, `made tool "${slug}" in ${dir}: ${g.files.map((f) => path.relative(dir, f)).join(', ')}\n${t.line}\n${report(analysis, 1800)}\n${next}`), 3500);
    }),
  );
}
