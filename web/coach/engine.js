// MEET-CARDS1 · which AI model answers in meetings: "Same as Kriya", or an engine, model and effort of its own. One
// control for the Meeting Coach window's form and Settings → Meeting Coach. The lists are the server's live ones
// (GET /api/coach/engines); the choice is PUT /api/coach/prefs {engine} and never changes the assistant's own model.
import { button, field } from '../kit/kit.js';
import { h } from '../kit/dom.js';

const option = (value, label, disabled = false) => h('option', { value, disabled }, label);

/**
 * api(path, body, method) → JSON or throws. onChange(engine | null) after it was saved. usesFiles(): do the cards look
 * in files (not every engine may)? `.set(engine)` from outside, `.refresh()` when the cards changed.
 */
export function enginePicker({ api, onChange, usesFiles = () => true } = {}) {
  let d = null; // GET /api/coach/engines
  let cur = null;
  let tries = 0;
  const pick = (name) => h('select', { class: 'k-input', name });
  const $engine = pick('coach-engine');
  const $model = pick('coach-model');
  const $effort = pick('coach-effort');
  const $note = h('p', { class: 'coach-engine-note', role: 'status', hidden: true });
  const $left = h('p', { class: 'coach-engine-left', 'data-coach-engine-left': '', hidden: true }); // an engine that isn't offered, and why
  const row = {
    engine: field({ label: 'AI model for meetings', hint: 'Only for the Meeting Coach. Kriya’s own model stays as it is.', control: $engine }),
    model: field({ label: 'Model', control: $model }),
    effort: field({ label: 'Effort', hint: 'Higher thinks longer, so cards come later.', control: $effort }),
  };
  const el = h('div', { class: 'coach-engine', 'data-coach-engine': '', hidden: true }, row.engine, $left, h('div', { class: 'coach-engine-more' }, row.model, row.effort), $note);

  const of = (harness) => d.engines.find((e) => e.harness === harness);
  const own = () => {
    const e = of(d.default?.harness);
    const words = [e?.label ?? d.default?.harness, e?.models?.find((m) => m.id === d.default.model)?.label ?? d.default?.model, d.default?.effort].filter(Boolean);
    return `Same as Kriya${words.length ? ` (${words.join(', ')})` : ''}`;
  };
  const note = (text, action) => {
    $note.hidden = !text;
    $note.replaceChildren(...[text, action].filter(Boolean));
  };

  function draw() {
    if (!d) return;
    el.hidden = false;
    $left.textContent = d.note ?? '';
    $left.hidden = !d.note;
    $engine.replaceChildren(option('', own(), !!d.default?.why), ...d.engines.map((e) => option(e.harness, e.ready ? e.label : `${e.label}: ${e.why || 'not ready'}`, !e.ready)));
    const e = cur && of(cur.harness);
    if (cur && !e) $engine.append(option(cur.harness, `${cur.harness}: not here any more`, true));
    $engine.value = cur?.harness ?? '';
    const models = e?.models ?? [];
    const efforts = e?.efforts ?? [];
    row.model.hidden = !cur || !models.length;
    row.effort.hidden = !cur || !efforts.length;
    $model.replaceChildren(...models.map((m) => option(m.id, m.label)));
    if (cur?.model && !models.some((m) => m.id === cur.model)) $model.append(option(cur.model, cur.model));
    $model.value = cur?.model ?? '';
    $effort.replaceChildren(...efforts.map((x) => option(x, x[0].toUpperCase() + x.slice(1))));
    $effort.value = cur?.effort ?? '';
    if (!cur && d.default?.why) note(d.default.why);
    else if (cur && !e?.ready) note(`${e?.label ?? cur.harness} can’t be used now${e?.why ? `: ${e.why}` : ''}.`, button({ label: 'Use Same as Kriya', size: 'sm', attrs: { 'data-act': 'engine-same' }, onClick: () => (save(null), $engine.focus()) }));
    else if (cur && e.files === false && usesFiles()) note(e.filesWhy || `${e.label} can’t look in files or folders.`);
    else note('');
  }

  async function save(next) {
    const was = cur;
    cur = next;
    draw();
    try {
      await api('/api/coach/prefs', { engine: next }, 'PUT');
      onChange?.(next);
    } catch (e) {
      cur = was;
      draw();
      note(`Not saved: ${e.message}`);
    }
  }
  const middle = (list) => (list.includes('medium') ? 'medium' : list[0]);
  $engine.addEventListener('change', () => {
    const e = $engine.value && of($engine.value);
    save(e ? { harness: e.harness, model: e.models?.[0]?.id ?? '', effort: middle(e.efforts ?? []) ?? '' } : null);
  });
  $model.addEventListener('change', () => save({ ...cur, model: $model.value }));
  $effort.addEventListener('change', () => save({ ...cur, effort: $effort.value }));

  el.set = (engine) => ((cur = engine ?? null), draw());
  el.refresh = draw;
  /** Why cards can't look in files on the engine in use ('' when they can): for the card editor. */
  el.filesWhy = () => {
    const e = d && of(cur?.harness ?? d.default.harness);
    return e?.files === false ? e.filesWhy || `${e.label} can’t look in files or folders.` : '';
  };
  /** Both lists again. An older server without them (404): the control stays hidden, everything runs as Kriya. */
  el.load = async () => {
    const [engines, prefs] = await Promise.all([api('/api/coach/engines'), api('/api/coach/prefs')]);
    d = { default: engines.default ?? {}, engines: engines.engines ?? [], note: engines.note };
    if (engines.checking && tries++ < 10) setTimeout(() => el.load().catch(() => {}), 3000); // Kriya has just started
    el.set(prefs.engine);
    return prefs;
  };
  return el;
}
