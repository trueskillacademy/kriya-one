// The OS view while Kriya does not answer: one calm message with Reload that stays until it answers again.
//
// A server that stands still keeps its connections open, so a closed WebSocket is not enough to know: the page asks, and
// gives up after WAIT. Any answer is one, also a refusal. Nothing here loads the page again by itself.

const WAIT = 8000; // so long an answer may take (a slow computer that starts a program)
const GRACE = 3000; // a restart of Kriya is mostly over by then: nothing is said
const CALM = 15_000; // between two looks while all is well
const AGAIN = 2000; // and while it is not
const SAYS = { away: 'Kriya isn’t answering. I keep trying.', load: 'The desktop can’t load right now. I keep trying.' };

/** `reload`: what Reload does. → {look: ask now (a connection broke), load(ok): the desktop's own start failed, or is through} */
export function makeReach({ reload, host = document.body }) {
  const bad = new Set();
  let el = null;
  let since = 0; // the first look without an answer
  let asking = false;
  let t = 0;

  function draw() {
    const why = bad.has('away') ? 'away' : bad.has('load') ? 'load' : null;
    if (!why) return el?.remove(), void (el = null);
    if (!el) {
      el = document.createElement('div');
      el.className = 'os-toast os-away';
      el.setAttribute('role', 'status');
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn small', textContent: 'Reload', onclick: reload });
      el.append(document.createElement('p'), b);
      host.append(el);
    }
    const p = el.firstChild;
    if (p.textContent !== SAYS[why]) p.textContent = SAYS[why]; // after it is in the page, so that it is read out
  }
  const set = (why, on) => (on ? bad.add(why) : bad.delete(why), draw());

  async function look() {
    if (asking) return;
    clearTimeout(t);
    if (document.hidden) return; // it asks when it is seen again
    asking = true;
    const at = Date.now();
    const ok = await fetch('/api/panel', { cache: 'no-store', signal: AbortSignal.timeout(WAIT) }).then(() => true, () => false);
    asking = false;
    if (ok) since = 0;
    else since ||= at;
    if (ok || Date.now() - since >= GRACE) set('away', !ok);
    t = setTimeout(look, ok ? CALM : AGAIN);
  }
  document.addEventListener('visibilitychange', () => {
    since = 0; // a computer that slept has its network back a moment later
    void look();
  });
  void look();
  return { look: () => void look(), load: (ok) => set('load', !ok) };
}
