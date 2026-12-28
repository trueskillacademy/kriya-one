// Kriya One → setup step 4 and Settings → Voice & speech → Voice: in this browser (web/onevoice.js), on the user's
// speech servers (voiceServers below: the registry's services of Models & services), or off.
import { browserPanel, nativePanel } from '../../onevoice.js';
import { liveDownloadSlot } from '../../downloads.js';
import { modelState, savedText } from '../../modelstate.js';
import { toggle } from '../../kit/kit.js';
import { api, panelCall } from '../core.js';
import { reload, render, S } from '../state.js';
import { busy, h, live, msg, restartNotice, say } from '../ui.js';
import { languageOptions } from './services.js';
import { silenceRow } from './voicesimple.js';

/**
 * next: the setup's "Save and continue" (null in the settings). warm: the setup's own next step when the voice runs in
 * this browser (the models' download and warm-up), in place of next.
 * The card is live: it loads its own data (this computer's GPU, the servers' voices and models) and holds choices not
 * saved yet (and a running mic meter), so a repaint of the page never makes it again; it only takes the services in.
 */
export function voiceCard(next, warm = null) {
  const v = S.voice;
  const nativeAvail = v.nativeAvailable === true;
  // Not chosen yet: native background service in Kriya Native mode, in this browser in container mode.
  let mode = v.mode === 'unset' ? (v.effective === 'native' ? 'native' : v.effective === 'servers' ? 'servers' : 'browser') : v.mode;
  // Use my servers: the speech services of Models & services, with a Voice dropdown.
  const servers = voiceServers();
  // In the settings its fields are in tabs; the first run (next) shows them one under the other, as before.
  const panel = browserPanel({ S, h, flat: !!next });
  // SET2: in Settings the background voice's engine and models have subsections of their own (Advanced › Voice ›
  // How voice runs here, Models): here only its listening part. The first run shows all of it, as before.
  const native = nativeAvail ? nativePanel({ S, h, api, group: next ? null : 'listening' }) : null;
  const body = () =>
    mode === 'native' && native
      ? { mode: 'native', native: native.value() }
      : mode === 'browser'
        ? { mode, browser: panel.value() }
        : mode === 'off'
          ? { mode }
          : { mode, ...servers.value() };
  // The browser fallback (0.4.7 U11): saved at once, like the services' switches. On by default.
  const $fbm = msg();
  const $fallback = h(
    'div',
    { class: 'vfallback', 'data-voice-fallback': '', style: 'margin-top:14px;display:grid;gap:4px' },
    toggle({
      label: 'When a voice server is down, use this browser’s voice',
      checked: v.fallback !== false,
      name: 'voice-fallback',
      onChange: async (on) => {
        try {
          await api('/api/one/voice/fallback', { on });
          S.voice.fallback = on;
          say($fbm, on ? 'On: while a server is down, speech runs in this browser (the models download the first time).' : 'Off: while a server is down, voice says so and waits for it.', 'ok');
        } catch (err) {
          say($fbm, err.message, 'err');
          throw err;
        }
      },
    }),
    h('p', { class: 'muted small' }, 'The models chosen under “In this browser” hear or speak instead, the voice overlay says so once and the title bar while it lasts, and the servers are used again as soon as they answer.'),
    $fbm,
  );
  const $fields = h('div', {}, servers.el, $fallback);
  const $result = h('div', { class: 'small' });
  const $m = msg();
  const $voiceDl = liveDownloadSlot({
    match: (d) => !d.change && (d.kind === 'voice-model' || d.kind === 'voice-engine'), // a chosen model: modelState, at Save
    call: panelCall,
    onDone: () => void native?.refreshStatus(),
    compact: true,
    dataKey: 'dl-voice-card',
  });
  const $test = h('button', { type: 'button' }, 'Test');
  const $download = h('button', { type: 'button' }, 'Download now');
  const $save = h('button', { class: 'primary', type: 'submit' }, next ? 'Save and continue' : 'Save');
  const radio = (val, title, text, disabled = false) =>
    h('label', { class: `choice${disabled ? ' off' : ''}` }, h('input', { type: 'radio', name: 'voice-mode', value: val, checked: mode === val, disabled, onchange: () => ((mode = val), sync()) }), h('span', {}, h('b', {}, title), h('span', { class: 'muted small' }, text)));
  const $silence = next ? null : silenceRow(h); // the first run asks only what it needs
  const sync = () => {
    if ($silence) $silence.hidden = mode === 'off';
    const onServers = mode === 'servers';
    $fields.hidden = !onServers;
    servers.setEnabled(onServers);
    if (native) native.el.hidden = mode !== 'native';
    panel.el.hidden = mode !== 'browser';
    $download.hidden = mode !== 'browser';
    $test.hidden = mode === 'off';
  };
  $download.addEventListener('click', () =>
    busy($download, async () => {
      say($m, 'Downloading the models into this browser…');
      try {
        await panel.download();
        say($m, 'Downloaded. Save to use them.', 'ok');
      } catch (err) {
        say($m, `Couldn’t load the models: ${err.message}`, 'err');
      }
    }),
  );
  $test.addEventListener('click', () =>
    busy($test, async () => {
      if (mode === 'browser') {
        say($m, 'Testing in this browser: it says a line, then hears it back…');
        try {
          await panel.test();
          say($m, 'Both work in this browser.', 'ok');
        } catch (err) {
          say($m, `The test failed: ${err.message}`, 'err');
        }
        return;
      }
      if (mode === 'servers') {
        const bad = servers.validate();
        if (bad) {
          say($m, bad.message, 'err');
          bad.el.focus();
          return;
        }
      }
      say($m, 'Testing: the TTS says a line, the ASR hears it back…');
      $result.replaceChildren();
      try {
        const r = await api('/api/one/voice/test', body());
        const line = (what, c) => (c ? h('p', {}, h('span', { class: `pill ${c.ok ? 'ok' : ''}` }, c.ok ? 'OK' : 'Failed'), ` ${what}: `, c.ok ? `${c.ms} ms${c.text !== undefined ? ` · heard “${c.text}”` : ''}${c.note ? ` (${c.note})` : ''}` : c.error) : null);
        $result.replaceChildren(...[line('Text-to-speech', r.tts), line('Speech-to-text', r.asr)].filter(Boolean));
        say($m, r.ok ? 'Both answered.' : mode === 'native' ? 'Native voice test failed: install the voice engine first or check logs.' : 'Something didn’t answer: check the address.', r.ok ? 'ok' : 'err');
        if (mode === 'native') void native?.refreshStatus();
      } catch (err) {
        say($m, err.message, 'err');
      }
    }),
  );
  sync();
  const $card = h(
    'form',
    {
      class: 'card',
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        if (mode === 'servers') {
          const bad = servers.validate();
          if (bad) {
            say($m, bad.message, 'err');
            bad.el.focus();
            return;
          }
        }
        busy($save, async () => {
          try {
            const r = await api('/api/one/voice', body());
            await reload();
            if (r.restart) return restartNotice($m);
            // Setup, voice in this browser: the models download and warm up now (web/one/setup.js voiceWarmCard), so
            // the chat never opens on cold ones.
            if (warm && mode === 'browser') return warm();
            if (next) return next();
            // A new address saved is a service now: the picker shows it. Then the page (the header, the nav's hint), then the result.
            servers.saved();
            render();
            say($m, savedText(r), 'ok');
          } catch (err) {
            say($m, err.message, 'err');
          }
        });
      },
    },
    h('h2', {}, 'Voice'),
    h('p', { class: 'muted small' }, nativeAvail ? 'Talk to the assistant and hear it answer. By default, Kriya Native runs speech models in a lightweight background service on this computer (0 MB RAM when idle).' : 'Talk to the assistant and hear it answer. By default the speech models run in your browser, on this computer: no voice servers to set up.'),
    $voiceDl,
    native ? radio('native', 'Native background service (recommended)', 'Speech-to-text and speech run locally in a background service on this computer (ONNX Runtime or optional audio.cpp): works across all browsers and phones, sleeps to 0 MB RAM when idle.') : null,
    native ? native.el : null,
    native && !next ? h('p', { class: 'small', 'data-voice-more': '' }, 'Its speech engine, memory and models: ', h('a', { href: '#settings/voice/how' }, 'How voice runs here'), ' · ', h('a', { href: '#settings/voice/models' }, 'Models'), '.') : null,
    radio('browser', nativeAvail ? 'In this browser' : 'In this browser (default)', 'Speech-to-text and speech run in the browser you use Kriya One in (WebGPU, or WASM without a GPU). The models download once.'),
    panel.el,
    radio('servers', 'Voice servers', 'Your speech-to-text and text-to-speech servers (Models & services), on your network or this machine (localhost works): speech-to-text over the Kriya speech protocol (POST /v1/transcribe) or an OpenAI-compatible API (POST /v1/audio/transcriptions); text-to-speech over POST /v1/tts and GET /v1/voices; GET /health.'),
    $fields,
    radio('off', 'Off', 'Type only. You can turn voice on later in the settings.'),
    $silence,
    h('div', { class: 'row' }, $download, $test, $save),
    modelState({ match: (k) => /^(voice|browser)\./.test(k), call: panelCall }),
    $result,
    $m,
  );
  return live($card, () => (servers.refresh(), native?.refreshStatus()));
}

