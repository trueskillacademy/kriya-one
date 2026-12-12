// The assistant's engine by name, for words people read (the Agent console's banner, web/app/terminal.js): the
// master's harness id (S.master.harness, server/master.ts harnessView) → "Claude Code", "Antigravity", "Codex",
// "Local model", …; unknown or not known yet → "AI". Pure, no imports: test/nat-ux7-console-engine.test.ts.
const NAMES = {
  claude: 'Claude Code',
  agy: 'Antigravity',
  codex: 'Codex',
  local: 'Local model',
  opencode: 'OpenCode',
  pi: 'Pi',
  qwen: 'Qwen Code',
};

/** The engine's name for a harness id ("AI" when unknown). */
export const engineName = (harness) => (typeof harness === 'string' && Object.hasOwn(NAMES, harness) ? NAMES[harness] : 'AI');

/** The Agent console's banner, before the tmux command: "The assistant's Antigravity session (read-only mirror). …". */
export const consoleBanner = (harness) => `The assistant's ${engineName(harness)} session (read-only mirror). To type into it: `;
