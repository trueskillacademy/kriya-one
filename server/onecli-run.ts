import fs from 'node:fs';
import { request, sockPath } from './onecli.ts';

// The kriya-one command inside the container (0.4.7, U10): deploy/one/install.sh runs
//   docker exec [-i] -u upa <container> node /opt/upa/server/onecli-run.ts services list|add|test|default|remove|show …
//   docker exec -u upa <container> node /opt/upa/server/onecli-run.ts voice [--mode browser|servers|off] [--fallback on|off]
// and (0.4.9, R8) vocab list|import FILE|- [--replace], network [--host-ports LIST] (kriya-one config --host-ports),
// brand [--assistant-name N] [--org O] [--logo FILE|-] [--no-logo], join-code [--label L] [--url BASE]: a file on the host
// comes in on stdin (-), as install.sh redirects it.
// and this asks the running server (server/onecli.ts's socket; one.ts cliRoute), which makes the same calls as
// Settings → Models & services and Settings → Voice. It prints for people (or --json). Exit codes: 0 done, 1 refused or
// failed, 2 usage, 3 done and Kriya One must restart for its firewall to let a service through (the host side offers
// the restart, as Settings shows Restart). A token is read from stdin (--token-stdin), never from the command line.

export const RESTART = 3;
const KIND_TEXT: Record<string, string> = { asr: 'speech-to-text', tts: 'text-to-speech', llm: 'language model', embedding: 'embeddings', image: 'image generation', vision: 'vision', video: 'video', other: 'other' };
const MODES = ['browser', 'servers', 'off'];
const KINDS_LIST = 'asr|tts|llm|embedding|image|vision|video|other';

type Svc = { id: string; kind: string; label: string; url: string; typed: string; default: boolean; enabled: boolean; hasToken: boolean; unused?: string; lastCheck?: { ok: boolean; ms: number; at: string; error?: string }; model?: string; voice?: string; models?: string[]; warning?: string; api?: string; protocol?: string; language?: string };
type State = {
  voice: { mode: string; effective: string; fallback: boolean; asr: { id: string; url: string } | null; tts: { id: string; url: string } | null; warn: { text: string } | null };
  firewall: { hostPorts: string[]; dests: string[]; boot: { hostPorts: string; dests: string; lan: string }; network: string };
  restart: boolean;
  canRestart: boolean;
  services?: Svc[];
};

export class Usage extends Error {}

/** A service's state in the words Settings → Models & services uses (web/one/cards/services.js status). */
export function statusText(s: Svc): string {
  if (!s.enabled) return 'off';
  if (s.unused) return 'not used';
  if (!s.lastCheck) return 'not checked yet';
  return s.lastCheck.ok ? `up · ${s.lastCheck.ms} ms` : 'down';
}

const pad = (s: string, n: number) => (s.length >= n ? `${s} ` : s + ' '.repeat(n - s.length));

export function servicesTable(list: Svc[]): string {
  if (!list.length) return 'No services yet: kriya-one services add <address> [--kind asr|tts|llm|embedding|image|vision|video|other]';
  const rows = list.map((s) => [s.id, KIND_TEXT[s.kind] ?? s.kind, statusText(s), s.default ? 'yes' : '', s.typed || s.url, s.label]);
  const head = ['ID', 'KIND', 'STATUS', 'DEFAULT', 'ADDRESS', 'LABEL'];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)) + 1);
  const out = [head, ...rows].map((r) => r.map((c, i) => (i === r.length - 1 ? c : pad(c, w[i]!))).join(' ').trimEnd());
  // What Settings says under a row: why it isn't used, or why it is down, the model/voice in use.
  for (const s of list) {
    const notes = [
      s.enabled && s.unused ? `not used: ${s.unused}` : '',
      s.enabled && !s.unused && s.lastCheck && !s.lastCheck.ok ? `down: ${s.lastCheck.error ?? 'not answering'}` : '',
      s.kind === 'asr' && s.protocol === 'openai' ? 'OpenAI-compatible (POST /v1/audio/transcriptions)' : '',
      s.model ? `model ${s.model}` : '',
      s.language ? `language ${s.language}` : '',
      s.voice ? `voice ${s.voice}` : '',
      s.hasToken ? 'token saved' : '',
      s.warning ?? '',
    ].filter(Boolean);
    if (notes.length) out.push(`  ${s.id}: ${notes.join('; ')}`);
  }
  return out.join('\n');
}

