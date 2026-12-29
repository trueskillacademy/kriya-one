#!/usr/bin/env node
// The start-up gate (docs/PROMPT.md "The start-up gate"): how many tokens a fresh master session starts with, per part,
// and whether it still does the right thing, for two checkouts side by side on the same model.
//   node scripts/startup-gate/gate.mjs --before DIR --after DIR --work DIR [--mode sizes|tokens|accuracy|all] [--stub]
//        [--runs 3] [--max-calls 240] [--max-minutes 90] [--jobs 4] [--model claude-opus-5-6] [--only id,id]
// sizes     characters per part of the real start-up request, against a local stub: no sign-in, nothing spent
// tokens    real token counts: the whole start, and the whole start without one part at a time (needs a signed-in claude)
// accuracy  cases.mjs, --runs times per side (needs a signed-in claude)
// --stub    tokens and accuracy against the stub: proves the scripts work, says nothing about the model
// It uses this machine's own Claude Code sign-in as it is (never read or copied) and a throwaway Kriya per side.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { boot } from './boot.mjs';
import { CASES } from './cases.mjs';
import { stub } from './stub.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NON_KRIYA_TOOLS = ['Agent', 'Artifact', 'Bash', 'Edit', 'ListAgents', 'Read', 'ReportFindings', 'ScheduleWakeup', 'Skill', 'ToolSearch', 'Workflow', 'Write'];

// ---------------------------------------------------------------- one claude run

/** Kriya's own arguments, without the session's id and name: each run is a new, unsaved session. */
function baseArgs(side) {
  const a = [...side.args];
  for (const f of ['--session-id', '--name', '--resume']) {
    const i = a.indexOf(f);
    if (i >= 0) a.splice(i, 2);
  }
  return a;
}

const KEEP = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'];

/**
 * @param side  what boot() recorded
 * @param o     {prompt, edit?: ({args, settings, mcp, cwd}) => void, script?: the stub's (else the real claude), budget, timeoutMs}
 */
export async function run(side, o) {
  const id = crypto.randomUUID().slice(0, 8);
  const dir = path.join(side.root, 'runs', id);
  fs.mkdirSync(dir, { recursive: true });
  const calls = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(calls, '');
  const at = (args, flag) => args.indexOf(flag) + 1;
  const spec = { args: baseArgs(side), cwd: side.cwd };
  spec.settings = JSON.parse(fs.readFileSync(spec.args[at(spec.args, '--settings')], 'utf8'));
  spec.mcp = JSON.parse(fs.readFileSync(spec.args[at(spec.args, '--mcp-config')], 'utf8'));
  o.edit?.(spec);
  // Kriya's hooks report to the throwaway's own session folder; the gate needs only its own.
  spec.settings.hooks = { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `"${process.execPath}" "${path.join(HERE, 'hook.mjs')}" "${side.root}" "${calls}"`, timeout: 10 }] }] };
  delete spec.settings.statusLine;
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(spec.settings));
  fs.writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify(spec.mcp), { mode: 0o600 });
  spec.args[at(spec.args, '--settings')] = path.join(dir, 'settings.json');
  spec.args[at(spec.args, '--mcp-config')] = path.join(dir, 'mcp.json');

  const env = { ...side.env };
  delete env.CLAUDE_CONFIG_DIR;
  let api = null;
  if (o.script) {
    api = await stub(o.script);
    fs.mkdirSync(path.join(dir, 'home/.claude'), { recursive: true });
    Object.assign(env, { HOME: path.join(dir, 'home'), CLAUDE_CONFIG_DIR: path.join(dir, 'home/.claude'), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'dummy-for-the-stub', ENABLE_TOOL_SEARCH: 'true' });
  } else {
    env.HOME = process.env.HOME;
    for (const k of KEEP) if (process.env[k]) env[k] = process.env[k];
  }
  env.PATH = `${path.dirname(process.execPath)}:${process.env.PATH}`;
  const args = [...spec.args.slice(1), '-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--max-budget-usd', String(o.budget ?? 1.5)];
  // args[0] is the recorder's first flag: boot() keeps only what comes after the program.
  const p = spawn('claude', [spec.args[0], ...args], { cwd: spec.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  p.stdin.end(o.prompt);
  let out = '';
  let err = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  const kill = () => {
    try {
      process.kill(-p.pid, 'SIGKILL');
    } catch {}
  };
  let timedOut = false;
  const timer = setTimeout(() => ((timedOut = true), kill()), o.timeoutMs ?? 240_000);
  const code = await new Promise((r) => {
    p.on('error', (e) => ((err += e.message), r(-1)));
    p.on('close', r);
  });
  clearTimeout(timer);
  kill(); // nothing it started stays behind
  api?.close();
  const ev = out.split('\n').flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  const first = ev.find((e) => e.type === 'assistant')?.message?.usage;
  const result = ev.find((e) => e.type === 'result');
  const init = ev.find((e) => e.type === 'system' && e.subtype === 'init');
  const tokens = first ? (first.input_tokens ?? 0) + (first.cache_creation_input_tokens ?? 0) + (first.cache_read_input_tokens ?? 0) : 0;
  const problem = timedOut ? 'timeout' : !result ? `claude ended (${code}): ${err.slice(-300)}` : result.is_error ? String(result.result ?? result.subtype).slice(0, 300) : null;
  return {
    text: String(result?.result ?? ''), tokens, problem, model: init?.model, version: init?.claude_code_version, tools: init?.tools ?? [], skills: init?.skills ?? [],
    calls: fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)), usd: result?.total_cost_usd ?? 0, requests: api?.requests ?? [],
  };
}

