#!/usr/bin/env node
// A fake `docker` for test/oneinstall.test.ts (deploy/one/install.sh and install.ps1): logs each argv as a JSON line to
// $FAKE_DOCKER_LOG, keeps its containers in $FAKE_DOCKER_STATE, and makes `run`/`start` listen like Kriya One would
// (a small server on the panel's host port answering /healthz, /api/one/status and /brand/icon/N) until `stop`/`rm`.
//   FAKE_DOCKER_STATUS  a file whose JSON /api/one/status answers (default: setup pending)
//   FAKE_DOCKER_MEM  MemTotal in bytes (default 16 GiB)   FAKE_DOCKER_OS  OperatingSystem (default Ubuntu 24.04 LTS)
//   FAKE_DOCKER_DOWN=1  `info` fails (Docker isn't running)
//   FAKE_DOCKER_OSTYPE  `info --format {{.OSType}}` (default linux; windows: Docker Desktop with Windows containers)
//   FAKE_DOCKER_RUN_FAIL=1  `run` fails (exit 125)   FAKE_DOCKER_CLI_OUT / FAKE_DOCKER_CLI_RC  `exec … onecli-run.ts` (FAKE_DOCKER_NO_CLI=1: an image without it)
//   FAKE_DOCKER_OLD_CLI=1  an image from before 0.4.9 (its onecli-run.ts has no vocab/brand/join-code)
//   FAKE_DOCKER_CLI_STDIN  a file where `exec -i … onecli-run.ts` keeps what it got on stdin (a file the kriya-one command sends in)
//   `run --rm …` is a helper (the installer's file-permission probe, its copies to and from Docker volumes, purge):
//   FAKE_DOCKER_PERMS  what the probe (a script with kriya-perm-probe) prints: enforced (default) or unenforced; fail: it fails
//   FAKE_DOCKER_HELPER_FAIL=1  every other helper fails (exit 4)
//   `volume create|inspect|rm|ls` keep volumes in the state file.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';

const args = process.argv.slice(2);
const LOG = process.env.FAKE_DOCKER_LOG;
const STATE = process.env.FAKE_DOCKER_STATE;
if (LOG) fs.appendFileSync(LOG, JSON.stringify(args) + '\n');
const load = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { containers: {} }; } };
const save = (s) => fs.writeFileSync(STATE, JSON.stringify(s, null, 2));
const out = (s) => process.stdout.write(s + '\n');
const fail = (msg, code = 1) => { process.stderr.write(msg + '\n'); process.exit(code); };
const st = load();

const SERVER = `
const http = require('node:http');
const [port, host] = process.argv.slice(1);
http.createServer((q, r) => {
  if (q.url === '/healthz') return r.end('ok');
  // FAKE_DOCKER_STATUS: a file with the status to answer (read on each request: a test changes it), else pending.
  const f = process.env.FAKE_DOCKER_STATUS;
  if (q.url === '/api/one/status') return r.end(f && require('node:fs').existsSync(f) ? require('node:fs').readFileSync(f) : JSON.stringify({ mode: 'one', pending: true }));
  // The app's icon (the installer's shortcut takes it): a 1×1 PNG.
  if (q.url.startsWith('/brand/icon/')) return r.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  r.statusCode = 404; r.end();
}).listen(Number(port), host);
setTimeout(() => process.exit(0), 120000);
`;
function listen(c) {
  if (!c.port) return;
  const p = spawn(process.execPath, ['-e', SERVER, String(c.port), c.host || '127.0.0.1'], { detached: true, stdio: 'ignore' });
  p.unref();
  c.pid = p.pid;
  if (process.env.FAKE_DOCKER_PIDS) fs.appendFileSync(process.env.FAKE_DOCKER_PIDS, `${p.pid}\n`);
}
const closed = (port) => new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => (s.destroy(), res(false))); s.on('error', () => res(true)); });
async function quiet(c) {
  if (c.pid) { try { process.kill(c.pid); } catch {} c.pid = 0; }
  for (let i = 0; i < 50 && c.port && !(await closed(c.port)); i++) await new Promise((r) => setTimeout(r, 50));
}
const fmt = (i) => { const k = args.indexOf('--format'); return k >= 0 ? args[k + 1] : null; };

