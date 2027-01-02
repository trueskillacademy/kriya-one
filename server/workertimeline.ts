import fs from 'node:fs';
import path from 'node:path';
import { errorStatus, withoutGuardNoise } from './workertranscript.ts';

// WT1 (founder, 7 Dec): "How it was done". A worker's Claude Code session (the same .jsonl the Transcript reads,
// workertranscript.ts) summarised as a high-level timeline: worker started, read this file, wrote this file, ran the
// server, took a screenshot… Deterministic, no model: one line per step in plain English from the tool's name and its
// input; runs of the same kind grouped ("Read 4 files: a, b, c, d", each item kept for the expanded row); steps the
// permissions or the jail refused are "denied", others that errored "failed", each with its one-line reason; a failed
// try followed by the same step done is one row. The worker's progress notes are the phases. Everything that leaves
// here went through the caller's redact() (the Transcript's: secret values, session tokens, key shapes).
// The panel draws it (web/app/timelineview.js: ⋯ → Workers → How it was done); the master reads timelineText()
// (worker_timeline, get_worker({timeline: true})).

export type Status = 'ok' | 'denied' | 'failed' | 'running';
export type Kind =
  | 'look' | 'write' | 'edit' | 'run' | 'install' | 'server' | 'test' | 'check' | 'git' | 'stop' | 'wait' | 'network'
  | 'browser' | 'screenshot' | 'plan' | 'agent' | 'tool' | 'milestone' | 'message' | 'ask' | 'approval' | 'finish';
export type Cat = 'files' | 'commands' | 'browser' | 'other';
export type Detail = { command?: string; path?: string; url?: string; excerpt?: string; description?: string };
export type Item = { label: string; ts: string | null; end: string | null; status: Status; reason?: string; detail?: Detail };
export type Step = {
  n: number;
  kind: Kind;
  cat: Cat;
  label: string;
  ts: string | null;
  end: string | null;
  status: Status;
  reason?: string;
  /** Index into phases (the progress note it came after), null before the first. */
  phase: number | null;
  /** Seconds since the previous step ended (a pause the worker took). */
  gapS: number;
  detail?: Detail;
  items?: Item[];
  /** The screenshot's copy in <folder>/.screenshots/ (its file name), when it is there. */
  shot?: string;
  retried?: { count: number; reason: string };
};
export type Counts = { toolCalls: number; filesRead: number; filesWritten: number; commands: number; pages: number; screenshots: number; denied: number; failed: number };
export type Summary = { steps: Step[]; phases: string[]; counts: Counts; first: string | null; last: string | null; tokens: { input: number; output: number } | null };

const CAT: Record<Kind, Cat> = {
  look: 'files', write: 'files', edit: 'files',
  run: 'commands', install: 'commands', server: 'commands', test: 'commands', check: 'commands', git: 'commands', stop: 'commands', wait: 'commands', network: 'commands',
  browser: 'browser', screenshot: 'browser',
  plan: 'other', agent: 'other', tool: 'other', milestone: 'other', message: 'other', ask: 'other', approval: 'other', finish: 'other',
};

const clip = (s: unknown, n: number) => {
  const one = String(s ?? '').replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const base = (p: unknown) => path.basename(String(p ?? '').replace(/\/+$/, '')) || String(p ?? '');
const lower1 = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
const upper1 = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const spaced = (s: string) => s.replace(/[_-]+/g, ' ').trim();
const pretty = (srv: string) => upper1(spaced(srv.replace(/^web-devtools$/, 'Web DevTools')));

// ---------------------------------------------------------------- Bash

const words = (s: string) => [...s.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
const args = (t: string[]) => t.filter((x) => !x.startsWith('-'));
const URL_RE = /^(https?:\/\/\S+|localhost:\d+\S*|127\.0\.0\.1:\d+\S*)$/;
type Bash = { kind: Kind; label: string; pkgs?: string[]; mgr?: string; file?: string; url?: string; waitS?: number; rank: number; bin?: string; parts?: Bash[] };
type Seg = { t: string[]; bg: boolean; out?: string };

/**
 * WT1b: a command line as its simple commands, quote-aware: split at &&, ||, ;, newlines and a lone & (that part runs
 * in the background); only the first command of a pipeline (`… | tail -5` is not the work); redirections dropped
 * (`2>&1`, `>/tmp/x.log`, `&>/dev/null`: the file a part writes is kept as `out`); here-documents skipped.
 */
export function shellSplit(cmd: string): Seg[] {
  const segs: Seg[] = [];
  let toks: string[] = [];
  let cur = '';
  let has = false;
  let pipe = false; // in the rest of a pipeline
  let target = false; // the next word is a redirection's target
  let out: string | undefined;
  let heredoc: string | null = null;
  let wantDelim = false;
  const word = () => {
    if (has) {
      if (wantDelim) (heredoc = cur), (wantDelim = false);
      else if (target) {
        target = false;
        if (!pipe && cur !== '/dev/null') out = cur;
      } else if (!pipe) toks.push(cur);
    }
    cur = '';
    has = false;
  };
  const end = (bg: boolean) => {
    word();
    if (toks.length) segs.push({ t: toks, bg, ...(out ? { out } : {}) });
    toks = [];
    pipe = target = false;
    out = undefined;
  };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    if (ch === "'") {
      const j = cmd.indexOf("'", i + 1);
      const e = j < 0 ? cmd.length : j;
      cur += cmd.slice(i + 1, e);
      has = true;
      i = e;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== '"') {
        if (cmd[j] === '\\' && j + 1 < cmd.length) (cur += cmd[j + 1]), (j += 2);
        else cur += cmd[j++];
      }
      has = true;
      i = j;
    } else if (ch === '\\' && i + 1 < cmd.length) {
      if (cmd[i + 1] !== '\n') (cur += cmd[i + 1]), (has = true);
      i++;
    } else if (ch === '\n' || ch === ';') {
      end(false);
      if (ch === '\n' && heredoc !== null) {
        // The here-document's body, to the line that is its delimiter: data, not commands.
        const delim = heredoc;
        heredoc = null;
        let j = i + 1;
        for (;;) {
          const nl = cmd.indexOf('\n', j);
          const line = cmd.slice(j, nl < 0 ? cmd.length : nl);
          if (line.trim() === delim || nl < 0) {
            i = nl < 0 ? cmd.length : nl;
            break;
          }
          j = nl + 1;
        }
      }
    } else if (/\s/.test(ch) || ch === '(' || ch === ')' || ch === '{' && !has || ch === '}' && !has) {
      word();
    } else if ((ch === '&' || ch === '|') && cmd[i + 1] === ch) {
      end(false);
      i++;
    } else if (ch === '|') {
      word();
      pipe = true;
    } else if (ch === '&' && cmd[i + 1] === '>') {
      word();
      i += cmd[i + 2] === '>' ? 2 : 1;
      target = true;
    } else if (ch === '&') {
      end(true);
    } else if (ch === '>' || ch === '<') {
      // A redirection: dropped with its target (and the fd number before it).
      if (has && /^\d+$/.test(cur)) (cur = ''), (has = false);
      else word();
      if (ch === '<' && cmd[i + 1] === '<' && cmd[i + 2] !== '<') {
        i += cmd[i + 2] === '-' ? 2 : 1;
        wantDelim = true;
        continue;
      }
      let j = i + 1;
      if (cmd[j] === '>' || cmd[j] === '<') j++;
      if (cmd[j] === '&') {
        j++;
        while (/[\d-]/.test(cmd[j] ?? '')) j++;
        i = j - 1;
        continue;
      }
      i = j - 1;
      target = true;
    } else {
      cur += ch;
      has = true;
    }
  }
  end(false);
  return segs;
}

