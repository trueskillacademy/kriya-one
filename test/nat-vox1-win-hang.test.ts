// NAT-VOX1: the Windows real-device findings from oldwindows (Windows 10 19045, 3.6 GB RAM, ~1 GB free, slow CPU),
// Kriya One 0.4.19+752c2be. The real logs are in test/fixtures/oldwindows-vox1/ (copied from
// /shared/host-jobs/oldwin-hang-logs/logs/):
//   - voice-autosetup.json: state error, backend onnx, asr moonshine-tiny, tts supertonic-3, note "fetch failed";
//     moonshine-tiny was left partly downloaded. Reproduced on the Linux build machine with the real VoiceHost + ONNX daemon
//     (low-RAM profile, Hugging Face behind a 250 KB/s proxy): the same file, byte for byte in its fields, after 132 s.
//     Cause: the main server's idle timer (low-RAM profile: 2 min) stopped the voice daemon in the middle of its
//     model download, because autoSetup's warmup did not count as voice use; the main server's fetch to the daemon
//     then failed with undici's bare "fetch failed", and the saved error was never tried again;
//   - kriya-native.log: "node (pid 4028) exited with code  after 2610 s" (blank code), "schtasks … ERROR: Value for
//     '/TR' option cannot be more than 261 character(s)" (the logon task always fell back to the Startup folder);
//   - server.log held only the run after Restart server: the run before it, with the voice failure, was overwritten;
//   - server.err.log: "skills: the plugin folder: EEXIST: file already exists, symlink …", repeated;
//   - shell.log: the backend answered at the app's reopen; no way for the shell to restart one that runs but hangs.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(REPO, 'test', 'fixtures', 'oldwindows-vox1');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-nat-vox1-'));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
process.env.UPA_HOME = path.join(tmpRoot, 'agent');
fs.mkdirSync(process.env.UPA_HOME, { recursive: true });

const { VoiceHost, detectVoiceCapabilities, AUTO_SETUP_MAX_TRIES } = await import('../server/voicehost.ts');
type VoiceBackend = import('../server/voicehost.ts').VoiceBackend;
const voiceModels = await import('../server/voicemodels.ts');
const skills = await import('../server/skills.ts');
const { paths } = await import('../server/config.ts');
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);

const oldwinSetup = JSON.parse(fs.readFileSync(path.join(FIX, 'voice-autosetup.json'), 'utf8'));
// oldwindows: Windows 10 x64, 3.6 GB, Intel(R) HD Graphics (Settings → How voice runs here, screen-1508.png).
const oldwinCaps = detectVoiceCapabilities({
  platform: 'win32',
  arch: 'x64',
  totalMemBytes: 3.6 * 1024 ** 3,
  cpuCount: 4,
  probeGpu: () => ({ available: true, kind: 'directml', name: 'Intel(R) HD Graphics' }),
});

/** undici's error when the process at the other end goes away mid-request (what the main server saw). */
const fetchFailed = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });

/**
 * A voice daemon as the main server sees it: warmup takes `warmMs` (the model download on a slow PC), and a stop()
 * in the middle ends the call the way the real one does, with "fetch failed".
 */
function daemonBackend(opts: { warmMs: number }) {
  const pending = new Set<(e: Error) => void>();
  const b = {
    id: 'onnx' as const,
    label: 'ONNX Runtime',
    version: 'v1.31.1',
    running: false,
    stops: [] as string[],
    warmed: [] as string[],
    isInstalled: () => true,
    isRunning: () => b.running,
    pid: () => (b.running ? 4242 : null),
    url: () => 'http://127.0.0.1:19999',
    async start() {
      b.running = true;
    },
    async health() {
      return { ok: true, running: b.running, backend: 'onnx' as const, version: 'v1.31.1', pid: 4242, rssMb: 48, ep: 'cpu', ramProfile: 'low' as const, loaded: [], idleExitInS: 120 };
    },
    models: async () => [],
    voices: async () => ({ voices: [], default: null }),
    transcribe: async () => ({ text: 'ok', ms: 1 }),
    tts: async () => ({ audio: Buffer.alloc(100), type: 'audio/wav', ms: 1 }),
    warmup(req: { asr?: string; tts?: string }) {
      if (!b.running) return Promise.reject(fetchFailed());
      return new Promise<{ ok: boolean; loaded: string[]; rssMb: number }>((resolve, reject) => {
        const t = setTimeout(() => {
          pending.delete(fail);
          b.warmed.push(req.asr ?? req.tts ?? '');
          resolve({ ok: true, loaded: [], rssMb: 60 });
        }, opts.warmMs);
        const fail = (e: Error) => (clearTimeout(t), reject(e));
        pending.add(fail);
      });
    },
    unload: async () => ({ ok: true, unloaded: [], rssMb: 12 }),
    async stop(why = '') {
      b.stops.push(why);
      b.running = false;
      for (const f of pending) f(fetchFailed());
      pending.clear();
    },
    stopSync() {
      b.running = false;
    },
  };
  return b;
}

