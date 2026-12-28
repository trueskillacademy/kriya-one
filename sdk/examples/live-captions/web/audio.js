// Phrase-by-phrase microphone recorder with pause detection -> 16 kHz mono 16-bit PCM WAV.
// Zero dependencies; works in Electron, browsers, and Kriya's sandboxed opaque canvas iframe.

export function encodeWav(chunks, inputRate, targetRate = 16000) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const ratio = inputRate / targetRate;
  const outLen = Math.max(1, Math.floor(total / ratio));
  const pcm = new Int16Array(outLen);

  let ci = 0;
  let co = 0;
  const sampleAt = (idx) => {
    while (ci < chunks.length - 1 && idx >= co + chunks[ci].length) {
      co += chunks[ci].length;
      ci += 1;
    }
    return chunks[ci]?.[idx - co] ?? 0;
  };

  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(total, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += sampleAt(j);
    const v = Math.max(-1, Math.min(1, sum / (end - start)));
    pcm[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
  }

  const buf = new ArrayBuffer(44 + pcm.byteLength);
  const dv = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + pcm.byteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, targetRate, true);
  dv.setUint32(28, targetRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44).set(pcm);
  return buf;
}

function rmsOf(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

/** What the person can do, when the microphone does not start. Kriya's own refusals say it already. */
export function micMessage(err) {
  if (err?.kriya) return err.message;
  if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') return 'The microphone is blocked. Allow it for this page in your browser, or for this app in your computer’s privacy settings. Then press Start mic again.';
  if (err?.name === 'NotFoundError') return 'No microphone was found. Connect one, then press Start mic again.';
  if (err?.name === 'NotReadableError') return 'The microphone did not start. Another program may be using it. Close that program, then press Start mic again.';
  return err?.message || 'The microphone did not start. Press Start mic to try again.';
}

export function createPhraseRecorder({
  threshold = 0.015,
  pauseMs = 600,
  minSpeechMs = 180,
  maxPhraseMs = 15_000,
  preRollMs = 280,
  onPhrase = () => {},
  onLevel = () => {},
  onError = () => {},
  onEnded = () => {}, // the microphone went off by itself: its words for the person, or ''
} = {}) {
  let stream = null;
  let ctx = null;
  let source = null;
  let processor = null;
  let silentGain = null;
  let running = false;

  let sampleRate = 48000;
  let preRoll = [];
  let preRollSamples = 0;
  let speaking = false;
  let phraseChunks = [];
  let speechMs = 0;
  let silenceMs = 0;
  let phraseMs = 0;

  function flushPhrase() {
    if (!speaking) return;
    const chunks = phraseChunks;
    const dur = speechMs;
    const endedAt = Date.now() - Math.round(silenceMs); // when the talking stopped: the pause that ends a phrase counts as delay
    speaking = false;
    phraseChunks = [];
    speechMs = 0;
    silenceMs = 0;
    phraseMs = 0;
    if (dur < minSpeechMs || chunks.length === 0) return;
    const wav = encodeWav(chunks, sampleRate, 16000);
    onPhrase({ wav, durationMs: Math.round(dur), endedAt });
  }

  async function start() {
    if (running) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('This page can’t use a microphone. Open it over https, or in Kriya.');
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      if (['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(err?.name)) throw err; // asked once is enough
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }

    stream.getAudioTracks()[0]?.addEventListener('ended', (ev) => {
      if (running) void stop().then(() => onEnded(ev.message ?? 'The microphone went off. Check that it is connected, then press Start mic again.'));
    });

    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    ctx = new AC();
    if (ctx.state === 'suspended') await ctx.resume();
    sampleRate = ctx.sampleRate || 48000;

    source = ctx.createMediaStreamSource(stream);
    processor = ctx.createScriptProcessor(2048, 1, 1);
    silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    const maxPreRollSamples = Math.round((preRollMs / 1000) * sampleRate);

    processor.onaudioprocess = (ev) => {
      if (!running) return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);

      const level = rmsOf(copy);
      onLevel(Math.min(1, level * 8));

      const frameMs = (copy.length / sampleRate) * 1000;

      if (!speaking) {
        preRoll.push(copy);
        preRollSamples += copy.length;
        while (preRollSamples > maxPreRollSamples && preRoll.length > 1) {
          preRollSamples -= preRoll.shift().length;
        }
        if (level >= threshold) {
          speaking = true;
          phraseChunks = [...preRoll];
          preRoll = [];
          preRollSamples = 0;
          speechMs = frameMs;
          silenceMs = 0;
          phraseMs = frameMs;
        }
      } else {
        phraseChunks.push(copy);
        phraseMs += frameMs;
        if (level >= threshold) {
          speechMs += frameMs;
          silenceMs = 0;
        } else {
          silenceMs += frameMs;
        }
        if (silenceMs >= pauseMs || phraseMs >= maxPhraseMs) {
          flushPhrase();
        }
      }
    };

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);
    running = true;
  }

  async function stop() {
    if (!running) return;
    running = false;
    flushPhrase();
    try { processor?.disconnect(); } catch {}
    try { source?.disconnect(); } catch {}
    try { silentGain?.disconnect(); } catch {}
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
    }
    try { await ctx?.close(); } catch {}
    stream = null;
    ctx = null;
    source = null;
    processor = null;
    silentGain = null;
    preRoll = [];
    preRollSamples = 0;
    onLevel(0);
  }

  return {
    start: () => start().catch((err) => { onError(err); throw err; }),
    stop,
    get running() {
      return running;
    },
  };
}
