#!/usr/bin/env node
// NAT-QA2 shard: the token-efficient, stateless Vision Jury.
//
//   node shard.mjs --report <out>/run-report.json [--baselines <dir>] [--size 3] [--out <dir>] [--accept]
//                  [--verdicts <verdicts.json>]
//
// 1. Fingerprints every screenshot: exact SHA-256 of the PNG + a pure-Node perceptual dHash (64-bit, 9×8 grayscale)
//    + the run's structural DOM hash and digit-normalised text hash.
// 2. Compares with <baselines>/hashes.json: an unchanged screen that passed before is CACHED_PASS (0 tokens).
//    Exact match → CACHED_PASS; dHash Hamming ≤ 4 AND same DOM + text hash → CACHED_PASS (perceptual).
//    A checkpoint that FAILED deterministically always goes to the jury (the founder wants to see breakage).
// 3. Packs ONLY new / changed / failed screens into independent shards of ≤ --size (3–4) screenshots, each with the
//    picky-founder rubric and a strict JSON schema: shards/shard-01.json, … The jury forgets every image when a shard
//    is done (no growing conversation), so cost is linear in screens judged, not quadratic.
// 4. Writes jury_workflow.py (parallel flash/haiku shards, Opus only for DEFECT items) and shard-summary.json with
//    the token accounting.
// --accept: write the current fingerprints of PASS checkpoints (and jury PASS/WARN from --verdicts) as the baseline.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

// ---------------------------------------------------------------- PNG → grayscale → dHash (pure Node)

