// A fake phone speaking PHONE-LINK v1 (docs/PHONE-LINK.md): it links to a launchpad with a device token over a
// WebSocket (Node's own client), says hello, answers requests from a scripted screen (UI nodes, apps, a PNG), streams
// the recorded H.264 of the Cuttlefish (test/fixtures/settings-480.h264pk) on video_start, and records every request
// and input event so tests can check what reached "the phone". Plain module, no deps.
//
//   const ph = await fakePhone({ url: 'http://127.0.0.1:8800', token: 'upad_…' });
//   ph.ops        [{op, args}]   requests in order        ph.inputs  [events]   take-control input
//   ph.setAgentMode(false)       sends stop / status       ph.close()
//   node test/fake-phone.mjs <launchpad url> <token>       links and serves until Ctrl-C (a dev aid)
import fs from 'node:fs';
import path from 'node:path';
import { avcCodec } from '../lib/scrcpy.mjs';
import { pack } from '../app/video-wire.js';

export const PROTOCOL = 'kriya-phone-link.v1';
const W = { INFO: 1, CONFIG: 2, KEY: 3, DELTA: 4 };

/** The recorded stream as packets {config, key, data}. */
export function recordedPackets(file = path.join(import.meta.dirname, 'fixtures', 'settings-480.h264pk')) {
  const rec = fs.readFileSync(file);
  const out = [];
  for (let o = 0; o < rec.length;) {
    const flags = rec[o], n = rec.readUInt32BE(o + 1);
    out.push({ config: !!(flags & 1), key: !!(flags & 2), data: rec.subarray(o + 5, o + 5 + n) });
    o += 5 + n;
  }
  return out;
}

// A tiny valid PNG (1×1, grey): what `screenshot` returns unless the test gives one.
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==', 'base64');

/** A default screen: a messaging app with a field, a Send button and a title. */
export const CHAT_SCREEN = [
  { text: '', desc: '', id: '', cls: 'android.widget.FrameLayout', pkg: 'com.example.chat', b: [0, 0, 1080, 2400], depth: 0 },
  { text: 'Chats with Asha', desc: '', id: 'com.example.chat:id/title', cls: 'android.widget.TextView', pkg: 'com.example.chat', b: [40, 120, 800, 220], depth: 1 },
  { text: '', hint: 'Message', id: 'com.example.chat:id/entry', cls: 'android.widget.EditText', pkg: 'com.example.chat', click: true, edit: true, focus: true, b: [40, 2200, 900, 2320], depth: 1 },
  { text: 'Send', desc: '', id: 'com.example.chat:id/send', cls: 'android.widget.ImageButton', pkg: 'com.example.chat', click: true, b: [920, 2200, 1060, 2320], depth: 1 },
  { text: 'Settings', desc: '', id: 'com.example.chat:id/settings', cls: 'android.widget.Button', pkg: 'com.example.chat', click: true, b: [860, 120, 1060, 220], depth: 1 },
];

const node = (n) => ({ text: '', desc: '', hint: '', id: '', cls: '', pkg: '', click: false, longClick: false, edit: false, check: false, checked: false, focus: false, scroll: false, enabled: true, password: false, visible: true, depth: 0, ...n });

/**
 * Link a fake phone. Options: url (the launchpad base, http/https), token, agentMode (true), name, screen {w, h},
 * nodes (the UI dump), apps, png (Buffer), packets (video; default the recording), frameMs (40), errors
 * ({op: code}: answer that op with an error), delayMs ({op: ms}), helloDelayMs; bridge ({state, line}: a phone
 * bridge, kriya-host phone-bridge: the cap "bridge", its ops pair / connect / disconnect / bridge_status answered
 * even with agent mode off, and the server's agent_mode messages recorded as events {kind: 'agent_mode', on}).
 */
