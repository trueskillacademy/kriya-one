// NAT-RB2 (0.5.7 RC, Desk x86 gate): Settings → "Roll back to 0.5.6" under systemd --user brought the data back but
// the instance came back as 0.5.7. install.sh --rollback (and install.sh's own rollback after a new version that never
// answers) puts the light backup back FIRST — kriya-one.env included, so it already names app/0.5.6 — and then runs
// `kriya-native.sh restart --app-root app/0.5.6`. NAT-UPG2's "kriya-one.env ran another app folder → install" saw no
// change, so `restart` only started the unit, whose ExecStart still ran app/0.5.7. The PID mode starts from
// --app-root itself, which is why only the systemd mode showed it.
//
// The fix: `restart --app-root X` rewrites the unit (the plist on macOS) whenever it runs another app folder than X,
// whatever kriya-one.env says.
//
// Real: kriya-native.sh. Stand-ins: systemctl (on PATH: it "starts" the app folder the unit's ExecStart names, and
// logs every start with that ExecStart), and two minimal app folders (native-start.mjs prints a unit like the real
// one with --print-unit, else serves /healthz naming its version).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-rb2-');

const SYSTEMCTL = `#!/bin/sh
# a stand-in for systemctl --user: the unit's ExecStart decides which app folder "runs"
[ "$1" = --user ] && shift
echo "systemctl $*" >>"$RB2_STATE/calls.log"
unitf() { printf '%s/systemd/user/%s\\n' "$XDG_CONFIG_HOME" "$1"; }
case "$1" in
  show-environment|daemon-reload|enable|reset-failed|is-enabled) exit 0 ;;
  start)
    uf=$(unitf "$2")
    exe=$(sed -n 's/^ExecStart=//p' "$uf")
    echo "start $exe" >>"$RB2_STATE/starts.log"
    main=\${exe##* }
    app=\${main%/server/main.ts}
    port=$(sed -n 's/^Environment=KRIYA_ONE_PORT=//p' "$uf")
    nohup node "$app/scripts/native-start.mjs" --port "$port" >/dev/null 2>&1 &
    echo $! >"$RB2_STATE/pid" ;;
  stop)
    [ ! -f "$RB2_STATE/pid" ] || { kill "$(cat "$RB2_STATE/pid")" 2>/dev/null; rm -f "$RB2_STATE/pid"; sleep 0.3; } ;;
esac
exit 0
`;

/** A minimal app folder: --print-unit prints a unit with the real one's app-root lines; otherwise it serves /healthz. */
function miniApp(dir: string, version: string) {
  fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'deploy', 'one'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server', 'main.ts'), '');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'kriya-one', version }));
  fs.writeFileSync(
    path.join(dir, 'scripts', 'native-start.mjs'),
    `import http from 'node:http'; import path from 'node:path';
const a = process.argv.slice(2); const port = Number(a[a.indexOf('--port') + 1]);
const root = path.resolve(import.meta.dirname, '..');
if (a.includes('--print-unit')) {
  process.stdout.write(['[Unit]', 'StartLimitBurst=10', 'ConditionPathExists=' + path.join(root, 'server', 'main.ts'), '', '[Service]',
    'Environment=KRIYA_APP_ROOT=' + root, 'Environment=KRIYA_ONE_PORT=' + port,
    'ExecStart=' + process.execPath + ' ' + path.join(root, 'server', 'main.ts'), ''].join('\\n'));
} else {
  http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ ok: true, runtime: 'native', version: ${JSON.stringify(version)}, root })); }).listen(port, '127.0.0.1');
}
`,
  );
  fs.copyFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), path.join(dir, 'deploy', 'one', 'kriya-native.sh'));
  return dir;
}

async function healthVersion(port: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (r.ok) return (await r.json()).version;
    } catch {}
    await new Promise((res) => setTimeout(res, 100));
  }
  return 'no answer';
}

const state = path.join(ROOT, 'state');
after(() => {
  const pf = path.join(state, 'pid');
  if (fs.existsSync(pf)) try { process.kill(Number(fs.readFileSync(pf, 'utf8'))); } catch {}
});

