// Kriya One's "In this browser" voice choices, for the /setup Voice step and Settings → Voice (web/one.js): four
// speech-to-text (lightest first) and three speech cards (what each is, its download, the memory it takes, "Recommended for this
// computer"), what this computer has (its GPU, and the RAM the user says), the device, turn-taking, Download now with
// a progress bar, and a Test that speaks a line here and hears it back here.

import * as bv from './browservoice.js';
import { ASR_CHOICES, ASR_MODELS, asrOffered, BASE_ASR, betterAsr, calibrateMicDb, dtypeKey, fitsHere, gpuTier, MIC_DB_MAX, MIC_DB_MIN, PARADEE_VOICES, recommend, recommendAsr, slowAsr, TTS_MODELS, WHISPER_LANGUAGES } from './browservoicelib.js';
import { meter, micMinDb, setMicMinDb } from './miclevel.js';
import { tabs } from './kit/kit.js';
import { patch } from './kit/live.js';
import { panelCall } from './one/core.js';

const TIERS = [
  ['light', 'Light'],
  ['standard', 'Standard'],
  ['high', 'High'],
];
const TEST_LINE = 'Hello from Kriya One. Your meeting with Acme Bakes is at ten thirty.';
const gb = (mb) => (mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`);

/** Point web/browservoice.js at the saved "In this browser" settings (/api/one/state), e.g. to warm them up. */
export function configureBrowserVoice(S) {
  bv.configure({ engine: 'browser', browser: { ...(S.voice.browser ?? {}) }, keywords: (S.vocab ?? []).map((t) => t.term), revisions: S.voice.revisions ?? {}, upstream: S.voice.upstream ?? {}, mirror: S.voice.mirror?.on !== false });
}

let probed = null;
const probeOnce = () => (probed ??= bv.probe());

function savedRam() {
  try {
    return Number(localStorage.getItem('kriya-one.ram-gb')) || null;
  } catch {
    return null;
  }
}

/**
 * The browser choices as a block of the Voice card. S: /api/one/state; h: web/one/ui.js's element helper. value() → the
 * {asr, tts, ttsVoice, device, language, autoStop, handsFree} to save.
 */
// The tab of "In this browser" that was open last (kept while the page lives, nowhere else).
let lastTab = 'asr';

/**
 * "In this browser": the models and how the voice listens. In the settings it is four tabs (Speech-to-text | Speech |
 * Listening | Advanced; web/kit tabs); `flat: true` (the first run) shows the same fields one under the other. The
 * fields, their names and value() are the same either way.
 */
export function browserPanel({ S, h, flat = false }) {
  const cur = { ...(S.voice.browser ?? {}) };
  let ram = savedRam();
  let pvStatus = { ...(S.voice.mirror?.paradeeVoices ?? {}) };
  const pvBusy = new Set();
  let pvMsg = '';
  let pvMsgKind = '';
  const pvReady = (id) => id === 'heart' || !!pvStatus[id]?.ready;
  const mbText = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const $root = h('div', { class: `bv${flat ? '' : ' bv-tabs'}` });
  const $pan = Object.fromEntries(['asr', 'tts', 'listen', 'adv'].map((id) => [id, h('div', { class: 'bv-pane', 'data-pane': id })]));
  const $tabs = flat ? null : tabs({ label: 'Voice in this browser', name: 'bv', selected: /\/mic-level$/.test(location.hash) ? 'listen' : lastTab, onChange: (id) => (lastTab = id), tabs: [
    { id: 'asr', label: 'Speech-to-text', icon: 'mic', panel: $pan.asr },
    { id: 'tts', label: 'Speech', icon: 'volume-2', panel: $pan.tts },
    { id: 'listen', label: 'Listening', icon: 'sliders-horizontal', panel: $pan.listen },
    { id: 'adv', label: 'Advanced', icon: 'settings', panel: $pan.adv },
  ] });
  if ($tabs) $root.append($tabs);
  // A deep link to the mic level (#settings/voice/mic-level) while the card is on the page: its tab, in view.
  // (It removes itself once this panel has left the page.)
  if ($tabs) addEventListener('hashchange', function onHash() {
    if (!$root.isConnected) return removeEventListener('hashchange', onHash);
    if (/\/mic-level$/.test(location.hash)) ($tabs.select('listen'), micBox.el.scrollIntoView({ block: 'center' }));
  });
  const $hw = h('p', { class: 'small muted' }, 'Looking at this computer…');
  const $bar = h('div', { class: 'qbar', hidden: true }, h('i', { style: 'width:0%' }));
  const $prog = h('p', { class: 'small muted' });
  const $res = h('div', { class: 'small' });
  let hw = { gpu: null, deviceMemory: navigator.deviceMemory ?? null, device: 'wasm', gflops: null, sustained: null, mac: false, probed: false, checking: false };
  // The GPU tier (0.4.10, G1: browservoicelib gpuTier): from the adapter, the quick self-test, the sustained check
  // (once per GPU and browser, run from here) and the RAM the user says, so it follows the RAM picker at once.
  const tierNow = () => gpuTier({ gpu: hw.gpu, gflops: hw.gflops, sustained: hw.sustained, ramGb: ram, deviceMemory: hw.deviceMemory, measured: bv.measuredSpeeds(), failed: bv.failedAsr() });
  // Speech-to-text's "Recommended for this computer" (0.4.8; 0.4.9 V5; 0.4.10 the tier): Parakeet 110M on a PC whose
  // GPU is mid or strong, else Moonshine base; Fluid Speech Mini on a Mac with Apple silicon, Whisper for another
  // language (the tier and the RAM pick which).
  const asrRec = () => recommendAsr({ gpu: hw.gpu, gflops: hw.gflops, sustained: hw.sustained, tier: tierNow(), language: cur.language ?? 'en', ramGb: ram, deviceMemory: hw.deviceMemory, measured: bv.measuredSpeeds(), mac: hw.mac, failed: bv.failedAsr() });

  const deviceFor = () => (cur.device === 'auto' ? hw.device : cur.device);
  const sizeOf = (m) => m.mb[dtypeKey(m, deviceFor(), hw.gpu?.f16 !== false)] ?? m.mb.wasm ?? m.mb.webgpu;
  const memOf = (m) => {
    const r = m.ramMb ?? {};
    const v = r[dtypeKey(m, deviceFor(), hw.gpu?.f16 !== false)] ?? r[deviceFor()];
    return v ? `≈ ${gb(v)} memory while loaded` : `≈ ${gb(sizeOf(m) * 1.6)} memory while loaded`;
  };
  const mirrored = (id) => {
    const x = S.voice.mirror?.models?.[id];
    return x && x.files && x.have === x.files ? 'on this server' : x?.have ? `on this server in part (${x.have}/${x.files})` : '';
  };

  const cards = (kind, table, key) => {
    const rec = recommend({ gpu: hw.gpu, deviceMemory: hw.deviceMemory, ramGb: ram }).tier;
    const recId = kind === 'asr' ? asrRec().id : null;
    const isRec = (id, tier) => (kind === 'asr' ? id === recId : tier === rec);
    // Speech-to-text: the English choices lightest first (ASR_CHOICES), the Whispers under "More models".
    // An opt-in model (Rumble-2-Flash) has a card only where it can run (asrOffered: JSPI, the GPU tier at its minTier), or
    // where it is the one chosen (another browser chose it: the card says what hears here instead).
    const offered = (id) => asrOffered(id, { tier: tierNow() }) || cur[key] === id;
    const byTier = kind === 'asr'
      ? ASR_CHOICES.filter(([id]) => offered(id)).map(([id, label]) => [null, label, [id, table[id]]])
      : [
          ...Object.entries(table).filter(([, m]) => m.featured && !m.tier).map((e) => [null, 'Instant · offline', e]),
          ...TIERS.map(([tier, tierLabel]) => [tier, tierLabel, Object.entries(table).find(([, m]) => m.tier === tier)]).filter((x) => x[2]),
        ];
    const extra = kind === 'asr' ? Object.entries(table).filter(([id]) => !ASR_CHOICES.some(([c]) => c === id)) : Object.entries(table).filter(([, m]) => !m.tier && !m.featured);
    const card = ([id, m], tierLabel, tier) => {
      const notHere = kind === 'asr' && m.optIn && !asrOffered(id, { tier: tierNow() });
      const gpuOnly = (m.needsGpu && deviceFor() !== 'webgpu') || notHere;
      const instead = gpuOnly && kind === 'asr' && m.fallback ? ASR_MODELS[m.fallback]?.label : null;
      return h(
        'label',
        { class: `choice vcard${gpuOnly ? ' warn' : ''}`, 'data-model': id, 'data-key': `${kind}-${id}` },
        h('input', { type: 'radio', name: `bv-${kind}`, value: id, checked: cur[key] === id, onchange: () => ((cur[key] = id), id === 'paradee' && !pvReady(cur.ttsVoice) && (cur.ttsVoice = 'heart'), draw()) }),
        h(
          'span',
          {},
          h('span', { class: 'vtier' }, tierLabel ?? 'Other', isRec(id, tier) ? h('span', { class: 'pill ok rec' }, 'Recommended for this computer') : null),
          h('b', {}, m.label),
          h('span', { class: 'muted small' }, m.note),
          h('span', { class: 'small' }, m.bundled ? `Built in · works offline now · ${memOf(m)}` : `${gb(sizeOf(m))} download · ${memOf(m)}`),
          h('span', { class: 'small muted' }, m.languages === 'many' ? 'Many languages (Hindi, Kannada, Tamil… less accurate than English)' : m.languageNote ?? 'English only'),
          gpuOnly ? h('span', { class: 'small warn-text' }, notHere ? `Needs WebGPU and a strong GPU in Chrome or Edge: in this browser, ${instead} hears instead` : instead ? `Needs WebGPU: without it, ${instead} hears instead` : 'Needs WebGPU to be usable: very slow on WASM') : null,
          // 0.4.10: a heavy model on graphics that can't carry it (still the user's choice): say so on its card.
          !gpuOnly && m.heavy && hw.probed && !fitsHere(tierNow(), { minTier: 'strong' }).ok ? h('span', { class: 'small warn-text', 'data-key': `${kind}-${id}-heavy` }, `Heavy for ${tierNow().name}: other pages may stutter while it runs`) : null,
          kind === 'asr' && m.optIn ? h('span', { class: 'small muted' }, 'Only when you choose it: never picked automatically') : null,
          m.licence ? h('span', { class: 'small muted' }, `Licence: ${m.licence}`) : null,
          mirrored(id) ? h('span', { class: 'small muted' }, `✓ ${mirrored(id)}`) : null,
        ),
      );
    };
    // Speech-to-text's first card: Automatic, the model recommended for each browser (the default for a new install).
    const auto = kind === 'asr'
      ? h(
          'label',
          { class: 'choice vcard vauto', 'data-model': 'auto', 'data-key': 'asr-auto' },
          h('input', { type: 'radio', name: 'bv-asr', value: 'auto', checked: (cur.asr ?? 'auto') === 'auto', onchange: () => ((cur.asr = 'auto'), draw()) }),
          h('span', {}, h('span', { class: 'vtier' }, 'Automatic'), h('b', {}, `The best for each browser: here ${ASR_MODELS[recId]?.label ?? recId}`), h('span', { class: 'muted small' }, `${asrRec().why.replace(/^./, (c) => c.toUpperCase())}. Another computer or phone on your network gets the one that suits it.`)),
        )
      : null;
    return h(
      'div',
      { class: 'vgroup' },
      auto,
      h('div', { class: 'vcards' }, byTier.map(([tier, tl, e]) => card(e, tl, tier))),
      extra.length ? h('details', { open: extra.some(([id]) => id === cur[key]) || undefined }, h('summary', { class: 'small' }, 'More models'), h('div', { class: 'vcards' }, extra.map((e) => card(e, null, null)))) : null,
    );
  };

  function draw() {
    const asrM = ASR_MODELS[cur.asr] ?? ASR_MODELS[asrRec().id] ?? ASR_MODELS['moonshine-base'];
    // A model chosen before 0.4.8 (or by hand) when a better one runs here: say so, with a one-click switch.
    const better = betterAsr(cur.asr ?? 'auto', asrRec());
    const $better = better
      ? h('p', { class: 'msg', 'data-key': 'asr-better', role: 'status' }, `A better speech-to-text model is available for this computer: ${ASR_MODELS[better.id].label} (${better.why}). `, h('button', { type: 'button', class: 'small-btn', name: 'asr-use-better', onclick: () => ((cur.asr = 'auto'), draw()) }, 'Use the recommended model'))
      : null;
    // A heavy model that ran slowly here, or stalled (its real takes): one line, with the switch to Moonshine base.
    const asrHere = (cur.asr ?? 'auto') === 'auto' ? asrRec().id : cur.asr;
    const slow = slowAsr(asrHere, bv.measuredSpeeds(), bv.stalledAsr());
    const $slow = slow && !better ? h('p', { class: 'msg', 'data-key': 'asr-slow', role: 'status' }, `${slow.text}. `, h('button', { type: 'button', class: 'small-btn', name: 'asr-use-base', onclick: () => ((cur.asr = slow.id), draw()) }, `Use ${ASR_MODELS[slow.id]?.label ?? slow.id}`)) : null;
    const ttsM = TTS_MODELS[cur.tts] ?? Object.values(TTS_MODELS)[0];
    const $ram = h(
      'select',
      { 'aria-label': 'This computer’s RAM', onchange: (e) => ((ram = Number(e.target.value) || null), saveRam(ram), draw()) },
      [['', 'Not sure'], ['4', '4 GB'], ['8', '8 GB'], ['16', '16 GB'], ['32', '32 GB'], ['64', '64 GB or more']].map(([v, l]) => h('option', { value: v, selected: String(ram ?? '') === v || undefined }, l)),
    );
    const $device = h(
      'select',
      { 'aria-label': 'Where the models run', onchange: (e) => ((cur.device = e.target.value), draw()) },
      [['auto', `Automatic (${hw.device === 'webgpu' ? 'WebGPU here' : 'WASM here'})`], ['webgpu', 'WebGPU (the GPU)'], ['wasm', 'WASM (the CPU)']].map(([v, l]) => h('option', { value: v, selected: cur.device === v || undefined }, l)),
    );
    async function downloadParadeeVoice(id) {
      if (pvBusy.has(id) || pvReady(id)) return;
      const keepId = cur.ttsVoice && pvReady(cur.ttsVoice) ? cur.ttsVoice : 'heart';
      const keepLabel = PARADEE_VOICES[keepId]?.label ?? 'Heart';
      const targetLabel = PARADEE_VOICES[id]?.label ?? id;
      pvBusy.add(id);
      pvMsg = `Downloading ${targetLabel}…`;
      pvMsgKind = '';
      draw();
      try {
        const r = await panelCall('/api/one/voice/paradee/download', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ voice: id }),
        });
        const data = await r.json().catch(() => ({}));
        if (data?.paradeeVoices) pvStatus = { ...pvStatus, ...data.paradeeVoices };
        if (!r.ok || !data?.ok) {
          cur.ttsVoice = keepId;
          pvMsg = `${targetLabel}: ${data?.error || 'not available to download right now.'} Keeping ${keepLabel}.`;
          pvMsgKind = 'warn-text';
        } else {
          cur.ttsVoice = id;
          pvMsg = `${targetLabel} is ready and selected.`;
          pvMsgKind = '';
        }
      } catch {
        cur.ttsVoice = keepId;
        pvMsg = `${targetLabel}: could not reach Kriya to download this voice. Keeping ${keepLabel}.`;
        pvMsgKind = 'warn-text';
      } finally {
        pvBusy.delete(id);
        draw();
      }
    }

    const activeParadee = cur.ttsVoice && pvReady(cur.ttsVoice) ? cur.ttsVoice : 'heart';
    const $paradeeVoices = cur.tts === 'paradee'
      ? h(
          'fieldset',
          { class: 'pv-voices', 'data-key': 'bv-paradee-voices' },
          h('legend', {}, 'Paradee voices (Heart is built in; others download from Kriya One’s release)'),
          ...Object.values(PARADEE_VOICES).map((v) => {
            const ready = pvReady(v.id);
            const busy = pvBusy.has(v.id);
            const sz = pvStatus[v.id]?.bytes ?? v.downloadBytes;
            if (ready) {
              return h(
                'div',
                { class: 'pv-row', 'data-paradee-voice': v.id, 'data-ready': 'true' },
                h(
                  'label',
                  {},
                  h('input', { type: 'radio', name: 'bv-paradee-voice', value: v.id, checked: activeParadee === v.id, onchange: () => ((cur.ttsVoice = v.id), (pvMsg = ''), draw()) }),
                  h('span', {}, v.label),
                ),
                h('span', { class: 'pv-meta' }, h('span', { class: 'pill ok' }, v.bundled ? 'Ready · built in' : 'Ready')),
              );
            }
            return h(
              'div',
              { class: 'pv-row pv-locked', 'data-paradee-voice': v.id, 'data-ready': 'false' },
              h('span', { class: 'pv-name' }, v.label),
              h(
                'span',
                { class: 'pv-meta' },
                h('span', { class: 'small muted' }, `${mbText(sz)} download`),
                h('button', { type: 'button', class: 'small-btn', name: `paradee-dl-${v.id}`, disabled: busy || undefined, onclick: () => void downloadParadeeVoice(v.id) }, busy ? 'Downloading…' : `Download (${mbText(sz)})`),
              ),
            );
          }),
          pvMsg ? h('p', { class: `small ${pvMsgKind || 'muted'}`, 'data-key': 'paradee-dl-msg', role: 'status' }, pvMsg) : null,
          cur.language && cur.language !== 'en' ? h('p', { class: 'small muted', 'data-key': 'paradee-lang-note' }, 'Paradee speaks English only. Your selected language keeps its current voice.') : null,
        )
      : null;

    const voices = Object.entries(ttsM.voices ?? {});
    const $voice = h(
      'select',
      { 'aria-label': 'Voice', onchange: (e) => (cur.ttsVoice = e.target.value) },
      voices.map(([v, l], i) => h('option', { value: v, selected: cur.ttsVoice ? cur.ttsVoice === v : i === 0 }, l)),
    );
    const $lang = h('select', { 'aria-label': 'Language', onchange: (e) => ((cur.language = e.target.value), draw()) }, Object.entries(WHISPER_LANGUAGES).map(([v, l]) => h('option', { value: v, selected: cur.language === v || undefined }, l)));
    const check = (k, label, sub) => h('label', { class: 'choice' }, h('input', { type: 'checkbox', checked: !!cur[k], onchange: (e) => (cur[k] = e.target.checked) }), h('span', {}, h('b', {}, label), h('span', { class: 'muted small' }, sub)));
    // "This computer: integrated Intel graphics — light models only" (0.4.10, G1), on the Speech-to-text tab (and first
    // in the setup's Voice step); why not higher, and Check again, under Advanced.
    const t = tierNow();
    const $tier = h(
      'p',
      { class: 'small bv-gpu', 'data-key': 'bv-gpu-tier', 'data-tier': hw.probed ? t.tier : '', role: 'status' },
      hw.probed ? [h('b', {}, 'This computer: '), t.line.replace(/^This computer: /, '')] : 'Looking at this computer’s graphics…',
      hw.checking ? h('span', { class: 'muted' }, ' · checking the graphics under load (a few seconds)…') : null,
    );
    const $why = hw.probed && t.reasons.length && t.tier !== 'strong'
      ? h('p', { class: 'small muted', 'data-key': 'bv-gpu-why' }, `Why: ${t.reasons.join('; ')}. `, hw.gpu && hw.device === 'webgpu' ? h('button', { type: 'button', class: 'small-btn', name: 'gpu-check-again', disabled: hw.checking || undefined, onclick: () => checkGpu(true) }, 'Check again') : null)
      : hw.probed && hw.gpu && hw.device === 'webgpu' ? h('p', { class: 'small muted', 'data-key': 'bv-gpu-why' }, h('button', { type: 'button', class: 'small-btn', name: 'gpu-check-again', disabled: hw.checking || undefined, onclick: () => checkGpu(true) }, 'Check again')) : null;
    const note = h('p', { class: 'small muted' }, 'The models download once, from Kriya One’s own copy when it has one (else from Hugging Face), and stay in this browser. Nothing you say leaves this computer.');
    const part = {
      top: [h('p', { class: 'small', 'data-key': 'bv-computer' }, h('b', {}, 'This computer')), $hw, $why, h('label', { 'data-key': 'bv-ram' }, 'Its memory (RAM)', $ram)],
      asr: [$tier, $better, $slow, cards('asr', ASR_MODELS, 'asr'), asrM.kind === 'whisper' || (cur.asr ?? 'auto') === 'auto' ? h('label', { 'data-key': 'bv-lang' }, 'Language you speak', $lang) : null],
      tts: [cards('tts', TTS_MODELS, 'tts'), cur.tts === 'paradee' ? $paradeeVoices : voices.length > 1 ? h('label', { 'data-key': 'bv-voice' }, 'Voice', $voice) : null],
      device: [h('label', { 'data-key': 'bv-device' }, 'Where the models run', $device)],
      listen: [
        check('autoStop', 'Hands-free: send automatically when I stop talking', 'a short pause sends what you said automatically, no second press'),
        check('handsFree', 'Listen for my voice', 'hands-free: no button at all, talk any time (each browser can turn it off in the voice menu)'),
        micBox.el,
      ],
    };
    // In place (web/kit/live.js): a model picked, the RAM or the device changed keeps the focus where it is.
    if (flat) return patch($root, [...part.top, h('h3', {}, 'Speech-to-text'), ...part.asr, h('h3', {}, 'Speech'), ...part.tts, ...part.device, ...part.listen, note]);
    patch($pan.asr, part.asr);
    patch($pan.tts, part.tts);
    patch($pan.listen, part.listen);
    patch($pan.adv, [...part.top, ...part.device, note]);
  }

  const micBox = micLevelBox(h);

  function saveRam(v) {
    try {
      if (v) localStorage.setItem('kriya-one.ram-gb', String(v));
      else localStorage.removeItem('kriya-one.ram-gb');
    } catch {}
  }

  // The GPU check: the quick self-test (a fraction of a second, once per GPU and browser), then the sustained check
  // (~3.5 s of load with the page's frames timed, also once per GPU and browser; force: Check again).
  async function checkGpu(force = false) {
    if (hw.device !== 'webgpu' || hw.checking) return;
    hw.checking = true;
    draw();
    try {
      if (!force) {
        const quick = await bv.gpuTierHere();
        hw.gflops = quick.gflops;
        hw.sustained = quick.sustained;
        say();
        draw();
      }
      const full = await bv.gpuTierHere({ sustained: true, force });
      hw.gflops = full.gflops;
      hw.sustained = full.sustained;
    } catch {}
    hw.checking = false;
    say();
    draw();
  }
  let say = () => {};
  probeOnce().then(async (p) => {
    hw = { ...hw, ...p, gflops: null, sustained: null, probed: true };
    const g = p.gpu;
    say = () =>
      ($hw.textContent = `${g ? (p.device === 'webgpu' ? `WebGPU on ${g.vendor || 'a GPU'} ${g.architecture}${g.f16 ? ' (fp16)' : ''}${hw.gflops ? ` · GPU self-test ${hw.gflops.toLocaleString('en')} GFLOP/s` : ''}${hw.sustained?.gflops ? ` · ${hw.sustained.gflops.toLocaleString('en')} sustained` : ''}` : `WebGPU is software-only (${g.architecture}): WASM`) : 'No WebGPU in this browser: WASM (slower)'} · the browser says ${p.deviceMemory ? `${p.deviceMemory >= 8 ? `${p.deviceMemory} GB or more` : `${p.deviceMemory} GB`}` : 'nothing about its'} memory`);
    say();
    draw();
    await checkGpu();
  });
  draw();

  // ---- Download now, and Test ----
  const configure = () => bv.configure({ engine: 'browser', browser: { ...cur }, keywords: (S.vocab ?? []).map((t) => t.term), revisions: S.voice.revisions ?? {}, upstream: S.voice.upstream ?? {}, mirror: S.voice.mirror?.on !== false });
  const sizes = {};
  bv.onLoad((d) => {
    if (d.total) sizes[d.file] = { loaded: d.loaded ?? 0, total: d.total };
    if (d.done && sizes[d.file]) sizes[d.file].loaded = sizes[d.file].total;
    const all = Object.values(sizes);
    const t = all.reduce((a, x) => a + x.total, 0);
    const l = all.reduce((a, x) => a + x.loaded, 0);
    if (!t) return;
    $bar.hidden = false;
    $bar.firstChild.style.width = `${Math.round((100 * l) / t)}%`;
    $prog.textContent = `Downloading ${d.what === 'asr' ? 'speech-to-text' : d.what === 'tts' ? 'speech' : 'the VAD'}: ${gb(l / 1e6)} of ${gb(t / 1e6)}`;
  });
  async function download() {
    configure();
    await bv.engine({ device: cur.device });
    const t0 = performance.now();
    const a = await bv.load('asr', cur.asr);
    const t = await bv.load('tts', cur.tts);
    await bv.load('vad');
    $prog.textContent = `Ready in ${((performance.now() - t0) / 1000).toFixed(1)} s: speech-to-text on ${a.device.toUpperCase()}, speech on ${t.device.toUpperCase()}. Next time they load from this browser’s cache.`;
    return { a, t };
  }
  async function test() {
    await download();
    $res.replaceChildren(h('p', { class: 'muted' }, 'Speaking a line, then hearing it back…'));
    const t0 = performance.now();
    const { blob } = await bv.ttsPart(TEST_LINE, 0);
    const ttsMs = performance.now() - t0;
    const url = URL.createObjectURL(blob);
    new Audio(url).play().catch(() => {});
    const audio = await bv.decode16k(blob);
    const secs = audio.length / 16000;
    const r = await bv.hear(audio);
    const fixed = await bv.fix(r.text);
    $res.replaceChildren(
      h('p', {}, h('span', { class: 'pill ok' }, 'OK'), ` Speech: ${secs.toFixed(1)} s of audio in ${(ttsMs / 1000).toFixed(2)} s`),
      h('p', {}, h('span', { class: 'pill ok' }, 'OK'), ` Speech-to-text: ${(r.ms / 1000).toFixed(2)} s for ${secs.toFixed(1)} s (${(r.ms / 1000 / secs).toFixed(2)}× real time) on ${r.device.toUpperCase()} · heard “${fixed}”`),
    );
    return { ttsMs, secs, asrMs: r.ms, text: fixed, device: r.device };
  }

  return { el: h('div', { class: 'bvwrap' }, $root, $bar, $prog, $res), value: () => ({ ...cur }), download, test };
}

// ---------------------------------------------------------------- V2 Native background voice service panel

const AUDIOCPP_ASR_OPTIONS = [
  ['auto', 'Automatic (Cohere Transcribe 2.0 Nano)'],
  ['cohere-transcribe-2-nano', 'Cohere Transcribe 2.0 Nano (544 MB Q8_0, 14 languages)'],
  ['moonshine-tiny', 'Moonshine Streaming Tiny (60 MB Q8_0)'],
  ['parakeet-ultra', 'Parakeet TDT 0.6B v3 (916 MB Q8_0)'],
];

const AUDIOCPP_TTS_OPTIONS = [
  ['auto', 'Automatic (Supertonic 3 F16)'],
  ['supertonic-3', 'Supertonic 3 (313 MB F16, Metal/Vulkan)'],
  ['zonos3-mini', 'ZONOS3-Mini (Native GGML, streaming)'],
  ['kokoro', 'Kokoro-82M (190 MB Q8_0)'],
];

/**
 * V2 Native background voice service settings block for Setup step 4 and Settings -> Voice.
 * Manages backend selection (ONNX Runtime default vs audio.cpp GGML optional), engine install/uninstall/unload,
 * live RSS/EP/RAM profile status, and model selection (unlocking Rumble-2-Flash on >=14 GB native hosts without JSPI).
 * SET2 `group`: one part of it per Settings subsection, without forking it ('engine': its state, the actions and the
 * engine's automatic choices; 'models': the models, voice and language; 'listening': turn-taking). null (the setup):
 * everything, as before. value() is always the whole configuration (what the other parts show is kept as saved).
 */
export function nativePanel({ S, h, api, group = null }) {
  const cur = {
    backend: 'auto',
    ep: 'auto',
    idleExitMin: 0,
    asr: 'auto',
    tts: 'supertonic-3',
    ttsVoice: '',
    language: 'en',
    autoStop: false,
    handsFree: false,
    ...(S.voice.native ?? {}),
  };
  let eng = S.voice.engine ?? null;
  let busyOp = false;

  const $root = h('div', { class: 'nvwrap', 'data-native-voice': '' });
  const $msg = h('p', { class: 'msg', role: 'status' });
  const setMsg = (text, kind = '') => {
    $msg.className = kind ? `msg ${kind}` : 'msg';
    $msg.textContent = text;
  };

  let autoTimer = null;

  async function refreshStatus() {
    try {
      const r = await api('/api/one/voice/native/status');
      eng = { ...(r.engines ?? {}), live: r.live, profile: r.profile, caps: r.caps, autoSetup: r.autoSetup ?? null, cpu: r.cpu ?? null, block: r.block ?? null };
      draw();
      if (autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
      }
      if ((r.autoSetup?.state === 'installing' || r.autoSetup?.state === 'testing') && $root.isConnected) {
        autoTimer = setTimeout(() => void refreshStatus(), 2500);
      }
    } catch {}
  }

  async function runAction(fn, label) {
    if (busyOp) return;
    busyOp = true;
    setMsg(label);
    draw();
    try {
      await fn();
    } catch (err) {
      setMsg(err.message || String(err), 'err');
    } finally {
      busyOp = false;
      draw();
    }
  }

  const backendLabel = (id) => (id === 'audiocpp' ? 'audio.cpp' : 'ONNX Runtime');

  function draw() {
    const profile = eng?.profile ?? { id: 'std', ramGb: 16, defaultAsr: 'parakeet-110m', defaultTts: 'supertonic-3' };
    const caps = eng?.caps ?? {
      os: '',
      arch: '',
      ramGb: profile.ramGb,
      ramProfile: profile.id,
      gpu: { available: false, kind: 'none', name: 'CPU' },
      recommendedBackend: 'onnx',
      reason: `${profile.ramGb} GB RAM`,
    };
    const onnxInfo = eng?.onnx ?? { installed: false, supported: true, bytes: 0, version: 'v1.31.1' };
    const acppInfo = eng?.audiocpp ?? { installed: false, supported: false, bytes: 0, version: 'v0.9.8', reason: '' };
    const live = eng?.live ?? { running: false, pid: null, rssMb: 0, ep: 'auto', ramProfile: profile.id, loaded: [] };
    const effectiveBackend = cur.backend === 'auto' ? caps.recommendedBackend : cur.backend;
    const activeInfo = effectiveBackend === 'audiocpp' ? acppInfo : onnxInfo;
    const isHighRam = (profile.ramGb ?? 0) >= 14;

    const autoLine =
      cur.backend === 'auto'
        ? `Auto → ${backendLabel(caps.recommendedBackend)} (${caps.reason})`
        : `Manual override: ${backendLabel(cur.backend)} (auto would pick ${backendLabel(caps.recommendedBackend)} — ${caps.reason})`;

    const statusBits = [];
    if (activeInfo.installed) {
      statusBits.push(`${backendLabel(effectiveBackend)} installed (${gb(activeInfo.bytes / 1e6)})`);
      if (live.running && live.backend === effectiveBackend) {
        statusBits.push(`Running · ${String(live.ep || 'cpu').toUpperCase()} · ${live.rssMb} MB RSS`);
        if (live.loaded?.length) statusBits.push(`Loaded: ${live.loaded.join(', ')}`);
      } else {
        statusBits.push('Asleep (0 MB RAM — wakes automatically)');
      }
    } else {
      statusBits.push(`${backendLabel(effectiveBackend)} downloaded on demand into ~/Kriya/engine/`);
    }
    statusBits.push(`Profile: ${profile.id} (${profile.ramGb} GB RAM)`);

    const $backend = h(
      'select',
      {
        name: 'native-backend',
        'aria-label': 'Native voice engine backend',
        onchange: (e) => ((cur.backend = e.target.value), draw()),
      },
      [
        h('option', { value: 'auto', selected: cur.backend === 'auto' }, `Auto (recommended — picks ${backendLabel(caps.recommendedBackend)} here)`),
        h('option', { value: 'onnx', selected: cur.backend === 'onnx' }, `ONNX Runtime ${onnxInfo.version} (2A — reuses all 12 pinned ONNX models)`),
        h(
          'option',
          { value: 'audiocpp', selected: cur.backend === 'audiocpp', disabled: !acppInfo.supported && !acppInfo.installed ? true : undefined },
          `audio.cpp ${acppInfo.version} (2B — ${acppInfo.supported ? `${acppInfo.hwBackend || 'GPU'}/CPU GGML, ZONOS3 & Cohere 2.0 Nano` : 'no prebuilt for this arch'})`,
        ),
      ],
    );

    const $ep = h(
      'select',
      { name: 'native-ep', 'aria-label': 'Hardware acceleration', onchange: (e) => ((cur.ep = e.target.value), draw()) },
      [
        ['auto', 'Automatic (CoreML / DirectML / Metal / Vulkan, CPU fallback)'],
        ['cpu', 'CPU only (lowest VRAM / safe fallback)'],
      ].map(([v, l]) => h('option', { value: v, selected: cur.ep === v }, l)),
    );

    const $idle = h(
      'select',
      { name: 'native-idle', 'aria-label': 'Idle auto-exit timeout', onchange: (e) => ((cur.idleExitMin = Number(e.target.value) || 0), draw()) },
      [
        [0, `Automatic (${profile.id === 'low' ? '2 min' : '10 min'} → 0 MB RAM)`],
        [2, '2 minutes (low-RAM)'],
        [5, '5 minutes'],
        [10, '10 minutes'],
        [30, '30 minutes'],
      ].map(([v, l]) => h('option', { value: String(v), selected: Number(cur.idleExitMin || 0) === v }, l)),
    );

    // ASR options: under auto->audiocpp offer audio.cpp models + ONNX-only models (routed seamlessly via ONNX).
    const onnxAsrOpts = Object.entries(ASR_MODELS)
      .filter(([id]) => id !== 'rumble-2-flash' || isHighRam || cur.asr === 'rumble-2-flash')
      .map(([id, m]) => [
        id,
        `${m.label} (${gb(m.mb.wasm ?? m.mb.webgpu)})${id === 'rumble-2-flash' ? ' · native (no JSPI needed)' : ''}`,
      ]);
    const asrOpts =
      effectiveBackend === 'audiocpp'
        ? cur.backend === 'auto'
          ? [
              ...AUDIOCPP_ASR_OPTIONS,
              ...onnxAsrOpts.filter(([id]) => !AUDIOCPP_ASR_OPTIONS.some(([a]) => a === id)).map(([id, l]) => [id, `${l} · ONNX`]),
            ]
          : AUDIOCPP_ASR_OPTIONS
        : [['auto', `Automatic (${ASR_MODELS[profile.defaultAsr]?.label ?? profile.defaultAsr})`], ...onnxAsrOpts];
    const $asr = h(
      'select',
      { name: 'native-asr', 'aria-label': 'Native speech-to-text model', onchange: (e) => ((cur.asr = e.target.value), draw()) },
      asrOpts.map(([v, l]) => h('option', { value: v, selected: cur.asr === v }, l)),
    );

    const onnxTtsOpts = Object.entries(TTS_MODELS).map(([id, m]) => [
      id,
      `${m.label} (${gb(m.mb.wasm ?? m.mb.webgpu)})${m.kind === 'zonos' ? ' · browser WebGPU passthrough' : ''}`,
    ]);
    const ttsOpts =
      effectiveBackend === 'audiocpp'
        ? cur.backend === 'auto'
          ? [
              ...AUDIOCPP_TTS_OPTIONS,
              ...onnxTtsOpts.filter(([id]) => !AUDIOCPP_TTS_OPTIONS.some(([a]) => a === id)).map(([id, l]) => [id, `${l} · ONNX`]),
            ]
          : AUDIOCPP_TTS_OPTIONS
        : [['auto', `Automatic (${TTS_MODELS[profile.defaultTts]?.label ?? profile.defaultTts})`], ...onnxTtsOpts];
    const $tts = h(
      'select',
      { name: 'native-tts', 'aria-label': 'Native speech model', onchange: (e) => ((cur.tts = e.target.value), (cur.ttsVoice = ''), draw()) },
      ttsOpts.map(([v, l]) => h('option', { value: v, selected: cur.tts === v }, l)),
    );

    const resolvedTts = cur.tts === 'auto' ? profile.defaultTts : cur.tts;
    const voices = Object.entries(TTS_MODELS[resolvedTts]?.voices ?? {});
    const $voice = voices.length
      ? h(
          'select',
          { name: 'native-voice', 'aria-label': 'Native TTS voice', onchange: (e) => (cur.ttsVoice = e.target.value) },
          [h('option', { value: '', selected: !cur.ttsVoice }, 'Default voice'), ...voices.map(([v, l]) => h('option', { value: v, selected: cur.ttsVoice === v }, l))],
        )
      : null;

    const $lang = h(
      'select',
      { name: 'native-lang', 'aria-label': 'Language', onchange: (e) => ((cur.language = e.target.value), draw()) },
      Object.entries(WHISPER_LANGUAGES).map(([v, l]) => h('option', { value: v, selected: cur.language === v }, l)),
    );

    const $installBtn = h(
      'button',
      {
        type: 'button',
        class: 'small-btn',
        name: 'native-engine-install',
        // NAT-VOX3: no download of an engine this computer won't run (no AVX, or it crashed twice).
        disabled: busyOp || !!eng?.block || (!activeInfo.supported && !activeInfo.installed) || undefined,
        ...(eng?.block ? { title: eng.block.message } : {}),
        onclick: () =>
          runAction(async () => {
            const r = await api('/api/one/voice/engine/install', { backend: cur.backend === 'auto' ? 'auto' : effectiveBackend });
            eng = { ...(r.engines ?? {}), live: r.live, profile, caps: r.caps ?? caps };
            setMsg(`Installed ${backendLabel(effectiveBackend)} (${gb((r.result?.bytes ?? 0) / 1e6)}).`, 'ok');
          }, `Downloading & verifying ${backendLabel(effectiveBackend)} engine…`),
      },
      activeInfo.installed ? `Reinstall ${backendLabel(effectiveBackend)}` : `Install ${backendLabel(effectiveBackend)}`,
    );

    const $uninstallBtn = activeInfo.installed
      ? h(
          'button',
          {
            type: 'button',
            class: 'small-btn',
            name: 'native-engine-uninstall',
            disabled: busyOp || undefined,
            onclick: () =>
              runAction(async () => {
                const r = await api('/api/one/voice/engine/uninstall', { backend: effectiveBackend });
                eng = { ...(r.engines ?? {}), live: r.live, profile, caps: r.caps ?? caps };
                setMsg(`Uninstalled ${backendLabel(effectiveBackend)} engine.`, 'ok');
              }, 'Removing native voice engine…'),
          },
          'Uninstall',
        )
      : null;

    const $unloadBtn =
      live.running && live.backend === effectiveBackend
        ? h(
            'button',
            {
              type: 'button',
              class: 'small-btn',
              name: 'native-engine-unload',
              disabled: busyOp || undefined,
              onclick: () =>
                runAction(async () => {
                  const r = await api('/api/one/voice/unload', { backend: effectiveBackend });
                  eng = { ...(eng ?? {}), live: r.live, profile, caps: r.caps ?? caps };
                  setMsg(`Unloaded models (${r.rssMb} MB RSS).`, 'ok');
                }, 'Unloading models…'),
            },
            'Unload models',
          )
        : null;

    const check = (k, label, sub) =>
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', checked: !!cur[k], onchange: (e) => (cur[k] = e.target.checked) }), h('span', {}, h('b', {}, label), h('span', { class: 'muted small' }, sub)));

    const autoSetup = eng?.autoSetup ?? null;
    const autoSetupBadge =
      autoSetup && autoSetup.state && autoSetup.state !== 'idle'
        ? h(
            'p',
            { class: 'small', 'data-key': 'nv-autosetup', 'data-autosetup-state': autoSetup.state, role: 'status' },
            h(
              'span',
              { class: `pill ${autoSetup.state === 'ready' || autoSetup.state === 'browser' ? 'ok' : autoSetup.state === 'error' ? 'down' : ''}` },
              autoSetup.state === 'browser'
                ? 'Auto-setup: in-browser voice'
                : autoSetup.state === 'installing'
                ? 'Auto-setup: installing…'
                : autoSetup.state === 'testing'
                  ? 'Auto-setup: checking…'
                  : autoSetup.state === 'ready'
                    ? 'Auto-setup: ready'
                    : 'Auto-setup: attention needed',
            ),
            autoSetup.note ? ` ${autoSetup.note}` : '',
          )
        : null;

    const $status = [
      h('p', { class: 'small', 'data-key': 'nv-auto-line', role: 'status' }, h('b', {}, autoLine)),
      autoSetupBadge,
      h(
        'p',
        { class: 'small', 'data-key': 'nv-status', role: 'status' },
        h('span', { class: `pill ${activeInfo.installed ? 'ok' : ''}` }, activeInfo.installed ? (live.running ? 'Running' : 'Ready') : 'Not installed'),
        ` ${statusBits.join(' · ')}`,
      ),
      h('div', { class: 'row', 'data-key': 'nv-actions' }, $installBtn, $unloadBtn, $uninstallBtn),
    ];
    // SET2: the engine's automatic choices, folded in Settings ("Automatic care": Kriya picks them; change only if needed).
    const autoFold = (...kids) =>
      h('details', { class: 'auto-care', 'data-auto-care': '', 'data-adv': '', 'data-key': 'nv-auto-care' }, h('summary', {}, h('b', {}, 'Automatic care'), h('span', { class: 'muted small' }, ' · speech engine, acceleration and sleep: Kriya picks them for this computer')), h('div', { class: 'auto-care-body' }, ...kids));
    const $engineGrid = h('div', { class: 'grid2', 'data-key': 'nv-engine-grid' }, h('label', {}, 'Engine backend', $backend), h('label', {}, 'Acceleration', $ep));
    const $modelsGrid = h('div', { class: 'grid2', 'data-key': 'nv-models-grid' }, h('label', {}, 'Speech-to-text model', $asr), h('label', {}, 'Speech (TTS) model', $tts));
    const $autoStop = check('autoStop', 'Hands-free: send automatically when I stop talking', 'ends a take automatically after you pause');
    const $handsFree = check('handsFree', 'Listen for my voice', 'hands-free wake without pressing the mic button');
    patch(
      $root,
      group === 'engine'
        ? [...$status, autoFold($engineGrid, h('div', { class: 'grid2', 'data-key': 'nv-idle-grid' }, h('label', {}, 'Idle auto-exit', $idle))), $msg]
        : group === 'models'
          ? [$modelsGrid, h('div', { class: 'grid2', 'data-key': 'nv-extra-grid' }, $voice ? h('label', {}, 'Voice', $voice) : null, h('label', {}, 'Language', $lang)), $msg]
          : group === 'listening'
            ? [$handsFree, h('details', { class: 'auto-care', 'data-auto-care': '', 'data-adv': '', 'data-key': 'nv-auto-listen' }, h('summary', {}, h('b', {}, 'Automatic care'), h('span', { class: 'muted small' }, ' · when a turn ends')), h('div', { class: 'auto-care-body' }, $autoStop)), $msg]
            : [
                ...$status,
                $engineGrid,
                $modelsGrid,
                h('div', { class: 'grid2', 'data-key': 'nv-extra-grid' }, $voice ? h('label', {}, 'Voice', $voice) : null, h('label', {}, 'Language', $lang), h('label', {}, 'Idle auto-exit', $idle)),
                $autoStop,
                $handsFree,
                $msg,
              ],
    );
  }

  draw();
  return { el: $root, value: () => ({ ...cur }), refreshStatus, status: () => eng };
}

// ---------------------------------------------------------------- the minimum mic level (hands-free's start)

const METER_LO = MIC_DB_MIN; // the same scale as the slider, so the line sits under its thumb
const METER_HI = MIC_DB_MAX;
const pctOf = (db) => `${Math.round((100 * (Math.min(METER_HI, Math.max(METER_LO, db)) - METER_LO)) / (METER_HI - METER_LO))}%`;
const dbText = (db) => `${db < 0 ? '−' : ''}${Math.abs(Math.round(db))} dB`;
const CALIBRATE_MS = 3000;

/**
 * "Minimum mic level to start listening": a slider (off, or -69 … -20 dBFS) saved in this browser and applied at once
 * (web/miclevel.js), a live meter of the mic with the threshold as a line on it, and Calibrate (3 s of room noise →
 * the threshold a margin above it). The mic opens only when the user asks for the meter or Calibrate.
 */
export function micLevelBox(h) {
  let db = micMinDb();
  let live = null; // the meter, while it runs
  let level = null;
  let sampling = null; // Calibrate's levels
  const $range = h('input', { type: 'range', name: 'mic-min-db', min: String(MIC_DB_MIN), max: String(MIC_DB_MAX), step: '1', value: String(db ?? MIC_DB_MIN), 'aria-label': 'Minimum mic level to start listening', 'aria-describedby': 'mic-min-help' });
  const $val = h('output', { class: 'mlval', 'data-mic': 'value' });
  const $fill = h('i', { class: 'mlfill' });
  const $line = h('b', { class: 'mlline', title: 'The threshold' });
  const $bar = h('div', { class: 'mlbar', role: 'meter', 'aria-label': 'Mic level now', 'aria-valuemin': String(METER_LO), 'aria-valuemax': String(METER_HI), 'aria-valuenow': String(METER_LO) }, $fill, $line);
  const $now = h('span', { class: 'small muted', 'data-mic': 'now' }, 'Mic off');
  const $show = h('button', { type: 'button', class: 'small-btn', name: 'mic-meter' }, 'Show my mic level');
  const $cal = h('button', { type: 'button', class: 'small-btn', name: 'mic-calibrate' }, 'Calibrate');
  const $m = h('p', { class: 'msg', role: 'status' });

  const paint = () => {
    $val.textContent = db === null ? 'Off: any level' : dbText(db);
    $line.hidden = db === null;
    if (db !== null) $line.style.left = pctOf(db);
    if (level === null) {
      $fill.style.width = '0%';
      $now.textContent = live ? 'Listening…' : 'Mic off';
      $bar.classList.remove('over');
      return;
    }
    $fill.style.width = pctOf(level);
    $bar.setAttribute('aria-valuenow', String(Math.round(level)));
    const over = db === null || level >= db;
    $bar.classList.toggle('over', over);
    $now.textContent = `Now ${dbText(level)}${db === null ? '' : over ? ' · above: starts listening' : ' · below: ignored'}`;
  };
  const set = (v) => {
    db = setMicMinDb(v);
    $range.value = String(db ?? MIC_DB_MIN);
    paint();
  };
  $range.addEventListener('input', () => set(Number($range.value) <= MIC_DB_MIN ? null : Number($range.value)));

  const stop = () => {
    live?.stop();
    live = null;
    level = null;
    $show.textContent = 'Show my mic level';
    paint();
  };
  const start = async () => {
    if (live) return live;
    try {
      live = await meter((x) => {
        if (!$root.isConnected) return stop();
        level = x;
        sampling?.push(x);
        paint();
      });
      $show.textContent = 'Stop the meter';
      paint();
      return live;
    } catch (e) {
      $m.className = 'msg err';
      $m.textContent = `The mic didn’t open: ${e.message || e.name}`;
      return null;
    }
  };
  $show.addEventListener('click', () => (live ? stop() : void start()));
  $cal.addEventListener('click', async () => {
    $cal.disabled = true;
    try {
      const was = !!live;
      if (!(await start())) return;
      $m.className = 'msg';
      $m.textContent = 'Calibrating: stay quiet for 3 seconds…';
      sampling = [];
      await new Promise((r) => setTimeout(r, CALIBRATE_MS));
      const got = calibrateMicDb(sampling);
      sampling = null;
      if (!was) stop();
      if (got === null) throw new Error('no sound came from the mic');
      set(got);
      $m.className = 'msg ok';
      $m.textContent = `Set to ${dbText(got)}: a margin above this room’s noise. Saved in this browser.`;
    } catch (e) {
      sampling = null;
      $m.className = 'msg err';
      $m.textContent = `Calibrate failed: ${e.message}`;
    } finally {
      $cal.disabled = false;
    }
  });
  addEventListener('pagehide', stop);

  const $root = h(
    'div',
    { class: 'miclevel', 'data-setting': 'mic-level' },
    h('div', { class: 'row' }, h('b', {}, 'Minimum mic level to start listening'), h('span', { class: 'sp' }), $val),
    h('p', { class: 'muted small', id: 'mic-min-help' }, 'For “Listen for my voice”: a take starts only when the voice detector hears speech and the mic is louder than this for a moment, so background noise doesn’t start one. Watch the meter: set the line above the noise and below your voice. Off by default; kept in this browser and used at once.'),
    $range,
    h('div', { class: 'mlrow' }, $bar),
    h('div', { class: 'row' }, $now, h('span', { class: 'sp' }), $show, $cal),
    $m,
  );
  paint();
  return { el: $root, stop };
}
