// SET2 Advanced › Voice › How voice runs here: a picture of the path your voice takes on this computer (you → this
// computer → the speech engine → the listening and speaking models → awake or asleep, with the memory it uses), live
// from GET /api/one/voice/native/status (the call nativePanel makes), with the engine's controls under it
// (web/onevoice.js nativePanel group 'engine'). Advanced › Voice › Models: the models, voice and language (group
// 'models'). Voice in this browser or on your own servers draws that path instead.
import { nativePanel } from '../../onevoice.js';
import { ASR_MODELS, gpuClass, TTS_MODELS } from '../../browservoicelib.js';
import { adapterProfile } from '../../gpucheck.js';
import { modelState, savedText } from '../../modelstate.js';
import { api, panelCall } from '../core.js';
import { reload, render, S } from '../state.js';
import { busy, every, h, live, msg, say, svg, visualCard } from '../ui.js';
import { runtimeCard } from '../runtimecard.js';

const ENGINE = { onnx: 'Standard engine', audiocpp: 'Graphics-card engine' };
const modelName = (list, id, fallback) => (id && id !== 'auto' ? list[id]?.label ?? id : `Automatic${fallback && list[fallback] ? ` (${list[fallback].label})` : ''}`);
const mb = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)} GB` : `${Math.round(n)} MB`);

/** The path's boxes for the voice in force: [{ id, title, lines: [..], kind }] (kind: pri | ok | off | acc | ''). */
export function voicePath(st) {
  const w = S.voice.effective;
  const nv = { ...(S.voice.native ?? {}) };
  const bv = { ...(S.voice.browser ?? {}) };
  if (w === 'native') {
    const caps = st?.caps ?? {};
    const prof = st?.profile ?? {};
    const live = st?.live ?? {};
    const backend = nv.backend && nv.backend !== 'auto' ? nv.backend : caps.recommendedBackend ?? 'onnx';
    const info = st?.engines?.[backend] ?? st?.[backend] ?? {};
    const awake = !!(live.running && (!live.backend || live.backend === backend));
    const idle = Number(nv.idleExitMin) || (prof.id === 'low' ? 2 : 10);
    // NAT-VOX3: the processor, and whether the native engine runs on it (no AVX → in-browser voice).
    const cpu = st?.cpu ?? null;
    const block = st?.block ?? null;
    const cpuLine = cpuText(cpu);
    const computer = { id: 'computer', title: 'This computer', lines: [[caps.os, caps.arch].filter(Boolean).join(' · ') || 'here', cpuLine || `${caps.ramGb ?? prof.ramGb ?? '?'} GB memory`, cpuLine ? `${caps.ramGb ?? prof.ramGb ?? '?'} GB memory` : caps.gpu?.available ? caps.gpu.name || 'graphics chip' : 'processor only'], kind: 'pri' };
    if (block)
      return [
        { id: 'you', title: 'You', lines: ['talk or type'], kind: '' },
        computer,
        { id: 'engine', title: 'In-browser voice', lines: [block.why === 'no-avx' ? 'no AVX → in-browser voice' : block.needs ? 'until a component is installed' : 'native engine crashed twice', 'runs in this window'], kind: 'acc' },
        { id: 'models', title: 'Models', lines: ['downloaded by this window', 'the first time you talk'], kind: '' },
      ];
    return [
      { id: 'you', title: 'You', lines: ['talk or type'], kind: '' },
      computer,
      { id: 'engine', title: ENGINE[backend] ?? backend, lines: [nv.backend === 'auto' || !nv.backend ? 'picked automatically' : 'chosen by you', info.installed ? 'installed' : 'downloads on first use'], kind: info.installed ? 'ok' : 'acc' },
      { id: 'models', title: 'Models', lines: [`Listening: ${modelName(ASR_MODELS, nv.asr, prof.defaultAsr)}`, `Speaking: ${modelName(TTS_MODELS, nv.tts, prof.defaultTts)}`], kind: '' },
      { id: 'state', title: awake ? `AWAKE · ${mb(live.rssMb ?? 0)}` : 'ASLEEP · 0 MB', lines: [awake ? `${String(live.ep || 'cpu').toUpperCase()} · sleeps after ${idle} min` : `wakes when you talk`], kind: awake ? 'ok' : 'off' },
    ];
  }
  if (w === 'browser')
    return [
      { id: 'you', title: 'You', lines: ['talk or type'], kind: '' },
      { id: 'computer', title: 'This browser', lines: [bv.device === 'wasm' ? 'processor' : bv.device === 'webgpu' ? 'graphics chip' : 'graphics chip when there is one'], kind: 'pri' },
      { id: 'models', title: 'Models', lines: [`Listening: ${modelName(ASR_MODELS, bv.asr)}`, `Speaking: ${modelName(TTS_MODELS, bv.tts)}`], kind: '' },
      { id: 'state', title: 'In this browser', lines: ['downloaded once, then cached'], kind: 'ok' },
    ];
  if (w === 'servers')
    return [
      { id: 'you', title: 'You', lines: ['talk or type'], kind: '' },
      { id: 'computer', title: 'Kriya', lines: ['sends your voice on'], kind: 'pri' },
      { id: 'state', title: 'Your voice servers', lines: [S.voice.asr ? 'listening: set' : 'listening: none', S.voice.tts ? 'speaking: set' : 'speaking: none'], kind: 'ok' },
    ];
  return [
    { id: 'you', title: 'You', lines: ['type only'], kind: '' },
    { id: 'state', title: 'Voice is off', lines: ['turn it on under Voice'], kind: 'off' },
  ];
}

/** "Celeron J1900 · no AVX" / "Core i5-8250U · AVX2" ('' when the processor is unknown). */
export function cpuText(cpu) {
  if (!cpu) return '';
  const name = String(cpu.name ?? '')
    .replace(/\((R|TM|tm)\)/g, '')
    .replace(/\b(Intel|AMD|CPU|Processor)\b/g, '')
    .replace(/@\s*[\d.]+\s*GHz/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const feat = cpu.avx === false ? 'no AVX' : cpu.avx2 ? 'AVX2' : cpu.avx ? 'AVX' : '';
  return [name, feat].filter(Boolean).join(' · ');
}

/** The path as an SVG: in a row on a wide card, in a column on a narrow one. Colours by class (settings.css .dg). */
export function voiceSvg(boxes, narrow = false) {
  const W = 176;
  const H = 104;
  const gap = narrow ? 28 : 34;
  const n = boxes.length;
  const vw = narrow ? W + 24 : n * W + (n - 1) * gap + 24;
  const vh = narrow ? n * H + (n - 1) * gap + 24 : H + 24;
  const at = (i) => (narrow ? { x: 12, y: 12 + i * (H + gap) } : { x: 12 + i * (W + gap), y: 12 });
  const live = boxes.at(-1)?.title.startsWith('AWAKE');
  return svg('svg', { class: 'dg dg-voice', viewBox: `0 0 ${vw} ${vh}`, role: 'img', 'aria-label': `How voice runs here: ${boxes.map((b) => b.title).join(', then ')}` },
    boxes.slice(1).map((_, i) => {
      const a = at(i);
      const b = at(i + 1);
      const d = narrow ? `M ${a.x + W / 2} ${a.y + H} L ${b.x + W / 2} ${b.y}` : `M ${a.x + W} ${a.y + H / 2} L ${b.x} ${b.y + H / 2}`;
      return svg('path', { class: `ln${live ? ' on' : ''}`, d });
    }),
    boxes.map((b, i) => {
      const p = at(i);
      return svg('g', { 'data-node': b.id },
        svg('rect', { class: `n ${b.kind}`, x: p.x, y: p.y, width: W, height: H, rx: 12 }),
        svg('text', { class: 't', x: p.x + 14, y: p.y + 28 }, b.title),
        b.lines.slice(0, 3).map((l, j) => svg('text', { class: 'm', x: p.x + 14, y: p.y + 50 + j * 18 }, l.length > 26 ? `${l.slice(0, 25)}…` : l)));
    }));
}

/** WebGPU in this window (Electron's renderer, or the browser): what the in-browser voice could use. Asked once. */
let webgpu = null;
async function webgpuLine() {
  if (webgpu !== null) return webgpu;
  try {
    const a = await globalThis.navigator?.gpu?.requestAdapter?.();
    const c = gpuClass(a ? adapterProfile(a) : null);
    webgpu = c.kind === 'none' || c.kind === 'software' ? 'not available in this window' : `${c.name} (${c.kind})`;
  } catch {
    webgpu = 'not available in this window';
  }
  return webgpu;
}

const PROVIDER = { cpu: 'processor', dml: 'DirectML (GPU)', coreml: 'CoreML (Apple GPU)', cuda: 'CUDA (NVIDIA GPU)' };
const rtfText = (r) => (r == null ? '—' : `${r}×`);
const whenText = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

/** NAT-VOX2: "This computer": the hardware, the computer test, the models 'auto' picked and why (st.hw from the status). */
export function hwFacts(hw) {
  const x = hw?.hardware;
  if (!x) return [];
  const cpu = x.cpu ?? {};
  const g = x.gpu;
  const gpuLine = g ? `${g.name}${g.unified ? ' (shares the computer’s memory)' : g.integrated ? ' (built into the processor)' : g.vramGb ? ` (${g.vramGb} GB of its own)` : ''}` : 'none found';
  const facts = [
    ['Memory', `${x.ramGb} GB${x.freeRamGb != null ? `, ${x.freeRamGb} GB free` : ''}`],
    ['Processor', `${cpu.model || 'unknown'}${cpu.threads ? ` · ${cpu.cores ? `${cpu.cores} cores, ` : ''}${cpu.threads} threads` : ''}${cpu.isa?.length ? ` · ${cpu.isa.filter((i) => /avx2|avx512$|neon|sve2?$/.test(i)).join(', ').toUpperCase()}` : cpu.isaKnown ? ' · no AVX' : ''}`],
    ['Graphics', gpuLine],
    ['Voice engine can use', (x.providers ?? ['cpu']).map((p) => PROVIDER[p] ?? p).join(', ')],
  ];
  if (webgpu) facts.push(['WebGPU (this window)', webgpu]);
  const b = hw.bench;
  const cpuB = b?.providers?.cpu;
  facts.push(['Speed test', b && cpuB?.ok
    ? `${whenText(b.at)}: ${cpuB.refRtf1} s per test second on one core, ${cpuB.gflops} GFLOP/s on ${b.threads} threads${Object.entries(b.providers).filter(([k, v]) => k !== 'cpu' && v?.ok).map(([k, v]) => ` · ${PROVIDER[k] ?? k}: ${v.refRtf} s`).join('')} · peak ${b.peakRssMb} MB, ${(b.ms / 1000).toFixed(1)} s`
    : hw.running ? 'testing…' : `not tested yet${hw.skipped ? ` (${hw.skipped})` : ''}`]);
  return facts;
}

function chosenLine(rows, id, kind) {
  const r = rows?.find((x) => x.id === id);
  if (!r) return `${kind}: ${id}`;
  return `${kind}: ${r.label} — ${Math.round(r.downloadMb)} MB download, ~${r.ramMb} MB memory${r.rtf != null ? `, ${rtfText(r.rtf)} real time on the ${PROVIDER[r.provider] ?? r.provider}` : ''}`;
}

function candidatesTable(sel) {
  const rows = [...(sel.asrRows ?? []), ...(sel.ttsRows ?? [])];
  return h('div', { class: 'vhw-table', tabindex: '0', role: 'region', 'aria-labelledby': 'vhw-cap' },
    h('table', {},
      h('caption', { id: 'vhw-cap' }, `Every model, as the rule sees it (limits: listening under 0.3× real time, speaking under 0.5×; memory voice may use: ${sel.budgetMb >= 1000 ? `${(sel.budgetMb / 1024).toFixed(1)} GB` : `${sel.budgetMb} MB`})`),
      h('thead', {}, h('tr', {}, ['Model', 'Kind', 'Download', 'Memory', 'Speed here', 'Verdict'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, rows.map((r) => h('tr', { 'data-model': r.id, class: r.verdict === 'picked' ? 'picked' : '' },
        h('th', { scope: 'row' }, r.label),
        h('td', {}, r.kind === 'asr' ? 'listening' : 'speaking'),
        h('td', {}, `${Math.round(r.downloadMb)} MB`),
        h('td', {}, `${r.ramMb} MB`),
        h('td', {}, rtfText(r.rtf)),
        h('td', {}, r.verdict))))));
}

/** The "This computer" block with "Re-test this computer". onDone(answer) gets the new status part. */
export function hwBlock(hw, onRetest, $m = msg(), ui = { testing: false }) {
  if (!hw?.selection) return null;
  const sel = hw.selection;
  const $btn = h('button', { type: 'button', name: 'voice-retest', 'aria-describedby': 'vhw-retest-note' }, hw.running ? 'Testing…' : 'Re-test this computer');
  if (hw.running) $btn.disabled = true;
  $btn.addEventListener('click', async () => {
    let next = null;
    ui.testing = true;
    await busy($btn, async () => {
      $btn.textContent = 'Testing… (up to 10 s)';
      say($m, '');
      try {
        const r = await api('/api/one/voice/native/retest', {});
        say($m, r.ok ? (r.changed ? 'Tested. The automatic models changed: they download the next time you talk.' : 'Tested. The automatic models stay the same.') : `Not tested: ${r.skipped}.`, r.ok ? 'ok' : 'err');
        next = r.hw;
      } catch (err) {
        say($m, err.message, 'err');
      } finally {
        $btn.textContent = 'Re-test this computer';
      }
    });
    ui.testing = false;
    if (next) onRetest?.(next);
  });
  const rule = sel.rule === 'measured' ? 'measured on this computer' : sel.rule === 'low-ram' ? 'low-memory rule' : 'hardware table (no test yet)';
  return h('div', { class: 'vhw', 'data-voice-hw': sel.rule },
    h('h3', {}, 'This computer'),
    h('dl', { class: 'vhw-facts' }, hwFacts(hw).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    h('h3', {}, 'Models chosen automatically'),
    h('ul', { class: 'vhw-chosen' }, h('li', {}, chosenLine(sel.asrRows, sel.asr, 'Listening')), h('li', {}, chosenLine(sel.ttsRows, sel.tts, 'Speaking'))),
    h('p', { class: 'vhw-why', 'data-voice-why': '' }, h('b', {}, 'Why: '), sel.why, h('span', { class: 'muted' }, ` (${rule})`)),
    (hw.hardware?.notes ?? []).length ? h('p', { class: 'muted small' }, hw.hardware.notes.join(' · ')) : null,
    h('details', { class: 'vhw-more' }, h('summary', {}, 'Every model and why it was or wasn’t picked'), candidatesTable(sel)),
    h('div', { class: 'row' }, $btn, h('span', { class: 'muted small', id: 'vhw-retest-note' }, 'A few seconds of work on a fixed test, in its own process; never while you are talking.')));
}

function saveRow(panel, $m) {
  const $save = h('button', { type: 'button', class: 'primary', name: 'voice-native-save' }, 'Save');
  $save.addEventListener('click', () =>
    busy($save, async () => {
      try {
        const r = await api('/api/one/voice', { mode: 'native', native: panel.value() });
        await reload();
        render();
        say($m, savedText(r), 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    }));
  return h('div', {}, h('div', { class: 'row' }, $save), modelState({ match: (k) => k.startsWith('voice.'), call: panelCall }));
}

export function voiceMapCard() {
  const $m = msg();
  const $fig = h('div', { class: 'dg-wrap', 'data-voice-map': '' });
  const $hw = h('div', { 'data-voice-hw-wrap': '' });
  const $hwMsg = msg();
  const ui = { testing: false };
  const drawHw = () => {
    // A test this page asked for is not redrawn away by the 5-s refresh; the open "every model" list stays open.
    if (ui.testing) return;
    const open = !!$hw.querySelector('details.vhw-more[open]');
    const block = st?.hw ? hwBlock(st.hw, (hw) => ((st = { ...st, hw }), drawHw()), $hwMsg, ui) : null;
    if (block && open) block.querySelector('details.vhw-more')?.setAttribute('open', '');
    $hw.replaceChildren(...(block ? [block, $hwMsg] : []));
  };
  let st = S.voice.engine ? { ...S.voice.engine, engines: S.voice.engine } : null;
  const narrow = () => $fig.getBoundingClientRect().width > 0 && $fig.getBoundingClientRect().width < 620;
  const draw = () => {
    $fig.replaceChildren(voiceSvg(voicePath(st), narrow()));
    drawHw();
    drawNeeds();
    const $why = $card?.querySelector('[data-voice-block]');
    if ($why) {
      const b = S.voice.effective === 'native' ? st?.block : null;
      $why.hidden = !b || !!b.needs;
      $why.textContent = b ? `${b.message}${st?.cpu?.name ? ` Processor: ${st.cpu.name}.` : ''}` : '';
    }
  };
  // Windows without the runtime voice needs: the card with the download, kept while it is missing.
  const $needs = h('div', {});
  const drawNeeds = () => {
    const needs = S.voice.effective === 'native' ? st?.block?.needs : null;
    if (!needs) $needs.replaceChildren();
    else if (!$needs.firstChild) $needs.replaceChildren(runtimeCard({ h, api, needs, windowVoice: S.voice.fallback, onReady: () => (void refresh(), panel?.refreshStatus()) }));
  };
  let $card = null;
  const refresh = async () => {
    if (S.voice.nativeAvailable) {
      try {
        const r = await api('/api/one/voice/native/status');
        st = { ...r, engines: r.engines ?? {} };
      } catch {
        // drawn from the last answer
      }
    }
    draw();
  };
  const native = S.voice.nativeAvailable && S.voice.effective === 'native';
  const panel = native ? nativePanel({ S, h, api, group: 'engine' }) : null;
  $card = h('section', { class: 'card voicemap-card' },
    h('h2', {}, 'How voice runs here'),
    h('p', { class: 'muted small' }, 'Where your voice goes on this computer, which speech engine turns it into text and back, and the memory it uses. It sleeps when you are quiet and frees all of it.'),
    $fig,
    // NAT-VOX3: why voice runs in the window here, in words (the picture's box says it in short).
    h('p', { class: 'note', 'data-voice-block': '', hidden: true }),
    $needs,
    $hw,
    panel ? h('h3', {}, 'Speech engine') : null,
    panel?.el,
    panel ? saveRow(panel, $m) : h('p', { class: 'note' }, S.voice.nativeAvailable ? 'Voice doesn’t run in the background on this computer now. To use the speech engine here, pick “Native background service” under Voice.' : 'This Kriya runs voice in your browser or on your own servers: choose under Voice.'),
    $m);
  draw();
  void refresh();
  void webgpuLine().then(() => drawHw());
  every($card, 5000, refresh);
  if ('ResizeObserver' in window) new ResizeObserver(() => draw()).observe($fig);
  return live($card, () => (refresh(), panel?.refreshStatus()));
}

export function voiceModelsCard() {
  const $m = msg();
  const native = S.voice.nativeAvailable && S.voice.effective === 'native';
  const panel = native ? nativePanel({ S, h, api, group: 'models' }) : null;
  return live(h('section', { class: 'card voicemodels-card' },
    h('h2', {}, 'Voice models'),
    h('p', { class: 'muted small' }, 'The listening model turns your speech into text, the speaking model reads the answer out. Bigger models are more accurate and use more memory.'),
    panel?.el,
    panel ? saveRow(panel, $m) : h('p', { class: 'note' }, 'Voice runs in this browser or on your own servers: its models are chosen under Voice.'),
    $m), () => panel?.refreshStatus());
}
