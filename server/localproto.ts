// The `local` harness (docs/HARNESSES.md): Claude Code unchanged, on a local model behind an Anthropic Messages
// endpoint (Settings → Services, kind llm). Pure functions only, so the launchpad's host workers use the same env.

export const NO_LLM = 'no local model: add an llm service (its URL and model) in Settings → Services and turn it on';

/** What Claude Code sends as its bearer token when the llm service has none (a local server ignores it). */
export const DUMMY_TOKEN = 'local-no-key';

export interface LocalLlm {
  url: string;
  model: string;
  token?: string;
}

/**
 * The session's env (it goes in the env file, never on a command line). Its own CLAUDE_CONFIG_DIR has no login, and the
 * Claude credentials are blanked, so nothing reaches or bills the Claude plan; every model alias points at the local one.
 */
export function localEnv(llm: LocalLlm, configDir: string): Record<string, string> {
  return {
    CLAUDE_CONFIG_DIR: configDir,
    // Without a trailing /v1 (Claude Code adds /v1/messages): an endpoint saved the OpenAI way (…/v1) works too.
    ANTHROPIC_BASE_URL: llm.url.replace(/\/+$/, '').replace(/\/v1$/i, ''),
    ANTHROPIC_AUTH_TOKEN: llm.token || DUMMY_TOKEN,
    ANTHROPIC_MODEL: llm.model,
    ANTHROPIC_SMALL_FAST_MODEL: llm.model,
    // Subagents and the background model pick an alias: those are the local model too.
    ANTHROPIC_DEFAULT_OPUS_MODEL: llm.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: llm.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: llm.model,
    ANTHROPIC_DEFAULT_FABLE_MODEL: llm.model,
    CLAUDE_CODE_SUBAGENT_MODEL: llm.model,
    ANTHROPIC_API_KEY: '',
    CLAUDE_CODE_OAUTH_TOKEN: '',
    // No telemetry, error reports or update checks to Anthropic from a local session.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // Gateways and local servers may answer 400 to beta fields they don't know.
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
  };
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * A shell step before `claude` starts: its own Claude Code home, made by the session's user, with onboarding done and
 * the work folder trusted (a fresh home would otherwise ask for a theme first). Kept when it exists.
 */
export function seedScript(configDir: string, cwd: string): string {
  const seed = JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', projects: { [cwd]: { hasTrustDialogAccepted: true } } });
  const d = shQuote(configDir);
  return `mkdir -p ${d} && chmod 700 ${d} && { [ -f ${d}/.claude.json ] || printf '%s' ${shQuote(seed)} > ${d}/.claude.json; }; `;
}

/** "Local · <model>": the provider as the panels show it. */
export const localLabel = (model: string) => `Local · ${model || 'unknown model'}`;