const MODE_TEXT: Record<string, string> = { browser: 'In this browser', servers: 'Voice servers', off: 'Off', unset: 'not chosen yet' };

export function voiceText(st: State): string {
  const v = st.voice;
  const lines = [`Voice: ${MODE_TEXT[v.mode] ?? v.mode}${v.mode === 'unset' ? ` (in effect: ${MODE_TEXT[v.effective] ?? v.effective})` : ''}`];
  if (v.effective === 'servers' || v.mode === 'servers') {
    lines.push(`  speech-to-text: ${v.asr ? `${v.asr.id} (${v.asr.url})` : 'none'}`);
    lines.push(`  text-to-speech: ${v.tts ? `${v.tts.id} (${v.tts.url})` : 'none'}`);
  }
  lines.push(`  when a voice server is down, use this browser’s voice: ${v.fallback ? 'on' : 'off'}`);
  if (v.warn) lines.push(`  ${v.warn.text}`);
  return lines.join('\n');
}

export function firewallText(st: State): string {
  const f = st.firewall;
  if (f.network === 'host') return 'Firewall: none (host network): the services are reachable as they are.';
  const ports = f.hostPorts.length ? `this machine's port${f.hostPorts.length > 1 ? 's' : ''} ${f.hostPorts.join(', ')}` : '';
  const want = [ports, ...f.dests].filter(Boolean).join(', ');
  const lines = [`Firewall: the services in use need ${want || 'nothing on this machine'}${f.boot.hostPorts !== 'none' ? `; this machine's ports open now: ${f.boot.hostPorts}` : ''}.`];
  if (st.restart) lines.push(st.canRestart ? 'Kriya One must restart to let them through.' : 'Restart Kriya One to let them through.');
  return lines.join('\n');
}

function probeText(p: any): string {
  if (!p) return '';
  const head = p.ok ? `Test passed (${p.ms} ms)` : `Test failed: ${p.error ?? 'it didn’t answer as expected'}`;
  return [head, ...((p.notes ?? []) as string[]).map((n) => `  ${n}`)].join('\n');
}

/** --flag value / --flag=value parsing for the options a subcommand takes; the rest are positional. */
export function parse(argv: string[], takes: string[], flags: string[] = []) {
  const opts: Record<string, string> = {};
  const on = new Set<string>();
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i]!;
    let v: string | undefined;
    if (a.startsWith('--') && a.includes('=')) [a, v] = [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)];
    if (takes.includes(a)) {
      v ??= argv[++i];
      if (v === undefined) throw new Usage(`${a} needs a value`);
      opts[a.slice(2)] = v;
    } else if (flags.includes(a)) on.add(a.slice(2));
    else if (a.startsWith('-') && a !== '-') throw new Usage(`unknown option ${a}`);
    else pos.push(a);
  }
  return { opts, on, pos };
}

type Out = { code: number; text: string };
type Call = (method: string, p: string, body?: unknown) => Promise<{ status: number; body: any }>;

const fail = (r: { status: number; body: any }): Out => ({ code: 1, text: `kriya-one: ${r.body?.error ?? `the server answered ${r.status}`}` });
const done = (text: string, st: State, json: boolean, body: unknown): Out => ({ code: st.restart ? RESTART : 0, text: json ? JSON.stringify(body, null, 2) : [text, firewallText(st)].filter(Boolean).join('\n') });

