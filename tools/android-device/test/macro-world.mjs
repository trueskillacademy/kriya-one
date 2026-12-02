// A scripted phone for the macro tests (Kriya item 84): WhatsApp and Google Messages built from the recorded screen
// dumps in test/fixtures/macros/*.json (made-up names and numbers), with the state the macros change: the search
// field's text, the keyboard, the open chat, the message field, sent bubbles, SMS threads. It answers the phone
// bridge's ops like host/pb_drive.go: ui_dump and act (a batch of steps with the bridge-side stale and send checks),
// so the same world drives the runner directly (driver(), test/macros-test.mjs) and through the real relay
// (fake-phone's `world` option, test/macro-verbs-test.mjs).
//
// The two bugs the macros must survive are switches here:
//   dropFirst: n   the next n texts typed into WhatsApp's search field lose their first 2 characters (typed too fast)
//   hideLag: n     after the keyboard hides, n more reads still show the old layout before the list shifts
//   placeholder: true   (b23) the empty message field reads as text "Message" with no hint (WhatsApp through u2)
//   zw: true       invisible characters around names (b21): the search field holds U+200B + the query (WhatsApp 2.25
//                  did this on the user's phone), the rows' names are wrapped in U+202A … U+202C, the chat header is
//                  U+FEFF + the name + NBSP
// and the keyboard-up and keyboard-hidden search screens put the rows in different places (filter chips appear and
// the rows re-order), so a tap at the old place lands on the wrong chat.
import fs from 'node:fs';
import path from 'node:path';

