import { CLAUDE_CODE_VERSION } from './claudecode.ts';
import { CODEX_VERSION } from './codexproto.ts';
import { OPENCODE_NPM, OPENCODE_VERSION } from './hosts/opencodehost.ts';

// The harness versions Kriya installs on a machine joined with Kriya Host when its owner presses Install (EN1;
// host/harness.go knows the package names itself: Kriya sends the harness and this version only). The same pins as
// Kriya One's own CLIs, so a machine runs what Kriya is tested with.
export const HARNESS_PINS = {
  claude: { label: 'Claude Code', npm: '@anthropic-ai/claude-code', version: CLAUDE_CODE_VERSION, bin: 'claude' },
  codex: { label: 'Codex', npm: '@openai/codex', version: CODEX_VERSION, bin: 'codex' },
  opencode: { label: 'OpenCode', npm: OPENCODE_NPM, version: OPENCODE_VERSION, bin: 'opencode' },
} as const;
export type HarnessId = keyof typeof HARNESS_PINS;