// ---------------------------------------------------------------- 1. the voice setup's "fetch failed"

describe('NAT-VOX1 voice setup on a low-RAM PC: the idle timer never stops the daemon under its download', () => {
  test('the oldwindows run: models download for longer than the idle timeout → ready, the daemon never stopped', async () => {
    assert.equal(oldwinCaps.recommendedBackend, 'onnx');
    assert.equal(oldwinCaps.ramProfile, 'low');
    // The low-RAM profile's 2 min idle timer, scaled down; the download takes 4× as long.
    const host = new VoiceHost({ detectCaps: () => oldwinCaps, env: {}, softIdleMs: 30, hardIdleMs: 60 });
    const d = daemonBackend({ warmMs: 250 });
    host.registerBackend(d as unknown as VoiceBackend);
    const stateFile = path.join(tmpRoot, 'vox1-ready.json');
    const st = await host.autoSetup({ runtime: 'native', stateFile, installBackend: async () => {}, warmupModels: true, runSelfTest: false, asrModel: oldwinSetup.models.asr, ttsModel: oldwinSetup.models.tts });
    assert.deepEqual(d.stops, [], `the daemon was stopped mid-setup (${d.stops.join(', ')}): the oldwindows "fetch failed"`);
    assert.equal(st.state, 'ready', `setup ended "${st.note}"`);
    assert.deepEqual(d.warmed, ['moonshine-tiny', 'supertonic-3']);
    // Afterwards the idle timers are armed again: an idle daemon still sleeps (0 MB) as before.
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(d.running, false, 'idle after setup: stopped by the idle timer');
    assert.match(d.stops[0] ?? '', /^no voice use for /);
  });

  test('a failure records the exact error (step, model, URL, file, code) in voice-autosetup.json and server.log', async () => {
    const host = new VoiceHost({ detectCaps: () => oldwinCaps, env: {}, softIdleMs: 60_000, hardIdleMs: 120_000 });
    const d = daemonBackend({ warmMs: 10 });
    const url = 'https://huggingface.co/onnx-community/moonshine-tiny-ONNX/resolve/a6da1241cd305dcd64eab1edbd615f2bb9aabb95/onnx/decoder_model_merged_quantized.onnx';
    d.warmup = async () => {
      throw Object.assign(new Error(`moonshine-tiny: onnx-community/moonshine-tiny-ONNX/onnx/decoder_model_merged_quantized.onnx: the download broke off: fetch failed: read ECONNRESET (${url})`), { status: 502, url, file: 'onnx/decoder_model_merged_quantized.onnx', code: 'ECONNRESET', retryable: true });
    };
    host.registerBackend(d as unknown as VoiceBackend);
    const stateFile = path.join(tmpRoot, 'vox1-error.json');
    const logged: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logged.push(a.join(' '));
    try {
      await host.autoSetup({ runtime: 'native', stateFile, installBackend: async () => {}, warmupModels: true, runSelfTest: false, asrModel: 'moonshine-tiny', ttsModel: 'supertonic-3' });
    } finally {
      console.error = orig;
    }
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(saved.state, 'error');
    assert.deepEqual(saved.error, { stage: 'models', message: saved.note, model: 'moonshine-tiny', url, file: 'onnx/decoder_model_merged_quantized.onnx', status: 502, code: 'ECONNRESET', retryable: true });
    assert.equal(saved.tries, 1);
    assert.ok(logged.some((l) => l.startsWith('voice setup: failed while preparing moonshine-tiny: ') && l.includes('[ECONNRESET]') && l.includes(`url=${url}`)), logged.join('\n'));
  });

  test('the saved oldwindows error ("fetch failed") is tried again at the next start, at most AUTO_SETUP_MAX_TRIES runs, never twice in one run', async () => {
    const stateFile = path.join(tmpRoot, 'vox1-retry.json');
    fs.writeFileSync(stateFile, JSON.stringify(oldwinSetup)); // the real file: no "error", no "tries" (0.4.19)
    const boot = async (failWith?: Error) => {
      const host = new VoiceHost({ detectCaps: () => oldwinCaps, env: {}, softIdleMs: 60_000, hardIdleMs: 120_000 });
      const d = daemonBackend({ warmMs: 5 });
      let calls = 0;
      if (failWith) d.warmup = async () => (calls++, Promise.reject(failWith));
      host.registerBackend(d as unknown as VoiceBackend);
      const o = { runtime: 'native' as const, stateFile, installBackend: async () => {}, warmupModels: true, runSelfTest: false, asrModel: 'moonshine-tiny', ttsModel: 'supertonic-3' };
      const first = await host.autoSetup(o);
      const again = await host.autoSetup(o); // the same run: the saved state, no new try
      return { first, again, ran: d.warmed.length + calls };
    };
    const quiet = console.error;
    const quietLog = console.log;
    console.error = () => {};
    console.log = () => {};
    try {
      const b1 = await boot(fetchFailed());
      assert.equal(b1.ran, 1, 'the 0.4.19 file with "fetch failed" is tried again at the next start');
      assert.equal(b1.first.state, 'error');
      assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).tries, 2);
      assert.equal(b1.again.state, 'error');
      const b2 = await boot(fetchFailed());
      assert.equal(b2.ran, 1);
      assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).tries, AUTO_SETUP_MAX_TRIES);
      const b3 = await boot(fetchFailed());
      assert.equal(b3.ran, 0, `after ${AUTO_SETUP_MAX_TRIES} runs it waits for Settings → Voice → retry`);
      // A setup error that is not worth repeating (a model the engine can't load) is not retried either.
      fs.writeFileSync(stateFile, JSON.stringify({ ...oldwinSetup, note: 'voicedaemon /v1/warmup HTTP 400: unknown model', tries: 1 }));
      assert.equal((await boot()).ran, 0);
      // A good run after a retry: ready, and it stays ready.
      fs.writeFileSync(stateFile, JSON.stringify(oldwinSetup));
      const ok = await boot();
      assert.equal(ok.first.state, 'ready');
    } finally {
      console.error = quiet;
      console.log = quietLog;
    }
  });
});

