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
if (Object.entries(ENFORCED).every(([k, v]) => cur[k] === v)) process.exit(0);
fs.writeFileSync(file, JSON.stringify({ ...cur, ...ENFORCED }, null, 2) + '\n');
