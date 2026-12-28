// The other end of micsend.js, in the app's own page (web/bridge.js): what arrives becomes the sound of its microphone. Two
// parts wait before it plays, so that a late one leaves no hole; when many wait (the page was busy), the oldest are left out.
const START = 1024;
const MOST = 6144;
class Play extends AudioWorkletProcessor {
  constructor() {
    super();
    this.parts = [];
    this.at = 0; // read so far of the first one
    this.waiting = 0;
    this.on = false;
    this.port.onmessage = (e) => {
      const from = e.data.from;
      from.onmessage = (m) => {
        this.parts.push(m.data);
        this.waiting += m.data.length;
        while (this.waiting > MOST) this.drop();
      };
    };
  }
  drop() {
    this.waiting -= this.parts.shift().length - this.at;
    this.at = 0;
  }
  process(_in, [[out]]) {
    if (!this.on && this.waiting < START) return true;
    this.on = this.waiting >= out.length;
    for (let i = 0; this.on && i < out.length; ) {
      const p = this.parts[0];
      const n = Math.min(out.length - i, p.length - this.at);
      out.set(p.subarray(this.at, this.at + n), i);
      i += n;
      this.at += n;
      this.waiting -= n;
      if (this.at === p.length) this.parts.shift(), (this.at = 0);
    }
    return true;
  }
}
registerProcessor('kriya-mic-play', Play);
