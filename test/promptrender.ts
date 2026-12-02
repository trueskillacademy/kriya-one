// Renders the master's instructions (CLAUDE.md, and AGENTS.md for Codex / Antigravity) for one fixture setup, in a
// process of its own (the modules keep their state), and prints them as JSON on stdout. Used by the size gate
// (test/promptsize.test.ts) and `node scripts/prompt-size.mjs`. Usage: node test/promptrender.ts <fixture> [home]
//   fresh          a new Kriya One: nothing joined, paired or set up
//   professional   like the founder's Professional: one machine joined (no computer control), no phone, no vault
//                  entries, the engines signed in, two other agents, a user skill and a user tool
//   everything     every optional part on: a machine with computer control, a paired phone, vault entries and
//                  one-time codes, Gmail set up, cards on the task board, a local model
import fs from 'node:fs';
import path from 'node:path';

const fixture = process.argv[2] ?? 'fresh';
if (!['fresh', 'professional', 'everything'].includes(fixture)) throw new Error(`unknown fixture ${fixture}`);
// A short home, like an instance's /agent: the paths in the text count towards its size.
const home = process.argv[3] ?? fs.mkdtempSync('/tmp/kp-');
const shared = path.join(home, 'shared');
fs.mkdirSync(shared, { recursive: true });
Object.assign(process.env, {
  KRIYA_MODE: 'one',
  UPA_HOME: path.join(home, 'agent'),
  UPA_SHARED_DIR: shared,
  UPA_AGENT_NAME: 'Professional',
  KRIYA_ONE_CLI: '0',
  UPA_NO_AGENTS: '1',
  UPA_TOOLS: 'all',
  UPA_ADD_DIRS: '',
  TZ: 'UTC',
});
delete process.env.UPA_LAUNCHPAD_URL;
delete process.env.UPA_SECRETS_FILE;
const log = console.log;
console.log = () => {}; // the modules' start-up lines; the JSON goes out on stdout at the end

const one = await import('../server/one.ts');
one.init();
const { store } = await import('../server/store.ts');
store.load();
const { paths } = await import('../server/config.ts');
const { setOneHostLink } = await import('../server/onehostlink.ts');
const registry = await import('../server/engineregistry.ts');
const tools = await import('../server/tools.ts');

const rich = fixture !== 'fresh';
const all = fixture === 'everything';

