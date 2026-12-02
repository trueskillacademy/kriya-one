// Phone macros (Kriya item 84, lib/macros.mjs + lib/macrostore.mjs) against recorded screens (test/macro-world.mjs,
// test/fixtures/macros/*.json; made-up names and numbers): the format's checks, params, selectors and expectations,
// one-time codes, then every built-in macro run end to end with no model in the loop: whatsapp.open_chat (also when
// the list shifts after the keyboard hides, and when the search field loses its first characters), the send gate of
// whatsapp.send_message (ready to send without an approval, refused with a bad one, taps Send and checks the bubble
// with an approved one, picking up at the gate), messages.latest_otp (from the list's preview without opening any
// chat; the sender's own chat only when the preview has no code; newer_than), otp_relay (waits for a code it has not
// seen, gated, the approved run sends that same code), failures logged with the step, screen and screenshot.
// Usage: node test/macros-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bindParams, check, extractOtp, find, parseListTime, parseMacro, parseNewerThan, runMacro } from '../lib/macros.mjs';
import { MacroStore } from '../lib/macrostore.mjs';
import { SMS, WA, driver, fixture, uiNodes, world } from './macro-world.mjs';

let failed = 0;
const check_ = async (what, fn) => { try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'android-macros-'));
let n = 0;
const fresh = () => new MacroStore(path.join(tmp, `s${++n}`));
/** Run a macro by id on a world: {r, w, d, store}. */
async function run(id, params, { w = world({ fg: WA }), store = fresh(), approvalId = null, d = driver(w) } = {}) {
  const r = await runMacro({ drv: d, store: store.kv(), approvalId, lookup: (x) => store.get(x) }, store.get(id), params);
  return { r, w, d, store };
}
const tapsOn = (w, name) => w.state.taps.filter((t) => t.label === name);

// ---------------------------------------------------------------- the format
await check_('the built-in macros parse (with their calls and outputs resolved)', async () => {
  const s = fresh();
  for (const id of ['whatsapp.open_chat', 'whatsapp.send_message', 'messages.latest_otp', 'otp.relay', 'otp_relay']) assert.ok(s.get(id), id);
  assert.equal(s.get('otp_relay').name, 'relay');
  assert.equal(s.get('whatsapp.send_message').package, WA);
});

await check_('parser: every problem listed (coordinates, two actions, unknown keys, gates, unknown names, expectations, calls)', async () => {
  const bad = { app: 'demo', name: 'x', params: { who: { required: true } }, steps: [
    { tap: { x: 10, y: 20 } },
    { tap: 'A', back: true },
    { open: 'com.example', colour: 'red' },
    { back: true, gate: 'send' },
    { type: '{nobody}', into: { id: 'entry' } },
    { tap: 'Send', expect: { visible: 'A', gone: 'B' } },
    { tap: 'A', expect: { field: { id: 'entry' } } },
    { call: 'demo.missing' },
  ] };
  const e = assert.throws(() => parseMacro(bad, { known: ['whatsapp.open_chat'] }), (err) => {
    for (const re of [/no coordinates/, /steps\[1\]: exactly one of/, /unknown key "colour"/, /gate is "send", on a tap step/, /\{nobody\} is not a param/, /steps\[5\]\.expect\[0\]: one of/, /field needs equals or contains/, /no macro "demo\.missing"/]) assert.match(err.message, re);
    return true;
  });
  void e;
  assert.throws(() => parseMacro({ app: 'Bad App', name: 'x', steps: [] }), /app: lowercase[\s\S]*steps: 1 to 40/);
  // a name set by an earlier read is fine; used before it is not
  parseMacro({ app: 'demo', name: 'ok', steps: [{ read: { id: 'msg' }, as: 'code' }, { type: '{code}' }] });
  assert.throws(() => parseMacro({ app: 'demo', name: 'no', steps: [{ type: '{code}' }, { read: { id: 'msg' }, as: 'code' }] }), /\{code\} is not a param/);
});

await check_('params: required, defaults, unknown ones refused; {package} is always there', async () => {
  const m = fresh().get('messages.latest_otp');
  assert.throws(() => bindParams(m, {}), /needs sender_prefix/);
  assert.throws(() => bindParams(m, { sender_prefix: 'AX', who: 'x' }), /has no param who/);
  assert.deepEqual(bindParams(m, { sender_prefix: 'AX' }), { sender_prefix: 'AX', newer_than: '', package: SMS });
});

