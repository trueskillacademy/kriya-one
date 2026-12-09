import { AGY_VERSION } from './agyproto.ts';
import { CLAUDE_CODE_VERSION } from './claudecode.ts';
import { CODEX_VERSION } from './codexproto.ts';
import { OPENCODE_NPM, OPENCODE_VERSION } from './hosts/opencodehost.ts';
import { PI_NPM, PI_VERSION } from './piproto.ts';
import { QWEN_NPM, QWEN_VERSION } from './qwenproto.ts';

// The harness versions Kriya installs on a machine joined with Kriya Host when its owner presses Install (EN1, EN2;
// host/harness.go knows the package names and pinned downloads itself: Kriya sends the harness and this version only).
// The same pins as Kriya One's own CLIs, so a machine runs what Kriya is tested with.
export const HARNESS_PINS = {
  claude: { label: 'Claude Code', npm: '@anthropic-ai/claude-code', version: CLAUDE_CODE_VERSION, bin: 'claude' },
  codex: { label: 'Codex', npm: '@openai/codex', version: CODEX_VERSION, bin: 'codex' },
  // EN2: Antigravity CLI (Google's pinned native tar.gz + sha512, no npm package).
  agy: { label: 'Antigravity', npm: null, version: AGY_VERSION, bin: 'agy' },
  opencode: { label: 'OpenCode', npm: OPENCODE_NPM, version: OPENCODE_VERSION, bin: 'opencode' },
  // EN1: the same pins as Kriya One's own (piproto.ts, qwenproto.ts).
  pi: { label: 'Pi', npm: PI_NPM, version: PI_VERSION, bin: 'pi' },
  qwen: { label: 'Qwen Code', npm: QWEN_NPM, version: QWEN_VERSION, bin: 'qwen' },
} as const;
export type HarnessId = keyof typeof HARNESS_PINS;