describe('NAT-RB2 kriya-native.sh restart under systemd --user: the unit follows --app-root', { skip: process.platform === 'win32' }, () => {
  test('a rollback that restored kriya-one.env first still brings back the app it names (unit ExecStart rewritten)', { timeout: 90_000 }, async () => {
    const kdir = path.join(ROOT, 'Kriya');
    const v056 = miniApp(path.join(kdir, 'app', '0.5.6'), '0.5.6');
    const v057 = miniApp(path.join(kdir, 'app', '0.5.7'), '0.5.7');
    const bin = path.join(ROOT, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(bin, 'systemctl'), SYSTEMCTL, { mode: 0o755 });
    const xdg = path.join(ROOT, 'config');
    const port = await installerPort();
    const tmuxDir = fs.mkdtempSync(fs.existsSync('/tmp') ? '/tmp/rb2-' : path.join(ROOT, 'tmux-'));
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      XDG_CONFIG_HOME: xdg,
      RB2_STATE: state,
      KRIYA_NATIVE_OS: 'Linux',
      KRIYA_NO_OPEN: '1',
      KRIYA_NO_NODE_DOWNLOAD: '1',
      KRIYA_NO_BROWSER_INSTALL: '1',
      KRIYA_LAUNCH_AGENTS_DIR: path.join(ROOT, 'LaunchAgents'),
      TMUX_TMPDIR: tmuxDir,
    };
    const unit = path.join(xdg, 'systemd', 'user', 'kriya-one-t2-rb2.service');
    const envFile = path.join(kdir, 't2-rb2', 'kriya-one.env');
    const execStart = () => fs.readFileSync(unit, 'utf8').match(/^ExecStart=.* (.*)$/m)?.[1];
    const sh = (app: string, ...a: string[]) =>
      spawnSync('sh', [path.join(app, 'deploy', 'one', 'kriya-native.sh'), ...a, '--name', 't2-rb2', '--port', String(port), '--data', kdir, '--app-root', app, '--unguarded', '--no-open'], { encoding: 'utf8', env, timeout: 60_000 });
    try {
      const inst = sh(v056, 'install');
      assert.equal(inst.status, 0, inst.stderr + inst.stdout);
      assert.equal(await healthVersion(port), '0.5.6');
      assert.equal(execStart(), path.join(v056, 'server', 'main.ts'));
      const env056 = fs.readFileSync(envFile, 'utf8');

      // the upgrade: install.sh restarts from the new app folder (NAT-UPG2 installs it again: env + unit)
      const up = sh(v057, 'restart');
      assert.equal(up.status, 0, up.stderr + up.stdout);
      assert.equal(await healthVersion(port), '0.5.7');
      assert.equal(execStart(), path.join(v057, 'server', 'main.ts'));

      // the rollback: stop, the light backup puts kriya-one.env (app/0.5.6) back, then restart --app-root app/0.5.6
      const stop = sh(v057, 'stop');
      assert.equal(stop.status, 0, stop.stderr);
      fs.writeFileSync(envFile, env056);
      const rb = sh(v056, 'restart');
      assert.equal(rb.status, 0, rb.stderr + rb.stdout);
      assert.equal(execStart(), path.join(v056, 'server', 'main.ts'), `the unit still runs another app:\n${fs.readFileSync(unit, 'utf8')}`);
      assert.equal(await healthVersion(port), '0.5.6', fs.readFileSync(path.join(state, 'starts.log'), 'utf8'));
      assert.match(rb.stdout + rb.stderr, /NAT-RB2: the systemd unit ran .*0\.5\.7.*; now .*0\.5\.6/);
      assert.match(fs.readFileSync(envFile, 'utf8'), new RegExp(`^KRIYA_APP_ROOT=${v056.replace(/[.]/g, '\\.')}$`, 'm'));

      // the same folder again: a plain restart, the unit is not rewritten
      const again = sh(v056, 'restart');
      assert.equal(again.status, 0, again.stderr);
      assert.doesNotMatch(again.stdout + again.stderr, /NAT-RB2|NAT-UPG2: kriya-one\.env ran/);
      assert.equal(await healthVersion(port), '0.5.6');
    } finally {
      sh(v056, 'stop');
      fs.rmSync(tmuxDir, { recursive: true, force: true });
    }
  });
});