await check_('selectors and expectations on a recorded screen: id / text / any / pick, field values, the last bubble', async () => {
  const chats = uiNodes(fixture('whatsapp-chats'));
  assert.equal(find(chats, { id: 'conversations_row_contact_name', text: 'asha kumar' }).text, 'Asha Kumar', 'text is case- and space-insensitive');
  assert.equal(find(chats, { id: 'conversations_row_contact_name', text: 'Asha' }), null, 'text is the whole title, not a part');
  assert.equal(find(chats, { id: 'conversations_row_contact_name', text_starts: 'Asha', pick: 'bottom' }).text, 'Asha Kumar');
  assert.equal(find(chats, { any: [{ id: 'menuitem_search' }, { desc: 'Search' }] }).id, 'com.whatsapp:id/my_search_bar');
  const chat = uiNodes(fixture('whatsapp-chat').filter((x) => x._when !== 'text').map((x) => (x.id.endsWith('entry') ? { ...x, text: 'Message' } : x)));
  assert.deepEqual(check({ field: { id: 'entry' }, equals: '' }, chat, WA), { ok: true }, 'a field showing only its hint is empty');
  assert.match(check({ field: { id: 'entry' }, equals: 'hi' }, chat, WA).why, /holds "", not "hi"/);
  assert.match(check({ app: SMS }, chat, WA).why, /com\.google\.android\.apps\.messaging is not in front/);
  const bubbles = [...chat, ...uiNodes([{ text: 'old', id: 'com.whatsapp:id/message_text', b: [300, 1800, 1000, 1900] }, { text: 'new', id: 'com.whatsapp:id/message_text', b: [300, 2000, 1000, 2100] }])];
  assert.deepEqual(check({ last: { id: 'message_text' }, equals: 'new' }, bubbles, WA), { ok: true });
  assert.match(check({ last: { id: 'message_text' }, equals: 'old' }, bubbles, WA).why, /the last one .* holds "new"/);
});

await check_('one-time codes: the number called a code, not amounts or accounts', async () => {
  assert.equal(extractOtp('482913 is your OTP for login to Kriya Bank. Do not share it with anyone.').code, '482913');
  assert.equal(extractOtp('Rs 2,500 debited from a/c XX1234. OTP for the next txn: 5521').code, '5521');
  assert.equal(extractOtp('Use 771-390 as your verification code').code, '771390');
  assert.equal(extractOtp('Your order 4471 is out for delivery, ETA 10:55'), null);
  assert.equal(extractOtp('Your login code is in the app'), null);
  const now = Date.parse('2026-11-11T11:00:00');
  assert.equal(parseListTime('10:55', now), Date.parse('2026-11-11T10:55:00'));
  assert.equal(parseListTime('3 min', now), now - 180000);
  assert.equal(parseListTime('Now', now), now);
  assert.equal(parseNewerThan('5m', now), now - 300000);
  assert.throws(() => parseNewerThan('soon', now), /newer_than/);
});

// ---------------------------------------------------------------- whatsapp.open_chat
await check_('whatsapp.open_chat: closes, opens, searches, taps the row titled exactly the contact, checks the header', async () => {
  const { r, w } = await run('whatsapp.open_chat', { contact: 'Asha Kumar' });
  assert.equal(r.status, 'done', r.reason);
  assert.equal(w.state.wa.screen, 'chat');
  assert.equal(w.state.wa.chat, 'Asha Kumar');
  assert.equal(tapsOn(w, 'Asha K Office').length, 0, 'never the other Asha');
  assert.deepEqual(w.state.acted.slice(0, 2).map((s) => s.op), ['close', 'open'], 'closed first');
  assert.equal(w.state.acted.filter((s) => s.op === 'text')[0].text, 'Asha Kumar');
  assert.ok(w.state.acted.every((s) => s.op !== 'tap' || s.expect), 'every tap carries the element the bridge checks (stale refused)');
  assert.match(r.did.join(' | '), /closed com\.whatsapp \| opened com\.whatsapp \| tapped "Ask Meta AI or Search" \| typed "Asha Kumar" \| keyboard hidden \| tapped "Asha Kumar"/);
});

