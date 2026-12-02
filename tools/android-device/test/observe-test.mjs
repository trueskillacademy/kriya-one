// lib/observe.mjs: numbered elements (device_read), [n] refs, and the "→ what changed" line. Fakes only.
// Usage: node test/observe-test.mjs
import assert from 'node:assert/strict';
import { elements, refOf, whatChanged } from '../lib/observe.mjs';
import { parseDump } from '../lib/ui.mjs';

let failed = 0;
const check = async (what, fn) => { try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); } };
const n = (a) => `<node index="0" text="${a.text ?? ''}" resource-id="${a.id ?? ''}" class="${a.cls ?? 'android.widget.TextView'}" package="com.grofers.customerapp" content-desc="${a.desc ?? ''}" hint="${a.hint ?? ''}" checkable="${!!a.check}" checked="${!!a.checked}" clickable="${!!a.click}" enabled="true" focusable="false" focused="${!!a.focus}" scrollable="${!!a.scroll}" long-clickable="false" password="false" selected="false" bounds="${a.b}"${a.kids ? `>${a.kids}</node>` : ' />'}`;
const SCREEN = `<?xml version='1.0' ?><hierarchy rotation="0">${n({ cls: 'android.widget.FrameLayout', b: '[0,0][1080,2400]', kids:
  n({ cls: 'android.widget.EditText', id: 'com.grofers.customerapp:id/search', hint: 'Search &quot;milk&quot;', text: 'dal', click: true, focus: true, b: '[40,200][1040,320]' }) +
  n({ cls: 'androidx.recyclerview.widget.RecyclerView', scroll: true, b: '[0,400][1080,2000]', kids:
    n({ cls: 'android.view.ViewGroup', click: true, b: '[20,420][520,900]', kids: n({ text: 'Havells 9W LED Bulb', b: '[40,440][500,500]' }) + n({ text: '₹99', b: '[40,520][200,580]' }) + n({ cls: 'android.widget.Button', text: 'ADD', click: true, b: '[300,800][500,880]' }) }) +
    n({ text: 'Delivery in 9 minutes', b: '[20,950][800,1000]' }) }) +
  n({ cls: 'android.widget.FrameLayout', b: '[140,1000][940,1600]', kids: n({ text: 'Get ₹100 off', b: '[200,1100][800,1180]' }) + n({ cls: 'android.widget.ImageView', id: 'com.grofers.customerapp:id/iv_close', click: true, b: '[860,1010][930,1080]' }) }) +
  n({ cls: 'android.widget.Switch', text: 'Wi-Fi', check: true, checked: true, click: true, b: '[40,2100][1040,2200]' }) })}</hierarchy>`;

await check('numbered rows: fields with value, cards named by their text, buttons in context, unlabelled icons placed', () => {
  const r = elements(parseDump(SCREEN), { screen: { w: 1080, h: 2400 } });
  const lines = r.text.split('\n');
  assert.equal(lines[0], '[1] search field "Search "milk"" = "dal" (focused) @540,260');
  assert.match(lines[1], /^\[2\] list \(scrolls\) "Delivery in 9 minutes" @540,1200$/);
  assert.equal(lines[2], '[3] card "Havells 9W LED Bulb ₹99" @270,660');
  assert.equal(lines[3], '[4] button "ADD" @400,840 · in: card "Havells 9W LED Bulb ₹99"');
  assert.ok(lines.includes('[5] text "Delivery in 9 minutes" @410,975'), r.text);
  const icon = lines.find((l) => /icon/.test(l));
  assert.equal(icon, '[7] icon (no label · id iv close · top-right of the pop-up · near "Get ₹100 off") @895,1045');
  assert.ok(lines.includes('[8] switch "Wi-Fi" (on) @540,2150'), r.text);
  assert.equal(r.rows.find((x) => x.n === 4).x, 400);
  assert.equal(r.pkg, 'com.grofers.customerapp');
  assert.equal(elements(parseDump(SCREEN), { query: 'add' }).text, '[4] button "ADD" @400,840 · in: card "Havells 9W LED Bulb ₹99"', 'query keeps the numbers');
});

await check('[n] refs', () => {
  assert.equal(refOf('[12]'), 12);
  assert.equal(refOf(' #3 '), 3);
  assert.equal(refOf('element 7'), 7);
  assert.equal(refOf('the Add button'), null);
  assert.equal(refOf('[12] and more'), null);
});

await check('what changed: order-insensitive, app switch, nothing changed', () => {
  const a = elements(parseDump(SCREEN));
  const shuffled = { ...a, rows: [...a.rows].reverse() };
  assert.equal(whatChanged(a, shuffled), '→ nothing changed on screen');
  const b = elements(parseDump(SCREEN.replace('Get ₹100 off', 'Cart (1)').replace('text="ADD"', 'text="1"')));
  assert.equal(whatChanged(a, b), '→ what changed: +2 ("1", "Cart (1)"); −2 ("ADD", "Get ₹100 off")');
  assert.match(whatChanged({ rows: [], pkg: 'a.b' }, { rows: [], pkg: 'c.d' }), /app a\.b → c\.d/);
  assert.equal(whatChanged(null, b), '');
});

await check('b16: the accessibility chooser ("Tap a feature to start using it") is not numbered and not a change', () => {
  const sys = (a) => n(a).replace('package="com.grofers.customerapp"', 'package="com.android.systemui"');
  const chooser = sys({ cls: 'android.widget.FrameLayout', b: '[0,1400][1080,2400]', kids: sys({ text: 'Tap a feature to start using it', b: '[60,1460][1020,1540]' }) + sys({ text: 'Kriya agent mode', click: true, b: '[60,1600][1020,1700]' }) + sys({ cls: 'android.widget.Button', text: 'Done', click: true, b: '[800,2250][1020,2350]' }) });
  const plain = elements(parseDump(SCREEN), { screen: { w: 1080, h: 2400 } });
  const over = elements(parseDump(SCREEN.replace('</hierarchy>', `${chooser}</hierarchy>`)), { screen: { w: 1080, h: 2400 } });
  assert.equal(over.text, plain.text);
  assert.doesNotMatch(over.text, /Tap a feature|Kriya agent mode/);
  assert.equal(whatChanged(plain, over), '→ nothing changed on screen');
  // an app's own text that says the same thing stays
  const own = elements(parseDump(SCREEN.replace('Delivery in 9 minutes', 'Tap a feature to start using it')), { screen: { w: 1080, h: 2400 } });
  assert.match(own.text, /Tap a feature to start using it/);
});

console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
