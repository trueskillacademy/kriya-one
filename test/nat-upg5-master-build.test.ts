// NAT-UPG5 (Mac RC3, P3): after an upgrade the master's tmux session survives by design, and so do its tool MCP
// children (web-browser and six more) running the OLD build until the session restarts. Now Session.ensure() records
// the build that started the session, and the master loop restarts it, between turns, when this server is another
// build: only while it is idle (never mid-turn, never while it asks the user something); a busy session is looked at
// again every 30 s.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('upa-upg5-');
process.env.UPA_HOME = path.join(ROOT, 'home');
const SOCKET = `upa-upg5-${process.pid}`;
process.env.UPA_TMUX_SOCKET = SOCKET;
process.env.KRIYA_SESSION_HOST = 'tmux';

const { buildRestartPlan, restartForNewBuild } = await import('../server/buildrestart.ts');

const OLD = '0.5.0+e3285d9b8a33.20261213T053719Z';
const NEW = '0.5.1+d81be7f00000.20261214T090000Z';

function fakeSession(o: { server?: string | null; exists?: boolean; status?: string; busy?: boolean; build?: string | null; turn?: unknown; kill?: () => Promise<void> } = {}) {
  const s = {
    kills: 0,
    exists: o.exists ?? true,
    status: o.status ?? 'idle',
    isBusy: o.busy ?? false,
    record: { build: o.build, server: o.server, turn: o.turn ?? null } as { build?: string | null; server?: string | null; turn: unknown },
    async read() {
      return { exists: s.exists, status: s.status };
    },
    async kill() {
      s.kills++;
      await o.kill?.();
    },
  };
  return s;
}

describe('NAT-UPG5 buildRestartPlan: restart the master session on a new build, only when it is idle', () => {
  test('a session started by the old build, idle → restart', () => {
    assert.equal(buildRestartPlan({ current: NEW, recorded: OLD, exists: true, status: 'idle', busy: false }).action, 'restart');
    assert.equal(buildRestartPlan({ current: NEW, recorded: OLD, exists: true, status: 'exited', busy: false }).action, 'restart');
  });
  test('a session from before 0.5.1 (no build recorded) is from an older build → restart when idle', () => {
    const p = buildRestartPlan({ current: NEW, recorded: undefined, exists: true, status: 'idle', busy: false });
    assert.equal(p.action, 'restart');
    assert.match(p.why, /older than 0\.5\.1/);
  });
  test('never mid-turn, never while it asks the user, never while starting → wait', () => {
    for (const status of ['working', 'attention', 'starting']) assert.equal(buildRestartPlan({ current: NEW, recorded: OLD, exists: true, status, busy: false }).action, 'wait', status);
    assert.equal(buildRestartPlan({ current: NEW, recorded: OLD, exists: true, status: 'idle', busy: true }).action, 'wait', 'the server is in a turn on it');
  });
  test('same build, no session, or a dev checkout (no build id) → nothing', () => {
    assert.equal(buildRestartPlan({ current: NEW, recorded: NEW, exists: true, status: 'idle', busy: false }).action, 'none');
    assert.equal(buildRestartPlan({ current: NEW, recorded: OLD, exists: false, status: 'exited', busy: false }).action, 'none');
    assert.equal(buildRestartPlan({ current: null, recorded: OLD, exists: true, status: 'idle', busy: false }).action, 'none');
  });
});

describe('NAT-UPG5 restartForNewBuild: one look from the master loop', () => {
  test('idle on the old build: the session is ended once (the loop starts it again on this build), and it says why', async () => {
    const s = fakeSession({ build: OLD });
    const log: string[] = [];
    assert.equal(await restartForNewBuild(s, NEW, (l) => log.push(l)), 'restart');
    assert.equal(s.kills, 1);
    assert.match(log.join('\n'), new RegExp(`runs build ${OLD.replace(/[.+]/g, '\\$&')}, this server is ${NEW.replace(/[.+]/g, '\\$&')}: restarting it \\(idle\\)`));
  });
  test('mid-turn (a turn in flight in the record, or the screen working): waits, then restarts once the turn is over', async () => {
    const s = fakeSession({ build: OLD, status: 'working', turn: { sentAt: 1, transcriptOffset: 0 } });
    assert.equal(await restartForNewBuild(s, NEW, () => {}), 'wait');
    s.record.turn = null;
    assert.equal(await restartForNewBuild(s, NEW, () => {}), 'wait', 'the screen still says working');
    s.status = 'idle';
    assert.equal(await restartForNewBuild(s, NEW, () => {}), 'restart');
    assert.equal(s.kills, 1);
  });
  test('this build already: nothing, the session is left alone', async () => {
    const s = fakeSession({ build: NEW });
    assert.equal(await restartForNewBuild(s, NEW, () => {}), 'none');
    assert.equal(s.kills, 0);
  });
});