await check_('the list shifted after the keyboard hid: the old place now holds the wrong chat; the macro reads again and taps the right row', async () => {
  // the bug: with the keyboard up "Asha Kumar" is at y 460; once it hides, y 460 is "Asha K Office"
  const up = uiNodes(fixture('whatsapp-search-keyboard'));
  const down = uiNodes(fixture('whatsapp-search'));
  const old = find(up, { id: 'conversations_row_contact_name', text: 'Asha Kumar' });
  const atOld = down.filter((x) => x.click && old.y >= x.b[1] && old.y <= x.b[3])[0];
  assert.equal(down.find((x) => x.text && x.b[1] >= atOld.b[1] && x.b[3] <= atOld.b[3] && x.id.endsWith('contact_name')).text, 'Asha K Office');
  // the keyboard's going takes two more reads to show (hideLag): still the right row
  const { r, w } = await run('whatsapp.open_chat', { contact: 'Asha Kumar' }, { w: world({ fg: WA, hideLag: 2 }) });
  assert.equal(r.status, 'done', r.reason);
  assert.equal(w.state.wa.chat, 'Asha Kumar');
  assert.deepEqual(tapsOn(w, 'Asha K Office'), []);
  const rowTap = w.state.taps.find((t) => t.label === 'Asha Kumar');
  assert.ok(rowTap.y > 560 && rowTap.y < 720, `tapped at the new place (y ${rowTap.y})`);
});

await check_('a stale row (it moved between the read and the tap) is refused by the bridge, read again and tapped right', async () => {
  const w = world({ fg: WA });
  // the list moves once, right after the macro has read it for the tap
  let moved = false;
  const d = driver(w);
  const act = d.act;
  d.act = async (steps, o) => {
    if (!moved && steps[0]?.op === 'tap' && steps[0].expect?.label === 'Asha Kumar') { moved = true; w.state.lag = 0; w.state.wa.kb = true; }
    return act(steps, o);
  };
  const store = fresh();
  const r = await runMacro({ drv: d, store: store.kv(), lookup: (x) => store.get(x) }, store.get('whatsapp.open_chat'), { contact: 'Asha Kumar' });
  assert.equal(r.status, 'done', r.reason);
  assert.equal(w.state.wa.chat, 'Asha Kumar');
  assert.equal(w.state.acted.filter((s) => s.op === 'tap' && s.expect?.label === 'Asha Kumar').length, 2, 'refused once as stale, then tapped');
});

await check_('the search field lost its first characters: it waits for the focus, checks the field and types it again', async () => {
  const { r, w } = await run('whatsapp.open_chat', { contact: 'Asha Kumar' }, { w: world({ fg: WA, dropFirst: 1 }) });
  assert.equal(r.status, 'done', r.reason);
  const typed = w.state.acted.filter((s) => s.op === 'text');
  assert.equal(typed.length, 2, 'typed twice');
  assert.ok(typed.every((s) => s.replace === true), 'the second replaces the field');
  assert.equal(w.state.wa.query, 'Asha Kumar');
  assert.equal(w.state.wa.chat, 'Asha Kumar');
  // it keeps losing them: stops at that step and says what the field holds
  const bad = await run('whatsapp.open_chat', { contact: 'Asha Kumar' }, { w: world({ fg: WA, dropFirst: 9 }) });
  assert.equal(bad.r.status, 'stopped');
  assert.equal(bad.r.step.id, 'type_name');
  assert.match(bad.r.reason, /the field holds "ha Kumar", not "Asha Kumar" after 3 tries/);
  assert.equal(bad.w.state.wa.screen, 'search', 'nothing tapped after it');
});

