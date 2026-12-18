// Audio for the live view (Launchpad settings → browser & gpu → "Stream audio to the live view", off by default).
// - PulseAudio runs for the tool (one daemon, its socket under state/run; docker/agent.Dockerfile installs it). It
//   always runs when it is installed, so Chromium has an audio output like any desktop (none at all is a bot signal).
// - One null sink per browser session ("kriya_<session>", described "Speakers <n>"), made on demand; "main"'s is
//   the default sink. With audio on, the guard (lib/guard.mjs) puts sinkScript into the session's pages: their
//   AudioContexts and media elements play into the session's sink (setSinkId), so sessions don't hear each other.
// - capture(): while a live view listens, ffmpeg reads the sink's monitor and encodes Opus (20 ms frames, Ogg pages
//   flushed at once); OggOpus splits the stream into packets, which lib/audiostream.mjs sends to the live view as a
//   binary stream, where WebCodecs decodes them into a jitter buffer (app/audio.js). Nobody listening: no ffmpeg, so nothing is encoded or sent.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PULSE_BIN = ['/usr/bin/pulseaudio', '/usr/local/bin/pulseaudio'];
const pulseExe = () => process.env.WEB_BROWSER_PULSEAUDIO || PULSE_BIN.find((f) => fs.existsSync(f)) || null;
const ffmpegExe = () => process.env.WEB_BROWSER_FFMPEG || ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((f) => fs.existsSync(f)) || 'ffmpeg';

/** The environment for PulseAudio and its clients (Chromium, pactl, ffmpeg): everything under state/run. */
export function pulseEnv(state) {
  const run = path.join(state, 'run');
  return { XDG_RUNTIME_DIR: run, PULSE_RUNTIME_PATH: path.join(run, 'pulse'), PULSE_STATE_PATH: path.join(run, 'pulse-state'), PULSE_COOKIE: path.join(run, 'pulse-cookie'), PULSE_SERVER: `unix:${path.join(run, 'pulse', 'native')}` };
}

export const sinkName = (session) => `kriya_${String(session).replace(/[^a-z0-9_]/g, '_')}`;
/** A device label as on any desktop ("Speakers", "Speakers 2a9f"): pages may see output labels, not session names. */
export const sinkLabel = (session) => (session === 'main' ? 'Speakers' : `Speakers ${crypto.createHash('sha256').update(String(session)).digest('hex').slice(0, 4)}`);

const pactl = (state, args, timeout = 4000) => new Promise((resolve) => {
  execFile('pactl', args, { env: { ...process.env, ...pulseEnv(state) }, timeout }, (err, stdout) => resolve(err ? null : String(stdout)));
});

/** Start PulseAudio if it is installed and not running; true when it answers. `shared`: Chromium runs as another user
 *  (kriya-browser, group agent: lib/browserd.mjs), so the socket's folders are opened to the group (anonymous auth). */
export async function ensurePulse(state, { shared = false } = {}) {
  const open = () => { if (shared) for (const d of [path.join(state, 'run'), path.join(state, 'run', 'pulse')]) try { fs.chmodSync(d, 0o750); } catch {} };
  if ((await pactl(state, ['info'], 2000)) !== null) return open(), true;
  const exe = pulseExe();
  if (!exe) return false;
  const env = { ...process.env, ...pulseEnv(state) };
  for (const d of [env.XDG_RUNTIME_DIR, env.PULSE_RUNTIME_PATH, env.PULSE_STATE_PATH]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const log = fs.openSync(path.join(state, 'pulse.log'), 'a');
  const p = spawn(exe, ['--daemonize=no', '-n', '--exit-idle-time=-1', '--use-pid-file=no', '--log-target=stderr',
    `--load=module-native-protocol-unix socket=${path.join(env.PULSE_RUNTIME_PATH, 'native')} auth-anonymous=1`,
    `--load=module-null-sink sink_name=${sinkName('main')} sink_properties=device.description=${sinkLabel('main')}`], { detached: true, stdio: ['ignore', log, log], env });
  p.unref();
  fs.closeSync(log);
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if ((await pactl(state, ['info'], 1000)) !== null) {
      await pactl(state, ['set-default-sink', sinkName('main')]);
      open();
      return true;
    }
  }
  return false;
}

/** The session's sink (made if missing). */
export async function ensureSink(state, session) {
  const name = sinkName(session);
  const sinks = await pactl(state, ['list', 'short', 'sinks']);
  if (sinks === null) return null;
  if (!sinks.split('\n').some((l) => l.split('\t')[1] === name)) {
    if ((await pactl(state, ['load-module', 'module-null-sink', `sink_name=${name}`, `sink_properties="device.description='${sinkLabel(session)}'"`])) === null) return null;
  }
  return name;
}

/** Remove a session's sink (browser_close). */
export async function dropSink(state, session) {
  if (session === 'main') return;
  const mods = await pactl(state, ['list', 'short', 'modules']);
  for (const l of (mods ?? '').split('\n')) if (l.includes(`sink_name=${sinkName(session)} `) || l.endsWith(`sink_name=${sinkName(session)}`)) await pactl(state, ['unload-module', l.split('\t')[0]]);
}

