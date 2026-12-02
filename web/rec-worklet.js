// The microphone recorder's AudioWorklet (web/voice.js): hands each input block to the page. A file, not a blob: URL,
// because the panel's script-src is 'self' only (server/panelauth.ts).
class R extends AudioWorkletProcessor {
  process(i) {
    const c = i[0] && i[0][0];
    if (c) this.port.postMessage(c.slice(0));
    return true;
  }
}
registerProcessor('rec', R);
