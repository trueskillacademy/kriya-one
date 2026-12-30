// The words of the beeps' switches and of the recordings' format, for Classic's menu (web/app/settings-menu.js) and the OS view's
// voice settings (web/universe/kriya/tools.js).
import { compressedMime, OPUS_BPS } from './voice.js';

/** [setting (web/cue.js), label, what it means] */
export const CUE_SWITCHES = [
  ['on', 'Beeps', 'the bell in the bar: all of these on or off'],
  ['thinking', 'Thinking cue', 'a rising chime when the assistant starts on it'],
  ['ticks', 'Waiting ticks', 'a quiet tick every 5 s while it waits its turn'],
  ['typed', 'For typed messages too', 'else only for what you say'],
];
export const CUES_TESTED = 'thinking, two ticks, not landed';

/** [format (web/voice.js), label, what it means] */
export function formatChoices() {
  const mime = compressedMime();
  const codec = !mime ? null : mime.includes('mp4') ? 'AAC' : 'Opus';
  const replyOpus = !!new Audio().canPlayType('audio/webm; codecs="opus"');
  return [
    ['compressed', `Compressed (${codec ?? 'Opus'} ~${OPUS_BPS / 1000} kbps)`, `${mime ? 'recordings ~10× smaller' : 'recording not supported here: WAV is sent'} · replies ${replyOpus ? 'as Opus, ~2× smaller' : 'as MP3'} · for slow connections`],
    ['wav', 'WAV (lossless)', 'recordings 16 kHz mono, ~32 KB a second · replies as MP3'],
  ];
}
