// Inside Kriya's guard, as Claude Code stands there: how does a Node program get Git Bash and PowerShell to start?
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const run = (name, file, args, o) => new Promise((done) => {
  let out = '';
  const end = (x) => (console.log(`  ${name}: ${x} ${out.replace(/\s+/g, ' ').trim().slice(0, 260)}`), done());
  try {
    const c = spawn(file, args, { cwd: process.cwd(), ...o });
    const t = setTimeout(() => (c.kill(), end('still running after 15 s')), 15_000);
    c.stdout?.on('data', (d) => (out += d)), c.stderr?.on('data', (d) => (out += d));
    c.on('error', (e) => (clearTimeout(t), end(`ERROR ${e.code} ${e.syscall}`)));
    c.on('close', (code) => (clearTimeout(t), end(`code ${code}`)));
  } catch (e) { end(`THROWN ${e.code} ${e.message}`); }
});
console.log(`  cwd ${process.cwd()}, tmp ${process.env.TEMP}`);
for (const [what, file, args] of [['powershell', PS, ['-NoProfile', '-Command', 'echo hi']], ['Git bin', 'C:\\Program Files\\Git\\bin\\bash.exe', ['-c', 'echo hi']], ['Git bin -l', 'C:\\Program Files\\Git\\bin\\bash.exe', ['-c', '-l', 'echo hi']], ['Git usr', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe', ['-c', 'echo hi']]]) {
  await run(`${what}, pipes`, file, args, {});
  await run(`${what}, hidden`, file, args, { windowsHide: true });
  await run(`${what}, detached`, file, args, { windowsHide: true, detached: true });
  const f = `${process.cwd()}\\out.txt`, h = fs.openSync(f, 'w');
  await run(`${what}, into a file`, file, args, { windowsHide: true, stdio: ['pipe', h, h] });
  fs.closeSync(h); console.log(`    file: ${fs.readFileSync(f, 'utf8').replace(/\s+/g, ' ').slice(0, 200)}`);
}
