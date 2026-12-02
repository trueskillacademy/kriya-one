// lib/ui.mjs and the parsing half of lib/act.mjs: a uiautomator dump (in the shape Android 17 writes it) → elements,
// the compact listing device_read returns, text matching for the grounding fallback, what is under a point, the
// outward-step check that asks for an approval, and how plain-words instructions split into steps.
// Usage: node test/ui-test.mjs
import assert from 'node:assert/strict';
import { parseStep, steps } from '../lib/act.mjs';
import { compact, elementAt, findByText, imeShown, isActionLabel, isOutward, label, parseDump, tapElement, visibleName } from '../lib/ui.mjs';
import { elements } from '../lib/observe.mjs';

let failed = 0;
const check = async (what, fn) => {
  try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); }
};

const node = (a, kids = '') => `<node index="0" text="${a.text ?? ''}" resource-id="${a.id ?? ''}" class="${a.cls ?? 'android.widget.TextView'}" package="${a.pkg ?? 'com.example.chat'}" content-desc="${a.desc ?? ''}" checkable="${a.checkable ?? false}" checked="${a.checked ?? false}" clickable="${a.click ?? false}" enabled="${a.enabled ?? true}" focusable="false" focused="${a.focused ?? false}" scrollable="false" long-clickable="false" password="${a.password ?? false}" selected="false" bounds="${a.b}"${kids ? `>${kids}</node>` : ' />'}`;
const XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${node({ cls: 'android.widget.FrameLayout', b: '[0,0][720,1280]' }, [
  node({ text: 'Chats', b: '[24,100][200,150]' }),
  node({ desc: 'Search', cls: 'android.widget.ImageButton', click: true, b: '[600,96][680,160]' }),
  node({ text: 'Alice &amp; Bob', b: '[24,200][400,250]' }),
  node({ cls: 'android.widget.LinearLayout', click: true, b: '[0,300][720,400]' }, node({ text: 'Weekend plans', b: '[24,320][400,370]' })),
  node({ text: '', id: 'com.example.chat:id/entry', cls: 'android.widget.EditText', click: true, focused: true, b: '[24,1100][600,1180]' }),
  node({ desc: 'Send', id: 'com.example.chat:id/send', cls: 'android.widget.ImageButton', click: true, b: '[620,1100][700,1180]' }),
  node({ text: 'Dark theme', cls: 'android.widget.Switch', checkable: true, checked: true, click: true, b: '[24,500][700,560]' }),
  node({ text: 'hunter2', cls: 'android.widget.EditText', password: true, b: '[24,600][700,660]' }),
  node({ text: 'Zero size', b: '[10,10][10,10]' }),
  node({ text: 'Chats', b: '[24,100][200,150]' }),
].join(''))}</hierarchy>`;

const nodes = parseDump(XML);

await check('parseDump: every node with its bounds, centre, flags; entities decoded', () => {
  assert.equal(nodes.length, 12);
  const ab = nodes.find((n) => n.text === 'Alice & Bob');
  assert.ok(ab);
  assert.deepEqual([ab.x, ab.y], [212, 225]);
  const send = nodes.find((n) => n.desc === 'Send');
  assert.equal(send.click, true);
  assert.equal(nodes.find((n) => n.cls.endsWith('EditText') && !n.password).edit, true);
  assert.equal(nodes.find((n) => n.text === 'Dark theme').checked, true);
  assert.ok(nodes.find((n) => n.text === 'Weekend plans').depth > nodes.find((n) => n.cls.endsWith('LinearLayout')).depth);
});

await check('compact: one row per visible label with its kind and point; duplicates, zero-size and passwords handled', () => {
  const c = compact(nodes);
  const rows = c.text.split('\n');
  assert.equal(c.pkg, 'com.example.chat');
  assert.ok(rows.includes('Search [button] @640,128'), rows.join('|'));
  assert.ok(rows.includes('Send [button] @660,1140'));
  assert.ok(rows.includes('(empty entry) [field, focused] @312,1140'));
  assert.ok(rows.includes('Dark theme [on] @362,530'));
  assert.ok(rows.some((r) => r.startsWith('••••')));
  assert.ok(!c.text.includes('hunter2'));
  assert.ok(!c.text.includes('Zero size'));
  assert.equal(rows.filter((r) => r.startsWith('Chats')).length, 1);
});

await check('compact: query filters rows; max cuts with a count of the rest', () => {
  assert.equal(compact(nodes, { query: 'weekend' }).text, 'Weekend plans @212,345');
  assert.equal(compact(nodes, { query: 'nothing-like-this' }).text, '(nothing on screen matches)');
  const small = compact(nodes, { max: 60 });
  assert.match(small.text, /\[… \d+ more rows\]$/);
});

await check('findByText: exact label first; quoted text; fields for "type into"; ids as a last resort', () => {
  assert.equal(label(findByText(nodes, 'the Send button')[0].node), 'Send');
  assert.equal(label(findByText(nodes, 'tap "Weekend plans"')[0].node), 'Weekend plans');
  assert.equal(findByText(nodes, 'the message field', { wantEdit: true })[0].node.id, 'com.example.chat:id/entry');
  assert.equal(findByText(nodes, 'entry box')[0].node.id, 'com.example.chat:id/entry');
  assert.equal(findByText(nodes, 'the Pay button').length, 0);
});

await check('elementAt: the smallest labelled element; a text-less row named by the text inside it', () => {
  assert.equal(label(elementAt(nodes, 650, 1150)), 'Send');
  assert.equal(label(elementAt(nodes, 600, 350)), 'Weekend plans'); // the clickable row, named by its text
  assert.equal(elementAt(nodes, 5000, 5000), null);
});

await check('b23: choosing a payment METHOD is navigation (Blinkit "PAY USING"); the final pay button stays gated', () => {
  for (const l of ['PAY USING', 'Pay using Google Pay UPI', 'Google Pay UPI', 'PhonePe UPI', 'Payment methods', 'Payment options', 'Add new UPI ID', 'Choose payment method', 'Other UPI apps', 'Change payment method', 'Cash on delivery']) assert.equal(isOutward('', l), false, l);
  for (const l of ['Pay', 'Pay ₹245', 'Pay Now', 'UPI Pay', 'Proceed to pay', 'Pay with UPI', 'Place order', 'Pay ₹245 using Google Pay UPI', 'Confirm payment', 'Send']) assert.equal(isOutward('', l), true, l);
  assert.equal(isOutward('tap PAY USING', ''), false);
  assert.equal(isOutward('tap Pay now', ''), true);
});

await check('isOutward: send/pay/post/order taps need an approval; reading, typing, cancelling do not', () => {
  for (const [what, target] of [['tap Send', 'Send'], ['tap the blue button', 'Pay ₹499'], ['tap it', 'Place order'], ['tap', 'Post'], ['click Proceed to pay', ''], ['tap the arrow', 'Transfer money'], ['tap', 'Call']]) assert.equal(isOutward(what, target), true, `${what} / ${target}`);
  for (const [what, target] of [['tap Settings', 'Settings'], ['type "send me the menu" into the message box', ''], ['tap Cancel', 'Cancel'], ['scroll down to the Pay section', ''], ['tap', 'Not now'], ['open the share screen', '']]) assert.equal(isOutward(what, target), false, `${what} / ${target}`);
});

await check('steps and parseStep: then-joined steps, keys, typing, scroll/swipe, open, long press, wait', () => {
  assert.deepEqual(steps("tap the search box then type 'pizza' and press enter"), ['tap the search box', "type 'pizza'", 'press enter']);
  assert.deepEqual(parseStep("type 'hello world' into the message box"), { op: 'type', text: 'hello world', target: 'the message box' });
  assert.deepEqual(parseStep('press back'), { op: 'key', key: 'back' });
  assert.deepEqual(parseStep('go home'), { op: 'key', key: 'home' });
  assert.deepEqual(parseStep('scroll down 3 times'), { op: 'scroll', dir: 'down', times: 3 });
  assert.deepEqual(parseStep('swipe left'), { op: 'swipe', dir: 'left', times: 1 });
  assert.deepEqual(parseStep('open WhatsApp'), { op: 'open', app: 'WhatsApp' });
  assert.deepEqual(parseStep('open the menu'), { op: 'tap', target: 'open the menu' });
  assert.deepEqual(parseStep('long press the first photo'), { op: 'long', target: 'the first photo' });
  assert.deepEqual(parseStep('wait 2 seconds'), { op: 'wait', secs: 2 });
  assert.deepEqual(parseStep('the Login button'), { op: 'tap', target: 'the Login button' });
  assert.deepEqual(parseStep('search for dgx spark'), { op: 'search', text: 'dgx spark' });
});

await check('b16: the keyboard is up only when the system says so (no Back on a stale IME flag)', () => {
  assert.equal(imeShown('  mInputShown=true\n'), true);
  assert.equal(imeShown('  mInputShown=false\n    mIsInputViewShown=true\n    isInputViewShown=true\n'), false); // the WhatsApp case
  assert.equal(imeShown('  mIsInputViewShown=true\n  mWindowVisible=true\n'), true);
  assert.equal(imeShown('  mIsInputViewShown=true\n  mWindowVisible=false\n'), false);
  assert.equal(imeShown(''), false);
});

await check('b16: a tap is judged by the element it lands on (a chat row by its title), named by its visible text', () => {
  const N = (a) => ({ text: '', desc: '', hint: '', id: '', cls: 'android.widget.TextView', pkg: 'com.whatsapp', click: false, edit: false, check: false, enabled: true, depth: 2, ...a, x: (a.b[0] + a.b[2]) / 2, y: (a.b[1] + a.b[3]) / 2 });
  const nodes = [
    N({ cls: 'android.widget.LinearLayout', click: true, b: [0, 240, 1080, 440], depth: 1 }),
    N({ desc: 'Asha', cls: 'android.widget.ImageView', b: [30, 260, 190, 420] }),
    N({ text: 'Asha', b: [220, 260, 800, 330] }), N({ text: '10:42', b: [900, 260, 1050, 330] }), N({ text: 'Missed voice call', b: [220, 330, 900, 420] }),
    N({ desc: 'Video call', cls: 'android.widget.ImageButton', click: true, b: [820, 100, 920, 200], depth: 1 }),
    N({ desc: 'Pay now', cls: 'android.widget.Button', click: true, b: [600, 1920, 900, 2000], depth: 1 }), N({ text: '₹120', b: [700, 1930, 800, 1990] }),
    N({ desc: 'Submit', cls: 'android.widget.Button', click: true, b: [40, 1920, 560, 2040], depth: 1 }), N({ text: 'Add to cart', b: [180, 1950, 420, 2010], depth: 1 }),
  ];
  const row = tapElement(nodes, 540, 375);
  assert.equal(row.el.text, 'Asha');
  assert.deepEqual(row.names, []); // b22: a chat row only opens the chat: nothing of it is judged (Asha is no action)
  assert.ok(!row.names.some((n) => isOutward('', n)));
  assert.ok(tapElement(nodes, 870, 150).names.some((n) => isOutward('', n)), 'Video call');
  assert.ok(tapElement(nodes, 750, 1960).names.some((n) => isOutward('', n)), 'a Pay button over "₹120"');
  const cart = tapElement(nodes, 300, 1980);
  assert.equal(cart.el.text, 'Add to cart');
  assert.equal(visibleName(nodes, nodes[8]), 'Add to cart');
  assert.ok(!cart.names.some((n) => isOutward('', n)));
});

// b22 (item 91): the WhatsApp chat row "C&C  Payment Approvals Request" was refused as a send/pay (by text and by
// [10]): its name has "Payment" in it, but opening a chat is navigation. A list or card row is judged only by whether
// its title reads as an action (an imperative "Pay ₹499", "Slide to Pay", "Place order"), not by a word in a name.
await check('b22: a chat-list row (and its avatar) named "C&C Payment Approvals Request" opens the chat; Send / Pay / Place order / Slide to Pay stay guarded', async () => {
  const N = (a) => ({ text: '', desc: '', hint: '', id: '', cls: 'android.widget.TextView', pkg: 'com.whatsapp', click: false, edit: false, check: false, enabled: true, depth: 3, ...a, x: (a.b[0] + a.b[2]) / 2, y: (a.b[1] + a.b[3]) / 2 });
  const nodes = [
    N({ cls: 'android.widget.FrameLayout', b: [0, 0, 1080, 2400], depth: 0 }),
    // the bug's row [10]: "C&C Payment Approvals Request 9:41 pm Pranay Soni: Done …", and its avatar button
    N({ cls: 'android.widget.RelativeLayout', id: 'com.whatsapp:id/contact_row_container', click: true, b: [0, 1500, 1080, 1660], depth: 1 }),
    N({ cls: 'android.widget.ImageView', id: 'com.whatsapp:id/contact_photo', desc: 'C&C  Payment Approvals Request', click: true, b: [30, 1515, 160, 1645], depth: 2 }),
    N({ id: 'com.whatsapp:id/conversations_row_contact_name', text: 'C&C  Payment Approvals Request', b: [200, 1520, 800, 1580], depth: 2 }),
    N({ id: 'com.whatsapp:id/conversations_row_date', text: '9:41 pm', b: [880, 1520, 1060, 1570], depth: 2 }),
    N({ id: 'com.whatsapp:id/msg_from_tv', text: 'Pranay Soni: ', b: [200, 1590, 420, 1640], depth: 2 }),
    N({ id: 'com.whatsapp:id/single_msg_tv', text: 'Done …', b: [420, 1590, 900, 1640], depth: 2 }),
    // a contact row named with "Order", and a list item "Payments" that opens a settings screen
    N({ cls: 'android.widget.RelativeLayout', id: 'com.whatsapp:id/contact_row_container', click: true, b: [0, 1680, 1080, 1840], depth: 1 }),
    N({ text: 'Order Updates', b: [200, 1700, 800, 1760], depth: 2 }), N({ text: 'Your order is out for delivery', b: [200, 1770, 900, 1820], depth: 2 }),
    N({ cls: 'android.widget.LinearLayout', click: true, b: [0, 1860, 1080, 1980], depth: 1 }),
    N({ text: 'Payments', b: [200, 1870, 800, 1920], depth: 2 }), N({ text: 'History, payment methods', b: [200, 1925, 900, 1970], depth: 2 }),
    // true positives: WhatsApp's Send icon, a UPI Pay button, Swiggy's Place order and Slide to Pay (buttons and
    // cards with a price inside)
    N({ cls: 'android.widget.ImageButton', id: 'com.whatsapp:id/send', desc: 'Send', click: true, b: [940, 2200, 1060, 2320], depth: 1 }),
    N({ cls: 'android.widget.Button', text: 'UPI Pay', id: 'com.whatsapp:id/upi_pay', click: true, b: [40, 2200, 400, 2300], depth: 1 }),
    N({ cls: 'android.widget.Button', click: true, b: [40, 100, 1040, 220], depth: 1, pkg: 'in.swiggy.android' }),
    N({ text: '₹499', b: [80, 120, 300, 200], pkg: 'in.swiggy.android', depth: 2 }), N({ text: 'Place order', b: [600, 120, 1000, 200], pkg: 'in.swiggy.android', depth: 2 }),
    N({ cls: 'android.view.View', click: true, b: [40, 240, 1040, 360], depth: 1, pkg: 'in.swiggy.android' }),
    N({ text: 'Slide to Pay', b: [300, 260, 700, 340], pkg: 'in.swiggy.android', depth: 2 }), N({ text: '₹499', b: [800, 260, 1000, 340], pkg: 'in.swiggy.android', depth: 2 }),
  ];
  const out = (te) => te.names.some((n) => isOutward('', n));
  // by coordinates and by text: the row (title, preview, time) and the avatar open the chat
  for (const [x, y] of [[540, 1550], [600, 1615], [970, 1545], [95, 1580]]) assert.ok(!out(tapElement(nodes, x, y)), `chat row at ${x},${y}: ${tapElement(nodes, x, y).names}`);
  const byText = findByText(nodes, 'C&C  Payment Approvals Request')[0];
  assert.ok(byText && !out(tapElement(nodes, byText.node.x, byText.node.y)), 'by text');
  assert.ok(!out(tapElement(nodes, 540, 1730)), 'a contact row "Order Updates"');
  assert.ok(!out(tapElement(nodes, 540, 1900)), 'a list item "Payments" that opens a screen');
  // by [n]: device_read's rows judge nothing outward on the chat row or its avatar
  const { rows } = elements(nodes);
  const chat = rows.filter((r) => /C&C/.test(`${r.name} ${r.vis}`));
  assert.ok(chat.length >= 1, 'the chat row is listed');
  for (const r of chat) assert.ok(!r.judge.some((j) => isOutward('', j)), `[n] row ${r.name}: ${r.judge}`);
  // true positives stay blocked, by coordinates and by [n]
  for (const [x, y, what] of [[1000, 2260, 'Send'], [200, 2250, 'UPI Pay'], [540, 160, 'Place order'], [800, 160, 'Place order (its caption)'], [540, 300, 'Slide to Pay']]) assert.ok(out(tapElement(nodes, x, y)), what);
  for (const re of [/Send/, /UPI Pay/, /Place order/, /Slide to Pay/]) assert.ok(rows.some((r) => re.test(`${r.name} ${r.vis}`) && r.judge.some((j) => isOutward('', j))), `[n] ${re}`);
  assert.equal(isActionLabel('C&C  Payment Approvals Request'), false);
  for (const l of ['Payments', 'Order Updates', 'Send Anywhere Support'.replace('Send ', 'Sender ')]) assert.equal(isActionLabel(l), false, l);
  for (const l of ['Send', 'Pay ₹499', 'Slide to Pay', 'Swipe to pay', 'Place order', 'Proceed to pay', 'Transfer money', 'Post', 'Video call', 'UPI Pay']) assert.equal(isActionLabel(l), true, l);
});

await check('b22: device_act "tap C&C Payment Approvals Request" opens the chat; "tap Send" still asks', async () => {
  const { act } = await import('../lib/act.mjs');
  const N = (a) => ({ text: '', desc: '', hint: '', id: '', cls: 'android.widget.TextView', pkg: 'com.whatsapp', click: false, edit: false, check: false, enabled: true, depth: 2, ...a, x: (a.b[0] + a.b[2]) / 2, y: (a.b[1] + a.b[3]) / 2 });
  const nodes = [
    N({ cls: 'android.widget.RelativeLayout', click: true, b: [0, 1500, 1080, 1660], depth: 1 }),
    N({ text: 'C&C  Payment Approvals Request', b: [200, 1520, 800, 1580] }), N({ text: '9:41 pm', b: [880, 1520, 1060, 1570] }), N({ text: 'Pranay Soni: Done …', b: [200, 1590, 900, 1640] }),
    N({ cls: 'android.widget.ImageButton', desc: 'Send', click: true, b: [940, 2200, 1060, 2320], depth: 1 }),
  ];
  const taps = [];
  const dev = { dump: async () => nodes, screenSize: async () => ({ w: 1080, h: 2400 }), screenshot: async () => { throw new Error('no vision here'); }, tap: async (x, y) => taps.push([x, y]), longPress: async () => {} };
  const asked = [];
  const approve = async (a) => { asked.push(a.what); };
  await act(dev, 'tap C&C Payment Approvals Request', { approve });
  assert.deepEqual(asked, [], 'the chat row');
  assert.equal(taps.length, 1);
  await act(dev, 'tap Send', { approve });
  assert.deepEqual(asked, ['tap Send']);
});

console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