// ---------------------------------------------------------------- the voice card's servers
// Their styles (.vpick, .uses) come with web/one/cards/services.js.

/**
 * The speech servers for "Use my servers": for each of ASR and TTS, one of the registry's services (or a new
 * address), with the TTS's Voice from GET /v1/voices and the ASR's model from GET /v1/models when it lists them.
 * value(): { asr: {id, model?} | {url, token?}, tts: {id, voice?} | {url, token?, voice?} } for POST /api/one/voice.
 */
function voiceServers() {
  let enabled = true;
  const list = (kind) => (S.services ?? []).filter((s) => s.kind === kind);
  const pick = (kind, title) => {
    const cur = S.voice[kind];
    const options = (on) => [...list(kind).map((s) => h('option', { value: s.id, selected: s.id === on }, `${s.label} · ${s.url}`)), h('option', { value: '', selected: on === '' || !list(kind).length }, 'A new address…')];
    const listed = () => JSON.stringify(list(kind).map((s) => [s.id, s.label, s.url]));
    let drawn = listed();
    const $sel = h('select', { name: `${kind}-service`, 'aria-label': `${title} server` }, options(cur?.id));
    const $url = h('input', { type: 'url', name: `${kind}-url`, autocomplete: 'off', 'data-1p-ignore': 'true', 'data-lpignore': 'true', placeholder: kind === 'asr' ? 'http://10.0.0.20:8150' : 'http://10.0.0.20:8160', 'aria-label': `${title} URL` });
    const $tok = h('input', { type: 'password', name: `${kind}-token`, autocomplete: 'new-password', 'data-1p-ignore': 'true', 'data-lpignore': 'true', placeholder: '(optional)', 'aria-label': `${title} token` });
    const $new = h('div', { class: 'grid2' }, h('label', {}, `${title} URL`, $url), h('label', {}, 'Token ', $tok));
    // TTS: the voice; ASR: the model. A dropdown when the server lists them, else a box.
    const what = kind === 'tts' ? 'Voice' : 'Model';
    const saved = kind === 'tts' ? cur?.voice ?? '' : cur?.model ?? '';
    const $drop = h('select', { name: kind === 'tts' ? 'tts-voice-pick' : 'asr-model-pick', 'aria-label': what });
    const $box = h('input', { name: kind === 'tts' ? 'tts-voice' : 'asr-model', placeholder: '(the server’s default)', value: saved, 'aria-label': what });
    const $note = h('span', { class: 'muted small' });
    const $lang = h('select', { name: `${kind}-language`, 'aria-label': `${title} language` }, ...languageOptions(cur?.languages, cur?.language ?? ''));
    const syncDisabled = () => {
      $sel.disabled = !enabled;
      $url.disabled = !enabled || $new.hidden;
      $tok.disabled = !enabled || $new.hidden;
      $drop.disabled = !enabled || $drop.hidden;
      $box.disabled = !enabled || $box.hidden;
      $lang.disabled = !enabled;
    };
    const fillLang = (langs, pickVal) => {
      const keep = pickVal !== undefined ? pickVal : $lang.value || (cur?.language ?? '');
      $lang.replaceChildren(...languageOptions(langs, keep));
      syncDisabled();
    };
    const fill = (items, def) => {
      const keep = $drop.value || saved;
      $drop.replaceChildren(h('option', { value: '' }, def ? `The server’s default (${def})` : 'The server’s default'), ...items.map((v) => h('option', { value: v.id, selected: v.id === keep }, v.label && v.label !== v.id ? `${v.id} · ${v.label.split(' · ').slice(1).join(' · ')}`.replace(/ · $/, '') : v.id)));
      $drop.hidden = !items.length;
      $box.hidden = !!items.length;
      syncDisabled();
      $note.textContent = items.length ? `${items.length} from the server` : '';
    };
    const load = async () => {
      const id = $sel.value;
      $new.hidden = !!id;
      syncDisabled();
      if (!id) {
        fill([], null);
        fillLang(null, $lang.value);
        return;
      }
      const entry = list(kind).find((s) => s.id === id);
      try {
        const r = kind === 'tts' ? await api(`/api/one/services/${id}/voices`) : await api(`/api/one/services/${id}/models`);
        fillLang(r.languages?.length ? r.languages : entry?.languages, r.language ?? entry?.language ?? '');
        if (!r.ok) return fill([], null), ($note.textContent = r.error);
        fill(kind === 'tts' ? r.voices : r.models.map((m) => ({ id: m, label: m })), kind === 'tts' ? r.default : null);
      } catch (err) {
        fill([], null);
        fillLang(entry?.languages, entry?.language ?? '');
        $note.textContent = err.message;
      }
    };
    $sel.addEventListener('change', load);
    fill([], null);
    load();
    // The services changed (Models & services): the same picker with the new list, the choice kept.
    const refresh = () => {
      if (listed() === drawn) return;
      drawn = listed();
      const keep = $sel.value;
      $sel.replaceChildren(...options(keep));
      if ($sel.value !== keep) load();
    };
    // Saved with a new address: it is one of the services now, and the one in use.
    const savedNow = () => {
      refresh();
      const id = S.voice[kind]?.id;
      if ($sel.value || !$url.value.trim() || !id || !list(kind).some((s) => s.id === id)) return;
      $sel.value = id;
      $url.value = $tok.value = '';
      load();
    };
    const validate = () => {
      if (!enabled || $new.hidden) return null;
      const u = $url.value.trim();
      if (!u) return null;
      try {
        const parsed = new URL(u);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return null;
      } catch {
        // invalid URL
      }
      return { el: $url, message: `The ${title} URL must be an http:// or https:// address.` };
    };
    const el = h('div', { class: 'vpick', 'data-pick': kind }, h('label', {}, `${title} server`, $sel), $new, h('label', {}, what, $drop, $box, $note), h('label', {}, 'Language', $lang));
    const value = () => {
      const v = !$drop.hidden ? $drop.value : $box.value.trim();
      const lang = $lang.value;
      const extra = kind === 'tts' ? { voice: v, language: lang } : { model: v, language: lang };
      if ($sel.value) return { id: $sel.value, ...extra };
      if (!$url.value.trim()) return undefined;
      return { url: $url.value.trim(), ...($tok.value ? { token: $tok.value } : {}), ...(v ? (kind === 'tts' ? { voice: v } : { model: v }) : {}), ...(lang ? { language: lang } : {}) };
    };
    return { el, value, refresh, saved: savedNow, syncDisabled, validate };
  };
  const asr = pick('asr', 'Speech-to-text (ASR)');
  const tts = pick('tts', 'Text-to-speech (TTS)');
  const setEnabled = (on) => {
    enabled = !!on;
    tts.syncDisabled();
    asr.syncDisabled();
  };
  return { el: h('div', { class: 'uses', 'data-voice-servers': '' }, tts.el, asr.el, h('p', { class: 'muted small' }, 'All your services are in Models & services, where you can add more.')), value: () => ({ asr: asr.value(), tts: tts.value() }), refresh: () => (asr.refresh(), tts.refresh()), saved: () => (asr.saved(), tts.saved()), setEnabled, validate: () => tts.validate() || asr.validate() };
}