// ---------------------------------------------------------------- 2. the model mirror: resumable, stall-timed, exact errors

describe('NAT-VOX1 voice model downloads: resume, stall timeout, retries, the exact error', () => {
  const REPO_ID = 'onnx-community/moonshine-tiny-ONNX';
  const REV = voiceModels.REVISIONS[REPO_ID]!;
  const FILE = 'onnx/decoder_model_merged_quantized.onnx';
  const body = crypto.randomBytes(256 * 1024);
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  let server: http.Server;
  let base = '';
  const asked: { range?: string }[] = [];
  let mode: 'cut-once' | 'stall-once' | 'ok' | '503' = 'ok';
  let served = 0;
  const saved = { ...voiceModels.limits };

  const start = async () => {
    server = http.createServer((req, res) => {
      const u = req.url ?? '';
      if (u.startsWith(`/api/models/${REPO_ID}/tree/${REV}`)) {
        const rest = u.slice(`/api/models/${REPO_ID}/tree/${REV}`.length);
        const list = rest === '' ? [{ type: 'directory', path: 'onnx', size: 0 }] : [{ type: 'file', path: FILE, size: body.length, lfs: { oid: sha } }];
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(list));
      }
      if (u === `/${REPO_ID}/resolve/${REV}/${FILE}`) {
        asked.push({ range: req.headers.range });
        served++;
        if (mode === '503') return res.writeHead(503).end('busy');
        const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
        const part = body.subarray(from);
        res.writeHead(from ? 206 : 200, { 'content-length': String(part.length), ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}) });
        if (served === 1 && mode === 'cut-once') {
          res.write(part.subarray(0, 100_000));
          setTimeout(() => res.socket?.destroy(), 30); // a connection that drops mid-file (a flaky link)
          return;
        }
        if (served === 1 && mode === 'stall-once') {
          res.write(part.subarray(0, 50_000)); // and then nothing
          return;
        }
        return res.end(part);
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    process.env.UPA_VOICE_MODEL_UPSTREAM = base;
  };
  const fresh = (name: string) => {
    const root = path.join(tmpRoot, `mirror-${name}`);
    voiceModels.setRoot(root);
    asked.length = 0;
    served = 0;
    return path.join(root, REPO_ID, REV, FILE);
  };
  after(() => {
    server?.closeAllConnections?.();
    server?.close();
    Object.assign(voiceModels.limits, saved);
    delete process.env.UPA_VOICE_MODEL_UPSTREAM;
  });

  test('a connection that drops mid-file resumes with a Range request and the file checks out', async () => {
    await start();
    Object.assign(voiceModels.limits, { retryBaseMs: 10, stallMs: 2_000 });
    mode = 'cut-once';
    const dest = fresh('cut');
    const quiet = console.error;
    console.error = () => {};
    try {
      assert.equal(await voiceModels.ensureFile(REPO_ID, REV, FILE), dest);
    } finally {
      console.error = quiet;
    }
    assert.deepEqual(fs.readFileSync(dest), body);
    assert.equal(asked.length, 2);
    assert.equal(asked[0]!.range, undefined);
    assert.match(asked[1]!.range ?? '', /^bytes=\d+-$/, 'the second request resumes');
    assert.ok(Number(/\d+/.exec(asked[1]!.range!)![0]) >= 100_000 - 1, asked[1]!.range);
  });

  test('a download left by a daemon that was stopped (its pid gone, oldwindows) resumes, not starts over', async () => {
    mode = 'ok';
    const dest = fresh('adopt');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // A pid that is not running: the daemon Kriya stopped mid-file.
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(`${dest}.${dead}.part`, body.subarray(0, 123_456));
    assert.equal(await voiceModels.ensureFile(REPO_ID, REV, FILE), dest);
    assert.deepEqual(fs.readFileSync(dest), body);
    assert.deepEqual(asked, [{ range: 'bytes=123456-' }]);
    assert.deepEqual(fs.readdirSync(path.dirname(dest)).filter((f) => f.endsWith('.part')), []);
  });

  test('a download that stops sending is given up after stallMs (no 30 min wait) and tried again', async () => {
    Object.assign(voiceModels.limits, { retryBaseMs: 10, stallMs: 300 });
    mode = 'stall-once';
    const dest = fresh('stall');
    const t0 = Date.now();
    const quiet = console.error;
    const lines: string[] = [];
    console.error = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      assert.equal(await voiceModels.ensureFile(REPO_ID, REV, FILE), dest);
    } finally {
      console.error = quiet;
    }
    assert.ok(Date.now() - t0 < 10_000);
    assert.deepEqual(fs.readFileSync(dest), body);
    assert.equal(asked[1]!.range, 'bytes=50000-');
    assert.ok(lines.some((l) => /no data for 0 s .*\[STALLED\]; trying again from byte 50000/.test(l)), lines.join('\n'));
  });

  test('giving up says what failed: the HTTP status, the URL and the file (not a bare "fetch failed")', async () => {
    Object.assign(voiceModels.limits, { retryBaseMs: 5, attempts: 2 });
    mode = '503';
    fresh('503');
    const quiet = console.error;
    console.error = () => {};
    try {
      await assert.rejects(voiceModels.ensureFile(REPO_ID, REV, FILE), (e: InstanceType<typeof voiceModels.MirrorError>) => {
        assert.ok(e instanceof voiceModels.MirrorError);
        assert.equal(e.file, FILE);
        assert.equal(e.url, `${base}/${REPO_ID}/resolve/${REV}/${FILE}`);
        assert.equal(e.retryable, true);
        assert.match(e.message, /HTTP 503/);
        assert.ok(e.message.includes(e.url!));
        return true;
      });
    } finally {
      console.error = quiet;
    }
    assert.equal(asked.length, 2, 'tried limits.attempts times');
  });

  test('undici\'s "fetch failed" is reported with its cause\'s code', () => {
    assert.deepEqual(voiceModels.netDetail(fetchFailed()), { message: 'fetch failed: other side closed', code: 'UND_ERR_SOCKET' });
  });
});