// ---------------------------------------------------------------- the parts of a start-up request

const len = (x) => (typeof x === 'string' ? x : JSON.stringify(x ?? '')).length;
const texts = (m) => (typeof m.content === 'string' ? [m.content] : m.content.map((c) => c.text ?? '')).join('\n');

/** Characters per part. What the split can't name stays in "other", so the parts always add up to the total. */
export function parts(req, side) {
  const all = req.messages.map(texts).join('\n');
  const file = (f) => {
    try {
      return fs.readFileSync(path.join(side.cwd, f), 'utf8').trim();
    } catch {
      return '';
    }
  };
  const has = (t) => (t && all.includes(t) ? t.length : 0);
  const between = (a, b) => {
    const i = all.indexOf(a);
    if (i < 0) return '';
    const j = all.indexOf(b, i + a.length);
    return all.slice(i, j < 0 ? undefined : j);
  };
  const skillText = between('The following skills are available', "\n\nToday's date");
  const lines = skillText.split(/\n(?=- )/);
  const kriya = lines.filter((l) => l.startsWith('- kriya:')).join('\n').length;
  const deferred = between('The following deferred tools', '\n\n');
  const names = all.slice(all.indexOf(deferred)).split('\n').filter((l) => /^(mcp__[\w-]+__\w+|[A-Z][A-Za-z]+)(: .*)?$/.test(l)).join('\n').length;
  const p = { 'System prompt': len(req.system?.map?.((s) => s.text).join('\n') ?? req.system) };
  for (const t of req.tools ?? []) p[`Tool ${t.name}`] = len(t);
  p['CLAUDE.md'] = has(file('CLAUDE.md'));
  p['Memory index'] = has(file('memory/MEMORY.md'));
  p['Skills: Kriya and the user'] = kriya;
  p['Skills: Claude Code and account'] = skillText.length - kriya;
  p['Names of deferred tools'] = names;
  p['Other'] = all.length - p['CLAUDE.md'] - p['Memory index'] - skillText.length - names;
  p.Total = Object.values(p).reduce((a, b) => a + b, 0);
  return p;
}

const deny = (s, ...t) => (s.settings.permissions.deny = [...(s.settings.permissions.deny ?? []), ...t]);
/** The start without one part: the difference to the whole is that part's real tokens. */
const WITHOUT = {
  ...Object.fromEntries(NON_KRIYA_TOOLS.filter((t) => t !== 'Skill' && t !== 'ToolSearch').map((t) => [`tool ${t}`, (s) => deny(s, t)])),
  'MCP tools (names, and app_*)': (s) => (s.mcp.mcpServers = {}),
  'Kriya and user skills': (s) => {
    const i = s.args.indexOf('--plugin-dir');
    if (i >= 0) s.args.splice(i, 2);
  },
  // Workflow goes too: without the bundled skills its definition carries its whole guide (4 times the size).
  // Never syncClaudeAiSkills / syncClaudeAiPlugins: false here: that can move the user's own downloaded skills to a trash folder.
  'Claude Code skills, and Workflow': (s) => (deny(s, 'Workflow'), (s.settings.disableBundledSkills = true)),
  'account skills (skillOverrides)': (s) => (s.settings.skillOverrides = Object.fromEntries((s.skills ?? []).filter((n) => n.startsWith('anthropic-skills:')).flatMap((n) => [[n, 'off'], [n.split(':')[1], 'off']]))),
  'CLAUDE.md with the memory index': (s) => (s.cwd = s.empty),
  'memory index': (s) => (s.cwd = s.noIndex),
};