const [cmd, sub] = args;
const name = args[args.length - 1];
switch (cmd) {
  case 'info': {
    if (process.env.FAKE_DOCKER_DOWN === '1') fail('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?');
    const f = fmt();
    if (f?.includes('MemTotal')) out(process.env.FAKE_DOCKER_MEM ?? String(16 * 1024 ** 3));
    else if (f?.includes('OperatingSystem')) out(process.env.FAKE_DOCKER_OS ?? 'Ubuntu 24.04 LTS');
    else if (f?.includes('OSType')) out(process.env.FAKE_DOCKER_OSTYPE ?? 'linux');
    else out('fake docker');
    break;
  }
  case 'image':
    if (sub === 'inspect') {
      const f = fmt();
      if (!f) out('[{}]');
      else if (f.includes('.Id')) out(`sha256:${'cd'.repeat(32)}`);
      else out(`${name.replace(/:[^:/]*$/, '')}@${process.env.FAKE_DOCKER_DIGEST ?? `sha256:${'ab'.repeat(32)}`}`);
    }
    break;
  case 'version': out(process.arch === 'x64' ? 'amd64' : process.arch); break;
  case 'stats': out('100MiB / 3GiB · CPU 1.00%'); break;
  case 'restart': { const c = st.containers[name]; if (!c) fail(`Error: No such container: ${name}`); await quiet(c); c.running = true; listen(c); out(name); break; }
  case 'pull': out(`pulled ${name}`); break;
  case 'container':
    if (sub === 'inspect') {
      const f = fmt();
      // install.sh engine_ports: every container's host ports and env, by id (here: by name), one line each.
      if (f?.startsWith('{{.Name}}')) {
        const ids = args.slice(args.indexOf('--format') + 2);
        for (const id of ids) {
          const c = st.containers[id];
          if (!c) continue;
          const pb = c.args.map((x, i) => (c.args[i - 1] === '-p' ? x.split(':')[1] : null)).filter(Boolean);
          const env = c.args.map((x, i) => (c.args[i - 1] === '-e' ? x : null)).filter(Boolean);
          out(`/${id} ${pb.join(' ')} ${env.join(' ')}`);
        }
        break;
      }
      const c = st.containers[name];
      if (!c) fail(`Error: No such container: ${name}`);
      if (!f) { out('[{}]'); break; }
      const a0 = c.args;
      const flagVals = (flag) => a0.map((x, i) => (a0[i - 1] === flag ? x : null)).filter(Boolean);
      if (f.includes('.Config.Env')) { out(flagVals('-e').join('\n')); break; }
      if (f.includes('.Destination') && !f.includes('.Source')) { out(flagVals('-v').map((v) => v.split(':')[1]).join(' ')); break; }
      if (f.includes('.Mounts')) { out(flagVals('-v').map((v) => { const [src, dst, ro] = v.split(':'); return `${src}|${dst}|${ro === 'ro' ? 'false' : 'true'}`; }).join('\n')); break; }
      const bind = (cport) => flagVals('-p').map((x) => x.split(':')).find((x) => x[2] === cport);
      if (f.includes('"7800/tcp"') && f.includes('.HostIp')) { const b = bind('7800'); out(b ? `${b[0]} ${b[1]}` : ''); break; }
      if (f.includes('"7800/tcp"')) { const b = bind('7800'); out(b ? b[1] : ''); break; }
      if (f.includes('"7900/tcp"')) { const b = bind('7900'); out(b ? b[1] : ''); break; }
      // The few Go templates the kriya-one command reads (install.sh / install.ps1).
      const a = c.args;
      const val = (flag) => { const i = a.indexOf(flag); return i >= 0 ? a[i + 1] : ''; };
      const mem = (m) => (!m ? 0 : m.endsWith('g') ? Number(m.slice(0, -1)) * 1024 ** 3 : Number(m.slice(0, -1)) * 1024 ** 2);
      const labels = { 'org.opencontainers.image.version': c.version ?? process.env.FAKE_DOCKER_VERSION ?? '0.4.0', 'org.opencontainers.image.revision': 'abc1234' };
      out(f.replace(/\{\{index \.Config\.Labels "([^"]+)"\}\}/g, (_, k) => labels[k] ?? '<no value>')
        .replace('{{.State.Status}}', c.running ? 'running' : 'exited').replace('{{.State.Running}}', c.running ? 'true' : 'false').replace('{{.State.StartedAt}}', '2026-01-01T00:00:00Z')
        .replace('{{.Config.Image}}', a[a.length - 1]).replace('{{.Image}}', `sha256:${'cd'.repeat(32)}`)
        .replace('{{.HostConfig.Memory}}', String(mem(val('--memory')))).replace('{{.HostConfig.NanoCpus}}', String(Number(val('--cpus') || 0) * 1e9))
        .replace('{{.HostConfig.NetworkMode}}', val('--network') || 'bridge'));
    }
    break;
  case 'ps': out(Object.keys(st.containers).join('\n')); break;
  case 'port': {
    const c = st.containers[args[1]];
    if (!c) fail(`Error: No such container: ${args[1]}`);
    const want = (args[2] ?? '').split('/')[0];
    const b = c.args.map((x, i) => (c.args[i - 1] === '-p' ? x.split(':') : null)).find((x) => x && x[2] === want);
    if (!b) fail(`Error: No public port '${args[2]}' published for ${args[1]}`);
    out(`${b[0]}:${b[1]}`);
    break;
  }
  case 'network': {
    st.networks ??= {};
    const n = args[args.length - 1];
    if (sub === 'inspect') { if (!st.networks[n]) fail(`Error: No such network: ${n}`); out('[{}]'); }
    else if (sub === 'create') { st.networks[n] = true; out('e'.repeat(64)); }
    else if (sub === 'rm') { if (!st.networks[n]) fail(`Error: No such network: ${n}`); delete st.networks[n]; out(n); }
    else fail(`fake docker: network ${sub}?`);
    break;
  }
  case 'volume': {
    st.volumes ??= {};
    const v = args[args.length - 1];
    if (sub === 'inspect') { if (!st.volumes[v]) fail(`Error: No such volume: ${v}`); out('[{}]'); }
    else if (sub === 'create') { const l = args.indexOf('--label'); st.volumes[v] = { label: l > 0 ? args[l + 1] : '' }; out(v); }
    else if (sub === 'rm') { for (const x of args.slice(2).filter((a) => !a.startsWith('-'))) { if (!st.volumes[x]) fail(`Error: No such volume: ${x}`); delete st.volumes[x]; out(x); } }
    else if (sub === 'ls') { const f = args.find((a) => a.startsWith('label=')); out(Object.entries(st.volumes).filter(([, o]) => !f || o.label === f.slice(6)).map(([k]) => k).join('\n')); }
    else fail(`fake docker: volume ${sub}?`);
    break;
  }
  case 'run': {
    if (args.includes('--rm')) {
      if (args.some((a) => a.includes('kriya-perm-probe'))) {
        if (process.env.FAKE_DOCKER_PERMS === 'fail') fail('docker: Error response from daemon: fake probe failure', 125);
        out(process.env.FAKE_DOCKER_PERMS ?? 'enforced');
      } else if (process.env.FAKE_DOCKER_HELPER_FAIL === '1') fail('copy of /src/state differs', 4);
      break;
    }
    if (process.env.FAKE_DOCKER_RUN_FAIL === '1') fail('docker: Error response from daemon: fake failure', 125);
    const n = args[args.indexOf('--name') + 1];
    if (st.containers[n]) fail(`docker: Error response from daemon: Conflict. The container name "/${n}" is already in use`, 125);
    // The image's version label, as it was when this container was made (FAKE_DOCKER_VERSION then).
    const c = { args, running: true, ...(process.env.FAKE_DOCKER_VERSION ? { version: process.env.FAKE_DOCKER_VERSION } : {}) };
    const p = args.map((a, i) => (args[i - 1] === '-p' ? a : null)).find((a) => a?.endsWith(':7800'));
    if (p) { const [h, port] = p.split(':'); c.host = h === '0.0.0.0' ? '127.0.0.1' : h; c.port = Number(port); }
    const e = args.map((a, i) => (args[i - 1] === '-e' ? a : null)).find((a) => a?.startsWith('UPA_PORT='));
    if (e) { c.port = Number(e.split('=')[1]); c.host = '127.0.0.1'; }
    listen(c);
    st.containers[n] = c;
    out('f'.repeat(64));
    break;
  }
  case 'start': { const c = st.containers[name]; if (!c) fail(`Error: No such container: ${name}`); if (!c.running) { c.running = true; listen(c); } out(name); break; }
  case 'stop': { const c = st.containers[name]; if (!c) fail(`Error: No such container: ${name}`); await quiet(c); c.running = false; out(name); break; }
  case 'rename': { const [a, b] = args.slice(1); if (!st.containers[a]) fail(`Error: No such container: ${a}`); if (st.containers[b]) fail(`Error: name ${b} in use`); st.containers[b] = st.containers[a]; delete st.containers[a]; break; }
  case 'rm': { const c = st.containers[name]; if (!c) fail(`Error: No such container: ${name}`); await quiet(c); delete st.containers[name]; out(name); break; }
  case 'logs': out('[upa] kriya-one: firewall host ports=none, LAN=1'); out('kriya-one: first-run setup code: ABCD-EF23  (open http://localhost/setup?code=ABCD-EF23)'); break;
  // reach.sh reads the HTTPS choice with onereach-cli.ts plan (FAKE_DOCKER_PLAN: its answer); the rest is a no-op.
  // The kriya-one command's services / voice (server/onecli-run.ts): FAKE_DOCKER_CLI_OUT is what it prints (show: the
  // service's description), FAKE_DOCKER_CLI_RC its exit code (3: done, restart needed).
  case 'exec':
    if (args.includes('test') && args.at(-1)?.endsWith('/onecli-run.ts')) process.exit(process.env.FAKE_DOCKER_NO_CLI === '1' ? 1 : 0);
    if (args.includes('grep') && args.at(-1)?.endsWith('/onecli-run.ts')) process.exit(process.env.FAKE_DOCKER_OLD_CLI === '1' ? 1 : 0);
    if (args.some((a) => a.endsWith('/onecli-run.ts'))) {
      if (args[1] === '-i' && process.env.FAKE_DOCKER_CLI_STDIN) fs.writeFileSync(process.env.FAKE_DOCKER_CLI_STDIN, fs.readFileSync(0));
      out(args.includes('show') ? 'speech-to-text (speech-to-text, http://127.0.0.1:1)' : process.env.FAKE_DOCKER_CLI_OUT ?? 'ok');
      process.exit(args.includes('show') ? 0 : Number(process.env.FAKE_DOCKER_CLI_RC ?? 0));
    }
    if (args.includes('plan')) out(process.env.FAKE_DOCKER_PLAN ?? '{}');
    break;
  default: fail(`fake docker: ${cmd}?`);
}
save(st);