/** Run one command against the server (`call`: the socket, or a stub in the tests). */
export async function run(argv: string[], call: Call, stdin: () => string = () => fs.readFileSync(0, 'utf8'), bytes: () => Buffer = () => fs.readFileSync(0)): Promise<Out> {
  const [what, sub, ...rest] = argv;
  if (what === 'services') {
    const id = (pos: string[]) => {
      if (pos.length !== 1) throw new Usage(`kriya-one services ${sub} ID (kriya-one services list shows the ids)`);
      return pos[0]!;
    };
    if (sub === 'list' || sub === undefined) {
      const { on } = parse(rest, [], ['--json']);
      const r = await call('GET', '/cli/state');
      if (r.status !== 200) return fail(r);
      const st = r.body as State;
      if (on.has('json')) return { code: 0, text: JSON.stringify(r.body, null, 2) };
      return { code: 0, text: [servicesTable(st.services ?? []), '', voiceText(st), firewallText(st)].join('\n') };
    }
    if (sub === 'show') {
      const { pos, on } = parse(rest, [], ['--json']);
      const want = id(pos);
      const r = await call('GET', '/cli/state');
      if (r.status !== 200) return fail(r);
      const s = (r.body.services as Svc[]).find((x) => x.id === want);
      if (!s) return { code: 1, text: `kriya-one: no service ${want} (kriya-one services list)` };
      return { code: 0, text: on.has('json') ? JSON.stringify(s, null, 2) : `${s.label} (${KIND_TEXT[s.kind] ?? s.kind}, ${s.typed || s.url})` };
    }
    if (sub === 'add') {
      const { opts, on, pos } = parse(rest, ['--kind', '--label', '--model', '--voice', '--health-path', '--protocol', '--language'], ['--default', '--token-stdin', '--no-test', '--json']);
      if (pos.length !== 1) throw new Usage('kriya-one services add ADDRESS [--kind KIND] [--label TEXT] [--model M] [--voice V] [--protocol kriya|openai|auto] [--language L] [--default] [--token-stdin] [--no-test]');
      if (opts.protocol !== undefined && !['kriya', 'openai', 'auto'].includes(opts.protocol)) throw new Usage('--protocol: kriya (POST /v1/transcribe), openai (POST /v1/audio/transcriptions) or auto');
      if ((opts.protocol !== undefined || opts.language !== undefined) && opts.kind && opts.kind !== 'asr') throw new Usage('--protocol and --language go with --kind asr');
      const token = on.has('token-stdin') ? stdin().trim() : undefined;
      if (on.has('token-stdin') && !token) throw new Usage('--token-stdin: no token on stdin');
      const body = { url: pos[0], ...(opts.kind ? { kind: opts.kind } : {}), ...(opts.label !== undefined ? { label: opts.label } : {}), ...(opts.model !== undefined ? { model: opts.model } : {}), ...(opts.voice !== undefined ? { voice: opts.voice } : {}), ...(opts.protocol !== undefined ? { protocol: opts.protocol } : {}), ...(opts.language !== undefined ? { language: opts.language } : {}), ...(opts['health-path'] ? { health_path: opts['health-path'] } : {}), ...(on.has('default') ? { default: true } : {}), ...(token ? { token } : {}), ...(on.has('no-test') ? { probe: false } : {}) };
      const before = await call('GET', '/cli/state');
      const known = new Set(((before.body?.services ?? []) as Svc[]).map((x) => x.id));
      const r = await call('POST', '/api/one/services', body);
      // The kind couldn't be found (nothing answered, or the firewall closes it until a restart): say how to give it.
      if (r.status !== 200 && /say what kind of service/.test(r.body?.error ?? '')) return { code: 1, text: `kriya-one: ${r.body.error}: add --kind ${KINDS_LIST}` };
      if (r.status !== 200) return fail(r);
      const s = r.body.service as Svc;
      const text = [`${known.has(s.id) ? 'Updated' : 'Added'} ${s.id}: ${s.label} (${KIND_TEXT[s.kind] ?? s.kind}) at ${s.typed}${s.default ? ', the default of its kind' : ''}.`, probeText(r.body.probe), s.unused ? `Not used now: ${s.unused}.` : ''].filter(Boolean).join('\n');
      return done(text, r.body, on.has('json'), r.body);
    }
    if (sub === 'test') {
      const { pos, on } = parse(rest, [], ['--json']);
      const r = await call('POST', `/api/one/services/${encodeURIComponent(id(pos))}/test`);
      if (r.status !== 200) return fail(r);
      const out = done(probeText(r.body.probe), r.body, on.has('json'), r.body);
      return { ...out, code: r.body.probe?.ok ? out.code : 1 };
    }
    if (sub === 'default') {
      const { pos, on } = parse(rest, [], ['--json']);
      const want = id(pos);
      const r = await call('POST', `/api/one/services/${encodeURIComponent(want)}/default`);
      if (r.status !== 200) return fail(r);
      const s = (r.body.services as Svc[]).find((x) => x.id === want);
      return done(`${want} is the default ${KIND_TEXT[s?.kind ?? ''] ?? 'service'}${s && (s.kind === 'asr' || s.kind === 'tts') && r.body.voice?.mode === 'servers' ? ': voice uses it now' : ''}.`, r.body, on.has('json'), r.body);
    }
    if (sub === 'remove') {
      const { pos, on } = parse(rest, [], ['--json']);
      const want = id(pos);
      const r = await call('DELETE', `/api/one/services/${encodeURIComponent(want)}`);
      if (r.status !== 200) return fail(r);
      return done(`Removed ${want}.`, r.body, on.has('json'), r.body);
    }
    throw new Usage(`kriya-one services list|add|test|default|remove (not ${sub})`);
  }
  if (what === 'voice') {
    const { opts, on, pos } = parse([sub, ...rest].filter((x): x is string => x !== undefined), ['--mode', '--asr', '--tts', '--fallback'], ['--json']);
    if (pos.length) throw new Usage(`kriya-one voice [--mode browser|servers|off] [--asr ID] [--tts ID] [--fallback on|off] (not ${pos[0]})`);
    if (opts.mode !== undefined && !MODES.includes(opts.mode)) throw new Usage('--mode: browser, servers or off');
    if ((opts.asr || opts.tts) && opts.mode !== 'servers') throw new Usage('--asr and --tts go with --mode servers');
    if (opts.fallback !== undefined && !['on', 'off'].includes(opts.fallback)) throw new Usage('--fallback: on or off');
    let st: State | null = null;
    const said: string[] = [];
    if (opts.mode) {
      const r = await call('POST', '/api/one/voice', { mode: opts.mode, ...(opts.asr ? { asr: opts.asr } : {}), ...(opts.tts ? { tts: opts.tts } : {}) });
      if (r.status !== 200) return fail(r);
      st = r.body;
      said.push(`Voice is now ${MODE_TEXT[opts.mode]}.`);
    }
    if (opts.fallback) {
      const r = await call('POST', '/api/one/voice/fallback', { on: opts.fallback === 'on' });
      if (r.status !== 200) return fail(r);
      st = r.body;
      said.push(`When a voice server is down, this browser’s voice is used: ${opts.fallback}.`);
    }
    if (!st) {
      const r = await call('GET', '/cli/state');
      if (r.status !== 200) return fail(r);
      st = r.body as State;
    }
    if (on.has('json')) return { code: st.restart ? RESTART : 0, text: JSON.stringify(st, null, 2) };
    return { code: st.restart ? RESTART : 0, text: [...said, voiceText(st), firewallText(st)].join('\n') };
  }
  // 0.4.9 R8: vocabulary, host ports, brand and a join code, so setup and a migration need no clicking.
  if (what === 'vocab') {
    if (sub === 'list' || sub === undefined) {
      const { on, pos } = parse(rest, [], ['--json']);
      if (pos.length) throw new Usage('kriya-one vocab list [--json]');
      const r = await call('GET', '/cli/vocab');
      if (r.status !== 200) return fail(r);
      return { code: 0, text: on.has('json') ? JSON.stringify(r.body, null, 2) : vocabText(r.body.terms ?? []) };
    }
    if (sub === 'import') {
      const { on, pos } = parse(rest, [], ['--replace', '--json']);
      if (pos.length !== 1) throw new Usage('kriya-one vocab import FILE|- [--replace] (lines: WORD or WORD: SOUNDS LIKE, …; or JSON: vocab list --json)');
      let terms: Term[];
      try {
        terms = parseVocab(pos[0] === '-' ? stdin() : fs.readFileSync(pos[0]!, 'utf8'));
      } catch (e) {
        return { code: 1, text: `kriya-one: ${(e as Error).message}` };
      }
      if (!terms.length) return { code: 1, text: 'kriya-one: no words in it (lines: WORD or WORD: SOUNDS LIKE, …; or JSON)' };
      const r = await call('POST', '/cli/vocab', { terms, replace: on.has('replace') });
      if (r.status !== 200) return fail(r);
      const b = r.body;
      const count = (b.terms ?? []).length;
      if (on.has('json')) return { code: 0, text: JSON.stringify(b, null, 2) };
      if (b.replaced) return { code: 0, text: `Replaced the vocabulary: ${words(count)}.` };
      const how = [b.added ? `${b.added} new` : '', b.updated ? `${b.updated} updated` : ''].filter(Boolean).join(', ');
      return { code: 0, text: `Imported ${words(b.imported)}${how ? ` (${how})` : ''}: the vocabulary has ${words(count)}.` };
    }
    throw new Usage(`kriya-one vocab list|import (not ${sub})`);
  }
  if (what === 'network') {
    const { opts, on, pos } = parse([sub, ...rest].filter((x): x is string => x !== undefined), ['--host-ports'], ['--json']);
    if (pos.length) throw new Usage(`kriya-one config --host-ports none|all|LIST (e.g. 22,11434,8000-8010) (not ${pos[0]})`);
    const r = opts['host-ports'] !== undefined ? await call('POST', '/api/one/network', { hostPorts: opts['host-ports'] }) : await call('GET', '/api/one/network');
    if (r.status !== 200) return fail(r);
    const code = r.body.restart ? RESTART : 0;
    if (on.has('json')) return { code, text: JSON.stringify(r.body, null, 2) };
    const lines = [`This machine's ports the assistant may reach: ${r.body.hostPorts}${r.body.mode === 'host' ? ' (host network: all of them, as any program)' : ''}`];
    if (r.body.restart) lines.push('Kriya One must restart to apply it.');
    return { code, text: lines.join('\n') };
  }
  if (what === 'brand') {
    const { opts, on, pos } = parse([sub, ...rest].filter((x): x is string => x !== undefined), ['--assistant-name', '--org', '--logo'], ['--no-logo', '--json']);
    if (pos.length) throw new Usage(`kriya-one brand [--assistant-name NAME] [--org BUSINESS] [--logo FILE|-] [--no-logo] (not ${pos[0]})`);
    if (opts.logo !== undefined && on.has('no-logo')) throw new Usage('--logo or --no-logo, not both');
    let r: { status: number; body: any } | null = null;
    // --assistant-name: --name is the kriya-one command's own (which Kriya One).
    const name = opts['assistant-name'];
    if (name !== undefined || opts.org !== undefined) {
      r = await call('POST', '/cli/brand', { ...(name !== undefined ? { name } : {}), ...(opts.org !== undefined ? { org: opts.org } : {}) });
      if (r.status !== 200) return fail(r);
    }
    if (opts.logo !== undefined) {
      let data: Buffer;
      try {
        data = opts.logo === '-' ? bytes() : fs.readFileSync(opts.logo);
      } catch (e) {
        return { code: 1, text: `kriya-one: ${(e as Error).message}` };
      }
      r = await call('POST', '/cli/logo', { type: imageType(data), data: data.toString('base64') });
      if (r.status !== 200) return fail(r);
    }
    if (on.has('no-logo')) {
      r = await call('DELETE', '/cli/logo');
      if (r.status !== 200) return fail(r);
    }
    if (!r) {
      r = await call('GET', '/cli/brand');
      if (r.status !== 200) return fail(r);
    }
    return { code: 0, text: on.has('json') ? JSON.stringify(r.body, null, 2) : brandText(r.body) };
  }
  if (what === 'join-code') {
    const { opts, on, pos } = parse([sub, ...rest].filter((x): x is string => x !== undefined), ['--label', '--url'], ['--json']);
    if (pos.length) throw new Usage(`kriya-one join-code [--label TEXT] [--url ADDRESS] (not ${pos[0]})`);
    const r = await call('POST', '/cli/join-code', { ...(opts.label !== undefined ? { label: opts.label } : {}), ...(opts.url !== undefined ? { base: opts.url } : {}) });
    if (r.status !== 201 && r.status !== 200) return fail(r);
    return { code: 0, text: on.has('json') ? JSON.stringify(r.body, null, 2) : joinText(r.body) };
  }
  throw new Usage('onecli-run.ts services … | voice … | vocab … | network … | brand … | join-code …');
}

