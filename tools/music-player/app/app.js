// Music player app. State (shared with the assistant):
//   { tracks: [{path, title, artist}], index, playing, volume, loop, seek: {to, id}, status: {position, duration, playing, blocked, ...} }
// The assistant changes playing/index/volume/seek; this page applies them and reports `status` back.
const $ = (id) => document.getElementById(id);
const audio = $('audio');
let S = {};
let loadedPath = null;
let lastSeekId = null;
let ctx = null, analyser = null, freq = null, wave = null;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

const fmt = (s) => (isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');
const pad2 = (n) => String(n).padStart(2, '0');
// A root-relative URL of the agent's (/files?…) goes under this page's canvas token (UPA.url: it runs on its own origin).
const src = (p) => (/^(https?:|blob:|data:)/.test(p) ? p : /^\/(files\?|public\/)/.test(p) ? (UPA.url ? UPA.url(p) : p) : UPA.fileUrl(p));
const track = () => S.tracks?.[S.index ?? 0];

function report(extra = {}) {
  const status = { position: Math.round(audio.currentTime), duration: Math.round(audio.duration || 0), playing: !audio.paused, blocked: !$('tap').hidden, at: new Date().toISOString(), ...extra };
  UPA.setState({ status }).catch(() => {});
}
const setShared = (patch) => UPA.setState(patch).catch(() => {});

// The analyser taps the <audio> element once; the element keeps playing on its own until the context runs.
function ensureViz() {
  if (analyser) return void (ctx.state !== 'running' && ctx.resume().catch(() => {}));
  try {
    ctx = ctx || new AudioContext();
    if (ctx.state !== 'running') return ctx.resume().then(() => ctx.state === 'running' && ensureViz()).catch(() => {});
    const srcNode = ctx.createMediaElementSource(audio);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.78;
    analyser.maxDecibels = -20;
    freq = new Uint8Array(analyser.frequencyBinCount);
    wave = new Uint8Array(analyser.fftSize);
    srcNode.connect(analyser);
    analyser.connect(ctx.destination);
  } catch (e) {
    console.warn('visualizer off', e);
  }
}
addEventListener('pointerdown', ensureViz, { capture: true });
addEventListener('keydown', ensureViz, { capture: true });

async function tryPlay() {
  try {
    await audio.play();
    $('tap').hidden = true;
    ensureViz();
  } catch (e) {
    // Report only the change to blocked: each report echoes back through onState and would retry play() in a loop.
    if (e.name === 'NotAllowedError') { const was = !$('tap').hidden; $('tap').hidden = false; if (!was) report({ blocked: true }); }
    else if (e.name !== 'AbortError') console.warn(e);
  }
  renderState();
}

let listKey = '';
function render() {
  const t = track(), n = S.tracks?.length ?? 0, idx = S.index ?? 0;
  $('title').textContent = t?.title ?? 'No track';
  $('artist').textContent = t?.artist ?? '';
  $('counter').textContent = `${pad2(n ? idx + 1 : 0)}/${pad2(n)}`;
  $('qcount').textContent = `${n} TRACK${n === 1 ? '' : 'S'}`;
  $('loop').classList.toggle('on', !!S.loop);
  $('loop').setAttribute('aria-pressed', String(!!S.loop));
  setVolUi(Math.round((S.volume ?? 0.8) * 100));
  const key = JSON.stringify((S.tracks ?? []).map((x) => [x.title, x.artist]));
  if (key !== listKey) {
    listKey = key;
    $('list').innerHTML = '';
    (S.tracks ?? []).forEach((tr, i) => {
      const li = document.createElement('li');
      li.tabIndex = 0;
      li.innerHTML = '<span class="n"></span><span><span class="tt"></span><span class="ar"></span></span><span class="eq"><i></i><i></i><i></i></span>';
      li.querySelector('.n').textContent = pad2(i + 1);
      li.querySelector('.tt').textContent = tr.title;
      li.querySelector('.ar').textContent = tr.artist || 'Local file';
      li.onclick = () => setShared({ index: i, playing: true });
      li.onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), li.click());
      $('list').append(li);
    });
  }
  [...$('list').children].forEach((li, i) => li.classList.toggle('cur', i === idx));
}

