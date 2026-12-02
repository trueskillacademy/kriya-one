// The live view's video on the wire (GET api/video): the same framing as the sound (audio-wire.js), one message =
// [type u8][length u32 BE][payload]. Plain ES module, no DOM: the backend packs, the live view reads.
//   INFO   JSON {w, h, codec, name}: a capture session began (first, and again when the phone rotates)
//   CONFIG H.264 Annex B SPS/PPS (the decoder is configured with INFO.codec, no description: Annex B)
//   KEY    a key frame (Annex B)          DELTA  any other frame
//   STATE  JSON: {device, mirror, error, control, mark, grounding, audio}
//   PING   empty, keeps idle proxies from closing the stream
export { WireReader, pack } from './audio-wire.js';
//   IMAGE  an encoded screenshot (JPEG/PNG) while the video has no picture yet (b20, server/phonesnap.ts)
export const PING = 0, INFO = 1, CONFIG = 2, KEY = 3, DELTA = 4, STATE = 5, IMAGE = 6;
