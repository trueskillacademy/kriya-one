#!/usr/bin/env node
// A command-line client for upa's voice session (docs/voice-session.md): sends a recording (WAV, Ogg/Opus or
// WebM/Opus) or typed text, prints every event, and saves the reply audio. Node 22+ (global WebSocket).
//
//   node scripts/voice-session-client.mjs --url https://host.ts.net:17910 --token upad_… --audio question.wav --out replies/
//   node scripts/voice-session-client.mjs --url http://127.0.0.1:7800 --token upad_… --text "what's on my canvas?"
//
// Options:
//   --url URL            the agent's base URL (http/https/ws/wss); /api/voice/session is added when missing
//   --token TOKEN        device token (or UPA_DEVICE_TOKEN)
//   --audio FILE         what to say: .wav (sent as 16-bit PCM in real-time-sized chunks), .ogg or .webm (Opus)
//   --text TEXT          say this instead (typed, skips speech recognition)
//   --out DIR            save audio events as DIR/<seq>-<kind>.<ext> (default: don't save)
//   --answer approve|changes   answer the first approval that is spoken (default: stop there)
//   --comment TEXT       comment for --answer (or --comment-audio FILE to say it)
//   --comment-audio FILE
//   --barge-in FILE      after the first reply part arrives, start speaking FILE (tests barge-in)
//   --cancel-after MS    send cancel MS after the question was sent
//   --follow             don't send anything; speak the next spoken turn's reply (after a handoff)
//   --summary            also speak a short summary of the rest of the reply
//   --reply-format opus|mp3   (default opus)
//   --realtime           pace WAV chunks like a live microphone (default: as fast as possible)
//   --timeout S          give up after S seconds (default 240)
//   --json               print events as JSON lines only

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, def = undefined) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);

const base = opt('url', process.env.UPA_URL ?? 'http://127.0.0.1:7800');
const token = opt('token', process.env.UPA_DEVICE_TOKEN ?? '');
const outDir = opt('out');
const timeoutS = Number(opt('timeout', 240));
const jsonOnly = flag('json');

function wsUrl(u) {
  const url = new URL(u);
  url.protocol = url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:';
  if (!url.pathname.endsWith('/api/voice/session')) url.pathname = url.pathname.replace(/\/$/, '') + '/api/voice/session';
  if (token) url.searchParams.set('token', token);
  return url.toString();
}

/** A WAV file → {rate, pcm} (16-bit mono; stereo is downmixed, other sample sizes refused). */
export function readWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let off = 12;
  let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    if (id === 'data') {
      if (!fmt) throw new Error('WAV without fmt chunk');
      if (fmt.bits !== 16) throw new Error(`WAV must be 16-bit PCM (got ${fmt.bits}-bit)`);
      let pcm = buf.subarray(off + 8, off + 8 + size);
      if (fmt.channels === 2) {
        const mono = Buffer.alloc(pcm.length / 2);
        for (let i = 0; i < mono.length / 2; i++) mono.writeInt16LE((pcm.readInt16LE(i * 4) + pcm.readInt16LE(i * 4 + 2)) >> 1, i * 2);
        pcm = mono;
      }
      return { rate: fmt.rate, pcm };
    }
    off += 8 + size + (size & 1);
  }
  throw new Error('WAV without data chunk');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => !jsonOnly && console.error(...a);

async function sendAudio(ws, file, extra = {}) {
  const ext = path.extname(file).toLowerCase().slice(1);
  const data = fs.readFileSync(file);
  if (ext === 'wav') {
    const { rate, pcm } = readWav(data);
    ws.send(JSON.stringify({ type: 'start', format: 'pcm16', rate, ...extra }));
    const chunk = Math.round(rate * 2 * 0.1); // 100 ms
    for (let i = 0; i < pcm.length; i += chunk) {
      ws.send(pcm.subarray(i, i + chunk));
      if (flag('realtime')) await sleep(100);
    }
  } else if (ext === 'ogg' || ext === 'opus' || ext === 'webm') {
    ws.send(JSON.stringify({ type: 'start', format: ext === 'webm' ? 'webm' : 'ogg', ...extra }));
    for (let i = 0; i < data.length; i += 4096) ws.send(data.subarray(i, i + 4096));
  } else throw new Error(`--audio must be .wav, .ogg or .webm (got .${ext})`);
  ws.send(JSON.stringify({ type: 'stop' }));
}

const EXT = { 'audio/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav' };

