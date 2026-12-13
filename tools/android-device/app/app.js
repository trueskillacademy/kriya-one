// Android phone canvas app: the phone's screen live (H.264 from the backend's api/video, decoded with WebCodecs onto
// a canvas; screenshots every 0.7 s where the browser has no WebCodecs), "Take control" (touches, swipes, the wheel,
// typing and Android's three buttons go to the phone), the assistant's taps as markers, the grounding dropdown, and
// the phone's sound on the speaker button (app/audio.js, the browser tool's player).
// With a phone in the item's state ({device: <phone id>, name}, device_show with device): the user's real phone through
// the phone link (docs/PHONE-LINK.md): "Your phone · <name>", its video and take-control, its agent-mode state; no
// sound and no power button.
// window.__stats(): for the tests (decoded frames, fps, the last tap's latency to the next frame).
import * as Sound from './audio.js';
import { CONFIG, DELTA, IMAGE, INFO, KEY, STATE, WireReader } from './video-wire.js';
import { imageFrames } from './snapframe.js';
import { initKeyScroll } from './keyscroll.js';

const $ = (id) => document.getElementById(id);
const canvas = $('screen'), stage = $('stage'), phone = $('phone');
const ctx2d = canvas.getContext('2d');
const V = { w: 720, h: 1280, ctl: false, dec: null, codec: null, config: null, needKey: true, frames: 0, decoded: 0, errors: 0, ts: 0, fps: 0, fpsN: 0, fpsAt: performance.now(), tapAt: 0, latency: null, latencies: [], mode: 'video', device: null, abort: null, lastFrameAt: 0 };
const PHONE = { id: null, name: null, state: null };
/** An api/ URL of the backend, for the phone when this view shows one. */
const api = (p) => (PHONE.id ? `api/${p}${p.includes('?') ? '&' : '?'}device=${encodeURIComponent(PHONE.id)}` : `api/${p}`);
window.__stats = () => ({ snaps: V.snaps ?? 0, phone: PHONE.id, phoneState: PHONE.state, mode: V.mode, frames: V.frames, decoded: V.decoded, errors: V.errors, w: V.w, h: V.h, fps: V.fps, latency: V.latency, latencies: [...V.latencies], codec: V.codec, ctl: V.ctl, device: V.device, lastFrameAt: V.lastFrameAt });

// ---------------------------------------------------------------- fit the phone to the stage
function fit() {
  const r = stage.getBoundingClientRect();
  const pad = innerWidth < 600 ? 28 : 40;
  const k = Math.min((r.width - pad) / V.w, (r.height - pad) / V.h);
  if (!(k > 0)) return;
  phone.style.width = `${Math.floor(V.w * k)}px`;
  phone.style.height = `${Math.floor(V.h * k)}px`;
}
new ResizeObserver(fit).observe(stage);
const over = (msg, power = false) => {
  $('overtext').textContent = msg ?? '';
  $('over').classList.toggle('show', !!msg);
  $('power').hidden = !power;
};
const say = (t) => { $('action').textContent = t; };

