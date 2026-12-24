// Kriya One settings → Models & services (server/oneservices.ts, server/onemodels.ts): the Services card (every
// service Kriya talks to, added by address and checked, with Test / default / on-off / remove and a token only the
// user types), and the Local models card (the llm services, their models and API, and what they are used for: workers
// when asked, all workers by default, or the main agent = the engine). The voice card's server picker is in
// web/one/cards/voice.js (voiceServers).

import { button, chip, confirm, disclosure, toggle } from '../../kit/kit.js';
import { modelState } from '../../modelstate.js';
import { api, panelCall } from '../core.js';
import { patch } from '../../kit/live.js';
import { reload, S } from '../state.js';
import { busy, every, h, live, msg, restartNotice, say } from '../ui.js';

// A speech-to-text service's protocol (server/asrclient.ts): Kriya's own, or OpenAI's (faster-whisper-server, speaches, vLLM, Groq).
const PROTOCOL_TEXT = { kriya: 'Kriya (POST /v1/transcribe)', openai: 'OpenAI-compatible (POST /v1/audio/transcriptions)' };
const KIND_TEXT = { asr: 'Speech-to-text', tts: 'Text-to-speech', llm: 'Language model', embedding: 'Embeddings', image: 'Image generation', vision: 'Vision', video: 'Video', other: 'Other' };

