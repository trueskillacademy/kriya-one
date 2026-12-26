// Kriya One EN1 → Settings → Assistant → Engines: the open-source engines (a harness × a model endpoint, server/
// ossengines.ts). Two parts the Engines card (cards/engines.js) puts in its tabs:
//   list   "Open-source engines" under the signed-in ones in the Engines tab: each engine's status (ready / harness not
//          installed → Download / model unreachable → Test again, Edit model / needs another API / disabled), Test (a
//          tiny real prompt through the harness), Use for workers, its defaults per kind of task, its settings, Delete;
//          a Claude Code engine can be the assistant's own (Default: the "Local model" engine, a restart).
//   pane   the Open source tab: the harnesses (Claude Code, Codex, OpenCode, Pi, Qwen Code: Download / Uninstall), My models (the
//          llm services of Models & services: one list, two views; Add model, Test, Edit, Remove with its engines),
//          Create engine, and the engines again.
// Plus pickerPreview() for the "Workers use by default" tab: what the worker engine picker (spawn_worker) offers.
// Drawn whole on each change (small), the focus kept by data-fk; the server is asked again every 30 s, every 1.5 s
// while a harness downloads.

import { button, chip, confirm, emptyState, toast, toggle } from '../../kit/kit.js';
import { liveDownloadSlot } from '../../downloads.js';
import { icon } from '../../icons.js';
import { api, panelCall } from '../core.js';
import { busy, h, restartNotice, say } from '../ui.js';
import { place } from '../place.js';

const API = { openai: 'OpenAI-compatible', anthropic: 'Anthropic-compatible', both: 'OpenAI + Anthropic' };
const KINDS = { coding: 'Coding', research: 'Research', mechanical: 'Mechanical' };
const KIND_HINT = { coding: 'apps, games, scripts, fixes', research: 'reports, comparisons, look-ups', mechanical: 'renames, conversions, extraction' };
// [chip status, the fix's tone]
const TONE = { ready: 'ok', disabled: 'off', 'harness-missing': 'warn', downloading: 'info', 'model-unreachable': 'down', 'model-missing': 'down', api: 'down', 'needs-responses': 'down' };
const fk = (k) => ({ 'data-fk': k });
const apisText = (apis) => apis.map((a) => (a === 'openai' ? 'OpenAI' : a === 'responses' ? 'OpenAI Responses' : 'Anthropic')).join(' + ');

// What is kept while the page lives.
const opened = new Set();
const busyIds = new Set();
const modelTests = {}; // model id → { ok, text }
const draft = { harness: 'opencode', model: '', name: '', effort: 'medium', temperature: '', reasoning: '', toolset: 'full', toolsetCustom: '', workers: true, msg: null };
const customOpen = new Set(); // engine ids currently editing a custom toolset list
const TOOLSET_UNSUPPORTED = new Set(['codex', 'opencode']);
const isToolsetPreset = (t) => t === 'shell-web' || t === 'shell';
const customToolset = (s) => {
  const items = String(s ?? '').trim().split(/[\s,]+/).filter(Boolean);
  return items.length ? items : '';
};

/**
 * ctx: { $m, chosen: () => the assistant's engine ({id, model, effort, service}), defaults: () => workerDefaults,
 * saveDefaults: (partial) => Promise, fresh: () => Promise (the state read again), redraw: () => the card's other parts }
 */
