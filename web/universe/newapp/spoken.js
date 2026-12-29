// Spoken words into a <textarea> while the person may be typing in it: each part has its place there and changes only that.
// Nothing the person typed or changed is ever replaced: once they edit inside a part, only its further words are added.

const words = (s) => s.split(/\s+/).filter(Boolean);

export function textInto(box) {
  const parts = new Set(); // those whose words may still change: { from, to, shown, skip }
  let was = box.value;
  let composing = false;
  let later = [];

  /** The person typed: every place moves with the text around it. */
  function edited() {
    const now = box.value;
    let a = 0;
    const most = Math.min(was.length, now.length);
    while (a < most && was[a] === now[a]) a++;
    let b = 0;
    while (b < most - a && was[was.length - 1 - b] === now[now.length - 1 - b]) b++;
    const end = was.length - b; // was.slice(a, end) is now something else
    const by = now.length - was.length;
    was = now;
    if (end === a && !by) return;
    for (const p of parts) {
      if (p.from === null || a >= p.to) continue;
      if (end <= p.from) (p.from += by), (p.to += by);
      else {
        // Changed by hand inside it: that stays as it is, and what is still to come follows it.
        p.skip += words(p.shown).length;
        p.shown = '';
        p.from = p.to = Math.max(a, Math.min(now.length, Math.max(p.to, end) + by));
      }
    }
  }
  function put(p, text) {
    if (p.from === null) p.from = p.to = box.selectionEnd ?? box.value.length; // where the cursor is when its first words come
    const w = p.skip ? words(text).slice(p.skip).join(' ') : text.trim();
    if (w === p.shown) return;
    const v = box.value;
    const [before, after] = [v.slice(0, p.from), v.slice(p.to)];
    const s = w && `${before && !/\s$/.test(before) ? ' ' : ''}${w}${after && !/^[\s.,;:!?)]/.test(after) ? ' ' : ''}`;
    const by = s.length - (p.to - p.from);
    const [at, top, low] = [[box.selectionStart, box.selectionEnd], box.scrollTop, box.scrollHeight - box.scrollTop - box.clientHeight < 30];
    const move = (x) => (x >= p.to ? x + by : x > p.from ? Math.min(x, p.from + s.length) : x);
    const old = p.to;
    box.setRangeText(s, p.from, p.to, 'preserve');
    box.setSelectionRange(move(at[0]), move(at[1]));
    box.scrollTop = low ? box.scrollHeight : top;
    was = box.value;
    p.shown = w;
    p.to += by;
    for (const q of parts) if (q !== p && q.from !== null && q.from >= old) (q.from += by), (q.to += by);
    box.dispatchEvent(new Event('spoken', { bubbles: true }));
  }
  const now = (f) => (composing ? void later.push(f) : f());

  const on = { input: edited, compositionstart: () => (composing = true), compositionend: () => ((composing = false), edited(), later.splice(0).forEach((f) => f())) };
  for (const [k, f] of Object.entries(on)) box.addEventListener(k, f);
  return {
    /** One part. live(text): its words so far; end(text): all of them ('': what is shown stays). */
    piece() {
      const p = { from: null, to: null, shown: '', skip: 0 };
      parts.add(p);
      return {
        live: (t) => now(() => put(p, t)),
        end: (t) => now(() => (t.trim() && put(p, t), parts.delete(p))),
      };
    },
    close() {
      for (const [k, f] of Object.entries(on)) box.removeEventListener(k, f);
    },
  };
}
