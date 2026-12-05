// SEC1 part 3, in a real agent container: Chromium as its own user over a pipe, and the upgrade from 0.4.11.
// Run by test/isolation.container.sh (host): a throwaway container of the 0.4.11 image, this checkout at /src
// (read-only), this script as root. Steps:
//   A. 0.4.11 as it ships: its tool starts Chromium as agent (debugging port) and a site sets a persistent HttpOnly
//      cookie (a "sign-in"); the browser stops.
//   B. the upgrade: this checkout's tool, docker/browser-user and the image lines (agent.Dockerfile: the user, the
//      sudoers rule, /var/lib/kriya-browser) put in place; browser-user moves the profile over.
//   C. the new tool as agent (MCP over stdio, as a session calls it): the sign-in is still there; an upload of the
//      agent's 0600 file and a download into /shared/Downloads work.
//   D. isolation: Chromium runs as kriya-browser with --remote-debugging-pipe; no Chromium process listens on any
//      TCP port and nothing on this machine answers /json/version; agent can't read the profile, Chromium's
//      /proc environ, or plant a socket; the broker refuses cookie dumps, file: pages and links to the profile;
//      sudo as kriya-browser gives agent nothing but the broker (no shell, no program of its choice);
//      the agent server's user (upa) reaches the broker (vault fills).
//   E. a restart keeps the sign-in; the virtual display and PulseAudio reach Chromium as kriya-browser.
//   F. a data folder that doesn't keep file owners (Mac/Windows file sharing): the profile goes back to agent,
//      Chromium runs as agent over the pipe, the sign-in is still there.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const SRC = '/src';
const TOOL = '/opt/upa/tools/web-browser';
// ISO_IMAGE=new (isolation.container.sh on an image that has 0.4.12 built in): step A runs the 0.4.11 tool copied out
// of the 0.4.11 image (/old/web-browser), and step B checks what the image already has instead of putting it in place.
const NEW = process.env.ISO_IMAGE === 'new';
const OLDTOOL = NEW ? '/old/web-browser' : TOOL;
const A = '/agent';
const STATE = `${A}/tool-data/web-browser`;
const PROFILE = `${STATE}/profile`;
let failed = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok || !detail ? '' : `\n     ${String(detail).slice(0, 600)}`}`); if (!ok) failed++; };
const sh = (cmd, opts = {}) => spawnSync('bash', ['-c', cmd], { encoding: 'utf8', ...opts });
// Async: the test's own site answers the browser meanwhile (spawnSync would block it).
const asUser = (user, file, env = {}) => new Promise((resolve) => {
  const p = spawn('setpriv', ['--reuid', user, '--regid', 'agent', '--init-groups', 'env', `HOME=${user === 'agent' ? '/home/agent' : '/tmp'}`, 'UPA_HOME=/agent', 'PATH=/usr/local/bin:/usr/bin:/bin', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), 'node', file]);
  let stdout = '', stderr = '';
  p.stdout.on('data', (d) => (stdout += d));
  p.stderr.on('data', (d) => (stderr += d));
  const t = setTimeout(() => p.kill('SIGKILL'), 240000);
  p.on('close', (status) => { clearTimeout(t); resolve({ status, stdout, stderr }); });
});
const shA = (cmd) => new Promise((resolve) => { const p = spawn('bash', ['-c', cmd]); let stdout = '', stderr = ''; p.stdout.on('data', (d) => (stdout += d)); p.stderr.on('data', (d) => (stderr += d)); p.on('close', (status) => resolve({ status, stdout, stderr })); });
const script = (name, body) => { const f = `/tmp/iso-${name}.mjs`; fs.writeFileSync(f, body); fs.chmodSync(f, 0o644); return f; };
const out = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();

// The site: /login sets the sign-in cookie, /whoami shows the cookies it gets, /upload and /download.
const site = http.createServer((req, res) => {
  if (req.url === '/login') return res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'sid=SIGNED-IN-4711; Max-Age=86400; HttpOnly; Path=/' }).end('<h1>signed in</h1>');
  if (req.url === '/whoami') return res.writeHead(200, { 'content-type': 'text/html' }).end(`<h1>cookies: ${String(req.headers.cookie || 'none').replace(/</g, '')}</h1>`);
  if (req.url === '/upload') return res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Upload</title><label>CV <input type=file id=f></label><p id=out>none</p><script>f.onchange = async () => { const x = f.files[0]; out.textContent = "got " + x.name + " " + (await x.text()); };</script>');
  if (req.url === '/download') return res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Files</title><a href="/file">Get the report</a>');
  if (req.url === '/file') return res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="report.txt"' }).end('report body 42');
  res.writeHead(404).end();
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}`;
// The agent server's answers the tool asks for (none matter here).
const fake = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }).end(req.url.endsWith('playbook_hint') ? '{"line":""}' : '{}'); });
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