// ---------------------------------------------------------------- video
function setSize(w, h) {
  if (w === V.w && h === V.h) return;
  V.w = w; V.h = h;
  canvas.width = w; canvas.height = h;
  fit();
}
function configure(info, config) {
  try { V.dec?.close(); } catch {}
  V.codec = info.codec;
  V.config = config;
  V.needKey = true;
  V.dec = new VideoDecoder({
    output: (frame) => {
      if (frame.displayWidth !== V.w || frame.displayHeight !== V.h) setSize(frame.displayWidth, frame.displayHeight);
      ctx2d.drawImage(frame, 0, 0, V.w, V.h);
      frame.close();
      shown();
    },
    error: (e) => { V.errors++; say(`Video: ${e.message}`); V.dec = null; },
  });
  V.dec.configure({ codec: info.codec, optimizeForLatency: true, hardwareAcceleration: 'no-preference' });
}
function shown() {
  V.decoded++;
  V.lastFrameAt = performance.now();
  V.fpsN++;
  if (V.tapAt) {
    V.latency = Math.round(V.lastFrameAt - V.tapAt);
    V.latencies.push(V.latency);
    if (V.latencies.length > 20) V.latencies.shift();
    V.tapAt = 0;
  }
  if (V.lastFrameAt - V.fpsAt > 1000) {
    V.fps = Math.round((V.fpsN * 1000) / (V.lastFrameAt - V.fpsAt));
    V.fpsN = 0; V.fpsAt = V.lastFrameAt;
    $('stats').textContent = `${V.fps} fps${V.latency != null ? ` · input→next frame ${V.latency} ms` : ''}`;
  }
  if (!phoneOff()) over(null);
  const l = $('live'); l.classList.add('on');
}
/** The user's phone is offline or not usable (agent mode off, a bridge without its phone): its notice stays up. */
const phoneOff = () => !!(PHONE.id && PHONE.state && (!PHONE.state.online || !PHONE.state.agentMode));
function chunk(type, data) {
  V.frames++;
  if (!V.dec || V.dec.state !== 'configured') return;
  const key = type === KEY;
  if (V.needKey && !key) return;
  // Annex B without a description: the key frames carry the SPS/PPS in band.
  let d = data;
  if (key && V.config) { d = new Uint8Array(V.config.length + data.length); d.set(V.config); d.set(data, V.config.length); }
  try {
    V.dec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: (V.ts += 16667), data: d }));
    V.needKey = false;
    // A decoder that falls behind (a slow device) drops to the next key frame instead of lagging.
    if (V.dec.decodeQueueSize > 8) V.needKey = true;
  } catch (e) { V.errors++; V.needKey = true; }
}