export type Term = { term: string; sounds: string[] };
const words = (n: number) => `${n} word${n === 1 ? '' : 's'}`;
const variants = (v: unknown): string[] => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x ?? '').trim()).filter(Boolean);

/**
 * A vocabulary file: JSON (a list of {term, sounds} — sounds_like too —, or {terms: […]} as `vocab list --json` and
 * .one/vocab.json have it), else lines `WORD` or `WORD: SOUNDS LIKE, SOUNDS LIKE` (# comments, blank lines skipped):
 * what `vocab list` prints. The server checks the words as Settings does.
 */
export function parseVocab(text: string): Term[] {
  const s = text.replace(/^﻿/, '').trim();
  if (s.startsWith('[') || s.startsWith('{')) {
    let j: any;
    try {
      j = JSON.parse(s);
    } catch (e) {
      throw new Error(`it starts like JSON but isn't: ${(e as Error).message}`);
    }
    const list = Array.isArray(j) ? j : j?.terms;
    if (!Array.isArray(list)) throw new Error('JSON: a list of {"term": …, "sounds": […]}, or {"terms": [ … ]}');
    return list.map((t: any) => ({ term: String(t?.term ?? '').trim(), sounds: variants(t?.sounds ?? t?.sounds_like) }));
  }
  const out: Term[] = [];
  for (const raw of s.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf(':');
    out.push(at < 0 ? { term: line, sounds: [] } : { term: line.slice(0, at).trim(), sounds: variants(line.slice(at + 1)) });
  }
  return out;
}