// Every fixture: the engines as Settings → Engines finds them (a fresh install: Claude signed in, the others not), and
// the Modern Web Guidance skill the image bundles (docker/mwg-skill.mjs).
const rec = (id: string, label: string, signedIn: boolean, models: string[]) => ({ id, label, available: true, version: '1.0.0', signedIn, account: signedIn ? 'owner@example.com' : null, models: models.map((m) => ({ id: m, label: m })), efforts: ['low', 'medium', 'high'], quota: null, quotaWhy: signedIn ? 'not known yet' : null, goodFor: registry.GOOD_FOR[id as 'claude'], checkedAt: '2026-11-30T08:00:00.000Z' });
(registry as any)._setRecords?.([
  rec('claude', 'Claude Code', true, ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']),
  rec('codex', 'Codex', rich, ['gpt-5.5', 'gpt-5.5-codex', 'gpt-5.5-mini']),
  rec('agy', 'Antigravity', rich, ['gemini-3.5-pro', 'gemini-3.5-flash']),
  rec('local', 'Local model', all, all ? ['qwen3.5-32b'] : []),
]);
const mwg = path.join(paths.skills, 'modern-web-guidance');
fs.mkdirSync(mwg, { recursive: true });
fs.writeFileSync(path.join(mwg, 'SKILL.md'), `---\nname: modern-web-guidance\ndescription: |\n  Search tool for modern web development best practices. MANDATORY: Execute FIRST for all HTML/CSS and clientside JS tasks. Do NOT skip — web APIs evolve rapidly and training weights contain obsolete patterns.\n  Trigger immediately for: modals/dialogs/popovers, tables, dark mode, anchor positioning, container queries, view transitions, scroll-driven animations, parallax/reveals, forms, validation, autofill, accessibility.\n---\n\nRun modern-web-guidance search <topic>.\n`);

if (rich) {
  // One machine joined with Kriya Host (computer control on it only in "everything").
  const machine = { id: 'desk', label: 'Desk', caps: { jobs: ['claude', 'codex', 'agy', 'task'], desktop: all ? { enabled: true, supported: true } : null }, info: { os: 'linux', arch: 'amd64' }, revokedAt: null };
  setOneHostLink({ machines: () => [machine], online: () => true, call: async () => ({}) });
  if (all) {
    fs.mkdirSync(path.join(paths.home, '.one', 'hosts'), { recursive: true });
    fs.writeFileSync(path.join(paths.home, '.one', 'hosts', 'computer-control.json'), JSON.stringify({ on: { desk: true } }));
  }
  // A skill of the user's and a tool the assistant made.
  const skill = path.join(paths.skills, 'audio-summary');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: audio-summary\ndescription: Turn a long document or chat into a spoken audio summary (TTS) the user can listen to on the phone; use when the user asks to hear a summary.\n---\n\n1. Summarise.\n2. render_audio.\n');
  const tool = path.join(paths.userTools, 'code-graph');
  fs.mkdirSync(tool, { recursive: true });
  fs.writeFileSync(path.join(tool, 'manifest.json'), JSON.stringify({ slug: 'code-graph', name: 'Code graph', description: 'The code knowledge graph of the repos you track (gortex): explore, search_symbols, get_callers, find_usages, explain_change_impact. Ask it how the code is organised before reading files one by one.', mcp: { command: 'node', args: ['mcp.mjs'] }, workers: true }));
  fs.mkdirSync(paths.memory, { recursive: true });
  fs.writeFileSync(path.join(paths.memory, 'MEMORY.md'), '# Memory index\n\n- [Owner](owner.md) — who the user is\n- [Brands](brands.md) — the brands they run\n');
}

if (all) {
  // A paired phone (the bridge connected once), vault entries, one-time codes, Gmail set up.
  const phones = path.join(paths.home, '.one', 'phones.json');
  fs.writeFileSync(phones, JSON.stringify({ address: 'https://one.example.ts.net', devices: [{ id: 'd0001', name: 'Pixel', hash: 'sha256:' + 'a'.repeat(64), createdAt: '2026-11-30T08:00:00.000Z', revokedAt: null, claimedAt: '2026-11-30T08:01:00.000Z', lastSeen: '2026-11-30T08:01:00.000Z' }] }));
  (await import('../server/onephones.ts'))._reset();
  const vault = await import('../server/onevault.ts');
  vault.create({ name: 'Income Tax', domains: ['incometax.gov.in'], fields: [{ label: 'PAN', value: 'ABCDE1234F' }, { label: 'Password', value: 'not-a-real-one' }] });
  vault.create({ name: 'Gmail app password', domains: ['gmail.com'], fields: [{ label: 'Email', value: 'owner@example.com' }, { label: 'App password', value: 'abcd efgh ijkl mnop' }] });
  vault.saveOtp({ email: { on: true, rules: [{ site: 'incometax.gov.in', sender: '@incometax.gov.in', kind: 'code' }] }, totp: { on: true } });
  // Cards on the task board.
  const work = await import('../server/onework.ts');
  work.call('POST', '/board', { title: 'Draft the weekend post', status: 'todo' }, 'agent');
}

tools.loadTools();
const master = await import('../server/master.ts');
master.writeMasterFiles();
const claude = fs.readFileSync(path.join(paths.master, 'CLAUDE.md'), 'utf8');
const agents = master.agentsMd();
const refDir = path.join(paths.master, 'reference');
const reference = fs.existsSync(refDir) ? fs.readdirSync(refDir, { recursive: true }).map(String).filter((f) => f.endsWith('.md')).sort() : [];
console.log = log;
process.stdout.write(JSON.stringify({ fixture, home: paths.home, claude, agents, reference }) + '\n');
process.exit(0);
