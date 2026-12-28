// Pure-JS 16 kHz mono 16-bit PCM WAV generator for tests and audio fixtures.

export function buildPhraseWav(segments, sampleRate = 16000) {
  // segments: Array<{ type: 'speech' | 'silence', ms: number, freq?: number }>
  const totalSamples = segments.reduce((acc, s) => acc + Math.floor((s.ms / 1000) * sampleRate), 0);
  const dataBytes = totalSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  let offset = 0;
  for (const seg of segments) {
    const n = Math.floor((seg.ms / 1000) * sampleRate);
    if (seg.type === 'speech') {
      const f0 = seg.freq ?? 210;
      for (let i = 0; i < n; i++) {
        const t = i / sampleRate;
        // Soft attack/release envelope + speech-like harmonic sum
        const env = Math.min(1, i / 400, (n - i) / 400);
        const mod = 0.7 + 0.3 * Math.sin(2 * Math.PI * 5 * t);
        const sig =
          (0.45 * Math.sin(2 * Math.PI * f0 * t) +
            0.25 * Math.sin(2 * Math.PI * (f0 * 2.1) * t) +
            0.15 * Math.sin(2 * Math.PI * (f0 * 3.2) * t)) *
          env *
          mod *
          0.55;
        const sample = Math.max(-1, Math.min(1, sig));
        buf.writeInt16LE(Math.round(sample * 0x7fff), 44 + (offset + i) * 2);
      }
    }
    offset += n;
  }
  return buf;
}
