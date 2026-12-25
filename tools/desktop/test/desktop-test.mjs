// The desktop tool (lib/desktop.mjs, lib/observe.mjs, lib/guard.mjs) against a fake upa whose desktop_link answers
// like Kriya Host with a fake AT-SPI tree: the numbered read, clicks by [n] / text / vision / x, y, typing, keys,
// the approval guard (send / pay / delete / install, Enter in a chat app), the host's refusals (user took control,
// locked, password, stale), the screenshot file and the machine choice. Then mcp.mjs over stdio with a fake upa
// server: the verbs are listed and one runs.   node tools/desktop/test/desktop-test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Desktop } from '../lib/desktop.mjs';
import { number, refNum, findByName } from '../lib/observe.mjs';
import { outwardKind, commandKind, enterKind } from '../lib/guard.mjs';
import { formatWeb, webNum, findWeb } from '../lib/web.mjs';

const TREE = {
  window: { app: 'WhatsApp', title: 'WhatsApp — Priya', id: 'a3/f0' },
  coords: 'window',
  nodes: [
    { id: 'a3/f0/0', role: 'heading', name: 'Priya', depth: 2 },
    { id: 'a3/f0/1/0', role: 'push button', name: 'Attach', actions: ['click'], depth: 3 },
    { id: 'a3/f0/1/1', role: 'text', name: 'Type a message', states: ['editable', 'focused'], text: 'see you at 3', depth: 3 },
    { id: 'a3/f0/1/2', role: 'push button', name: 'Send', actions: ['click'], depth: 3 },
    { id: 'a3/f0/2', role: 'check box', name: 'Mute notifications', states: ['checked'], actions: ['toggle'], depth: 2 },
    { id: 'a3/f0/3', role: 'password text', name: 'PIN', states: ['editable'], depth: 2 },
    { id: 'a3/f0/4', role: 'label', name: 'Last seen today at 14:02', depth: 2 },
    { id: 'a3/f0/5', role: 'push button', name: '', actions: ['click'], depth: 2 },
  ],
};

function fakeUpa({ desktops, host } = {}) {
  const calls = [];
  const upa = async (verb, args) => {
    calls.push({ verb, args });
    if (verb === 'untrusted_wrap') return { text: `[untrusted content from ${args.source}]\n${args.text}` };
    if (verb === 'outward_check') {
      if (args.approval_id !== 'ap_ok') throw new Error(`approval ${args.approval_id} is "pending", not approved`);
      return { ok: true };
    }
    if (verb === 'desktop_link' && args.action === 'list') return { ok: true, desktops: desktops ?? [{ id: 'laptop', label: 'Laptop', online: true, enabled: true }, { id: 'desk', label: 'Desk PC', online: true, enabled: true, input: 'portal', granted: true }] };
    if (verb === 'desktop_link' && args.action === 'call') return (host ?? defaultHost)(args.op, args.args, args.machine);
    throw new Error(`unexpected ${verb}`);
  };
  return { upa, calls, hostCalls: () => calls.filter((c) => c.verb === 'desktop_link' && c.args.action === 'call').map((c) => ({ machine: c.args.machine, op: c.args.op, args: c.args.args })) };
}
const defaultHost = (op, a) => {
  if (op === 'read') return { ok: true, ...TREE };
  if (op === 'click' && a.id) return { ok: true, via: 'atspi' };
  if (op === 'click') return { ok: true, via: 'portal' };
  if (op === 'type') return { ok: true, via: a.id ? 'atspi' : 'portal' };
  if (op === 'key') return { ok: true, via: 'portal', keys: a.keys };
  if (op === 'scroll') return { ok: true, via: 'portal', dy: a.dy ?? 3, dx: 0 };
  if (op === 'screenshot') return { ok: true, mime: 'image/jpeg', base64: Buffer.from('JPEGDATA').toString('base64'), width: 960, height: 540, scale: 2 };
  if (op === 'open') return { ok: true, opened: 'Files', id: 'org.gnome.Nautilus' };
  if (op === 'windows') return { ok: true, windows: [{ app: 'WhatsApp', title: 'WhatsApp — Priya', active: true }, { app: 'Files', title: 'Downloads', active: false }] };
  return { ok: true };
};
import { ANSWERS } from '../lib/desktop.mjs';
const ANSWERS_HAS = (c) => ANSWERS.has(c);
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-tool-'));
const mk = (o = {}) => {
  const f = fakeUpa(o);
  return { ...f, d: new Desktop({ upa: f.upa, state, env: {}, locate: o.locate ?? (async () => null) }) };
};