await check_('a contact that is not there: stops at the step whose expectation failed, with the screen and a screenshot; logged for fixing', async () => {
  const { r, store } = await run('whatsapp.open_chat', { contact: 'Nobody Here' });
  assert.equal(r.status, 'stopped');
  assert.equal(r.step.id, 'hide_keyboard');
  assert.equal(r.step.i, 4);
  assert.match(r.reason, /expected: .*"Nobody Here".* is not on screen/);
  assert.match(r.screenshot, /phone-1\.jpg$/);
  assert.equal(r.pkg, WA);
  assert.ok(r.nodes.some((x) => x.id === `${WA}:id/search_input`), 'the screen where it stopped');
  store.logFailure(r, 'search field = "Nobody Here" · code 482913');
  const f = store.failures('whatsapp.open_chat');
  assert.equal(f.length, 1);
  assert.equal(f[0].stepId, 'hide_keyboard');
  assert.match(f[0].screen, /code ####/, 'digit runs redacted in the log');
});

await check_('a payment / PIN screen on the way: handed to the user, nothing more done', async () => {
  const w = world({ fg: WA });
  // the screen on the way (a read or an act's own observation of it) is a PIN pad
  const o = w.nodes;
  w.nodes = () => (w.state.wa.screen === 'search' ? [{ text: 'Enter your UPI PIN', desc: '', hint: '', id: '', pkg: 'in.org.npci.upiapp', b: [0, 400, 1080, 500] }] : o());
  const { r } = await run('whatsapp.open_chat', { contact: 'Asha Kumar' }, { w });
  assert.equal(r.status, 'hand_to_user');
  assert.match(r.reason, /a PIN \/ CVV screen: the user finishes it/);
  assert.equal(w.state.acted.filter((s) => s.op === 'text').length, 0, 'nothing typed there');
});

// ---------------------------------------------------------------- the send gate
await check_('whatsapp.send_message without an approval: "ready to send" with a screenshot; Send never tapped, nothing sent', async () => {
  const { r, w, d } = await run('whatsapp.send_message', { contact: 'Asha Kumar', text: 'Code 650021' });
  assert.equal(r.status, 'ready_to_send', r.reason);
  assert.equal(r.step.id, 'send');
  assert.equal(r.target, WA);
  assert.match(r.screenshot, /\.jpg$/);
  assert.equal(w.state.wa.entry, 'Code 650021', 'typed and checked');
  assert.deepEqual(w.state.sent, []);
  assert.equal(w.state.taps.filter((t) => /send/i.test(t.label)).length, 0);
  assert.equal(d.calls.checks.length, 0);
});

await check_('with an approval that is not APPROVED: refused, nothing sent', async () => {
  const { r, w, d } = await run('whatsapp.send_message', { contact: 'Asha Kumar', text: 'Code 650021' }, { approvalId: 'ap-pending' });
  assert.equal(r.status, 'refused');
  assert.match(r.reason, /not sent: approval ap-pending is not approved/);
  assert.deepEqual(d.calls.checks, [{ id: 'ap-pending', target: WA }], 'the device_tap check: android-device.send on the package');
  assert.deepEqual(w.state.sent, []);
});

await check_('approved: picks up at the Send button (still ready), taps it with approved:true, checks the sent bubble', async () => {
  const w = world({ fg: WA });
  const store = fresh();
  const first = await run('whatsapp.send_message', { contact: 'Asha Kumar', text: 'Code 650021' }, { w, store });
  assert.equal(first.r.status, 'ready_to_send');
  const before = w.state.acted.length;
  const { r, d } = await run('whatsapp.send_message', { contact: 'Asha Kumar', text: 'Code 650021' }, { w, store, approvalId: 'ap-ok' });
  assert.equal(r.status, 'done', r.reason);
  assert.match(r.did[0], /picked up at step 3/);
  assert.deepEqual(w.state.acted.slice(before).map((s) => s.op), ['tap'], 'only the Send tap: no reopening');
  assert.deepEqual(w.state.sent, [{ to: 'Asha Kumar', text: 'Code 650021' }]);
  assert.deepEqual(d.calls.checks, [{ id: 'ap-ok', target: WA }]);
  assert.equal(await store.kv().get('gate:whatsapp.send_message:[["contact","Asha Kumar"],["text","Code 650021"]]'), null, 'the gate is used up');
});

await check_('approved from scratch (WhatsApp elsewhere): the whole script, then Send; the sent bubble checked', async () => {
  const { r, w } = await run('whatsapp.send_message', { contact: 'Asha K Office', text: 'On my way' }, { w: world({ fg: SMS }), approvalId: 'ap-ok' });
  assert.equal(r.status, 'done', r.reason);
  assert.deepEqual(w.state.sent, [{ to: 'Asha K Office', text: 'On my way' }]);
  assert.equal(w.state.wa.chats['Asha K Office'].at(-1), 'On my way');
});

// b23 (item 95): "stopped at step 3/3 send" although the message was sent: the emptied message field read as text
// "Message" (no hint). A placeholder counts as empty; the new bubble is still checked.
await check_('sent, and the empty message field reads "Message" (no hint): done, not stopped', async () => {
  const { r, w } = await run('whatsapp.send_message', { contact: 'Asha Kumar', text: 'Code 650021' }, { w: world({ fg: WA, placeholder: true }), approvalId: 'ap-ok' });
  assert.equal(r.status, 'done', r.reason);
  assert.deepEqual(w.state.sent, [{ to: 'Asha Kumar', text: 'Code 650021' }]);
  const field = { text: 'Message', hint: '', desc: '', id: `${WA}:id/entry`, edit: true, b: [40, 2180, 880, 2320], x: 460, y: 2250 };
  assert.ok(check({ field: { id: 'entry' }, equals: '' }, [field], WA).ok, 'a placeholder is empty');
  assert.ok(check({ field: { id: 'entry' }, equals: '' }, [{ ...field, text: '\u200bType a message…' }], WA).ok);
  assert.ok(!check({ field: { id: 'entry' }, equals: '' }, [{ ...field, text: 'Code 650021' }], WA).ok, 'the message still in the field is not');
});

await check_('the sent bubble never appears: stops after Send with "expected"', async () => {
  const w = world({ fg: WA });
  const d = driver(w);
  const act = d.act;
  d.act = async (steps, o) => { if (steps[0]?.op === 'tap' && /send/i.test(steps[0].expect?.label ?? '')) { w.state.taps.push({ label: 'Send (dropped)' }); return act([{ op: 'wait' }], o); } return act(steps, o); };
  const { r } = await run('whatsapp.send_message', { contact: 'Asha Kumar', text: 'hello' }, { w, d, approvalId: 'ap-ok' });
  assert.equal(r.status, 'stopped');
  assert.equal(r.step.id, 'send');
  assert.match(r.reason, /expected: the field .* holds "hello", not ""/);
});

await check_('a saved macro that taps Send without a gate is gated all the same', async () => {
  const store = fresh();
  store.save({ app: 'whatsapp', name: 'quick_send', params: { contact: { required: true } }, steps: [
    { call: 'whatsapp.open_chat', with: { contact: '{contact}' } },
    { type: 'hi', into: { id: 'entry' }, keep_keyboard: true },
    { tap: { desc: 'Send' } },
  ] });
  const { r, w } = await run('whatsapp.quick_send', { contact: 'Asha Kumar' }, { store });
  assert.equal(r.status, 'ready_to_send', r.reason);
  assert.deepEqual(w.state.sent, []);
});

// ---------------------------------------------------------------- messages.latest_otp
await check_('messages.latest_otp: the code from the list\'s preview, no chat opened', async () => {
  const { r, w } = await run('messages.latest_otp', { sender_prefix: 'AX-KRIY' }, { w: world({ fg: SMS }) });
  assert.equal(r.status, 'done', r.reason);
  assert.equal(r.outputs.code, '482913');
  assert.equal(r.outputs.code_from, 'AX-KRIYBK');
  assert.deepEqual(w.state.opened, [], 'no conversation opened');
  assert.equal(w.state.taps.length, 0);
});

await check_('messages.latest_otp: a preview without the code opens only that sender\'s chat and reads its newest message', async () => {
  const w = world({ fg: SMS });
  w.sms('VM-KRIYBK', 'Kriya Bank: your one time password for card ending 1234 is 309177 valid for 3 minutes');
  // the preview is cut where the code would be
  const o = w.nodes;
  w.nodes = () => o().map((x) => (x.text?.startsWith('Kriya Bank: your one time password') && x.id.endsWith('conversation_snippet') ? { ...x, text: 'Kriya Bank: your one time password for card…' } : x));
  const { r } = await run('messages.latest_otp', { sender_prefix: 'VM-KRIY' }, { w });
  assert.equal(r.status, 'done', r.reason);
  assert.equal(r.outputs.code, '309177');
  assert.deepEqual(w.state.opened, ['VM-KRIYBK'], 'only the sender\'s own chat');
});

await check_('messages.latest_otp: back to the list from inside a chat; newer_than refuses an older message', async () => {
  const w = world({ fg: SMS });
  w.state.sms.screen = 'thread'; w.state.sms.thread = 'Ravi Menon';
  const ok = await run('messages.latest_otp', { sender_prefix: 'AX-KRIY', newer_than: '10m' }, { w });
  assert.equal(ok.r.status, 'done', ok.r.reason);
  assert.equal(ok.r.outputs.code, '482913');
  const old = await run('messages.latest_otp', { sender_prefix: 'AX-KRIY', newer_than: '2m' }, { w: world({ fg: SMS }) });
  assert.equal(old.r.status, 'stopped');
  assert.match(old.r.reason, /"10:55"\) is older than newer_than/);
  const none = await run('messages.latest_otp', { sender_prefix: 'ZZ-NONE' }, { w: world({ fg: SMS }) });
  assert.equal(none.r.status, 'stopped');
  assert.match(none.r.reason, /starting "ZZ-NONE".* is not on screen/);
});

