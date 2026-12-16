import { HARNESS_PINS } from './harnesspins.ts';
import type { Endpoint } from './hosts/opencodehost.ts';
import { byId, ofKind } from './services.ts';

// EN1, joined machines: spawn_host_worker's `engine` (harness × model endpoint) resolved to what Kriya Host passes to
// the harness. Kriya One's engine registry (Settings → Assistant → Engines, feat/0411-en1-engines) replaces this with
// its own resolver (onehosts.ts setEngineResolver); until it does, an engine is named `<harness>:<llm service id>`
// (or `<harness>` alone for the harness's own account), its model endpoint being that llm service (Models & services →
// Local models: the same list as the Engines card's "My models"). The model is the service's own unless named after
// an @: `opencode:inkling@Inkling-2-Mini`.

export type Resolved = { id: string; label: string; harness: 'claude' | 'codex' | 'opencode' | 'pi' | 'qwen'; endpoint: Endpoint | null };

const HARNESS = ['claude', 'codex', 'opencode', 'pi', 'qwen'] as const;

/** The base URL as the harness wants it: OpenAI-compatible with /v1, Anthropic Messages without it. */
export function endpointUrl(url: string, api: Endpoint['api']): string {
  const u = url.replace(/\/+$/, '');
  if (api === 'anthropic') return u.replace(/\/v1$/, '');
  return /\/v\d+$/.test(u) ? u : `${u}/v1`;
}

export function resolveEngine(id: string): Resolved | null {
  const m = id.match(/^(claude|codex|opencode|pi|qwen)(?::([A-Za-z0-9._-]{1,64})(?:@([A-Za-z0-9][A-Za-z0-9 ._:/()+-]{0,79}))?)?$/);
  if (!m) return null;
  const harness = m[1] as (typeof HARNESS)[number];
  const name = HARNESS_PINS[harness].label;
  if (!m[2]) return harness === 'opencode' || harness === 'pi' || harness === 'qwen' ? null : { id, label: name, harness, endpoint: null };
  const s = byId(m[2]) ?? ofKind('llm').find((x) => x.id === m[2]) ?? null;
  if (!s || s.kind !== 'llm') return null;
  const model = m[3] || s.model || s.models?.[0] || '';
  if (!model) return null;
  const api: Endpoint['api'] = harness === 'claude' ? 'anthropic' : 'openai';
  const ctx = (s as { context?: number }).context;
  const vis = (s as { vision?: boolean }).vision;
  return { id, label: `${name} · ${s.label || model}`, harness, endpoint: { url: endpointUrl(s.url, api), api, model, ...(s.token ? { key: s.token } : {}), ...(ctx ? { context: ctx } : {}), ...(typeof vis === 'boolean' ? { vision: vis } : {}) } };
}
