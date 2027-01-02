// node diag-claude.mjs <guard> <claude.exe> <label>: the real Claude Code and the scripted model; which shell starts for its tool and its Stop hook?
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const [guard, claude, label] = process.argv.slice(2);
const root = path.join(os.homedir(), 'click-diag');
const PF = 'C:\\Program Files\\Git\\bin\\bash.exe', OWN = path.join(os.homedir(), 'GitOwn', 'bin', 'bash.exe');
const node = process.execPath.replaceAll('\\', '/');
let n = 0;
async function one(name, { guarded, pty, bash, hookShell }) {
  const w = path.join(root, `w${++n}`), tmp = path.join(w, 'tmp'), conf = path.join(w, 'conf');
  for (const d of [w, tmp, conf]) fs.mkdirSync(d, { recursive: true });
  const mark = path.join(w, 'hook.txt'), hook = path.join(w, 'hook.mjs');
  fs.writeFileSync(hook, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(mark)}, 'ran');`);
  const word = (p) => p.replaceAll('\\', '/').replace(/[^A-Za-z0-9_/:.~-]+/g, (m) => `'${m}'`);
  fs.writeFileSync(path.join(w, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'none', ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434' }, permissions: { allow: ['Bash', 'PowerShell'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: `${word(node)} ${word(hook)}`, timeout: 10, ...(hookShell ? { shell: hookShell } : {}) }] }] } }));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: conf, ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434', ANTHROPIC_API_KEY: 'none', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_USE_POWERSHELL_TOOL: '1', TEMP: tmp, TMP: tmp, CLAUDE_CODE_TMPDIR: tmp };
  delete env.CLAUDE_CODE_GIT_BASH_PATH;
  if (bash) env.CLAUDE_CODE_GIT_BASH_PATH = bash;
  const inner = [claude, '-p', 'Please print a word with the shell.', '--model', 'click-small', '--settings', path.join(w, 'settings.json'), '--output-format', 'text', '--debug-file', path.join(w, 'debug.txt')];
  let argv = guarded ? [guard, '--cwd', w, '--tmp', tmp, '--isolation', 'restricted', '--', ...inner] : inner;
  if (pty) argv = [guard, 'pty', '--', ...argv];
  const t0 = Date.now();
  const out = await new Promise((done) => {
    let o = '';
    const c = spawn(argv[0], argv.slice(1), { cwd: w, env, windowsHide: true, stdio: [pty ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const t = setTimeout(() => (c.kill(), (o += ' [ended after 40 s]')), 40_000);
    c.stdout.on('data', (d) => (o += d)), c.stderr.on('data', (d) => (o += d));
    c.on('error', (e) => done(`ERROR ${e.code}`)), c.on('close', (code) => (clearTimeout(t), done(`${o} [code ${code}]`)));
  });
  const clean = out.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '').replace(/\s+/g, ' ').trim();
  const log = fs.existsSync(path.join(w, 'debug.txt')) ? fs.readFileSync(path.join(w, 'debug.txt'), 'utf8').split('\n').filter((l) => /EPERM|EACCES|spawn|hook.*(error|fail)/i.test(l)).slice(0, 3).map((l) => l.slice(0, 260)) : [];
  console.log(`RESULT ${label} | ${name} | hook ${fs.existsSync(mark) ? 'RAN' : 'DID NOT RUN'} | ${((Date.now() - t0) / 1000).toFixed(1)} s | ${clean.replace(/^.*?set the window\.( \[claude-code[^\]]*\])?/, '').slice(0, 260)}`);
  for (const l of log) console.log(`    ${l}`);
}
await one('no guard, Git in Program Files', { bash: PF });
await one('guard, Git in Program Files', { guarded: true, bash: PF });
await one('guard, Git in Program Files, found by itself', { guarded: true });
await one('guard, Git in Program Files, terminal', { guarded: true, pty: true });
if (fs.existsSync(OWN)) await one('guard, Git in the user folder', { guarded: true, bash: OWN });
await one('guard, hook told to use PowerShell', { guarded: true, hookShell: 'powershell' });
