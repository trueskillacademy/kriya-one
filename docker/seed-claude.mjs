// Skip Claude Code's first-run screens in the agent's own ~/.claude.json: onboarding done, and the given folders
// (the master's, by default $UPA_HOME/master) trusted. Run by the entrypoint as the agent; never touches credentials.
//   node seed-claude.mjs [folder…]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const file = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');
const folders = process.argv.slice(2).length ? process.argv.slice(2) : [path.join(process.env.UPA_HOME || '/agent', 'master')];

let current = {};
try {
  current = JSON.parse(fs.readFileSync(file, 'utf8') || '{}');
} catch (e) {
  if (e.code !== 'ENOENT') {
    console.error(`[upa] seed-claude: ${file} is not valid JSON; leaving it alone (${e.message})`);
    process.exit(0);
  }
}
const projects = { ...(current.projects ?? {}) };
let changed = !current.hasCompletedOnboarding;
for (const f of folders.map((f) => path.resolve(f))) {
  if (projects[f]?.hasTrustDialogAccepted) continue;
  projects[f] = { ...(projects[f] ?? {}), hasTrustDialogAccepted: true };
  changed = true;
}
if (changed) {
  const next = { ...current, hasCompletedOnboarding: true, projects };
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  console.error(`[upa] seed-claude: onboarding skipped, trusted ${folders.join(', ')}`);
}
