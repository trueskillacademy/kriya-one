// NAT-QA2 unit tests: node --test qa-walkthrough.test.ts (Node ≥ 24 runs .ts directly).
// Covers journeys.mjs manifest integrity, run.mjs invariants (pure helpers), shard.mjs baseline skipping and ≤3/≤4
// batching (with real PNGs encoded here), and dashboard.mjs rendering.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import zlib from 'node:zlib';
// @ts-ignore .mjs without types
import { JOURNEYS, THEMES, plan, validateManifest, keyOf } from '../scripts/qa-walkthrough/journeys.mjs';
// @ts-ignore
import { parseArgs, scanText, detectReloadLoop, evaluateCheckpoint, allowedHttp, secFetchFor, ENV_LIMIT_RE, installWorld } from '../scripts/qa-walkthrough/run.mjs';
import { spawnSync } from 'node:child_process';
import { DirectSessionHost } from '../server/sessionhost.ts';
// @ts-ignore
import { decodePngGray, dHash, hamming, fingerprint, cacheDecision, packShards, runShard, tokenStats, juryWorkflowPy, imageTokens, VERDICT_SCHEMA } from '../scripts/qa-walkthrough/shard.mjs';
// @ts-ignore
import { renderDashboard, buildDashboard, overallOf, computeKpis, esc } from '../scripts/qa-walkthrough/dashboard.mjs';

