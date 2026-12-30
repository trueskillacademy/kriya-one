// What Kriya's assistant is given, with the switch as agents-switch.mjs sets it. One line of JSON. Tests only.
import fs from 'node:fs';
import path from 'node:path';
const at = (f) => import(path.join(import.meta.dirname, '..', '..', 'server', f));
const skills = await at('skills.ts');
const { VERBS, inputOf } = await at('verbs.ts');
const { lookup } = await at('help.ts');
const dir = path.join(process.env.UPA_HOME, 'skills');
fs.mkdirSync(dir, { recursive: true });
const log = [];
const first = skills.installBundled((l) => log.push(l));
const read = (n) => fs.readFileSync(path.join(dir, n, 'SKILL.md'), 'utf8');
const names = fs.readdirSync(dir).filter((n) => !n.startsWith('.'));
console.log(`PROBE ${JSON.stringify({
  first, again: skills.installBundled(() => {}), notices: skills.takeBundledNotices(),
  skills: Object.fromEntries(names.map((n) => [n, read(n)])),
  known: names.filter((n) => skills.SHIPPED_BUNDLED[n]?.includes(skills.skillFingerprint(path.join(dir, n)))),
  wizard: Object.keys(inputOf(VERBS.app_wizard)), provision: Object.keys(inputOf(VERBS.publish_provision)),
  verbs: Object.entries(VERBS).filter(([n]) => n !== 'publish_provision').filter(([, v]) => /AI agents (can|shall)/i.test(v.description + Object.values(inputOf(v)).map((f) => f.description ?? '').join(' '))).map(([n]) => n),
  help: JSON.stringify(lookup('Tick agents Claude budget alert').results),
})}`);
process.exit(0);
