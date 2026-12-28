// The microphone's sound for an app (appmic.js), from the audio thread straight into the app's frame: about 10 ms at a time.
class Send extends AudioWorkletProcessor {
  constructor() {
    super();
    this.to = null;
    this.part = new Float32Array(512);
    this.n = 0;
    this.port.onmessage = (e) => (this.to = e.data.to ?? null);
  }
  process([input]) {
    const c = input?.[0];
    if (!c || !this.to) return true;
    this.part.set(c, this.n);
    this.n += c.length;
    if (this.n >= this.part.length) {
      this.to.postMessage(this.part, [this.part.buffer]);
      this.part = new Float32Array(512);
      this.n = 0;
    }
    return true;
  }
}
registerProcessor('kriya-mic-send', Send);