function setVolUi(v) {
  if (document.activeElement !== $('vol')) $('vol').value = v;
  $('vol').style.setProperty('--v', `${$('vol').value}%`);
  const vol = $('vol').closest('.vol');
  vol.classList.toggle('mute', +$('vol').value === 0);
  vol.classList.toggle('lo', +$('vol').value > 0 && +$('vol').value < 50);
}

function renderState() {
  const playing = !audio.paused, blocked = !$('tap').hidden;
  $('play').classList.toggle('playing', playing);
  document.body.classList.toggle('playing', playing);
  const st = $('state');
  st.className = `chip state${blocked ? ' blocked' : playing ? ' playing' : ''}`;
  $('stateText').textContent = blocked ? 'TAP TO START' : playing ? 'PLAYING' : audio.src ? 'PAUSED' : 'IDLE';
}

// Local controls write to the shared state so the assistant sees them.
$('play').onclick = () => { ensureViz(); setShared({ playing: audio.paused }); if (audio.paused) tryPlay(); };
$('tap').onclick = () => { ensureViz(); tryPlay(); };
$('next').onclick = () => setShared({ index: ((S.index ?? 0) + 1) % (S.tracks?.length || 1), playing: true });
$('prev').onclick = () => {
  if (audio.currentTime > 3) audio.currentTime = 0;
  else setShared({ index: ((S.index ?? 0) - 1 + (S.tracks?.length || 1)) % (S.tracks?.length || 1), playing: true });
};
$('loop').onclick = () => setShared({ loop: !S.loop });
$('vol').oninput = (e) => { audio.volume = e.target.value / 100; setVolUi(e.target.value); };
$('vol').onchange = (e) => setShared({ volume: e.target.value / 100 });
addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.target.closest?.('input, button, li, [role=slider]')) return;
  e.preventDefault();
  $('play').click();
});