/** The page script (main world, before any page script) that plays a page's audio into the sink labelled `label`.
 *  Proxies keep the patched functions' toString native. */
export function sinkScript(label) {
  return `(() => {
  const LABEL = ${JSON.stringify(label)};
  const md = navigator.mediaDevices;
  if (!md || !md.enumerateDevices) return;
  const enumerate = md.enumerateDevices.bind(md);
  let id = null;
  // Not found (the devices are unlabelled while speaker-selection is not granted): asked again next time, not cached.
  const find = () => (id ??= enumerate().then((d) => (d.find((x) => x.kind === 'audiooutput' && x.label === LABEL) || {}).deviceId || '', () => '')
    .then((s) => { if (!s) id = null; return s; }));
  const AC = window.AudioContext;
  if (AC && AC.prototype.setSinkId) {
    const setSink = AC.prototype.setSinkId;
    const on = EventTarget.prototype.addEventListener, off = EventTarget.prototype.removeEventListener;
    window.AudioContext = new Proxy(AC, { construct(t, a, nt) {
      const c = Reflect.construct(t, a, nt);
      let done = false;
      const route = () => { if (!done) find().then((s) => { if (s && !done) { done = true; off.call(c, 'statechange', route); setSink.call(c, s).catch(() => {}); } }); };
      on.call(c, 'statechange', route); // not found at first: again when it starts or resumes
      route();
      return c;
    } });
  }
  const M = window.HTMLMediaElement && HTMLMediaElement.prototype;
  if (M && M.setSinkId) {
    const setM = M.setSinkId;
    const route = (el) => find().then((s) => { if (s && el.sinkId !== s) setM.call(el, s).catch(() => {}); });
    M.play = new Proxy(M.play, { apply(t, self, a) { route(self); return Reflect.apply(t, self, a); } });
    // Media that starts without play() (the autoplay attribute, a player's controls) or was already playing:
    window.addEventListener('play', (e) => { if (e.target instanceof HTMLMediaElement) route(e.target); }, true);
    window.addEventListener('playing', (e) => { if (e.target instanceof HTMLMediaElement) route(e.target); }, true);
    const walk = (root) => {
      if (!root || !root.querySelectorAll) return;
      for (const el of root.querySelectorAll('audio, video')) route(el);
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
    };
    if (document.readyState !== 'loading') walk(document);
  }
})();`;
}

/** Ogg pages → Opus packets. push(buf) returns the complete packets in it; `head` is the OpusHead packet (the
 *  decoder's description), OpusTags is dropped. */
export class OggOpus {
  constructor() { this.buf = Buffer.alloc(0); this.part = []; this.head = null; this.tags = false; }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    for (;;) {
      if (this.buf.length < 27) break;
      if (this.buf.toString('latin1', 0, 4) !== 'OggS') {
        const i = this.buf.indexOf('OggS', 1, 'latin1');
        this.buf = i < 0 ? Buffer.alloc(0) : this.buf.subarray(i);
        continue;
      }
      const nseg = this.buf[26];
      if (this.buf.length < 27 + nseg) break;
      const lace = this.buf.subarray(27, 27 + nseg);
      const size = lace.reduce((a, b) => a + b, 0);
      if (this.buf.length < 27 + nseg + size) break;
      let off = 27 + nseg;
      for (const l of lace) {
        this.part.push(this.buf.subarray(off, off + l));
        off += l;
        if (l < 255) {
          const pkt = Buffer.concat(this.part);
          this.part = [];
          if (pkt.toString('latin1', 0, 8) === 'OpusHead') this.head = pkt;
          else if (pkt.toString('latin1', 0, 8) === 'OpusTags') this.tags = true;
          else if (pkt.length) out.push(pkt);
        }
      }
      this.buf = this.buf.subarray(off);
    }
    return out;
  }
}

/** Encode the session's sink to Opus while it runs: onHead(OpusHead) once, onPackets([Buffer]) per Ogg page. */
export function capture(state, session, { onHead, onPackets, onExit }) {
  const ogg = new OggOpus();
  const p = spawn(ffmpegExe(), ['-hide_banner', '-loglevel', 'error', '-f', 'pulse', '-fragment_size', '3840', '-i', `${sinkName(session)}.monitor`,
    '-ac', '2', '-ar', '48000', '-c:a', 'libopus', '-b:a', '96k', '-application', 'lowdelay', '-frame_duration', '20',
    '-page_duration', '20000', '-flush_packets', '1', '-f', 'ogg', 'pipe:1'], { env: { ...process.env, ...pulseEnv(state) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let sentHead = false, err = '';
  p.stdout.on('data', (d) => {
    const pkts = ogg.push(d);
    if (!sentHead && ogg.head) { sentHead = true; onHead?.(ogg.head); }
    if (pkts.length) onPackets?.(pkts);
  });
  p.stderr.on('data', (d) => (err = (err + d).slice(-600)));
  p.on('exit', (code) => onExit?.(code, err.trim()));
  return { stop: () => { try { p.kill('SIGTERM'); } catch {} }, proc: p };
}
