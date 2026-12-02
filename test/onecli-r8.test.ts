import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// 0.4.9 R8, on a real Kriya One server: what setup and a migration need from the host CLI, with no clicking. As
// `services` and `voice` (onecli.test.ts), each goes through server/onecli-run.ts → the server's socket (one.ts
// cliRoute), which only the server's uid can open, and makes the change Settings makes:
//   vocab import FILE|- [--replace] / vocab list [--json]  Settings → Vocabulary (the owner on the machine: no approval card)
//   network [--host-ports LIST]                           Settings → Devices → Network (kriya-one config --host-ports)
//   brand [--assistant-name N] [--org O] [--logo -|PATH] [--no-logo] Settings → Brand
//   join-code [--label L] [--url BASE]                    Settings → Machines → Get a join code (for Kriya Host)
// The words and usage errors with a stub server are tested at the end.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-oner8-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TMUX = `upa-oner8-${PORT}`;
const SOCK = path.join(ROOT, 'c.sock');
const CLI = path.join(REPO, 'server', 'onecli-run.ts');
let server: ChildProcess;
let out = '';
let cookie = '';
let panelToken = '';

const api = async (p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
  const r = await fetch(BASE + p, { method, headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};
/** The command as install.sh runs it in the container; `input`: its stdin (a file the host side redirects in). */
const kriya = (args: string[], input?: string | Buffer) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, KRIYA_ONE_CLI_SOCK: SOCK }, stdio: ['pipe', 'pipe', 'pipe'] });
    let o = '';
    p.stdout.on('data', (d) => (o += d));
    p.stderr.on('data', (d) => (o += d));
    p.on('close', (code) => resolve({ code, out: o }));
    p.stdin.end(input ?? '');
  });

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && !k.startsWith('KRIYA_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: TMUX, UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_ONE_CLI_SOCK: SOCK, KRIYA_ONE_PUBLIC_URL: 'https://one.example.test', KRIYA_ONE_ACCENT: '#1971c2', KRIYA_ONE_DISPLAY_NAME: 'Studio' });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code, password: 'kriya command line password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
});

