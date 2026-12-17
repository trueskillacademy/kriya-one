// Kriya One → Settings → Assistant → Engines (0.4.7, N14): the one card for the engines. Until 0.4.6 there were two
// cards (Engine: the assistant's own; Engines: the registry); now one list holds every engine (Claude Code, Codex,
// Antigravity, the local model) with its sign-in state and usage, and the user marks the assistant's default in it (a
// radio, "Default"): a change is applied with Use this engine, which restarts Kriya One onto it (the flow the Engine
// card had). An engine opened in the list shows its model and effort: for the default engine they are the assistant's
// (POST /api/one/engine), for another one what its workers get when the assistant names none (POST
// /api/one/engines/settings engineDefaults, server/engineregistry.ts); its sign-in, sign-out and usage are there too.
// The card's second tab is "Workers use by default" (an engine and a model per kind of task, and the reminder that
// keeps the assistant free); the engines each joined machine reports (Kriya Host) are under the list.
// EN1: open-source engines (a harness × a model endpoint, cards/ossengines.js) are listed under the signed-in ones, the
// "Open source" tab builds them (harnesses, My models, Create engine), and the defaults tab offers them per kind.
// Setup's Engine step stays cards/engine.js (engineCard with a "next"), whose parts this card uses.
// The card is live (web/kit/live.js): the registry is asked again every minute and when another card repaints, and only
// what changed is patched (a chip, a quota bar); an opened engine's controls are made once per what they show, so a
// model picked and not saved yet, a sign-in half done and the focus stay.

import { button, chip, confirm, disclosure, tabs, toggle } from '../../kit/kit.js';
import { liveDownloadSlot } from '../../downloads.js';
import { icon } from '../../icons.js';
import { patch } from '../../kit/live.js';
import { api, panelCall } from '../core.js';
import { reload, S } from '../state.js';
import { busy, every, h, live, msg, restartNotice, say } from '../ui.js';
import { agyModelsBox, ENGINE_TEXT, localModelBox, signInBox } from './engine.js';
import { ossEngines } from './ossengines.js';

const KIND = {
  coding: ['Coding', 'apps, games, scripts, fixes'],
  research: ['Research', 'reports, comparisons, look-ups'],
  images: ['Images', 'pictures, logos, banners'],
  mechanical: ['Mechanical jobs', 'renames, conversions, extraction'],
};

// What is kept while the page lives: the tab open last, the engines opened.
let lastTab = 'list';
const opened = new Set();

// Antigravity's model ids carry their own effort (gemini-4-hydrogen-low): the Effort box is the model's then.
const ownEffort = (m) => (/-(low|medium|high|xhigh|max)$/i.exec(m) ?? /\((low|medium|high|xhigh|max)\)$/i.exec(m))?.[1]?.toLowerCase() ?? null;
const UNSUPPORTED_TOOLSET = new Set(['codex', 'agy']);
const isToolsetPreset = (t) => t === 'shell-web' || t === 'shell';
const toolsetLabel = (t) => (!t || t === 'full' ? 'full' : isToolsetPreset(t) ? 'shell + image + web' : Array.isArray(t) ? t.join(', ') : String(t));
const customToolset = (s) => {
  const items = String(s ?? '').trim().split(/[\s,]+/).filter(Boolean);
  return items.length ? items : '';
};

