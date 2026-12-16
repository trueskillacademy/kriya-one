import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { config } from './config.ts';
import { enqueue } from './inbox.ts';
import { oneSetting, oneSettings, type SettingResult } from './onesettingsreg.ts';
import * as svc from './oneservices.ts';

// The settings Kriya changes itself (item 8), behind the verbs in verbs.ts (master only, Kriya One only):
// settings_list / settings_change over every setting registered in onesettingsreg.ts (this workstream's and the
// others'), restart_kriya, and the services ones (service_add / list / test / remove / set). A change whose approval is
// 'ask' waits for the user's approval card (canvas.requestApproval) and applies by itself the moment they approve; the
// agent calls the verb again with the approval_id for the result (the vocab_suggest / playbook_save pattern). What waits
// is kept in .one/pending-changes.json (the server's own file, which the sessions can't read or plant), and the agent
// never sees a token: a service that wants one is added by the user in Settings.

type Deps = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void; restart?: (why: string) => void; canRestart?: () => boolean };
type Action =
  | { kind: 'setting'; key: string; value: unknown }
  | { kind: 'add'; input: svc.Input; found: ReturnType<typeof svc.foundOf>; typed: string }
  | { kind: 'remove'; id: string }
  | { kind: 'restart'; reason: string };
type Pending = { approval: string; action: Action; at: string; done?: Result };
type Result = Record<string, unknown> & { ok: boolean };

export class SettingsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const FILE = 'pending-changes.json';
let deps: Deps | null = null;
/** Without init (tests in process): the one.ts files are read lazily. */
const d = async (): Promise<Deps> => {
  if (deps) return deps;
  const one = await import('./one.ts');
  return { read: one.readOwn, write: one.writeOwn, restart: one.restartSelf, canRestart: one.canRestart };
};
export const init = (x: Deps) => void (deps = x);

const oneOnly = () => {
  if (config.mode !== 'one') throw new SettingsError('this is Kriya One’s; this assistant is not running as Kriya One', 409);
};
const readPending = async () => (await d()).read<Pending[]>(FILE) ?? [];
const writePending = async (l: Pending[]) => (await d()).write(FILE, l.slice(-100));

/** A value for people (a short JSON; never a token: values never carry one). */
const fmt = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s === undefined ? '(none)' : s.length > 200 ? `${s.slice(0, 200)}…` : s;
};
/** Defensive: a value that slipped a token in shows hasToken instead. */
function scrub(v: unknown): unknown {
  if (!v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(scrub);
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => (/^(token|secret|password|apiKey|api_key)$/i.test(k) ? ['hasToken', !!x] : [k, scrub(x)])));
}

// ---------------------------------------------------------------- settings_list / settings_change

export async function list(category?: string) {
  oneOnly();
  const out = [];
  for (const s of oneSettings()) {
    if (category && s.category !== category) continue;
    let value: unknown;
    try {
      value = await s.get();
    } catch (e) {
      value = { error: (e as Error).message };
    }
    // A setting of something that is gone (a removed service) reads undefined.
    if (value === undefined) continue;
    out.push({ key: s.key, category: s.category, title: s.title, shape: s.shape, approval: s.approval, value: scrub(value), ...(s.set ? {} : { readOnly: true }) });
  }
  return { settings: out };
}

async function applySetting(key: string, value: unknown): Promise<Result> {
  const s = oneSetting(key);
  if (!s?.set) return { ok: false, applied: false, error: `no setting ${key} to change` };
  try {
    const r: SettingResult = (await s.set(value)) ?? {};
    return { ok: true, applied: true, key, value: scrub(await s.get()), ...(r.restart ? { restart: true, note: `${r.note ? `${r.note}. ` : ''}It needs a restart of Kriya One: tell the user, and ask before calling restart_kriya.` } : r.note ? { note: r.note } : {}) };
  } catch (e) {
    return { ok: false, applied: false, key, error: (e as Error).message };
  }
}

/** The approval for an action, kept until the user decides; it applies when they approve. */
async function ask(action: Action, title: string, details: string, outward?: { action: string; target?: string }) {
  const r = canvas.requestApproval({ title, details, ...(outward ? { outward } : {}) });
  await writePending([...(await readPending()), { approval: r.approval_id, action, at: new Date().toISOString() }]);
  return { ok: true, approval_id: r.approval_id, status: 'pending', note: 'Nothing changes until the user approves; it applies by itself when they do. Tell the user what you asked for and end your turn; when the approval arrives, call this verb again with the same arguments and approval_id for the result.' };
}