test('desktop_read numbers a fake AT-SPI tree: targets get [n], text does not, passwords show no text', async () => {
  const o = number(TREE, { coords: 'window' });
  assert.equal(o.text.split('\n')[0], 'Window: WhatsApp — WhatsApp — Priya (6 elements)');
  assert.deepEqual(o.text.split('\n').slice(1), [
    '# Priya',
    '[1] button "Attach"',
    '[2] text field "Type a message" = "see you at 3" (focused)',
    '[3] button "Send"',
    '[4] checkbox "Mute notifications" (on)',
    '[5] password field "PIN"',
    '  Last seen today at 14:02',
    '[6] button (no label)',
  ]);
  assert.deepEqual(o.refs.get(3), { id: 'a3/f0/1/2', role: 'push button', name: 'Send' });
  assert.equal(refNum('[12]'), 12);
  assert.equal(refNum('Send'), null);
  assert.equal(findByName(o.refs, 'type a').n, 2);
  // X11: the element's centre
  const x = number({ ...TREE, nodes: [{ id: 'a', role: 'push button', name: 'OK', actions: ['click'], bounds: [100, 200, 40, 20] }] }, { coords: 'screen' });
  assert.match(x.text, /\[1\] button "OK" @120,210/);
  assert.match(number(TREE, { query: 'send' }).text, /^Window[^\n]*\n\[3\] button "Send"$/);
  // through the tool: wrapped as untrusted, the default machine is the desk
  const { d, hostCalls } = mk();
  const r = await d.read();
  assert.match(r, /^\[untrusted content from Desk PC's screen \(WhatsApp\)\]\nWindow: WhatsApp/);
  assert.equal(hostCalls()[0].machine, 'desk');
});

test('click "[n]" acts on that element with its role and name (Kriya Host checks them); by its text too', async () => {
  const { d, hostCalls } = mk();
  await d.read();
  assert.match(await d.click({ target: '[1]' }), /^clicked \[1\] push button “Attach” \(its own action\)/);
  assert.deepEqual(hostCalls()[1].args, { id: 'a3/f0/1/0', expect_role: 'push button', expect_name: 'Attach' });
  await d.click({ target: 'Mute' });
  assert.equal(hostCalls()[2].args.id, 'a3/f0/2');
  await assert.rejects(d.click({ target: '[40]' }), /no \[40\]/);
});

test('the approval guard: Send needs an APPROVED approval, checked by outward_check, then passed as approved', async () => {
  const { d, calls, hostCalls } = mk();
  await d.read();
  await assert.rejects(d.click({ target: '[3]' }), (e) => e.code === 'needs_approval' && /request_approval\(\{title: "clicking “Send” in WhatsApp".*action: "desktop.send", target: "WhatsApp"\}\)/.test(e.message));
  assert.equal(hostCalls().length, 1, 'nothing clicked');
  await assert.rejects(d.click({ target: '[3]', approval_id: 'ap_pending' }), /not approved/);
  await d.click({ target: '[3]', approval_id: 'ap_ok' });
  assert.deepEqual(calls.find((c) => c.verb === 'outward_check' && c.args.approval_id === 'ap_ok').args, { approval_id: 'ap_ok', action: 'desktop.send', tool: 'desktop', target: 'WhatsApp' });
  assert.deepEqual(hostCalls().at(-1).args.approved, ['desktop.send']);
  // x, y needs what; a pay-like what is guarded too
  await assert.rejects(d.click({ x: 10, y: 10 }), /give what/);
  await assert.rejects(d.click({ x: 10, y: 10, what: 'Place order' }), (e) => e.code === 'needs_approval' && /desktop\.pay/.test(e.message));
  // Enter in a chat app sends; typing with enter too
  await assert.rejects(d.key({ keys: 'Enter' }), (e) => e.code === 'needs_approval' && /desktop\.send/.test(e.message));
  await assert.rejects(d.type({ text: 'hi', enter: true }), (e) => e.code === 'needs_approval');
  assert.match(await d.key({ keys: 'ctrl+s' }), /pressed ctrl\+s/);
  // an install command in a terminal
  await assert.rejects(d.type({ text: 'sudo apt install steam' }), (e) => e.code === 'needs_approval' && /desktop\.install/.test(e.message));
});

test('the guard words', () => {
  assert.equal(outwardKind('Send'), 'send');
  assert.equal(outwardKind('Pay ₹1,299'), 'pay');
  assert.equal(outwardKind('Empty Trash'), 'delete');
  assert.equal(outwardKind('Install'), 'install');
  assert.equal(outwardKind('Save'), '');
  assert.equal(outwardKind('Sender name'), '');
  assert.equal(commandKind('rm -rf build'), 'delete');
  assert.equal(commandKind('ls ~/Downloads'), '');
  assert.equal(enterKind('Enter', { app: 'Thunderbird' }), 'send');
  assert.equal(enterKind('ctrl+Enter', { app: 'Gmail — Firefox' }), 'send');
  assert.equal(enterKind('Enter', { app: 'Text Editor' }), '');
  assert.equal(enterKind('Escape', { app: 'WhatsApp' }), '');
});

test('Kriya Host\'s refusals come back as lines the agent acts on', async () => {
  const answers = {
    user_control: { ok: false, code: 'user_control', error: 'not done: the user took control of the desktop (you used the mouse or keyboard). Don\'t carry on by yourself: ask the user whether to continue' },
    locked: { ok: false, code: 'locked', error: 'locked' },
    password: { ok: false, code: 'password', error: 'a password field: the user types passwords themselves' },
    stale: { ok: false, code: 'stale', error: 'gone' },
    needs: { ok: false, code: 'needs_approval', error: 'delete|Delete forever' },
  };
  let next = null;
  const { d } = mk({ host: (op, a) => (op === 'read' ? { ok: true, ...TREE } : next ?? defaultHost(op, a)) });
  await d.read();
  for (const [k, ans] of Object.entries(answers)) {
    next = null;
    await d.read(); // (after the user took control the old numbers are gone: read again)
    next = ans;
    await assert.rejects(d.click({ target: '[1]' }), (e) => {
      if (k === 'user_control') return e.code === 'user_control' && /ask the user whether to continue/.test(e.message);
      if (k === 'locked') return e.code === 'locked' && /Only the user unlocks it/.test(e.message);
      if (k === 'password') return e.code === 'password' && /type it themselves/.test(e.message);
      if (k === 'stale') return e.code === 'stale' && /read it again/.test(e.message);
      return e.code === 'needs_approval' && /“Delete forever” deletes/.test(e.message) && /desktop\.delete/.test(e.message);
    });
  }
});

test('not in the tree: the vision service finds it on a half-size screenshot, clicked in screen pixels', async () => {
  const seen = [];
  const { d, hostCalls } = mk({ host: (op, a) => (op === 'read' ? { ok: true, window: { app: 'Minecraft' }, nodes: [] } : defaultHost(op, a)), locate: async (img, text, o) => (seen.push([img.toString(), text, o.mime]), [{ x: 200, y: 100 }]) });
  const r = await d.click({ target: 'Singleplayer' });
  assert.match(r, /clicked “Singleplayer” found on the screenshot \(400, 200\) via portal/);
  assert.deepEqual(seen, [['JPEGDATA', 'Singleplayer', 'image/jpeg']]);
  assert.deepEqual(hostCalls().at(-1), { machine: 'desk', op: 'click', args: { x: 400, y: 200, label: 'Singleplayer' } });
  const none = mk({ host: (op, a) => (op === 'read' ? { ok: true, window: null, nodes: [] } : defaultHost(op, a)) });
  await assert.rejects(none.d.click({ target: 'Play' }), /not in the accessibility tree \(and no vision service/);
});

test('type into a field, scroll, open, windows, focus, screenshot to a file, status', async () => {
  const { d, hostCalls } = mk({ host: (op, a) => (op === 'read' ? { ok: true, ...TREE, window: { app: 'Text Editor', title: 'notes' } } : op === 'status' ? { ok: true, driving: true, helper: { locked: false } } : defaultHost(op, a)) });
  await d.read();
  assert.match(await d.type({ text: 'hello', into: '[2]' }), /typed 5 characters into \[2\] “Type a message” via atspi/);
  assert.deepEqual(hostCalls().at(-1).args, { text: 'hello', id: 'a3/f0/1/1', expect_role: 'text', expect_name: 'Type a message' });
  assert.match(await d.type({ text: 'x', enter: true }), /, then Enter/);
  assert.match(await d.scroll({ dy: 5 }), /scrolled 5 steps down/);
  assert.match(await d.open({ app: 'files' }), /opened Files/);
  assert.match(await d.windows(), /▶ WhatsApp — WhatsApp — Priya\n {2}Files — Downloads/);
  assert.match(await d.focus({ name: 'Files' }), /switched to “Files”/);
  const s = await d.screenshot();
  const file = /saved (\S+) /.exec(s)[1];
  assert.equal(fs.readFileSync(file, 'utf8'), 'JPEGDATA');
  assert.match(s, /960×540 JPG, half size: screen pixels = 2× the image's/);
  const st = await d.status();
  assert.match(st, /Desk PC \(desk\): online, input portal \(granted\), the agent is driving/);
});

test('the machine: by name, DESKTOP_MACHINE, else the desk; none at all says how to turn it on', async () => {
  const f = fakeUpa();
  const d1 = new Desktop({ upa: f.upa, state, env: { DESKTOP_MACHINE: 'laptop' } });
  assert.equal((await d1.machine()).id, 'laptop');
  assert.equal((await d1.machine('Desk PC')).id, 'desk');
  await assert.rejects(d1.machine('tv'), /no desktop "tv"/);
  const d2 = new Desktop({ upa: fakeUpa({ desktops: [] }).upa, state, env: {} });
  await assert.rejects(d2.machine(), /Settings → Devices → Machines → Computer control.*kriya-host desktop enable/);
});

test('mcp.mjs over stdio: the verbs are listed; desktop_read runs through upa', async () => {
  const REPO = path.resolve(import.meta.dirname, '../../..');
  const sdk = path.join(REPO, 'node_modules');
  if (!fs.existsSync(path.join(sdk, '@modelcontextprotocol/sdk'))) return; // no SDK here: skipped
  const srv = http.createServer(async (req, res) => {
    let b = '';
    for await (const c of req) b += c;
    const a = JSON.parse(b || '{}');
    const verb = req.url.split('/').pop();
    const j = (v) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (verb === 'desktop_link') return j(a.action === 'list' ? { ok: true, desktops: [{ id: 'desk', label: 'Desk PC', online: true, enabled: true }] } : { ok: true, ...TREE });
    if (verb === 'untrusted_wrap') return j({ text: `[untrusted]\n${a.text}` });
    res.writeHead(404).end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const c = spawn(process.execPath, [path.join(REPO, 'tools/desktop/mcp.mjs')], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, UPA_NODE_MODULES: sdk, UPA_API: `http://127.0.0.1:${srv.address().port}`, UPA_TOKEN: 't', DESKTOP_STATE: state } });
  const out = [];
  let buf = '';
  c.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { out.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
  });
  const send = (m) => c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const reply = async (id) => { for (let i = 0; i < 100; i++) { const m = out.find((x) => x.id === id); if (m) return m; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`no reply ${id}`); };
  try {
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    await reply(1);
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    const names = (await reply(2)).result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['desktop_click', 'desktop_focus', 'desktop_key', 'desktop_open', 'desktop_read', 'desktop_screenshot', 'desktop_scroll', 'desktop_status', 'desktop_steps', 'desktop_type', 'desktop_web_goto', 'desktop_windows']);
    send({ id: 3, method: 'tools/call', params: { name: 'desktop_read', arguments: {} } });
    const r = await reply(3);
    assert.match(r.result.content[0].text, /^\[untrusted\]\nWindow: WhatsApp/);
    send({ id: 4, method: 'tools/call', params: { name: 'desktop_click', arguments: { target: '[3]' } } });
    const r4 = await reply(4);
    assert.equal(r4.result.isError, undefined, 'an approval ask is an answer, not an error');
    assert.match(r4.result.content[0].text, /^not done: clicking “Send” sends or posts\. Ask the user first/);
  } finally {
    c.kill();
    srv.close();
  }
});

// ---------------------------------------------------------------- item 87: Kriya's Chrome (CDP), open, timing

const PAGE = { ok: true, tab: 'P1', gen: 'g1', url: 'https://mail.example.test/', title: 'Inbox', rows: [{ role: 'button', name: 'Compose', state: [] }, { role: 'button', name: 'Send', state: [] }, { role: 'textbox', name: 'To', state: ['focused'], value: 'a@example.test', ctx: 'dialog "New message"' }], more: 0, below: 2, tabs: [{ id: 'P1', title: 'Inbox' }, { id: 'P2', title: 'News' }] };
const chromeHost = (op, a) => {
  if (op === 'read') return { ok: true, window: { app: 'Google Chrome', title: 'Inbox - Google Chrome', pid: 4242 }, nodes: [{ id: 'a1/f0', role: 'frame', name: 'Inbox' }], coords: 'window', web: true };
  if (op === 'web_read') return PAGE;
  if (op === 'web_click') return { ok: true, via: 'cdp', x: 400, y: 600 };
  if (op === 'web_type') return { ok: true, via: 'cdp', chars: [...a.text].length, ...(a.n === 3 && a.replace === undefined ? { mode: 'replace' } : {}) };
  if (op === 'web_goto') return { ok: true, via: 'cdp', url: a.url };
  return defaultHost(op, a);
};

test('Kriya\'s Chrome in front: desktop_read adds the page as [wN]; clicks and typing go through CDP, guarded', async () => {
  const { d, hostCalls } = mk({ host: chromeHost });
  const r = await d.read();
  assert.match(r, /Page in Kriya's Chrome: Inbox — https:\/\/mail\.example\.test\/ \(3 elements; \[wN\]: exact clicks and typing\)\nTabs: ▶ Inbox \| News\n\[w1\] button "Compose"\n\[w2\] button "Send"\n\[w3\] textbox "To" \(focused\) = "a@example.test" · in: dialog "New message"\n… 2 more below/);
  assert.match(r, /^\[untrusted content from/, 'the page is untrusted too');
  assert.match(await d.click({ target: '[w1]' }), /^clicked \[w1\] button “Compose” in the page \(exact, at 400, 600\)/);
  assert.deepEqual(hostCalls().at(-1), { machine: 'desk', op: 'web_click', args: { n: 1, gen: 'g1', tab: 'P1', role: 'button', name: 'Compose' } });
  // by its text too; Send needs the approval
  await assert.rejects(d.click({ target: 'Send' }), (e) => e.code === 'needs_approval' && /desktop\.send/.test(e.message));
  assert.equal(hostCalls().at(-1).args.name, 'Compose', 'nothing sent');
  await d.click({ target: '[w2]', approval_id: 'ap_ok' });
  assert.deepEqual(hostCalls().at(-1).args, { n: 2, gen: 'g1', tab: 'P1', role: 'button', name: 'Send', approved: ['desktop.send'] });
  await assert.rejects(d.click({ target: '[w9]' }), /no \[w9\]/);
  // typing: into [w3]; the focused field; Enter on a mail page sends
  assert.match(await d.type({ text: 'b@example.test', into: '[w3]' }), /typed 14 characters into \[w3\] “To” \(its text replaced\) via cdp/);
  assert.deepEqual(hostCalls().at(-1), { machine: 'desk', op: 'web_type', args: { text: 'b@example.test', tab: 'P1', n: 3, gen: 'g1', role: 'textbox', name: 'To' } });
  assert.match(await d.type({ text: 'hello' }), /into the page's focused field via cdp/);
  // S1: replace goes through as asked (true or false); left out, Kriya Host decides by the field (its mode is said)
  await d.type({ text: 'x', into: '[w3]', replace: true });
  assert.equal(hostCalls().at(-1).args.replace, true);
  await d.type({ text: 'x', into: '[w3]', replace: false });
  assert.equal(hostCalls().at(-1).args.replace, false);
  await assert.rejects(d.type({ text: 'hello', enter: true }), (e) => e.code === 'needs_approval' && /desktop\.send/.test(e.message));
  assert.match(await d.webGoto({ url: 'https://example.test/b' }), /went to https:\/\/example\.test\/b/);
  await assert.rejects(d.click({ target: '[w1]' }), /read first/, 'after a navigation the page is read again');
});

test('a Chrome without accessibility is named; open says already open / no window / not started honestly', async () => {
  const { d } = mk({ host: (op, a) => (op === 'read' ? { ok: true, window: { app: 'Google Chrome', title: 'X' }, nodes: [{ id: 'a', role: 'frame', name: 'X' }], hint: 'chrome_no_a11y' } : defaultHost(op, a)) });
  assert.match(await d.read(), /this Chrome shows no accessibility tree.*Kriya's own Chrome/);
  const answers = { already: { ok: true, opened: 'Files', id: 'org.gnome.Nautilus', already: true, window: 'Home' }, web: { ok: true, opened: 'Google Chrome', id: 'google-chrome', web: true, window: 'New Tab' }, up: { ok: true, opened: 'Files', id: 'org.gnome.Nautilus', window: 'Home' } };
  let next;
  const o = mk({ host: (op, a) => (op === 'open' ? next : defaultHost(op, a)) });
  next = answers.already;
  assert.match(await o.d.open({ app: 'Files' }), /^Files is already open \(“Home”\): not started again\. → desktop_focus/);
  next = answers.web;
  assert.match(await o.d.open({ app: 'Chrome', url: 'https://example.test/' }), /opened Google Chrome \(google-chrome\): its window “New Tab” is up \(Kriya's own Chrome/);
  assert.deepEqual(o.hostCalls().at(-1).args, { app: 'Chrome', url: 'https://example.test/' });
  next = answers.up;
  assert.match(await o.d.open({ app: 'Files' }), /its window “Home” is up\. → desktop_read/);
  next = { ok: false, code: 'no_window', error: "Firefox was started (still running) but no window appeared in 20s. Don't open it again" };
  await assert.rejects(o.d.open({ app: 'Firefox' }), (e) => e.code === 'no_window' && /Don't open it again/.test(e.message));
  assert.ok(ANSWERS_HAS('no_window') && ANSWERS_HAS('not_started') && ANSWERS_HAS('pointer_miss'), 'answers the agent acts on, not tool errors');
});

test('an unverified pointer move is said; every step lands in the timing log (never the text)', async () => {
  const { d } = mk({ host: (op, a) => (op === 'click' ? { ok: true, via: 'ydotool', pointer: 'unverified', ms: 41, timing: 'locked 2 · pointer 30' } : defaultHost(op, a)) });
  assert.match(await d.click({ x: 10, y: 20, what: 'the OK button' }), /via ydotool \(the pointer position could not be checked/);
  await d.type({ text: 'my secret words' });
  const log = fs.readFileSync(path.join(state, 'steps.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const click = log.find((l) => l.op === 'click' && l.host === 41);
  assert.ok(click && click.timing === 'locked 2 · pointer 30' && click.via === 'ydotool' && Number.isFinite(click.ms));
  assert.ok(!JSON.stringify(log).includes('secret words'));
});

test('web helpers; host/assets/desk_web.json is generated from the web-browser tool\'s element list', async () => {
  assert.equal(webNum('[w12]'), 12);
  assert.equal(webNum('[12]'), null);
  assert.deepEqual(findWeb(PAGE.rows, 'sen'), { n: 2, role: 'button', name: 'Send' });
  assert.match(formatWeb({ rows: [] }), /no visible interactive elements/);
  const { render } = await import('../../../host/assets/gen_desk_web.mjs');
  const file = fs.readFileSync(new URL('../../../host/assets/desk_web.json', import.meta.url), 'utf8');
  assert.equal(file, render(), 'stale: run node host/assets/gen_desk_web.mjs');
});

test('x, y + what naming one element of the last read: its own action (or CDP), not coordinates', async () => {
  const { d, hostCalls } = mk();
  await d.read();
  assert.match(await d.click({ x: 500, y: 300, what: 'the Attach button' }), /^clicked \[1\] push button “Attach” \(its own action\)/);
  assert.deepEqual(hostCalls().at(-1).args, { id: 'a3/f0/1/0', expect_role: 'push button', expect_name: 'Attach' });
  await assert.rejects(d.click({ x: 500, y: 300, what: 'Send' }), (e) => e.code === 'needs_approval', 'still guarded');
  assert.match(await d.click({ x: 5, y: 6, what: 'the blue icon' }), /at x, y \(5, 6\)/);
  const c = mk({ host: chromeHost });
  await c.d.read();
  assert.match(await c.d.click({ x: 1, y: 2, what: 'Compose' }), /clicked \[w1\] button “Compose” in the page/);
});