/** git's own options before the subcommand: -c k=v, -C dir, --git-dir=…, --no-pager… */
function gitSub(rest: string[]): string[] {
  let i = 0;
  while (i < rest.length && rest[i]!.startsWith('-')) i += ['-c', '-C', '--git-dir', '--work-tree', '--namespace'].includes(rest[i]!) ? 2 : 1;
  return rest.slice(i);
}

/** One command (no &&, ;, |): its label, or null when no rule knows it. */
function oneCommand(t: string[], bg: boolean): Bash | null {
  if (!t.length) return null;
  const bin = base(t[0]);
  const rest = t.slice(1);
  const a = args(rest);
  const flag = (...f: string[]) => rest.some((x) => f.includes(x));
  const after = (...f: string[]) => {
    const i = rest.findIndex((x) => f.includes(x));
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const tests = { kind: 'test' as const, label: 'Ran tests', rank: 4 };
  if (rest.length === 1 && /^(--version|-v|-V|version)$/.test(rest[0]!)) return { kind: 'look', label: `Checked the ${bin} version`, rank: 1 };
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(bin)) {
    const sub = a[0] ?? (bin === 'yarn' ? 'install' : '');
    if (['install', 'i', 'add', 'ci'].includes(sub)) {
      const pkgs = a.slice(1);
      return { kind: 'install', label: pkgs.length ? `Installed ${pkgs.join(', ')} (${bin})` : `Installed the dependencies (${bin})`, pkgs, mgr: bin, rank: 4 };
    }
    if (sub === 'init' || sub === 'create') return { kind: 'install', label: `Created package.json (${bin} ${sub})`, pkgs: [], mgr: bin, rank: 2 };
    const script = sub === 'run' ? a[1] ?? '' : sub;
    if (/^test/.test(script)) return tests;
    if (/^(dev|start|serve|preview)$/.test(script)) return { kind: 'server', label: `Started the dev server (${bin} ${sub === 'run' ? 'run ' : ''}${script})`, rank: 4 };
    if (script === 'build') return { kind: 'run', label: `Built the project (${bin} ${sub === 'run' ? 'run ' : ''}build)`, rank: 3 };
    if (sub === 'run' && script) return { kind: 'run', label: `Ran the ${script} script (${bin})`, rank: 2 };
  }
  if (['pip', 'pip3', 'uv', 'poetry'].includes(bin) && ['install', 'add'].includes(a[0] ?? '') || (/^python3?$/.test(bin) && after('-m') === 'pip' && a.includes('install'))) {
    const pkgs = a.slice(a.indexOf('install') >= 0 ? a.indexOf('install') + 1 : 1).filter((x) => x !== 'pip');
    return { kind: 'install', label: pkgs.length ? `Installed ${pkgs.join(', ')} (pip)` : 'Installed the dependencies (pip)', pkgs, mgr: 'pip', rank: 4 };
  }
  if (['apt', 'apt-get', 'brew', 'apk'].includes(bin) && ['install', 'add'].includes(a[0] ?? '')) return { kind: 'install', label: `Installed ${a.slice(1).join(', ')} (${bin})`, pkgs: a.slice(1), mgr: bin, rank: 4 };
  if (/^python[\d.]*$/.test(bin)) {
    const mod = after('-m');
    if (mod === 'http.server') {
      const port = rest.slice(rest.indexOf('-m') + 2).find((x) => /^\d+$/.test(x)) ?? '8000';
      return { kind: 'server', label: `Started a web server on port ${port}`, rank: 4 };
    }
    if (mod === 'pytest' || mod === 'unittest') return tests;
    if (mod === 'py_compile' || mod === 'compileall') return { kind: 'check', label: `Checked Python syntax (${base(a.at(-1))})`, file: base(a.at(-1)), rank: 2 };
    if (a[0] && !mod) return { kind: 'run', label: `Ran ${base(a[0])}`, rank: 1 };
  }
  if (bin === 'node' || bin === 'deno' || bin === 'bun') {
    if (flag('--check', '-c')) return { kind: 'check', label: `Checked JavaScript syntax (${base(a[0])})`, file: base(a[0]), rank: 2 };
    if (flag('--test') || a[0] === 'test') return tests;
  }
  if (bin === 'npx' || bin === 'pnpx' || bin === 'bunx') {
    const tool = a[0] ?? '';
    if (/^(serve|http-server|live-server|vite)$/.test(tool)) {
      const port = after('-p', '--port', '-l');
      return { kind: 'server', label: port ? `Started a web server on port ${port}` : `Started a web server (${tool})`, rank: 4 };
    }
    if (tool === 'playwright' && a[1] === 'test') return tests;
    if (/^(jest|vitest|mocha)$/.test(tool)) return tests;
    if (tool === 'tsc') return { kind: 'check', label: 'Type-checked the code (tsc)', rank: 2 };
    return oneCommand(t.slice(1), bg);
  }
  if (/^(pytest|jest|vitest|mocha)$/.test(bin) || (['go', 'cargo', 'make', 'deno'].includes(bin) && a[0] === 'test')) return tests;
  if (bin === 'tsc') return { kind: 'check', label: 'Type-checked the code (tsc)', rank: 2 };
  if (bin === 'curl' || bin === 'wget' || bin === 'http') {
    const url = rest.find((x) => URL_RE.test(x)) ?? a.find((x) => /\.\w/.test(x)) ?? '';
    const out = after('-o', '--output', '-O');
    const dl = bin === 'wget' || (out !== undefined && out !== '/dev/null') || flag('-O', '--remote-name');
    return { kind: 'network', label: `${dl ? 'Downloaded' : 'Checked'} ${url || 'an address'}`, url, rank: 2 };
  }
  if (bin === 'git') {
    // WT1b: git -c safe.directory=… -c user.name=… commit: the subcommand after git's own options.
    const gr = gitSub(rest);
    const ga = args(gr);
    const sub = ga[0] ?? '';
    if (sub === 'commit') {
      // -m "…", --message "…", or combined flags (-qm "…", -am "…").
      const at = gr.findIndex((x) => /^-[a-zA-Z]*m$/.test(x) || x === '--message');
      const m = at >= 0 ? gr[at + 1] : undefined;
      return { kind: 'git', label: m ? `Committed “${clip(m.split('\n')[0], 70)}”` : 'Committed the changes', rank: 5 };
    }
    if (sub === 'add') return { kind: 'git', label: 'Staged the changes', rank: 2 };
    if (sub === 'init') return { kind: 'git', label: 'Started a git repository', rank: 2 };
    if (/^(status|diff|log|show|branch)$/.test(sub)) return { kind: 'look', label: `Looked at git ${sub}`, rank: 1 };
    if (sub === 'push') return { kind: 'git', label: 'Pushed the commits', rank: 4 };
    if (sub === 'clone') return { kind: 'git', label: `Cloned ${ga[1] ?? 'a repository'}`, rank: 4 };
    if (sub === 'checkout' || sub === 'switch') return { kind: 'git', label: `Switched to ${ga.at(-1) ?? 'a branch'}`, rank: 2 };
    return { kind: 'git', label: `Ran git ${sub}`.trim(), rank: 2 };
  }
  if (bin === 'kill' || bin === 'pkill' || bin === 'killall') {
    if (bin === 'kill') return { kind: 'stop', label: a.length > 1 ? `Stopped processes ${a.join(', ')}` : `Stopped process ${a[0] ?? ''}`.trim(), rank: 3 };
    return { kind: 'stop', label: `Stopped “${a[0] ?? ''}”`, rank: 3 };
  }
  if (bin === 'sleep') return { kind: 'wait', label: `Waited ${a[0] ?? ''} s`, waitS: parseFloat(a[0] ?? '0') || 0, rank: 0 };
  if (bin === 'ls' || bin === 'tree') return { kind: 'look', label: a.length ? `Listed ${base(a[0])}` : 'Listed the folder', rank: 1 };
  if (/^(cat|head|tail|less|more|wc|file|stat|jq)$/.test(bin)) return { kind: 'look', label: `Looked at ${a.length ? a.map(base).slice(0, 3).join(', ') : 'a file'}`, rank: 1 };
  if (bin === 'find' || bin === 'fd') return { kind: 'look', label: 'Searched for files', rank: 1 };
  if (bin === 'grep' || bin === 'rg' || bin === 'ag') return { kind: 'look', label: `Searched for “${clip(a[0], 40)}”`, rank: 1 };
  if (bin === 'ps' || bin === 'pgrep') return { kind: 'look', label: 'Looked at the running processes', rank: 1 };
  if (/^(lsof|ss|netstat)$/.test(bin)) return { kind: 'look', label: 'Looked at the open ports', rank: 1 };
  if (/^(pwd|whoami|which|uname|date|env|printenv|id|df|du|free|nproc)$/.test(bin)) return { kind: 'look', label: `Looked at ${bin}`, rank: 0 };
  if (bin === 'mkdir') return { kind: 'run', label: `Made the folder ${a.join(', ')}`, rank: 1 };
  if (bin === 'cp') return { kind: 'run', label: `Copied ${base(a[0])} to ${a.at(-1)}`, rank: 1 };
  if (bin === 'mv') return { kind: 'run', label: `Moved ${base(a[0])} to ${a.at(-1)}`, rank: 1 };
  if (bin === 'rm') return { kind: 'run', label: `Deleted ${a.map(base).join(', ')}`, rank: 2 };
  if (bin === 'touch') return { kind: 'run', label: `Created ${a.map(base).join(', ')}`, rank: 1 };
  if (bin === 'docker' || bin === 'podman') return { kind: 'run', label: `Ran ${bin} ${a[0] ?? ''}`.trim(), rank: 2 };
  // JAIL3a's stop broker: kriya-jail stop :8123 (or a pid).
  if (bin === 'kriya-jail' && a[0] === 'stop') {
    const port = (a[1] ?? '').match(/^:?(\d+)$/)?.[1];
    return { kind: 'stop', label: port && a[1]!.startsWith(':') ? `Stopped the server on port ${port}` : `Stopped process ${a[1] ?? ''}`.trim(), rank: 3 };
  }
  return null;
}

