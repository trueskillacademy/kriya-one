import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// Kriya One → Settings → Work → Skills (server/oneskills.ts): the real server (KRIYA_MODE=one) on a fresh home with a
// workflow from an older install. On start it is migrated (skills/<name>/SKILL.md, the original in .migrated/) next to
// the bundled skills; GET /api/one/skills lists them; enable/disable, delete and autolearn need the page's panel
// token; turning a skill off takes it out of the plugin folder (Claude Code's list). Then in process: the
// settings skills.autolearn and skills.enabled through the shared registry (server/onesettingsreg.ts).

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-oneskills-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-oneskills-${PORT}`;
const PASSWORD = 'skills settings password';
const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');
// The fixture workflow of an older install (acceptance check 1).
fs.mkdirSync(path.join(HOME, 'master', 'workflows'), { recursive: true });
fs.writeFileSync(path.join(HOME, 'master', 'workflows', 'weekly-report.md'), '# Weekly report\n\nTrigger: Fridays, or "send the weekly report".\n\nCollect the week\'s numbers and write the report.\n\n## Steps\n1. Numbers from the sheet.\n2. Write it.\n');

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let token = '';

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(method: string, p: string, body?: unknown, withToken = true) {
  if (withToken && !token) token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), ...(withToken ? { 'x-upa-panel': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
const ok = async (method: string, p: string, body?: unknown) => {
  const r = await call(method, p, body);
  assert.ok(r.status < 300, `${method} ${p}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