export function enginesCard() {
  const E = S.engine;
  const $m = msg();
  let data = null; // the registry (GET /api/one/engines)
  let shown = ''; // the registry as drawn (JSON): the same answer changes nothing
  let pick = (E.chosen ?? E.running).id; // the engine marked Default (saved, or not yet)
  // A Local model: one saved in Models & services, or a new address typed here.
  let localNew = !(E.list.find((x) => x.id === 'local')?.services ?? []).length;
  const chosen = () => E.chosen ?? E.running;
  const reg = (id) => data?.engines.find((x) => x.id === id) ?? null;
  const isTyped = (e) => e.id === 'local' && (localNew || !(e.services ?? []).length);
  const label = (id) => E.list.find((x) => x.id === id)?.label ?? oss?.engines().find((x) => x.id === id)?.label ?? id;

  /** The state read again (an engine signed in, the default saved): this card with it. */
  const fresh = async () => {
    await reload();
    Object.assign(E, S.engine);
  };

  // ---------------------------------------------------------------- the open-source engines (EN1)

  const saveDefaults = async (part) => {
    const r = await api('/api/one/engines/settings', { workerDefaults: part });
    if (data) data.settings = r.settings;
    shown = JSON.stringify(data);
    draw();
    return r;
  };
  const oss = ossEngines({ $m, chosen, defaults: () => data?.settings?.workerDefaults ?? {}, saveDefaults, fresh: async () => (await fresh(), draw()), redraw: () => draw(), showTab: (id) => $tabs.select(id) });

  // ---------------------------------------------------------------- the parts made once per card

  const signs = new Map(); // an engine's id → its sign-in box
  // A sign-in or sign-out: the row's chip follows its answer at once (the registry is asked again meanwhile).
  const signedTo = (id, v) => {
    const x = data?.engines.find((y) => y.id === id);
    if (!x || typeof v?.signedIn !== 'boolean') return;
    x.signedIn = v.signedIn;
    // Signed out: its quota is no longer known (the registry says so again on its next look).
    if (!v.signedIn) Object.assign(x, { quota: null, quotaWhy: 'sign in to see it', account: null });
  };
  const signOf = (e) => signs.get(e.id) ?? signs.set(e.id, signInBox(e, async (v) => (signedTo(e.id, v), await fresh(), load().catch(() => {}), draw()))).get(e.id);
  const folds = new Map();
  // An engine's sign-in (signed in: Sign out) under a fold, open when the engine is opened (NAT-AGY3: at the top).
  const signFold = (e) => {
    const sign = signOf(e);
    sign.sync?.(e);
    const f = folds.get(e.id) ?? folds.set(e.id, disclosure({ summary: `Sign in to ${e.label}`, hint: ' ', open: true, attrs: { 'data-key': `sign-${e.id}`, 'data-sign': e.id } }, sign.el)).get(e.id);
    const hint = e.signedIn ? 'signed in · sign out' : e.signedIn === null ? 'not checked yet' : 'not signed in';
    const $h = f.querySelector('.k-disclosure-hint');
    if ($h && $h.textContent !== hint) $h.textContent = hint;
    return f;
  };
  /**
   * NAT-AGY3: Sign out / Sign in in the engine's own row, next to its "signed in" chip (never only at the foot of the
   * opened engine): Sign out asks first, then signs out in the engine's sign-in box (opened, so its answer and a
   * Force sign out show there); Sign in opens the engine with its sign-in unfolded at the top.
   */
  const showSign = (e) => {
    if (!opened.has(e.id)) opened.add(e.id);
    draw();
    const f = signFold(e);
    f.open = true;
    requestAnimationFrame(() => f.scrollIntoView?.({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
  };
  const signAct = (e) => {
    if (!e.available || e.id === 'local' || e.signedIn === null) return null;
    if (!e.signedIn) return button({ label: 'Sign in', variant: 'primary', size: 'sm', attrs: { 'data-act': 'eng-signin', 'data-engine': e.id, 'aria-label': `Sign in to ${e.label}` }, onClick: () => showSign(e) });
    return button({ label: 'Sign out', variant: 'danger-quiet', size: 'sm', attrs: { 'data-act': 'eng-signout', 'data-engine': e.id, 'aria-label': `Sign out of ${e.label}` }, onClick: async (ev) => {
      const b = ev.currentTarget;
      if (!(await confirm({ title: `Sign out of ${e.label}?`, message: `The assistant and its workers can’t use ${e.label} until you sign in again. You can sign in again right away.`, ok: 'Sign out', danger: true }))) return;
      showSign(e);
      await busy(b, () => signOf(e).run('logout'));
    } });
  };
  let agy = null;
  const notes = disclosure({ summary: 'About local models', hint: `${(E.localNotes ?? []).length} notes`, attrs: { 'data-key': 'local-notes' } }, h('ul', { class: 'notes note', 'data-local-notes': '' }, (E.localNotes ?? []).map((n) => h('li', {}, n))));

  // ---------------------------------------------------------------- an opened engine's controls

  // One panel per opened engine, made again only when what it shows changed (its sig): each of its elements under a
  // key of its own, so patch() never mixes two panels; the buttons read the panel of the moment.
  const panels = new Map();
  let builds = 0;
  // 'main': the assistant's model and effort (the engine marked Default); 'held': the assistant's engine while another
  // is marked and not saved yet; 'worker': what its workers get.
  const modeOf = (e) => (e.id === pick ? 'main' : e.id === chosen().id ? 'held' : 'worker');

  /** Model (a list; for Codex and Antigravity also the id of one the list doesn't have) and effort, with Antigravity's own effort. */
  const pickers = (e, { names, model, effort, models = e.models ?? [], custom = e.id === 'codex' || e.id === 'agy', blankModel = null, blankEffort = null }) => {
    const listed = (id) => models.some((m) => m.id === id);
    const $model = h('select', { name: names.model, 'aria-label': 'Model' }, blankModel ? h('option', { value: '' }, blankModel) : null, models.map((m) => h('option', { value: m.id, selected: model === m.id }, m.label)));
    // The id box is for a model the list doesn't have; picking from the list empties it (the box wins otherwise).
    const $custom = custom ? h('input', { name: names.custom, placeholder: e.id === 'codex' ? 'or a model id, e.g. gpt-5.5' : 'or a model id, e.g. gemini-3.8-flash-high', value: model && !listed(model) ? model : '', 'aria-label': 'Model id' }) : null;
    if ($custom) $model.addEventListener('change', () => ($custom.value = ''));
    const $effort = h('select', { name: names.effort, 'aria-label': 'Effort' }, blankEffort ? h('option', { value: '' }, blankEffort) : null, E.efforts.map((x) => h('option', { value: x, selected: effort === x }, x)));
    const $note = e.id === 'agy' ? h('span', { class: 'muted small', 'data-note': 'agy-effort' }) : null;
    const syncEffort = () => {
      if (!$note) return;
      const own = ownEffort($custom?.value.trim() || $model.value);
      $effort.disabled = !!own;
      if (own) $effort.value = own;
      $note.textContent = own ? `Set by the model: ${own} (Antigravity’s model ids carry their effort)` : '';
    };
    $model.addEventListener('change', syncEffort);
    $custom?.addEventListener('input', syncEffort);
    syncEffort();
    if (e.id === 'agy' && e.available) (agy ??= agyModelsBox($m)).attach(e, $model);
    return { $model, $custom, $effort, $note, model: () => $custom?.value.trim() || $model.value };
  };

  /** NAT-SHELL1/2: worker toolset selector (Full | Shell + image + web | Custom…) + soft steering tick-box for unsupported engines. */
  const toolsetControl = (e, cur, curSoft) => {
    const initMode = Array.isArray(cur) ? 'custom' : isToolsetPreset(cur) ? 'shell-web' : 'full';
    const canSoft = UNSUPPORTED_TOOLSET.has(e.id);
    const $sel = h('select', { name: `worker-${e.id}-toolset`, 'aria-label': 'Worker toolset', 'data-toolset': e.id },
      h('option', { value: 'full', selected: initMode === 'full' }, 'Full (default)'),
      h('option', { value: 'shell-web', selected: initMode === 'shell-web' }, 'Shell + image + web'),
      h('option', { value: 'custom', selected: initMode === 'custom' }, 'Custom…'));
    const $custom = h('input', { name: `worker-${e.id}-toolset-custom`, value: Array.isArray(cur) ? cur.join(', ') : '', placeholder: 'shell, image, read, edit, write, search, web', 'aria-label': 'Custom tools list', autocomplete: 'off', style: initMode === 'custom' ? '' : 'display:none' });
    const $scope = h('span', { class: 'muted small', style: 'display:block;margin-top:4px', 'data-toolset-scope': e.id }, 'Applies to workers only; the assistant keeps all its tools.');
    const $note = h('span', { class: 'small', style: 'color:var(--ts-warning);display:none', 'data-toolset-note': e.id });
    const $soft = canSoft ? h('input', { type: 'checkbox', name: `worker-${e.id}-shell-soft`, 'data-shell-soft': e.id, checked: !!curSoft, style: 'width:auto;margin-top:2px;flex:none' }) : null;
    const $softRow = $soft ? h('label', { class: 'small', style: 'display:flex;align-items:flex-start;gap:8px;margin-top:6px;font-weight:400' }, $soft, h('span', {}, 'Prefer shell + reading images + web (soft steering via system instruction)')) : null;
    const sync = () => {
      $custom.style.display = $sel.value === 'custom' ? '' : 'none';
      const unsupported = $sel.value !== 'full' && canSoft;
      $note.style.display = unsupported ? 'block' : 'none';
      $note.textContent = unsupported ? `shell toolset not supported on ${e.label}: it runs with its full tools` : '';
    };
    $sel.addEventListener('change', sync);
    sync();
    return {
      $el: h('div', {}, h('label', {}, 'Worker toolset', $sel, $custom), $scope, $note, $softRow),
      $sel,
      $custom,
      $soft,
      value: () => ($sel.value === 'custom' ? customToolset($custom.value) : $sel.value),
      soft: () => !!$soft?.checked,
    };
  };

  // The assistant's model and effort, and Use this engine / Restart onto it / Save (the Engine card's flow).
  const mainPanel = (k, e) => {
    const c = chosen();
    const same = c.id === e.id;
    const local = e.id === 'local';
    const typed = isTyped(e);
    const $service = local ? h('select', { name: 'engine-service', 'aria-label': 'Local model service' }, (e.services ?? []).map((x) => h('option', { value: x.id, selected: (same ? c.service : null) === x.id }, `${x.label} · ${x.url}`))) : null;
    const localModels = () => (e.models ?? []).filter((m) => m.service === $service.value);
    const p = pickers(e, { names: { model: 'engine-model', custom: 'engine-model-id', effort: 'engine-effort' }, model: same ? c.model : '', effort: same ? c.effort || 'medium' : 'medium', ...(local ? { models: localModels(), custom: false } : {}) });
    $service?.addEventListener('change', () => p.$model.replaceChildren(...localModels().map((m) => h('option', { value: m.id }, m.label))));
    const body = () => ({ id: e.id, model: p.model(), effort: p.$effort.value, ...(local ? { service: $service.value } : {}) });
    const use = async () => {
      try {
        const r = await api('/api/one/engine', body());
        await fresh();
        if (r.restart && r.canRestart) return restartNotice($m, `Kriya One restarts to run on ${e.label}…`);
        pick = chosen().id;
        draw();
        say($m, r.restart ? `Saved. Restart Kriya One to run on ${e.label}.` : 'Saved.', 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    };
    const curDef = data?.settings?.engineDefaults?.[e.id];
    const ts = toolsetControl(e, curDef?.toolset, curDef?.shellSoft);
    const $tsSave = button({ label: 'Save toolset', size: 'sm', type: 'submit', attrs: { 'data-act': 'worker-toolset-save' } });
    const saveToolset = (ev) => {
      ev.preventDefault();
      busy($tsSave, async () => {
        try {
          const patch = { toolset: ts.value(), ...(UNSUPPORTED_TOOLSET.has(e.id) ? { shellSoft: ts.soft() } : {}) };
          const r = await api('/api/one/engines/settings', { engineDefaults: { [e.id]: patch } });
          if (data) data.settings = r.settings;
          shown = JSON.stringify(data);
          draw();
          say($m, `Saved. Workers on ${e.label} get it from their next spawn.`, 'ok');
        } catch (err) {
          say($m, err.message, 'err');
        }
      });
    };
    const words = !same ? 'Use this engine' : E.restart ? 'Restart onto it' : 'Save model and effort';
    return {
      $what: h('p', { class: 'eng-mode small', 'data-key': `eng-mode-${k}`, 'data-mode': 'main' }, same ? 'The assistant runs on it: its model and effort. Saving a change restarts Kriya One.' : `The assistant’s engine once you use it: ${label(c.id)} stays until then, and Kriya One restarts onto ${e.label}.`),
      $service: local && !typed ? h('label', { 'data-key': `engine-service-${k}` }, 'Local model', $service) : null,
      $fields: e.available ? h('div', { class: 'grid2 align-start', 'data-key': `engine-fields-${k}` }, typed ? null : h('label', {}, 'Model', p.$model, p.$custom), h('label', {}, 'Effort', p.$effort, p.$note)) : null,
      $switch: local && (e.services ?? []).length ? h('div', { class: 'row', 'data-key': `local-switch-${k}` }, h('button', { class: 'link', type: 'button', 'data-act': 'local-switch', onclick: () => ((localNew = !typed), draw()) }, typed ? 'Use a saved local model instead' : 'Add another local model (its address)')) : null,
      $local: local && typed ? localModelBox(E, { first: false, effort: () => p.$effort.value, key: `engine-local-${k}`, onSaved: async (r) => {
        await fresh();
        localNew = false;
        if (r.saved?.restart && r.saved.canRestart) return restartNotice($m, `Kriya One restarts to run on ${r.model}…`);
        pick = chosen().id;
        draw();
        say($m, r.saved?.restart ? `Saved. Restart Kriya One to run on ${r.model}.` : `Saved: ${r.model} at ${r.url} (Models & services).`, 'ok');
      } }) : null,
      $act: typed || !e.available ? null : h('div', { class: 'row', 'data-key': `engine-act-${k}` },
        button({ label: words, variant: 'primary', attrs: { 'data-act': 'engine-use' }, onClick: (ev) => busy(ev.currentTarget, use) }),
        same ? null : button({ label: `Keep ${label(c.id)}`, variant: 'secondary', attrs: { 'data-act': 'engine-keep' }, onClick: () => keep(c.id) })),
      $toolset: e.available ? h('form', { class: 'eng-worker', 'data-key': `worker-ts-${k}`, onsubmit: saveToolset }, h('div', { class: 'grid2 align-start' }, ts.$el), h('div', { class: 'row' }, $tsSave)) : null,
    };
  };

  // What a worker on this engine gets when the assistant names no model, effort or toolset.
  const workerPanel = (k, e) => {
    const cur = data?.settings?.engineDefaults?.[e.id] ?? { model: '', effort: '' };
    const local = e.id === 'local';
    const p = pickers(e, { names: { model: `worker-${e.id}-model`, custom: `worker-${e.id}-model-id`, effort: `worker-${e.id}-effort` }, model: cur.model, effort: cur.effort, blankModel: 'Its default model', blankEffort: 'The usual (medium)', ...(local ? { models: [], custom: false } : {}) });
    if (cur.model && !(e.models ?? []).some((m) => m.id === cur.model) && !p.$custom) p.$model.append(h('option', { value: cur.model, selected: true }, cur.model));
    const ts = toolsetControl(e, cur.toolset, cur.shellSoft);
    const $save = button({ label: 'Save', variant: 'primary', type: 'submit', attrs: { 'data-act': 'worker-save' } });
    const save = (ev) => {
      ev.preventDefault();
      busy($save, async () => {
        try {
          const patch = { model: local ? '' : p.model(), effort: p.$effort.value, toolset: ts.value(), ...(UNSUPPORTED_TOOLSET.has(e.id) ? { shellSoft: ts.soft() } : {}) };
          const r = await api('/api/one/engines/settings', { engineDefaults: { [e.id]: patch } });
          if (data) data.settings = r.settings;
          shown = JSON.stringify(data);
          draw();
          say($m, `Saved. Workers on ${e.label} get it from the assistant’s next turn.`, 'ok');
        } catch (err) {
          say($m, err.message, 'err');
        }
      });
    };
    return {
      $what: h('p', { class: 'eng-mode small', 'data-key': `eng-mode-${k}`, 'data-mode': 'worker' }, `What a worker on ${e.label} gets when the assistant names no model, effort or toolset. (The assistant itself runs on ${label(chosen().id)}: mark ${e.label} Default to run it here.)`),
      $fields: e.available ? h('form', { class: 'eng-worker', 'data-key': `worker-form-${k}`, onsubmit: save },
        h('div', { class: 'grid2 align-start' }, local ? h('p', { class: 'muted small' }, 'Local workers use the model chosen in ', h('a', { href: '#settings/models/local-models' }, 'Models & services → Local models'), '.') : h('label', {}, 'Model', p.$model, p.$custom), h('label', {}, 'Effort', p.$effort, p.$note), ts.$el),
        h('div', { class: 'row' }, $save)) : null,
    };
  };

  const heldPanel = (k, e) => ({
    $what: h('p', { class: 'eng-mode small', 'data-key': `eng-mode-${k}`, 'data-mode': 'held' }, `The assistant’s engine until you use ${label(pick)} (under it), or keep this one.`),
    $act: h('div', { class: 'row', 'data-key': `engine-held-${k}` }, button({ label: `Keep ${e.label}`, variant: 'secondary', attrs: { 'data-act': 'engine-keep' }, onClick: () => keep(e.id) })),
  });

  const panelOf = (e) => {
    const mode = modeOf(e);
    const sig = JSON.stringify([mode, pick, isTyped(e), e.available, e.id === 'agy' ? null : e.models ?? null, e.services ?? null, E.efforts, chosen(), E.restart, data?.settings?.engineDefaults?.[e.id] ?? null]);
    const had = panels.get(e.id);
    if (had?.sig === sig) return had;
    const k = ++builds;
    const p = { sig, ...(mode === 'main' ? mainPanel(k, e) : mode === 'held' ? heldPanel(k, e) : workerPanel(k, e)) };
    panels.set(e.id, p);
    return p;
  };

  // ---------------------------------------------------------------- the list

  // NAT-AGY7: the version the engine's probe really ran, the pinned one second when they differ.
  const versionText = (r) => (r?.version ? `version ${r.version}${r.pinned && r.pinned !== r.version ? ` (Kriya tested ${r.pinned})` : ''}` : null);
  // [kit chip status, text]
  const status = (e) => (e.id === 'local' ? ((e.services ?? []).length ? ['ok', 'ready · no sign-in'] : ['off', 'no local model yet']) : !e.available ? ['off', 'not available here'] : e.signedIn ? ['ok', 'signed in'] : e.signedIn === false ? ['warn', 'not signed in'] : ['neutral', 'not checked yet']);
  // What it runs with: the assistant's model and effort, or what its workers get.
  const inUse = (e) => {
    const c = chosen();
    const d = data?.settings?.engineDefaults?.[e.id];
    const tsBit = [d?.toolset ? `toolset ${toolsetLabel(d.toolset)}` : null, d?.shellSoft ? 'shell-first (soft)' : null].filter(Boolean).join(' · ') || null;
    if (e.id === c.id) return [`Assistant: ${c.model || 'its default model'} · effort ${c.effort || 'medium'}`, tsBit ? `Workers: ${tsBit}` : null].filter(Boolean).join(' · ');
    return d ? `Workers: ${[d.model || 'its default model', d.effort ? `effort ${d.effort}` : null, tsBit].filter(Boolean).join(' · ')}` : null;
  };

  const row = (base) => {
    const r = reg(base.id);
    // The registry knows the sign-in more freshly (it checks every 15 minutes and after each sign-in).
    // NAT-PLAN1: the registry's note too (a signed-in Claude whose plan has no Claude Code): the sign-in box shows it.
    const e = { ...base, signedIn: r && r.signedIn !== null && base.id !== 'local' ? r.signedIn : base.signedIn, ...(r?.note ? { note: r.note } : {}) };
    const open = opened.has(e.id);
    const [cls, text] = status(e);
    const c = chosen();
    const id = `eng-body-${e.id}`;
    const sum = [r?.account, versionText(r), inUse(e)].filter(Boolean).join(' · ');
    const moved = r?.version && r?.pinned && r.version !== r.pinned;
    let body = null;
    if (open) {
      const p = panelOf(e);
      body = h('div', { class: 'eng-body', id, 'data-key': id },
        h('p', { class: 'muted small' }, e.available ? ENGINE_TEXT[e.id].what : `Not available on this machine: ${e.why}`, r?.goodFor ? ` Good for: ${r.goodFor}.` : ''),
        // NAT-AGY7: why the installed version is not the one Kriya tested (agy updates itself outside Kriya).
        moved ? h('p', { class: 'muted small', 'data-engine-version': e.id }, `Installed: ${e.label} ${r.version}. Kriya One is tested with ${r.pinned}.${e.id === 'agy' ? ' Antigravity updates itself when you use it outside Kriya; Kriya’s own runs never update it.' : ''}`) : null,
        // NAT-AGY3: the sign-in (Sign out, Force sign out) first, above the model pickers and the long usage panel.
        e.available && e.id !== 'local' ? signFold(e) : null,
        p.$what, p.$service, p.$fields, p.$switch, p.$local, p.$act, p.$toolset,
        e.available && e.id === 'agy' ? agy?.el : null,
        e.id === 'local' ? notes : null);
    }
    return h('li', { class: 'eng-row', 'data-engine-row': e.id, 'data-open': String(open), 'data-default': e.id === c.id ? 'true' : null },
      // The head: its name (it opens the engine) and the Default radio; under it, its chips and what it runs with.
      h('div', { class: 'eng-head' },
        h('h3', { class: 'eng-title' }, h('button', { type: 'button', class: 'eng-toggle', 'aria-expanded': String(open), 'aria-controls': open ? id : null, 'data-act': 'engine-open', onclick: () => toggleOpen(e.id) }, icon('chevron-right'), h('span', {}, e.label), h('span', { class: 'muted small eng-who' }, `· ${ENGINE_TEXT[e.id].who}`))),
        h('label', { class: `eng-pick${e.available ? '' : ' off'}`, title: e.available ? `Make ${e.label} the assistant’s engine` : e.why },
          h('input', { type: 'radio', name: 'engine', value: e.id, checked: pick === e.id, disabled: !e.available, 'aria-label': `${e.label}: the assistant’s default engine`, onchange: () => markDefault(e.id) }),
          h('span', {}, 'Default'))),
      h('div', { class: 'eng-meta' },
        h('span', { class: 'eng-chips' },
          chip(text, cls, { dot: cls === 'ok' }),
          e.id === E.running.id && E.restart && S.setupDone ? chip('running until the restart', 'info') : null,
          e.id === pick && pick !== c.id ? chip('not saved yet', 'warn') : null,
          signAct(e)),
        sum ? h('span', { class: 'muted small eng-sum', 'data-engine-sum': e.id }, sum) : null),
      // NAT-AGY6 (C3) / NAT-CDX2: why "not signed in" though the engine has a sign-in elsewhere (the OS store), or why
      // the sign-in can't be checked: on the row itself, so it is seen without opening the engine.
      r?.note && !open && e.signedIn !== true ? h('p', { class: 'note small eng-note', 'data-engine-note': e.id }, r.note) : null,
      h('span', { class: 'small eng-quota', 'data-quota': e.id }, h('b', {}, 'Usage: '), r?.quota ? r.quota.line : h('span', { class: 'muted' }, e.id === 'local' ? 'no quota' : r ? r.quotaWhy || 'unknown' : 'checking…')),
      r?.quota?.leftPct != null ? h('div', { class: `qbar${r.quota.leftPct < 15 ? ' low' : ''}`, role: 'progressbar', 'aria-label': `${e.label} quota left`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(r.quota.leftPct) }, h('i', { style: `width:${r.quota.leftPct}%` })) : null,
      body);
  };
  const toggleOpen = (id) => {
    if (opened.has(id)) opened.delete(id);
    else (opened.add(id), signs.get(id)?.check()); // shown again: is its sign-in still so?
    draw();
  };
  const markDefault = (id) => {
    pick = id;
    if (!opened.has(id)) (opened.add(id), signs.get(id)?.check());
    say($m, '');
    draw();
  };
  const keep = (id) => {
    pick = id;
    say($m, '');
    draw();
  };

  const machineRow = (m) =>
    h('li', { 'data-machine-engines-row': m.id, 'data-key': m.id },
      h('span', { style: 'display:grid;gap:3px;min-width:0' },
        h('span', { class: 'row', style: 'gap:6px;align-items:center' }, h('b', {}, m.label), chip(m.online ? 'online' : 'offline', m.online ? 'ok' : 'off', { dot: m.online })),
        h('span', { class: 'small' }, m.engines.length ? m.engines.map((e) => `${e.label ?? e.id}${e.version ? ` ${e.version}` : ''}: ${['opencode', 'pi', 'qwen'].includes(e.id) ? 'installed' : e.signedIn ? 'signed in' : e.signedIn === false ? 'not signed in' : 'not checked'}${e.by === 'kriya' ? ' (by Kriya)' : ''}`).join(' · ') : h('span', { class: 'muted' }, 'No engine reported yet'))));

  // ---------------------------------------------------------------- Workers use by default (the second tab)

  let form = { sig: '', el: null };
  const formSig = () => JSON.stringify([oss.engines().map((e) => [e.id, e.label, e.workers, e.status.state]), data.kinds, data.settings.workerDefaults, data.settings.nudgeAfter, data.nudgeDefault, data.settings.autoCompactPct, data.settings.autoCompactWorkerPct, data.autoCompactDefault, data.workerTools, data.engines.map((e) => [e.id, e.label, e.available, e.signedIn, e.models, e.efforts])]);
  const defaultsForm = () => {
    const picks = {};
    const rows = data.kinds.map((k) => {
      const cur = data.settings.workerDefaults[k] ?? null;
      const open = oss.engines();
      const $engine = h('select', { name: `default-${k}-engine`, 'aria-label': `${KIND[k][0]}: engine` }, h('option', { value: '' }, 'The assistant’s own engine'),
        h('optgroup', { label: 'Signed-in engines' }, data.engines.filter((e) => e.available).map((e) => h('option', { value: e.id, selected: cur?.engine === e.id }, `${e.label}${e.id !== 'local' && e.signedIn === false ? ' (not signed in)' : ''}`))),
        h('optgroup', { label: 'Open-source engines' }, open.length ? open.map((e) => h('option', { value: e.id, selected: cur?.engine === e.id, disabled: !e.workers && cur?.engine !== e.id }, `${e.label}${e.status.state === 'ready' ? '' : ` (${e.status.text})`}`)) : h('option', { disabled: true }, 'none yet: create one in Open source')));
      const $model = h('select', { name: `default-${k}-model`, 'aria-label': `${KIND[k][0]}: model` });
      // 0.4.14: the effort for this kind; the list is what the chosen engine supports ("": the engine's default).
      const $effort = h('select', { name: `default-${k}-effort`, 'aria-label': `${KIND[k][0]}: effort` });
      const fillEffort = () => {
        const o = open.find((x) => x.id === $engine.value);
        const e = data.engines.find((x) => x.id === $engine.value);
        // An open-source engine's effort is its own; Antigravity's model ids may carry theirs (gemini-4-hydrogen-low).
        const own = o ? 'set by the engine' : e?.id === 'agy' && ownEffort($model.value) ? `${ownEffort($model.value)} (set by the model)` : null;
        if (own || !e) return void ($effort.replaceChildren(h('option', { value: '' }, own ?? '—')), ($effort.disabled = true));
        const list = e.efforts?.length ? e.efforts : E.efforts;
        const want = $effort.dataset.picked ?? (cur?.engine === e.id ? cur.effort ?? '' : '');
        const opts = [h('option', { value: '' }, 'Engine default'), ...list.map((x) => h('option', { value: x, selected: want === x }, x))];
        if (want && !list.includes(want)) opts.push(h('option', { value: want, selected: true }, `${want} (not offered by ${e.label})`));
        $effort.replaceChildren(...opts);
        $effort.disabled = false;
      };
      $effort.addEventListener('change', () => ($effort.dataset.picked = $effort.value));
      const fill = () => {
        const o = open.find((x) => x.id === $engine.value);
        // An open-source engine's model is its own.
        if (o) return void ($model.replaceChildren(h('option', { value: '' }, `${o.modelId} (set by the engine)`)), ($model.disabled = true), fillEffort());
        const e = data.engines.find((x) => x.id === $engine.value);
        const list = e ? e.models : [];
        const opts = [h('option', { value: '' }, e ? 'Its default model' : '—'), ...list.filter((x) => x.id).map((x) => h('option', { value: x.id, selected: cur?.engine === e?.id && cur?.model === x.id }, x.label || x.id))];
        if (cur?.engine === e?.id && cur?.model && !list.some((x) => x.id === cur.model)) opts.push(h('option', { value: cur.model, selected: true }, cur.model));
        $model.replaceChildren(...opts);
        $model.disabled = !e;
        fillEffort();
      };
      // Another engine: its own effort list, from "Engine default" again.
      $engine.addEventListener('change', () => (delete $effort.dataset.picked, fill()));
      $model.addEventListener('change', fillEffort);
      fill();
      picks[k] = () => ($engine.value ? { engine: $engine.value, model: $model.value, effort: $effort.disabled ? '' : $effort.value } : null);
      return h('div', { class: 'grid2 align-start', 'data-default-kind': k }, h('label', {}, h('span', {}, KIND[k][0], ' ', h('span', { class: 'muted', style: 'font-weight:400' }, `(${KIND[k][1]})`)), $engine), h('div', { class: 'grid2 align-start' }, h('label', {}, 'Model', $model), h('label', {}, 'Effort', $effort)));
    });
    // JAIL3 (c): the tools a worker gets per kind when the assistant names none (least privilege). A kind never saved
    // follows the built-in list; Built-in sends null. Tools in a saved list that aren't installed here are kept.
    const wt = data.workerTools ?? { builtin: {}, saved: {}, available: [], byNameOnly: [] };
    const toolPicks = {};
    const toolSaved = {}; // per kind: after a save, its label and what it starts from
    const toolRows = data.kinds.map((k) => {
      const list = wt.saved?.[k] ?? wt.builtin?.[k] ?? [];
      const boxes = (wt.available ?? []).map((t) => {
        const $c = h('input', { type: 'checkbox', name: `tools-${k}-${t.slug}`, value: t.slug, checked: list.includes(t.slug) });
        $c.addEventListener('change', () => (touched = true));
        return { slug: t.slug, $c, el: h('label', { class: `wt-tool${t.byNameOnly ? ' by-name' : ''}`, title: t.byNameOnly ? 'Reaches your own accounts or devices: better named per worker by the assistant' : '' }, $c, h('span', {}, t.name), t.byNameOnly ? h('span', { class: 'muted small' }, ' (by name)') : null) };
      });
      let touched = false;
      let reset = false;
      let list0 = list;
      const $state = h('span', { class: 'muted small', 'data-tools-state': k }, wt.saved?.[k] ? 'your choice' : 'built-in');
      const $reset = h('button', { type: 'button', class: 'ghost small', onclick: () => {
        const b = wt.builtin?.[k] ?? [];
        for (const x of boxes) x.$c.checked = b.includes(x.slug);
        reset = true;
        touched = false;
        $state.textContent = 'built-in (save to keep)';
      } }, 'Built-in');
      toolPicks[k] = () => (reset && !touched ? null : touched ? [...boxes.filter((x) => x.$c.checked).map((x) => x.slug), ...list0.filter((s) => !boxes.some((x) => x.slug === s))] : undefined);
      toolSaved[k] = (saved) => {
        list0 = saved ?? wt.builtin?.[k] ?? [];
        touched = reset = false;
        $state.textContent = saved ? 'your choice' : 'built-in';
      };
      return h('fieldset', { class: 'wt-kind', 'data-tools-kind': k },
        h('legend', {}, KIND[k][0], ' ', $state),
        h('div', { class: 'wt-tools' }, boxes.map((x) => x.el), boxes.length ? null : h('span', { class: 'muted small' }, 'No tools installed.')),
        h('div', { class: 'row' }, $reset));
    });
    const on0 = data.settings.nudgeAfter > 0;
    const $nudge = h('input', { type: 'number', min: '1', max: '200', step: '1', name: 'nudge-after', value: String(on0 ? data.settings.nudgeAfter : data.nudgeDefault), style: 'max-width:8em', 'aria-label': 'Tool calls before the reminder', disabled: !on0 });
    // The reminder on or off (off saves 0); the number is how many tool calls before it.
    const $remind = toggle({ label: 'Remind the assistant to delegate', checked: on0, name: 'nudge-on', onChange: (on) => void ($nudge.disabled = !on) });
    // 0.4.9 R16: the auto-compaction thresholds (0 off, 30–95); unset follows the install-time default (the env vars).
    const acDef = data.autoCompactDefault ?? { master: 70, worker: 80 };
    const pctBox = (name, label, value) => h('input', { type: 'number', min: '0', max: '95', step: '1', inputmode: 'numeric', name, value: String(value), style: 'max-width:6em', 'aria-label': label });
    const $acMaster = pctBox('autocompact-master', 'The assistant: compact at this % of its context', data.settings.autoCompactPct ?? acDef.master);
    const $acWorker = pctBox('autocompact-worker', 'Each worker: compact at this % of its context', data.settings.autoCompactWorkerPct ?? acDef.worker);
    // Left at the install default and never saved: keep following it (null), so a new default applies.
    const acValue = ($in, saved, def) => ($in.value.trim() === '' || (saved === undefined && Number($in.value) === def) ? null : Number($in.value));
    const $save = button({ label: 'Save', variant: 'primary', type: 'submit' });
    return h(
      'form',
      {
        style: 'display:grid;gap:10px',
        onsubmit: (ev) => {
          ev.preventDefault();
          busy($save, async () => {
            try {
              const workerTools = Object.fromEntries(data.kinds.map((k) => [k, toolPicks[k]()]).filter(([, v]) => v !== undefined));
              const r = await api('/api/one/engines/settings', { workerDefaults: Object.fromEntries(data.kinds.map((k) => [k, picks[k]()])), workerTools, nudgeAfter: $remind.checked ? Number($nudge.value) : 0, autoCompactPct: acValue($acMaster, data.settings.autoCompactPct, acDef.master), autoCompactWorkerPct: acValue($acWorker, data.settings.autoCompactWorkerPct, acDef.worker) });
              data.settings = r.settings;
              if (data.workerTools) data.workerTools = { ...data.workerTools, saved: r.settings.workerTools ?? {} };
              for (const k of data.kinds) toolSaved[k]?.(r.settings.workerTools?.[k]);
              // The form shows what was saved: it stays as it is.
              form.sig = formSig();
              shown = JSON.stringify(data);
              say($m, 'Saved. The assistant uses them from its next turn.', 'ok');
            } catch (err) {
              say($m, err.message, 'err');
            }
          });
        },
      },
      h('h3', {}, 'Workers use by default'),
      h('p', { class: 'muted small' }, 'What a worker runs on when the assistant doesn’t name an engine, per kind of task. “Hand this to Codex” still goes where you say. Open-source engines are listed with the signed-in ones; a default on an engine that isn’t signed in or ready is skipped (the worker runs on the assistant’s own engine). Effort “Engine default” is what that engine gives its workers: open the engine in the Engines tab to set it.'),
      ...rows,
      h('div', { 'data-worker-tools': '', style: 'display:grid;gap:10px' },
        h('h3', {}, 'Tools workers get'),
        h('p', { class: 'muted small' }, 'The tools a worker gets when the assistant doesn’t name them, per kind of task: only what the job needs. Gmail, the phone and the desktop are best left off: the assistant names them for the one worker that needs them. A list the assistant passes is used as it is.'),
        h('div', { class: 'wt-grid' }, toolRows)),
      h('h3', {}, 'In the worker engine picker'),
      h('p', { class: 'muted small' }, 'What the assistant (spawn_worker, list_engines) can pick from: every signed-in engine and every open-source engine with “Use for workers” on. Not ready ones are listed with why.'),
      oss.pickerPreview(data.engines.filter((e) => e.available).map((e) => ({ label: e.label, ok: e.id === 'local' ? !!e.signedIn : e.signedIn === true, text: e.id === 'local' ? (e.signedIn ? 'ready' : 'no local model') : e.signedIn ? 'signed in' : 'not signed in' }))),
      h('h3', {}, 'Keep the assistant free'),
      h('p', { class: 'muted small' }, 'The assistant hands coding, building, research and long jobs to workers and answers you at once. If one of its turns passes this many tool calls without a worker, it gets a short reminder to delegate (Claude Code and Local model; workers never get it).'),
      $remind,
      h('label', { class: 'row', style: 'align-items:center;gap:8px' }, h('span', { class: 'small' }, 'After'), $nudge, h('span', { class: 'small' }, `tool calls in one turn without a worker (default ${data.nudgeDefault})`)),
      h('div', { 'data-autocompact': '', style: 'display:grid;gap:10px' },
        h('h3', {}, 'Compact by itself'),
        h('p', { class: 'muted small' }, `When a conversation fills this much of its context, the assistant (or a worker) saves what matters, writes a summary and goes on from it, between turns. Lower keeps it quick and cheap; higher keeps more of the conversation word for word. 0 turns it off; 30 to 95. This install’s default: ${acDef.master}% for the assistant, ${acDef.worker}% for workers.`),
        h('label', { class: 'row', style: 'align-items:center;gap:8px' }, h('span', { class: 'small' }, 'The assistant at'), $acMaster, h('span', { class: 'small' }, '% of its context')),
        h('label', { class: 'row', style: 'align-items:center;gap:8px' }, h('span', { class: 'small' }, 'Each worker at'), $acWorker, h('span', { class: 'small' }, '% of its context')),
      ),
      h('div', { class: 'row' }, $save),
    );
  };

  // ---------------------------------------------------------------- the card

  const $list = h('div', { class: 'eng-pane' });
  const $def = h('div', { class: 'eng-pane' }, h('p', { class: 'muted small' }, 'Checking the engines…'));
  const $tabs = tabs({ label: 'Engines', name: 'engines', selected: lastTab, onChange: (id) => (lastTab = id), tabs: [
    { id: 'list', label: 'Engines', icon: 'bot', panel: $list },
    { id: 'oss', label: 'Open source', icon: 'terminal', panel: oss.$pane },
    { id: 'defaults', label: 'Workers use by default', icon: 'sliders-horizontal', panel: $def },
  ] });
  const ready = () => (data ? data.engines.filter((e) => e.signedIn && e.available).length : 0);
  const when = (iso) => {
    const d = new Date(iso ?? '');
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
  function draw() {
    const lead = 'Mark the engine the assistant runs on Default; open an engine for its model, effort and sign-in.';
    patch($list, [
      h('p', { class: 'muted small', 'data-key': 'eng-lead' }, data ? `${ready()} of ${data.engines.length} ready on this computer · checked ${when(data.engines[0]?.checkedAt)}. ${lead}` : lead),
      h('div', { class: 'eng-group-h', 'data-key': 'eng-signed-h' }, h('h3', {}, 'Signed-in engines'), h('span', { class: 'muted small' }, 'each with its own account')),
      h('ul', { class: 'eng-list', 'aria-label': 'Engines' }, E.list.map(row)),
      oss.$list,
      E.restart ? h('p', { class: 'note', 'data-key': 'eng-restart' }, `Chosen: ${label(chosen().id)}. Running: ${label(E.running.id)} until Kriya One restarts.`) : null,
      ...(data?.machines.length ? [h('h3', { 'data-key': 'eng-machines-h' }, 'On your machines'), h('p', { class: 'muted small', 'data-key': 'eng-machines-p' }, 'What each machine joined with Kriya Host reports when it connects (Devices → Machines). Host workers there run Claude Code, Codex or OpenCode (an open-source engine’s harness, on its model endpoint).'), h('ul', { class: 'list', 'aria-label': 'Engines on your machines' }, data.machines.map(machineRow))] : []),
    ]);
    if (data) {
      const sig = formSig();
      if (form.sig !== sig) form = { sig, el: defaultsForm() };
      patch($def, [form.el]);
      // The form on the page (patch keeps the one that was there when the new one says the same).
      form.el = $def.querySelector(':scope > form') ?? form.el;
    }
  }

  /** The registry again (refresh: the engines are asked now); drawn when the answer differs from what is shown. */
  const load = async (refresh = false) => {
    const d = await api(`/api/one/engines${refresh ? '?refresh=1' : ''}`);
    const json = JSON.stringify(d);
    if (json === shown) return;
    shown = json;
    data = d;
    draw();
  };
  const $again = button({ label: 'Check again', size: 'sm', icon: 'refresh-cw', attrs: { name: 'engines-refresh' }, onClick: (e) => busy(e.currentTarget, async () => {
    say($m, 'Asking each engine…');
    try {
      await load(true);
      say($m, `Checked: ${ready()} of ${data.engines.length} ready.`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) });
  const $enginesDl = liveDownloadSlot({
    match: (d) => d.kind === 'engine',
    call: panelCall,
    onDone: () => void load().catch(() => {}),
    compact: true,
    dataKey: 'dl-engines-card',
  });
  const $card = h('div', { class: 'card', id: 'engines' },
    h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' }, h('h2', {}, 'Engines'), h('span', { style: 'display:flex;flex-direction:row-reverse;align-items:center;gap:8px;min-width:0' }, $again)),
    h('p', { class: 'muted small' }, 'The coding-agent engines your assistant and its workers run on. Claude Code, Codex and Antigravity each sign in with their own account on this computer: Kriya never sees a password or a token. ', h('b', {}, 'Open-source engines'), ' are yours to build: an agent program (harness) on a model you run.'),
    $enginesDl,
    $tabs, $m);
  draw();
  oss.load().catch((err) => say($m, `Open-source engines: ${err.message}`, 'err'));
  load().catch((err) => {
    if (!data) patch($def, [h('p', { class: 'muted small' }, 'The engines did not answer: Check again.')]);
    say($m, err.message, 'err');
  });
  // An opened engine's sign-in while one is going on (Codex's device code finishes by itself): the fastest pace asked.
  every($card, () => Math.min(1500, ...[...opened].map((id) => signs.get(id)?.pace() ?? 1500)), () => Promise.all([...opened].map((id) => signs.get(id)?.poll())));
  // What the server knows (it asks the engines itself every 15 minutes, and after a sign-in): no engine is asked here.
  every($card, 60_000, () => load());
  // Another card asked for a repaint: the state may have been read again (the default changed elsewhere: the mark
  // follows it, unless another engine is marked and not saved yet).
  return live($card, () => {
    const was = chosen().id;
    Object.assign(E, S.engine);
    if (pick === was) pick = chosen().id;
    draw();
    load().catch(() => {});
  });
}