// ---------------------------------------------------------------- 3. the skills plugin link (server.err.log EEXIST)

describe('NAT-VOX1 skills plugin links are idempotent (oldwindows server.err.log: EEXIST … symlink)', () => {
  test('a link already there that existsSync cannot follow is kept, not created again (EEXIST)', () => {
    const linkDir = path.join(paths.skillsPlugin, 'skills');
    fs.mkdirSync(linkDir, { recursive: true });
    const target = path.relative(linkDir, path.join(paths.skills, 'audio-summary'));
    // The skill folder can't be stat'ed through the link (the oldwindows case: the junction is there, existsSync false).
    fs.symlinkSync(target, path.join(linkDir, 'audio-summary'));
    assert.equal(fs.existsSync(path.join(linkDir, 'audio-summary')), false);
    assert.doesNotThrow(() => skills.linkSkills(linkDir, ['audio-summary']));
    assert.equal(fs.readlinkSync(path.join(linkDir, 'audio-summary')), target);
    // Twice in a row (syncPlugin runs at boot, after a check, after a change): never an error.
    assert.doesNotThrow(() => skills.linkSkills(linkDir, ['audio-summary']));
  });

  test('Windows junction targets compare equal across the \\\\?\\ prefix, a trailing backslash and case', () => {
    const dir = 'C:\\Users\\Admin\\Kriya\\assistant\\agent\\skills-plugin\\skills';
    const want = 'C:\\Users\\Admin\\Kriya\\assistant\\agent\\skills\\audio-summary';
    for (const cur of [want, `${want}\\`, `\\\\?\\${want}`, `\\??\\${want}\\`, want.toLowerCase()]) assert.ok(skills.sameLinkTarget(cur, want, dir, true), cur);
    assert.ok(!skills.sameLinkTarget('C:\\Users\\Admin\\Kriya\\assistant\\agent\\skills\\other', want, dir, true));
  });

  test('a wrong entry in the way (a stale folder) is replaced by the link', () => {
    const linkDir = path.join(tmpRoot, 'plugin-wrong');
    fs.mkdirSync(path.join(linkDir, 'audio-summary'), { recursive: true });
    fs.writeFileSync(path.join(linkDir, 'audio-summary', 'x'), 'stale');
    skills.linkSkills(linkDir, ['audio-summary']);
    assert.ok(fs.lstatSync(path.join(linkDir, 'audio-summary')).isSymbolicLink());
  });
});