before(async () => {
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  await ok('POST', '/api/one/setup/password', { code, password: PASSWORD });
  await ok('POST', '/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  await ok('POST', '/api/one/setup/finish', {});
});

after(async () => {
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

const claudeMd = () => fs.readFileSync(path.join(HOME, 'master', 'CLAUDE.md'), 'utf8');
const linked = () => fs.readdirSync(path.join(HOME, 'skills-plugin', 'skills')).sort();

test('on start: the workflow is a skill now, next to the bundled ones, in the plugin folder Claude Code lists from', async () => {
  const md = fs.readFileSync(path.join(HOME, 'skills', 'weekly-report', 'SKILL.md'), 'utf8');
  console.log('skills/weekly-report/SKILL.md:\n' + md);
  assert.match(md, /^---\nname: weekly-report\ndescription: "Trigger: Fridays, or \\"send the weekly report\\"\. Weekly report: Collect the week's numbers and write the report\."\n/);
  assert.match(md, /kriya-source: workflow-migrated/);
  assert.ok(fs.existsSync(path.join(HOME, 'master', 'workflows', '.migrated', 'weekly-report.md')));
  assert.ok(!fs.existsSync(path.join(HOME, 'master', 'workflows', 'weekly-report.md')));
  assert.match(out, /skills: workflow weekly-report\.md → skills\/weekly-report\/SKILL\.md/);
  assert.deepEqual(linked(), ['3d-studio', 'audio-summary', 'canvas-app', 'meeting-coach-pack', 'office-files', 'put-it-online', 'weekly-report', 'write-a-skill']);
  assert.doesNotMatch(claudeMd(), /^- weekly-report: /m, 'listed once: by Claude Code, not in CLAUDE.md too (MEMCAP1)');
  assert.match(claudeMd(), /^## Memory and skills$/m);
  assert.doesNotMatch(claudeMd(), /## Memory and workflows/);
});

test('GET /api/one/skills: the list, and the state carries it', async () => {
  const r = await ok('GET', '/api/one/skills');
  assert.equal(r.autolearn, true);
  assert.deepEqual(r.skills.map((s: any) => [s.name, s.source, s.enabled, s.ok]), [
    ['3d-studio', 'bundled', true, true],
    ['audio-summary', 'bundled', true, true],
    ['canvas-app', 'bundled', true, true],
    ['meeting-coach-pack', 'bundled', true, true],
    ['office-files', 'bundled', true, true],
    ['put-it-online', 'bundled', true, true],
    ['weekly-report', 'workflow-migrated', true, true],
    ['write-a-skill', 'bundled', true, true],
  ]);
  const wr = r.skills.find((s: any) => s.name === 'weekly-report');
  assert.match(wr.description, /^Trigger: Fridays/);
  assert.match(wr.updated, /^\d{4}-\d\d-\d\dT/);
  assert.equal(wr.path, 'skills/weekly-report/SKILL.md');
  const st = await ok('GET', '/api/one/state');
  assert.equal(st.skills.count, 8);
  assert.equal(st.skills.autolearn, true);
});

test('changes need the panel token', async () => {
  for (const [m, p, b] of [['POST', '/api/one/skills/weekly-report/disable', {}], ['POST', '/api/one/skills/autolearn', { on: false }], ['DELETE', '/api/one/skills/weekly-report', undefined]] as const) {
    const r = await call(m, p, b, false);
    assert.equal(r.status, 403, `${m} ${p}: ${r.status}`);
  }
  assert.ok(fs.existsSync(path.join(HOME, 'skills', 'weekly-report', 'SKILL.md')));
  assert.equal((await ok('GET', '/api/one/skills')).autolearn, true);
});

test('off and on again: out of the plugin folder, then back', async () => {
  const r = await ok('POST', '/api/one/skills/weekly-report/disable', {});
  assert.equal(r.skills.find((s: any) => s.name === 'weekly-report').enabled, false);
  assert.deepEqual(linked(), ['3d-studio', 'audio-summary', 'canvas-app', 'meeting-coach-pack', 'office-files', 'put-it-online', 'write-a-skill']);
  assert.doesNotMatch(claudeMd(), /weekly-report/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(HOME, '.one', 'skills.json'), 'utf8')).disabled, ['weekly-report']);
  assert.equal(fs.statSync(path.join(HOME, '.one', 'skills.json')).mode & 0o777, 0o600, "the server's own file");
  await ok('POST', '/api/one/skills/weekly-report/enable', {});
  assert.deepEqual(linked(), ['3d-studio', 'audio-summary', 'canvas-app', 'meeting-coach-pack', 'office-files', 'put-it-online', 'weekly-report', 'write-a-skill']);
  assert.equal((await call('POST', '/api/one/skills/nope/disable', {})).status, 404);
  assert.equal((await call('POST', '/api/one/skills/..%2Fmaster/disable', {})).status, 404);
});

test('autolearn off: CLAUDE.md says to use skills and not to write new ones', async () => {
  const r = await ok('POST', '/api/one/skills/autolearn', { on: false });
  assert.equal(r.autolearn, false);
  assert.match(claudeMd(), /don't write new ones unless the user asks/);
  assert.equal((await call('POST', '/api/one/skills/autolearn', { on: 'yes' })).status, 400);
  await ok('POST', '/api/one/skills/autolearn', { on: true });
  assert.match(claudeMd(), /write or improve/);
});

test('delete: the folder, its link and its line go', async () => {
  const r = await ok('DELETE', '/api/one/skills/write-a-skill');
  assert.deepEqual(r.skills.map((s: any) => s.name), ['3d-studio', 'audio-summary', 'canvas-app', 'meeting-coach-pack', 'office-files', 'put-it-online', 'weekly-report']);
  assert.ok(!fs.existsSync(path.join(HOME, 'skills', 'write-a-skill')));
  assert.deepEqual(linked(), ['3d-studio', 'audio-summary', 'canvas-app', 'meeting-coach-pack', 'office-files', 'put-it-online', 'weekly-report']);
  assert.doesNotMatch(claudeMd(), /^- write-a-skill: /m);
  assert.equal((await call('DELETE', '/api/one/skills/write-a-skill')).status, 404);
});

test('the memory browser: Skills entries open SKILL.md for read and write; old workflows still read', async () => {
  const list = await ok('GET', '/api/memory');
  const files = list.files.map((f: any) => f.path);
  assert.ok(files.includes('skills/weekly-report/SKILL.md'), files.join(', '));
  const f = await ok('GET', '/api/memory/file?path=skills/weekly-report/SKILL.md');
  assert.match(f.text, /^---\nname: weekly-report/);
  await ok('PUT', '/api/memory/file?path=skills/weekly-report/notes.md', { text: '# notes\n' });
  assert.equal(fs.readFileSync(path.join(HOME, 'skills', 'weekly-report', 'notes.md'), 'utf8'), '# notes\n');
  assert.ok((await ok('GET', '/api/memory')).files.some((x: any) => x.path === 'skills/weekly-report/notes.md'));
  for (const bad of ['skills/../master/CLAUDE.md', 'skills/weekly-report/x.sh', 'skills/a/b/c.md', 'skills/Bad_Name/SKILL.md']) assert.equal((await call('PUT', `/api/memory/file?path=${encodeURIComponent(bad)}`, { text: 'x' })).status, 400, bad);
  // An old install's workflow (not migrated yet) still reads.
  fs.writeFileSync(path.join(HOME, 'master', 'workflows', 'old.md'), '# Old\n');
  assert.equal((await ok('GET', '/api/memory/file?path=workflows/old.md')).text, '# Old\n');
});

test('the registry: skills.autolearn and skills.enabled (in process)', async () => {
  const home = tmpDir('kriya-oneskills-reg-');
  process.env.UPA_HOME = home;
  const reg = await import('../server/onesettingsreg.ts');
  const oneskills = await import('../server/oneskills.ts');
  const saved: Record<string, unknown> = {};
  oneskills.init({ read: <T>(n: string) => (saved[n] as T) ?? null, write: (n: string, d: unknown) => void (saved[n] = d) });
  const auto = reg.oneSetting('skills.autolearn')!;
  assert.equal(auto.category, 'work');
  assert.equal(auto.approval, 'none');
  assert.equal(await auto.get(), true);
  await auto.set!(false);
  assert.equal(await auto.get(), false);
  assert.equal((saved['skills.json'] as any).autolearn, false);
  await assert.rejects(async () => auto.set!('maybe'), /on or off/);
  await auto.set!('on');
  assert.equal(await auto.get(), true);

  fs.mkdirSync(path.join(home, 'skills', 'alpha'), { recursive: true });
  fs.writeFileSync(path.join(home, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha.\n---\nx\n');
  const en = reg.oneSetting('skills.enabled')!;
  assert.equal(en.approval, 'none');
  assert.deepEqual(await en.get(), [{ name: 'alpha', on: true }]);
  await en.set!({ name: 'alpha', on: false });
  assert.deepEqual(await en.get(), [{ name: 'alpha', on: false }]);
  await assert.rejects(async () => en.set!({ name: 'nope', on: true }), /no skill/);
  await assert.rejects(async () => en.set!({ name: 'alpha' }), /\{ name, on \}/);
  assert.deepEqual(reg.oneSettings().map((s) => s.key).filter((k) => k.startsWith('skills.')), ['skills.autolearn', 'skills.enabled']);
});
