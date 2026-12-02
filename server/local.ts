import path from 'node:path';
import type { SessionView } from './bus.ts';
import { localEnv, NO_LLM, seedScript } from './localproto.ts';
import { byId, service } from './services.ts';
import { Session, type SessionSpec } from './session.ts';

// The `local` harness (docs/HARNESSES.md): the Claude Code adapter (session.ts) as it is, started on the agent's llm
// service (Settings → Services) instead of the Claude plan. Its Claude Code home is its own (no login in it).

/** An llm service of this agent: the one named (a local agent's own, item 46), else the default one; or null. */
export function localLlm(serviceId?: string) {
  const s = (serviceId && byId(serviceId)) || service('llm');
  return s?.kind === 'llm' ? { id: s.id, url: s.url, model: s.model ?? s.models?.[0] ?? '', ...(s.token ? { token: s.token } : {}) } : null;
}

export class LocalSession extends Session {
  override readonly harness = 'local' as const;
  /** The llm service it runs on; empty = the default one. */
  readonly service: string;

  constructor(name: string, service = '') {
    super(name);
    this.service = service;
  }

  protected override get configDir() {
    return path.join(this.dir, 'claude-local');
  }

  protected override harnessEnv(spec: SessionSpec) {
    const llm = localLlm(this.service);
    if (!llm) throw new Error(NO_LLM);
    const model = spec.model || llm.model;
    if (!model) throw new Error(`${NO_LLM} (the llm service names no model)`);
    return localEnv({ url: llm.url, model, ...(llm.token ? { token: llm.token } : {}) }, this.configDir);
  }

  private cwd = '';
  protected override startPrefix() {
    return seedScript(this.configDir, this.cwd);
  }

  override async ensure(spec: SessionSpec) {
    this.cwd = path.resolve(spec.cwd);
    return super.ensure(spec);
  }

  /** Cost and plan limits are the Claude plan's: unknown here. The status line's context % assumes 200k: unknown too. */
  override async view(): Promise<SessionView> {
    return { ...(await super.view()), contextPct: null, costUsd: null, rateLimits: null };
  }
}
