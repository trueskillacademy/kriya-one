// "Add New App": which AI builds the app. One line that says it, and behind it the pickers of <kriya-start>
// (web/shared/kriya-start.js), here without a Start of their own. The server says what there is and what is chosen first
// (server/osnewappai.ts) and looks at the choice again.
import '../../shared/kriya-start.js';

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * into: the element it fills. now: what this app has already, or null. from: who says what there is (Live review asks its own). Returns { choice(): the choice for the server, or
 * undefined while it is not known (the usual one is then used), none(): no AI is ready }.
 */
export function aiLine(desk, into, now = null, from = '/api/os/newapp/ai') {
  into.className = 'na-ai';
  into.innerHTML = '<details><summary><span class="lb">AI</span><span class="now">Looking…</span><span class="ch">Change</span></summary><p class="na-ai-why" hidden></p><kriya-start choose bare></kriya-start></details>';
  const [box, words, why, pick] = ['details', '.now', '.na-ai-why', 'kriya-start'].map((q) => into.querySelector(q));
  let data = null;
  const say = () => {
    const { engine, model, effort } = pick.choice;
    const e = data?.engines.find((x) => x.id === engine);
    words.textContent = !data ? 'Looking…' : e ? [e.label, e.models.find((m) => m.id === model)?.label, effort && `${cap(effort)} effort`].filter(Boolean).join(' · ') : data.checking ? 'Kriya is still looking' : 'None is ready';
  };
  pick.addEventListener('kriya-changed', () => {
    say();
    if (pick.choice.engine !== data?.choice?.engine) why.hidden = true; // that was about the one before
  });
  pick.source = {
    async engines() {
      const d = await desk.api(from);
      const mine = now && { engine: now.engine, model: now.model, effort: now.effort };
      const e = mine && d.engines.find((x) => x.id === mine.engine);
      const good = e?.ready && (!e.models.length || e.models.some((m) => m.id === mine.model));
      if (good) Object.assign(d, { choice: mine, note: '' });
      else if (mine && d.engines.length) d.note = `${e?.ready === false ? `${e.why.includes(e.label) ? '' : `${e.label}: `}${e.why}` : 'What it was built with is not offered any more.'}${d.choice ? ' Another AI is chosen here. Try again uses it.' : ''}`;
      data = d;
      why.textContent = d.note ?? '';
      why.hidden = !d.note;
      if (d.note || (d.engines.length && !d.choice)) box.open = true;
      queueMicrotask(say);
      return { engines: d.engines, last: d.choice };
    },
    save: async () => {},
    start: async () => {},
  };
  return {
    choice: () => (data && pick.choice.engine ? { engine: pick.choice.engine, model: pick.choice.model, effort: pick.choice.effort } : undefined),
    none: () => !!data?.engines.length && !data.engines.some((e) => e.ready),
  };
}