const drawImage = imageFrames({ ctx: ctx2d, view: () => V, setSize, shown: () => { V.frames++; V.snaps = (V.snaps ?? 0) + 1; if (!phoneOff()) over(null); }, note: (t) => { $('sub').textContent = `${PHONE.state?.model ?? 'phone'} · ${t}`; } });
async function stream() {
  const ac = (V.abort = new AbortController());
  const wire = new WireReader();
  let info = null;
  try {
    const r = await fetch(api('video'), { signal: ac.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const rd = r.body.getReader();
    for (;;) {
      const { value, done } = await rd.read();
      if (done) break;
      for (const m of wire.push(value)) {
        if (m.type === INFO) { info = JSON.parse(new TextDecoder().decode(m.payload)); setSize(info.w, info.h); $('sub').textContent = `${info.name ?? 'phone'} · ${info.w}×${info.h} · live`; if (PHONE.id && !phoneOff()) over(null); }
        else if (m.type === CONFIG) { if (info) configure(info, m.payload); }
        else if (m.type === KEY || m.type === DELTA) chunk(m.type, m.payload);
        else if (m.type === STATE) onState(JSON.parse(new TextDecoder().decode(m.payload)));
        else if (m.type === IMAGE) drawImage(m.payload); // screenshots until the video has a picture (b20)
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
  }
  $('live').classList.remove('on');
  if (V.abort === ac) { over('Reconnecting…'); setTimeout(stream, 1500); }
}

// No WebCodecs (an http:// page that is not a secure context, an old browser): screenshots instead.
async function snapshots() {
  V.mode = 'snapshots';
  $('sub').textContent = 'snapshots (this browser has no WebCodecs video)';
  for (;;) {
    try {
      const r = await fetch(api(`frame.png?t=${Date.now()}`), { cache: 'no-store' });
      if (r.ok) {
        const bmp = await createImageBitmap(await r.blob());
        setSize(bmp.width, bmp.height);
        ctx2d.drawImage(bmp, 0, 0);
        bmp.close?.();
        V.frames++;
        shown();
      } else over('The phone does not answer', true);
    } catch {}
    await new Promise((r) => setTimeout(r, 700));
  }
}

// ---------------------------------------------------------------- state: device, markers, control, grounding
// The user's phone: online, agent mode, the screen-sharing consent, locked, a protected screen.
function phoneState(s) {
  if (s.phone !== undefined) PHONE.state = s.phone;
  const ph = PHONE.state;
  if (s.phone !== undefined && ph?.model) $('sub').textContent = `${ph.model}${V.decoded ? ' · live' : ''}`;
  const sec = ph && ph.online && (ph.secure || ph.sensitive);
  $('sec').hidden = !sec;
  const err = s.error;
  const bridge = ph?.kind === 'bridge';
  bridgeUi(ph);
  if (s.phone === null || (ph && !ph.online)) over(bridge ? 'The phone bridge is offline (the computer it runs on is off, or kriya-phone-bridge stopped).' : 'Your phone is offline. Open Kriya on the phone and turn on Agent mode to let the assistant use it.');
  else if (bridge && !ph.agentMode) over(ph.bridge?.line || 'Your phone is not connected.');
  else if (ph && !ph.agentMode) over('Agent mode is off on your phone. Turn it on in the Kriya app to let the assistant use it.');
  else if (err === 'needs_consent') over('Share the screen on your phone to see it here: pick “Share entire screen”, then “Share screen” (or “Start now”).');
  else if (err === 'locked') over('Your phone is locked. Unlock it to share its screen.');
  else if (err === 'no_ticket') over('This view has expired. Ask the assistant to show your phone again.');
  else if (err === 'no_phone') over('This phone is no longer paired with your account.');
  else if (err) over(`Can't reach your phone: ${err}`);
  else if (s.mirror === true && !V.decoded) over('Waiting for the screen…');
  if (ph?.online === false || ph?.agentMode === false || s.mirror === false) $('live').classList.remove('on');
  document.body.classList.toggle('agentoff', !!ph && (!ph.online || !ph.agentMode));
}

// The phone bridge (kriya-host phone-bridge, Wireless debugging): the pairing form when no phone is paired (or it
// needs the connect address), Connect after a disconnect or when the phone was unreachable, Disconnect while connected.
// They go to the bridge as input events {t: 'bridge'}; the outcome shows as its state line.
function bridgeUi(ph) {
  const bridge = ph?.kind === 'bridge' && ph.online;
  const st = ph?.bridge?.state;
  $('disc').hidden = !(bridge && ph.agentMode);
  $('pair').hidden = !(bridge && !ph.agentMode && (st === 'no_phone' || /Paired\. Now give/.test(ph.bridge?.line ?? '')));
  $('bconn').hidden = !(bridge && !ph.agentMode && (st === 'disconnected' || st === 'unreachable'));
}
$('pair').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('pcode').value.replace(/\s+/g, ''), host = $('phost').value.trim(), connect = $('pconn').value.trim();
  if (!/^\d{6}$/.test(code)) return say('The pairing code has 6 digits');
  if (!/^[\w.:[\]-]+:\d{2,5}$/.test(host)) return say('Give the IP address & port shown under the code, like 10.0.0.20:37123');
  send({ t: 'bridge', action: 'pair', code, host, ...(connect ? { connect } : {}) });
  $('pcode').value = '';
  over('Pairing with your phone…');
});
$('bconn').onclick = () => { send({ t: 'bridge', action: 'connect' }); over('Connecting to your phone…'); };
$('disc').onclick = () => { send({ t: 'bridge', action: 'disconnect' }); say('Disconnecting your phone'); };

function onState(s) {
  if (PHONE.id) {
    if (s.control !== undefined && s.control !== V.ctl) setCtl(s.control, false);
    if (s.grounding) showGrounding(s.grounding);
    if (s.mark) showMark(s.mark);
    if ('phone' in s || 'error' in s || 'mirror' in s) phoneState(s);
    return;
  }
  if (s.device) V.device = s.device;
  if (s.mirror === false) {
    if (s.device === 'stopped') over('The phone is off.', true);
    else if (s.device === 'starting') over('The phone is starting… (about 25 s)');
    else over(s.error ? `Can't reach the phone: ${s.error}` : 'Reconnecting to the phone…', !!s.error && s.device !== 'running');
    $('live').classList.remove('on');
  }
  if (s.mirror === true) over('Waiting for the screen…');
  if (s.control !== undefined && s.control !== V.ctl) setCtl(s.control, false);
  if (s.grounding) showGrounding(s.grounding);
  if (s.mark) showMark(s.mark);
}
$('power').onclick = async () => {
  $('power').disabled = true;
  over('Starting the phone… (about 25 s)');
  try {
    const r = await fetch(api('power'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'start' }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  } catch (e) { over(`Could not start it: ${e.message}`, true); }
  $('power').disabled = false;
};

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function showMark(m) {
  if (m.kind === 'warn') { $('injtext').textContent = m.text; $('inj').hidden = false; return; }
  if (m.kind === 'status') $('inj').hidden = true;
  if (m.text) $('action').innerHTML = m.kind === 'status' ? esc(m.text) : `<b>Tapping</b> ${esc(m.text)}${m.via ? ` <span title="grounding">· ${esc(m.via)}</span>` : ''}`;
  if (m.replay || m.x == null) return;
  const pct = (v) => `${(v * 100).toFixed(2)}%`;
  const els = [];
  if (m.box) {
    const b = document.createElement('div');
    b.className = 'mk box';
    Object.assign(b.style, { left: pct(m.box[0]), top: pct(m.box[1]), width: pct(m.box[2] - m.box[0]), height: pct(m.box[3] - m.box[1]) });
    els.push(b);
  }
  const d = document.createElement('div');
  d.className = 'mk dot';
  Object.assign(d.style, { left: pct(m.x), top: pct(m.y) });
  els.push(d);
  if (m.text) {
    const l = document.createElement('div');
    l.className = 'mk label';
    l.textContent = m.text;
    Object.assign(l.style, { left: pct(Math.min(m.box?.[0] ?? m.x, 0.6)), top: pct(m.box?.[1] ?? m.y) });
    els.push(l);
  }
  $('marks').append(...els);
  setTimeout(() => els.forEach((e) => e.classList.add('fade')), 2600);
  setTimeout(() => els.forEach((e) => e.remove()), 3400);
}

function showGrounding(g) {
  const sel = $('ground');
  if (document.activeElement === sel) return;
  sel.replaceChildren(...g.options.map((o) => Object.assign(document.createElement('option'), { value: o.id, textContent: o.name, selected: o.id === g.choice })));
  sel.value = g.choice;
  const vision = g.choice !== 'dom' && !/unreachable|UI text/.test(g.name);
  $('groundwrap').className = `gsel ${vision ? 'la' : 'dom'}`;
  $('groundwrap').title = vision ? `The assistant finds things on the screen with ${g.name}` : `${g.name}: things are found by the screen's text`;
}
$('ground').addEventListener('change', async (e) => {
  try {
    const r = await fetch(api('grounding'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice: e.target.value }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    e.target.blur();
    showGrounding(j);
    say(`Grounding: ${j.name}`);
  } catch (err) { say(`Grounding not changed: ${err.message}`); }
});

// ---------------------------------------------------------------- input (take control)
let queue = [], flushing = false;
async function send(ev) {
  queue.push(ev);
  if (flushing) return;
  flushing = true;
  while (queue.length) {
    const events = queue; queue = [];
    await fetch(api('input'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }) }).catch(() => {});
  }
  flushing = false;
}
function setCtl(on, tell = true) {
  V.ctl = on;
  $('ctl').classList.toggle('on', on);
  $('ctl').textContent = on ? 'Hand back' : 'Take control';
  stage.classList.toggle('controlling', on);
  // Focus only on the user's own click: a state restored on load (tell false) has no user activation, and a sandboxed
  // frame refuses focus() then with a console error (Permissions policy focus-without-user-activation).
  if (on && (tell || navigator.userActivation?.isActive)) stage.focus();
  if (tell) fetch(api('control'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) }).catch(() => {});
  if (tell && window.UPA?.setState) UPA.setState({ user_control: on }).catch(() => {});
}
$('ctl').onclick = () => setCtl(!V.ctl);
const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) }; };
let down = null, lastMove = 0;
canvas.addEventListener('pointerdown', (e) => {
  if (!V.ctl) { say('Press "Take control" to use the phone'); return; }
  e.preventDefault();
  canvas.setPointerCapture(e.pointerId);
  down = e.pointerId;
  V.tapAt = performance.now();
  send({ t: 'touch', a: 'down', ...pos(e) });
});
canvas.addEventListener('pointermove', (e) => {
  if (!V.ctl || down !== e.pointerId || performance.now() - lastMove < 16) return;
  lastMove = performance.now();
  send({ t: 'touch', a: 'move', ...pos(e) });
});
const up = (e) => { if (down !== e.pointerId) return; down = null; send({ t: 'touch', a: 'up', ...pos(e) }); };
canvas.addEventListener('pointerup', up);
canvas.addEventListener('pointercancel', up);
stage.addEventListener('wheel', (e) => {
  if (!V.ctl) return;
  e.preventDefault();
  send({ t: 'scroll', ...pos(e), dx: -e.deltaX / 50, dy: -e.deltaY / 50 });
}, { passive: false });
stage.addEventListener('contextmenu', (e) => { if (V.ctl) e.preventDefault(); });
stage.addEventListener('keydown', (e) => {
  if (!V.ctl || e.target.closest?.('select,input')) return;
  e.preventDefault();
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) send({ t: 'text', text: e.key });
  else if (['Backspace', 'Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) send({ t: 'key', key: e.key });
});
stage.addEventListener('paste', (e) => { if (V.ctl) { e.preventDefault(); send({ t: 'text', text: e.clipboardData.getData('text') }); } });
// Android's buttons work without taking control: they are deliberate.
for (const [id, key] of [['kback', 'back'], ['khome', 'home'], ['krecents', 'recents']]) $(id).onclick = () => { V.tapAt = performance.now(); send({ t: 'key', key }); };
// The panel's ↑ ↓ PgUp PgDn in review mode scroll the phone (app/keyscroll.js, item 85).
initKeyScroll({ url: () => api('input'), controlling: () => V.ctl, where: $('stats').parentElement, before: $('stats') });

// ---------------------------------------------------------------- sound (off until pressed: a user gesture)
function audioOff() { Sound.stop(); $('spk').textContent = '🔇'; $('spk').setAttribute('aria-pressed', 'false'); $('audio').classList.remove('on'); }
$('spk').onclick = () => {
  if (Sound.playing()) return audioOff();
  if (!Sound.start('api/audio', Number($('vol').value) / 100, (t) => { say(t); if (!Sound.playing()) audioOff(); })) return;
  $('spk').textContent = '🔊'; $('spk').setAttribute('aria-pressed', 'true'); $('audio').classList.add('on');
  say('Sound on: the phone\'s sound plays here (it starts in about a second)');
};
$('vol').oninput = () => Sound.setVolume(Number($('vol').value) / 100);
addEventListener('pagehide', audioOff);

// ---------------------------------------------------------------- start
/** Which device this view shows: ?device= in the URL, else the item's state (device_show with device), else the emulator. */
function whichDevice() {
  const q = new URLSearchParams(location.search);
  if (q.get('device')) return Promise.resolve({ id: q.get('device'), name: q.get('name') });
  if (!window.UPA?.onState) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); } };
    UPA.onState((st) => end(st?.device ? { id: st.device, name: st.name ?? null } : null));
    setTimeout(() => end(null), 2500);
  });
}
fit();
whichDevice().then((d) => {
  if (d?.id) {
    PHONE.id = d.id;
    PHONE.name = d.name;
    document.body.classList.add('real');
    document.title = `Your phone · ${d.name ?? 'phone'}`;
    $('name').textContent = `Your phone · ${d.name ?? 'phone'}`;
    $('kind').hidden = false;
    $('audio').hidden = true;
    over('Connecting to your phone…');
    if (!('VideoDecoder' in window)) return over('This browser can\'t show your phone\'s video (no WebCodecs): open it in Chrome, Edge or Safari.');
    return stream();
  }
  if ('VideoDecoder' in window && !new URLSearchParams(location.search).has('snapshots')) stream();
  else snapshots();
});