export function fakePhone(o = {}) {
  const st = {
    agentMode: o.agentMode ?? true,
    screen: o.screen ?? { w: 1080, h: 2400, density: 420, rotation: 0 },
    nodes: (o.nodes ?? CHAT_SCREEN).map(node),
    fg: o.foreground ?? 'com.example.chat',
    apps: o.apps ?? [{ pkg: 'com.example.chat', label: 'Chat', launchable: true, system: false }, { pkg: 'com.android.settings', label: 'Settings', launchable: true, system: true }, { pkg: 'com.whatsapp', label: 'WhatsApp', launchable: true, system: false }],
    errors: { ...(o.errors ?? {}) },
    text: '',
    // o.awakeUsb (b16): the bridge's awake on USB state (power_state.awake; the setting awake_on_usb)
    awake: o.awakeUsb ? { setting: 'on', active: true, line: 'awake on USB', dim: 'off', via: 'scrcpy keep-active', ...(typeof o.awakeUsb === 'object' ? o.awakeUsb : {}) } : null,
  };
  const ops = [], inputs = [], frames = { sent: 0 };
  let video = null;
  const wsUrl = `${String(o.url).replace(/^http/, 'ws').replace(/\/+$/, '')}/api/device/phone-link`;
  const ws = new WebSocket(wsUrl, { protocols: [PROTOCOL], headers: { authorization: `Bearer ${o.token}` } });
  ws.binaryType = 'arraybuffer';
  const send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  let welcome = null;
  const events = [];
  const waiters = [];
  const emit = (e) => { events.push(e); for (const w of [...waiters]) if (w.f(e)) { waiters.splice(waiters.indexOf(w), 1); w.r(e); } };

  const packets = o.packets ?? recordedPackets();
  function startVideo() {
    if (video) return video.info;
    const cfg = packets.find((p) => p.config);
    const info = { w: o.videoSize?.w ?? 270, h: o.videoSize?.h ?? 480, codec: avcCodec(cfg.data), name: o.model ?? 'Pixel Fake' };
    ws.send(pack(W.INFO, Buffer.from(JSON.stringify(info))));
    ws.send(pack(W.CONFIG, cfg.data));
    const media = packets.filter((p) => !p.config);
    let i = 0;
    const tick = () => {
      if (ws.readyState !== 1) return;
      if (video.forceKey) { i = media.findIndex((p) => p.key); video.forceKey = false; }
      const p = media[i % media.length];
      ws.send(pack(p.key ? W.KEY : W.DELTA, p.data));
      frames.sent++;
      i++;
      if (i % media.length === 0) i = media.findIndex((q) => q.key); // loop from a key frame
    };
    video = { info, timer: setInterval(tick, o.frameMs ?? 40), forceKey: false };
    return info;
  }
  const stopVideo = () => { if (video) clearInterval(video.timer); video = null; };

  async function answer(m) {
    const { op, args = {} } = m;
    ops.push({ op, args });
    emit({ kind: 'op', op, args });
    if (o.delayMs?.[op]) await new Promise((r) => setTimeout(r, o.delayMs[op]));
    const err = (code, message = code) => send({ type: 'res', id: m.id, ok: false, error: { code, message } });
    const ok = (result = {}) => send({ type: 'res', id: m.id, ok: true, result });
    if (st.errors[op]) return err(st.errors[op], `${op}: ${st.errors[op]}`);
    // o.world (b20, item 84: test/macro-world.mjs): a scripted app world answers ui_dump and act
    if (o.world && o.fast && st.agentMode) { const r = o.world.op(op, args); if (r) return ok(r); }
    if (o.fast && st.agentMode) { const r = fastOp(op, args); if (r) return r.error ? err(r.error.code, r.error.message) : ok(r); }
    if (o.bridge && ['pair', 'connect', 'disconnect', 'bridge_status'].includes(op)) return ok({ connected: op !== 'disconnect', line: `fake ${op}` });
    if (!st.agentMode && op !== 'info') return err('agent_mode_off', 'Agent mode is off on the phone');
    switch (op) {
      case 'info': return ok({ device: { manufacturer: 'Fake', model: o.model ?? 'Pixel Fake', android: '15', sdk: 35 }, screen: st.screen, agentMode: st.agentMode, foreground: st.fg, locked: false });
      case 'ui_dump': return ok({ pkg: st.fg, screen: { w: st.screen.w, h: st.screen.h }, nodes: st.nodes });
      case 'foreground': return ok({ pkg: st.fg });
      case 'tap': case 'long_press': case 'swipe': case 'gesture': return ok({});
      case 'key': return ['back', 'home', 'recents', 'notifications', 'quick_settings', 'power_dialog', 'lock_screen', 'screenshot', 'enter', 'delete'].includes(args.key) ? ok({}) : err('not_supported', `key ${args.key} is not supported`);
      case 'set_text': {
        const f = st.nodes.find((n) => n.edit && n.focus);
        if (!f) return err('no_focused_field', 'no field has the focus');
        st.text = args.mode === 'replace' ? args.text : st.text + args.text;
        return ok({ field: { label: f.hint || f.desc || '', b: f.b } });
      }
      case 'open_app': {
        const a = st.apps.find((x) => x.pkg === args.pkg);
        if (!a) return err('not_found', `${args.pkg} is not installed`);
        st.fg = a.pkg;
        return ok({ foreground: a.pkg });
      }
      case 'open_url': return /^market:\/\/details\?id=/.test(args.url) ? ok({}) : err('bad_args', 'only market:// links');
      case 'list_apps': return ok({ apps: args.all ? st.apps : st.apps.filter((a) => !a.system) });
      case 'screenshot': return ok({ png: (o.png ?? PNG_1x1).toString('base64'), w: 1, h: 1 });
      case 'video_start': return ok(startVideo());
      case 'video_stop': stopVideo(); return ok({});
      case 'video_keyframe': if (video) video.forceKey = true; return ok({});
      default: return err('not_supported', `${op} is not supported`);
    }
  }

  // o.fast: a phone bridge with the b15 drive session (host/pb_drive.go): ui_dump {fast}, act (a batch with the
  // bridge-side outward / stale checks), power_state, timings, close_app, settings_page, setting, hide_keyboard,
  // JPEG screenshots. Every acted step is recorded in st.acted.
  st.acted = [];
  const OUT = /\b(send|pay|place order|buy|checkout|post)\b/i;
  const lab = (n) => n.text || n.desc || n.hint || '';
  const at = (x, y) => st.nodes.filter((n) => x >= n.b[0] && x <= n.b[2] && y >= n.b[1] && y <= n.b[3]).sort((a, b) => (a.b[2] - a.b[0]) * (a.b[3] - a.b[1]) - (b.b[2] - b.b[0]) * (b.b[3] - b.b[1]))[0];
  const T = (ms, parts) => ({ ms, parts, src: 'u2' });
  function fastOp(op, args) {
    switch (op) {
      case 'ui_dump': return args.fast ? { pkg: st.fg, screen: { w: st.screen.w, h: st.screen.h }, nodes: st.nodes, src: 'u2', t: T(160, { hier: 140, power: 10 }) } : null;
      case 'act': {
        const done = [];
        let failed = null;
        for (const [i, s] of (args.steps ?? []).entries()) {
          if ((s.op === 'tap' || s.op === 'long_press') && s.text != null) {
            // b23 (tap_text): found on the screen as it is now
            const q = String(s.text).toLowerCase();
            const n = st.nodes.find((x) => lab(x).toLowerCase() === q) ?? st.nodes.find((x) => lab(x).toLowerCase().includes(q));
            if (!n) { failed = { i, op: s.op, code: 'not_found', message: `"${s.text}" is not on the screen now: nothing tapped (read the screen again)` }; break; }
            if (OUT.test(lab(n)) && !args.approved) { failed = { i, op: s.op, code: 'needs_approval', message: lab(n) }; break; }
            const x = Math.round((n.b[0] + n.b[2]) / 2), y = Math.round((n.b[1] + n.b[3]) / 2);
            st.acted.push({ op: s.op, text: s.text, x, y });
            done.push({ op: s.op, x, y, label: lab(n), ms: 40 });
          } else if (s.op === 'tap' || s.op === 'long_press') {
            if (s.expect && !st.nodes.some((n) => n.b.every((v, k) => Math.abs(v - s.expect.b[k]) <= 12))) { failed = { i, op: s.op, code: 'stale', message: 'the screen changed since it was read: that element is not there now (read the screen again)' }; break; }
            const n = at(s.x, s.y);
            if (n && OUT.test(lab(n)) && !args.approved) { failed = { i, op: s.op, code: 'needs_approval', message: lab(n) }; break; }
            st.acted.push({ op: s.op, x: s.x, y: s.y });
            done.push({ op: s.op, x: s.x, y: s.y, label: n ? lab(n) : '', ms: 40 });
          } else if (s.op === 'scroll_to') {
            const n = st.nodes.find((x) => s.text && lab(x).toLowerCase().includes(s.text.toLowerCase()));
            st.acted.push({ op: 'scroll_to', text: s.text });
            if (!n && s.text) { failed = { i, op: s.op, code: 'not_found', message: `"${s.text}" is not on this screen: scrolled down to the end (3 scrolls)` }; break; }
            done.push({ op: s.op, ms: 400, scrolls: 2, ...(n ? { found: { label: lab(n), x: Math.round((n.b[0] + n.b[2]) / 2), y: Math.round((n.b[1] + n.b[3]) / 2), b: n.b } } : { end: true }) });
          } else if (s.op === 'text') {
            st.acted.push({ op: 'text', text: s.text, x: s.x, y: s.y, replace: s.replace, enter: s.enter, hide: s.hide_keyboard !== false && !s.keep_keyboard });
            st.text = s.text;
            const hid = s.hide_keyboard !== false && !s.keep_keyboard;
            done.push({ op: 'text', field: { label: 'Search', b: [0, 0, 1, 1] }, replaced: true, keyboardHidden: hid, keyboard: hid ? 'hidden' : 'kept', ms: 120, ...(st.typeResult ?? {}) });
          } else if (s.op === 'open') {
            st.acted.push({ op: 'open', pkg: s.pkg, url: s.url });
            st.fg = s.pkg;
            done.push({ op: 'open', foreground: s.pkg, ms: 700 });
          } else { st.acted.push({ ...s }); done.push({ op: s.op, ms: 30 }); }
        }
        return { steps: done, ...(failed ? { failed } : {}), pkg: st.fg, screen: { w: st.screen.w, h: st.screen.h }, nodes: st.nodes, t: T(320, { hier: 150, input: 40 }) };
      }
      case 'power_state': return { screen: st.screenState ?? 'on', locked: !!st.lockedState, line: 'awake', keepAwakeSetting: true, session: { keepAwake: 'on (scrcpy keep-active)', ui: 'u2 (loopback port 31337)', input: 'scrcpy' }, transport: { kind: st.awake?.active ? 'usb' : 'lan', addr: '10.0.0.20:40001' }, ...(st.awake ? { awake: { ...st.awake } } : {}) };
      case 'timings': return { median: { ui_dump: 150, act: 320, 'act.hier': 150 }, last: [], count: 2 };
      case 'close_app': st.acted.push({ op: 'close_app', pkg: args.pkg }); return { stopped: true, removedTasks: 1, inRecents: false };
      case 'settings_page': st.acted.push({ op: 'settings_page', name: args.name }); return {};
      case 'setting':
        // b16 (o.awakeUsb): awake on USB, kept on the bridge (host/pb_awake.go)
        if (st.awake && args.key === 'awake_on_usb') {
          if (args.op === 'set') { st.awake.setting = args.value; st.acted.push({ op: 'awake', value: args.value }); if (args.value === 'off') { st.awake.active = false; st.awake.line = 'off (setting)'; } }
          return { key: 'awake_on_usb', value: st.awake.setting, note: st.awake.line, awake: { ...st.awake } };
        }
        if (st.awake && args.key === 'awake_dim_after_min') {
          if (args.op === 'set') st.awake.dim = Number(args.value) > 0 ? `after ${args.value} idle min` : 'off';
          return { key: args.key, value: String(args.value ?? '0'), note: st.awake.dim, awake: { ...st.awake } };
        }
        if (/adb|lock|develop/.test(args.key)) return { error: { code: 'bad_args', message: `setting "${args.key}" is security-related: never changed by Kriya` } }; st.acted.push({ op: 'setting', key: args.key, value: args.value }); return { key: args.key, value: args.value ?? '60000' };
      case 'hide_keyboard': st.acted.push({ op: 'hide_keyboard' }); return { hidden: true };
      // o.actions (b19, host/pb_actions.go): the quick actions; st.onAction({action, params, approved}) answers
      case 'action': {
        if (!o.actions) return null;
        st.acted.push({ op: 'action', action: args.action, params: args.params, approved: args.approved === true });
        return st.onAction ? st.onAction({ action: args.action, params: args.params ?? {}, approved: args.approved === true }) : { line: `${args.action} done`, done: true };
      }
      case 'screenshot': return args.format === 'jpeg' ? { jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString('base64'), w: 540, h: 1200, scale: 0.5 } : null;
    }
    return null;
  }

  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return;
    const m = JSON.parse(e.data);
    if (m.type === 'welcome') { welcome = m; emit({ kind: 'welcome', m }); }
    else if (m.type === 'req') answer(m);
    else if (m.type === 'ping') send({ type: 'pong', t: m.t });
    else if (m.type === 'input') { inputs.push(...m.events); emit({ kind: 'input', events: m.events }); }
    else if (m.type === 'agent_mode') emit({ kind: 'agent_mode', on: m.on });
    else if (m.type === 'awake_on_usb') emit({ kind: 'awake_on_usb', on: m.on });
  };
  const ready = new Promise((resolve, reject) => {
    ws.onopen = () => setTimeout(() => send({
      type: 'hello', v: 1, app: { version: 'fake', build: 1 },
      device: { manufacturer: 'Fake', model: o.model ?? 'Pixel Fake', android: '15', sdk: 35 },
      screen: st.screen, agentMode: st.agentMode,
      caps: ['ui_dump', 'tap', 'long_press', 'swipe', 'gesture', 'key', 'set_text', 'open_app', 'open_url', 'list_apps', 'screenshot', 'foreground', 'video', 'input', ...(o.bridge ? ['bridge', 'pair', 'connect', 'disconnect', 'bridge_status'] : []), ...(o.fast ? ['act', 'fast_ui', 'jpeg', 'routes', 'close_app', 'settings_page', 'setting', 'hide_keyboard', 'power_state', 'timings', 'labels', ...(o.tapText === false ? [] : ['tap_text'])] : []), ...(o.actions ? ['actions'] : []), ...(o.awakeUsb ? ['awake_usb'] : [])],
      ...(o.bridge ? { bridge: o.bridge } : {}),
    }), o.helloDelayMs ?? 0);
    ws.onerror = () => reject(new Error('the phone link was refused'));
    waiters.push({ f: (e) => e.kind === 'welcome', r: resolve });
  });
  const closed = new Promise((r) => { ws.onclose = (e) => { stopVideo(); emit({ kind: 'close', code: e.code }); r(e.code); }; });

  return {
    ready, closed, ops, inputs, frames, state: st, events,
    get welcome() { return welcome; },
    get videoOn() { return !!video; },
    /** Wait for an event {kind: op|input|close|welcome} matching f. */
    next: (f, ms = 5000) => new Promise((r, j) => {
      const hit = events.find(f);
      if (hit) return r(hit);
      const w = { f, r };
      waiters.push(w);
      setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); j(new Error('timed out waiting for the phone')); } }, ms).unref?.();
    }),
    setAgentMode(on) {
      st.agentMode = on;
      if (on) send({ type: 'status', agentMode: true }); else { stopVideo(); send({ type: 'stop', reason: 'user' }); }
    },
    status: (s) => send({ type: 'status', ...s }),
    raw: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    close(code = 1000) { stopVideo(); try { ws.close(code); } catch {} return closed; },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [url, token] = process.argv.slice(2);
  if (!url || !token) { console.error('usage: node test/fake-phone.mjs <launchpad url> <upad_ token>'); process.exit(2); }
  const ph = fakePhone({ url, token });
  ph.ready.then((w) => console.log(`linked as ${w.m.phone.id} (${w.m.phone.name})`), (e) => { console.error(e.message); process.exit(1); });
  ph.closed.then((c) => { console.log(`closed ${c}`); process.exit(0); });
}
