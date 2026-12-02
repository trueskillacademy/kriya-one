// The live view's jitter buffer, run in an AudioWorklet (and imported by test/audio-buffer-test.mjs).
// Decoded sound (stereo Float32, 48 kHz) is queued in a ring; playback starts once targetMs is queued.
// - Underrun: when the queue is about to run dry the output fades to silence over the samples that are left (≤ 8 ms),
//   so there's no click; then it waits until the (now larger) target is queued again and fades back in.
// - Adaptive target: starts at startMs (200), grows by growMs (80) on each underrun up to maxMs (500), and shrinks by
//   20 ms every 10 s once there's been no underrun for 30 s, down to minMs.
// - Too much queued (a burst after a stall, or clock drift): when the queue stayed above target + 120 ms for 2 s,
//   the excess is skipped between a fade out and a fade in.
// The processor posts its stats ({bufferMs, targetMs, underruns, gapMs, trims, fades, ...}) every 250 ms.
export class JitterBuffer {
  constructor(rate = 48000, o = {}) {
    this.rate = rate;
    this.cap = Math.round(rate * (o.capS ?? 2));
    this.L = new Float32Array(this.cap);
    this.R = new Float32Array(this.cap);
    this.r = 0; this.n = 0;
    this.minMs = o.minMs ?? 200; this.maxMs = o.maxMs ?? 500; this.growMs = o.growMs ?? 80;
    this.targetMs = o.startMs ?? 200;
    this.fade = Math.round(rate * (o.fadeMs ?? 8) / 1000);
    this.g = 0; this.playing = false; this.started = false; this.trim = 0;
    this.clock = 0; this.lastUnderrun = 0; this.lastShrink = 0; this.winStart = 0; this.winMin = Infinity;
    this.stats = { underruns: 0, gapSamples: 0, trims: 0, trimmed: 0, overflow: 0, fades: 0 };
  }

  get bufferMs() { return (this.n / this.rate) * 1000; }
  ms(n) { return Math.round((n * this.rate) / 1000); }

  /** Queue decoded samples (r may be null: mono). */
  push(l, r) {
    r ??= l;
    for (let i = 0; i < l.length; i++) {
      if (this.n === this.cap) { this.r = (this.r + 1) % this.cap; this.n--; this.stats.overflow++; }
      const w = (this.r + this.n) % this.cap;
      this.L[w] = l[i]; this.R[w] = r[i];
      this.n++;
    }
  }

  /** Fill one render quantum. */
  process(outL, outR) {
    const step = 1 / this.fade;
    for (let i = 0; i < outL.length; i++) {
      if (!this.playing && this.n >= this.ms(this.targetMs)) this.playing = this.started = true;
      let want = this.playing && !this.trim ? 1 : 0;
      if (this.playing && this.n <= Math.ceil(this.g * this.fade)) {
        if (want && this.g === 1) this.stats.fades++;
        want = 0; // about to run dry: fade over what's left
      }
      if (this.g < want) this.g = Math.min(want, this.g + step); else if (this.g > want) this.g = Math.max(want, this.g - step);
      if (this.trim && this.g === 0 && this.playing) {
        const k = Math.min(this.trim, this.n);
        this.r = (this.r + k) % this.cap; this.n -= k;
        this.stats.trimmed += k; this.trim = 0;
      }
      if (this.playing && this.n > 0) {
        outL[i] = this.L[this.r] * this.g; outR[i] = this.R[this.r] * this.g;
        this.r = (this.r + 1) % this.cap; this.n--;
        if (this.n === 0) {
          this.playing = false; this.g = 0;
          this.stats.underruns++;
          this.lastUnderrun = this.clock;
          this.targetMs = Math.min(this.maxMs, this.targetMs + this.growMs);
        }
      } else {
        outL[i] = 0; outR[i] = 0;
        if (this.started) this.stats.gapSamples++;
      }
      this.clock++;
    }
    this.adapt();
  }

  adapt() {
    const t = this.ms(this.targetMs);
    if (this.playing) this.winMin = Math.min(this.winMin, this.n);
    if (this.clock - this.winStart >= this.rate * 2) {
      if (this.playing && !this.trim && this.winMin > t + this.ms(120)) { this.trim = this.winMin - t; this.stats.trims++; }
      this.winStart = this.clock; this.winMin = Infinity;
    }
    if (this.targetMs > this.minMs && this.clock - this.lastUnderrun >= this.rate * 30 && this.clock - this.lastShrink >= this.rate * 10) {
      this.targetMs = Math.max(this.minMs, this.targetMs - 20);
      this.lastShrink = this.clock;
    }
  }

  snapshot() {
    const s = this.stats;
    return { bufferMs: Math.round(this.bufferMs), targetMs: this.targetMs, playing: this.playing, underruns: s.underruns, gapMs: Math.round((s.gapSamples / this.rate) * 1000),
      trims: s.trims, trimmedMs: Math.round((s.trimmed / this.rate) * 1000), overflowMs: Math.round((s.overflow / this.rate) * 1000), fades: s.fades };
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('kriya-jitter', class extends AudioWorkletProcessor {
    constructor(opt) {
      super();
      this.jb = new JitterBuffer(sampleRate, opt?.processorOptions ?? {});
      this.next = 0;
      this.port.onmessage = (e) => {
        const m = e.data;
        if (m.l) this.jb.push(m.l, m.r);
        else if (m.reset) this.jb = new JitterBuffer(sampleRate, opt?.processorOptions ?? {});
      };
    }
    process(_in, outs) {
      const o = outs[0];
      this.jb.process(o[0], o[1] ?? new Float32Array(o[0].length));
      if (currentTime >= this.next) { this.next = currentTime + 0.25; this.port.postMessage(this.jb.snapshot()); }
      return true;
    }
  });
}
