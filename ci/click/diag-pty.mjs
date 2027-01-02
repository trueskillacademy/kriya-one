// node diag-pty.mjs <guard> <folder> <node> <script>: the script in the guard, on a terminal, as Kriya starts Claude Code.
import { spawn } from 'node:child_process';
const [guard, w, node, js] = process.argv.slice(2);
const c = spawn(guard, ['pty', '--', guard, '--cwd', w, '--tmp', `${w}\\tmp`, '--isolation', 'restricted', '--', node, js], { cwd: w, stdio: ['pipe', 'pipe', 'inherit'] });
let out = '';
c.stdout.on('data', (d) => (out += d));
const t = setTimeout(() => c.kill(), 90_000);
c.on('close', (code) => (clearTimeout(t), console.log(out.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '').replace(/\r/g, ''), `ended with ${code}`)));