const PREFIX = ['sudo', 'nohup', 'exec', 'time', 'env', 'command', 'builtin'];
const NOOP = ['true', ':', 'echo', 'printf'];
const SKIP = ['cd', 'pushd', 'popd', 'export', 'set', 'source', '.', 'unset', ...NOOP];
/** A part without the words that aren't the command: env assignments, sudo, nohup, timeout N, exec. */
function bare(t: string[]): string[] {
  while (t.length && (/^\w+=/.test(t[0]!) || PREFIX.includes(t[0]!))) t = t.slice(1);
  if (t[0] === 'timeout') {
    t = t.slice(1);
    while (t.length && t[0]!.startsWith('-')) t = t.slice(1);
    t = t.slice(1);
  }
  return t;
}

/** A Bash command's label: { kind, label, … }. desc: Claude Code's description (used when no rule knows the command). */
export function bashLabel(command: string, desc?: string, background = false): Bash {
  const cmd = String(command ?? '').trim();
  const segs = shellSplit(cmd).map((s) => ({ ...s, t: bare(s.t) })).filter((s) => s.t.length);
  const lastBg = segs.at(-1)?.bg ?? false;
  const bg = background || lastBg;
  // A part that only writes a file (echo … > notes.txt, cat > f <<EOF) is work, not a no-op.
  const writes = (s: Seg) => (['echo', 'printf', 'cat', 'tee'].includes(base(s.t[0])) && s.out ? s.out : null);
  const parsed = segs.filter((s) => writes(s) || !SKIP.includes(s.t[0]!));
  // WT1b: only waits and no-ops (sleep 30; echo idle-check, "Placeholder while waiting…"): "Waited n s". With no sleep in
  // it, n is measured in summarize() (waitS 0).
  if (parsed.every((s) => base(s.t[0]) === 'sleep')) {
    const n = parsed.reduce((a, s) => a + (parseFloat(args(s.t.slice(1))[0] ?? '0') || 0), 0);
    return { kind: 'wait', label: n ? `Waited ${n} s` : 'Waited', waitS: n, rank: 0 };
  }
  const known = parsed.map((s): Bash | null => {
    const w = writes(s);
    const k = w ? { kind: 'run' as const, label: `Wrote ${base(w)}`, rank: 1 } : oneCommand(s.t, bg || s.bg);
    if (!k) return null;
    // A part started with & in the middle of the line (python3 -m http.server 8123 & …): in the background.
    const label = s.bg && !lastBg && !background && k.kind !== 'server' && k.kind !== 'wait' ? `${k.label} in the background` : k.label;
    return { ...k, label, bin: base(s.t[0]) };
  }).filter((x): x is Bash => !!x && x.kind !== 'wait');
  // All version checks: one line ("checked the node and npm versions").
  if (known.length > 1 && known.length === parsed.length && known.every((k) => /^Checked the \S+ version$/.test(k.label))) {
    const names = known.map((k) => k.label.split(' ')[2]);
    return { kind: 'look', label: `Checked the ${names.slice(0, -1).join(', ')} and ${names.at(-1)} versions`, rank: 1 };
  }
  const pick = known.reduce<Bash | null>((b, k) => (!b || k.rank > b.rank ? k : b), null);
  if (!pick) {
    // No rule: Claude Code's description, else the command's first words; started in the background, a server.
    const first = clip((parsed[0]?.t ?? words(cmd)).join(' '), 60);
    if (bg) return { kind: 'server', label: desc ? `${upper1(clip(desc, 80))} (in the background)` : `Started ${first} in the background`, rank: 0 };
    return { kind: 'run', label: desc ? upper1(clip(desc, 80)) : `Ran ${first}`, rank: 0 };
  }
  // WT1b: each part that matters is in the label (server, install, tests, commit, stop: rank 3+); with none of those,
  // every part that does something (made a folder, copied a file), not the looks around them. A failure is put on
  // the part that failed (summarize(): partFailed()).
  const big = known.filter((k) => k.rank >= 3);
  const small = known.filter((k) => k.rank >= 1 && k.kind !== 'look');
  const shown = (big.length ? big : small.length ? small : [pick]).filter((k, i, xs) => xs.findIndex((x) => x.label === k.label) === i);
  const label = shown.length > 1 ? upper1(joinAnd(shown.map((k, i) => (i ? lower1(k.label) : k.label)))) : pick.label;
  const inst = known.find((k) => k.kind === 'install');
  const out: Bash = { ...pick, label, ...(inst ? { pkgs: inst.pkgs, mgr: inst.mgr } : {}), ...(known.length > 1 ? { parts: known } : {}) };
  if (!out.url) {
    const u = known.find((k) => k.url)?.url;
    if (u) out.url = u;
  }
  return bg && pick.kind !== 'server' && !/ in the background$/.test(out.label) ? { ...out, label: `${out.label} in the background` } : out;
}