export function vocabText(terms: Term[]): string {
  if (!terms.length) return 'No words yet: kriya-one vocab import FILE (lines: WORD or WORD: SOUNDS LIKE, …)';
  return terms.map((t) => (t.sounds.length ? `${t.term}: ${t.sounds.join(', ')}` : t.term)).join('\n');
}

/** The logo's type by its first bytes (the server checks it again, and cleans an SVG). */
export function imageType(b: Buffer): string {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (/^\s*(?:<\?xml|<!--|<svg|<!DOCTYPE svg)/i.test(b.subarray(0, 256).toString('utf8').replace(/^﻿/, ''))) return 'image/svg+xml';
  return 'application/octet-stream';
}

export function brandText(b: { name: string | null; org: string | null; logo: string | null; displayName: string | null; accent: string | null }): string {
  const badge = [b.displayName, b.accent].filter(Boolean).join(', ');
  return [`Name: ${b.name || 'none yet (--assistant-name NAME)'}`, `Business name: ${b.org || 'none'}`, `Logo: ${b.logo || 'none'}`, `Badge on this machine: ${badge || 'none'} (kriya-one config --display-name / --accent)`].join('\n');
}

export function joinText(b: { code: string; expiresAt: string; label?: string; sh: string; ps: string; npx: string; join: string; instance?: { note: string } }): string {
  const until = b.expiresAt.replace('T', ' ').replace(/:\d\d(\.\d+)?Z$/, ' UTC');
  return [
    `Join code: ${b.code} (${b.label ? `for "${b.label}", ` : ''}once, until ${until})`,
    'On the machine to join, one of:',
    `  Linux or macOS:       ${b.sh}`,
    `  Windows (PowerShell): ${b.ps}`,
    `  With Node.js:         ${b.npx}`,
    `  Kriya Host there:     ${b.join}`,
    ...(b.instance ? [b.instance.note] : []),
  ].join('\n');
}

// As a program (not when the tests import it).
if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  const at = sockPath();
  const call: Call = (method, p, body) => request(method, p, body, at);
  try {
    const out = await run(process.argv.slice(2), call);
    if (out.text) (out.code === 1 ? console.error : console.log)(out.text);
    process.exitCode = out.code;
  } catch (e) {
    if (e instanceof Usage) {
      console.error(`kriya-one: ${e.message}`);
      process.exitCode = 2;
    } else {
      const code = (e as NodeJS.ErrnoException).code;
      console.error(code === 'ENOENT' || code === 'ECONNREFUSED' ? `kriya-one: Kriya One's server isn't answering on ${at} (is it still starting? kriya-one status)` : `kriya-one: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  }
}
