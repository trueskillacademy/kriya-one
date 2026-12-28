// NAT-DICTATE1: the dictation pill (desktop/dictation.mjs opens it over any app, without the focus). It records the
// mic as the panel's own recorder does (the AudioWorklet of web/rec-worklet.js) and hears the take through the panel's
// voice pipeline (web/voice.js transcribe: the native voice, this browser's or the speech servers, per Settings →
// Voice), then hands the text to the app, which pastes it into the focused window. Nothing goes to the assistant.
//   start   from the shortcut: open the mic, "Listening…" (with stopOnSilence: the pill also listens for the end of
//           speech, NAT-HANDSFREE1's detector, and asks the app to stop the take as a second press would)
//   stop    the shortcut again: "Writing it down…", transcribe, done({ text } | { error })
//   cancel  Esc or ×: drop the take
//   show    a short line (nothing heard, an error, "Copied: press Ctrl+V")
import { silenceStopper } from './dictatesilence.js';
import { hotkeyLabel } from './dictationkeys.js';
import { handsFreePauseSec } from './voiceprefs.js';
import { encodeWav, transcribe } from './voice.js';

const bridge = window.kriyaPill;
const $ = (id) => document.getElementById(id);
const R = { rec: null, take: 0 };

function show(state, label, hint = '') {
  $('pill').dataset.state = state;
  $('label').textContent = label;
  $('hint').textContent = hint;
}

async function startRec(stopOnSilence) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule('/ui/rec-worklet.js');
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'rec');
  const chunks = [];
  // "Stop when I stop talking": the pause of Settings → Voice → "Silence before sending" (this Kriya's saved value).
  const end = stopOnSilence ? silenceStopper({ pauseSec: handsFreePauseSec(), onEnd: () => void bridge.silence() }) : null;
  const bars = [...document.querySelectorAll('.bars i')];
  let n = 0;
  node.port.onmessage = (e) => {
    const c = e.data;
    chunks.push(c);
    end?.feed(c, ctx.sampleRate);
    // The level meter: RMS of the block, on the five bars in turn.
    let s = 0;
    for (let i = 0; i < c.length; i++) s += c[i] * c[i];
    const h = Math.min(22, 4 + Math.sqrt(s / c.length) * 120);
    if (bars.length) bars[n++ % bars.length].style.height = `${h}px`;
  };
  src.connect(node);
  R.rec = { stream, ctx, src, node, chunks, end, at: performance.now() };
}

/** Stop the mic; the take as WAV, or null when it was too short (< 0.3 s). */
async function stopRec() {
  const r = R.rec;
  R.rec = null;
  if (!r) return null;
  r.end?.close();
  try {
    r.src.disconnect();
    r.node.disconnect();
  } catch {}
  r.stream.getTracks().forEach((t) => t.stop());
  await r.ctx.close().catch(() => {});
  const wav = performance.now() - r.at > 300 && r.chunks.length ? encodeWav(r.chunks, r.ctx.sampleRate) : null;
  for (const c of r.chunks) c.fill(0);
  return wav;
}

async function start(hotkey, stopOnSilence) {
  const take = ++R.take;
  const keys = hotkeyLabel(hotkey, navigator.userAgent.includes('Mac') ? 'darwin' : 'linux');
  show('listening', 'Listening…', stopOnSilence ? `Stops when you pause · ${keys}: done · Esc: cancel` : `${keys}: done · Esc: cancel`);
  try {
    await startRec(stopOnSilence === true);
  } catch (e) {
    if (take !== R.take) return;
    show('error', 'No microphone', e?.message || String(e));
    bridge.done({ error: `The microphone could not open: ${e?.message || e?.name || e}` });
  }
}

async function stop() {
  const take = R.take;
  show('transcribing', 'Writing it down…', '');
  try {
    const wav = await stopRec();
    if (!wav) return void bridge.done({ text: '' });
    const text = await transcribe(wav);
    if (take === R.take) bridge.done({ text });
  } catch (e) {
    if (take === R.take) bridge.done({ error: `Speech-to-text failed: ${e?.message || e}` });
  }
}

async function cancel() {
  R.take++;
  await stopRec();
  show('idle', '');
}

bridge?.onCommand((m) => {
  if (m?.cmd === 'start') void start(m.hotkey, m.stopOnSilence);
  else if (m?.cmd === 'stop') void stop();
  else if (m?.cmd === 'cancel') void cancel();
  else if (m?.cmd === 'show') show(m.kind === 'error' ? 'error' : 'info', String(m.text ?? ''));
});
$('x').addEventListener('click', () => (void cancel(), bridge?.cancel()));
// Screenshots and tests (no app around it): ?demo=listening|transcribing|error
const demo = new URLSearchParams(location.search).get('demo');
if (demo === 'listening') show('listening', 'Listening…', 'Ctrl+Shift+Space: done · Esc: cancel');
else if (demo === 'transcribing') show('transcribing', 'Writing it down…');
else if (demo === 'error') show('error', 'Speech-to-text failed', 'the speech server did not answer');