async function main() {
  if (!token) log('no --token: only works with a panel cookie, which this client does not have');
  const url = wsUrl(base);
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  const summary = { events: [], transcript: null, reply: null, audio: [], approvals: [], errors: [] };
  let pendingAudio = null;
  let answered = false;
  let bargedIn = false;
  // Actions sent but not yet given a turn by the server (start → listening, text → transcript, answer → answered),
  // and the newest turn: the run ends with that turn's done once nothing is pending.
  let pending = 0;
  let lastTurn = null;
  const timer = setTimeout(() => {
    console.error(`timeout after ${timeoutS}s`);
    process.exitCode = 2;
    ws.close();
  }, timeoutS * 1000);

  const finish = (code = 0) => {
    clearTimeout(timer);
    process.exitCode ??= code;
    ws.close();
  };

  ws.onopen = async () => {
    log(`connected ${url.replace(/token=[^&]+/, 'token=…')}`);
    ws.send(JSON.stringify({ type: 'config', reply_format: opt('reply-format', 'opus'), summary: flag('summary') }));
    if (flag('follow')) return ws.send(JSON.stringify({ type: 'follow' }));
    if (opt('text') || opt('audio')) pending++;
    if (opt('text')) ws.send(JSON.stringify({ type: 'text', text: opt('text') }));
    else if (opt('audio')) await sendAudio(ws, opt('audio'));
    else if (!opt('answer')) {
      console.error('give --audio FILE, --text TEXT, --follow or --answer');
      return finish(1);
    }
    const c = opt('cancel-after');
    if (c) setTimeout(() => ws.send(JSON.stringify({ type: 'cancel' })), Number(c));
  };

  ws.onmessage = async (ev) => {
    if (typeof ev.data !== 'string') {
      const buf = Buffer.from(ev.data);
      const head = pendingAudio;
      pendingAudio = null;
      if (!head) return log(`(binary ${buf.length} bytes without a header)`);
      const ext = EXT[head.audio.mime.split(';')[0]] ?? 'bin';
      const name = `${String(head.seq).padStart(3, '0')}-${head.type}${head.part !== undefined ? `-${head.part}` : ''}.${ext}`;
      if (outDir) {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, name), buf);
      }
      summary.audio.push({ name, type: head.type, bytes: buf.length, text: head.text, turn: head.turn });
      log(`  ♪ ${head.type}${head.part !== undefined ? ` ${head.part + 1}/${head.parts}` : ''} ${buf.length} B ${head.audio.mime}: ${head.text}`);
      if (head.type === 'reply_part' && opt('barge-in') && !bargedIn) {
        bargedIn = true;
        pending++;
        log('  → barge-in: speaking again');
        await sendAudio(ws, opt('barge-in'));
      }
      if (head.type === 'approval' && opt('answer') && !answered) {
        answered = true;
        pending++;
        const decision = opt('answer');
        log(`  → answering ${head.id}: ${decision}`);
        if (opt('comment-audio')) await sendAudio(ws, opt('comment-audio'), { answer: { id: head.id, decision } });
        else ws.send(JSON.stringify({ type: 'answer', id: head.id, decision, comment: opt('comment') ?? undefined }));
      }
      return;
    }
    const m = JSON.parse(ev.data);
    summary.events.push(m.type);
    if (jsonOnly) console.log(JSON.stringify(m));
    if (m.audio) pendingAudio = m;
    if (m.type === 'transcript') summary.transcript = m.text;
    if (m.type === 'reply') summary.reply = m;
    if (m.type === 'approval') summary.approvals.push({ id: m.id, title: m.title });
    if (m.type === 'error') summary.errors.push(m);
    if (!m.audio) log(`${m.type}${m.turn ? ` [${m.turn}]` : ''} ${JSON.stringify(Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'type' && k !== 'turn')))}`);
    if (m.type === 'hello' && opt('answer') && !opt('audio') && !opt('text')) {
      // Answer an approval that's already pending.
      const a = m.approvals?.[0];
      if (!a) {
        console.error('no pending approval to answer');
        return finish(1);
      }
      answered = true;
      pending++;
      ws.send(JSON.stringify({ type: 'answer', id: a.id, decision: opt('answer'), comment: opt('comment') ?? undefined }));
    }
    if (m.type === 'listening' || m.type === 'answered' || (m.type === 'transcript' && opt('text') && !opt('audio'))) {
      if (m.turn !== lastTurn) pending = Math.max(0, pending - 1);
      lastTurn = m.turn;
    }
    if (m.type === 'following') lastTurn = null;
    if (m.type === 'done') {
      // An approval about to be answered keeps the run going.
      const answerDue = opt('answer') && summary.approvals.length && !answered;
      if (!pending && !answerDue && (lastTurn === null || m.turn === lastTurn)) {
        if (outDir) fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
        log(`done: transcript=${JSON.stringify(summary.transcript)} parts=${summary.audio.length} errors=${summary.errors.length}`);
        finish(summary.errors.some((e) => e.code !== 'no_speech') ? 3 : 0);
      }
    }
  };
  ws.onerror = (e) => {
    console.error('websocket error', e.message ?? '');
    process.exitCode = 1;
  };
  ws.onclose = (e) => {
    clearTimeout(timer);
    if (e.code !== 1000 && e.code !== 1005) log(`closed ${e.code} ${e.reason}`);
  };
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => (console.error(e.message), process.exit(1)));
