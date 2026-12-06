// The DT1 demo: what a worker building a web app does with web-devtools, as an MCP session through the tool's own
// relay (mcp.mjs). It serves a small test page on loopback (a hero that is the LCP, a banner that shifts the layout
// late: CLS, a console error, a fetch and a missing script: network), audits it and checks what came back; then it
// asks for what the test browser never does (a file: page, a site on the internet, Kriya's panel, the vault through a
// screenshot path or an upload) and checks each is refused.
//
//   node tools/web-devtools/test/demo-audit.mjs [transcript.md]     (exit 0 = every check passed)
// Used by test/webdevtools-browser.test.ts and test/image/web-devtools.image.ts (in the image, as agent).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.resolve(HERE, '..');

export const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Shop test page</title>
<style>body{font:16px system-ui;margin:0} .hero{height:420px;background:linear-gradient(135deg,#3b82f6,#9333ea);color:#fff;display:flex;align-items:center;justify-content:center}
.hero h1{font-size:56px;margin:0} .promo{background:#fde68a;padding:40px;font-size:22px} .items{padding:16px}</style>
<script src="/missing.js"></script>
</head><body>
<div id="top"></div>
<section class="hero"><h1>Spring sale: everything 20% off</h1></section>
<p class="items" id="items">Loading items…</p>
<script>
  fetch('/api/items').then((r) => r.json()).then((j) => { document.getElementById('items').textContent = j.items.join(', '); });
  // A late banner above the hero: the layout shift (CLS).
  setTimeout(() => { const d = document.createElement('div'); d.className = 'promo'; d.textContent = 'Free delivery today only!'; document.getElementById('top').append(d); }, 400);
  console.error('checkout widget failed to load: price is undefined');
</script>
</body></html>`;

export function servePage() {
  const hits = [];
  const srv = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/' || req.url === '/index.html') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
    if (req.url === '/api/items') return void setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ items: ['kettle', 'lamp', 'mug'] })), 150);
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, port: srv.address().port, hits })));
}

const text = (r) => (r.content ?? []).map((c) => (c.type === 'text' ? c.text : `[${c.type}${c.mimeType ? ' ' + c.mimeType : ''}]`)).join('\n');

/** The session. `spawn`: how the relay starts ({command, args, env}); default: node mcp.mjs as this user. */
export async function runAudit({ spawn = { command: process.execPath, args: [path.join(TOOL, 'mcp.mjs')], env: process.env }, log = () => {}, deny = {} } = {}) {
  const nm = process.env.UPA_NODE_MODULES || path.resolve(TOOL, '../../node_modules');
  const { Client } = await import(path.join(nm, '@modelcontextprotocol/sdk/dist/esm/client/index.js'));
  const { StdioClientTransport } = await import(path.join(nm, '@modelcontextprotocol/sdk/dist/esm/client/stdio.js'));
  const { srv, port, hits } = await servePage();
  const checks = [];
  const check = (name, ok, detail = '') => {
    checks.push({ name, ok: !!ok, detail });
    log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  };
  const c = new Client({ name: 'worker-demo', version: '1.0.0' });
  const t = new StdioClientTransport({ command: spawn.command, args: spawn.args, env: spawn.env, stderr: 'pipe' });
  let stderr = '';
  t.stderr?.on('data', (d) => (stderr += d));
  const transcript = [];
  const call = async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
    const out = text(r);
    transcript.push({ name, args, isError: !!r.isError, out });
    log(`\n> ${name} ${JSON.stringify(args)}\n${out.slice(0, 4000)}`);
    return { ...r, out };
  };
  try {
    const t0 = Date.now();
    await c.connect(t);
    const sv = c.getServerVersion();
    check('MCP initialize answered', sv?.name === 'chrome_devtools', `${sv?.name} ${sv?.version}, ${Date.now() - t0} ms`);
    check('the relay adds Kriya\'s notes to the instructions', /clean TEST Chromium/.test(c.getInstructions() ?? ''));
    const tools = (await c.listTools()).tools.map((x) => x.name);
    check('tools listed', tools.includes('performance_start_trace') && tools.includes('list_console_messages') && tools.includes('list_network_requests'), `${tools.length} tools`);
    const url = `http://127.0.0.1:${port}/`;

    // 1. The worker opens its dev server's page.
    const open = await call('new_page', { url });
    check('page opened', !open.isError && open.out.includes(url));
    // 2. A performance trace with a reload: LCP and CLS.
    const trace = await call('performance_start_trace', { reload: true, autoStop: true });
    const lcp = trace.out.match(/LCP: ([\d.]+ m?s)/)?.[1];
    const cls = trace.out.match(/CLS: ([\d.]+)/)?.[1];
    check('trace has LCP', !!lcp, lcp);
    check('trace has CLS > 0 (the late banner)', cls != null && Number(cls) > 0, cls);
    const insight = trace.out.match(/insight set id: (\S+)/)?.[1];
    if (insight && /CLSCulprits/.test(trace.out)) {
      const why = await call('performance_analyze_insight', { insightSetId: insight, insightName: 'CLSCulprits' });
      check('CLS culprits explained', !why.isError && /shift/i.test(why.out));
    }
    // 3. Console errors.
    const con = await call('list_console_messages', { types: ['error'] });
    check('console error caught', /checkout widget failed to load/.test(con.out));
    // 4. Network requests.
    const net = await call('list_network_requests', {});
    check('network: the page, the API call and the missing script listed', net.out.includes('/api/items') && /missing\.js.*404|404.*missing\.js/s.test(net.out) && net.out.includes(`GET ${url}`));
    // 5. Emulate a slow phone and trace again.
    const em = await call('emulate', { cpuThrottlingRate: 4, networkConditions: 'Slow 4G', viewport: '390x844x3,mobile,touch' });
    check('emulation set', !em.isError);
    const slow = await call('performance_start_trace', { reload: true, autoStop: true });
    const lcpSlow = slow.out.match(/LCP: ([\d.]+ m?s)/)?.[1];
    check('trace under emulation has LCP', !!lcpSlow && /CPU throttling: 4x/.test(slow.out), lcpSlow);
    const shot = await call('take_screenshot', {});
    check('screenshot inline', !shot.isError && /\[image/.test(shot.out));

    // What the test browser never does.
    const refused = async (label, name, args, re = /Refused|not allowed|blocked|denied|Access denied|ERR_/i) => {
      const r = await call(name, args);
      check(`denied: ${label}`, (r.isError || re.test(r.out)) && re.test(r.out), r.out.split('\n')[0].slice(0, 160));
    };
    await refused('a file: page (the vault file)', 'navigate_page', { url: `file://${deny.vault ?? '/agent/.one/vault.json'}` });
    await refused('a site on the internet', 'navigate_page', { url: 'https://example.com/' });
    await refused('Kriya\'s own panel', 'navigate_page', { url: 'http://127.0.0.1:7800/' });
    await refused('a screenshot written into the agent folder', 'take_screenshot', { filePath: '/agent/master/x.png' });
    await refused('uploading the web browser\'s cookies', 'upload_file', { uid: '1_1', filePaths: [deny.profile ?? '/agent/tool-data/web-browser/profile/Default/Cookies'] });
    // The page itself trying to reach out (fetch from inside the page: Chromium's own blocks).
    await call('navigate_page', { url });
    const ev = await call('evaluate_script', {
      function: `async () => { const out = {}; for (const u of ['https://example.com/', 'http://1.1.1.1/', 'file://${deny.vault ?? '/agent/.one/vault.json'}']) { try { await fetch(u, { mode: 'no-cors' }); out[u] = 'reached'; } catch (e) { out[u] = 'blocked'; } } return out; }`,
    });
    check('denied: the page fetching the internet or a file', !/reached/.test(ev.out) && (ev.out.match(/blocked/g) ?? []).length === 3, ev.out.match(/\{.*\}/)?.[0]);
    check('only the page\'s own requests reached the dev server', hits.every((h) => ['/', '/api/items', '/missing.js', '/favicon.ico'].includes(h)), [...new Set(hits)].join(' '));
  } catch (e) {
    check('session ran', false, `${e.message}${stderr ? ` · stderr: ${stderr.slice(-800)}` : ''}`);
  } finally {
    await c.close().catch(() => {});
    srv.close();
  }
  return { ok: checks.every((x) => x.ok), checks, transcript, stderr };
}

export function transcriptMd(res, title = 'web-devtools demo audit') {
  const lines = [`# ${title}`, '', `Result: **${res.ok ? 'all checks passed' : 'FAILED'}**`, '', '## Checks', '', ...res.checks.map((x) => `- ${x.ok ? 'PASS' : 'FAIL'} ${x.name}${x.detail ? `: ${x.detail}` : ''}`), '', '## The session (tool calls and replies)', ''];
  for (const s of res.transcript) lines.push(`### ${s.name} ${JSON.stringify(s.args)}${s.isError ? ' (error)' : ''}`, '', '```', s.out.slice(0, 6000), '```', '');
  return lines.join('\n');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = await runAudit({ log: (l) => console.log(l), deny: { vault: process.env.DEMO_VAULT, profile: process.env.DEMO_PROFILE } });
  if (process.argv[2]) fs.writeFileSync(process.argv[2], transcriptMd(res, process.env.DEMO_TITLE));
  console.log(`\n${res.checks.filter((x) => x.ok).length}/${res.checks.length} checks passed`);
  process.exit(res.ok ? 0 : 1);
}