export function ossEngines(ctx) {
  let O = null; // GET /api/one/oss
  let pick = null; // a Claude Code engine marked Default, not saved yet
  let tab = null; // the card's tab, to bring Create engine into view
  const $list = h('div', { class: 'oss-list', 'data-oss': 'list' });
  const $pane = h('div', { class: 'eng-pane', 'data-oss': 'pane' }, h('p', { class: 'muted small' }, 'Loading the open-source engines…'));
  const $ossDl = liveDownloadSlot({
    match: (d) => d.kind === 'engine' && ['engine:opencode', 'engine:pi', 'engine:qwen'].includes(d.id),
    call: panelCall,
    onDone: () => void load().catch(() => {}),
    compact: true,
    dataKey: 'dl-oss-engines',
  });

  const engineOf = (id) => O?.engines.find((e) => e.id === id) ?? null;
  const modelOf = (id) => O?.models.find((m) => m.id === id) ?? null;
  const harnessOf = (id) => O?.harnesses.find((x) => x.id === id) ?? null;
  // The settings a harness takes (server HARNESS.knobs): effort (Claude Code, Codex), temperature and reasoning (OpenCode, Pi, Qwen Code).
  const takes = (id, k) => !!harnessOf(id)?.knobs?.includes(k);
  // The assistant runs on this Claude Code engine: the Local model engine on the same service and model.
  const isAssistant = (e) => {
    const c = ctx.chosen();
    return e.harness === 'claude' && c.id === 'local' && c.service === e.model && c.model === e.modelId;
  };
  const kindsOf = (id) => Object.entries(ctx.defaults() ?? {}).filter(([, v]) => v?.engine === id).map(([k]) => k);

  // ---------------------------------------------------------------- drawing (whole, focus kept)

  const fkOf = (el) => el?.dataset?.fk || (el?.name ? `name:${el.name}` : null);
  function draw() {
    const root = $list.closest('#engines') ?? document;
    const f = fkOf(document.activeElement);
    const inside = $list.contains(document.activeElement) || $pane.contains(document.activeElement);
    $list.replaceChildren(...listPart().flat().filter(Boolean));
    $pane.replaceChildren(...panePart().flat().filter(Boolean));
    if (f && inside) {
      const el = f.startsWith('name:') ? root.querySelector(`[name="${CSS.escape(f.slice(5))}"]`) : root.querySelector(`[data-fk="${CSS.escape(f)}"]`);
      el?.focus({ preventScroll: true });
    }
  }
  let timer = null;
  async function load() {
    O = await api('/api/one/oss');
    if (draft.model && !modelOf(draft.model)) draft.model = '';
    draft.model ||= O.models[0]?.id ?? '';
    draw();
    ctx.redraw?.();
    // A download going on: follow it closely.
    clearTimeout(timer);
    const installing = O.harnesses.some((x) => x.cli?.state === 'installing') || O.engines.some((e) => e.testing);
    timer = setTimeout(() => load().catch(() => {}), installing ? 1500 : 30_000);
  }
  const run = async (fn, okText) => {
    try {
      const r = await fn();
      if (r?.engines) O = { ...O, ...r };
      if (okText) toast(okText, { status: 'ok' });
      draw();
      ctx.redraw?.();
      return r;
    } catch (err) {
      toast(err.message, { status: 'down', ms: 8000 });
      say(ctx.$m, err.message, 'err');
      draw();
      return null;
    }
  };

  // ---------------------------------------------------------------- the Engines tab: the open-source engines

  function listPart() {
    if (!O) return [h('p', { class: 'muted small' }, 'Loading the open-source engines…')];
    return [
      h('div', { class: 'eng-group-h' }, h('h3', {}, 'Open-source engines'), h('span', { class: 'muted small' }, 'a harness × a model endpoint'), h('span', { class: 'sp' }),
        button({ label: 'Create engine', size: 'sm', icon: 'plus', attrs: fk('list-create'), onClick: () => goCreate() })),
      $ossDl,
      engineList('list'),
      useBar(),
    ];
  }

  function engineList(where) {
    if (!O.engines.length)
      return emptyState({ icon: 'terminal', title: 'No open-source engines yet', text: 'An engine = the agent program (harness) + the model it thinks with. Add a model endpoint, pick a harness, create the pair.',
        action: button({ label: 'Create your first engine', variant: 'primary', icon: 'plus', attrs: fk(`empty-create-${where}`), onClick: () => goCreate() }) });
    return h('ul', { class: 'eng-list', 'aria-label': 'Open-source engines' }, O.engines.map((e) => row(e, where)));
  }

  function radio(e, where) {
    const can = e.assistantOk && e.status.state !== 'harness-missing' && e.status.state !== 'model-missing' && e.status.state !== 'api';
    const checked = pick ? pick === e.id : isAssistant(e);
    return h('label', { class: `eng-pick${can ? '' : ' off'}`, title: !e.assistantOk ? `${e.harnessLabel} engines run workers only (the assistant itself runs on a Claude Code engine)` : can ? `Make ${e.label} the assistant’s engine` : 'Not ready: fix it first' },
      h('input', { type: 'radio', name: `oss-default-${where}`, value: e.id, checked, disabled: !can, 'aria-label': `${e.label}: the assistant’s default engine`, 'data-fk': `radio-${where}-${e.id}`, onchange: () => ((pick = isAssistant(e) ? null : e.id), draw()) }),
      h('span', {}, 'Default'));
  }

  function row(e, where) {
    const st = e.status;
    const tone = TONE[st.state] ?? 'neutral';
    const open = opened.has(`${where}:${e.id}`);
    const m = modelOf(e.model);
    const hv = harnessOf(e.harness);
    const fix = !st.why ? null : h('div', { class: 'eng-fix', 'data-tone': tone === 'off' ? 'info' : tone, role: tone === 'down' ? 'alert' : null },
      h('span', {}, st.why),
      st.fix === 'download' && hv && !hv.packaged ? button({ label: `Download ${hv.label} (≈ ${hv.size?.downloadMb ?? '?'} MB)`, variant: 'primary', size: 'sm', icon: 'download', attrs: fk(`fix-dl-${where}-${e.id}`), onClick: (ev) => busy(ev.currentTarget, () => download(hv.id)) }) : null,
      st.state === 'downloading' ? h('span', { class: 'muted small', role: 'status' }, hv?.cli?.progress ?? 'Downloading…') : null,
      st.fix === 'model' && m ? [button({ label: 'Test again', size: 'sm', icon: 'refresh-cw', attrs: fk(`fix-test-${where}-${e.id}`), onClick: (ev) => busy(ev.currentTarget, () => testModel(m)) }), button({ label: `Edit ${m.name}`, size: 'sm', attrs: fk(`fix-edit-${where}-${e.id}`), onClick: () => modelDialog(m) })] : null,
      st.fix === 'api' ? button({ label: 'Pick another harness', size: 'sm', attrs: fk(`fix-api-${where}-${e.id}`), onClick: () => goCreate({ model: e.model, harness: 'opencode' }) }) : null);
    const testLine = busyIds.has(e.id) || e.testing ? h('p', { class: 'result-line muted', role: 'status' }, `Testing: ${e.harnessLabel} answers a tiny prompt on ${e.modelName}…`) : e.test ? resultLine(e.test.ok, `${e.test.text}${e.test.tokens ? ` (${e.test.tokens.input_tokens} in / ${e.test.tokens.output_tokens} out tokens)` : ''}`) : null;
    const body = `eng-body-${where}-${e.id}`;
    return h('li', { class: 'eng-row', 'data-engine-row': e.id, 'data-enabled': String(e.workers), 'data-default': isAssistant(e) ? 'true' : null },
      h('div', { class: 'eng-head' },
        h('h3', { class: 'eng-title' }, h('button', { type: 'button', class: 'eng-toggle', 'aria-expanded': String(open), 'aria-controls': open ? body : null, 'data-fk': `open-${where}-${e.id}`, onclick: () => (opened.has(`${where}:${e.id}`) ? opened.delete(`${where}:${e.id}`) : opened.add(`${where}:${e.id}`), draw()) },
          icon('chevron-right'), h('span', {}, e.label), h('span', { class: 'muted small eng-who' }, '· open source'))),
        radio(e, where)),
      h('div', { class: 'eng-meta' },
        h('span', { class: 'eng-chips' }, chip(st.text, tone, { dot: tone === 'ok' }), e.workers ? chip('Use for workers', 'ok', { icon: 'check', title: 'Workers can be spawned on it' }) : chip('not for workers', 'off'), e.toolset && e.toolset !== 'full' ? (e.toolsetNote ? chip('shell toolset not supported', 'warn', { title: e.toolsetNote }) : chip(`toolset: ${isToolsetPreset(e.toolset) ? 'shell + image + web' : 'custom'}`, 'info')) : null, e.shellSoft ? chip('shell-first (soft)', 'info', { title: 'Soft system-instruction steering: prefers shell + reading images + web; full tools remain available' }) : null, pick === e.id ? chip('not saved yet', 'warn') : null, isAssistant(e) ? chip('the assistant runs on it', 'info') : null, ...kindsOf(e.id).map((k) => chip(`workers: ${k}`, 'info'))),
        h('span', { class: 'eng-pair' }, h('span', {}, `${e.harnessLabel}${e.harnessVersion ? ` ${e.harnessVersion}` : ''}`), h('span', { class: 'x', 'aria-label': 'with' }, '×'), h('span', {}, `${e.modelId} @ ${e.host}`))),
      h('span', { class: 'small eng-quota' }, h('b', {}, 'Usage: '), h('span', { class: 'muted' }, `no quota (your model)${m?.context ? ` · ${Math.round(m.context / 1024)}k context` : ''}`)),
      fix,
      open ? h('div', { class: 'eng-body', id: body },
        h('p', { class: 'muted small' }, hv?.what ?? '', ' ', e.knobs ? `Runs with ${e.knobs}.` : '', e.harness !== 'claude' ? ' Comes with the code graph (gortex) as an MCP server when Code & files → gortex is on.' : ''),
        h('div', { class: 'eng-acts' },
          button({ label: 'Test', icon: 'play', size: 'sm', disabled: !['ready', 'disabled', 'model-unreachable', 'needs-responses'].includes(st.state), busy: busyIds.has(e.id), attrs: fk(`test-${where}-${e.id}`), onClick: () => testEngine(e) }),
          workersToggle(e, where),
          h('span', { class: 'sp' }),
          button({ label: 'Delete', variant: 'danger-quiet', size: 'sm', icon: 'trash-2', attrs: fk(`del-${where}-${e.id}`), onClick: () => deleteEngine(e) })),
        testLine,
        h('fieldset', { class: 'kinds' }, h('legend', {}, 'Default for workers:'),
          Object.keys(KINDS).map((k) => h('button', { type: 'button', class: 'kind', 'aria-pressed': String(ctx.defaults()?.[k]?.engine === e.id), disabled: !e.workers, 'data-fk': `kind-${where}-${e.id}-${k}`, title: KIND_HINT[k], onclick: (ev) => busy(ev.currentTarget, () => setKind(e, k)) }, KINDS[k]))),
        knobBox(e, where)) : null);
  }

  function workersToggle(e, where) {
    const t = toggle({ label: 'Use for workers', checked: e.workers, name: `workers-${where}-${e.id}`, onChange: async (on) => {
      const r = await run(() => api(`/api/one/oss/engines/${encodeURIComponent(e.id)}`, { workers: on }), on ? `${e.label} is offered to workers again.` : `${e.label} is disabled: workers won’t be spawned on it.`);
      if (!r) throw new Error('not saved');
      if (!on && kindsOf(e.id).length) await ctx.saveDefaults(Object.fromEntries(kindsOf(e.id).map((k) => [k, null]))).catch(() => {});
      draw();
    } });
    const sw = t.querySelector('[role=switch]');
    sw.dataset.fk = `workers-${where}-${e.id}`;
    sw.setAttribute('aria-label', `Use ${e.label} for workers`);
    return t;
  }

  /** The engine's own settings (what its harness really takes). */
  function knobBox(e, where) {
    const save = (patchBody) => run(() => api(`/api/one/oss/engines/${encodeURIComponent(e.id)}`, patchBody), 'Saved: its next worker runs with it.');
    const parts = [];
    if (e.harness === 'claude') parts.push(h('label', {}, 'Effort', h('select', { name: `effort-${where}-${e.id}`, onchange: (ev) => save({ effort: ev.target.value }) }, O.efforts.claude.map((x) => h('option', { value: x, selected: e.effort === x }, x)))));
    if (e.harness === 'codex') parts.push(h('label', {}, 'Reasoning effort', h('select', { name: `effort-${where}-${e.id}`, onchange: (ev) => save({ effort: ev.target.value }) }, O.efforts.codex.map((x) => h('option', { value: x, selected: e.effort === x }, x)))));
    if (takes(e.harness, 'temperature')) {
      parts.push(h('label', {}, 'Temperature', h('select', { name: `temp-${where}-${e.id}`, onchange: (ev) => save({ temperature: ev.target.value === '' ? null : Number(ev.target.value) }) }, h('option', { value: '' }, 'model default'), [0, 0.2, 0.4, 0.7, 1].map((x) => h('option', { value: String(x), selected: e.temperature === x }, String(x))), typeof e.temperature === 'number' && ![0, 0.2, 0.4, 0.7, 1].includes(e.temperature) ? h('option', { value: String(e.temperature), selected: true }, String(e.temperature)) : null)));
      if (takes(e.harness, 'reasoning')) parts.push(h('label', {}, 'Reasoning effort ', h('span', { class: 'muted' }, '(if the model has it)'), h('select', { name: `reason-${where}-${e.id}`, onchange: (ev) => save({ reasoning: ev.target.value || null }) }, h('option', { value: '' }, 'model default'), O.efforts.reasoning.map((x) => h('option', { value: x, selected: e.reasoning === x }, x)))));
    }
    const tsMode = Array.isArray(e.toolset) || customOpen.has(e.id) ? 'custom' : isToolsetPreset(e.toolset) ? 'shell-web' : 'full';
    const tsVal = Array.isArray(e.toolset) ? e.toolset.join(', ') : '';
    const $custom = tsMode === 'custom'
      ? h('span', { class: 'row', style: 'margin-top:4px' },
          h('input', { name: `toolset-custom-${where}-${e.id}`, value: tsVal || 'shell', placeholder: 'shell, image, read, edit, write, search, web', 'aria-label': 'Custom tools list', autocomplete: 'off', onkeydown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); customOpen.delete(e.id); save({ toolset: customToolset(ev.target.value) }); } } }),
          button({ label: 'Save', size: 'sm', attrs: fk(`ts-save-${where}-${e.id}`), onClick: (ev) => { const inp = ev.currentTarget.previousElementSibling; customOpen.delete(e.id); save({ toolset: customToolset(inp?.value ?? '') }); } }))
      : null;
    const $softRow = e.softShellSupported
      ? h('label', { class: 'small', style: 'display:flex;align-items:flex-start;gap:8px;margin-top:6px;font-weight:400' },
          h('input', { type: 'checkbox', name: `shell-soft-${where}-${e.id}`, 'data-shell-soft': e.id, checked: !!e.shellSoft, style: 'width:auto;margin-top:2px;flex:none', onchange: (ev) => save({ shellSoft: ev.target.checked }) }),
          h('span', {}, 'Prefer shell + reading images + web (soft steering via system instruction)'))
      : null;
    const $piWebNote = e.harness === 'pi' && (tsMode === 'shell-web' || (Array.isArray(e.toolset) && e.toolset.includes('web')))
      ? h('span', { class: 'muted small', style: 'display:block;margin-top:4px', 'data-toolset-web-note': e.id }, 'Pi has no built-in web tool (runs with shell + image reading; use shell commands for web).')
      : null;
    parts.push(h('div', {},
      h('label', {}, 'Worker toolset',
        h('select', { name: `toolset-${where}-${e.id}`, 'data-toolset': e.id, onchange: (ev) => {
          const v = ev.target.value;
          if (v === 'custom') { customOpen.add(e.id); draw(); return; }
          customOpen.delete(e.id);
          save({ toolset: v });
        } },
        h('option', { value: 'full', selected: tsMode === 'full' }, 'Full (default)'),
        h('option', { value: 'shell-web', selected: tsMode === 'shell-web' }, 'Shell + image + web'),
        h('option', { value: 'custom', selected: tsMode === 'custom' }, 'Custom…')),
        $custom),
      h('span', { class: 'muted small', style: 'display:block;margin-top:4px', 'data-toolset-scope': e.id }, 'Applies to workers only; the assistant keeps all its tools.'),
      e.toolsetNote ? h('span', { class: 'small', style: 'color:var(--ts-warning);display:block;margin-top:4px', 'data-toolset-note': e.id }, e.toolsetNote) : null,
      $piWebNote,
      $softRow));
    return h('div', { class: 'grid2 align-start' }, parts);
  }

  function resultLine(ok, text) {
    return h('p', { class: 'result-line', role: 'status' }, h('span', { class: `pill ${ok ? 'ok' : 'down'}` }, ok ? 'OK' : 'Failed'), text);
  }

  function useBar() {
    const e = pick ? engineOf(pick) : null;
    if (!e) return null;
    return h('div', { class: 'use-bar', role: 'status' },
      h('span', {}, `Use ${e.label} for the assistant itself? Kriya One restarts onto it (Claude Code on ${e.modelName}, effort ${e.effort ?? 'medium'}).`),
      button({ label: 'Use this engine', variant: 'primary', size: 'sm', attrs: fk('use-engine'), onClick: (ev) => busy(ev.currentTarget, async () => {
        try {
          const r = await api('/api/one/engine', { id: 'local', service: e.model, model: e.modelId, effort: e.effort ?? 'medium' });
          pick = null;
          await ctx.fresh();
          if (r.restart && r.canRestart) return restartNotice(ctx.$m, `Kriya One restarts to run on ${e.label}…`);
          draw();
          say(ctx.$m, r.restart ? `Saved. Restart Kriya One to run on ${e.label}.` : 'Saved.', 'ok');
        } catch (err) {
          say(ctx.$m, err.message, 'err');
        }
      }) }),
      button({ label: 'Keep the current engine', size: 'sm', onClick: () => ((pick = null), draw()) }));
  }

  // ---------------------------------------------------------------- actions

  const download = (id) => run(async () => {
    const r = await api(`/api/one/oss/harness/${id}/install`, {});
    setTimeout(() => load().catch(() => {}), 1200);
    return r;
  }, `Downloading ${harnessOf(id)?.label ?? id}…`);
  async function uninstall(hv) {
    const users = O.engines.filter((e) => e.harness === hv.id);
    const ok = await confirm({ title: `Uninstall ${hv.label}?`, message: users.length ? `${users.map((e) => e.label).join(', ')} will show “harness not installed” until you download it again. The engines and their settings are kept.` : `It frees about ${hv.size?.installedMb ?? '?'} MB. You can download it again any time.`, ok: 'Uninstall', danger: true });
    if (ok) await run(() => api(`/api/one/oss/harness/${hv.id}/uninstall`, {}), `${hv.label} uninstalled.`);
  }
  async function testEngine(e) {
    busyIds.add(e.id);
    draw();
    const r = await run(() => api(`/api/one/oss/engines/${encodeURIComponent(e.id)}/test`, {}));
    busyIds.delete(e.id);
    if (r?.test) toast(r.test.ok ? r.test.text : `${e.label}: the test failed.`, { status: r.test.ok ? 'ok' : 'down' });
    draw();
  }
  async function testModel(m) {
    busyIds.add(m.id);
    draw();
    const r = await run(() => api(`/api/one/oss/models/${m.id}/test`, {}));
    busyIds.delete(m.id);
    if (r?.result) modelTests[m.id] = { ok: r.result.ok, text: r.result.text };
    draw();
  }
  async function setKind(e, k) {
    const on = ctx.defaults()?.[k]?.engine === e.id;
    try {
      await ctx.saveDefaults({ [k]: on ? null : { engine: e.id, model: '' } });
      toast(on ? `${KINDS[k]} workers: back to the assistant’s own engine.` : `${KINDS[k]} workers now run on ${e.label}.`, { status: 'ok' });
    } catch (err) {
      toast(err.message, { status: 'down' });
    }
    draw();
  }
  async function deleteEngine(e) {
    const kinds = kindsOf(e.id).map((k) => KINDS[k] ?? k);
    const ok = await confirm({ title: `Delete ${e.label}?`, message: `${kinds.length ? `It is the workers’ default for ${kinds.join(', ')}: those go back to the assistant’s own engine. ` : ''}The harness and the model stay; only this pair goes.${isAssistant(e) ? ' The assistant itself keeps running on this model (the Local model engine) until you pick another engine.' : ''}`, ok: 'Delete engine', danger: true });
    if (!ok) return;
    opened.delete(`list:${e.id}`);
    opened.delete(`oss:${e.id}`);
    if (pick === e.id) pick = null;
    await run(() => api(`/api/one/oss/engines/${encodeURIComponent(e.id)}`, undefined, 'DELETE'), `${e.label} deleted.`);
    await ctx.fresh().catch(() => {});
  }
  async function removeModel(m) {
    const users = m.usedBy;
    const ok = await confirm({ title: `Remove ${m.name}?`, message: users.length ? `${users.length === 1 ? 'This engine runs' : 'These engines run'} on it and will be deleted with it: ${users.map((u) => u.label).join(', ')}. It is also removed from Models & services.` : 'No engine uses it. It is also removed from Models & services.', ok: users.length ? `Remove it and ${users.length} engine${users.length === 1 ? '' : 's'}` : 'Remove', danger: true });
    if (!ok) return;
    await run(() => api(`/api/one/oss/models/${m.id}`, undefined, 'DELETE'), `${m.name} removed${users.length ? ` with ${users.map((u) => u.label).join(', ')}` : ''}.`);
    await ctx.fresh().catch(() => {});
  }
  function goCreate(pre = {}) {
    Object.assign(draft, pre, { msg: null });
    ctx.showTab?.('oss');
    draw();
    const step = $pane.querySelector('#create-step');
    step?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    step?.querySelector('input[name="c-harness"]:checked')?.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- the Open source tab

  function panePart() {
    if (!O) return [h('p', { class: 'muted small' }, 'Loading the open-source engines…')];
    return [
      h('div', { class: 'os-explainer' },
        h('p', {}, h('b', {}, 'An engine = the agent program (harness) + the model it thinks with. '), 'Download the harnesses you want, add the model endpoints you run (OpenAI- or Anthropic-compatible URLs), then create any pair. The same model can run under several harnesses.'),
        h('div', { class: 'eq', 'aria-hidden': 'true' },
          h('span', { class: 'eq-box' }, h('b', {}, 'Harness'), h('span', {}, O.harnesses.map((x) => x.label).join(' · '))),
          h('span', { class: 'op' }, '×'),
          h('span', { class: 'eq-box' }, h('b', {}, 'Model endpoint'), h('span', {}, O.models.length ? `${O.models.slice(0, 2).map((m) => m.name).join(' · ')}${O.models.length > 2 ? ' · …' : ''}` : 'yours: vLLM, llama.cpp, Ollama, SGLang…')),
          h('span', { class: 'op' }, '='),
          h('span', { class: 'eq-box out' }, h('b', {}, 'Engine'), h('span', {}, `e.g. “OpenCode · ${O.models[0]?.name ?? 'Qwen3 Coder'}”`)))),
      h('div', { class: 'os-cols' },
        h('section', { class: 'os-step', 'aria-labelledby': 'step-h' }, h('header', {}, h('h3', { id: 'step-h' }, h('span', { class: 'n' }, '01'), 'Harnesses'), h('span', { class: 'muted small' }, 'the agent programs')),
          h('ul', { class: 'harness-list' }, O.harnesses.map(harnessTile))),
        h('section', { class: 'os-step', 'aria-labelledby': 'step-m' }, h('header', {}, h('h3', { id: 'step-m' }, h('span', { class: 'n' }, '02'), 'My models'), h('span', { class: 'muted small' }, 'model endpoints you run'), h('span', { class: 'sp' }),
          button({ label: 'Add model', size: 'sm', icon: 'plus', attrs: fk('add-model'), onClick: () => modelDialog(null) })),
          O.models.length ? h('ul', { class: 'model-list' }, O.models.map(modelRow)) : emptyState({ icon: 'server', title: 'No model endpoints yet', text: 'Add the URL of a model you run (vLLM, llama.cpp, Ollama, LiteLLM, SGLang…): OpenAI- or Anthropic-compatible.', action: button({ label: 'Add model', variant: 'primary', icon: 'plus', attrs: fk('add-model-empty'), onClick: () => modelDialog(null) }) }),
          h('p', { class: 'muted small' }, 'The same list as ', h('a', { href: '#settings/models/local-models' }, 'Models & services → Local models'), ': a model added here shows there, and the other way round.'))),
      h('section', { class: 'os-step', id: 'create-step', 'aria-labelledby': 'step-c' }, h('header', {}, h('h3', { id: 'step-c' }, h('span', { class: 'n' }, '03'), 'Create engine'), h('span', { class: 'muted small' }, 'a harness × a model')), createForm()),
      h('section', { class: 'os-step', 'aria-labelledby': 'step-e' }, h('header', {}, h('h3', { id: 'step-e' }, h('span', { class: 'n' }, '04'), 'Your open-source engines'), h('span', { class: 'muted small' }, `${O.engines.length} · they show in the Engines tab and in the worker engine picker`)), engineList('oss')),
    ];
  }

  function harnessTile(x) {
    const s = x.cli?.state ?? (x.ready ? 'installed' : 'missing');
    const ver = x.cli?.version;
    const state = x.ready ? chip(`Installed${ver ? ` · ${ver}` : ''}`, 'ok', { dot: true }) : s === 'installing' ? chip('Downloading', 'info', { dot: true }) : s === 'offline' || s === 'failed' ? chip(s === 'offline' ? 'Offline' : 'Download failed', 'down') : chip('Not installed', 'off');
    let acts;
    if (s === 'installing')
      acts = h('div', { class: 'h-prog' }, h('progress', { class: 'dl', 'aria-label': `${x.label} download` }), h('span', { role: 'status', 'data-dl-text': x.id }, x.cli?.progress ?? 'Downloading…'));
    else if (x.ready)
      acts = h('div', { class: 'h-acts' }, x.packaged ? h('span', { class: 'muted small' }, x.id === 'claude' ? 'Comes with Kriya One (installed on first use).' : 'Included with Kriya One.') : button({ label: 'Uninstall', size: 'sm', variant: 'danger-quiet', icon: 'trash-2', attrs: fk(`uninstall-${x.id}`), onClick: () => uninstall(x) }),
        h('span', { class: 'muted small' }, x.usedBy ? `${x.usedBy} engine${x.usedBy === 1 ? ' uses' : 's use'} it` : 'No engine uses it yet'));
    else
      acts = h('div', { class: 'h-acts' },
        O.installs ? button({ label: x.packaged ? `Install ${x.label}` : `Download (≈ ${x.size?.downloadMb ?? '?'} MB)`, variant: 'primary', size: 'sm', icon: 'download', attrs: fk(`download-${x.id}`), onClick: (ev) => busy(ev.currentTarget, () => download(x.id)) }) : h('span', { class: 'muted small' }, 'Not found on this machine’s PATH.'),
        x.usedBy ? h('span', { class: 'small', style: 'color:var(--ts-warning)' }, `${x.usedBy} engine${x.usedBy === 1 ? ' waits' : 's wait'} for it`) : h('span', { class: 'muted small' }, x.packaged ? '' : `Not in the image: downloaded when you ask (${x.size?.installedMb ?? '?'} MB installed)`),
        x.cli?.error ? h('p', { class: 'small bad', role: 'alert' }, x.cli.error) : null);
    return h('li', { class: 'harness', 'data-harness': x.id, 'data-state': x.ready ? 'installed' : s },
      h('div', { class: 'h-top' }, h('b', {}, x.label), h('span', { class: 'muted small' }, `· ${x.by}`), h('span', { class: 'sp' }), x.assistant ? null : chip('workers only', 'neutral', { title: 'In v1 only Claude Code engines may run the assistant itself' }), state),
      h('p', { class: 'muted small' }, x.what),
      h('div', { class: 'h-facts' }, h('span', {}, `Licence: ${x.licence}`), h('span', {}, `Speaks: ${apisText(x.apis)} API${x.apis.length > 1 ? 's' : ''}`), h('span', {}, `From: ${x.src}`), h('a', { href: x.link, target: '_blank', rel: 'noopener noreferrer' }, `${x.link.replace('https://', '')} ↗`)),
      acts);
  }

  function modelRow(m) {
    const r = modelTests[m.id] ?? null;
    const last = m.lastCheck;
    const state = busyIds.has(m.id) ? chip('testing…', 'info') : r ? chip(r.ok ? 'reachable' : 'unreachable', r.ok ? 'ok' : 'down', { dot: r.ok }) : last ? chip(last.ok ? 'reachable' : 'unreachable', last.ok ? 'ok' : 'down', { dot: last.ok }) : chip('not tested', 'off');
    return h('li', { class: 'model', 'data-model': m.id, 'data-down': String(!!(r ? !r.ok : last && !last.ok)) },
      h('div', { class: 'h-top' }, h('b', {}, m.name), m.style ? chip(API[m.style], 'neutral') : chip('API not known: Test it', 'off'), m.apis?.responses === true ? chip('Responses API', 'neutral', { title: 'Codex can use it' }) : null, m.enabled ? null : chip('turned off', 'off'), h('span', { class: 'sp' }), state),
      h('span', { class: 'm-url' }, `${m.url} · ${m.modelId || 'no model id'}${m.context ? ` · ${Math.round(m.context / 1024)}k context` : ''}${m.vision === true ? ' · vision' : m.vision === false ? ' · text only' : ''}${m.hasKey ? ' · key saved' : ''}`),
      r ? resultLine(r.ok, r.text) : last && !last.ok && last.error ? resultLine(false, last.error) : null,
      h('div', { class: 'h-acts' },
        button({ label: 'Test', size: 'sm', icon: 'play', busy: busyIds.has(m.id), attrs: fk(`mtest-${m.id}`), onClick: () => testModel(m) }),
        button({ label: 'Edit', size: 'sm', attrs: fk(`medit-${m.id}`), onClick: () => modelDialog(m) }),
        button({ label: 'Remove', size: 'sm', variant: 'danger-quiet', attrs: fk(`mdel-${m.id}`), onClick: () => removeModel(m) }),
        h('span', { class: 'muted small' }, m.usedBy.length ? `Used by ${m.usedBy.length} engine${m.usedBy.length === 1 ? '' : 's'}` : 'No engine uses it yet')));
  }

  // The Add / Edit model dialog (a native modal <dialog>: Esc, focus return and the inert page come with it).
  function modelDialog(m) {
    const edit = !!m;
    const $name = h('input', { name: 'm-name', required: true, value: m?.name ?? '', placeholder: 'e.g. Qwen3 Coder', autocomplete: 'off' });
    const $url = h('input', { name: 'm-url', required: true, value: m?.url ?? '', placeholder: 'http://lab-pc:8000/v1', autocomplete: 'off', spellcheck: 'false' });
    const $api = h('select', { name: 'm-api' }, Object.entries(API).map(([k, t]) => h('option', { value: k, selected: (m?.declared ?? m?.style ?? 'openai') === k }, `${t}${k === 'openai' ? ' (POST /v1/chat/completions)' : k === 'anthropic' ? ' (POST /v1/messages)' : ' (both)'}`)));
    const $dl = h('datalist', { id: 'm-model-list' }, (m?.models ?? []).map((x) => h('option', { value: x })));
    const $model = h('input', { name: 'm-model', required: true, value: m?.modelId ?? '', list: 'm-model-list', placeholder: 'e.g. Qwen/Qwen3-Coder-30B-A3B-Instruct', autocomplete: 'off', spellcheck: 'false' });
    const $key = h('input', { name: 'm-key', type: 'password', autocomplete: 'off', placeholder: m?.hasKey ? 'saved (leave empty to keep it)' : 'none' });
    const $res = h('div', { role: 'status', class: 'small' });
    const probe = async (ev) => {
      if (!$url.value.trim()) return $url.reportValidity();
      await busy(ev.currentTarget, async () => {
        $res.replaceChildren(h('p', { class: 'muted' }, 'Asking it: its models, then a message on each API…'));
        try {
          const p = await api('/api/one/services/probe', { url: $url.value.trim(), kind: 'llm', ...($key.value ? { token: $key.value } : {}), ...($model.value.trim() ? { model: $model.value.trim() } : {}) });
          $dl.replaceChildren(...(p.models ?? []).map((x) => h('option', { value: x })));
          if (!$model.value && p.model) $model.value = p.model;
          if (!$name.value && p.model) $name.value = p.model.split('/').pop().replace(/[-_]+/g, ' ');
          const a = p.apis;
          if (a) $api.value = a.anthropic && a.openai ? 'both' : a.anthropic ? 'anthropic' : 'openai';
          $res.replaceChildren(resultLine(p.ok, p.ok ? [`${(p.models ?? []).length} model${(p.models ?? []).length === 1 ? '' : 's'} there`, p.context ? `${Math.round(p.context / 1024)}k context` : null, a ? `answers ${[a.openai ? 'OpenAI Chat' : null, a.responses ? 'OpenAI Responses' : null, a.anthropic ? 'Anthropic Messages' : null].filter(Boolean).join(', ') || 'no API Kriya knows'}` : null].filter(Boolean).join(' · ') + '.' : p.error ?? p.notes?.join('; ') ?? 'it didn’t answer'));
        } catch (err) {
          $res.replaceChildren(resultLine(false, err.message));
        }
      });
    };
    const d = h('dialog', { class: 'model-dlg', 'aria-labelledby': 'mdlg-h' },
      h('form', { method: 'dialog' },
        h('h1', { id: 'mdlg-h' }, edit ? `Edit ${m.name}` : 'Add a model endpoint'),
        h('p', { class: 'muted small' }, 'An OpenAI- or Anthropic-compatible address you run (vLLM, llama.cpp, Ollama, SGLang, LiteLLM). Kriya keeps the key with its other service tokens: the assistant never sees it.'),
        h('div', { class: 'grid2 align-start' }, h('label', {}, 'Name', $name), h('label', {}, 'API style', $api)),
        h('label', {}, 'Base URL', $url),
        h('div', { class: 'grid2 align-start' }, h('label', {}, 'Model id', $model, $dl), h('label', {}, 'API key ', h('span', { class: 'muted' }, '(optional)'), $key)),
        h('div', { class: 'row' }, button({ label: 'Fetch models and test', size: 'sm', icon: 'play', attrs: { 'data-act': 'm-probe' }, onClick: probe })),
        $res,
        h('div', { class: 'acts' }, h('button', { type: 'button', class: 'k-btn', value: 'cancel', onclick: () => d.close('') }, 'Cancel'), h('button', { type: 'submit', class: 'k-btn k-btn--primary', value: 'save', 'data-act': 'm-save' }, edit ? 'Save' : 'Add model'))));
    d.querySelector('form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (![$name, $url, $model].every((x) => x.reportValidity())) return;
      const btn = ev.submitter ?? d.querySelector('[data-act="m-save"]');
      await busy(btn, async () => {
        try {
          const r = await api('/api/one/services', { ...(edit ? { id: m.id } : {}), kind: 'llm', url: $url.value.trim(), label: $name.value.trim(), model: $model.value.trim(), apiStyle: $api.value, ...($key.value ? { token: $key.value } : {}) });
          d.close('save');
          await load();
          ctx.showTab?.('oss');
          toast(edit ? `${$name.value.trim()} saved.` : `${$name.value.trim()} added${r.probe?.ok ? '' : ' (it didn’t answer yet: Test it)'}: create an engine on it.`, { status: 'ok' });
          if (!edit && r.service?.id) draft.model = r.service.id;
          if (r.restart) say(ctx.$m, 'Kriya One’s firewall lets this address through after a restart (System → Restart).', 'warn');
          draw();
        } catch (err) {
          $res.replaceChildren(resultLine(false, err.message));
        }
      });
    });
    d.addEventListener('close', () => d.remove());
    place.body.append(d);
    d.showModal();
    $name.focus();
  }

  function createForm() {
    const H = harnessOf(draft.harness);
    const m = modelOf(draft.model);
    const auto = m ? `${H.label} · ${m.name}` : H.label;
    const set = (k) => (ev) => {
      draft[k] = ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value;
      draft.msg = null;
      if (k === 'harness') draft.effort = 'medium';
      draw();
    };
    const choice = (x) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'c-harness', value: x.id, checked: draft.harness === x.id, onchange: set('harness') }),
      h('span', {}, h('b', {}, x.label), h('span', { class: 'muted small' }, x.ready ? `installed${x.cli?.version ? ` · ${x.cli.version}` : ''}` : x.cli?.state === 'installing' ? 'downloading…' : `not installed${x.size ? ` · ≈ ${x.size.downloadMb} MB` : ''}`), h('span', { class: 'muted small' }, `${apisText(x.apis)} API${x.apis.length > 1 ? 's' : ''}${x.assistant ? '' : ' · workers only'}`)));
    const style = m?.apis ?? (m?.style ? { openai: m.style !== 'anthropic', anthropic: m.style !== 'openai', responses: null } : null);
    const clash = !m || !style ? null : draft.harness === 'claude' && !style.anthropic ? `Claude Code talks Anthropic’s Messages API only and ${m.name} serves only the OpenAI API: use Codex or OpenCode for this model.` : draft.harness === 'codex' && !style.openai && !style.responses ? `Codex talks the OpenAI Responses API only and ${m.name} serves only Anthropic’s Messages API: use Claude Code or OpenCode.` : null;
    const warn = m && draft.harness === 'codex' && style?.responses === false ? `${m.name} doesn’t answer the OpenAI Responses API (POST /v1/responses), which current Codex needs: the engine will show that. OpenCode works with Chat Completions.` : null;
    const msg = draft.msg ? h('div', { class: 'create-msg', 'data-tone': draft.msg.tone, role: draft.msg.tone === 'err' ? 'alert' : 'status' }, draft.msg.text) : h('div', { class: 'create-msg' });
    const effortList = draft.harness === 'claude' ? O.efforts.claude : O.efforts.codex;
    return h('form', { class: 'create', novalidate: true, onsubmit: (ev) => (ev.preventDefault(), busy(ev.submitter ?? ev.target.querySelector('[data-fk="create-submit"]'), createEngine)) },
      h('fieldset', { class: 'h-pick' }, h('legend', {}, 'Harness'), O.harnesses.map(choice)),
      h('div', { class: 'grid2 align-start' },
        h('label', {}, 'Model endpoint', O.models.length ? h('select', { name: 'c-model', onchange: set('model') }, O.models.map((x) => h('option', { value: x.id, selected: draft.model === x.id }, `${x.name} · ${x.host}`))) : h('span', { class: 'muted small', style: 'font-weight:400' }, 'No model yet: ', h('button', { type: 'button', class: 'link', onclick: () => modelDialog(null) }, 'Add model'))),
        h('label', {}, 'Name ', h('span', { class: 'muted' }, '(optional)'), h('input', { name: 'c-name', value: draft.name, placeholder: auto, autocomplete: 'off', oninput: (ev) => ((draft.name = ev.target.value), (draft.msg = null)) }))),
      clash ? h('p', { class: 'small bad', role: 'alert' }, clash) : null,
      warn ? h('p', { class: 'small', style: 'color:var(--ts-warning)' }, warn) : null,
      takes(draft.harness, 'effort') ? h('div', { class: 'grid2 align-start' }, h('label', {}, draft.harness === 'claude' ? 'Effort' : 'Reasoning effort', h('select', { name: 'c-effort', onchange: set('effort') }, effortList.map((x) => h('option', { value: x, selected: draft.effort === x }, x))))) : null,
      takes(draft.harness, 'temperature') ? h('div', { class: 'grid2 align-start' },
        h('label', {}, 'Temperature ', h('span', { class: 'muted' }, '(empty: the model’s default)'), h('span', { class: 'range-row' }, h('input', { type: 'range', name: 'c-temp', min: '0', max: '1', step: '0.1', value: draft.temperature === '' ? '0.2' : String(draft.temperature), 'aria-label': 'Temperature', oninput: (ev) => ((draft.temperature = ev.target.value), (ev.target.nextElementSibling.value = ev.target.value)) }), h('output', {}, draft.temperature === '' ? '—' : String(draft.temperature)))),
        takes(draft.harness, 'reasoning') && h('label', {}, 'Reasoning effort ', h('span', { class: 'muted' }, '(if the model has it)'), h('select', { name: 'c-reason', onchange: set('reasoning') }, h('option', { value: '' }, 'model default'), O.efforts.reasoning.map((x) => h('option', { value: x, selected: draft.reasoning === x }, x))))) : null,
      h('div', { class: 'grid2 align-start' },
        h('div', {},
          h('label', {}, 'Worker toolset',
            h('select', { name: 'c-toolset', onchange: set('toolset') },
              h('option', { value: 'full', selected: draft.toolset === 'full' }, 'Full (default)'),
              h('option', { value: 'shell-web', selected: isToolsetPreset(draft.toolset) }, 'Shell + image + web'),
              h('option', { value: 'custom', selected: draft.toolset === 'custom' }, 'Custom…'))),
          h('span', { class: 'muted small', style: 'display:block;margin-top:4px', 'data-toolset-scope': 'create' }, 'Applies to workers only; the assistant keeps all its tools.')),
        draft.toolset === 'custom' ? h('label', {}, 'Custom tools', h('input', { name: 'c-toolset-custom', value: draft.toolsetCustom, placeholder: 'shell, image, read, edit, write, search, web', autocomplete: 'off', oninput: (ev) => ((draft.toolsetCustom = ev.target.value), (draft.msg = null)) })) : null),
      draft.toolset !== 'full' && TOOLSET_UNSUPPORTED.has(draft.harness) ? h('p', { class: 'small', style: 'color:var(--ts-warning)' }, `shell toolset not supported on ${H.label}: it runs with its full tools.`) : null,
      draft.harness === 'pi' && (isToolsetPreset(draft.toolset) || (draft.toolset === 'custom' && /\bweb\b/i.test(draft.toolsetCustom))) ? h('p', { class: 'muted small', 'data-toolset-web-note': 'create' }, 'Pi has no built-in web tool (runs with shell + image reading; use shell commands for web).') : null,
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'c-workers', checked: draft.workers, onchange: set('workers') }), 'Use for workers (offer it in the worker engine picker)'),
      H.ready ? null : h('p', { class: 'muted small' }, `${H.label} isn’t installed yet: the engine is created now and shows “harness not installed” with a Download button until it is.`),
      draft.harness !== 'claude' ? h('p', { class: 'muted small' }, `${H.label} engines run workers (the assistant itself runs on Claude Code engines). They get the code graph (gortex) as an MCP server.`) : null,
      msg,
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'k-btn k-btn--primary', 'data-fk': 'create-submit', disabled: !m || !!clash }, icon('plus'), 'Create engine'), h('span', { class: 'muted small' }, `Will appear as “${draft.name.trim() || auto}”.`)));
  }

  async function createEngine() {
    const ts = draft.toolset === 'custom' ? customToolset(draft.toolsetCustom) : draft.toolset;
    const body = { harness: draft.harness, model: draft.model, name: draft.name.trim(), workers: draft.workers, ...(ts && ts !== 'full' ? { toolset: ts } : {}), ...(takes(draft.harness, 'temperature') ? { temperature: draft.temperature === '' ? null : Number(draft.temperature), ...(takes(draft.harness, 'reasoning') ? { reasoning: draft.reasoning || null } : {}) } : { effort: draft.effort }) };
    try {
      const r = await api('/api/one/oss/engines', body);
      O = { ...O, ...r };
      draft.name = '';
      draft.msg = { tone: 'ok', text: `Created ${r.engine.label} (engine id ${r.engine.id}).${r.engine.status.state === 'harness-missing' ? ` Download ${r.engine.harnessLabel} to make it ready.` : ' Test it from its row.'}` };
      opened.add(`oss:${r.engine.id}`);
      toast(`${r.engine.label} created.`, { status: 'ok' });
      ctx.redraw?.();
    } catch (err) {
      draft.msg = { tone: 'err', text: err.message };
    }
    draw();
    if (draft.msg?.tone === 'err' && /name/.test(draft.msg.text)) $pane.querySelector('[name="c-name"]')?.focus();
  }

  // ---------------------------------------------------------------- the picker preview (Workers use by default)

  /** What the worker engine picker offers: every signed-in engine and every open-source one, with why not when not. */
  function pickerPreview(signed) {
    if (!O) return null;
    const first = O.engines.find((e) => e.status.state === 'ready');
    const call = first ? `spawn_worker({\n  name: "port-cli",\n  task: "…",\n  engine: "${first.id}"   // ${first.label}\n})` : 'spawn_worker({\n  name: "port-cli",\n  task: "…",\n  harness: "codex"\n})';
    return h('div', { class: 'picker-mock', 'data-key': 'picker-preview' },
      h('ul', { class: 'pick-list', 'aria-label': 'What the assistant sees (list_engines)' },
        signed.map((e) => h('li', { 'data-off': String(!e.ok) }, h('span', { class: 'grp' }, 'signed in'), h('b', {}, e.label), chip(e.text, e.ok ? 'ok' : 'warn'))),
        O.engines.map((e) => h('li', { 'data-off': String(!e.workers || e.status.state !== 'ready') }, h('span', { class: 'grp' }, 'open source'), h('b', {}, e.label), h('code', { class: 'small' }, e.id), chip(e.workers ? e.status.text : 'not offered (disabled)', e.workers ? TONE[e.status.state] ?? 'neutral' : 'off')))),
      h('pre', { class: 'tool-call', 'aria-label': 'The tool call the assistant makes' }, call),
      h('p', { class: 'muted small' }, `${O.engines.filter((e) => e.workers).length} of ${O.engines.length} open-source engine${O.engines.length === 1 ? '' : 's'} offered to workers.`));
  }

  return { $list, $pane, load, draw, engines: () => O?.engines ?? [], pickerPreview, setTab: (t) => (tab = t) };
}
