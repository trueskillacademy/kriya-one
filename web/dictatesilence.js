// Dictation in any app (NAT-DICTATE1), "Stop when I stop talking": the pill's end-of-speech detector, NAT-HANDSFREE1's
// HandsFreeDetector (web/handsfree.js; it works in every voice mode: only the finished take goes to speech-to-text).
// The calibration is short: the user presses the shortcut and starts talking at once. When speech started too early
// to calibrate well, no end is heard and the take simply waits for the shortcut again (never cut off by mistake).
import { HandsFreeDetector } from './handsfree.js';

export const DICTATE_CALIBRATE_MS = 300;

/** feed(samples, rate) the mic blocks; onEnd() once, after speech and then `pauseSec` of quiet. */
export function silenceStopper({ pauseSec, onEnd }) {
  let fired = false;
  const det = new HandsFreeDetector({
    pauseSec,
    calibrateMs: DICTATE_CALIBRATE_MS,
    onEnd: () => {
      if (fired) return;
      fired = true;
      det.close();
      onEnd?.();
    },
  });
  return { feed: (samples, rate) => det.feed(samples, rate), close: () => det.close() };
}
