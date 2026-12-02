// Screenshots for a phone's live view while its video has no picture (b20, item 86 a).
//
// The live view of the user's real Pixel over the desk's phone bridge stayed black while screenshots worked: the H.264
// stream started slowly (video_start ~38 s) or its key frame never reached the view. So a view that has had no key
// frame for SNAP.afterMs gets screenshots instead (JPEG from a bridge with the cap "jpeg", else PNG), one at a time,
// at most every SNAP.everyMs (a few per second; on a slow link as fast as they come back), until its first key frame
// arrives. While it waits, the phone is also asked for a key frame (video_keyframe) every SNAP.keyEveryMs. The frames
// go out on the same stream as the video: video-wire IMAGE (6), an encoded image the view draws as it is.
// phonelink.ts calls watch() when a view opens; the watcher stops by itself when the phone has no views.

export const SNAP = {
  afterMs: Number(process.env.LP_PHONE_SNAPSHOT_AFTER_MS ?? 3000),
  everyMs: Number(process.env.LP_PHONE_SNAPSHOT_EVERY_MS ?? 300),
  keyEveryMs: 2000,
  tickMs: 100,
};
export const IMAGE = 6;

export interface SnapViewer {
  res: { write(b: Buffer): unknown; destroyed?: boolean };
  since: number; // when this view opened (or the video restarted for it)
  gotKey: boolean; // a key frame was written to it: it has a picture
}

export interface SnapPhone {
  viewers: () => Iterable<SnapViewer>;
  /** online, agent mode on: screenshots may be asked for */
  usable: () => boolean;
  videoOn: () => boolean;
  caps: () => string[];
  request: (op: string, args?: Record<string, unknown>) => Promise<any>;
  pack: (type: number, payload: Buffer) => Buffer;
  log: (msg: string) => void;
}

const watchers = new Map<string, NodeJS.Timeout>();

/** Watch phone `id`'s views (idempotent): screenshots to those without a picture. */
export function watch(id: string, ph: SnapPhone) {
  if (watchers.has(id)) return;
  let inFlight = false;
  let lastShot = 0;
  let lastKick = 0;
  let wait = 0;
  let sent = 0;
  const waiting = () => {
    const now = Date.now();
    return [...ph.viewers()].filter((v) => !v.gotKey && !v.res.destroyed && now - v.since >= SNAP.afterMs);
  };
  const timer = setInterval(() => {
    const all = [...ph.viewers()];
    if (!all.length) {
      clearInterval(timer);
      watchers.delete(id);
      if (sent) ph.log(`${id}: sent ${sent} screenshots while the video had no picture`);
      return;
    }
    const vs = waiting();
    if (!vs.length || !ph.usable()) return;
    const now = Date.now();
    if (ph.videoOn() && now - lastKick >= SNAP.keyEveryMs) {
      lastKick = now;
      ph.request('video_keyframe').catch(() => {});
    }
    if (inFlight || now - lastShot < SNAP.everyMs || now < wait) return;
    inFlight = true;
    lastShot = now;
    if (!sent) ph.log(`${id}: no picture from the video after ${SNAP.afterMs / 1000} s: screenshots until it comes`);
    const jpeg = ph.caps().includes('jpeg');
    ph.request('screenshot', jpeg ? { format: 'jpeg', scale: 0.5, quality: 60 } : { maxW: 540 })
      .then((r: any) => {
        const b64 = typeof r?.jpeg === 'string' ? r.jpeg : typeof r?.png === 'string' ? r.png : '';
        if (!b64) return;
        const m = ph.pack(IMAGE, Buffer.from(b64, 'base64'));
        for (const v of waiting()) v.res.write(m);
        sent++;
      })
      .catch((e: any) => {
        // locked, a protected screen, busy: the view's state says it; try again a little later
        wait = Date.now() + (e?.code === 'locked' || e?.code === 'secure_screen' ? 3000 : 1000);
      })
      .finally(() => {
        inFlight = false;
      });
  }, SNAP.tickMs);
  timer.unref?.();
  watchers.set(id, timer);
}
