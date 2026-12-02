// browser_audio in the live view (item 55, lib/sound.mjs). The assistant's request arrives as state {sound: {on, volume,
// at}}. On: play, if this device lets a page start sound by itself (an AudioContext made now runs: the user already
// tapped this view, or a WebView that allows it, like the Kriya Android app with setMediaPlaybackRequiresUserGesture
// (false)); else a big "Tap to hear" button over the view, and the tap (a user gesture) starts it. Off: stop.
// Each change is reported to the backend (report: POST api/sound), so the verb can say "playing" or which devices it
// waits for. A request is acted on once (its `at`); a reconnect replays the same one, which is ignored.
export function tapToHear({ stage, start, stop, playing, running, problem = () => null, volume, report }) {
  let handled = 0;
  const wrap = Object.assign(document.createElement('div'), { id: 'tapwrap', className: 'tap', hidden: true });
  const btn = Object.assign(document.createElement('button'), { id: 'taptohear', type: 'button', className: 'tapbtn' });
  btn.innerHTML = '<span class="tapicon" aria-hidden="true">🔊</span><span>Tap to hear</span>';
  btn.setAttribute('aria-label', 'Tap to hear the browser\'s sound');
  const note = Object.assign(document.createElement('div'), { className: 'tapnote', textContent: 'The assistant turned on the browser\'s sound' });
  const later = Object.assign(document.createElement('button'), { type: 'button', className: 'taplater', textContent: 'Not now' });
  wrap.append(btn, note, later);
  stage.append(wrap);

  const sync = () => report({ req: handled, playing: playing() && running() && !problem(), waiting: !wrap.hidden, problem: problem()?.short ?? null });
  const hide = () => { wrap.hidden = true; };
  // An AudioContext's state settles a moment after it is made (suspended → running when it may start).
  const settle = async (isRunning, ms) => { for (const end = Date.now() + ms; !isRunning() && Date.now() < end;) await new Promise((r) => setTimeout(r, 50)); return isRunning(); };
  async function canStartAlone() {
    if (navigator.userActivation?.hasBeenActive) return true;
    let c;
    try { c = new AudioContext(); } catch { return false; }
    const ok = await settle(() => c.state === 'running', 300);
    c.close().catch(() => {});
    return ok;
  }

  btn.onclick = async () => {
    hide();
    if (playing()) stop(); // started without a gesture and still suspended: start again inside this one
    if (start() !== false) await settle(running, 1500);
    sync();
  };
  later.onclick = () => { hide(); sync(); };

  return {
    sync,
    hide,
    /** The request from the state event. */
    async apply(snd) {
      if (!snd || snd.at === handled) return;
      handled = snd.at;
      if (!snd.on) {
        hide();
        if (playing()) stop();
        return sync();
      }
      if (snd.volume != null) volume(snd.volume);
      if (playing() && running()) { hide(); return sync(); }
      if (playing()) stop();
      if (await canStartAlone() && start() !== false && (await settle(running, 1500))) { hide(); return sync(); }
      if (playing()) stop();
      wrap.hidden = false;
      sync();
    },
  };
}