// 0.5.9: in the native guard the tools are linked through the Kriya server (toolbroker.ts), so a plain restart of Kriya, on
// the same build, ended every link: the session went on with no browser, mail or desktop control until something restarted it.
describe('a restart of Kriya on the same build: the session whose tools were linked through the server before restarts, idle', () => {
  test('idle → restarted once, and it says why; mid-turn → waits', async () => {
    const s = fakeSession({ build: NEW, server: 'before' });
    const log: string[] = [];
    assert.equal(await restartForNewBuild(s, NEW, (l) => log.push(l), 'now'), 'restart');
    assert.equal(s.kills, 1);
    assert.match(log.join(), /its tools were linked through the Kriya server before this one/);
    assert.equal(await restartForNewBuild(fakeSession({ build: NEW, server: 'before', status: 'working' }), NEW, () => {}, 'now'), 'wait');
    assert.equal(await restartForNewBuild(fakeSession({ server: 'before' }), null, () => {}, 'now'), 'restart', 'a source checkout as well');
  });
  test('started by this server, or its tools are its own children (no links) → left alone', async () => {
    for (const server of ['now', null, undefined]) assert.equal(await restartForNewBuild(fakeSession({ build: NEW, server }), NEW, () => {}, 'now'), 'none', String(server));
  });
  test('Session: ensure() writes down the server; a turn (a worker\'s too) starts a session with ended links again', () => {
    const src = fs.readFileSync(path.join(REPO, 'server/session.ts'), 'utf8');
    assert.match(src, /rec\.server = linked \? SERVER_ID : null;/);
    assert.match(src, /if \(linksEnded\(this\.record\)\) await killSession\(this\.tmuxName\);\s*\n\s*await this\.ensure\(spec\);/);
  });
});

describe('NAT-UPG5 wiring: Session.ensure records the build; the master loop looks between turns', () => {
  const read = (f: string) => fs.readFileSync(path.join(REPO, f), 'utf8');
  test('Session.ensure stores config.build with the config hash; SessionRecord has build', () => {
    assert.match(read('server/session.ts'), /rec\.configHash = hash;\s*\n\s*rec\.build = config\.build;/);
    assert.match(read('server/store.ts'), /interface SessionRecord \{[\s\S]*?\n {2}build\?: string \| null;\n\}/);
  });
  test('the loop: after a turn in flight ended, before the next inbox item; a busy session is looked at again', () => {
    const m = read('server/master.ts');
    const loop = m.slice(m.indexOf('async function loop()'), m.indexOf('/** Why the assistant could not start its turn'));
    const inflight = loop.indexOf('await runTurn(null);');
    // NAT-UPD2: a first look (it only says "once it is idle") before the turn in flight; the one that restarts is after it.
    const look = loop.indexOf('const a = await restartForNewBuild(masterSession, config.build, buildLog)');
    const inbox = loop.indexOf('if (store.state.inbox.length && agentsOn())');
    assert.ok(inflight > 0 && look > inflight && inbox > look, `order: in flight ${inflight}, look ${look}, inbox ${inbox}`);
    assert.match(loop, /if \(a === 'restart'\) \{\s*warm = false;\s*continue;/);
    assert.match(m, /setInterval\(\(\) => buildLook && kickMaster\(\), RETRY_MS\)\.unref\(\)/);
  });
});

const tmuxBin = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim();
describe('NAT-UPG5 for real (tmux): the restart ends the old session and the tool processes under it', { skip: !tmuxBin ? 'no tmux' : false }, () => {
  after(() => spawnSync('tmux', ['-L', SOCKET, 'kill-server']));
  test('a master session with two "MCP" children on the old build: idle → both children are gone after the restart', async () => {
    const tmux = await import('../server/tmux.ts');
    const pids = path.join(ROOT, 'mcp.pids');
    // The pane: a "claude" with two stdio MCP servers under it (the old build's code): like real ones, each ends when
    // its stdin closes, i.e. when the engine that talks to it is gone.
    const mcp = `process.stdin.resume();process.stdin.on('end',()=>process.exit(0));setInterval(()=>{},1e6)`;
    const claude = `const c=require('child_process');const a=[1,2].map(()=>c.spawn(process.execPath,['-e',${JSON.stringify(mcp)}],{stdio:['pipe','ignore','ignore']}));require('fs').writeFileSync(${JSON.stringify(pids)},a.map(x=>x.pid).join(' '));setInterval(()=>{},1e6)`;
    const script = path.join(ROOT, 'claude.js');
    fs.writeFileSync(script, claude);
    const cmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`;
    assert.equal(spawnSync('tmux', ['-L', SOCKET, 'new-session', '-d', '-s', 'upa-master', cmd]).status, 0);
    const t0 = Date.now();
    while (!fs.existsSync(pids) && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 100));
    const kids = fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number);
    const alive = (p: number) => {
      try {
        process.kill(p, 0);
        return true;
      } catch {
        return false;
      }
    };
    assert.ok(kids.every(alive));
    const s = {
      isBusy: false,
      record: { build: OLD, turn: null },
      read: async () => ({ exists: await tmux.hasSession('upa-master'), status: 'idle' }),
      kill: async () => void (await tmux.killSession('upa-master')),
    };
    assert.equal(await restartForNewBuild(s, NEW, () => {}), 'restart');
    assert.equal(await tmux.hasSession('upa-master'), false);
    const t1 = Date.now();
    while (kids.some(alive) && Date.now() - t1 < 5000) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(kids.filter(alive), [], 'the old build\'s MCP processes are gone');
    assert.equal(await restartForNewBuild({ ...s, read: async () => ({ exists: await tmux.hasSession('upa-master'), status: 'exited' }) }, NEW, () => {}), 'none', 'no session: nothing more');
  });
});
