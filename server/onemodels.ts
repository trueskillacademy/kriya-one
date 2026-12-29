import type http from 'node:http';
import { config } from './config.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import * as svc from './oneservices.ts';

// Kriya One's local models (item 1, docs/kriya-one/SERVICES.md): what the llm services of the registry
// (oneservices.ts) are used for, in $UPA_HOME/.one/models.json —
//   workerDefault  'claude': the master may run a worker on a local model when it asks (spawn_worker({harness:
//                  'local'})); 'local': every worker runs there unless the master names another harness
//   workerService  which llm service those workers use (null: the default llm service)
//   master         the main agent on a local model ({service, model}; one.ts's engine "Local model" sets it, and
//                  config.ts reads the engine from one.json at start, so this is a copy for the view)
// Claude Code takes one base URL and one credential per process: a session is on the Claude sign-in or on a local
// endpoint, never both, and its subagents can't switch provider. Kriya's answer is per session: the master on Claude,
// a worker on `local` (or the master itself on `local`).

export type Models = { workerDefault: 'claude' | 'local'; workerService: string | null; master: null | { service: string; model: string } };
type Deps = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
const FILE = 'models.json';
const DEFAULTS: Models = { workerDefault: 'claude', workerService: null, master: null };

export class ModelsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

let deps: Deps | null = null;
let m: Models = { ...DEFAULTS };

export function init(x: Deps) {
  deps = x;
  const saved = x.read<Partial<Models>>(FILE);
  m = {
    workerDefault: saved?.workerDefault === 'local' ? 'local' : 'claude',
    workerService: typeof saved?.workerService === 'string' && saved.workerService ? saved.workerService : null,
    master: saved?.master && typeof saved.master.service === 'string' ? { service: saved.master.service, model: String(saved.master.model ?? '') } : null,
  };
  x.write(FILE, m);
}
const save = () => deps?.write(FILE, m);

export const get = (): Models => m;

/** The llm service local workers use: the chosen one while it can run Claude Code, else the default one that can. */
export function workerService(): svc.Entry | null {
  const ready = svc.anthropicLlms();
  return ready.find((s) => s.id === m.workerService) ?? ready.find((s) => s.default) ?? ready[0] ?? null;
}

/** A worker's harness when the master names none (Kriya One): 'local' when the user chose "all workers", else null (the master's). */
export function workerHarness(): 'local' | null {
  return config.mode === 'one' && deps && m.workerDefault === 'local' && workerService() ? 'local' : null;
}

/** "Use it for": workers when asked | all workers by default (the main agent is the Engine, one.ts). */
export function set(b: { workerDefault?: unknown; workerService?: unknown }) {
  const wd = b.workerDefault === undefined ? m.workerDefault : b.workerDefault;
  if (wd !== 'claude' && wd !== 'local') throw new ModelsError('workerDefault is claude or local');
  let ws = b.workerService === undefined ? m.workerService : b.workerService === null || b.workerService === '' ? null : String(b.workerService);
  if (ws) {
    const e = svc.get(ws);
    if (!e) throw new ModelsError(`no service ${ws}`, 404);
    if (e.kind !== 'llm') throw new ModelsError(`${e.label} is not a language model (llm) service`);
    if (e.api !== 'anthropic') throw new ModelsError(`${e.label} ${svc.NEEDS_ANTHROPIC}`);
  }
  if (wd === 'local') {
    const ready = svc.anthropicLlms();
    if (!ready.length) throw new ModelsError(`no local model can run workers yet: add an llm service in Settings → Models & services (it ${svc.NEEDS_ANTHROPIC})`, 409);
    ws ??= (ready.find((s) => s.default) ?? ready[0]!).id;
  }
  m = { ...m, workerDefault: wd, workerService: ws };
  save();
  return m;
}

/** one.ts setEngine: the main agent on a local model, or not. */
export function setMaster(x: Models['master']) {
  m = { ...m, master: x };
  save();
}

export const view = () => {
  const w = workerService();
  return { ...m, effectiveWorker: w ? { id: w.id, label: w.label, model: w.model ?? w.models?.[0] ?? '' } : null, harness: workerHarness() ?? null };
};

registerOneSetting({
  key: 'models.workerDefault',
  category: 'models',
  title: 'What workers run on by default',
  shape: '"claude" | "local" | { use: "local", service: "<llm service id>" }',
  approval: 'ask',
  get: () => (deps ? { use: m.workerDefault, service: m.workerService } : undefined),
  set: (v) => {
    const o = typeof v === 'string' ? { workerDefault: v } : v && typeof v === 'object' ? { workerDefault: (v as any).use ?? (v as any).workerDefault, workerService: (v as any).service ?? (v as any).workerService } : null;
    if (!o) throw new ModelsError('the value is "claude", "local" or { use, service }');
    set(o);
    return { note: m.workerDefault === 'local' ? `workers now run on ${workerService()?.label ?? 'the local model'} unless you pass harness` : 'workers run on your own engine again' };
  },
});

// ---------------------------------------------------------------- the master's CLAUDE.md

/** Kriya One: the lines about local models and the services Kriya manages itself (master.ts). */
export function localModelsSection(): string {
  if (config.mode !== 'one') return '';
  const w = deps ? workerService() : null;
  const local = w
    ? `A local model is available: ${w.label} (${w.model ?? w.models?.[0] ?? 'its default model'}). For bounded, well-specified jobs you may
run a worker on it: \`spawn_worker({…, harness: "local"})\`; it is slower and weaker at planning than Claude, and its context is
shorter, so give it a narrow task and check its work.${m.workerDefault === 'local' ? ` The user chose to run every worker on it by default:
pass \`harness: "claude"\` for a worker that needs Claude.` : ''} Subagents inside one session can't switch provider.
`
    : '';
  return `
## Models and services (Kriya One)

${local}The user names a service address (speech, a local model, embeddings, images): \`service_add({url})\`, reference/services.md.
Your settings: \`settings_list\`, \`settings_change({key, value, reason})\`. Ask before \`restart_kriya\`; never restart on your own.
`;
}

/** Services and settings in full (reference/services.md). */
export function servicesReference(): string {
  if (config.mode !== 'one') return '';
  return `## Models and services in detail

Kriya manages its own services (speech, local models, embeddings, image generation). When the user names a service
address ("the TTS runs at 10.0.0.20:8178"), \`service_add({url, kind?})\`, report what the probe found and offer a
voice (\`service_set({id, voice})\`); \`service_list\`, \`service_test\`, \`service_remove\`. You never see a service's token:
the user adds it in Settings → Models & services. Your settings: \`settings_list\`, \`settings_change({key, value,
reason})\` (some wait for the user's approval). When a result says a restart is needed, tell the user and ask before
calling \`restart_kriya\`.
`;
}

// ---------------------------------------------------------------- the panel

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  try {
    if (p === '/api/one/models' && method === 'GET') return ctx.json(res, 200, view()), true;
    if (p === '/api/one/models' && method === 'POST') return set(await ctx.readJson(req)), ctx.json(res, 200, view()), true;
    return false;
  } catch (e) {
    if (e instanceof ModelsError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}