/** WT1b: which part of a multi-part command failed, from the error ("cp: cannot stat …", "bash: line 1: kill: …"). */
export function partFailed(parts: Bash[] | undefined, text: string): Bash | null {
  if (!parts || parts.length < 2) return null;
  const lines = String(text).split('\n').map((l) => l.trim()).filter((l) => l && !/^Exit code \d+$/.test(l));
  for (const l of lines) {
    for (const p of parts) {
      if (!p.bin) continue;
      const b = p.bin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(^|: )${b}: `).test(l)) return p;
    }
  }
  return null;
}

// ---------------------------------------------------------------- tools

type Raw = Step & { key: string | null; srv?: string; parts?: Bash[]; file?: string; files?: string[]; pkgs?: string[]; mgr?: string; changes?: number; url?: string; waitS?: number; readPath?: string; extra: string[]; suffix?: string; shotPath?: string };

function toolStep(name: string, input: any): Omit<Raw, 'n' | 'ts' | 'end' | 'status' | 'phase' | 'gapS' | 'cat' | 'extra'> & { cat?: Cat } {
  const i = input && typeof input === 'object' ? input : {};
  const fp = typeof i.file_path === 'string' ? i.file_path : typeof i.path === 'string' ? i.path : typeof i.notebook_path === 'string' ? i.notebook_path : '';
  switch (name) {
    case 'Read':
      return { kind: 'look', key: 'look', label: `Read ${base(fp)}`, readPath: fp, file: base(fp), detail: { path: fp } };
    case 'Write':
      return { kind: 'write', key: 'write', label: `Wrote ${base(fp)}`, file: base(fp), detail: { path: fp } };
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': {
      const n = Array.isArray(i.edits) ? i.edits.length : 1;
      return { kind: 'edit', key: 'edit', label: `Edited ${base(fp)}${n > 1 ? ` (${n} changes)` : ''}`, file: base(fp), changes: n, detail: { path: fp } };
    }
    case 'Glob': {
      const pat = String(i.pattern ?? '').split('/').slice(-2).join('/');
      return { kind: 'look', key: 'look', label: `Looked for files (${pat})`, detail: { path: String(i.pattern ?? '') } };
    }
    case 'Grep':
      return { kind: 'look', key: 'look', label: `Searched the code for “${clip(i.pattern, 50)}”`, detail: { command: `grep ${i.pattern ?? ''}${i.path ? ` ${i.path}` : ''}` } };
    case 'LS':
      return { kind: 'look', key: 'look', label: `Listed ${fp ? base(fp) : 'the folder'}`, detail: { path: fp } };
    case 'WebFetch':
      return { kind: 'network', key: 'network', label: `Fetched ${clip(i.url, 120)}`, url: String(i.url ?? ''), detail: { url: String(i.url ?? '') } };
    case 'WebSearch':
      return { kind: 'network', key: 'network', label: `Searched the web for “${clip(i.query, 60)}”`, detail: { command: String(i.query ?? '') } };
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return { kind: 'plan', key: 'plan', label: 'Updated its to-do list' };
    case 'Task':
    case 'Agent':
      return { kind: 'agent', key: null, label: `Started a helper: ${clip(i.description, 80)}`, detail: { description: String(i.prompt ?? i.description ?? '') } };
    case 'Bash':
    case 'PowerShell': {
      const b = bashLabel(String(i.command ?? ''), typeof i.description === 'string' ? i.description : undefined, i.run_in_background === true);
      const key = ['look', 'install', 'network', 'plan'].includes(b.kind) ? b.kind : b.kind === 'wait' ? 'wait' : null;
      // A command that looks at files is in "files"; every other command (ps, a version check…) in "commands".
      const cat: Cat = b.kind === 'look' && /^(Listed|Looked at (?!the running|the open|git|\w+$)|Searched)/.test(b.label) ? 'files' : 'commands';
      return { kind: b.kind, cat, key, label: b.label, pkgs: b.pkgs, mgr: b.mgr, file: b.file, url: b.url, waitS: b.waitS, ...(b.parts ? { parts: b.parts } : {}), detail: { command: String(i.command ?? ''), ...(i.description ? { description: String(i.description) } : {}) } };
    }
  }
  const m = name.match(/^mcp__(.+?)__(.+)$/);
  if (!m) return { kind: 'tool', key: null, label: `Used ${name}` };
  const [, srv, tool] = m as unknown as [string, string, string];
  return { ...mcpStep(srv, tool, i), srv };
}

function mcpStep(srv: string, tool: string, i: any): Omit<Raw, 'n' | 'ts' | 'end' | 'status' | 'phase' | 'gapS' | 'cat' | 'extra'> & { cat?: Cat } {
  // WT1b: the test browser (Chrome DevTools MCP): its screenshots and pages count like the web browser's.
  if (srv === 'web-devtools') {
    const url = typeof i.url === 'string' ? i.url : '';
    if (tool === 'take_screenshot') return { kind: 'screenshot', key: 'devtools-shot', label: 'Took a screenshot in the test browser' };
    if ((tool === 'navigate_page' || tool === 'new_page') && url) return { kind: 'browser', key: null, label: `Opened ${clip(url, 120)} in the test browser`, url, detail: { url } };
    if (tool === 'navigate_page') return { kind: 'browser', key: null, label: i.type === 'reload' ? 'Reloaded the page in the test browser' : i.type === 'back' ? 'Went back in the test browser' : 'Moved in the test browser' };
    if (tool === 'take_snapshot') return { kind: 'browser', key: 'browser-look', label: 'Read the page in the test browser' };
    if (tool === 'list_console_messages' || tool === 'get_console_message') return { kind: 'browser', key: 'browser-look', label: 'Read the test browser console' };
    if (tool === 'list_network_requests' || tool === 'get_network_request') return { kind: 'browser', key: 'browser-look', label: 'Read the test browser network' };
    if (tool === 'close_page') return { kind: 'browser', key: null, label: 'Closed the test browser tab' };
    return { kind: 'browser', key: null, label: `In the test browser: ${spaced(tool)}` };
  }
  if (srv === 'upa') {
    if (tool === 'progress') return { kind: 'milestone', key: null, label: clip(i.text, 160) };
    if (tool === 'finish') return { kind: 'finish', key: null, label: `Reported: ${i.status ?? 'done'}`, detail: { excerpt: clip(i.summary, 300) } };
    if (tool === 'ask_master') return { kind: 'ask', key: null, label: `Asked the master: ${clip(i.question, 140)}` };
    if (tool === 'request_approval') return { kind: 'approval', key: null, label: `Asked for approval: ${clip(i.title, 100)}` };
    if (tool === 'say') return { kind: 'message', key: null, label: 'Sent a message' };
    return { kind: 'tool', key: null, label: `Kriya: ${spaced(tool)}` };
  }
  if (srv === 'web-browser') {
    const t = tool.replace(/^browser_/, '');
    if (t === 'open') return { kind: 'browser', key: null, label: `Opened ${clip(i.url, 120)} in the browser`, url: String(i.url ?? ''), detail: { url: String(i.url ?? '') } };
    if (t === 'screenshot') return { kind: 'screenshot', key: null, label: 'Took a screenshot' };
    if (t === 'read' || t === 'snapshot' || t === 'text') return { kind: 'browser', key: 'browser-look', label: 'Read the page' };
    if (t === 'console' || t === 'network') return { kind: 'browser', key: 'browser-look', label: `Read the browser ${t}` };
    if (t === 'act') return { kind: 'browser', key: null, label: `In the browser: ${clip(i.instruction ?? i.action, 100)}` };
    if (t === 'type') return { kind: 'browser', key: null, label: 'Typed into the page' };
    if (t === 'close') return { kind: 'browser', key: null, label: 'Closed the browser tab' };
    return { kind: 'browser', key: null, label: `Browser: ${spaced(t)}` };
  }
  if (srv === 'file-search') return { kind: 'look', key: 'look', label: `Searched files for “${clip(i.query ?? i.pattern, 50)}”` };
  if (srv === 'code-graph') return { kind: 'look', key: 'look', label: `Looked up the code graph (${spaced(tool)})` };
  return { kind: 'tool', key: null, label: `${pretty(srv)}: ${spaced(tool)}` };
}

const textOf = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: any) => (typeof x === 'string' ? x : x?.type === 'text' ? x.text ?? '' : x?.type === 'image' ? '[image]' : '')).join('\n') : '';

/** An MCP call's input refused: the server's schema check (-32602) or Claude Code's own (InputValidationError). */
const WRONG_ARG = /-32602|Invalid arguments for tool|InputValidationError|invalid_enum_value|Invalid enum value|unknown action/i;

/** The one line that says why: the first that isn't "Exit code N". */
const reasonOf = (text: string) => clip(String(text).split('\n').map((l) => l.trim()).find((l) => l && !/^Exit code \d+$/.test(l) && !/^<\/?tool_use_error>$/.test(l))?.replace(/<\/?tool_use_error>/g, '') ?? 'failed', 200);

/** A prompt the worker got after its brief: a row, or null (Claude Code's own notes). */
function promptStep(text: string): { kind: Kind; label: string } | null {
  const t = text.trim();
  if (!t || t.startsWith('<') || /^\[Request interrupted/.test(t) || /^Caveat:/.test(t)) return null;
  if (t.startsWith('# Brief from the master assistant')) return { kind: 'message', label: 'Got its brief again' };
  if (t.startsWith('Reminder from upa:')) return { kind: 'message', label: 'Reminded to report when done' };
  const m = t.match(/^\[(master|user)\]\s*/) ?? t.match(/^Message from the (master|user):\s*/i);
  const body = clip(t.slice(m ? m[0].length : 0).split('\n')[0], 120);
  return { kind: 'message', label: m ? `Message from the ${m[1]!.toLowerCase()}: ${body}` : `Message: ${body}` };
}

const SHOT_NAME = /^shot-[\w.-]+\.png$/;
/** The screenshot copy <folder>/.screenshots/<name> as a real path, or null (a bad name, a link, elsewhere, missing). */
export function shotFile(folder: string, name: string): string | null {
  if (!SHOT_NAME.test(name) || name.includes('..')) return null;
  try {
    const dir = fs.realpathSync(path.join(folder, '.screenshots'));
    if (dir !== path.join(fs.realpathSync(folder), '.screenshots')) return null;
    const f = path.join(dir, name);
    const st = fs.lstatSync(f);
    return st.isFile() && !st.isSymbolicLink() ? f : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- grouping

const secs = (a: string | null, b: string | null) => (a && b ? Math.max(0, (Date.parse(b) - Date.parse(a)) / 1000) : 0);
const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const uniq = <T>(xs: T[]) => [...new Set(xs)];

/** A group's label from its members. */
function groupLabel(g: Raw, members: Raw[]): string {
  if (members.length === 1) return g.label;
  // The same failure again and again: "Looked up the code graph 7×" (timelineText adds ", all: <reason>").
  if (g.srv && g.status === 'failed' && members.every((m) => m.srv === g.srv && m.status === 'failed' && m.reason === g.reason)) {
    const verbs = uniq(members.map((m) => m.label.replace(/ \([^)]*\)$/, '')));
    return `${verbs.length === 1 ? verbs[0] : `Used ${pretty(g.srv)}`} ${members.length}×`;
  }
  if (g.kind === 'write') {
    const f = uniq(members.map((m) => m.file!));
    return f.length === 1 ? `Wrote ${f[0]}` : `Wrote ${f.length} files: ${f.join(', ')}`;
  }
  if (g.kind === 'edit') {
    const by = new Map<string, number>();
    for (const m of members) by.set(m.file!, (by.get(m.file!) ?? 0) + (m.changes ?? 1));
    const one = ([f, n]: [string, number]) => `${f}${n > 1 ? ` (${n} changes)` : ''}`;
    return by.size === 1 ? `Edited ${one([...by][0]!)}` : `Edited ${by.size} files: ${[...by].map(one).join(', ')}`;
  }
  if (g.kind === 'install') {
    const pkgs = uniq(members.flatMap((m) => m.pkgs ?? []));
    const mgr = uniq(members.map((m) => m.mgr).filter(Boolean)).join(', ');
    return pkgs.length ? `Installed ${pkgs.join(', ')} (${mgr})` : members.at(-1)!.label;
  }
  if (g.kind === 'network' && members.every((m) => m.label.startsWith('Checked '))) {
    const u = uniq(members.map((m) => m.url || m.label.slice(8)));
    return u.length === 1 ? `Checked ${u[0]} (${members.length}×)` : `Checked ${u.length} addresses: ${u.join(', ')}`;
  }
  if (members.every((m) => m.label === g.label)) return `${g.label} (${members.length}×)`;
  // Mixed: the labels in order, runs of Reads as one ("read 3 files: a, b, c").
  const parts: string[] = [];
  for (let i = 0; i < members.length; ) {
    const m = members[i]!;
    if (m.readPath !== undefined) {
      let j = i;
      while (j < members.length && members[j]!.readPath !== undefined) j++;
      const names = members.slice(i, j).map((x) => x.file!);
      parts.push(names.length > 1 ? `read ${names.length} files: ${names.join(', ')}` : `read ${names[0]}`);
      i = j;
    } else if (!parts.length || parts.at(-1) !== lower1(m.label)) {
      parts.push(lower1(m.label));
      i++;
    } else i++;
  }
  return upper1(parts.join(', '));
}

const itemOf = (r: Raw): Item => ({ label: r.label, ts: r.ts, end: r.end, status: r.status, ...(r.reason ? { reason: r.reason } : {}), ...(r.detail ? { detail: r.detail } : {}) });

/**
 * The session's lines (Claude Code's .jsonl) as a timeline. folder: the worker's folder (screenshot copies, short
 * names); redact: applied to every label, reason and detail.
 */
export function summarize(lines: string[], o: { folder: string; redact: (s: string) => string }): Summary {
  const raw: Raw[] = [];
  const byId = new Map<string, Raw>();
  const usage = new Map<string, { input: number; output: number }>();
  const counts: Counts = { toolCalls: 0, filesRead: 0, filesWritten: 0, commands: 0, pages: 0, screenshots: 0, denied: 0, failed: 0 };
  const read = new Set<string>();
  const written = new Set<string>();
  const pages = new Set<string>();
  let first: string | null = null;
  let last: string | null = null;
  let briefSeen = false;
  for (const line of lines) {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== 'object' || ev.isSidechain || ev.parent_tool_use_id) continue;
    const ts = typeof ev.timestamp === 'string' ? new Date(ev.timestamp).toISOString() : null;
    if (ts) (first ??= ts), (last = ts);
    const content = ev.message?.content;
    if (ev.type === 'assistant' && Array.isArray(content)) {
      const u = ev.message?.usage;
      if (u) usage.set(String(ev.message.id ?? `${usage.size}`), { input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0 });
      for (const c of content) {
        if (c?.type !== 'tool_use') continue;
        counts.toolCalls++;
        const s = toolStep(String(c.name), c.input);
        if (c.name === 'Bash' || c.name === 'PowerShell') counts.commands++;
        const r: Raw = { ...s, n: 0, ts, end: null, status: 'running', phase: null, gapS: 0, cat: s.cat ?? CAT[s.kind], extra: [] };
        raw.push(r);
        byId.set(String(c.id), r);
      }
    } else if (ev.type === 'user') {
      if (typeof content === 'string' || (Array.isArray(content) && !content.some((c: any) => c?.type === 'tool_result'))) {
        const text = textOf(content);
        if (!briefSeen && text.trim() && !text.trim().startsWith('<')) {
          briefSeen = true;
          continue;
        }
        const p = promptStep(text);
        if (p) raw.push({ ...p, key: null, n: 0, ts, end: ts, status: 'ok', phase: null, gapS: 0, cat: CAT[p.kind], extra: [] });
        continue;
      }
      for (const c of content) {
        if (c?.type !== 'tool_result') continue;
        const r = byId.get(String(c.tool_use_id));
        if (!r) continue;
        const raw = textOf(c.content);
        const text = c.is_error ? withoutGuardNoise(raw) : raw;
        r.end = ts;
        r.status = c.is_error ? errorStatus(raw) : 'ok';
        if (r.status !== 'ok') {
          r.reason = reasonOf(text);
          // WT1b: an MCP call refused for its input (a wrong action, a missing field) says so, not the schema dump.
          if (r.srv && WRONG_ARG.test(text)) r.reason = 'wrong argument';
          // WT1b: a multi-part command's failure is the part that failed, not the part the label led with.
          const p = r.status === 'failed' ? partFailed(r.parts, text) : null;
          if (p) (r.label = p.label), (r.kind = p.kind), (r.cat = CAT[p.kind]);
          counts[r.status === 'denied' ? 'denied' : 'failed']++;
        } else {
          if (text.trim() && r.kind !== 'milestone') r.detail = { ...r.detail, excerpt: clip(text, 240) };
          if (r.readPath) read.add(r.readPath);
          if ((r.kind === 'write' || r.kind === 'edit') && r.detail?.path) written.add(r.detail.path);
          if (r.kind === 'browser' && r.url) pages.add(r.url);
          if (r.kind === 'screenshot') {
            counts.screenshots++;
            const p = text.match(/(\/\S*\/\.screenshots\/(shot-[\w.-]+\.png))/);
            if (p && path.dirname(p[1]!) === path.join(o.folder, '.screenshots') && shotFile(o.folder, p[2]!)) (r.shot = p[2]!), (r.shotPath = p[1]!);
            else if (p) r.shotPath = p[1]!;
          }
        }
      }
    }
  }
  counts.filesRead = read.size;
  counts.filesWritten = written.size;
  counts.pages = pages.size;

  // Phases (the progress notes), and the rows: short waits are dropped (counted, not shown).
  const phases: string[] = [];
  let phase: number | null = null;
  const seq: Raw[] = [];
  for (const r of raw) {
    if (r.kind === 'milestone') {
      phases.push(r.label);
      phase = phases.length - 1;
      seq.push({ ...r, phase, status: 'ok' });
      continue;
    }
    if (r.kind === 'wait' && !r.waitS) {
      // A no-op the model ran to pass time: how long it took.
      r.waitS = Math.round(secs(r.ts, r.end));
      r.label = `Waited ${r.waitS} s`;
    }
    if (r.kind === 'wait' && r.status === 'ok' && (r.waitS ?? 0) < 30) continue;
    seq.push({ ...r, phase });
  }

  // Merge: a failed try then the same step done; the browser opened then a screenshot (then the screenshot read); a
  // syntax check of the file just written; runs of the same kind (and status).
  type G = Raw & { members: Raw[] };
  const out: G[] = [];
  for (const r of seq) {
    // WT1b: the same MCP server failing the same way again (code-graph "repository loading…" seven times, between
    // waits and notes): one row, until a call to that server works.
    if (r.srv && r.status === 'failed' && r.reason) {
      let into: G | undefined;
      for (let k = out.length - 1; k >= 0; k--) {
        const o = out[k]!;
        if (o.srv !== r.srv) continue;
        if (o.status === 'failed' && o.reason === r.reason && o.members.every((m) => m.srv === r.srv)) into = o;
        break;
      }
      if (into) {
        into.members.push(r);
        into.end = r.end;
        continue;
      }
    }
    const prev = out.at(-1);
    const lastM = prev?.members.at(-1);
    const sameRun = prev && prev.phase === r.phase;
    if (prev && sameRun && lastM && r.status === 'ok' && (lastM.status === 'failed' || lastM.status === 'denied') && r.label === lastM.label && r.kind === lastM.kind && prev.members.length === 1) {
      prev.members.push(r);
      prev.status = 'ok';
      prev.retried = { count: (prev.retried?.count ?? 0) + 1, reason: lastM.reason ?? '' };
      delete prev.reason;
      prev.end = r.end;
      prev.detail = r.detail ?? prev.detail;
      continue;
    }
    if (prev && sameRun && r.kind === 'screenshot' && r.status !== 'failed' && r.status !== 'denied' && prev.kind === 'browser' && lastM?.label.startsWith('Opened ') && prev.status === 'ok') {
      prev.members.push(r);
      prev.extra.push('took a screenshot');
      prev.shot = r.shot;
      prev.shotPath = r.shotPath;
      prev.end = r.end;
      continue;
    }
    if (prev && sameRun && r.readPath && r.status === 'ok' && prev.shotPath && r.readPath === prev.shotPath) {
      prev.members.push(r);
      prev.extra.push('looked at it');
      prev.end = r.end;
      continue;
    }
    if (prev && sameRun && r.kind === 'check' && r.status === 'ok' && r.file && (prev.kind === 'write' || prev.kind === 'edit') && prev.status === 'ok' && prev.members.some((m) => m.file === r.file)) {
      prev.members.push(r);
      prev.suffix = ', then checked its syntax';
      prev.end = r.end;
      continue;
    }
    if (prev && sameRun && r.key && prev.key === r.key && prev.status === r.status && r.status !== 'running' && !prev.suffix && !prev.extra.length && !prev.retried) {
      prev.members.push(r);
      prev.end = r.end;
      continue;
    }
    out.push({ ...r, members: [r] });
  }

  // Labels, gaps, redaction.
  const red = (s: string) => o.redact(s);
  const redDetail = (d?: Detail): Detail | undefined => (d ? Object.fromEntries(Object.entries(d).map(([k, v]) => [k, red(String(v))])) as Detail : undefined);
  let prevEnd: string | null = first;
  const steps: Step[] = out.map((g, n) => {
    // A retried step reads as its good try; a syntax check folded in as the suffix, not a member of the label.
    const named = g.retried ? [g.members.at(-1)!] : g.members.filter((m) => m.kind === g.kind || (m.key !== null && m.key === g.key));
    const label = g.extra.length ? `${g.label}${g.extra.length === 1 ? ` and ${g.extra[0]}` : `, ${joinAnd(g.extra)}`}` : `${groupLabel(g, named)}${g.suffix ?? ''}`;
    const gapS = Math.round(secs(prevEnd, g.ts));
    prevEnd = g.end ?? g.ts ?? prevEnd;
    const step: Step = {
      n,
      kind: g.kind,
      cat: g.cat,
      label: red(label),
      ts: g.ts,
      end: g.end,
      status: g.status,
      phase: g.phase,
      gapS,
      ...(g.reason ? { reason: red(g.reason) } : {}),
      ...(g.members.length === 1 && g.detail ? { detail: redDetail(g.detail) } : {}),
      ...(g.members.length > 1 ? { items: g.members.map((m) => { const it = itemOf(m); return { ...it, label: red(it.label), ...(it.reason ? { reason: red(it.reason) } : {}), ...(it.detail ? { detail: redDetail(it.detail) } : {}) }; }) } : {}),
      ...(g.shot ? { shot: g.shot } : {}),
      ...(g.retried ? { retried: { count: g.retried.count, reason: red(g.retried.reason) } } : {}),
    };
    if (g.members.length > 1 && g.retried) step.detail = redDetail(g.detail);
    return step;
  });
  const tok = [...usage.values()].reduce((a, u) => ({ input: a.input + u.input, output: a.output + u.output }), { input: 0, output: 0 });
  return { steps, phases: phases.map(red), counts, first, last, tokens: usage.size ? tok : null };
}

// ---------------------------------------------------------------- the master's text

export type Timeline = Summary & {
  title: string;
  task: string;
  engine: string;
  status: string;
  result: { status: string; summary: string } | null;
  durationS: number | null;
  costUsd: number | null;
  note?: string;
};

export const duration = (s: number | null) => {
  if (s == null) return 'unknown';
  const t = Math.round(s);
  if (t < 60) return `${t} s`;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const r = t % 60;
  return h ? `${h} h ${m} min` : `${m} min${r ? ` ${r} s` : ''}`;
};
/** A pause, roughly: "4 min", "2 h 10 min". */
export const pause = (s: number) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : duration(s));
const offset = (from: string | null, ts: string | null) => {
  const s = Math.round(secs(from, ts));
  return `+${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const STATUS_TAG: Record<Status, string> = { ok: '', running: 'RUNNING ', denied: 'DENIED ', failed: 'FAILED ' };

/** The timeline as compact text (the master's verbs): a header, one line per row, phases as rules, the end. */
export function timelineText(t: Timeline): string {
  const c = t.counts;
  const out = [
    `How it was done: ${t.title} (${t.status})`,
    `Task: ${clip(t.task, 160)}`,
    `Engine: ${t.engine} · started ${t.first ? t.first.replace('T', ' ').slice(0, 19) + ' UTC' : 'not yet'}`,
    `Files read ${c.filesRead} · written ${c.filesWritten} · commands ${c.commands} · pages ${c.pages} · screenshots ${c.screenshots} · denied ${c.denied} · failed ${c.failed} · ${c.toolCalls} tool calls`,
  ];
  if (t.note) out.push(t.note);
  for (const s of t.steps) {
    if (s.kind === 'milestone') {
      out.push(`── ${s.label}`);
      continue;
    }
    const all = s.items && s.items.length > 1 && s.items.every((i) => i.status === s.status && i.reason === s.reason);
    const why = s.reason ? `${all ? ', all' : ''}: ${s.reason}` : '';
    const retry = s.retried ? ` (${s.retried.count} failed ${s.retried.count === 1 ? 'try' : 'tries'} before: ${s.retried.reason})` : '';
    const gap = s.gapS >= 60 ? `  (after a ${pause(s.gapS)} pause)` : '';
    out.push(`${offset(t.first, s.ts)}  ${STATUS_TAG[s.status]}${s.label}${why}${retry}${s.shot ? ' [screenshot]' : ''}${gap}`);
  }
  const tokens = t.tokens ? `${t.tokens.input.toLocaleString('en-US')} in / ${t.tokens.output.toLocaleString('en-US')} out tokens` : 'tokens unknown';
  const cost = t.costUsd == null ? 'cost unknown' : `$${t.costUsd.toFixed(2)}`;
  out.push(t.result ? `End: ${t.result.status} · ${duration(t.durationS)} · ${cost} · ${tokens}${t.result.summary ? `\n${clip(t.result.summary, 300)}` : ''}` : `Still ${t.status} · ${duration(t.durationS)} so far · ${cost} · ${tokens}`);
  return out.join('\n');
}