/** Decode an 8-bit, non-interlaced PNG (Playwright's) → { width, height, gray: Uint8Array }. */
export function decodePngGray(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let ctype = 0;
  let interlace = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      ctype = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8 || interlace) throw new Error(`unsupported PNG (depth ${depth}, interlace ${interlace})`);
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype];
  if (!ch) throw new Error(`unsupported PNG color type ${ctype}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const cur = Buffer.alloc(stride);
  const prev = Buffer.alloc(stride);
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? cur[i - ch] : 0;
      const b = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = x * ch;
      gray[y * width + x] = ch >= 3 ? (cur[o] * 299 + cur[o + 1] * 587 + cur[o + 2] * 114) / 1000 : cur[o];
    }
    cur.copy(prev);
  }
  return { width, height, gray };
}

/** Box-average downscale of a grayscale image to w×h. */
export function downscale({ width, height, gray }, w, h) {
  const out = new Float64Array(w * h);
  for (let ty = 0; ty < h; ty++) {
    const y0 = Math.floor((ty * height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * height) / h));
    for (let tx = 0; tx < w; tx++) {
      const x0 = Math.floor((tx * width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * width) / w));
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += gray[y * width + x];
      out[ty * w + tx] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/** 64-bit difference hash as 16 hex chars: each bit = is this cell brighter than its right neighbour (9×8 grid). */
export function dHash(img) {
  const g = downscale(img, 9, 8);
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += g[y * 9 + x] > g[y * 9 + x + 1] ? '1' : '0';
  return BigInt('0b' + bits).toString(16).padStart(16, '0');
}

export function hamming(a, b) {
  if (!a || !b) return 64;
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

export function fingerprint(pngBuf) {
  return { sha256: crypto.createHash('sha256').update(pngBuf).digest('hex'), dhash: dHash(decodePngGray(pngBuf)) };
}

// ---------------------------------------------------------------- the cache decision

export const PERCEPTUAL_MAX_DISTANCE = 4;

/**
 * NEW (no baseline) · CHANGED · DET_FAIL (deterministic failure) · CACHED_PASS (exact or perceptual match of a
 * baseline that passed). Returns { decision, how, distance }.
 */
export function cacheDecision(cp, fp, base) {
  if (cp.status !== 'PASS') return { decision: cp.status === 'BLOCKED' ? 'BLOCKED' : 'DET_FAIL', how: 'deterministic', distance: null };
  if (!base) return { decision: 'NEW', how: 'no baseline', distance: null };
  if (base.verdict && base.verdict !== 'PASS' && base.verdict !== 'WARN_ACCEPTED') return { decision: 'CHANGED', how: `baseline verdict ${base.verdict}`, distance: null };
  if (fp.sha256 === base.sha256) return { decision: 'CACHED_PASS', how: 'exact sha256', distance: 0 };
  const d = hamming(fp.dhash, base.dhash);
  if (d <= PERCEPTUAL_MAX_DISTANCE && cp.domHash === base.domHash && cp.textHash === base.textHash) return { decision: 'CACHED_PASS', how: `perceptual dHash Δ${d} + same DOM/text`, distance: d };
  return { decision: 'CHANGED', how: `dHash Δ${d}${cp.domHash !== base.domHash ? ', DOM changed' : ''}${cp.textHash !== base.textHash ? ', text changed' : ''}`, distance: d };
}

/** Split items into shards of at most `size` (3–4), keeping a journey's light/dark pair together when it fits. */
export function packShards(items, size = 3) {
  const n = Math.max(1, Math.min(4, size));
  const shards = [];
  let cur = [];
  for (const it of items) {
    if (cur.length >= n) shards.push(cur), (cur = []);
    cur.push(it);
  }
  if (cur.length) shards.push(cur);
  return shards;
}

// ---------------------------------------------------------------- the rubric and the schema

export const RUBRIC = `You are the founder of Kriya, doing a picky manual QA walkthrough of Kriya One Native (a private AI
assistant app for non-technical business owners). Judge each screenshot ONLY against what is visible and the screen's
stated intent. Be strict but fair: a real user must find it obvious, calm and polished.

Check every screenshot for:
1. visual-polish — misalignment, inconsistent spacing, clipped/overlapping text, truncated labels or placeholders,
   stray borders, low-quality icons, odd empty space.
2. copy-clarity — is it obvious what to do next? Short, plain-English sentences; no contradictions.
3. jargon — developer/infra words a business owner should not see in Express or setup (CLI, tmux, ONNX, Docker,
   container, jail, token, JSONL, PID, port numbers…). Advanced settings may use technical words if explained.
4. duplicate-controls — two controls doing the same job (e.g. two model/engine dropdowns, two Save buttons).
5. broken-layout — horizontal scroll, overflow, elements off-screen, overlapping panels, unreadable at this size.
6. contrast — text or icons that are hard to read in this theme (light or dark); dark-mode leftovers in light and
   vice versa (white boxes in dark mode, etc).
7. missing-feedback — a long action without progress, spinner or state; no confirmation after an action.
8. leaks — literal null / undefined / NaN / [object Object] / raw JSON / stack traces on screen.

Severity: DEFECT = a user would be blocked, confused, or would see something broken/embarrassing. WARN = polish
issue a picky founder would fix before release. PASS = nothing worth fixing.
Return ONLY JSON matching the schema. One verdict per screenshot id, same order as given. Keep summary ≤ 20 words;
each issue names the category, where on the screen, and a concrete fix.`;

export const VERDICT_SCHEMA = {
  type: 'object',
  required: ['shard', 'verdicts'],
  additionalProperties: false,
  properties: {
    shard: { type: 'string' },
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'status', 'summary', 'issues'],
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          status: { enum: ['PASS', 'WARN', 'DEFECT'] },
          summary: { type: 'string' },
          issues: {
            type: 'array',
            items: {
              type: 'object',
              required: ['category', 'severity', 'where', 'what', 'fix'],
              additionalProperties: false,
              properties: {
                category: { enum: ['visual-polish', 'copy-clarity', 'jargon', 'duplicate-controls', 'broken-layout', 'contrast', 'missing-feedback', 'leaks'] },
                severity: { enum: ['WARN', 'DEFECT'] },
                where: { type: 'string' },
                what: { type: 'string' },
                fix: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
};

// ---------------------------------------------------------------- token accounting

/** Claude vision ≈ width×height/750 tokens per image (images are resized to ≤ 1568 px on the long edge first). */
export function imageTokens(w = 1280, h = 800) {
  const s = Math.min(1, 1568 / Math.max(w, h));
  return Math.ceil((w * s * (h * s)) / 750);
}
export const RUBRIC_TOKENS = Math.ceil(RUBRIC.length / 4) + 350; // rubric + schema
export const ITEM_TEXT_TOKENS = 140; // id, intent, telemetry digest per screenshot
export const VERDICT_TOKENS = 160; // output per screenshot

/**
 * naive: one long walkthrough conversation that keeps every screenshot in context, so turn k re-reads k images
 *        (Σ k·img) — what a single agent "looking at every screen" costs.
 * sharded: each shard is a fresh context: rubric once + its ≤ size images + outputs; images forgotten after.
 * cached: sharded, but only for the screens the baseline cache could not clear.
 */
export function tokenStats({ total, judged, size, imgTokens, shards }) {
  const per = imgTokens + ITEM_TEXT_TOKENS;
  let naive = 0;
  for (let k = 1; k <= total; k++) naive += RUBRIC_TOKENS + k * per + VERDICT_TOKENS;
  const shardCost = (n, s) => Math.ceil(n / s) * RUBRIC_TOKENS + n * (per + VERDICT_TOKENS);
  const shardedAll = shardCost(total, size);
  const cached = shards * RUBRIC_TOKENS + judged * (per + VERDICT_TOKENS);
  const pct = (a, b) => (b ? +(100 * (1 - a / b)).toFixed(1) : 0);
  return { imageTokens: imgTokens, naiveSingleContext: naive, shardedNoCache: shardedAll, shardedWithCache: cached, savingVsNaivePct: pct(cached, naive), savingFromCachePct: pct(cached, shardedAll), cachedScreens: total - judged, judgedScreens: judged };
}

// ---------------------------------------------------------------- main

export function parseArgs(argv) {
  const o = { report: '', baselines: '', size: 3, out: '', accept: false, verdicts: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    if (a === '--report') o.report = v();
    else if (a === '--baselines') o.baselines = v();
    else if (a === '--size') o.size = Number(v());
    else if (a === '--out') o.out = v();
    else if (a === '--verdicts') o.verdicts = v();
    else if (a === '--accept') o.accept = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!o.report) throw new Error('--report <run-report.json> is required');
  if (!(o.size >= 1 && o.size <= 4)) throw new Error('--size must be 1–4 (3 recommended)');
  return o;
}

const digest = (cp) => {
  const t = cp.telemetry ?? {};
  const bits = [];
  if (t.http?.length) bits.push(`${t.http.length} HTTP≥400`);
  if (t.console?.length) bits.push(`${t.console.length} console errors`);
  if (t.pageErrors?.length) bits.push(`${t.pageErrors.length} page errors`);
  if (t.textLeaks?.length) bits.push(`text leaks: ${t.textLeaks.map((l) => l.match).join(', ')}`);
  if (t.dockerCopy?.length) bits.push(`Docker copy ×${t.dockerCopy.length}`);
  if (t.overflowPx > 1) bits.push(`overflow ${t.overflowPx}px`);
  if (t.reloadLoop?.loop) bits.push('RELOAD LOOP');
  if (t.osSpy?.length) bits.push(`OS-Spy: ${t.osSpy.map((e) => e.kind).join(', ')}`);
  return bits.length ? bits.join('; ') : 'deterministic checks clean';
};

export function runShard(o) {
  const reportPath = path.resolve(o.report);
  const runDir = path.dirname(reportPath);
  const outDir = path.resolve(o.out || runDir);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const baseFile = o.baselines ? path.join(path.resolve(o.baselines), 'hashes.json') : '';
  const baseline = baseFile && fs.existsSync(baseFile) ? JSON.parse(fs.readFileSync(baseFile, 'utf8')) : { version: 1, entries: {} };
  const verdicts = o.verdicts && fs.existsSync(o.verdicts) ? JSON.parse(fs.readFileSync(o.verdicts, 'utf8')) : null;
  const juryOf = new Map((verdicts?.verdicts ?? []).map((v) => [v.id, v]));

  const rows = [];
  for (const cp of report.checkpoints) {
    if (!cp.screenshot) {
      rows.push({ key: cp.key, decision: cp.status === 'BLOCKED' ? 'BLOCKED' : 'DET_FAIL', how: 'no screenshot', fp: null });
      continue;
    }
    const png = fs.readFileSync(path.join(runDir, cp.screenshot));
    const fp = fingerprint(png);
    const d = cacheDecision(cp, fp, baseline.entries[cp.key]);
    rows.push({ key: cp.key, ...d, fp, cp });
  }
  const toJudge = rows.filter((r) => r.fp && r.decision !== 'CACHED_PASS');
  const shardsDir = path.join(outDir, 'shards');
  fs.rmSync(shardsDir, { recursive: true, force: true });
  fs.mkdirSync(shardsDir, { recursive: true });
  const packs = packShards(toJudge, o.size);
  const shardFiles = [];
  packs.forEach((items, i) => {
    const name = `shard-${String(i + 1).padStart(2, '0')}`;
    const shard = {
      shard: name,
      rubric: RUBRIC,
      schema: VERDICT_SCHEMA,
      items: items.map((r) => ({
        id: r.key,
        title: r.cp.title,
        area: r.cp.area,
        theme: r.cp.theme,
        viewport: r.cp.viewport,
        intent: r.cp.intent,
        reason: r.decision,
        cacheNote: r.how,
        deterministic: { status: r.cp.status, digest: digest(r.cp) },
        screenshot: path.join(runDir, r.cp.screenshot),
      })),
      prompt: `${RUBRIC}\n\nShard ${name}. Screens (in order):\n${items.map((r, k) => `${k + 1}. id=${r.key} — ${r.cp.title} [${r.cp.theme}]\n   Intent: ${r.cp.intent}\n   Deterministic: ${digest(r.cp)}`).join('\n')}\n\nReturn JSON: {"shard":"${name}","verdicts":[{"id","status","summary","issues":[{"category","severity","where","what","fix"}]}]}`,
    };
    const f = path.join(shardsDir, `${name}.json`);
    fs.writeFileSync(f, JSON.stringify(shard, null, 2));
    shardFiles.push(f);
  });

  const vp = report.viewport ?? { width: 1280, height: 800 };
  const stats = tokenStats({ total: rows.filter((r) => r.fp).length, judged: toJudge.length, size: o.size, imgTokens: imageTokens(vp.width, vp.height), shards: packs.length });
  const summary = {
    generatedAt: new Date().toISOString(),
    report: reportPath,
    baselines: baseFile || null,
    shardSize: o.size,
    shards: shardFiles.map((f) => path.relative(outDir, f)),
    counts: rows.reduce((m, r) => ((m[r.decision] = (m[r.decision] ?? 0) + 1), m), {}),
    decisions: rows.map((r) => ({ key: r.key, decision: r.decision, how: r.how, sha256: r.fp?.sha256?.slice(0, 16) ?? null, dhash: r.fp?.dhash ?? null })),
    tokens: stats,
  };
  fs.writeFileSync(path.join(outDir, 'shard-summary.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(outDir, 'jury_workflow.py'), juryWorkflowPy(path.relative(outDir, shardsDir)));

  if (o.accept && baseFile) {
    const entries = { ...baseline.entries };
    let accepted = 0;
    for (const r of rows) {
      if (!r.fp || r.cp.status !== 'PASS') continue;
      const jv = juryOf.get(r.key);
      if (jv && jv.status === 'DEFECT') continue; // a defect never becomes the baseline
      entries[r.key] = { sha256: r.fp.sha256, dhash: r.fp.dhash, domHash: r.cp.domHash, textHash: r.cp.textHash, verdict: jv?.status === 'WARN' ? 'WARN_ACCEPTED' : 'PASS', acceptedAt: new Date().toISOString(), commit: report.commit ?? null };
      accepted++;
    }
    fs.mkdirSync(path.dirname(baseFile), { recursive: true });
    fs.writeFileSync(baseFile, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), entries }, null, 2));
    summary.accepted = accepted;
    fs.writeFileSync(path.join(outDir, 'shard-summary.json'), JSON.stringify(summary, null, 2));
  }
  return summary;
}

/** The Antigravity run_workflow script: parallel stateless shards on flash/haiku, Opus re-check for DEFECTs. */
export function juryWorkflowPy(shardsRel = 'shards') {
  return `"""NAT-QA2 Vision Jury — generated by shard.mjs. Stateless, parallel, token-efficient.

Run with Antigravity's run_workflow (it provides parallel(...) and agent(...)):
    run_workflow("jury_workflow.py")
or locally to list the plan:  python3 jury_workflow.py --plan

Each shard (<= 4 screenshots) is judged by a fresh, cheap vision agent (flash / haiku): its images are forgotten as
soon as it returns. Only screenshots judged DEFECT are re-checked, one image each, by Opus. Output: verdicts.json
next to this file, consumed by dashboard.mjs --verdicts.
"""
import glob
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SHARDS = sorted(glob.glob(os.path.join(HERE, ${JSON.stringify(shardsRel)}, "shard-*.json")))
FAST_MODEL = os.environ.get("JURY_FAST_MODEL", "flash")  # or "haiku"
ESCALATE_MODEL = os.environ.get("JURY_ESCALATE_MODEL", "opus")


def _runtime():
    """parallel/agent come from the run_workflow runtime; fail clearly elsewhere."""
    g = globals()
    if "parallel" in g and "agent" in g:
        return g["parallel"], g["agent"]
    try:  # some runtimes expose them as a module
        from workflow import parallel as p, agent as a  # type: ignore
        return p, a
    except Exception:
        return None, None


def _load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _parse(text, shard_name, ids):
    """Strict JSON out of the agent reply; anything unparsable becomes a WARN so it is never silently lost."""
    if isinstance(text, dict):
        data = text
    else:
        s = str(text)
        i, j = s.find("{"), s.rfind("}")
        try:
            data = json.loads(s[i : j + 1])
        except Exception:
            data = {"shard": shard_name, "verdicts": []}
    got = {v.get("id"): v for v in data.get("verdicts", []) if isinstance(v, dict)}
    out = []
    for i in ids:
        v = got.get(i) or {"id": i, "status": "WARN", "summary": "jury returned no verdict", "issues": []}
        if v.get("status") not in ("PASS", "WARN", "DEFECT"):
            v["status"] = "WARN"
        out.append(v)
    return out


def judge_shard(path):
    parallel, agent = _runtime()
    shard = _load(path)
    ids = [it["id"] for it in shard["items"]]
    reply = agent(
        shard["prompt"],
        model=FAST_MODEL,
        images=[it["screenshot"] for it in shard["items"]],
        schema=shard["schema"],
        label="jury:" + shard["shard"],
    )
    return {"shard": shard["shard"], "verdicts": _parse(reply, shard["shard"], ids), "items": shard["items"], "rubric": shard["rubric"], "schema": shard["schema"]}


def escalate(item, first, rubric, schema):
    parallel, agent = _runtime()
    prompt = (
        rubric
        + "\\n\\nSECOND OPINION on ONE screenshot a fast juror marked DEFECT. Confirm or downgrade."
        + "\\nid=" + item["id"] + " — " + item["title"] + " [" + item["theme"] + "]\\nIntent: " + item["intent"]
        + "\\nDeterministic: " + item["deterministic"]["digest"]
        + "\\nFast juror said: " + json.dumps(first)
        + '\\nReturn JSON {"shard":"escalation","verdicts":[one verdict for this id]}'
    )
    reply = agent(prompt, model=ESCALATE_MODEL, images=[item["screenshot"]], schema=schema, label="opus:" + item["id"])
    v = _parse(reply, "escalation", [item["id"]])[0]
    v["escalated"] = True
    v["fastVerdict"] = first.get("status")
    return v


def main():
    if "--plan" in sys.argv:
        for p in SHARDS:
            s = _load(p)
            print(s["shard"], len(s["items"]), [it["id"] for it in s["items"]])
        return
    parallel, agent = _runtime()
    if parallel is None:
        raise SystemExit("run inside run_workflow (needs parallel/agent), or use --plan")
    results = parallel([(lambda p=p: judge_shard(p)) for p in SHARDS])
    verdicts, defects = [], []
    for r in results:
        by_id = {it["id"]: it for it in r["items"]}
        for v in r["verdicts"]:
            v["shard"] = r["shard"]
            verdicts.append(v)
            if v["status"] == "DEFECT":
                defects.append((by_id[v["id"]], v, r["rubric"], r["schema"]))
    if defects:
        second = parallel([(lambda d=d: escalate(*d)) for d in defects])
        final = {v["id"]: v for v in second}
        verdicts = [final.get(v["id"], v) for v in verdicts]
    out = {"model": FAST_MODEL, "escalationModel": ESCALATE_MODEL, "shards": len(SHARDS), "verdicts": verdicts}
    with open(os.path.join(HERE, "verdicts.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2)
    counts = {}
    for v in verdicts:
        counts[v["status"]] = counts.get(v["status"], 0) + 1
    print(json.dumps({"verdicts": len(verdicts), "counts": counts, "escalated": len(defects)}))
    return out


if __name__ == "__main__":
    main()
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const s = runShard(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify({ shards: s.shards.length, counts: s.counts, tokens: s.tokens, accepted: s.accepted }, null, 2));
  } catch (e) {
    console.error(e.message);
    console.error('node shard.mjs --report <run-report.json> [--baselines <dir>] [--size 3] [--out <dir>] [--accept] [--verdicts <verdicts.json>]');
    process.exit(2);
  }
}