// ---------------------------------------------------------------- 4. the shell: a backend that runs but does not answer

describe('NAT-VOX1 shell: a backend that runs but does not answer is restarted, not waited on', () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => void (t += ms) };
  };

  test('on reopen: "already running", the server up 43 min (pid 4028, 2610 s), no /healthz → unresponsive at 90 s, not "stalled" at 180 s', async () => {
    const native = fs.readFileSync(path.join(FIX, 'kriya-native.log'), 'utf8');
    const age = Number(/node \(pid 4028\) exited with code {2}after (\d+) s/.exec(native)![1]) * 1000;
    const c = clock();
    const res = await lib.waitForBackend({
      base: 'http://127.0.0.1:8810/',
      startState: () => ({ running: false, code: 0, out: 'kriya-one (assistant) is already running (pid 4028)' }),
      signs: () => ({ supervisor: true, server: true, serverAgeMs: age, logBytes: 1342 }),
      healthyImpl: async () => false,
      now: c.now,
      sleep: c.sleep,
    });
    assert.equal(res.reason, 'unresponsive');
    assert.ok(c.now() >= lib.WATCH_LIMITS.unresponsiveMs && c.now() < lib.START_LIMITS.stallMs, `${c.now()} ms`);
  });

  test('a young server (still starting on a slow PC) is never called unresponsive: the NAT-WIN2 waits stay', async () => {
    const c = clock();
    const res = await lib.waitForBackend({
      base: 'http://127.0.0.1:8810/',
      startState: () => ({ running: false, code: 0, out: '' }),
      signs: () => ({ supervisor: true, server: true, serverAgeMs: c.now(), logBytes: Math.floor(c.now() / 7000) * 100 }),
      healthyImpl: async () => c.now() >= 150_000,
      now: c.now,
      sleep: c.sleep,
    });
    assert.equal(res.ok, true);
  });

  test('watchdog: restarts after unresponsiveMs, at most maxRestarts per window, then gives up (no restart loop)', async () => {
    const c = clock();
    let ok = true;
    const restarts: number[] = [];
    let gaveUp = 0;
    const w = lib.backendWatch({
      check: async () => ok,
      signs: () => ({ supervisor: true, server: true, serverAgeMs: 10 * 60_000 }),
      restart: async () => void restarts.push(c.now()),
      onGiveUp: () => gaveUp++,
      now: c.now,
    });
    const tick = async (n: number) => {
      const out: string[] = [];
      for (let i = 0; i < n; i++) {
        c.advance(lib.WATCH_LIMITS.intervalMs);
        out.push(await w.tick());
      }
      return out;
    };
    assert.deepEqual(await tick(3), ['ok', 'ok', 'ok']);
    ok = false;
    const r1 = await tick(9);
    assert.equal(r1.filter((x: string) => x === 'restarted').length, 1);
    assert.equal(r1.at(-1), 'restarted', 'the 9th silent tick (90 s) restarts');
    await tick(9);
    assert.equal(restarts.length, 2);
    const r3 = await tick(9);
    assert.equal(r3.at(-1), 'gave-up');
    assert.equal(gaveUp, 1);
    assert.equal(restarts.length, lib.WATCH_LIMITS.maxRestarts);
  });

  test('watchdog: a server process that is gone is left to the supervisor (it restarts crashes itself)', async () => {
    const c = clock();
    let restarted = 0;
    const w = lib.backendWatch({ check: async () => false, signs: () => ({ supervisor: true, server: false }), restart: async () => void restarted++, now: c.now });
    for (let i = 0; i < 30; i++) {
      c.advance(10_000);
      assert.equal(await w.tick(), 'waiting');
    }
    assert.equal(restarted, 0);
  });

  test('for real: a Node server whose event loop is blocked (alive, port open, no answer) is found unresponsive', { timeout: 60_000 }, async () => {
    const inst = path.join(tmpRoot, 'hung-inst');
    fs.mkdirSync(path.join(inst, 'logs'), { recursive: true });
    const port = await new Promise<number>((ok) => {
      const s = http.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => ok(p));
      });
    });
    const hung: ChildProcess = spawn(process.execPath, ['-e', `require('http').createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1', () => { console.log('up'); setTimeout(() => { for (;;) {} }, 100); })`], { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      await new Promise<void>((ok) => hung.stdout!.once('data', () => ok()));
      await new Promise((r) => setTimeout(r, 300));
      fs.writeFileSync(path.join(inst, 'kriya-native.pid'), `${hung.pid}\r\n`);
      const longAgo = new Date(Date.now() - 2610_000);
      fs.utimesSync(path.join(inst, 'kriya-native.pid'), longAgo, longAgo);
      const signs = lib.backendSigns(inst);
      assert.equal(signs.server, true);
      assert.ok(signs.serverAgeMs >= 2600_000);
      assert.equal(await lib.answering(`http://127.0.0.1:${port}/`, { timeoutMs: 1000 }), false, 'the port is open, nothing answers');
      const res = await lib.waitForBackend({
        base: `http://127.0.0.1:${port}/`,
        startState: () => ({ running: false, code: 0, out: 'already running' }),
        signs: () => lib.backendSigns(inst),
        limits: { ...lib.START_LIMITS, unresponsiveMs: 3_000, intervalMs: 200 },
      });
      assert.equal(res.reason, 'unresponsive');
    } finally {
      hung.kill('SIGKILL');
    }
  });

  test('main.mjs restarts an unresponsive backend (kriya-native restart) on open, and watches it while the app shows it', () => {
    const main = fs.readFileSync(path.join(REPO, 'desktop', 'main.mjs'), 'utf8');
    assert.match(main, /res\.reason === 'unresponsive' && action === 'start'[\s\S]{0,400}return ensureBackend\(seq, \{ action: 'restart' \}\)/);
    assert.match(main, /lib\.backendWatch\(\{[\s\S]{0,300}restartBackend\(/);
    assert.match(main, /await mainWindow\?\.loadURL\(ports\.base\)\.catch\(\(\) => \{\}\);\n\s+startWatch\(\);/);
    assert.match(lib.startFailureDetail({ reason: 'unresponsive' }, { base: 'http://127.0.0.1:8810/', logsDir: 'L' }), /running but not answering/);
  });
});

// ---------------------------------------------------------------- 5. kriya-native.ps1 for real (pwsh): logs, exit code, schtasks

test('logs are never truncated at a start: .sh appends (>>), launchd appends (StandardOutPath), the .ps1 moves the run aside first', () => {
  const sh = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'utf8');
  assert.match(sh, /nohup node "\$@" \\\n\s+>>"\$\(log_file\)" 2>&1 &/);
  assert.doesNotMatch(sh, /[^>]>"\$\(log_file\)"/);
  const ns = fs.readFileSync(path.join(REPO, 'scripts', 'native-start.mjs'), 'utf8');
  assert.match(ns, /<key>StandardOutPath<\/key>/);
  const ps = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(ps, /Move-KriyaRunLog \$logFile\n\s+Move-KriyaRunLog \$errLogFile\n\s+# \(-WindowStyle[^\n]*\n[^\n]*\n\s+\$proc = Start-Process[^\n]*-RedirectStandardOutput \$logFile/);
});


const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), ...(process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, 'pwsh'))].find((p) => p && fs.existsSync(p)) ?? '';

