// Red team 0.4.11 M2: the security settings of VS Code (code-server) on every start, also for an install whose
// settings.json an older version wrote (with workspace trust off): workspace trust on (a folder the assistant opens
// starts in Restricted Mode: no tasks, debugging or workspace settings until the user trusts it in VS Code), and no
// automatic tasks (a .vscode/tasks.json "runOn": "folderOpen" never runs by itself, trusted or not). The user's other
// settings are kept. Usage: node enforce-settings.mjs <settings.json>
import fs from 'node:fs';

const ENFORCED = {
  'security.workspace.trust.enabled': true,
  'security.workspace.trust.startupPrompt': 'never',
  'task.allowAutomaticTasks': 'off',
};
const file = process.argv[2];
const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '{}';
// settings.json is JSONC: comments and trailing commas (strings with "//" in them survive: only outside strings).
const jsonc = (t) => JSON.parse(t.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? '').replace(/,(\s*[}\]])/g, '$1'));
let cur;
try {
  cur = jsonc(text);
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) throw new Error('not an object');
} catch (e) {
  // Unreadable: kept beside it, and a settings file with the enforced keys only.
  fs.renameSync(file, `${file}.unreadable-${Date.now()}`);
  console.error(`enforce-settings: ${file} was unreadable (${e.message}); kept beside it`);
  cur = {};
}
// JAIL2 (0.4.14, server/vscode.ts terminalJailEnv): with the command jail on, the server passes its jailed shell and
// every terminal VS Code opens runs it: the default profile, the profile tasks and debug consoles use, and the shells
// VS Code finds in /etc/shells (and any other profile in the settings) hidden. Without it (jail off, or an older
// image) these keys go again when they are the jail's, so the terminal still opens; a user's own are left alone.
const JAIL = process.env.KRIYA_VSCODE_JAIL_SHELL || '';
const PROFILES = 'terminal.integrated.profiles.linux';
const DEFAULT = 'terminal.integrated.defaultProfile.linux';
const AUTOMATION = 'terminal.integrated.automationProfile.linux';
const HIDDEN = ['sh', 'dash', 'rbash', 'zsh', 'fish', 'tmux', 'screen', 'pwsh', 'csh', 'tcsh', 'ksh', 'nu'];
const ours = (p) => typeof p?.path === 'string' && p.path.startsWith('/opt/upa/jail/');
let want = { ...cur, ...ENFORCED };
if (JAIL) {
  const hide = Object.fromEntries([...HIDDEN, ...Object.keys(cur[PROFILES] ?? {})].filter((n) => n !== 'bash').map((n) => [n, null]));
  want = { ...want, [PROFILES]: { ...hide, bash: { path: JAIL, icon: 'lock', overrideName: true } }, [DEFAULT]: 'bash', [AUTOMATION]: { path: JAIL } };
} else if (ours(cur[PROFILES]?.bash) || ours(cur[AUTOMATION])) {
  for (const k of [PROFILES, AUTOMATION]) delete want[k];
  if (want[DEFAULT] === 'bash') delete want[DEFAULT];
}
if (JSON.stringify(want) === JSON.stringify(cur)) process.exit(0);
fs.writeFileSync(file, JSON.stringify(want, null, 2) + '\n');