async function run(a: Action): Promise<Result> {
  if (a.kind === 'setting') return applySetting(a.key, a.value);
  if (a.kind === 'add') return addNow(a.input, a.found);
  if (a.kind === 'remove') {
    try {
      const e = svc.remove(a.id);
      return { ok: true, removed: e.id, restart: false };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
  const x = await d();
  if (!x.canRestart?.()) return { ok: false, error: 'only an installed Kriya One restarts itself (its service manager brings it back)' };
  x.restart?.(`because the user approved it: ${a.reason}`);
  return { ok: true, restarting: true };
}

/** An approval was decided: apply what waited on it (approved), or record the decision. */
export async function onDecided(approval: { id: string; status: string }) {
  if (approval.status === 'pending' || config.mode !== 'one') return;
  const l = await readPending();
  const p = l.find((x) => x.approval === approval.id && !x.done);
  if (!p) return;
  p.done = approval.status === 'approved' ? await run(p.action) : { ok: false, applied: false, status: approval.status };
  await writePending(l);
  if (approval.status === 'approved' && p.action.kind !== 'restart') enqueue('settings', `Applied after approval ${approval.id}: ${resultLine(p)}`);
}
const resultLine = (p: Pending) => {
  const r = p.done!;
  const what = p.action.kind === 'setting' ? `${p.action.key} = ${fmt(p.action.value)}` : p.action.kind === 'add' ? `added the service at ${p.action.typed}` : p.action.kind === 'remove' ? `removed the service ${p.action.id}` : 'restart';
  return r.ok ? `${what}${r.restart ? ' (needs a restart: ask the user before restart_kriya)' : ''}` : `${what} failed: ${r.error ?? r.status}`;
};
bus.on('event', (e: any) => {
  if (e?.type === 'approval' && e.approval?.status !== 'pending') void onDecided(e.approval).catch((err) => console.error(`settings: applying approval ${e.approval?.id}: ${(err as Error).message}`));
});

/** The second call, with the approval_id: the result, once applied (or apply it now, if the event was missed). */
async function followUp(approvalId: string, same: (a: Action) => boolean): Promise<Result> {
  const l = await readPending();
  const p = l.find((x) => x.approval === approvalId);
  if (!p) throw new SettingsError(`no change waits on approval ${approvalId}`, 404);
  if (!same(p.action)) throw new SettingsError(`approval ${approvalId} is for another change`, 409);
  if (p.done) return p.done;
  const a = canvas.getApproval(approvalId);
  if (a.status === 'pending') return { ok: false, status: 'pending', note: 'the user has not decided yet: end your turn' };
  await onDecided(a);
  return (await readPending()).find((x) => x.approval === approvalId)?.done ?? { ok: false, status: a.status };
}

export async function change(a: { key: string; value?: unknown; reason?: string; approval_id?: string }) {
  oneOnly();
  const s = oneSetting(a.key);
  if (!s) throw new SettingsError(`no setting ${a.key}: settings_list shows them`, 404);
  if (!s.set) throw new SettingsError(`${a.key} is read-only`);
  if (a.approval_id) return followUp(a.approval_id, (x) => x.kind === 'setting' && x.key === a.key);
  if ((await s.get()) === undefined) throw new SettingsError(`${a.key} is gone`, 404);
  if (s.approval === 'none') return applySetting(a.key, a.value);
  const old = await s.get();
  // A setting that says what the card shows (and refuses a value before any card: GX2's repos).
  let pv: { title?: string; details: string } | null = null;
  if (s.preview) {
    try {
      pv = await s.preview(a.value);
    } catch (e) {
      throw new SettingsError((e as Error).message, (e as { status?: number }).status ?? 400);
    }
  }
  return ask({ kind: 'setting', key: a.key, value: a.value }, pv?.title ?? `Change ${s.title.length > 80 ? `${s.title.slice(0, 80)}…` : s.title}`, [pv?.details ?? `${a.key}: ${fmt(scrub(old))} → ${fmt(scrub(a.value))}`, a.reason ? `Why: ${a.reason}` : ''].filter(Boolean).join('\n'));
}

export async function restartKriya(a: { reason: string; approval_id?: string }) {
  oneOnly();
  if (a.approval_id) return followUp(a.approval_id, (x) => x.kind === 'restart');
  if (!(await d()).canRestart?.()) throw new SettingsError('only an installed Kriya One restarts itself: ask the user to restart it', 409);
  return ask({ kind: 'restart', reason: a.reason }, 'Restart Kriya One', `The assistant asks to restart Kriya One (about a minute without it). Why: ${a.reason}`);
}

// ---------------------------------------------------------------- services

const summary = (p: svc.Probe) => ({
  ok: p.ok,
  url: p.url,
  kind: p.kind,
  guessed: p.guessed,
  reachable: p.reachable,
  ms: p.ms,
  ...(p.api ? { api: p.api, engineReady: p.engineReady } : {}),
  ...(p.models ? { models: p.models.slice(0, 50) } : {}),
  ...(p.model ? { model: p.model } : {}),
  ...(p.context ? { context: p.context } : {}),
  ...(p.voices ? { voices: p.voices.slice(0, 100) } : {}),
  ...(p.voice ? { defaultVoice: p.voice } : {}),
  ...(p.dims ? { dims: p.dims } : {}),
  ...(p.protocol ? { protocol: p.protocol } : {}),
  ...(p.languages?.length ? { languages: p.languages.slice(0, 50) } : {}),
  ...(p.needsToken ? { needsToken: true } : {}),
  ...(p.error ? { error: p.error } : {}),
  notes: p.notes,
});
const voiceNote = (e: svc.Entry, p?: svc.Probe) => (e.kind === 'tts' ? ` Offer the user a voice${p?.voices?.length ? ` (${p.voices.slice(0, 8).join(', ')}${p.voices.length > 8 ? ', …' : ''})` : ''}: service_set({id: "${e.id}", voice}).` : '');

function addNow(input: svc.Input, found: ReturnType<typeof svc.foundOf>): Result {
  try {
    const e = svc.upsert(input, 'agent', found);
    const restart = svc.restartNeeded();
    return { ok: true, added: true, service: svc.entryView(e), ...(restart ? { restart: true, note: 'Kriya One must restart to let this address through its firewall: tell the user, and ask before calling restart_kriya.' } : {}) };
  } catch (e) {
    return { ok: false, added: false, error: (e as Error).message };
  }
}

export async function serviceAdd(a: { url: string; kind?: string; label?: string; model?: string; voice?: string; protocol?: string; language?: string; health_path?: string; make_default?: boolean; approval_id?: string }) {
  oneOnly();
  let addr: { typed: string; url: string };
  try {
    addr = svc.normalizeUrl(a.url);
  } catch (e) {
    throw new SettingsError((e as Error).message);
  }
  if (a.approval_id) return followUp(a.approval_id, (x) => x.kind === 'add' && svc.normalizeUrl(x.typed).url === addr.url);
  let p: svc.Probe;
  try {
    p = await svc.probe(addr.typed, a.kind || undefined, undefined, a.model, a.protocol, a.language, a.health_path);
  } catch (e) {
    throw new SettingsError((e as Error).message);
  }
  // This machine's port, closed by the container's firewall as it started: it can't be checked before a restart, so it
  // is added on the user's approval with the kind the assistant names; restart_kriya then opens it (Test checks it after).
  if (!p.reachable && p.firewalled && !a.kind) return { ok: false, added: false, probe: summary(p), note: `Kriya One's firewall closes ${addr.typed} until it restarts, so it can't be checked yet. Call service_add again with its kind (${svc.KINDS.join(', ')}); the user approves, then restart_kriya opens it and service_test checks it.` };
  if (!p.reachable && !p.firewalled) return { ok: false, added: false, probe: summary(p), note: `Nothing answers at ${addr.typed} from here: check the address and that the server runs (and that no firewall closes it).` };
  if (p.needsToken) return { ok: false, added: false, probe: summary(p), note: `It wants a token. You never take tokens: tell the user to add it in Settings → Models & services, with its token.` };
  const kind = p.kind ?? 'other';
  if (a.voice && kind === 'tts' && p.voices?.length && !p.voices.includes(a.voice)) throw new SettingsError(`it has no voice “${a.voice}”: it has ${p.voices.slice(0, 20).join(', ')}`);
  const input: svc.Input = { url: addr.typed, kind, ...(a.label ? { label: a.label } : {}), ...(a.model ? { model: a.model } : {}), ...(a.voice ? { voice: a.voice } : {}), ...(a.protocol ? { protocol: a.protocol } : {}), ...(a.language ? { language: a.language } : {}), ...(a.health_path ? { health_path: a.health_path } : {}), ...(a.make_default ? { default: true } : {}) };
  const found = svc.foundOf(p);
  const extra = { probe: summary(p) };
  // The user typed this very address in Settings lately: no second ask.
  if (svc.typedLately(addr.typed)) {
    const r = addNow(input, found);
    return { ...r, ...extra, ...(r.ok ? { note: `Added (the user typed this address in Settings).${voiceNote(svc.get((r.service as { id: string }).id)!, p)}` } : {}) };
  }
  const sends = kind === 'asr' ? 'your speech recordings' : kind === 'tts' ? 'the text it speaks' : kind === 'llm' ? 'prompts and files of the work it is given' : kind === 'embedding' ? 'text to index' : kind === 'image' ? 'image prompts' : 'requests';
  const details = [`Kriya will use ${addr.typed} as a ${svc.LABELS[kind]} service and send it ${sends}.`, p.firewalled ? `Not checked yet: Kriya One's firewall closes this machine's port until it restarts (approving lets it through after the restart).` : `What answered: ${p.notes.join('; ') || 'it is reachable'}.`, p.api === 'openai' ? `It speaks only the OpenAI API: it can't run Claude Code (${svc.NEEDS_ANTHROPIC}).` : ''].filter(Boolean).join('\n');
  const r = await ask({ kind: 'add', input, found, typed: addr.typed }, `Add the ${svc.LABELS[kind]} service at ${addr.typed}`, details, { action: 'service.add', target: addr.typed });
  return { ...r, ...extra };
}

export function serviceList() {
  oneOnly();
  return { services: svc.view(), kinds: svc.KINDS };
}

export async function serviceTest(a: { id: string }) {
  oneOnly();
  try {
    const p = await svc.test(a.id);
    return { probe: summary(p), service: svc.entryView(svc.get(a.id)!) };
  } catch (e) {
    throw new SettingsError((e as Error).message, (e as { status?: number }).status ?? 400);
  }
}

export async function serviceRemove(a: { id: string; approval_id?: string }) {
  oneOnly();
  const e = svc.get(a.id);
  if (a.approval_id) return followUp(a.approval_id, (x) => x.kind === 'remove' && x.id === a.id);
  if (!e) throw new SettingsError(`no service ${a.id}`, 404);
  return ask({ kind: 'remove', id: e.id }, `Remove the ${svc.LABELS[e.kind]} service “${e.label}”`, `${e.typed} is removed from Kriya’s services${e.default ? ` (it is the default ${svc.LABELS[e.kind]}; the next one of its kind takes over)` : ''}.`);
}

/** voice, model, language, default apply at once; enabled waits for the user's approval (settings_change on services.<id>.enabled). */
export async function serviceSet(a: { id: string; voice?: string; model?: string; language?: string; default?: boolean; enabled?: boolean; approval_id?: string }) {
  oneOnly();
  const e = svc.get(a.id);
  if (!e) throw new SettingsError(`no service ${a.id}`, 404);
  const out: Record<string, unknown> = {};
  if (a.voice !== undefined) {
    if (e.kind !== 'tts') throw new SettingsError(`${e.label} is not a text-to-speech service`);
    const vs = await svc.voices(e.id).catch(() => null);
    if (a.voice && vs?.ok && vs.voices.length && !vs.voices.some((v) => v.id === a.voice)) throw new SettingsError(`it has no voice “${a.voice}”: it has ${vs.voices.slice(0, 20).map((v) => v.id).join(', ')}`);
    out.voice = await applySetting(`services.${e.id}.voice`, a.voice);
  }
  if (a.model !== undefined) out.model = await applySetting(`services.${e.id}.model`, a.model);
  if (a.language !== undefined) {
    if (e.kind !== 'asr' && e.kind !== 'tts') throw new SettingsError(`${e.label} is not a speech service`);
    out.language = await applySetting(`services.${e.id}.language`, a.language);
  }
  if (a.default === true) out.default = await applySetting(`services.${e.id}.default`, true);
  if (a.enabled !== undefined) out.enabled = await change({ key: `services.${e.id}.enabled`, value: a.enabled, reason: a.enabled ? 'turn it on' : 'turn it off', ...(a.approval_id ? { approval_id: a.approval_id } : {}) });
  if (!Object.keys(out).length) throw new SettingsError('give voice, model, language, default or enabled');
  return { ok: Object.values(out).every((r) => (r as Result).ok), ...out, service: svc.entryView(svc.get(e.id)!) };
}