// ---------------------------------------------------------------- otp_relay
await check_('otp_relay: waits for a code it has not seen, then whatsapp.send_message (gated); the approved run sends that code', async () => {
  const store = fresh();
  const w = world({ fg: WA });
  // the code on the phone is already seen; a new one arrives after a few polls
  await store.kv().set('seen:otp:AX-KRIY', { value: '482913', at: 0 });
  let polls = 0;
  const d = driver(w);
  const act = d.act;
  d.act = async (steps, o) => { if (steps[0]?.op === 'open' && steps[0].pkg === SMS && ++polls === 3) w.sms('AX-KRIYBK', '650021 is your OTP for login to Kriya Bank.', 'Now'); return act(steps, o); };
  const first = await run('otp_relay', { sender_prefix: 'AX-KRIY', contact: 'Asha Kumar', wait_s: '60' }, { w, d, store });
  assert.equal(first.r.status, 'ready_to_send', first.r.reason);
  assert.equal(first.r.outputs.code, '650021');
  assert.match(first.r.step.via, /otp\.relay step 2/);
  assert.equal(w.state.wa.entry, '650021');
  assert.deepEqual(w.state.sent, []);
  assert.equal(polls, 3);
  // the approved run: the same code, picked up at Send, sent and checked; no new wait
  const second = await run('otp_relay', { sender_prefix: 'AX-KRIY', contact: 'Asha Kumar' }, { w, d, store, approvalId: 'ap-ok' });
  assert.equal(second.r.status, 'done', second.r.reason);
  assert.deepEqual(w.state.sent, [{ to: 'Asha Kumar', text: '650021' }]);
  assert.equal(polls, 3, 'no new polling');
  assert.equal(await store.kv().get('pending:otp:AX-KRIY'), null);
  // and the next run waits for a newer one than 650021: none comes
  const third = await run('otp_relay', { sender_prefix: 'AX-KRIY', contact: 'Asha Kumar', wait_s: '9' }, { w, d, store });
  assert.equal(third.r.status, 'stopped');
  assert.match(third.r.reason, /no new code from messages\.latest_otp within 9 s/);
});