describe('NAT-VOX1 kriya-native.ps1 (pwsh): logs survive restarts, the exit code shows, the logon task fits /TR', { skip: !PWSH ? 'no PowerShell (pwsh) here' : false }, () => {
  const ps1 = path.join(REPO, 'deploy', 'one', 'kriya-native.ps1');
  const base = spawnSync('git', ['-C', REPO, 'show', '752c2be:deploy/one/kriya-native.ps1'], { encoding: 'utf8' });
  const oldPs1 = path.join(tmpRoot, 'kriya-native-752c2be.ps1');
  // (Its node Start-Process passes -WindowStyle, which pwsh has only on Windows: taken out, nothing else changed.)
  if (base.status === 0) fs.writeFileSync(oldPs1, base.stdout.replace('-WorkingDirectory $instDir -WindowStyle Hidden -RedirectStandardOutput', '-WorkingDirectory $instDir -RedirectStandardOutput'));
  const runPs = (script: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      let out = '';
      const p = spawn(PWSH, ['-NoProfile', '-NonInteractive', '-File', script, ...args], { env: { ...process.env, KRIYA_NO_NODE_DOWNLOAD: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('close', (code) => resolve({ code, out }));
    });

  // A node that runs twice: the first run asks for a restart (exit 75, as Restart server does), the second ends (0).
  const fakeNode = path.join(tmpRoot, 'fake-node.sh');
  fs.writeFileSync(
    fakeNode,
    `#!/bin/sh
if [ "$1" = "-v" ]; then echo v24.11.0; exit 0; fi
n=$(cat runs 2>/dev/null || echo 0); n=$((n + 1)); echo $n > runs
echo "run $n: kriya-native: starting \\"assistant\\" on http://127.0.0.1:8810"
echo "run $n: voice setup: failed while preparing moonshine-tiny" >&2
[ $n -ge 2 ] && exit 0
exit 75
`,
    { mode: 0o755 },
  );

  const supervise = async (script: string, name: string) => {
    const data = path.join(tmpRoot, name);
    const inst = path.join(data, 'assistant');
    fs.mkdirSync(path.join(inst, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(inst, 'logs', 'server.log'), 'run 0: the run before (the one that hung)\n');
    const r = await runPs(script, ['supervise', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', '18811'], { KRIYA_NODE_BIN: fakeNode });
    const logs = path.join(inst, 'logs');
    const read = (f: string) => (fs.existsSync(path.join(logs, f)) ? fs.readFileSync(path.join(logs, f), 'utf8') : '');
    return { r, read, files: fs.readdirSync(logs).sort() };
  };

  test('supervise: each restart keeps the previous run (server.1.log, server.err.1.log, server.2.log) and logs exit code 75', { timeout: 120_000 }, async () => {
    const { r, read, files } = await supervise(ps1, 'ps-sup');
    assert.equal(r.code, 0, r.out);
    assert.match(read('server.log'), /^run 2: /);
    assert.match(read('server.1.log'), /^run 1: /);
    assert.match(read('server.2.log'), /^run 0: the run before/);
    assert.match(read('server.err.1.log'), /^run 1: voice setup: failed/);
    assert.match(read('server.err.log'), /^run 2: /);
    assert.match(read('kriya-native.log'), /supervisor: node \(pid \d+\) exited with code 75 after \d+ s/);
    assert.ok(files.includes('server.1.log'));
  });

  test('regression: the 752c2be supervise overwrote server.log on every start (the oldwindows run was lost)', { timeout: 120_000 }, async (t) => {
    if (base.status !== 0) return t.skip('752c2be not in this checkout');
    const { r, read, files } = await supervise(oldPs1, 'ps-sup-old');
    assert.equal(r.code, 0, r.out);
    assert.match(read('server.log'), /^run 2: /);
    assert.ok(!files.includes('server.1.log'), 'no previous run kept');
    assert.doesNotMatch(read('server.log'), /run [01]:/, 'runs 0 and 1 are gone');
  });

  // schtasks.exe with its real 261-character limit on /TR (oldwindows kriya-native.log).
  const fakeBin = path.join(tmpRoot, 'fake-bin');
  fs.mkdirSync(fakeBin, { recursive: true });
  const schtasksLog = path.join(tmpRoot, 'schtasks.args');
  fs.writeFileSync(
    path.join(fakeBin, 'schtasks.exe'),
    `#!/bin/sh
tr=''; prev=''
for a in "$@"; do [ "$prev" = "/TR" ] && tr="$a"; prev="$a"; done
case "$1" in /Query) exit 1;; /End|/Delete) exit 0;; esac
if [ \${#tr} -gt 261 ]; then echo "ERROR: Value for '/TR' option cannot be more than 261 character(s)." >&2; exit 1; fi
printf '%s\\n' "$tr" > "${schtasksLog}"
exit 0
`,
    { mode: 0o755 },
  );
  const install = async (script: string, name: string) => {
    const data = path.join(tmpRoot, name);
    fs.rmSync(schtasksLog, { force: true });
    const r = await runPs(script, ['install', '-NoStart', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', '18812'], { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, APPDATA: path.join(tmpRoot, `${name}-appdata`) });
    return { r, data, log: fs.readFileSync(path.join(data, 'assistant', 'logs', 'kriya-native.log'), 'utf8') };
  };

  test('install: the logon Scheduled Task runs a short launcher in the instance folder (under 261 characters)', { timeout: 120_000 }, async () => {
    const { r, data, log } = await install(ps1, 'ps-task');
    assert.equal(r.code, 0, r.out);
    assert.match(log, /install: auto-start ScheduledTask/);
    const tr = fs.readFileSync(schtasksLog, 'utf8').trim();
    assert.ok(tr.length <= 261, `${tr.length}: ${tr}`);
    const wrapper = path.join(data, 'assistant', 'kriya-autostart.vbs');
    assert.ok(tr.includes(wrapper) && /wscript\.exe" \/\/B \/\/NoLogo /.test(tr), tr);
    // RC3: UTF-16 LE with its BOM (Windows Script Host reads a BOM-less .vbs in the ANSI code page).
    const vbs = fs.readFileSync(wrapper).subarray(2).toString('utf16le');
    assert.match(vbs, /CreateObject\("WScript\.Shell"\)\.Run ""[^\n]*"" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ""[^\n]*kriya-native\.ps1"" supervise -Name assistant -Port 18812/);
    const full = /Run "(.*)", 0, False/.exec(vbs)![1]!.replace(/""/g, '"');
    assert.ok(full.length > 261, `the supervise command itself (${full.length}) would not fit /TR`);
    // uninstall removes the task and the launcher
    const u = await runPs(ps1, ['uninstall', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', '18812'], { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, APPDATA: path.join(tmpRoot, 'ps-task-appdata') });
    assert.equal(u.code, 0, u.out);
    assert.ok(!fs.existsSync(wrapper));
  });

  test('regression: the 752c2be install hit the /TR limit and fell back to the Startup VBScript (the oldwindows log)', { timeout: 120_000 }, async (t) => {
    if (base.status !== 0) return t.skip('752c2be not in this checkout');
    const { r, log } = await install(oldPs1, 'ps-task-old');
    assert.equal(r.code, 0, r.out);
    const real = fs.readFileSync(path.join(FIX, 'kriya-native.log'), 'utf8');
    assert.match(real, /ERROR: Value for '\/TR' option cannot be more than 261 character\(s\)/);
    assert.match(log, /schtasks unavailable \(.*ERROR: Value for '\/TR' option cannot be more than 261 character\(s\)\./);
    assert.match(log, /install: auto-start StartupVBS/);
  });
});