after(async () => {
  if (server) await new Promise<void>((r) => (server.exitCode !== null ? r() : (server.once('exit', () => r()), server.kill())));
  spawnSync('tmux', ['-L', TMUX, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('R8: vocab import (lines or JSON, from a file or stdin) and list: what Settings → Vocabulary shows, no approval card', { timeout: 60_000 }, async () => {
  const empty = await kriya(['vocab', 'list']);
  assert.equal(empty.code, 0, empty.out);
  assert.match(empty.out, /No words yet/);

  // Lines: WORD or WORD: SOUNDS LIKE, …; comments and blank lines are skipped.
  const file = path.join(ROOT, 'words.txt');
  fs.writeFileSync(file, '# our words\nKubernetes: cuber netties, cube and eighties\n\nGranite\nMagpie: mag pie\n');
  const a = await kriya(['vocab', 'import', file]);
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, /Imported 3 words \(3 new\): the vocabulary has 3 words\./);
  const s1 = await api('/api/one/vocab');
  assert.deepEqual(s1.body.terms, [
    { term: 'Kubernetes', sounds: ['cuber netties', 'cube and eighties'] },
    { term: 'Granite', sounds: [] },
    { term: 'Magpie', sounds: ['mag pie'] },
  ]);
  const approvals = await api('/api/approvals');
  assert.deepEqual(approvals.body.approvals, [], 'the owner on the machine: no approval card');

  // From stdin (-), as JSON (`vocab list --json` of another Kriya One: the migration): merged into the list.
  const b = await kriya(['vocab', 'import', '-'], JSON.stringify({ terms: [{ term: 'granite', sounds: ['gran it'] }, { term: 'Parakeet', sounds_like: ['para keet'] }] }));
  assert.equal(b.code, 0, b.out);
  assert.match(b.out, /Imported 2 words \(1 new, 1 updated\): the vocabulary has 4 words\./);
  const ls = await kriya(['vocab', 'list']);
  assert.equal(ls.code, 0, ls.out);
  assert.equal(ls.out.trim(), 'Kubernetes: cuber netties, cube and eighties\nGranite: gran it\nMagpie: mag pie\nParakeet: para keet');
  // What `list` prints imports again as it is (another Kriya One): --replace makes it the whole list.
  const json = await kriya(['vocab', 'list', '--json']);
  assert.equal(JSON.parse(json.out).terms.length, 4);
  const r = await kriya(['vocab', 'import', '-', '--replace'], 'Kriya: kria, creeya\n');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Replaced the vocabulary: 1 word\./);
  assert.deepEqual((await api('/api/one/vocab')).body.terms, [{ term: 'Kriya', sounds: ['kria', 'creeya'] }]);

  // Refusals: Settings' own checks, nothing changed.
  const bad = await kriya(['vocab', 'import', '-'], 'a <b>: x\n');
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /kriya-one: line 1: a word is 1 to 60 characters, without < > \{ \}/);
  const none = await kriya(['vocab', 'import', '-'], '# nothing\n\n');
  assert.equal(none.code, 1, none.out);
  assert.match(none.out, /no words in it/);
  assert.equal((await api('/api/one/vocab')).body.terms.length, 1);

  // The same parser and merge as Settings → Vocabulary → Import a list (onework.importVocabList): a Markdown table
  // (header and rule skipped), a variant only added to a word there already, nothing approved by hand.
  const md = path.join(ROOT, 'words.md');
  fs.writeFileSync(md, '| Word | Sounds like |\n|---|---|\n| Kriya | kriyah |\n| Norwii | nor wee, nor why |\n');
  const t = await kriya(['vocab', 'import', md]);
  assert.equal(t.code, 0, t.out);
  assert.match(t.out, /Imported 2 words \(1 new, 1 updated\): the vocabulary has 2 words\./);
  assert.deepEqual((await api('/api/one/vocab')).body.terms, [
    { term: 'Kriya', sounds: ['kria', 'creeya', 'kriyah'] },
    { term: 'Norwii', sounds: ['nor wee', 'nor why'] },
  ]);
  // A table with --replace: the whole list.
  const tr = await kriya(['vocab', 'import', '-', '--replace'], '| Word | Sounds like |\n| --- | --- |\n| Spark | spork |\n');
  assert.equal(tr.code, 0, tr.out);
  assert.match(tr.out, /Replaced the vocabulary: 1 word\./);
  assert.deepEqual((await api('/api/one/vocab')).body.terms, [{ term: 'Spark', sounds: ['spork'] }]);
  assert.deepEqual((await api('/api/approvals')).body.approvals, [], 'still no approval card');
});

test('R8: network --host-ports (kriya-one config --host-ports): Settings → Devices → Network', { timeout: 60_000 }, async () => {
  const show = await kriya(['network']);
  assert.equal(show.code, 0, show.out);
  assert.match(show.out, /This machine's ports the assistant may reach: none/);
  const set = await kriya(['network', '--host-ports', '22, 11434,8000-8010']);
  assert.equal(set.code, 0, set.out); // not in a container: nothing to restart (in one, exit 3 offers the restart)
  assert.match(set.out, /This machine's ports the assistant may reach: 22,11434,8000-8010/);
  assert.equal((await api('/api/one/network')).body.hostPorts, '22,11434,8000-8010');
  const all = await kriya(['network', '--host-ports', 'all', '--json']);
  assert.equal(JSON.parse(all.out).hostPorts, 'all');
  const bad = await kriya(['network', '--host-ports', '99999']);
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /"99999" is not a port/);
  assert.equal((await api('/api/one/network')).body.hostPorts, 'all');
  const off = await kriya(['network', '--host-ports', 'none']);
  assert.equal(off.code, 0, off.out);
  assert.equal((await api('/api/one/network')).body.hostPorts, 'none');
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#123456"/><script>alert(1)</script></svg>';

test('R8: brand --assistant-name/--org/--logo/--no-logo: Settings → Brand', { timeout: 60_000 }, async () => {
  const show = await kriya(['brand']);
  assert.equal(show.code, 0, show.out);
  assert.match(show.out, /Name: none yet \(--assistant-name NAME\)/);
  const orgOnly = await kriya(['brand', '--org', 'Example Studio']);
  assert.equal(orgOnly.code, 1, orgOnly.out);
  assert.match(orgOnly.out, /it has no name yet: give --assistant-name NAME too/);
  assert.match(show.out, /Badge on this machine: Studio, #1971c2 \(kriya-one config --display-name \/ --accent\)/);
  const n = await kriya(['brand', '--assistant-name', 'Aria', '--org', 'Example Studio']);
  assert.equal(n.code, 0, n.out);
  let st = (await api('/api/one/state')).body;
  assert.equal(st.name, 'Aria');
  assert.equal(st.org, 'Example Studio');
  // Only --org: the name stays.
  assert.equal((await kriya(['brand', '--org', 'Example Labs'])).code, 0);
  st = (await api('/api/one/state')).body;
  assert.deepEqual([st.name, st.org], ['Aria', 'Example Labs']);
  // A logo from stdin (the host side redirects the file in): PNG by its bytes; an SVG cleaned as Settings cleans it.
  const p = await kriya(['brand', '--logo', '-'], PNG);
  assert.equal(p.code, 0, p.out);
  assert.match(p.out, /Logo: logo-[0-9a-f]{12}\.png/);
  const svg = await kriya(['brand', '--logo', '-'], SVG);
  assert.equal(svg.code, 0, svg.out);
  const logo = (await api('/api/one/state')).body.logo as string;
  assert.match(logo, /logo-[0-9a-f]{12}\.svg/);
  const brandDir = path.join(HOME, '.one', 'brand');
  const saved = fs.readdirSync(brandDir).find((f) => f.endsWith('.svg'))!;
  assert.doesNotMatch(fs.readFileSync(path.join(brandDir, saved), 'utf8'), /script/);
  const junk = await kriya(['brand', '--logo', '-'], 'not an image');
  assert.equal(junk.code, 1, junk.out);
  assert.match(junk.out, /the logo is an SVG, PNG, JPEG or WebP image/);
  const rm = await kriya(['brand', '--no-logo']);
  assert.equal(rm.code, 0, rm.out);
  assert.match(rm.out, /Logo: none/);
  st = (await api('/api/one/state')).body;
  assert.doesNotMatch(String(st.logo ?? ''), /logo-[0-9a-f]{12}/, 'no uploaded logo (Settings shows the stock mark)');
  assert.equal(st.org, 'Example Labs', 'the business name stays');
  const bad = await kriya(['brand', '--assistant-name', '']);
  assert.equal(bad.code, 1, bad.out);
});

test('R8: join-code prints a code and the commands for Kriya Host; Settings → Machines lists it', { timeout: 60_000 }, async () => {
  const j = await kriya(['join-code', '--label', 'build box']);
  assert.equal(j.code, 0, j.out);
  const code = j.out.match(/Join code: ([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/)?.[1];
  assert.ok(code, j.out);
  assert.match(j.out, /for "build box", once, until \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
  // The public address by default (KRIYA_ONE_PUBLIC_URL here), as other machines reach it.
  assert.match(j.out, new RegExp(`curl -fsSL https://one\\.example\\.test/host/install\\.sh \\| sh -s -- --join ${code}`));
  assert.match(j.out, new RegExp(`kriya-host join --url https://one\\.example\\.test --code ${code}`));
  assert.match(j.out, /PowerShell/);
  const codes = (await api('/api/one/machines')).body.codes;
  assert.ok(JSON.stringify(codes).includes('build box'), JSON.stringify(codes));
  // --url: another address (a LAN one); --json for programs.
  const k = await kriya(['join-code', '--url', 'http://203.0.113.20:8810', '--json']);
  assert.equal(k.code, 0, k.out);
  const b = JSON.parse(k.out);
  assert.equal(b.base, 'http://203.0.113.20:8810');
  assert.match(b.sh, /http:\/\/203\.0\.113\.20:8810\/host\/install\.sh/);
  const bad = await kriya(['join-code', '--url', 'ftp://x']);
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /the address is like http:\/\/10\.0\.0\.20:8810/);
});

test('R8: the words and usage errors (a stub server)', async () => {
  const { run, Usage } = await import('../server/onecli-run.ts');
  const calls: [string, string, unknown][] = [];
  const call = async (m: string, p: string, b?: unknown) => (calls.push([m, p, b]), { status: 200, body: { terms: [], hostPorts: 'none', restart: true, name: 'x', org: null, logo: null, added: 0, updated: 0, count: 0 } });
  await assert.rejects(run(['vocab', 'import'], call), Usage);
  await assert.rejects(run(['vocab', 'nope'], call), Usage);
  await assert.rejects(run(['brand', '--logo'], call), Usage);
  await assert.rejects(run(['brand', '--logo', 'a', '--no-logo'], call), Usage);
  await assert.rejects(run(['join-code', 'x'], call), Usage);
  // Restart needed after a host-ports change in a container: exit 3, as services/voice.
  const n = await run(['network', '--host-ports', '22'], call);
  assert.equal(n.code, 3);
  assert.deepEqual(calls.at(-1), ['POST', '/api/one/network', { hostPorts: '22' }]);
});