// Seek bar: the track's waveform (decoded once per track), drag or click to seek.
const seekCv = $('seek'), sg = seekCv.getContext('2d');
let dragging = false, dragFrac = 0, peaks = null, peaksFor = null;
const peakCache = new Map();
const fracAt = (e) => { const r = seekCv.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
seekCv.addEventListener('pointerdown', (e) => { dragging = true; dragFrac = fracAt(e); seekCv.setPointerCapture(e.pointerId); });
seekCv.addEventListener('pointermove', (e) => dragging && (dragFrac = fracAt(e)));
const endDrag = (e) => {
  if (!dragging) return;
  dragging = false;
  if (e.type === 'pointerup' && audio.duration) audio.currentTime = fracAt(e) * audio.duration;
};
seekCv.addEventListener('pointerup', endDrag);
seekCv.addEventListener('pointercancel', endDrag);
seekCv.addEventListener('keydown', (e) => {
  const d = { ArrowRight: 5, ArrowLeft: -5, PageUp: 30, PageDown: -30 }[e.key];
  if (d == null || !audio.duration) return;
  e.preventDefault();
  audio.currentTime = Math.max(0, Math.min(audio.duration - 0.1, audio.currentTime + d));
});

async function loadWaveform(url) {
  peaks = peakCache.get(url) || null;
  peaksFor = url;
  if (peaks) return;
  try {
    await new Promise((r) => (audio.readyState >= 1 ? r() : audio.addEventListener('loadedmetadata', r, { once: true })));
    if (peaksFor !== url || !(audio.duration < 1800)) return;
    const buf = await (await fetch(url)).arrayBuffer();
    const decoded = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(buf);
    const ch = decoded.getChannelData(0), N = 600, step = Math.max(1, Math.floor(ch.length / N)), out = new Float32Array(N);
    let max = 0;
    for (let i = 0; i < N; i++) {
      let s = 0;
      for (let j = i * step, end = Math.min(ch.length, j + step); j < end; j += 4) s = Math.max(s, Math.abs(ch[j]));
      out[i] = s;
      max = Math.max(max, s);
    }
    for (let i = 0; i < N; i++) out[i] = max ? out[i] / max : 0;
    peakCache.set(url, out);
    if (peaksFor === url) peaks = out;
  } catch (e) {
    console.warn('waveform unavailable', e);
  }
}

function drawSeek() {
  const dpr = devicePixelRatio || 1, w = seekCv.clientWidth * dpr, h = seekCv.clientHeight * dpr;
  if (seekCv.width !== w || seekCv.height !== h) { seekCv.width = w; seekCv.height = h; }
  sg.clearRect(0, 0, w, h);
  const frac = dragging ? dragFrac : audio.duration ? audio.currentTime / audio.duration : 0;
  const px = frac * w, mid = h / 2;
  if (peaks) {
    const bw = Math.max(2, 3 * dpr), gap = Math.max(1, dpr), n = Math.floor(w / (bw + gap));
    for (let i = 0; i < n; i++) {
      const v = peaks[Math.floor((i / n) * peaks.length)], x = i * (bw + gap), bh = Math.max(dpr, v * (h * 0.92));
      sg.fillStyle = x < px ? '#b6ff3b' : 'rgba(150, 175, 195, .28)';
      sg.fillRect(x, mid - bh / 2, bw, bh);
    }
  } else {
    sg.fillStyle = 'rgba(150, 175, 195, .18)';
    sg.fillRect(0, mid - dpr, w, 2 * dpr);
    const gr = sg.createLinearGradient(0, 0, px, 0);
    gr.addColorStop(0, 'rgba(34, 230, 255, .2)');
    gr.addColorStop(1, '#b6ff3b');
    sg.fillStyle = gr;
    sg.fillRect(0, mid - 2 * dpr, px, 4 * dpr);
  }
  sg.fillStyle = '#fff';
  sg.fillRect(Math.min(w - 2 * dpr, px), 0, 2 * dpr, h);
  sg.fillStyle = 'rgba(182, 255, 59, .25)';
  sg.fillRect(Math.min(w - 2 * dpr, px) - 3 * dpr, 0, 8 * dpr, h);
}

audio.addEventListener('play', () => { ensureViz(); renderState(); report(); });
audio.addEventListener('pause', () => { renderState(); report(); });
audio.addEventListener('loadedmetadata', () => {
  $('dur').textContent = fmt(audio.duration);
  seekCv.setAttribute('aria-valuemax', String(Math.round(audio.duration || 0)));
});
audio.addEventListener('seeked', () => report());
audio.addEventListener('timeupdate', () => {
  $('pos').textContent = fmt(audio.currentTime);
  $('clock').textContent = fmt(audio.currentTime);
  seekCv.setAttribute('aria-valuenow', String(Math.round(audio.currentTime)));
});
audio.addEventListener('ended', () => {
  const n = S.tracks?.length || 1, i = S.index ?? 0;
  if (i + 1 < n) setShared({ index: i + 1, playing: true });
  else if (S.loop) { loadedPath = null; setShared({ index: 0, playing: true, seek: { to: 0, id: Date.now() } }); }
  else { setShared({ playing: false }); report({ ended: true }); }
});
setInterval(() => !audio.paused && report(), 5000);

// Beat tracking on the bass band: onsets drive the glow pulse; autocorrelating the onset envelope gives a BPM estimate.
const ENV = 512, CONF = 2.2, env = new Float32Array(ENV);
let envI = 0, envN = 0, bpmConf = 0, prevBass = 0, fluxAvg = 0, dtAvg = 16.7, lastT = 0, lastBeat = 0, lastEst = 0, bpmShown = 0, pulse = 0;
function resetBpm() { env.fill(0); envI = envN = 0; bpmShown = 0; $('bpm').textContent = '---'; }
function onBass(bass, now) {
  if (lastT) dtAvg = dtAvg * 0.98 + Math.min(100, now - lastT) * 0.02;
  lastT = now;
  const flux = Math.max(0, bass - prevBass);
  prevBass = bass;
  env[envI] = flux;
  envI = (envI + 1) % ENV;
  envN = Math.min(ENV, envN + 1);
  fluxAvg = fluxAvg * 0.95 + flux * 0.05;
  if (flux > Math.max(0.02, fluxAvg * 2.5) && now - lastBeat > 250) { lastBeat = now; pulse = 1; beatStep(); }
  if (envN === ENV && now - lastEst > 1000) { lastEst = now; estimateBpm(); }
}
const beatEls = [...$('beats').children];
let beatN = 0;
function beatStep() { beatN = (beatN + 1) % 4; beatEls.forEach((el, i) => el.classList.toggle('on', i === beatN)); }
// Band levels for the rail meters (0..1).
const meters = [['mLow', 20, 250], ['mMid', 250, 4000], ['mHigh', 4000, 16000]].map(([id, a, b]) => [$(id), a, b]);
function drawMeters(live, binHz) {
  for (const [el, a, b] of meters) {
    let v = 0;
    if (live) {
      const i0 = Math.max(1, Math.floor(a / binHz)), i1 = Math.min(freq.length, Math.ceil(b / binHz));
      for (let k = i0; k < i1; k++) v += freq[k];
      v /= (i1 - i0) * 255;
    }
    el.style.setProperty('--l', v.toFixed(3));
  }
}

function estimateBpm() {
  const at = (k) => env[(envI - 1 - k + ENV * 2) % ENV];
  const minLag = Math.max(2, Math.floor(60000 / 180 / dtAvg)), maxLag = Math.ceil(60000 / 80 / dtAvg), r = [];
  let best = -1, bestLag = 0;
  for (let l = minLag - 1; l <= maxLag + 1; l++) {
    let sum = 0;
    for (let k = 0; k + l < envN; k++) sum += at(k) * at(k + l);
    r[l] = sum / (envN - l);
    if (l >= minLag && l <= maxLag && r[l] > best) { best = r[l]; bestLag = l; }
  }
  let mean = 0;
  for (let l = minLag; l <= maxLag; l++) mean += r[l] / (maxLag - minLag + 1);
  bpmConf = best / mean;
  if (!(best > 0) || bpmConf < CONF) return void (bpmShown = 0, ($('bpm').textContent = '---'));
  const y0 = r[bestLag - 1], y1 = r[bestLag], y2 = r[bestLag + 1], d = y0 - 2 * y1 + y2;
  const lag = bestLag + (d ? (0.5 * (y0 - y2)) / d : 0), bpm = 60000 / (lag * dtAvg);
  bpmShown = bpmShown && Math.abs(bpm - bpmShown) / bpmShown < 0.08 ? bpmShown * 0.7 + bpm * 0.3 : bpm;
  $('bpm').textContent = String(Math.round(bpmShown)).padStart(3, '0');
}

// Visualiser: mirrored log-spaced spectrum on a horizon, oscilloscope line, bass glow.
const cv = $('viz'), g = cv.getContext('2d');
let W = 0, H = 0, barGrad = null, reflGrad = null, levels = new Float32Array(0), caps = new Float32Array(0), lastDraw = 0;
// The bars live between the HUD (title, readouts) and the horizon so they never cover the text.
let TOP = 0, BASE = 0;
function resize() {
  const dpr = devicePixelRatio || 1, r = cv.getBoundingClientRect();
  W = cv.width = Math.max(1, cv.clientWidth * dpr);
  H = cv.height = Math.max(1, cv.clientHeight * dpr);
  const hudBottom = Math.max(...[...document.querySelectorAll('.now, .readouts')].map((el) => el.getBoundingClientRect().bottom)) - r.top;
  BASE = H * (H / dpr < 520 ? 0.8 : 0.74);
  TOP = Math.min(BASE * 0.6, Math.max(0, (hudBottom + 16) * dpr));
  const base = BASE;
  barGrad = g.createLinearGradient(0, base, 0, TOP);
  barGrad.addColorStop(0, '#22e6ff');
  barGrad.addColorStop(0.55, '#b6ff3b');
  barGrad.addColorStop(1, '#ff2bd6');
  reflGrad = g.createLinearGradient(0, base, 0, H);
  reflGrad.addColorStop(0, 'rgba(34, 230, 255, .35)');
  reflGrad.addColorStop(1, 'rgba(34, 230, 255, 0)');
}
const ro = new ResizeObserver(resize);
ro.observe(cv);
document.querySelectorAll('.now, .readouts').forEach((el) => ro.observe(el));

function draw(ts) {
  requestAnimationFrame(draw);
  const reduce = reduceMotion.matches, live = analyser && !audio.paused;
  let bass = 0;
  if (live) {
    analyser.getByteFrequencyData(freq);
    for (let k = 1; k < 6; k++) bass += freq[k];
    bass /= 5 * 255;
    onBass(bass, ts);
  }
  if (reduce && ts - lastDraw < 200) return;
  lastDraw = ts;
  drawSeek();
  if (!W) resize();
  const dpr = devicePixelRatio || 1, base = BASE;
  const n = Math.max(24, Math.min(128, Math.floor(W / (14 * dpr))));
  if (levels.length !== n) { levels = new Float32Array(n); caps = new Float32Array(n); }
  if (live) analyser.getByteTimeDomainData(wave);

  // log-spaced bands from ~30 Hz to ~16 kHz
  const binHz = ctx ? ctx.sampleRate / 2 / (freq?.length || 1024) : 21.5, lo = 30, hi = 16000;
  drawMeters(live, binHz);
  for (let i = 0; i < n; i++) {
    let v = 0;
    if (live) {
      const a = Math.floor((lo * Math.pow(hi / lo, i / n)) / binHz), b = Math.max(a + 1, Math.floor((lo * Math.pow(hi / lo, (i + 1) / n)) / binHz));
      for (let k = a; k < b && k < freq.length; k++) v = Math.max(v, freq[k]);
      v = Math.pow(v / 255, 1.6);
    } else if (!audio.paused) v = 0.08 + 0.05 * Math.sin(ts / 300 + i * 0.4);
    levels[i] = reduce ? v : Math.max(v, levels[i] * 0.86);
    caps[i] = Math.max(levels[i], caps[i] - 0.006);
  }
  pulse = reduce ? 0 : pulse * 0.9;
  document.documentElement.style.setProperty('--pulse', pulse.toFixed(3));

  g.clearRect(0, 0, W, H);
  // bass glow behind everything
  const glow = g.createRadialGradient(W / 2, base, 0, W / 2, base, Math.max(W, H) * (0.45 + bass * 0.25));
  glow.addColorStop(0, `rgba(182, 255, 59, ${0.05 + bass * 0.22 + pulse * 0.08})`);
  glow.addColorStop(0.5, `rgba(255, 43, 214, ${0.03 + bass * 0.08})`);
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);

  // horizon line
  g.fillStyle = 'rgba(34, 230, 255, .5)';
  g.fillRect(0, base, W, dpr);

  const slot = W / n, bw = Math.max(2 * dpr, slot * 0.62), maxH = base - TOP;
  g.fillStyle = barGrad;
  for (let i = 0; i < n; i++) {
    const x = i * slot + (slot - bw) / 2, bh = levels[i] * maxH;
    g.fillRect(x, base - bh, bw, bh);
  }
  g.fillStyle = '#e8fff6';
  for (let i = 0; i < n; i++) g.fillRect(i * slot + (slot - bw) / 2, base - caps[i] * maxH - 4 * dpr, bw, 2 * dpr);
  g.fillStyle = reflGrad;
  for (let i = 0; i < n; i++) {
    const x = i * slot + (slot - bw) / 2, bh = Math.min(H - base, levels[i] * (H - base) * 0.9);
    g.fillRect(x, base + 2 * dpr, bw, bh);
  }

  // oscilloscope
  const oy = TOP + (base - TOP) * 0.32, amp = (base - TOP) * 0.28;
  g.lineJoin = 'round';
  for (const [color, lw] of [['rgba(255, 43, 214, .25)', 6 * dpr], ['#ff6ae6', 1.6 * dpr]]) {
    g.strokeStyle = color;
    g.lineWidth = lw;
    g.beginPath();
    const pts = 256;
    for (let i = 0; i <= pts; i++) {
      const x = (i / pts) * W;
      const s = live ? (wave[Math.floor((i / pts) * (wave.length - 1))] - 128) / 128 : 0;
      i ? g.lineTo(x, oy + s * amp) : g.moveTo(x, oy + s * amp);
    }
    g.stroke();
  }
}
requestAnimationFrame(draw);
renderState();

// Registered last: the bridge may call this synchronously if the item state is already loaded.
UPA.onState(async (state) => {
  S = state || {};
  render();
  const t = track();
  if (!t) return;
  audio.volume = S.volume ?? 0.8;
  if (t.path !== loadedPath) {
    loadedPath = t.path;
    audio.src = src(t.path);
    audio.load();
    resetBpm();
    loadWaveform(audio.src);
  }
  if (S.seek && S.seek.id !== lastSeekId) {
    lastSeekId = S.seek.id;
    const go = () => (audio.currentTime = S.seek.to);
    audio.readyState >= 1 ? go() : audio.addEventListener('loadedmetadata', go, { once: true });
  }
  if (S.playing && audio.paused) tryPlay();
  else if (!S.playing && !audio.paused) audio.pause();
});
