import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { freePort, freePortRange, killTracked, spawnTracked, tmpDir } from './harness.ts';

// The suite runs many files at once (scripts/test.mjs), and two checkouts may run it at the same moment: no test file
// may use a fixed port, a fixed temp path or a fixed tmux socket. This file checks the helpers in test/harness.ts and
// greps every test file for the patterns that broke that before. A line that must keep a fixed value (a port that is
// only ever a string in a config, never bound) says why with a `parallel-safe:` comment on it or the line above.
// An agent server (server/main.ts) listens on two ports, UPA_PORT and its canvas origin's (UPA_CANVAS_PORT, by default
// UPA_PORT + 100, which no test reserved): an env that sets the first sets the second too (agentPorts() in the harness).

const REPO = path.resolve(import.meta.dirname, '..');

const RULES: { what: string; re: RegExp }[] = [
  { what: 'a port range to pick from (use freePort(n) from test/harness.ts)', re: /\bfreePort\(\s*\d{2,}\s*,/ },
  { what: 'a fixed agent port range (use freePortRange(n))', re: /AGENT_PORTS\s*[:=]\s*['"`]\d+-\d+['"`]/ },
  { what: 'a fixed listen port', re: /\.listen\(\s*\d{3,5}\b/ },
  { what: 'a fixed port in a server env (use freePort())', re: /\b(?:UPA|LP)_[A-Z_]*PORT\s*:\s*['"`]\d{2,5}['"`]/ },
  { what: 'a random port of its own (use freePort())', re: /(?<!\d)\d{3,5}\s*\+\s*Math\.(?:floor|round|trunc)\(\s*Math\.random\(\)/ },
  { what: 'a fixed path under the temp folder (use tmpDir() or fs.mkdtempSync)', re: /path\.join\(\s*os\.tmpdir\(\)\s*,\s*['"`][^'"`$]+['"`]\s*\)(?!\s*\))/ },
  { what: 'a fixed /tmp path (use tmpDir() or fs.mkdtempSync)', re: /(?:mkdirSync|writeFileSync|rmSync|HOME|ROOT|DIR|_DIR|TMP)\b[^\n]*['"`]\/tmp\/[\w.-]/ },
  { what: 'a fixed tmux socket (name it after the test\'s port or pid)', re: /UPA_TMUX_SOCKET\s*:\s*['"][^'"]*['"]/ },
];

// An env's UPA_PORT with no UPA_CANVAS_PORT on the same line or the three lines either side of it.
const AGENT_PORT = /\bUPA_PORT\s*:/;
const NO_CANVAS = 'an agent server\'s port without its canvas port: it would listen on UPA_PORT + 100 too, which nobody reserved (freePort(2) and ...agentPorts(PORT) from test/harness.ts)';

function testFiles(): string[] {
  const out: string[] = [];
  const add = (dir: string, re: RegExp) => fs.existsSync(dir) && out.push(...fs.readdirSync(dir).filter((f) => re.test(f)).map((f) => path.join(dir, f)));
  add(path.join(REPO, 'test'), /\.(ts|mjs)$/);

  for (const t of fs.readdirSync(path.join(REPO, 'tools'))) add(path.join(REPO, 'tools', t, 'test'), /\.(ts|mjs)$/);
  // The Docker e2e files run alone against real containers, not in this suite.
  return out.filter((f) => !/\.e2e\.|\/e2e\.mjs$/.test(f) && f !== import.meta.filename);
}

/** Every rule a file's lines break, as "file:line: what". */
export function violations(file: string, src = fs.readFileSync(file, 'utf8')): string[] {
  const lines = src.split('\n');
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (/parallel-safe:/.test(line) || /parallel-safe:/.test(lines[i - 1] ?? '')) return;
    if (/^\s*(\/\/|\*)/.test(line)) return;
    for (const r of RULES) if (r.re.test(line)) out.push(`${path.relative(REPO, file)}:${i + 1}: ${r.what}\n    ${line.trim().slice(0, 160)}`);
    if (AGENT_PORT.test(line) && !lines.slice(Math.max(0, i - 3), i + 4).some((l) => l.includes('UPA_CANVAS_PORT'))) out.push(`${path.relative(REPO, file)}:${i + 1}: ${NO_CANVAS}\n    ${line.trim().slice(0, 160)}`);
  });
  return out;
}

test('no test file uses a fixed port, temp path or tmux socket', () => {
  const bad = testFiles().flatMap((f) => violations(f));
  assert.deepEqual(bad, [], `\n${bad.join('\n')}`);
});

test('the grep catches what it is for', () => {
  const caught = (src: string) => violations(path.join(REPO, 'test', 'x.test.ts'), src).length;
  for (const src of [
    "const PORT = await freePort(9100, 400);",
    "process.env.LP_AGENT_PORTS = '7940-7949';",
    "Object.assign(env, { LP_AGENT_PORTS: '7955-7959' });",
    "server.listen(7900, '127.0.0.1');",
    "env: { UPA_PORT: '7800', UPA_CANVAS_PORT: String(CANVAS) }",
    "env: { ...process.env, UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_NO_AGENTS: '1' }",
    "const env = {\n  UPA_HOME: HOME,\n  UPA_PORT: String(PORT),\n  UPA_NO_AGENTS: '1',\n};",
    "const port = 8700 + Math.floor(Math.random() * 200);",
    "const HOME = path.join(os.tmpdir(), 'upa-home');",
    "fs.mkdirSync('/tmp/upa-test-home');",
    "env: { UPA_TMUX_SOCKET: 'upa-test' }",
  ]) assert.equal(caught(src), 1, src);
  for (const src of [
    'const PORT = await freePort();',
    'env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT) }',
    'env: { UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1) }',
    "const env = {\n  UPA_PORT: String(port),\n  UPA_PASSWORD: '',\n  UPA_CANVAS_PORT: '0', // the fallback: canvas pages on the panel's own port\n};",
    "const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-home-'));",
    'env: { UPA_TMUX_SOCKET: `upa-test-${PORT}` }',
    "LP_COMPANY_DB_PORT: '5432', // parallel-safe: the port inside the container",
    "s.listen(0, '127.0.0.1');",
  ]) assert.equal(caught(src), 0, src);
});

test('freePort: a port nobody holds, reserved against other processes until this one exits', async () => {
  const p = await freePort();
  assert.ok(p >= 20000 && p < 32000, String(p));
  // It can be bound…
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(p, '127.0.0.1', r));
  await new Promise((r) => s.close(r));
  // …and another process asking for ports in the meantime never gets it.
  const other = spawnSync(process.execPath, ['-e', `import('${path.join(import.meta.dirname, 'harness.ts')}').then(async (h) => { const got = []; for (let i = 0; i < 300; i++) got.push(await h.freePort()); console.log(JSON.stringify(got)); })`], { encoding: 'utf8' });
  assert.equal(other.status, 0, other.stderr);
  const got: number[] = JSON.parse(other.stdout);
  assert.equal(got.length, 300);
  assert.ok(!got.includes(p), `the other process got ${p}`);
  assert.equal(new Set(got).size, 300, 'no port twice');
});

test('freePort(n) and freePortRange(n): consecutive free ports', async () => {
  const p = await freePort(5);
  for (let k = 0; k < 5; k++) {
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(p + k, '0.0.0.0', r));
    await new Promise((r) => s.close(r));
  }
  const r = await freePortRange(10);
  const [a, b] = r.split('-').map(Number);
  assert.equal(b - a, 9);
});

test('tmpDir: a fresh folder under this file\'s temp root, gone after exit', () => {
  const a = tmpDir('pst-');
  const b = tmpDir('pst-');
  assert.notEqual(a, b);
  assert.ok(fs.statSync(a).isDirectory());
  const child = execFileSync(process.execPath, ['-e', `import('${path.join(import.meta.dirname, 'harness.ts')}').then((h) => console.log(h.tmpDir('pst-')))`], { encoding: 'utf8' }).trim();
  assert.ok(child && !fs.existsSync(child), `${child} was removed`);
});

test('spawnTracked/killTracked: the child and its own children are gone', async () => {
  // A shell that starts a grandchild sleeping in the background, then waits.
  const c = spawnTracked('bash', ['-c', 'sleep 300 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const grandchild = Number(await new Promise<string>((r) => c.stdout!.once('data', (d) => r(String(d).trim()))));
  assert.ok(grandchild > 0);
  await killTracked(c);
  await new Promise((r) => setTimeout(r, 100));
  const alive = (() => {
    try {
      process.kill(grandchild, 0);
      return true;
    } catch {
      return false;
    }
  })();
  assert.equal(alive, false, 'the grandchild was killed with its group');
});
