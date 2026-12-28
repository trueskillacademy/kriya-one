// The Meeting Coach's start screen: <kriya-start> (web/shared/kriya-start.js) with the engines a meeting may run on, "Same as
// Kriya" first. It may count down only when the last meeting was started here with "Start by itself next time" ticked:
// then the microphone turns on and the meeting starts, and the line says so. mayCount(): is this an opening that may.
import '../shared/kriya-start.js';
import { h } from '../kit/dom.js';

const SAME = 'same';
/** GET /api/coach/engines and /prefs as <kriya-start> takes them. */
export function startData(d, prefs) {
  const own = d.engines.find((e) => e.harness === d.default?.harness);
  const words = [own?.label ?? d.default?.harness, own?.models?.find((m) => m.id === d.default.model)?.label ?? d.default?.model, d.default?.effort].filter(Boolean);
  const same = { id: SAME, label: `Same as Kriya${words.length ? ` (${words.join(', ')})` : ''}`, ready: !d.default?.why, why: d.default?.why, models: [], efforts: [] };
  const e = prefs?.engine;
  return {
    engines: [same, ...d.engines.map(({ harness, label, ready, why, models, efforts }) => ({ id: harness, label, ready, why, models, efforts }))],
    last: { engine: e?.harness ?? SAME, model: e?.model ?? '', effort: e?.effort ?? '', label: e ? '' : same.label, auto: prefs?.auto },
  };
}
/** The engine a choice means: null is the same as Kriya. */
export const engineOf = (c) => (c.engine === SAME ? null : { harness: c.engine, model: c.model, effort: c.effort });

/** May the browser listen without asking? Not known counts as no. */
export const micAllowed = () => navigator.permissions?.query({ name: 'microphone' }).then((p) => p.state === 'granted', () => false) ?? Promise.resolve(false);

/** api as in coach.js. start(engine | null) rejects with what to say. usesFiles(): do the cards look in files? */
export function startScreen({ api, start, mayCount, usesFiles }) {
  let d = { default: {}, engines: [] };
  const el = h('kriya-start', { 'app-name': 'Meeting Coach', 'data-coach-engine': '', 'start-label': 'Start the coach', 'soon-line': 'The microphone turns on and the meeting starts in' });
  // Something was typed or clicked before the engines were known: no countdown over that.
  let touched = false;
  for (const n of ['pointerdown', 'keydown']) addEventListener(n, () => (touched = true), { capture: true, once: true });
  const $note = h('p', { class: 'coach-engine-note', role: 'status', hidden: true });
  const of = () => d.engines.find((e) => e.harness === (engineOf(el.choice)?.harness ?? d.default?.harness));
  const why = (e) => (e?.files === false ? e.filesWhy || `${e.label} can’t look in files or folders.` : '');
  const draw = () => {
    $note.textContent = usesFiles() ? why(of()) : '';
    $note.hidden = !$note.textContent;
  };
  el.addEventListener('kriya-changed', draw);
  const box = h('div', { class: 'coach-start' }, el, $note);
  Object.assign(box, {
    /** Shown for the first time (it may count down), or again (it waits). */
    show(o) {
      if (el.source) return void el.open({ wait: true, ...o }).then(draw);
      el.source = {
        async engines() {
          let prefs;
          for (let i = 0; ; i++) {
            [d, prefs] = await Promise.all([api('/api/coach/engines'), api('/api/coach/prefs')]);
            d = { default: d.default ?? {}, engines: d.engines ?? [], checking: d.checking };
            if (!d.checking || i >= 3) break; // Kriya has just started, and still looks
            await new Promise((r) => setTimeout(r, 2000));
          }
          const may = prefs?.auto === true && !touched && mayCount() && (await micAllowed());
          el.toggleAttribute('wait', !may);
          queueMicrotask(draw);
          return startData(d, prefs);
        },
        save: (c, { starting }) => api('/api/coach/prefs', starting ? { engine: engineOf(c), auto: c.auto } : { auto: c.auto }, 'PUT'),
        start: (c) => start(engineOf(c)),
      };
    },
    label: (t) => el.setAttribute('start-label', t),
    refresh: draw,
    /** Why cards can't look in files on the engine in use ('' when they can): for the card editor. */
    filesWhy: () => why(of()),
  });
  return box;
}