// Common speech languages offered when a service doesn't advertise its own list (NAT-LANG1).
export const COMMON_LANGUAGES = [
  ['en', 'English'],
  ['en-IN', 'Indian English'],
  ['hi', 'Hindi'],
  ['kn', 'Kannada'],
  ['ta', 'Tamil'],
  ['te', 'Telugu'],
  ['ml', 'Malayalam'],
  ['mr', 'Marathi'],
  ['bn', 'Bengali'],
  ['gu', 'Gujarati'],
  ['pa', 'Punjabi'],
  ['or', 'Odia'],
  ['as', 'Assamese'],
  ['ur', 'Urdu'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['ja', 'Japanese'],
  ['zh', 'Chinese'],
  ['ko', 'Korean'],
  ['ar', 'Arabic'],
  ['pt', 'Portuguese'],
  ['ru', 'Russian'],
  ['it', 'Italian'],
];
const LANG_NAMES = new Map(COMMON_LANGUAGES.map(([c, n]) => [c.toLowerCase(), n]));
export const languageLabel = (code) => {
  if (!code) return 'Auto-detect';
  const name = LANG_NAMES.get(String(code).toLowerCase());
  return name ? `${name} (${code})` : String(code);
};
/** Build <option> elements for a speech service Language picker: Auto-detect + service's supported languages (or common list). */
export function languageOptions(supported, selected = '') {
  const codes = Array.isArray(supported) && supported.length ? [...supported] : COMMON_LANGUAGES.map(([c]) => c);
  if (selected && !codes.includes(selected)) codes.unshift(selected);
  return [h('option', { value: '', selected: !selected }, 'Auto-detect'), ...codes.map((c) => h('option', { value: c, selected: c === selected }, languageLabel(c)))];
}

// The few styles these cards and the voice card's server picker (.vpick, .uses) add (kept here so web/one.html stays
// as it is). web/one/sections.js imports this module on every page load, so they are there in the setup too.
if (!document.getElementById('one-services-css')) {
  const st = document.createElement('style');
  st.id = 'one-services-css';
  st.textContent = `
  .svc-list li { align-items: flex-start; }
  .svc-main { display: grid; gap: 3px; min-width: 0; flex: 1 1 260px; }
  .svc-main .mono { font-size: 12px; overflow-wrap: anywhere; }
  .svc-acts { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .svc-list .k-chip { font-size: 12px; }
  @media (max-width: 520px) { .svc-acts { width: 100%; } .svc-acts .k-switch { margin-right: auto; } }
  .pill.down { border-color: var(--ts-danger); color: var(--ts-danger); }
  .svc-found { display: grid; gap: 4px; font-size: 13px; }
  .svc-found ul { margin: 0; padding-left: 18px; }
  .svc-token { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 4px; }
  .svc-token input { flex: 1 1 160px; height: 34px; }
  .svc-token button { height: 34px; }
  .svc-sum { font: 500 12px/1.4 var(--ts-font-mono); color: var(--ts-text-muted); }
  .svc-add .vform { border: 0; padding: 0; background: none; }
  .llm { display: grid; gap: 8px; padding: 12px; border: 1px solid var(--ts-border); border-radius: var(--ts-radius-md, 10px); }
  .llm .row select { flex: 1 1 180px; width: auto; }
  .uses { display: grid; gap: 8px; }
  .vpick { display: grid; gap: 8px; padding: 12px; border: 1px solid var(--ts-border); border-radius: var(--ts-radius-md, 10px); }
  `;
  document.head.append(st);
}

// A service's state as a kit chip (web/kit/kit.js). unused: a speech service while voice runs in the browser
// (server/oneservices.ts entryView): not checked, so it never shows a misleading "down".
const status = (s) => {
  if (!s.enabled) return chip('off', 'off');
  if (s.unused) return chip('not used', 'off', { title: s.unused });
  if (!s.lastCheck) return chip('not checked yet');
  return s.lastCheck.ok ? chip(`up · ${s.lastCheck.ms} ms`, 'ok', { dot: true }) : chip('down', 'down', { dot: true });
};
// EN1: an llm endpoint's APIs (the probe's apis, or what was declared in My models): both, Anthropic or OpenAI only.
const llmApi = (s) => (s.apis?.anthropic && s.apis?.openai) || s.apiStyle === 'both' ? 'both' : s.apis?.anthropic || s.apiStyle === 'anthropic' ? 'anthropic' : s.apis?.openai || s.apiStyle === 'openai' ? 'openai' : s.api ?? null;
const detail = (s) =>
  [
    s.kind === 'llm' && llmApi(s) ? { both: 'OpenAI + Anthropic APIs (can run Claude Code, Codex and OpenCode)', anthropic: 'Anthropic API (can run Claude Code)', openai: 'OpenAI API only' }[llmApi(s)] : null,
    s.kind === 'asr' ? (s.protocol === 'openai' ? 'OpenAI-compatible API' : 'Kriya protocol') : null,
    s.model ? `model ${s.modelInUse ?? s.model}` : null,
    s.language ? `language ${languageLabel(s.language)}` : null,
    s.models?.length > 1 ? `${s.models.length} models` : null,
    s.context ? `${Math.round(s.context / 1024)}k context` : null,
    s.voice ? `voice ${s.voice}` : null,
    s.dims ? `${s.dims} dimensions` : null,
    s.addedBy === 'agent' ? 'added by Kriya' : null,
  ].filter(Boolean).join(' · ');

/** What a probe found, in words. */
function foundView(p) {
  if (!p) return null;
  const head = p.ok ? `OK: ${KIND_TEXT[p.kind] ?? p.kind}${p.guessed ? ' (detected)' : ''}` : p.reachable ? `It answers, with a problem: ${p.error}` : p.error;
  return h('div', { class: 'svc-found', 'data-probe': p.ok ? 'ok' : 'bad' }, h('span', { class: p.ok ? 'msg ok' : 'msg err' }, head), p.notes?.length ? h('ul', {}, p.notes.map((n) => h('li', {}, n))) : null);
}

// The services' health, live: both cards ask GET /api/one/services every few seconds while they show (one request
// for the two), and draw again only when something changed: patch() then changes the chip and the line that differ.
let asked = null;
const HEALTH_MS = 5000;
async function fresh() {
  if (!asked || Date.now() - asked.at > HEALTH_MS / 2) asked = { at: Date.now(), p: api('/api/one/services') };
  const r = await asked.p;
  if (JSON.stringify(r.services) === JSON.stringify(S.services ?? [])) return false;
  S.services = r.services;
  return true;
}
/** Draw the card now and whenever the services changed (a poll, or another card's save: `one:refresh`). */
function watch($card, draw) {
  let shown = '';
  const redraw = () => ((shown = JSON.stringify([S.services, S.models, S.engine])), draw());
  const check = async () => {
    await fresh().catch(() => false);
    if (JSON.stringify([S.services, S.models, S.engine]) !== shown) redraw();
  };
  live($card, check);
  every($card, HEALTH_MS, check);
  redraw();
  return redraw;
}

// ---------------------------------------------------------------- Services

export function servicesCard() {
  const $card = h('div', { class: 'card' });
  const $state = modelState({ match: (k) => ofService(k, false), call: panelCall });
  const $m = msg(); // made once: the handlers of rows that stay (web/kit/live.js patch) keep saying into it
  let redraw = () => {};
  const after = async (r, text) => {
    await reload();
    redraw();
    say($card.querySelector('[data-msg=services]'), r?.restart ? `${text} Kriya One must restart to let this address through its firewall.` : text, 'ok');
    if (r?.restart && S.container) restartNotice($card.querySelector('[data-msg=services]'));
  };
  const act = (btn, fn, text) => busy(btn, async () => {
    try {
      const r = await fn();
      await after(r, typeof text === 'function' ? text(r) : text);
    } catch (err) {
      say($m, err.message, 'err');
    }
  });
  // Add: the address (host:port is fine), what kind (or detect), a label and a token; Check shows what's there.
  const $url = h('input', { name: 'svc-url', placeholder: 'http://10.0.0.20:8178 or 10.0.0.20:8178', 'aria-label': 'Address' });
  const $kind = h('select', { name: 'svc-kind', 'aria-label': 'Kind' }, h('option', { value: '' }, 'Detect automatically'), Object.entries(KIND_TEXT).map(([k, t]) => h('option', { value: k }, t)));
  const $label = h('input', { name: 'svc-label', placeholder: 'optional, e.g. Magpie TTS', 'aria-label': 'Label' });
  const $token = h('input', { type: 'password', name: 'svc-token', autocomplete: 'off', placeholder: 'optional', 'aria-label': 'Token' });
  // Speech-to-text only (shown while the kind is that or detected): the protocol, like the engine's protocol select, and the model.
  const $proto = h('select', { name: 'svc-protocol', 'aria-label': 'Protocol' }, h('option', { value: '' }, 'Detect automatically'), Object.entries(PROTOCOL_TEXT).map(([k, t]) => h('option', { value: k }, t)));
  const $model = h('input', { name: 'svc-model', placeholder: 'optional, e.g. whisper-large-v3', 'aria-label': 'Model' });
  const $asrOnly = h('div', { class: 'grid2', 'data-asr-only': '' }, h('label', {}, 'Protocol (speech-to-text)', $proto), h('label', {}, 'Model ', $model));
  // Speech services (asr and tts): language picker (Auto-detect + supported languages from probe or common list).
  const $lang = h('select', { name: 'svc-language', 'aria-label': 'Language' }, ...languageOptions(null, ''));
  const $speechOnly = h('div', { class: 'grid2', 'data-speech-only': '' }, h('label', {}, 'Language', $lang));
  const isSpeech = () => !$kind.value || $kind.value === 'asr' || $kind.value === 'tts';
  const syncKind = () => {
    $asrOnly.hidden = !!$kind.value && $kind.value !== 'asr';
    $speechOnly.hidden = !isSpeech();
  };
  $kind.addEventListener('change', syncKind);
  const $found = h('div', {});
  const $check = h('button', { type: 'button', 'data-act': 'check' }, 'Check');
  const $add = h('button', { type: 'submit', class: 'primary' }, 'Add');
  const asr = () => !$kind.value || $kind.value === 'asr';
  const body = () => ({ url: $url.value.trim(), ...($kind.value ? { kind: $kind.value } : {}), ...($label.value.trim() ? { label: $label.value.trim() } : {}), ...($token.value ? { token: $token.value } : {}), ...(asr() && $proto.value ? { protocol: $proto.value } : {}), ...(asr() && $model.value.trim() ? { model: $model.value.trim() } : {}), ...(isSpeech() && $lang.value ? { language: $lang.value } : {}) });
  $check.addEventListener('click', () => busy($check, async () => {
    say($m, 'Checking what answers there…');
    $found.replaceChildren();
    try {
      const p = await api('/api/one/services/probe', body());
      // What was found shows right under Check and Add; the short of it at the button.
      $found.replaceChildren(foundView(p));
      say($m, p.ok ? `OK: ${KIND_TEXT[p.kind] ?? p.kind}.` : p.reachable ? 'It answers, with a problem.' : 'Not reachable.', p.ok ? 'ok' : 'warn');
      if (p.kind && !$kind.value) $kind.value = p.kind;
      if (p.kind === 'asr' && p.protocol && !$proto.value) $proto.value = p.protocol;
      if (p.languages?.length) $lang.replaceChildren(...languageOptions(p.languages, $lang.value));
      syncKind();
    } catch (err) {
      say($m, err.message, 'err');
    }
  }));
  // Made once (what is typed in it stays through every redraw): open while there is no service yet, folded under the list after.
  const $form = h(
    'form',
    { class: 'vform', 'aria-label': 'Add a service', 'data-key': 'add', onsubmit: (e) => (e.preventDefault(), act($add, async () => {
      const r = await api('/api/one/services', body());
      $url.value = $label.value = $token.value = $model.value = '';
      $kind.value = $proto.value = '';
      $lang.replaceChildren(...languageOptions(null, ''));
      $lang.value = '';
      syncKind();
      $found.replaceChildren();
      return r;
    }, (r) => `Added ${r.service.label} (${KIND_TEXT[r.service.kind]})${r.probe && !r.probe.ok ? `, but it didn’t answer as expected: ${r.probe.error}` : '.'}`)) },
    h('div', { class: 'grid2' }, h('label', {}, 'Address', $url), h('label', {}, 'Kind', $kind), h('label', {}, 'Label ', $label), h('label', {}, 'Token ', $token)),
    $asrOnly,
    $speechOnly,
    h('div', { class: 'row' }, $check, $add),
    $found,
  );
  let addOpen = null;
  const draw = () => {
    const list = S.services ?? [];
    const row = (s) => {
      const $test = button({ label: 'Test', size: 'sm', attrs: { 'data-act': 'test' } });
      $test.addEventListener('click', () => act($test, () => api(`/api/one/services/${s.id}/test`, {}), (r) => (r.probe.ok ? `${s.label}: OK (${r.probe.ms} ms).` : `${s.label}: ${r.probe.error}`)));
      const $def = s.default ? null : button({ label: 'Make default', size: 'sm', attrs: { 'data-act': 'default' } });
      $def?.addEventListener('click', () => act($def, () => api(`/api/one/services/${s.id}/default`, {}), `${s.label} is the default ${KIND_TEXT[s.kind].toLowerCase()}.`));
      // On / off: a switch. A change that works redraws the list; one that fails leaves this row, and the switch goes back.
      const $on = toggle({ label: s.enabled ? 'On' : 'Off', checked: s.enabled, name: `svc-on-${s.id}`, onChange: async (on) => {
        await act($on.control, () => api(`/api/one/services/${s.id}/${on ? 'enable' : 'disable'}`, {}), `${s.label} is ${on ? 'on' : 'off'}.`);
        if ($on.isConnected) throw new Error('not changed');
      } });
      $on.control.setAttribute('aria-label', `Use ${s.label}`);
      $on.control.dataset.act = s.enabled ? 'disable' : 'enable';
      const $rm = button({ label: 'Remove', variant: 'danger-quiet', size: 'sm', attrs: { 'data-act': 'remove' } });
      $rm.addEventListener('click', async () => {
        const yes = await confirm({ title: `Remove ${s.label}?`, message: 'Kriya will stop using it; you can add it again later.', ok: 'Remove', danger: true });
        if (yes) act($rm, () => api(`/api/one/services/${s.id}`, undefined, 'DELETE'), `${s.label} removed.`);
      });
      // A speech-to-text service's protocol, changed in place (Test then checks it).
      const $rowProto = s.kind === 'asr' ? h('select', { name: `protocol-${s.id}`, 'aria-label': `Protocol of ${s.label}`, 'data-act': 'protocol' }, Object.entries(PROTOCOL_TEXT).map(([k, t]) => h('option', { value: k, selected: (s.protocol ?? 'kriya') === k }, t))) : null;
      $rowProto?.addEventListener('change', () => act($rowProto, () => api('/api/one/services', { id: s.id, protocol: $rowProto.value, probe: false }), `${s.label} speaks ${PROTOCOL_TEXT[$rowProto.value]} now: Test checks it.`));
      // A speech service's language (asr or tts), changed in place.
      const $rowLang = s.kind === 'asr' || s.kind === 'tts' ? h('select', { name: `language-${s.id}`, 'aria-label': `Language of ${s.label}`, 'data-act': 'language' }, ...languageOptions(s.languages, s.language ?? '')) : null;
      $rowLang?.addEventListener('change', () => act($rowLang, () => api('/api/one/services', { id: s.id, language: $rowLang.value, probe: false }), `${s.label} language: ${languageLabel($rowLang.value)}.`));
      const $tok = h('input', { type: 'password', autocomplete: 'off', name: `token-${s.id}`, 'aria-label': `Token for ${s.label}`, placeholder: s.hasToken ? 'saved; type to replace' : 'its token, if it needs one' });
      const $save = h('button', { type: 'submit' }, 'Save token');
      const $clear = s.hasToken ? h('button', { type: 'button', class: 'link' }, 'Clear') : null;
      $clear?.addEventListener('click', () => act($clear, () => api('/api/one/services', { id: s.id, token: '', probe: false }), 'Token cleared.'));
      return h(
        'li',
        { 'data-service': s.id },
        h(
          'div',
          { class: 'svc-main' },
          h('div', { class: 'row', style: 'gap:6px' }, h('b', {}, s.label), chip(KIND_TEXT[s.kind] ?? s.kind), status(s), s.default ? chip('default', 'info') : null, s.hasToken ? chip('token saved') : null),
            h('span', { class: 'mono muted' }, s.url),
          detail(s) ? h('span', { class: 'muted small' }, detail(s)) : null,
          s.warning ? h('span', { class: 'small bad' }, s.warning) : null,
          s.enabled && s.unused ? h('span', { class: 'small muted', 'data-unused': s.id }, `Not used: ${s.unused}`) : null,
          s.enabled && !s.unused && s.lastCheck && !s.lastCheck.ok ? h('span', { class: 'small bad', 'data-down': s.id }, s.lastCheck.error ?? 'not answering') : null,
          $rowProto ? h('label', { class: 'small row', style: 'gap:6px', 'data-key': `protocol-${s.id}` }, 'Protocol', $rowProto) : null,
          $rowLang ? h('label', { class: 'small row', style: 'gap:6px', 'data-key': `language-${s.id}` }, 'Language', $rowLang) : null,
          h('form', { class: 'svc-token', 'data-key': `token-${s.id}`, onsubmit: (e) => (e.preventDefault(), act($save, () => api('/api/one/services', { id: s.id, token: $tok.value, probe: false }), 'Token saved.')) }, $tok, $save, $clear),
        ),
        h('div', { class: 'svc-acts' }, $test, $def, $on, $rm),
      );
    };
    addOpen ??= disclosure({ summary: 'Add a service', hint: 'by its address', open: !list.length, attrs: { 'data-key': 'add-service', class: 'k-disclosure svc-add' } }, $form);
    const up = list.filter((x) => x.enabled && !x.unused && x.lastCheck?.ok).length;
    const down = list.filter((x) => x.enabled && !x.unused && x.lastCheck && !x.lastCheck.ok).length;
    patch($card, [
      h('h2', {}, 'Services'),
      h('p', { class: 'muted small' }, 'What Kriya talks to besides its engine: speech-to-text, text-to-speech, local models, embeddings, image generation. Add one by its address and Kriya checks what is there. You can also tell the assistant (“the TTS runs at 10.0.0.20:8178, set it up”): it checks the address and asks you before adding it. Tokens stay in this server; the assistant never sees them.'),
      list.length ? h('p', { class: 'svc-sum', 'data-services': 'summary' }, `${list.length} service${list.length === 1 ? '' : 's'} · ${up} up${down ? ` · ${down} down` : ''} · checked live`) : null,
      list.length ? h('ul', { class: 'list svc-list', 'aria-label': 'Services' }, list.map(row)) : h('p', { class: 'muted small', 'data-empty': 'services' }, 'No services yet.'),
      addOpen,
      $state,
      h('p', { class: 'msg', role: 'status', 'data-msg': 'services' }),
      $m,
    ]);
  };
  redraw = watch($card, draw);
  return $card;
}

/** A changed model of a service: the language models' in Local models, the others' in Services. */
const ofService = (key, llm) => key.startsWith('service.') && ((S.services ?? []).find((s) => `service.${s.id}` === key)?.kind === 'llm') === llm;

// ---------------------------------------------------------------- Local models

export function localModelsCard() {
  const $card = h('div', { class: 'card' });
  const $state = modelState({ match: (k) => ofService(k, true), call: panelCall });
  const $m = msg();
  const draw = () => {
    const llms = (S.services ?? []).filter((s) => s.kind === 'llm');
    const ready = llms.filter((s) => s.engineReady);
    const M = S.models;
    const E = S.engine;
    const chosen = E.chosen ?? E.running;
    const block = (s) => {
      const opts = [...new Set([s.model, ...(s.models ?? [])].filter(Boolean))];
      const $model = h('select', { name: `model-${s.id}`, 'aria-label': `Model of ${s.label}` }, opts.length ? opts.map((x) => h('option', { value: x, selected: x === s.model }, x)) : h('option', { value: '' }, '(fetch its models)'));
      const $typed = h('input', { name: `model-id-${s.id}`, placeholder: 'or type a model name', 'aria-label': `Model name for ${s.label}` });
      const $fetch = h('button', { type: 'button', 'data-act': 'fetch' }, 'Fetch models');
      const $use = h('button', { type: 'button', 'data-act': 'model' }, 'Use this model');
      $fetch.addEventListener('click', () => busy($fetch, async () => {
        try {
          const r = await api(`/api/one/services/${s.id}/models`);
          if (!r.ok) return say($m, r.error, 'err');
          await reload();
          redraw();
          say($card.querySelector('[data-msg=models]'), `${r.models.length} model${r.models.length === 1 ? '' : 's'} from ${s.label}.`, 'ok');
        } catch (err) {
          say($m, err.message, 'err');
        }
      }));
      $use.addEventListener('click', () => busy($use, async () => {
        try {
          const r = await api('/api/one/services', { id: s.id, model: $typed.value.trim() || $model.value, probe: false });
          await reload();
          redraw();
          say($card.querySelector('[data-msg=models]'), r.service?.modelInUse ? '' : 'Saved.', 'ok');
        } catch (err) {
          say($m, err.message, 'err');
        }
      }));
      return h(
        'div',
        // Only the controls are one unit (Use reads the select and the field): the header's chip changes with every
        // health check, and a whole-row unit was replaced each time (an open model list closed under the pointer).
        { class: 'llm', 'data-llm': s.id },
        h('div', { class: 'row', style: 'gap:6px' }, h('b', {}, s.label), llmApi(s) === 'both' ? h('span', { class: 'pill ok' }, 'OpenAI + Anthropic APIs') : llmApi(s) === 'anthropic' ? h('span', { class: 'pill ok' }, 'Anthropic API') : llmApi(s) === 'openai' ? h('span', { class: 'pill down' }, 'OpenAI API only') : h('span', { class: 'pill' }, 'API not known: Test it'), status(s), s.context ? h('span', { class: 'pill' }, `${Math.round(s.context / 1024)}k context`) : null),
        h('span', { class: 'mono muted small' }, s.url),
        llmApi(s) === 'openai' ? h('p', { class: 'small bad' }, 'Open-source engines (Settings → Assistant → Engines → Open source) can run it under Codex or OpenCode. Claude Code needs an Anthropic-compatible endpoint (POST /v1/messages): Ollama 0.14 or later, llama.cpp’s llama-server, vLLM, or a LiteLLM proxy in front of this one.') : null,
        s.warning ? h('p', { class: 'small bad' }, s.warning) : null,
        h('div', { 'data-unit': '' }, h('div', { class: 'row' }, $model, $fetch), h('div', { class: 'row' }, $typed, $use)),
      );
    };
    // Use it for: workers when asked | all workers by default | the main agent (the engine).
    let use = chosen.id === 'local' ? 'master' : M.workerDefault === 'local' ? 'all' : 'asked';
    const $svc = h('select', { name: 'worker-service', 'aria-label': 'Local model for workers' }, ready.map((s) => h('option', { value: s.id, selected: s.id === (use === 'master' ? chosen.service : M.workerService ?? M.effectiveWorker?.id) }, `${s.label} · ${s.modelInUse ?? s.model ?? s.models?.[0] ?? ''}`)));
    const radio = (val, title, text) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'local-use', value: val, checked: use === val, onchange: () => (use = val) }), h('span', {}, h('b', {}, title), h('span', { class: 'muted small' }, text)));
    const $save = h('button', { type: 'button', class: 'primary', 'data-act': 'use' }, 'Save');
    $save.addEventListener('click', () => busy($save, async () => {
      try {
        if (use === 'master') {
          const s = ready.find((x) => x.id === $svc.value);
          const r = await api('/api/one/engine', { id: 'local', service: s.id, model: s.modelInUse ?? s.model ?? s.models?.[0] ?? '', effort: chosen.effort || 'medium' });
          await api('/api/one/models', { workerDefault: 'claude' });
          await reload();
          if (r.restart && r.canRestart) return restartNotice($m, `Kriya One restarts to run on ${s.label}…`);
          redraw();
          return say($card.querySelector('[data-msg=models]'), r.restart ? `Saved. Restart Kriya One to run the main agent on ${s.label}.` : 'Saved.', 'ok');
        }
        await api('/api/one/models', { workerDefault: use === 'all' ? 'local' : 'claude', workerService: $svc.value || null });
        await reload();
        redraw();
        say($card.querySelector('[data-msg=models]'), use === 'all' ? 'Saved: workers run on the local model unless the assistant picks another.' : 'Saved: the assistant may run a worker on it when it asks.', 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    }));
    const engineLabel = E.list.find((x) => x.id === E.running.id)?.label;
    patch(
      $card,
      [
        h('h2', {}, 'Local models'),
        h('p', { class: 'muted small' }, 'Models on your own machines or LAN (Ollama 0.14 or later, llama.cpp, vLLM, or a LiteLLM proxy) can run Claude Code for the assistant’s workers, or as the main agent. A Claude Code session is either on your Claude sign-in or on a local model, never both, and the subagents inside a session can’t switch: Kriya puts each worker on one or the other. Anthropic doesn’t support other models in Claude Code: how well it works depends on the model (tool use, a context of 32k or more).'),
        llms.length ? h('div', { class: 'uses' }, llms.map(block)) : h('p', { class: 'muted small', 'data-empty': 'llm' }, 'No local model yet: add its address in Services (kind: Language model).'),
        ready.length
          ? h(
              'div',
              { class: 'uses', role: 'radiogroup', 'aria-label': 'Use it for', 'data-unit': '', 'data-key': 'use' },
              h('h3', {}, 'Use it for'),
              radio('asked', 'Workers when the assistant asks (default)', 'The assistant may start a worker on the local model for a bounded, well-specified job. Everything else runs on your engine.'),
              radio('all', 'All workers by default', 'Every worker runs on the local model unless the assistant picks Claude for a job.'),
              radio('master', 'The main agent', 'The assistant itself runs on the local model (Settings → Assistant → Engines). Kriya One restarts to switch.'),
              ready.length > 1 ? h('label', {}, 'Which local model', $svc) : null,
              h('div', { class: 'row' }, $save),
              h('p', { class: 'note' }, `Now: the main agent runs on ${engineLabel}${E.running.id === 'local' ? ` (${E.running.model})` : ''}; workers ${M.harness === 'local' ? `on ${M.effectiveWorker?.label} by default` : 'on the same engine unless the assistant picks the local model'}.`),
            )
          : null,
        $state,
        h('p', { class: 'msg', role: 'status', 'data-msg': 'models' }),
        $m,
      ],
    );
  };
  const redraw = watch($card, draw);
  return $card;
}
