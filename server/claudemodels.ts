// CLAUDE-MODELS1: the Claude models Kriya offers are the ones Claude Code itself offers, asked at run time. No list of
// models is kept in Kriya: a model Anthropic releases shows as soon as the installed Claude Code offers it.
//
// The source: `claude -p --input-format stream-json` answers an `initialize` control request (what the Agent SDK's
// supportedModels() sends) with the list of its /model picker for this account: aliases, the id each one means now, names. No
// model turn, no tokens, about half a second. Hooks are off for the ask; the user's settings count (availableModels).
//
// Asked at start, every 15 minutes, after a sign-in or an install (engineregistry.ts), and when a menu opens; an
// answer is kept for a minute, as `agy models` is (enginelogin.ts). A failed ask keeps the last good list; before any,
// the bare aliases, which Claude Code resolves to its newest models itself.

export type ClaudeModel = {
  /** What /model calls it: opus, sonnet, …, or a full id. */
  alias: string;
  /** The model it means now (the alias itself when Claude Code didn't say). */
  id: string;
  label: string;
  note?: string;
  /** An earlier model: under "Older models" in the menus. */
  older?: boolean;
};

const FALLBACK: ClaudeModel[] = ['opus', 'sonnet', 'haiku'].map((a) => ({ alias: a, id: a, label: a[0]!.toUpperCase() + a.slice(1), note: 'the latest' }));

const TTL = Number(process.env.KRIYA_CLAUDE_MODELS_TTL_MS) || 60_000; // the env: tests
const ASK_MS = 15_000;
/** How long a page waits for an answer. */
const SOON_MS = 2500;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}(\[1m\])?$/;
const VERSIONED = /^([A-Z][\w-]*(?: [A-Z][\w-]*)* \d+(?:\.\d+)?)(?: · |$)/;
const text = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/** The models in the answer to `initialize` ([]: none there). */
export function parseClaudeModels(out: string): ClaudeModel[] {
  for (const line of out.split('\n')) {
    if (!line.includes('"control_response"')) continue;
    let models: unknown;
    try {
      models = JSON.parse(line)?.response?.response?.models;
    } catch {
      continue;
    }
    if (!Array.isArray(models)) continue;
    const list: ClaudeModel[] = [];
    for (const m of models.slice(0, 60)) {
      const alias = text(m?.value, 120);
      // "default" is the CLI's own choice; Kriya has its own default (config.ts defaultClaudeModel).
      if (!ID.test(alias) || alias === 'default' || list.some((x) => x.alias === alias)) continue;
      const resolved = text(m.resolvedModel, 120);
      const name = text(m.displayName, 60);
      const about = text(m.description, 200);
      // An older Claude Code names the version only in the description ("Opus 5.5 · Most capable").
      const v = VERSIONED.exec(about)?.[1];
      const note = v ? about.slice(v.length).replace(/^ · /, '') : about;
      list.push({ alias, id: ID.test(resolved) ? resolved : alias, label: (/\d/.test(name) ? name : v) || name || alias, ...(note ? { note } : {}), ...(m.overflow === true ? { older: true } : {}) });
    }
    return list;
  }
  return [];
}

let good: ClaudeModel[] | null = null;
let at = 0;
let asking: Promise<void> | null = null;
let soon: Promise<void> | null = null;

async function ask() {
  const [{ runCli }, { config }] = await Promise.all([import('./enginelogin.ts'), import('./config.ts')]);
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'user', '--settings', '{"disableAllHooks":true}'];
  const r = await runCli(config.claudeBin, args, ASK_MS, undefined, `${JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })}\n`);
  const list = parseClaudeModels(r.out);
  if (list.length) good = list;
  else console.error(`claude models: Claude Code gave no model list (exit ${r.code}): ${good ? 'the last list stays' : 'only its aliases are offered'}`);
}

/** The last list (the state view must not wait for the CLI). */
export const claudeKnownModels = (): ClaudeModel[] => good ?? FALLBACK;
/** Did Claude Code answer (false: only the aliases are known)? */
export const claudeModelsLive = () => !!good;

/** The models Claude Code offers now (fresh: ask again, else the answer of the last minute). */
export async function claudeModels(fresh = false): Promise<ClaudeModel[]> {
  if (fresh || !at || Date.now() - at > TTL) {
    if (!asking) {
      asking = ask()
        .catch((e) => console.error(`claude models: ${(e as Error).message}`))
        .finally(() => ((at = Date.now()), (asking = null)));
      soon = Promise.race([asking, new Promise<void>((ok) => setTimeout(ok, SOON_MS).unref())]);
    }
    await asking;
  }
  return claudeKnownModels();
}

/** For a page's view: the list asked again when it is old, but a CLI that hangs doesn't hold the page up. */
export async function claudeModelsSoon(): Promise<void> {
  void claudeModels();
  await soon;
}