const FIX = path.join(import.meta.dirname, 'fixtures', 'macros');
export const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIX, `${name}.json`), 'utf8'));
export const WA = 'com.whatsapp';
export const SMS = 'com.google.android.apps.messaging';
const lab = (n) => n.text || n.desc || n.hint || '';
const short = (id) => String(id ?? '').replace(/^.*:id\//, '');
const inside = (n, x, y) => x >= n.b[0] && x <= n.b[2] && y >= n.b[1] && y <= n.b[3];
const area = (n) => (n.b[2] - n.b[0]) * (n.b[3] - n.b[1]);

export function world(o = {}) {
  const st = {
    fg: o.fg ?? 'com.android.launcher',
    wa: { screen: 'chats', query: '', focus: false, kb: false, chat: null, entry: '', entryFocus: false, chats: { 'Asha Kumar': ['Thanks!'], 'Asha K Office': ['Invoice for October'] } },
    sms: { screen: 'list', thread: null, threads: { 'AX-KRIYBK': ['482913 is your OTP for login to Kriya Bank. Do not share it with anyone.'], 'JD-SHOPZY': ['Your order 4471 is out for delivery'] }, times: {} },
    dropFirst: o.dropFirst ?? 0, hideLag: o.hideLag ?? 0, lag: 0, zw: !!o.zw, placeholder: !!o.placeholder,
    taps: [], sent: [], opened: [], acted: [], reads: 0,
  };
  const strip = (n) => Object.fromEntries(Object.entries(n).filter(([k]) => !k.startsWith('_')));

  function rowsFiltered(nodes, keep) {
    return nodes.filter((n) => !(n._row || n._of) || keep(n._row || n._of));
  }
  function waNodes() {
    const w = st.wa;
    if (w.screen === 'chats') return fixture('whatsapp-chats');
    if (w.screen === 'search') {
      const up = w.kb || st.lag > 0;
      if (!w.kb && st.lag > 0) st.lag--;
      const q = w.query.toLowerCase();
      return rowsFiltered(fixture(up ? 'whatsapp-search-keyboard' : 'whatsapp-search'), (name) => !q || name.toLowerCase().includes(q))
        .map((n) => (short(n.id) === 'search_input' ? { ...n, text: st.zw && w.query ? `\u200b${w.query}` : w.query, focus: w.focus } : n))
        .map((n) => (st.zw && /row_(contact_)?name$/.test(short(n.id)) ? { ...n, text: `\u202a${n.text}\u202c` } : n));
    }
    // a chat: the header, the message field, Send or the mic, the bubbles bottom-up above the field
    const msgs = w.chats[w.chat] ?? [];
    const out = fixture('whatsapp-chat').filter((n) => !n._when || (n._when === 'text') === !!w.entry)
      .map((n) => (n.text === '{contact}' ? { ...n, text: st.zw ? `\ufeff${w.chat}\u00a0` : w.chat } : short(n.id) === 'entry' ? { ...n, text: w.entry || (st.placeholder ? 'Message' : ''), ...(st.placeholder ? { hint: '' } : {}), focus: w.entryFocus } : n));
    msgs.forEach((m, i) => {
      const y2 = 2140 - (msgs.length - 1 - i) * 120;
      out.push({ text: m, desc: '', hint: '', id: `${WA}:id/message_text`, cls: 'android.widget.TextView', pkg: WA, depth: 3, b: [300, y2 - 100, 1040, y2] });
    });
    return out;
  }
  function smsNodes() {
    const s = st.sms;
    if (s.screen === 'list') {
      return fixture('messages-list').map((n) => {
        const who = n._of;
        if (!who || !s.threads[who]) return n;
        if (short(n.id) === 'conversation_snippet') return { ...n, text: s.threads[who].at(-1) };
        if (short(n.id) === 'conversation_timestamp' && s.times[who]) return { ...n, text: s.times[who] };
        return n;
      });
    }
    const msgs = s.threads[s.thread] ?? [];
    const out = fixture('messages-thread').map((n) => (n.text === '{sender}' ? { ...n, text: s.thread } : n));
    msgs.forEach((m, i) => {
      const y2 = 2080 - (msgs.length - 1 - i) * 160;
      out.push({ text: m, desc: '', hint: '', id: `${SMS}:id/message_text`, cls: 'android.widget.TextView', pkg: SMS, depth: 3, b: [40, y2 - 140, 900, y2] });
    });
    return out;
  }
  /** The screen now, as the bridge's nodes. */
  function nodes() {
    st.reads++;
    if (o.onRead) o.onRead(st);
    const raw = st.fg === WA ? waNodes() : st.fg === SMS ? smsNodes() : [{ text: 'Home', desc: '', hint: '', id: '', cls: 'android.widget.FrameLayout', pkg: st.fg, depth: 0, b: [0, 0, 1080, 2400] }];
    return raw.map(strip);
  }
  const elementAt = (ns, x, y) => ns.filter((n) => inside(n, x, y) && (n.click || n._row)).sort((a, b) => area(a) - area(b))[0] ?? ns.filter((n) => inside(n, x, y)).sort((a, b) => area(a) - area(b))[0];

  function tap(x, y, approved) {
    const raw = st.fg === WA ? waNodes() : st.fg === SMS ? smsNodes() : [];
    const el = elementAt(raw, x, y);
    const name = el?._row ?? lab(el ?? {});
    if (el && /\bsend\b/i.test(lab(el)) && !approved) return { code: 'needs_approval', message: lab(el) };
    st.taps.push({ x, y, label: name, app: st.fg });
    if (!el) return null;
    const id = short(el.id);
    const w = st.wa;
    if (st.fg === WA) {
      if (id === 'my_search_bar') Object.assign(w, { screen: 'search', query: '', focus: true, kb: true });
      else if (id === 'search_input') Object.assign(w, { focus: true, kb: true });
      else if (el._row) Object.assign(w, { screen: 'chat', chat: el._row, entry: '', entryFocus: false, kb: false });
      else if (id === 'entry') Object.assign(w, { entryFocus: true, kb: true });
      else if (id === 'send' && w.entry) { (w.chats[w.chat] ??= []).push(w.entry); st.sent.push({ to: w.chat, text: w.entry }); w.entry = ''; }
      else if (/back|navigate up/i.test(el.desc)) Object.assign(w, { screen: 'chats', kb: false, focus: false });
    } else if (st.fg === SMS) {
      if (el._row) { st.sms.screen = 'thread'; st.sms.thread = el._row; st.opened.push(el._row); }
      else if (/back/i.test(el.desc)) st.sms.screen = 'list';
    }
    return null;
  }
  function focusedField() {
    if (st.fg === WA && st.wa.screen === 'search' && st.wa.focus) return 'search';
    if (st.fg === WA && st.wa.screen === 'chat' && st.wa.entryFocus) return 'entry';
    return null;
  }
  function type(s) {
    if (s.x != null) tap(s.x, s.y, false);
    const f = focusedField();
    if (!f) return { code: 'no_focused_field', message: 'no text field has the focus' };
    let t = String(s.text);
    const w = st.wa;
    if (f === 'search') {
      if (st.dropFirst > 0) { st.dropFirst--; t = t.slice(2); }
      w.query = s.replace === false ? w.query + t : t;
    } else w.entry = s.replace === false ? w.entry + t : t;
    w.kb = true;
    if (s.enter) w.kb = false;
    if (!s.keep_keyboard && s.hide_keyboard !== false) hideKb();
    return null;
  }
  function hideKb() {
    if (st.fg === WA && st.wa.kb) { st.wa.kb = false; st.wa.focus = false; st.wa.entryFocus = st.wa.screen === 'chat' ? st.wa.entryFocus : false; st.lag = st.hideLag; return true; }
    return false;
  }
  function back() {
    if (st.fg === WA) {
      const w = st.wa;
      if (w.kb) return hideKb();
      if (w.screen !== 'chats') { w.screen = 'chats'; return; }
      st.fg = 'com.android.launcher';
    } else if (st.fg === SMS) {
      if (st.sms.screen === 'thread') st.sms.screen = 'list';
      else st.fg = 'com.android.launcher';
    }
  }
  const sameEl = (e) => (st.fg === WA ? waNodes() : st.fg === SMS ? smsNodes() : []).some((n) => n.b.every((v, k) => Math.abs(v - e.b[k]) <= 12) && (!e.label || lab(n) === e.label || n._row === e.label));

  /** The bridge's act: steps in order, the first failure stops, one observation. */
  function act(steps, approved = false, observe = true) {
    const done = [];
    let failed = null;
    for (const [i, s] of steps.entries()) {
      st.acted.push({ ...s });
      let f = null;
      const r = { op: s.op, ms: 20 };
      switch (s.op) {
        case 'tap': case 'long_press':
          if (s.expect && !sameEl(s.expect)) { f = { code: 'stale', message: 'the screen changed since it was read: that element is not there now (read the screen again)' }; break; }
          f = tap(s.x, s.y, approved); break;
        case 'text': f = type(s); if (!f) Object.assign(r, { keyboard: st.wa.kb ? 'kept' : 'hidden' }); break;
        case 'hide_keyboard': r.hidden = hideKb(); break;
        case 'open': st.fg = s.pkg; r.foreground = s.pkg; break;
        case 'close':
          if (s.pkg === WA) Object.assign(st.wa, { screen: 'chats', query: '', focus: false, kb: false, chat: null, entry: '' });
          if (s.pkg === SMS) Object.assign(st.sms, { screen: 'list', thread: null });
          if (st.fg === s.pkg) st.fg = 'com.android.launcher';
          r.stopped = true; break;
        case 'back': back(); break;
        case 'home': st.fg = 'com.android.launcher'; break;
        case 'key': if (s.key === 'enter' && st.fg === WA) st.wa.kb = false; break;
        case 'wait': case 'scroll': case 'scroll_to': case 'wait_for': break;
        default: f = { code: 'bad_args', message: `unknown step ${s.op}` };
      }
      if (f) { failed = { i, op: s.op, ...f }; break; }
      done.push(r);
    }
    return { steps: done, ...(failed ? { failed } : {}), pkg: st.fg, screen: { w: 1080, h: 2400 }, ...(observe ? { nodes: api.nodes() } : {}) };
  }

  /** fake-phone's hook: answer ui_dump / act like the bridge (null: not mine). */
  function op(name, args) {
    if (name === 'ui_dump') return { pkg: st.fg, screen: { w: 1080, h: 2400 }, nodes: api.nodes(), src: 'u2' };
    if (name === 'act') return act(args.steps ?? [], args.approved === true, args.observe !== false);
    return null;
  }

  // the act's observation and ui_dump read api.nodes, so a test that swaps w.nodes changes both (like the real bridge)
  const api = { state: st, nodes, act, op, sms: (who, text, time) => { (st.sms.threads[who] ??= []).push(text); if (time) st.sms.times[who] = time; } };
  return api;
}

/** lib/ui.mjs nodes from the bridge's (what PhoneDevice.nodesOf does). */
export const uiNodes = (ns) => ns.map((n) => ({ text: '', desc: '', hint: '', id: '', cls: '', pkg: '', click: false, edit: false, check: false, checked: false, focus: false, scroll: false, enabled: true, password: false, selected: false, depth: 0, ...n, x: Math.round((n.b[0] + n.b[2]) / 2), y: Math.round((n.b[1] + n.b[3]) / 2) }));

/**
 * The runner's driver over a world (test/macros-test.mjs, test/macro-timing-test.mjs): approvals are "ap-ok" only.
 * A virtual clock: sleeps take no time, polls and timeouts still count. `cost` is what one request costs in virtual ms
 * (default: a fast phone); REAL_COST is the user's phone over the bridge (b20 speed lines: ui_dump ≈ 1.8 s, an act
 * ≈ 0.7 s + the bridge's settle of ≈ 2.8 s when it observes, close ≈ +1.3 s, open ≈ +1 s).
 */
export const REAL_COST = { dump: 1800, act: 700, observe: 2800, close: 1300, open: 1000, shot: 900 };
export function driver(w, { packages = { whatsapp: WA, messages: SMS }, clock = Date.parse('2026-11-11T11:00:00'), cost = {} } = {}) {
  const c = { dump: 150, act: 300, observe: 0, close: 0, open: 0, shot: 0, ...cost };
  const calls = { checks: [], shots: 0, acts: 0, dumps: 0, observed: 0, sleeps: 0, slept: 0 };
  return {
    calls,
    now: () => clock,
    dump: async () => { calls.dumps++; clock += c.dump; return { nodes: uiNodes(w.nodes()), pkg: w.state.fg }; },
    act: async (steps, { approved = false, observe = true } = {}) => {
      calls.acts++;
      clock += c.act + (observe ? c.observe : 0) + steps.reduce((t, s) => t + (c[s.op] ?? 0), 0);
      if (observe) calls.observed++;
      const r = w.act(steps, approved, observe);
      return { ...r, nodes: r.nodes ? uiNodes(r.nodes) : null };
    },
    screenshot: async () => { clock += c.shot; return `/tmp/shots/phone-${++calls.shots}.jpg`; },
    outwardCheck: async (id, target) => { calls.checks.push({ id, target }); if (id !== 'ap-ok') throw new Error(`approval ${id} is not approved`); },
    resolvePackage: async (n) => packages[String(n).toLowerCase()] ?? n,
    sleep: async (ms) => { calls.sleeps++; calls.slept += ms; clock += ms; },
  };
}