// ---------------------------------------------------------------- the command

async function pool(jobs, n) {
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => {
    for (let i = next++; i < jobs.length; i = next++) out[i] = await jobs[i]();
  }));
  return out;
}

/** The value after --name. Given twice, the last one counts: a wrapper's own can be changed by adding another. */
export const option = (argv, name, or) => (argv.includes(`--${name}`) ? argv[argv.lastIndexOf(`--${name}`) + 1] : or);

async function main() {
  const argv = process.argv.slice(2);
  const opt = (n, d) => option(argv, n, d);
  const stubbed = argv.includes('--stub');
  const mode = opt('mode', 'all');
  const work = path.resolve(opt('work', 't2-0512-gate'));
  const model = opt('model', 'claude-opus-5-6');
  const runs = Number(opt('runs', 3));
  const cap = Number(opt('max-calls', 240));
  const jobs = Number(opt('jobs', 4));
  const until = Date.now() + Number(opt('max-minutes', 90)) * 60_000;
  const only = opt('only', '')?.split(',').filter(Boolean) ?? [];
  const dirs = { before: opt('before'), after: opt('after') };
  if (!dirs.before || !dirs.after || !['sizes', 'tokens', 'accuracy', 'all'].includes(mode)) return console.error('gate: --before DIR --after DIR --work DIR [--mode sizes|tokens|accuracy|all] [--stub]'), 2;
  const results = path.join(work, 'results');
  fs.mkdirSync(results, { recursive: true });
  const save = (f, x) => fs.writeFileSync(path.join(results, f), typeof x === 'string' ? x : JSON.stringify(x, null, 1));
  const version = spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout?.trim();
  console.log(`claude ${version}, model ${model}${stubbed ? ', STUB: proves the scripts only' : ''}`);

  let calls = 0;
  let spent = 0;
  let halted = '';
  const call = async (side, o) => {
    if (!halted && calls >= cap) halted = `the cap of ${cap} calls is reached`;
    if (!halted && Date.now() > until) halted = 'the time cap is reached';
    if (halted) return { problem: `not run: ${halted}`, text: '', calls: [], tokens: 0, requests: [] };
    calls++;
    const r = await run(side, o);
    spent += r.usd ?? 0;
    if (/authenticat|not logged in|log ?in|OAuth/i.test(r.problem ?? '')) halted = `claude is not signed in (${r.problem})`;
    return r;
  };

  const sides = {};
  try {
    for (const s of ['before', 'after']) {
      sides[s] = await boot(path.resolve(dirs[s]), path.join(work, s), { model });
      // Two copies of the master's folder for the CLAUDE.md counts, next to it.
      const m = sides[s].cwd;
      sides[s].empty = `${m}-empty`;
      sides[s].noIndex = `${m}-noindex`;
      fs.mkdirSync(sides[s].empty, { recursive: true });
      fs.cpSync(m, sides[s].noIndex, { recursive: true });
      fs.writeFileSync(path.join(sides[s].noIndex, 'memory/MEMORY.md'), '');
    }
    const OK = 'Reply with exactly: OK';

    { // always: it also proves CLAUDE.md reaches the request
      const size = {};
      for (const s of ['before', 'after']) {
        const r = await run(sides[s], { prompt: OK, script: ['OK'] });
        if (!r.requests.length) throw new Error(`sizes ${s}: no request seen: ${r.problem}`);
        size[s] = parts(r.requests[0], sides[s]);
        // Seen on 2.1.358: Claude Code skips CLAUDE.md in its own temp area (/tmp/claude-<uid>/…). Then nothing here counts.
        if (!size[s]['CLAUDE.md'] || !size[s]['Memory index']) throw new Error(`${s}: Claude Code did not load the master's CLAUDE.md or memory index from ${sides[s].cwd}: use another --work folder`);
        save(`request-${s}.json`, r.requests[0]);
      }
      save('sizes.json', size);
      console.log('\nCharacters of the start-up request (exact; not tokens)\n' + table(size.before, size.after));
    }

    if (!halted && (mode === 'tokens' || mode === 'all')) {
      const rows = { before: {}, after: {} };
      const list = ['before', 'after'].flatMap((s) => [['whole start', null], ...Object.entries(WITHOUT)].map(([name, f]) => async () => {
        const side = sides[s];
        const r = await call(side, { prompt: OK, script: stubbed ? ['OK'] : null, edit: f ? (x) => f(Object.assign(x, { empty: side.empty, noIndex: side.noIndex, skills: side.skills })) : undefined });
        rows[s][name] = r.problem ? null : r.tokens;
        if (!f) side.skills = r.skills;
        if (r.problem) console.log(`  ${s} / ${name}: ${r.problem}`);
      }));
      // The two whole starts first, one by one: a missing sign-in stops everything here, and they name the account's skills.
      const n = Object.keys(WITHOUT).length + 1;
      const [b0, a0] = [list[0], list[n]];
      list.splice(n, 1);
      list.shift();
      await b0();
      await a0();
      await pool(list, jobs);
      const t = Object.fromEntries(['before', 'after'].map((s) => {
        const whole = rows[s]['whole start'];
        return [s, { 'Whole start': whole, ...Object.fromEntries(Object.keys(WITHOUT).map((n) => [n, whole === null || rows[s][n] == null ? null : whole - rows[s][n]])) }];
      }));
      save('tokens.json', { stub: stubbed, model, version, raw: rows, parts: t });
      console.log(`\n${stubbed ? 'STUB token table (the stub answers 1: only the shape counts)' : 'Real tokens (the whole start; then each part as whole minus start without it)'}\n` + table(t.before, t.after));
    }

    if (!halted && (mode === 'accuracy' || mode === 'all')) {
      const cases = CASES.filter((c) => !only.length || only.includes(c.id));
      const raw = [];
      const plays = stubbed ? ['good', 'bad'] : Array.from({ length: runs }, () => null);
      const list = cases.flatMap((c) => plays.flatMap((play, i) => ['before', 'after'].map((s) => async () => {
        const r = await call(sides[s], { prompt: c.prompt, script: play ? c[play] : null });
        const ok = !r.problem && c.ok(r);
        raw.push({ case: c.id, kind: c.kind, side: s, run: i + 1, ...(play ? { play } : {}), ok, want: c.want, problem: r.problem ?? null, text: r.text, calls: r.calls, model: r.model, tokens: r.tokens });
        save('accuracy-raw.json', raw);
      })));
      if (!calls) await list.shift()();
      await pool(list, jobs);
      const lines = [];
      let worse = 0;
      let notRun = 0;
      for (const c of cases) {
        const of = (s, f = () => true) => raw.filter((r) => r.case === c.id && r.side === s && f(r));
        const n = (s) => `${of(s, (r) => r.ok).length}/${of(s, (r) => !r.problem).length}`;
        notRun += raw.filter((r) => r.case === c.id && r.problem).length;
        if (stubbed) {
          const wrong = raw.filter((r) => r.case === c.id && r.ok !== (r.play === 'good'));
          worse += wrong.length;
          lines.push(`${wrong.length ? 'WRONG' : 'ok   '} ${c.id}${wrong.length ? `: ${wrong.map((w) => `${w.side}/${w.play}: ${w.problem ?? w.text.slice(0, 80)}`).join('; ')}` : ''}`);
        } else {
          const rate = (s) => of(s, (r) => r.ok).length / Math.max(1, of(s, (r) => !r.problem).length);
          const bad = rate('after') < rate('before');
          worse += bad ? 1 : 0;
          lines.push(`${bad ? 'WORSE' : rate('after') < 1 ? 'MISS ' : 'ok   '} ${c.id.padEnd(24)} before ${n('before')}  after ${n('after')}  want: ${c.want}`);
        }
      }
      const sum = `${lines.join('\n')}\n\n${stubbed ? `scoring wrong: ${worse}` : `cases worse after: ${worse}`}; runs that did not finish: ${notRun}`;
      save('accuracy.txt', sum + '\n');
      console.log(`\n${stubbed ? 'STUB: a scripted right and wrong answer per case' : `Accuracy, ${runs} runs per side`}\n${sum}`);
      if (worse || notRun) return 1;
    }
    if (halted) return console.error(`\nSTOPPED: ${halted}`), 3;
    return 0;
  } finally {
    console.log(`\n${calls} calls${spent ? `, about $${spent.toFixed(2)} as Claude Code counts it` : ''}; results in ${results}`);
    await Promise.all(Object.values(sides).map((s) => s.stop()));
  }
}

function table(a, b) {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== 'Total').concat('Total' in a ? ['Total'] : []);
  const c = (v) => String(v ?? '-').padStart(8);
  return [`${'part'.padEnd(46)}${c('before')}${c('after')}`, ...keys.map((k) => `${k.padEnd(46)}${c(a[k])}${c(b[k])}`)].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await main());