try {
  // ------------------------------------------------------------ A. 0.4.11 as it ships
  console.log('— A. 0.4.11: a sign-in in the agent-owned profile');
  sh(`install -d -o agent -g agent ${A} ${A}/tool-data /shared /shared/Downloads && chown agent:agent /shared /shared/Downloads`);
  let r = await asUser('agent', script('old', `
    const B = await import('${OLDTOOL}/lib/browser.mjs');
    await B.ensureBrowser();
    const pg = await B.sessionPage('main');
    const c = await B.CDP.connect(pg.webSocketDebuggerUrl);
    await c.send('Page.navigate', { url: '${SITE}/login' });
    await B.sleep(1500);
    c.close();
    await B.stopBrowser();
  `));
  check(r.status === 0, '0.4.11 tool ran', out(r));
  const st0 = fs.statSync(`${PROFILE}/Default/Cookies`);
  check(st0.uid === Number(sh('id -u agent').stdout), '0.4.11 profile: Cookies belongs to agent (as shipped)');

  // ------------------------------------------------------------ B. the upgrade
  console.log('— B. upgrade: new tool, image lines, browser-user');
  if (NEW) {
    r = sh(`id -u kriya-browser && visudo -c && grep -q 'agent ALL=(kriya-browser) NOPASSWD: /opt/upa/tools/web-browser/bin/kriya-browserd' /etc/sudoers.d/kriya-browser && stat -c '%U:%G %a' /var/lib/kriya-browser && test -x /opt/upa/docker/browser-user && test -x ${TOOL}/bin/kriya-browserd`);
    check(r.status === 0 && /^991$/m.test(r.stdout) && /kriya-browser:agent 750/.test(r.stdout), 'the image has the user (991), the sudoers rule (visudo -c), /var/lib/kriya-browser and browser-user', out(r));
  } else {
    for (const x of ['lib', 'bin', 'app', 'mcp.mjs', 'server.mjs', 'manifest.json', 'start.sh']) sh(`rm -rf ${TOOL}/${x} && cp -a ${SRC}/tools/web-browser/${x} ${TOOL}/${x}`);
    sh(`cp ${SRC}/docker/browser-user /opt/upa/docker/browser-user && chown -R root:root ${TOOL} /opt/upa/docker/browser-user && chmod 755 /opt/upa/docker/browser-user ${TOOL}/bin/kriya-browserd`);
    // the lines of docker/agent.Dockerfile, as they are there
    const df = fs.readFileSync(`${SRC}/docker/agent.Dockerfile`, 'utf8');
    check(/useradd -r -M -d \/var\/lib\/kriya-browser -u \$\{BROWSER_UID\} -g \$\{AGENT_GID\}/.test(df) && /agent ALL=\(kriya-browser\) NOPASSWD: \/opt\/upa\/tools\/web-browser\/bin\/kriya-browserd/.test(df), 'agent.Dockerfile has the user and the sudoers rule this test applies');
    r = sh(`useradd -r -M -d /var/lib/kriya-browser -u 991 -g 1000 -s /usr/sbin/nologin kriya-browser
      printf '%s\\n' 'Defaults>kriya-browser !use_pty, !lecture, !pam_session, !syslog, env_reset' 'agent ALL=(kriya-browser) NOPASSWD: /opt/upa/tools/web-browser/bin/kriya-browserd' > /etc/sudoers.d/kriya-browser
      chmod 440 /etc/sudoers.d/kriya-browser && visudo -c && install -d -o kriya-browser -g 1000 -m 0750 /var/lib/kriya-browser`);
    check(r.status === 0, 'user, sudoers (visudo -c), /var/lib/kriya-browser', out(r));
  }
  r = sh(`KRIYA_ONE_OWNERS=kept /opt/upa/docker/browser-user ${A}`);
  check(r.status === 0 && /moved the browser profile/.test(r.stderr), 'browser-user moved the 0.4.11 profile', out(r));
  const kb = Number(sh('id -u kriya-browser').stdout);
  const st1 = fs.statSync(PROFILE), ck1 = fs.statSync(`${PROFILE}/Default/Cookies`);
  check(st1.uid === kb && (st1.mode & 0o777) === 0o700 && ck1.uid === kb, `profile kriya-browser's, 0700 (was ${(st1.mode & 0o777).toString(8)})`);
  check(ck1.size === st0.size, 'the cookie store moved in place, not copied or emptied');
  r = sh(`KRIYA_ONE_OWNERS=kept /opt/upa/docker/browser-user ${A}`);
  check(r.status === 0 && !/moved/.test(r.stderr), 'browser-user again: nothing to move (every start)');

  // ------------------------------------------------------------ C. the new tool, as a session calls it
  console.log('— C. the new tool as agent');
  fs.writeFileSync('/shared/private-cv.txt', 'my private cv');
  sh('chown agent:agent /shared/private-cv.txt && chmod 600 /shared/private-cv.txt');
  r = await asUser('agent', script('mcp', `
    const SDK = '/opt/upa/node_modules';
    const { Client } = await import(SDK + '/@modelcontextprotocol/sdk/dist/esm/client/index.js');
    const { StdioClientTransport } = await import(SDK + '/@modelcontextprotocol/sdk/dist/esm/client/stdio.js');
    const c = new Client({ name: 'iso', version: '1' });
    await c.connect(new StdioClientTransport({ command: 'node', args: ['${TOOL}/mcp.mjs'], env: { ...process.env, UPA_SHARED_DIR: '/shared', DOWNLOAD_DIR: '/shared/Downloads', UPA_API: 'http://127.0.0.1:${fake.address().port}', UPA_TOKEN: 't' }, stderr: 'inherit' }));
    const call = async (name, args) => (await c.callTool({ name, arguments: args })).content.map((x) => x.text).join('\\n');
    const res = {};
    await call('browser_open', { url: '${SITE}/whoami' });
    res.whoami = await call('browser_read', {});
    await call('browser_open', { url: '${SITE}/upload' });
    res.upload = await call('browser_upload', { target: 'the CV file input', path: '/shared/private-cv.txt' });
    res.uploaded = await call('browser_read', {});
    await call('browser_open', { url: '${SITE}/download' });
    res.download = await call('browser_act', { instruction: 'click Get the report', grounding: 'dom' });
    console.log(JSON.stringify(res));
    await c.close();
  `));
  let res = {};
  try { res = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
  check(/sid=SIGNED-IN-4711/.test(res.whoami ?? ''), 'the 0.4.11 sign-in (HttpOnly cookie) is still there after the move', out(r));
  check(/got private-cv\.txt my private cv/.test(res.uploaded ?? ''), 'upload of the agent\'s 0600 file from /shared works', `${res.upload}\n${res.uploaded}`);
  const dl = '/shared/Downloads/main/report.txt';
  check(fs.existsSync(dl) && fs.readFileSync(dl, 'utf8') === 'report body 42' && fs.statSync(dl).uid === Number(sh('id -u agent').stdout), 'download lands in /shared/Downloads/main, the agent\'s file', `${res.download}\n${sh('ls -la /shared/Downloads /shared/Downloads/main /var/lib/kriya-browser/transfer/incoming 2>&1').stdout}`);

  // ------------------------------------------------------------ D. isolation
  console.log('— D. isolation');
  const chromes = sh(`pgrep -f -- '--user-data-dir=${PROFILE}'`).stdout.trim().split('\n').filter(Boolean).map(Number);
  check(chromes.length > 0, `Chromium is running (${chromes.length} processes)`);
  const users = new Set(chromes.map((p) => { try { return fs.statSync(`/proc/${p}`).uid; } catch { return null; } }).filter((u) => u !== null));
  check(users.size === 1 && users.has(kb), `every Chromium process runs as kriya-browser (uids: ${[...users].join(',')})`);
  const main = chromes.find((p) => { try { return !/--type=/.test(fs.readFileSync(`/proc/${p}/cmdline`, 'utf8')); } catch { return false; } });
  const cmd = main ? fs.readFileSync(`/proc/${main}/cmdline`, 'utf8').split('\0') : [];
  check(cmd.includes('--remote-debugging-pipe') && !cmd.some((a) => /remote-debugging-port|remote-debugging-address/.test(a)), 'Chromium: --remote-debugging-pipe, no --remote-debugging-port');
  // listening TCP sockets of Chromium's processes (root sees every fd)
  const listen = new Set();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) for (const l of fs.readFileSync(f, 'utf8').split('\n').slice(1)) { const x = l.trim().split(/\s+/); if (x[3] === '0A') listen.add(x[9]); }
  const mine = [];
  for (const p of chromes) { try { for (const fd of fs.readdirSync(`/proc/${p}/fd`)) { const t = fs.readlinkSync(`/proc/${p}/fd/${fd}`); const m = /^socket:\[(\d+)\]$/.exec(t); if (m && listen.has(m[1])) mine.push(`${p}:${m[1]}`); } } catch {} }
  check(mine.length === 0, 'no Chromium process listens on any TCP port', mine.join(' '));
  r = await asUser('agent', script('probe', `
    import fs from 'node:fs';
    import net from 'node:net';
    const res = {};
    const tryRead = (f) => { try { fs.readFileSync(f); return 'READ'; } catch (e) { return e.code; } };
    const tryList = (d) => { try { fs.readdirSync(d); return 'LISTED'; } catch (e) { return e.code; } };
    res.profileList = tryList('${PROFILE}');
    res.cookies = tryRead('${PROFILE}/Default/Cookies');
    res.environ = tryRead('/proc/${main}/environ');
    res.mem = (() => { try { fs.openSync('/proc/${main}/mem', 'r'); return 'OPENED'; } catch (e) { return e.code; } })();
    res.plant = (() => { try { fs.writeFileSync('/var/lib/kriya-browser/fake.sock', 'x'); return 'WROTE'; } catch (e) { return e.code; } })();
    // every listening port on this machine: does any answer as a DevTools endpoint?
    const ports = new Set();
    for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) for (const l of fs.readFileSync(f, 'utf8').split('\\n').slice(1)) { const x = l.trim().split(/\\s+/); if (x[3] === '0A') ports.add(parseInt(x[1].split(':')[1], 16)); }
    res.devtools = [];
    for (const p of ports) { try { const t = await (await fetch('http://127.0.0.1:' + p + '/json/version', { signal: AbortSignal.timeout(1500) })).text(); if (/webSocketDebuggerUrl/.test(t)) res.devtools.push(p); } catch {} }
    res.ports = [...ports];
    // the broker (agent may reach it: the jail hides it from commands) refuses what would leak the profile
    const S = await import('${TOOL}/lib/sockcdp.mjs');
    const place = S.placement('${STATE}');
    res.place = place;
    const b = S.connectUrl(place.socket, 'kriya-browser:browser');
    await new Promise((r, j) => { b.onopen = r; b.onerror = j; });
    const q = new Map(); let n = 0;
    b.onmessage = (e) => { const m = JSON.parse(e.data); if (q.has(m.id)) q.get(m.id)(m); };
    const send = (method, params = {}, sessionId) => new Promise((r) => { const id = ++n; q.set(id, r); b.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
    res.getAll = (await send('Network.getAllCookies')).error?.message;
    res.storage = (await send('Storage.getCookies')).error?.message;
    res.fileTab = (await send('Target.createTarget', { url: 'file://${PROFILE}/Default/Cookies' })).error?.message;
    const { result } = await send('Target.createTarget', { url: 'about:blank' });
    const at = await send('Target.attachToTarget', { targetId: result.targetId, flatten: true });
    const sid = at.result.sessionId;
    res.fileNav = (await send('Page.navigate', { url: 'file:///etc/passwd' }, sid)).error?.message;
    res.chromeNav = (await send('Page.navigate', { url: 'chrome://password-manager/passwords' }, sid)).error?.message;
    res.download = (await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: '${PROFILE}' })).error?.message;
    // a link in the transfer folder pointing at the profile
    const up = place.run + '/transfer/uploads/evil';
    fs.mkdirSync(up, { recursive: true });
    try { fs.symlinkSync('${PROFILE}/Default/Cookies', up + '/c.txt'); } catch {}
    await send('Page.navigate', { url: 'data:text/html,<input type=file id=f>' }, sid);
    await new Promise((r) => setTimeout(r, 500));
    const doc = await send('DOM.getDocument', {}, sid);
    const node = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#f' }, sid);
    res.linkUpload = (await send('DOM.setFileInputFiles', { files: [up + '/c.txt'], nodeId: node.result.nodeId }, sid)).error?.message ?? 'ALLOWED';
    res.profileUpload = (await send('DOM.setFileInputFiles', { files: ['${PROFILE}/Default/Cookies'], nodeId: node.result.nodeId }, sid)).error?.message ?? 'ALLOWED';
    await send('Target.closeTarget', { targetId: result.targetId });
    b.close();
    console.log(JSON.stringify(res));
  `));
  let p = {};
  try { p = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
  check(p.place?.isolated === true && p.place.socket === '/var/lib/kriya-browser/browserd.sock', 'the tool sees the browser isolated, the socket in /var/lib/kriya-browser', out(r));
  check(p.profileList === 'EACCES' && p.cookies === 'EACCES', `agent can't list the profile or read its cookies (${p.profileList}, ${p.cookies})`);
  check(p.environ === 'EACCES' && p.mem === 'EACCES', `agent can't read Chromium's environment or memory (${p.environ}, ${p.mem})`);
  check(p.plant === 'EACCES', `agent can't put a fake browser socket where the server looks (${p.plant})`);
  check(Array.isArray(p.devtools) && p.devtools.length === 0, `no port on this machine answers as a DevTools endpoint (listening: ${p.ports?.join(',') || 'none'})`);
  check(/refused/.test(p.getAll ?? '') && /refused/.test(p.storage ?? ''), 'broker: cookie dumps refused');
  check(/refused/.test(p.fileTab ?? '') && /refused/.test(p.fileNav ?? '') && /refused/.test(p.chromeNav ?? ''), 'broker: file: and chrome: pages refused');
  check(/refused/.test(p.download ?? ''), 'broker: downloads into the profile refused');
  check(/refused/.test(p.linkUpload ?? '') && /refused/.test(p.profileUpload ?? ''), `broker: an upload of the profile (named, or a link to it) refused (${p.linkUpload}; ${p.profileUpload})`);
  // sudo as kriya-browser: only the broker
  r = sh(`setpriv --reuid agent --regid agent --init-groups sudo -n -u kriya-browser /bin/sh -c id 2>&1; echo "rc=$?"`);
  check(/rc=1/.test(r.stdout) && !/uid=991/.test(r.stdout), 'sudo -u kriya-browser /bin/sh: not allowed', r.stdout);
  // parallel-safe: runs as root inside its own throwaway container (isolation.container.sh), never beside other tests
  fs.writeFileSync('/tmp/evil', '#!/bin/sh\ntouch /tmp/evil-ran\n');
  sh('chown agent:agent /tmp/evil && chmod 755 /tmp/evil');
  r = sh(`setpriv --reuid agent --regid agent --init-groups sudo -n -u kriya-browser ${TOOL}/bin/kriya-browserd '{"state":"/tmp/agent-state","exe":"/tmp/evil"}' 2>&1; echo "rc=$?"`);
  check(!fs.existsSync('/tmp/evil-ran') && /not this user|no profile/.test(r.stdout), 'the broker as kriya-browser refuses a state and a program of the caller\'s choice', r.stdout);
  r = sh(`setpriv --reuid agent --regid agent --init-groups sudo -n -u kriya-browser ${TOOL}/bin/kriya-browserd '{"state":"${STATE}","exe":"/tmp/evil"}' 2>&1; echo "rc=$?"`);
  check(!fs.existsSync('/tmp/evil-ran') && /already running/.test(r.stdout), 'a second broker on the real profile: "already running", nothing run', r.stdout);
  r = await asUser('upa', script('upa', `const S = await import('${TOOL}/lib/sockcdp.mjs'); const v = await S.jsonRequest(S.placement('${STATE}').socket, '/json/version'); console.log(v.Browser);`));
  check(r.status === 0 && /Chrome|Chromium/.test(r.stdout), 'the agent server\'s user (upa) reaches the broker (vault fills, OTP)', out(r));

  // ------------------------------------------------------------ E. restart, display, sound
  console.log('— E. restart, virtual display, PulseAudio');
  r = await asUser('agent', script('restart', `
    const B = await import('${TOOL}/lib/browser.mjs');
    await B.stopBrowser();
    await B.ensureBrowser();
    const pg = await B.sessionPage('main');
    const c = await B.CDP.connect(pg.webSocketDebuggerUrl);
    await c.send('Page.navigate', { url: '${SITE}/whoami' });
    await B.sleep(1000);
    const t1 = (await c.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })).result.value;
    c.close();
    await B.restartBrowser({ display: 'virtual' });
    const e = B.engineState();
    const pg2 = await B.sessionPage('main');
    const c2 = await B.CDP.connect(pg2.webSocketDebuggerUrl);
    const t2 = (await c2.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })).result.value;
    c2.close();
    console.log(JSON.stringify({ t1, t2, display: e.display, isolated: e.isolated }));
  `));
  let e = {};
  try { e = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
  check(/SIGNED-IN-4711/.test(e.t1 ?? ''), 'after a browser restart (as kriya-browser) the sign-in is still there', out(r));
  check(e.display === 'virtual' && e.isolated === true && /SIGNED-IN-4711/.test(e.t2 ?? ''), 'the virtual display (Xvfb, the agent\'s) works for Chromium as kriya-browser', out(r));
  r = sh(`setpriv --reuid kriya-browser --regid agent --init-groups env HOME=/var/lib/kriya-browser/home PULSE_SERVER=unix:${STATE}/run/pulse/native pactl info 2>&1 | head -12`);
  check(/Server Name/.test(r.stdout), 'PulseAudio (the agent\'s) answers kriya-browser (live view sound)', r.stdout);
  await asUser('agent', script('stop', `const B = await import('${TOOL}/lib/browser.mjs'); await B.stopBrowser();`));

  // ------------------------------------------------------------ F. a folder that doesn't keep owners
  console.log('— F. no file owners kept (Mac/Windows file sharing): Chromium as agent, over the pipe');
  r = sh(`KRIYA_ONE_OWNERS=lost /opt/upa/docker/browser-user ${A}`);
  check(fs.statSync(PROFILE).uid === Number(sh('id -u agent').stdout), 'browser-user gave the profile back to agent', out(r));
  r = await asUser('agent', script('legacy', `
    const B = await import('${TOOL}/lib/browser.mjs');
    await B.ensureBrowser();
    const pg = await B.sessionPage('main');
    const c = await B.CDP.connect(pg.webSocketDebuggerUrl);
    await c.send('Page.navigate', { url: '${SITE}/whoami' });
    await B.sleep(1000);
    const t = (await c.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })).result.value;
    c.close();
    const e = B.engineState();
    await B.stopBrowser();
    console.log(JSON.stringify({ t, isolated: e.isolated, why: e.isolation, socket: B.where().socket }));
  `));
  let l = {};
  try { l = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
  check(l.isolated === false && /SIGNED-IN-4711/.test(l.t ?? '') && l.socket.startsWith(STATE), `Chromium as agent (${l.why}); the sign-in still there`, out(r));
} catch (err) {
  check(false, 'no exception', err.stack);
} finally {
  site.close();
  fake.close();
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