// ---------------------------------------------------------------- a tiny PNG encoder (RGB, 8-bit, chosen filter)

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return (buf: Buffer) => {
    let c = -1;
    for (const b of buf) c = t[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
})();
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(CRC(td));
  return Buffer.concat([len, td, crc]);
}
/** pixel(x, y) → [r, g, b]; filter 0 (none) or 1 (sub) or 2 (up) for every row. */
function png(w: number, h: number, pixel: (x: number, y: number) => number[], filter = 0) {
  const raw = Buffer.alloc(h * (w * 3 + 1));
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const r = Buffer.alloc(w * 3);
    for (let x = 0; x < w; x++) r.set(pixel(x, y), x * 3);
    rows.push(r);
  }
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1);
    raw[o] = filter;
    for (let i = 0; i < w * 3; i++) {
      const v = rows[y][i];
      const pred = filter === 1 ? (i >= 3 ? rows[y][i - 3] : 0) : filter === 2 ? (y ? rows[y - 1][i] : 0) : 0;
      raw[o + 1 + i] = (v - pred) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const gradient = (shift = 0) => (x: number, y: number) => {
  const v = Math.min(255, Math.max(0, ((x * 255) / 63 + shift) | 0));
  return [v, (y * 4) & 255, 255 - v];
};
const blocks = (x: number, y: number) => ((x >> 3) + (y >> 3)) % 2 ? [250, 250, 250] : [10, 20, 30];

// ---------------------------------------------------------------- journeys.mjs

describe('journeys.mjs manifest', () => {
  test('manifest is valid: unique ids, known ops/worlds/themes, intent on every journey', () => {
    assert.deepEqual(validateManifest(), []);
  });
  test('covers the founder walkthrough the brief asks for', () => {
    const ids = new Set(JOURNEYS.map((j: any) => j.id));
    for (const id of ['setup-password', 'setup-password-dark-toggle', 'setup-providers-detected', 'setup-providers-signedout', 'setup-voice-checklist', 'setup-ready-cta', 'chat-empty', 'chat-excels-dialog', 'chat-topbar-audit', 'chat-spoken-turn', 'devterm', 'express-glance', 'express-signins', 'express-voice', 'express-instructions', 'express-search', 'advanced-engines', 'advanced-signins-ai', 'advanced-signins-chatapps', 'advanced-signins-github', 'advanced-signins-gcloud', 'advanced-look', 'advanced-voice-map', 'advanced-computers-map', 'advanced-safety-shield', 'advanced-files-shares', 'advanced-system-diagnostics', 'mobile-chat', 'mobile-settings'])
      assert.ok(ids.has(id), `missing journey ${id}`);
  });
  test('OS-Spy journeys assert openExternal (https) and pickFolder', () => {
    const asserts = JOURNEYS.flatMap((j: any) => [...j.steps, ...(j.shotThen ?? [])].filter((s: any) => s.do === 'assert' && s.kind === 'osSpy').map((s: any) => ({ id: j.id, ...s })));
    assert.ok(asserts.some((a: any) => a.op === 'openExternal' && a.match.startsWith('^https://')));
    assert.ok(asserts.some((a: any) => a.op === 'pickFolder' && a.id === 'advanced-files-shares'));
  });
  test('the pre-password ◐ journey asserts 0 navigations, 0 401 and a typeable input', () => {
    const j = JOURNEYS.find((x: any) => x.id === 'setup-password-dark-toggle');
    const kinds = j.steps.filter((s: any) => s.do === 'assert').map((s: any) => `${s.kind}:${s.max ?? s.status ?? ''}`);
    assert.ok(kinds.includes('maxNavigations:0') && kinds.includes('noStatus:401') && kinds.includes('interactive:'));
    assert.ok(j.steps.findIndex((s: any) => s.do === 'click' && s.sel === '#theme') < j.steps.findIndex((s: any) => s.kind === 'maxNavigations'));
  });
  test('plan(): per theme per world, manifest order, filter', () => {
    const p = plan({ themes: THEMES });
    assert.deepEqual(p.map((l: any) => `${l.world}/${l.theme}`), ['signedin/light', 'signedout/light', 'signedin/dark', 'signedout/dark']);
    assert.equal(p[0].journeys[0].id, 'setup-password');
    assert.ok(!p[2].journeys.some((j: any) => j.id === 'setup-password-dark-toggle'), 'the light→dark flip runs from light only');
    assert.deepEqual(plan({ themes: ['dark'], filter: '^mobile-' }).flatMap((l: any) => l.journeys.map((j: any) => j.id)), ['mobile-chat', 'mobile-settings']);
    assert.equal(keyOf('chat-empty', 'dark'), 'chat-empty--dark');
  });
  test('validateManifest catches duplicates and unknown ops', () => {
    const bad = [{ id: 'a', area: 'x', title: 't', intent: 'i', world: 'signedin', steps: [{ do: 'teleport' }] }, { id: 'a', world: 'moon', steps: [] }];
    const p = validateManifest(bad);
    assert.ok(p.some((s: string) => s.includes('duplicate id: a')));
    assert.ok(p.some((s: string) => s.includes('unknown op teleport')));
    assert.ok(p.some((s: string) => s.includes('unknown world moon')));
  });
});

// ---------------------------------------------------------------- run.mjs invariants

describe('run.mjs mock Claude on the direct host (0.5.2 chat-spoken-turn)', () => {
  // NAT-NOTMUX1 runs Claude on a pseudo-terminal and pastes each turn as one bracketed paste, then Enter (CR) 0.5 s
  // later. Claude Code (Ink) reads its terminal in raw mode, so the paste arrives whole. A mock left in canonical mode
  // gets the spoken header "[you (spoken) · hh:mm]" as one turn and the question as another: no SAY: reply, meta.say null.
  const hasScript = process.platform !== 'win32' && spawnSync('sh', ['-c', 'command -v script']).stdout.length > 0;
  test('a pasted spoken prompt is ONE turn, answered with SAY:', { skip: !hasScript }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa2-mock-tty-'));
    const host = new DirectSessionHost();
    try {
      const w = installWorld(root, { signedIn: true, spyFile: path.join(root, 'spy.jsonl') });
      fs.writeFileSync(path.join(w.agentDir, 'CLAUDE.md'), 'Spoken turns: start the reply with SAY: and one short sentence.\n');
      const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: w.homeDir, CLAUDE_CONFIG_DIR: w.claudeDir };
      await host.startDirect('qa2-mock', { file: w.claudeBin, args: ['--session-id', 'qa2-tty'], cwd: w.agentDir, env, tty: true });
      const waitFor = async (fn: () => boolean | Promise<boolean>, ms = 10_000) => {
        for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await fn()) return true;
        return false;
      };
      assert.ok(await waitFor(async () => /❯/.test(await host.capturePane('qa2-mock'))), await host.capturePane('qa2-mock'));
      await host.pasteAndSubmit('qa2-mock', '[you (spoken) · 12:00]\nCheck my setup');
      const turns = () => (fs.existsSync(w.mockLog) ? fs.readFileSync(w.mockLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.event === 'turn') : []);
      assert.ok(await waitFor(() => turns().length > 0), 'no turn');
      await new Promise((r) => setTimeout(r, 1200)); // a second (split) turn would land by now
      const t = turns();
      assert.equal(t.length, 1, `turns: ${JSON.stringify(t.map((x) => x.prompt))}`);
      assert.equal(t[0].spoken, true);
      assert.match(t[0].prompt, /\[you \(spoken\) · 12:00\]\s+Check my setup/);
      assert.match(await host.capturePane('qa2-mock'), /SAY: Hello! Everything is set up/);
    } finally {
      await host.killAll();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('run.mjs invariants', () => {
  test('parseArgs: defaults, both themes, errors', () => {
    const o = parseArgs(['--repo', '/r', '--out', '/o']);
    assert.deepEqual(o.themes, ['light', 'dark']);
    assert.equal(o.bridge, 'auto');
    assert.deepEqual(parseArgs(['--repo', 'r', '--out', 'o', '--theme', 'dark', '--net-bridge', 'off']).themes, ['dark']);
    assert.equal(parseArgs(['--repo', 'r', '--out', 'o', '--net-bridge', 'on']).bridge, true);
    assert.throws(() => parseArgs(['--theme', 'sepia']), /light, dark or both/);
    assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
  });
  test('scanText bans nullnull / onnull / undefined / NaN / [object Object], not innocent words', () => {
    const s = scanText('Signed in as nullnull · Last seen onnull · value undefined · NaN% · [object Object]');
    assert.deepEqual(s.leaks.map((l: any) => l.match), ['nullnull', 'onnull', 'undefined', 'NaN', '[object Object]']);
    assert.equal(scanText('Nullable fields are undefinedness-safe; Banana bread').leaks.length, 0);
    assert.equal(scanText('Runs in Docker on the host').docker[0].match, 'Docker');
  });
  test('detectReloadLoop: the /setup ↔ /login loop is caught, normal navigation is not', () => {
    assert.equal(detectReloadLoop(['/setup', '/login', '/setup', '/login', '/setup'], 1).loop, true);
    assert.equal(detectReloadLoop(['/setup'], 1).loop, false);
    assert.equal(detectReloadLoop(['/setup', '/'], 2).loop, false);
    // JOURNEYLIMIT1: chat-empty makes 4 intentional main-frame navigations with 0 gotos:
    // /setup → / (click Ready), / → /universe (viewgate.js), /universe replaceState (desk: true), /universe → / (click #back).
    assert.equal(detectReloadLoop(['/', '/universe', '/universe', '/'], 0).loop, false);
    assert.equal(detectReloadLoop(['/', '/universe', '/universe', '/', '/universe'], 0).loop, true);
    assert.equal(detectReloadLoop(['/', '/universe', '/universe', '/universe'], 0).loop, true);
  });
  test('evaluateCheckpoint: PASS, FAIL on errors/overflow/asserts, WARN-only stays PASS, env limits → BLOCKED', () => {
    assert.equal(evaluateCheckpoint({}, []).status, 'PASS');
    assert.equal(evaluateCheckpoint({ overflowPx: 30 }).status, 'FAIL');
    assert.equal(evaluateCheckpoint({ http: [{ status: 401, method: 'POST', url: '/api/one/appearance' }] }).status, 'FAIL');
    assert.equal(evaluateCheckpoint({}, [{ name: 'osSpy:pickFolder', ok: false, detail: 'none' }]).status, 'FAIL');
    const warn = evaluateCheckpoint({ dockerCopy: [{ match: 'Docker', context: '…' }], idleReqPerSec: 9 });
    assert.equal(warn.status, 'PASS');
    assert.deepEqual(warn.anomalies.map((a: any) => a.severity), ['warn', 'warn']);
    const env = evaluateCheckpoint({ http: [{ status: 500, method: 'POST', url: '/x' }] }, [{ name: 'steps', ok: false, detail: 'timeout' }], { envNotes: ['error connecting to /tmp/tmux-1000/kriya-signin-x (Operation not permitted)'] });
    assert.equal(env.status, 'BLOCKED');
    assert.ok(ENV_LIMIT_RE.test('net::ERR_NETWORK_ACCESS_DENIED'));
  });
  test('allowHttp lets a journey expect its own 400s (and their console lines) without hiding others', () => {
    const allow = [{ status: 400, url: '/api/one/open-external' }];
    assert.equal(allowedHttp({ status: 400, url: '/api/one/open-external' }, allow), true);
    assert.equal(allowedHttp({ status: 400, url: '/api/one/other' }, allow), false);
    const t = { http: [{ status: 400, method: 'POST', url: '/api/one/open-external' }], console: ['Failed to load resource: the server responded with a status of 400 (Bad Request)'] };
    assert.equal(evaluateCheckpoint(t, [], { allowHttp: allow }).status, 'PASS');
    assert.equal(evaluateCheckpoint(t, []).status, 'FAIL');
  });
  test('secFetchFor restores what Chromium sends (Kriya issues its panel key only to a real navigation)', () => {
    const req = (type: string, nav: boolean, framed = false) => ({ resourceType: () => type, isNavigationRequest: () => nav, frame: () => ({ parentFrame: () => (framed ? {} : null) }) });
    assert.deepEqual(secFetchFor(req('document', true)), { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'same-origin', 'sec-fetch-user': '?1' });
    assert.equal(secFetchFor(req('document', true, true))['sec-fetch-dest'], 'iframe');
    assert.equal(secFetchFor(req('script', false))['sec-fetch-dest'], 'script');
    assert.equal(secFetchFor(req('fetch', false))['sec-fetch-mode'], 'cors');
  });
});

// ---------------------------------------------------------------- shard.mjs

describe('shard.mjs fingerprints', () => {
  test('decodePngGray reads every filter type identically', () => {
    const a = decodePngGray(png(64, 40, gradient(), 0));
    for (const f of [1, 2]) assert.deepEqual(decodePngGray(png(64, 40, gradient(), f)).gray, a.gray);
    assert.equal(a.width, 64);
    assert.equal(a.height, 40);
  });
  test('dHash: identical image → Δ0, tiny change → small Δ, different layout → large Δ', () => {
    const h0 = dHash(decodePngGray(png(64, 40, gradient())));
    const h1 = dHash(decodePngGray(png(64, 40, gradient(2))));
    const h2 = dHash(decodePngGray(png(64, 40, blocks)));
    assert.equal(h0.length, 16);
    assert.equal(hamming(h0, h0), 0);
    assert.ok(hamming(h0, h1) <= 4, `small change Δ${hamming(h0, h1)}`);
    assert.ok(hamming(h0, h2) > 10, `layout change Δ${hamming(h0, h2)}`);
  });
  test('cacheDecision: exact, perceptual, changed, failed, new', () => {
    const fp = fingerprint(png(64, 40, gradient()));
    const fp2 = fingerprint(png(64, 40, gradient(2)));
    const cp = { status: 'PASS', domHash: 'd1', textHash: 't1' };
    const base = { sha256: fp.sha256, dhash: fp.dhash, domHash: 'd1', textHash: 't1', verdict: 'PASS' };
    assert.equal(cacheDecision(cp, fp, base).decision, 'CACHED_PASS');
    assert.equal(cacheDecision(cp, fp, base).how, 'exact sha256');
    assert.match(cacheDecision(cp, fp2, base).how, /perceptual/);
    assert.equal(cacheDecision({ ...cp, textHash: 't2' }, fp2, base).decision, 'CHANGED');
    assert.equal(cacheDecision({ ...cp, status: 'FAIL' }, fp, base).decision, 'DET_FAIL');
    assert.equal(cacheDecision(cp, fp, undefined).decision, 'NEW');
    assert.equal(cacheDecision(cp, fp, { ...base, verdict: 'DEFECT' }).decision, 'CHANGED');
  });
  test('packShards: never more than 3 (default) and clamps to 4', () => {
    const items = Array.from({ length: 10 }, (_, i) => i);
    assert.deepEqual(packShards(items, 3).map((s: any) => s.length), [3, 3, 3, 1]);
    assert.ok(packShards(items, 9).every((s: any) => s.length <= 4));
    assert.deepEqual(packShards([], 3), []);
  });
  test('tokenStats: sharding beats one long context; the cache removes judged screens', () => {
    const img = imageTokens(1280, 800);
    assert.equal(img, 1366);
    const t = tokenStats({ total: 55, judged: 55, size: 3, imgTokens: img, shards: 19 });
    assert.ok(t.savingVsNaivePct > 90);
    const c = tokenStats({ total: 55, judged: 2, size: 3, imgTokens: img, shards: 1 });
    assert.ok(c.savingFromCachePct > 90 && c.cachedScreens === 53);
  });
});

function fakeRun(dir: string, n = 7, failIdx = -1) {
  fs.mkdirSync(path.join(dir, 'screenshots'), { recursive: true });
  const checkpoints = Array.from({ length: n }, (_, i) => {
    const key = `j${i}--light`;
    fs.writeFileSync(path.join(dir, 'screenshots', `${key}.png`), png(64, 40, i % 2 ? blocks : gradient(i * 40)));
    return { key, journey: `j${i}`, title: `Journey <${i}>`, area: i < 3 ? 'Setup' : 'Settings', intent: 'Calm screen', theme: 'light', world: 'signedin', viewport: { width: 1280, height: 800 }, status: i === failIdx ? 'FAIL' : 'PASS', screenshot: `screenshots/${key}.png`, domHash: `d${i}`, textHash: `t${i}`, telemetry: { http: [], osSpy: i === 1 ? [{ kind: 'pickFolder', file: 'zenity', args: [], source: 'path-shim' }] : [] }, asserts: i === 1 ? [{ name: 'osSpy:pickFolder', ok: true, detail: 'path-shim' }] : [], anomalies: i === failIdx ? [{ kind: 'overflow', severity: 'error', detail: 'horizontal overflow 30px' }] : [] };
  });
  fs.writeFileSync(path.join(dir, 'run-report.json'), JSON.stringify({ commit: 'e09fbce', viewport: { width: 1280, height: 800 }, themes: ['light'], checkpoints }));
}

describe('shard.mjs baseline skipping and batching (end to end on files)', () => {
  test('first run: every screen NEW in shards of ≤3; accept; second run: 0 shards, all CACHED_PASS; a failure always goes to the jury', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa2-shard-'));
    const baselines = path.join(dir, 'baselines');
    fakeRun(dir, 7);
    const s1 = runShard({ report: path.join(dir, 'run-report.json'), baselines, size: 3, accept: true });
    assert.equal(s1.counts.NEW, 7);
    assert.deepEqual(s1.shards.length, 3);
    const sh = JSON.parse(fs.readFileSync(path.join(dir, 'shards', 'shard-01.json'), 'utf8'));
    assert.equal(sh.items.length, 3);
    assert.ok(fs.existsSync(sh.items[0].screenshot));
    assert.deepEqual(sh.schema, VERDICT_SCHEMA);
    assert.match(sh.prompt, /picky manual QA walkthrough/);
    assert.equal(s1.accepted, 7);

    const s2 = runShard({ report: path.join(dir, 'run-report.json'), baselines, size: 3 });
    assert.equal(s2.counts.CACHED_PASS, 7);
    assert.equal(s2.shards.length, 0);
    assert.equal(s2.tokens.judgedScreens, 0);

    fakeRun(dir, 7, 4); // same pixels, but j4 now fails deterministically
    const s3 = runShard({ report: path.join(dir, 'run-report.json'), baselines, size: 3 });
    assert.equal(s3.counts.DET_FAIL, 1);
    assert.equal(s3.shards.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'shards', 'shard-01.json'), 'utf8')).items[0].id, 'j4--light');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  test('a jury DEFECT never becomes the baseline', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa2-shard-'));
    fakeRun(dir, 3);
    const vf = path.join(dir, 'verdicts.json');
    fs.writeFileSync(vf, JSON.stringify({ verdicts: [{ id: 'j0--light', status: 'DEFECT', summary: 'x', issues: [] }, { id: 'j1--light', status: 'WARN', summary: 'y', issues: [] }] }));
    const s = runShard({ report: path.join(dir, 'run-report.json'), baselines: path.join(dir, 'b'), size: 3, accept: true, verdicts: vf });
    assert.equal(s.accepted, 2);
    const h = JSON.parse(fs.readFileSync(path.join(dir, 'b', 'hashes.json'), 'utf8'));
    assert.equal(h.entries['j0--light'], undefined);
    assert.equal(h.entries['j1--light'].verdict, 'WARN_ACCEPTED');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  test('jury_workflow.py uses parallel + agent, flash/haiku first and Opus only for DEFECT', () => {
    const py = juryWorkflowPy('shards');
    assert.match(py, /parallel\(\[\(lambda p=p: judge_shard\(p\)\)/);
    assert.match(py, /JURY_FAST_MODEL", "flash"/);
    assert.match(py, /if v\["status"\] == "DEFECT"/);
    assert.match(py, /JURY_ESCALATE_MODEL", "opus"/);
  });
});

// ---------------------------------------------------------------- dashboard.mjs

describe('dashboard.mjs rendering', () => {
  test('KPIs, defects first, escaping, filters, Kriya tokens (never --ts-ink)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa2-dash-'));
    fakeRun(dir, 5, 2);
    runShard({ report: path.join(dir, 'run-report.json'), baselines: '', size: 3 });
    fs.writeFileSync(path.join(dir, 'verdicts.json'), JSON.stringify({ verdicts: [{ id: 'j3--light', status: 'WARN', summary: 'Placeholder truncated', issues: [{ category: 'visual-polish', severity: 'WARN', where: 'chat input', what: 'cut off', fix: 'shorten' }] }] }));
    const tokens = path.join(dir, 'src-tokens.css');
    fs.writeFileSync(tokens, ':root{--ts-text:#0B1433}');
    const { out, kpis } = buildDashboard({ run: dir, tokens });
    const html = fs.readFileSync(out, 'utf8');
    assert.ok(fs.existsSync(path.join(dir, 'tokens.css')));
    assert.equal(kpis.detFail, 1);
    assert.equal(kpis.osSpyProofs, 1);
    assert.equal(kpis.juryWarn, 1);
    assert.ok(html.indexOf('id="h-triage"') < html.indexOf('id="h-gal"'));
    const triage = html.slice(html.indexOf('id="h-triage"'), html.indexOf('id="h-spy"'));
    assert.ok(triage.indexOf('t-j2--light') < triage.indexOf('t-j3--light'), 'FAIL before WARN');
    assert.ok(html.includes('Journey &lt;2&gt;') && !html.includes('Journey <2>'));
    assert.ok(!html.includes('--ts-ink'));
    assert.match(html, /<link rel="stylesheet" href="tokens.css">/);
    assert.match(html, /data-status="FAIL"/);
    assert.match(html, /name="shot-theme" value="dark"/);
    assert.match(html, /OS-Spy/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  test('overallOf ranks FAIL > DEFECT > BLOCKED > WARN > PASS', () => {
    assert.equal(overallOf({ status: 'FAIL' }, { status: 'PASS' }), 'FAIL');
    assert.equal(overallOf({ status: 'PASS' }, { status: 'DEFECT' }), 'DEFECT');
    assert.equal(overallOf({ status: 'BLOCKED' }, null), 'BLOCKED');
    assert.equal(overallOf({ status: 'PASS', anomalies: [{ severity: 'warn' }] }, null), 'WARN');
    assert.equal(overallOf({ status: 'PASS', anomalies: [] }, { status: 'PASS' }), 'PASS');
    assert.equal(esc(`<a href="x">'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&lt;/a&gt;');
  });
  test('renders without a shard summary or verdicts (jury pending)', () => {
    const html = renderDashboard({ report: { checkpoints: [], themes: ['light'] } });
    assert.match(html, /Nothing to triage/);
    assert.equal(computeKpis({ checkpoints: [] }, null, null).juryDone, false);
  });
});
