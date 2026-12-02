// Kriya b21: invisible characters in phone macros (lib/macros.mjs). The first real whatsapp.send_message stopped at
// type_name because WhatsApp's search field held U+200B + "Chinnu". Zero-width and bidi / format characters
// (U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069, U+FEFF) are dropped, NBSP is a space, and the text is
// trimmed on BOTH sides (the screen and the macro) in every text check: field equals / contains, visible / gone, last,
// selectors (element names, the row whose title is the contact), the type step's read-back, one-time codes. The send
// guard still sees "Send" behind an invisible character.
// Usage: node test/macro-zw-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, cleanText, extractOtp, find, runMacro } from '../lib/macros.mjs';
import { MacroStore } from '../lib/macrostore.mjs';
import { WA, driver, uiNodes, world } from './macro-world.mjs';

let failed = 0;
const t = async (what, fn) => { try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'android-macros-zw-'));
let k = 0;
const fresh = () => new MacroStore(path.join(tmp, `s${++k}`));
const field = (text, extra = {}) => uiNodes([{ text, hint: 'Ask Meta AI or Search', id: 'com.whatsapp:id/search_input', edit: true, focus: true, b: [100, 200, 900, 280], ...extra }]);

await t('cleanText: zero-width, bidi and format characters dropped, NBSP a space, trimmed', async () => {
  assert.equal(cleanText('​Chinnu'), 'Chinnu');
  assert.equal(cleanText('‪Asha Kumar‬ '), 'Asha Kumar');
  assert.equal(cleanText('﻿⁦Asha⁩‍ ⁠'), 'Asha');
  assert.equal(cleanText('‎‏‭‮⁡⁢⁣⁤‌'), '');
  assert.equal(cleanText('two  words'), 'two words');
});

await t('a zero-width-prefixed field matches field equals (the Chinnu stop)', async () => {
  const ns = field('​Chinnu');
  assert.deepEqual(check({ field: { id: 'search_input' }, equals: 'Chinnu' }, ns, WA), { ok: true });
  assert.deepEqual(check({ field: { id: 'search_input' }, contains: 'Chin' }, ns, WA), { ok: true });
  // both sides: the macro's own text may carry them too
  assert.deepEqual(check({ field: { id: 'search_input' }, equals: '‪Chinnu‬ ' }, field('Chinnu'), WA), { ok: true });
  // still exact: a different name does not match
  assert.equal(check({ field: { id: 'search_input' }, equals: 'Chinnu' }, field('​Chinnu K'), WA).ok, false);
  assert.equal(check({ field: { id: 'search_input' }, equals: 'Chinn' }, ns, WA).ok, false);
});

await t('a field holding only an invisible character counts as empty (equals "")', async () => {
  assert.deepEqual(check({ field: { id: 'search_input' }, equals: '' }, field('​'), WA), { ok: true });
  assert.deepEqual(check({ field: { id: 'search_input' }, equals: '' }, field('​', { hint: '​' }), WA), { ok: true });
});

await t('selectors and visible / gone / last ignore invisible characters (element names)', async () => {
  const ns = uiNodes([
    { text: '‪Asha Kumar‬', id: 'com.whatsapp:id/conversations_row_contact_name', b: [0, 300, 1000, 400] },
    { text: '﻿Asha K Office ', id: 'com.whatsapp:id/conversations_row_contact_name', b: [0, 400, 1000, 500] },
    { text: '', desc: '‎Send', id: 'com.whatsapp:id/send', click: true, b: [950, 2200, 1050, 2300] },
    { text: 'Hello⁠', id: 'com.whatsapp:id/message_text', b: [300, 2000, 1000, 2100] },
  ]);
  assert.equal(find(ns, { id: 'conversations_row_contact_name', text: 'Asha Kumar' })?.y, 350);
  assert.equal(find(ns, { id: 'conversations_row_contact_name', text: 'Asha K Office' })?.y, 450);
  assert.equal(find(ns, 'Asha Kumar')?.y, 350);
  assert.equal(find(ns, { text_starts: 'Asha K' })?.y, 350);
  assert.equal(find(ns, { desc: 'Send' })?.x, 1000);
  assert.deepEqual(check({ visible: { text: '​Asha Kumar' } }, ns, WA), { ok: true });
  assert.equal(check({ gone: { text: 'Asha Kumar' } }, ns, WA).ok, false);
  assert.deepEqual(check({ last: { id: 'message_text' }, equals: 'Hello' }, ns, WA), { ok: true });
  // contact matching stays exact: "Asha" is not "Asha Kumar"
  assert.equal(find(ns, { id: 'conversations_row_contact_name', text: 'Asha' }), null);
});

await t('one-time codes behind invisible characters', async () => {
  assert.equal(extractOtp('⁨482913⁩ is your OTP')?.code, '482913');
  assert.equal(extractOtp('Your code is​ 77-31-90')?.code, '773190');
});

await t('whatsapp.open_chat end to end when WhatsApp adds U+200B to the field and wraps the names', async () => {
  const w = world({ fg: WA, zw: true });
  const s = fresh();
  const r = await runMacro({ drv: driver(w), store: s.kv(), lookup: (x) => s.get(x) }, s.get('whatsapp.open_chat'), { contact: 'Asha Kumar' });
  assert.equal(r.status, 'done', `${r.reason} (${r.step?.id})`);
  assert.equal(w.state.wa.chat, 'Asha Kumar', 'the exact row, not "Asha K Office"');
});

await t('whatsapp.send_message with invisible characters still stops at the send gate (nothing sent), then sends when approved', async () => {
  const w = world({ fg: WA, zw: true });
  const s = fresh();
  const ctx = (approvalId) => ({ drv: driver(w), store: s.kv(), approvalId, lookup: (x) => s.get(x) });
  const r1 = await runMacro(ctx(null), s.get('whatsapp.send_message'), { contact: 'Asha Kumar', text: 'On my way' });
  assert.equal(r1.status, 'ready_to_send', `${r1.reason} (${r1.step?.id})`);
  assert.equal(w.state.sent.length, 0);
  const r2 = await runMacro(ctx('ap-ok'), s.get('whatsapp.send_message'), { contact: 'Asha Kumar', text: 'On my way' });
  assert.equal(r2.status, 'done', r2.reason);
  assert.deepEqual(w.state.sent, [{ to: 'Asha Kumar', text: 'On my way' }]);
});

await t('the send guard sees "Send" behind an invisible character (an ungated tap on it still stops)', async () => {
  const ns = uiNodes([{ text: '​Send', id: 'com.example:id/go', click: true, b: [0, 0, 200, 100] }]);
  const drv = {
    now: () => 0, sleep: async () => {},
    dump: async () => ({ nodes: ns, pkg: 'com.example' }),
    act: async () => { throw new Error('nothing may be tapped'); },
    screenshot: async () => '/tmp/x.jpg',
  };
  const m = { app: 'demo', name: 'go', package: 'com.example', version: 1, params: {}, steps: [{ tap: { id: 'go' } }] };
  const r = await runMacro({ drv, store: null, lookup: () => null }, m, {});
  assert.equal(r.status, 'ready_to_send');
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