await check_('otp_relay with nothing seen before: the code already there is the baseline, the next new one is relayed', async () => {
  const store = fresh();
  const w = world({ fg: SMS });
  let polls = 0;
  const d = driver(w);
  const act = d.act;
  d.act = async (steps, o) => { if (steps[0]?.op === 'open' && steps[0].pkg === SMS && ++polls === 2) w.sms('AX-KRIYBK', 'OTP 118822 for Kriya Bank'); return act(steps, o); };
  const { r } = await run('otp_relay', { sender_prefix: 'AX-KRIY', contact: 'Asha Kumar' }, { w, d, store });
  assert.equal(r.status, 'ready_to_send', r.reason);
  assert.equal(r.outputs.code, '118822');
});

// ---------------------------------------------------------------- the store
await check_('store: save a macro (versioned, history kept), list it, built-ins only replaced with replace', async () => {
  const s = fresh();
  const steps = [{ open: '{package}' }, { tap: { text: 'Status' }, expect: { visible: { text: 'My status' } } }];
  const a = s.save({ app: 'whatsapp', name: 'status', steps });
  assert.equal(a.version, 1);
  assert.equal(a.package, WA, 'the app\'s package from its built-in file');
  const b = s.save({ app: 'whatsapp', name: 'status', steps: [...steps, { back: true }] });
  assert.equal(b.version, 2);
  assert.ok(fs.existsSync(path.join(s.dir, 'history', 'whatsapp.status.v1.json')));
  assert.equal(s.get('whatsapp.status').steps.length, 3);
  assert.throws(() => s.save({ app: 'whatsapp', name: 'open_chat', steps }), /is built in: give replace: true/);
  const c = s.save({ app: 'whatsapp', name: 'open_chat', steps, params: { contact: { required: true } }, replace: true });
  assert.equal(c.version, 2);
  assert.ok(s.all().get('whatsapp.open_chat').shadows);
  assert.throws(() => s.save({ app: 'whatsapp', name: 'bad', steps: [{ tap: { x: 1, y: 2 } }] }), /no coordinates/);
});

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
