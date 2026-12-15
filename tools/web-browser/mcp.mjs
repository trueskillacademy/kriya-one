// Web Browser MCP server: the master (and workers) drive one persistent headless Chromium step by step, each in its
// own session (= its own tab of the same browser, so logins are shared); the canvas app streams each session live.
// Every result is one short text (never DOM dumps): the caller's context matters. The one image: a worker's
// browser_screenshot, inline, since the browser's folder is private to it (lib/shots.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { act, clip, grounding, mark, normUrl, pageLine, typeText } from './lib/act.mjs';
import { checkFile, outPath, printPdf, saveUnlocked, upload } from './lib/files.mjs';
import { guard } from './lib/relogin.mjs';
import { applyLocation, applyPermissions, describe as describePermissions, setRule } from './lib/permissions.mjs';
import { extract, writeTable } from './lib/tables.mjs';
import { clearStep, markStep, userScrollNote } from './lib/watchscroll.mjs';
import { STATE, VIEWPORT, Tab, browserCdp, displayFor, dropSession, getSession, http, pages, saveSession, sessionName, sessions, statePath, takeInstallNote } from './lib/browser.mjs';
import { dropSink } from './lib/audio.mjs';
import { closeContext, saveProfile } from './lib/private.mjs';
import { refreshSettings } from './lib/settings.mjs';
import { clearSound, soundVerb } from './lib/sound.mjs';
import { Downloads } from './lib/downloads.mjs';
import { JS_AT, JS_TEXT, agentChoice, containerAt, dropChoice, groundingFor, locate, locateDom, options, resolve, setChoice, visionWith } from './lib/ground.mjs';
import { JS_ELEMENTS_SCROLLS, JS_MATCH, formatElements, namesControl, parseTarget } from './lib/dom.mjs';
import { registerHandoffTools } from './lib/handoff.mjs';
import { registerNetworkTools } from './lib/netcapture.mjs';
import { playbookNote } from './lib/playbooks.mjs';
import { JS_SAFE_TEXT, checkUrl, readOnlyTools, wrapRead } from './lib/untrusted.mjs';
import { popupHooks, seenPopups, tidy } from './lib/popups.mjs';
import { closeGonePopupTabs, openPopupTab } from './lib/popuptabs.mjs';
import { frameRows } from './lib/frames.mjs';
import { saveShot, shotPlan, shotResult } from './lib/shots.mjs';

// The MCP SDK and zod: UPA_NODE_MODULES (set in the upa image), else the node_modules of the repo this copy ships in.
const SDK = process.env.UPA_NODE_MODULES || path.resolve(import.meta.dirname, '../../node_modules');
const sdkImport = (rel) => import(pathToFileURL(path.join(SDK, rel)).href);
const { McpServer } = await sdkImport('@modelcontextprotocol/sdk/dist/esm/server/mcp.js');
const { StdioServerTransport } = await sdkImport('@modelcontextprotocol/sdk/dist/esm/server/stdio.js');
const { z } = await sdkImport('zod/index.js').catch(() => sdkImport('zod/lib/index.mjs'));

async function upa(verb, args) {
  if (!process.env.UPA_API || !process.env.UPA_TOKEN) throw new Error('not running inside upa (UPA_API/UPA_TOKEN missing)');
  const r = await fetch(`${process.env.UPA_API}/api/agent/${verb}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.UPA_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `upa ${verb}: HTTP ${r.status}`);
  return j;
}

// BR3: a followed pop-up as its own canvas tab when that option is on (lib/popuptabs.mjs); closed with the pop-up.
popupHooks.opened = (tab, p) => openPopupTab(upa, tab.session, p);
popupHooks.closed = async (tab) => closeGonePopupTabs(upa, tab.session, (await pages()).map((t) => t.id));

const LIMIT = 600;
const text = (s, n = LIMIT) => ({ content: [{ type: 'text', text: clip(String(s), n) }] });
const fail = (e) => ({ content: [{ type: 'text', text: clip(`Error: ${e.message}`, LIMIT) }], isError: true });
const downloads = new Downloads();

// One Tab and one queue per session: verbs on a session run one at a time (the caller may fire calls in parallel),
// different sessions run in parallel (the vision services serve several streams).
const tabs = new Map();
const queues = new Map();
const stepEnds = new Map(); // session → when its last step ended (the user's scrolls after it: userScrollNote)
const tabOf = (s) => (tabs.has(s) ? tabs.get(s) : tabs.set(s, new Tab(s)).get(s));
const serial = (fn) => async (a) => {
  a ??= {};
  let s;
  try { s = sessionName(a.session); } catch (e) { return fail(e); }
  const run = (queues.get(s) ?? Promise.resolve()).then(async () => {
    await refreshSettings(STATE, upa); // the browser settings (lib/settings.mjs), at most once a minute
    await downloads.ensure().catch(() => {});
    await applyPermissions().catch(() => {});
    const since = Date.now();
    downloads.acting.add(s);
    markStep(s); // the user's scrolls in the live view wait for this step to end (item 104, lib/watchscroll.mjs)
    const scrolled = userScrollNote(s, stepEnds.get(s) ?? since);
    const tab = tabOf(s);
    try {
      let r;
      try { r = await fn(a, tab, s); } catch (e) { r = fail(e); }
      await saveProfile(getSession(s)).catch(() => {}); // a private session with a profile keeps its cookies
      // what the site said or asks (alerts, a dialog waiting for an answer), then the downloads it started
      const extra = [...tab.drainNotes(), await downloads.report(s, since), scrolled].filter(Boolean);
      if (!extra.length) return r;
      const body = r.content[0].text.replace(/^Error: the page is waiting for an answer: .*$/s, '').trim();
      // (an image after the text, browser_screenshot's for a worker, stays)
      return { ...r, content: [{ type: 'text', text: clip([body, ...extra].filter(Boolean).join('\n'), 900) }, ...r.content.slice(1)] };
    } finally { downloads.acting.delete(s); clearStep(s); stepEnds.set(s, Date.now()); }
  });
  queues.set(s, run.catch(() => {}));
  try { return await run; } catch (e) { return fail(e); }
};
const userControl = (s) => {
  try {
    const c = JSON.parse(fs.readFileSync(statePath('control', s), 'utf8'));
    return c.on && Date.now() - c.at < 10 * 60 * 1000;
  } catch { return false; }
};
const note = (s) => (userControl(s) ? ' [the user has taken control in the canvas]' : '');

const GROUNDING = z.enum(['dom', 'locateanything']).optional().describe('This call only (your session\'s setting stays): "dom" = the page\'s elements by name/text; "locateanything" = the LocateAnything vision model (unlabelled icons, canvases, images). E.g. DOM first, and on "not found" the same instruction with locateanything.');
const SESSION = z.string().optional().describe('Your browser session (its own tab; logins are shared). Default "main" = the master\'s. A worker must always pass its own name (e.g. its worker name), never "main".');
const S = ' Optional `session`: workers must pass their own session name (e.g. their worker name), never "main".';

const server = new McpServer({ name: 'web-browser', version: '1.13.0' });
readOnlyTools(server); // an untrusted worker's browser (UPA_UNTRUSTED=1): read only (lib/untrusted.mjs)
// What a read showed, as data (lib/untrusted.mjs): the provenance line; a flagged page also on the live view's banner.
const wrapped = async (tab, source, body, hidden = 0, hiddenText = '') => {
  const w = await wrapRead(upa, source, body, hidden, hiddenText);
  if (w.flagged) mark(tab, { kind: 'warn', text: `⚠ possible injection on this page (${w.hits.join(', ')}): the assistant treats it as data` });
  return w.text;
};

server.registerTool(
  'browser_open',
  {
    description: 'Open a URL in the persistent browser (logins are kept), in the session\'s own tab (a new session gets a new tab). A bare domain gets https://; other text becomes a DuckDuckGo search. Returns the URL and title (and any file it downloaded), and the site playbooks for it, if any: read one first. ' +
      '`private: true` (a new session, not "main"): its own isolated browser context (own cookies, storage, cache; not signed in to anything), e.g. parallel jobs as different users; browser_close discards it. `profile`: keep that private session\'s cookies under this name for the next private session with it.' + S,
    inputSchema: { url: z.string(), session: SESSION, private: z.boolean().optional(), profile: z.string().optional().describe('With private: a name to keep its cookies under') },
  },
  serial(async (a, tab, s) => {
    const url = normUrl(a.url);
    await checkUrl(upa, url); // refused: a URL carrying data copied from untrusted content (server/guard.ts)
    const switched = await displayFor(url); // a site listed for the virtual display (Launchpad settings → browser & gpu)
    await tab.attach({ create: true, priv: a.private, profile: a.profile });
    await applyLocation(tab, url);
    tab.doc = null;
    await tab.cmd('Page.navigate', { url });
    await tab.settle(600);
    const after = tab.dialog ? '' : await guard(tab, { upa, from: url, session: s });
    await seenPopups(tab); // pop-ups the page opens from here on are followed by the next verbs
    const auto = tab.dialog ? [] : await tidy(tab, { load: true }); // cookie banner declined, promo overlays closed (lib/popups.mjs)
    let info = await tab.info();
    // a failed load (a 401 the browser could not answer): the address and status, not chrome-error://
    if (/^chrome-error:/.test(info.url) && tab.doc) info = { url: tab.doc.url, title: `HTTP ${tab.doc.status}` };
    const line = `opened${getSession(s)?.private ? ' (private)' : ''} → ${pageLine(info)}${auto.length ? `; ${auto.join('; ')}` : ''}`;
    mark(tab, { kind: 'status', text: line });
    // NAT-BROWSER1: the first browser_open on a computer with no browser installed Kriya's own Chromium: say so.
    return text(line + takeInstallNote() + switched + note(s) + (after ? `\n${after}` : '') + (await playbookNote(upa, info.url)), 900);
  }),
);

server.registerTool(
  'browser_act',
  {
    description:
      'Do a GUI action described in plain words; it is grounded on a fresh screenshot (the session\'s vision grounding model, see browser_grounding; falls back to a DOM text match) and performed with real mouse/keyboard events. ' +
      'Examples: "click the blue Sign in button", "type \'dgx spark\' into the search box and press Enter", "search for dgx spark", "scroll down", "scroll to the Pricing section", ' +
      '"press Escape", "select \'India\' from the country dropdown", "hover the Products menu", "go back", "wait 2". Name elements by their visible text when they have one. ' +
      'Scrolling is a mouse wheel, never a click: "scroll down" moves the topmost scroll container (an open cart drawer, modal or side panel before the page behind it); name another with "scroll down in the cart drawer", "scroll down 3 times inside [12]" (browser_read({elements: true}) lists scroll containers as "list (scrolls)"), "scroll the list near \'Subtotal\'"; amounts: "half a page", "a bit", "500px", "N times", "to the bottom of the drawer"; "scroll until \'X\' is visible" searches inner containers too. The line says what moved ("→ cart drawer \"Your cart\" scrolled 420 px down", "→ nothing scrolled (end of the list)"). ' +
      'Several steps can be joined with "and"/"then". Returns one line: what it did (and on what, with [the grounding that found it]), what the click changed (" → menu opened", " → nothing changed": then stop and look, don\'t retry blindly) + the new URL/title; a file it downloaded is saved and reported. ' +
      'Most accurate: browser_read({elements: true}) first, then act by index: "click [12]", "type \'x\' into [7]", "hover [3]" (that exact element; refused if the page changed since the list: read again). ' +
      'A point from browser_screenshot (one image pixel per CSS pixel): "click at 412,230" ("double-click at …", "right-click at …"): for canvases, maps and anything without an element; the line says what was there (inside an iframe too). ' +
      'A quoted name is matched exactly against the elements\' accessible names first ("click the button named \'Actions for gpu-box\'"); a row can scope it ("click the ⋯ button in the gpu-box row"). A description that comes back as a whole panel for a named button/icon/link is refused, never clicked. ' +
      'Typing: everything inside the quotes is the text ("type \'…\' into the Message Body"); typed into a named field it is APPENDED after the field\'s content (the caret goes to the end, also in rich editors like Gmail\'s body), except a search box, which is replaced (a new query); "replace X with \'…\'", "clear X and type \'…\'", "set X to \'…\'", "fill X with \'…\'" or "…, replacing its content" replace it; "type \'…\'" with no field types at the cursor. For long text (emails, messages, forms) use browser_type({text, target}) instead of quoting it here. ' +
      'Pop-ups are handled first: a cookie banner is declined, a promo/newsletter/chat/app overlay closed (never its call-to-action), a covered click retried once, a pop-up window followed ("→ opened pop-up …", "→ pop-up closed, back on …"); the line says what was closed. To use a banner or overlay yourself, name it ("click Accept in the cookie banner"). ' +
      'Vision is the fallback for unlabelled icons, canvases and images: `grounding: "locateanything"` for one call, `"dom"` to skip vision.' + S,
    inputSchema: { instruction: z.string(), grounding: GROUNDING, session: SESSION },
  },
  serial(async (a, tab, s) => {
    await tab.attach();
    const from = (await tab.info()).url;
    await applyLocation(tab, from);
    tab.doc = null;
    const line = await act(tab, a.instruction, { grounding: a.grounding ?? null });
    const after = tab.dialog ? '' : await guard(tab, { upa, from, intent: a.instruction, session: s });
    return text(line + note(s) + (after ? `\n${after}` : ''), 900);
  }),
);

server.registerTool(
  'browser_type',
  {
    description:
      'Type text into a field, the text given as a parameter (never parsed): for long text (emails, messages, forms) use browser_type, not a quoted browser_act. ' +
      '`target`: the field in plain words ("the Message Body", "the Subject box") or "[7]" from browser_read({elements: true}); without it, the field that has the focus, at its cursor. ' +
      '`mode`: "append" (the default with a target: after the field\'s current content, as typing at its end; a rich editor such as Gmail\'s message body gets the caret at the end of its text first; a search box, though, is replaced by default) or "replace" (its content is selected and replaced). ' +
      'Newlines become line breaks / new paragraphs in a textarea or rich editor (inserted as text, not as Enter key presses, so a chat box that sends on Enter does not send); in a one-line input they become spaces. ' +
      'Add the leading space or newline yourself when appending to existing text. Password and vault-filled fields are refused (browser_fill_secret). ' +
      'Returns one line: what it typed (the start of it), where, and how many characters the field now holds.' + S,
    inputSchema: {
      text: z.string().describe('The text, exactly; \\n for a new line / paragraph'),
      target: z.string().optional().describe('The field, in plain words or "[n]"; default: the focused field'),
      mode: z.enum(['append', 'replace']).optional().describe('append (default with a target; a search box: replace) or replace'),
      grounding: GROUNDING,
      session: SESSION,
    },
  },
  serial(async (a, tab, s) => {
    await tab.attach();
    const from = (await tab.info()).url;
    await applyLocation(tab, from);
    tab.doc = null;
    const line = await typeText(tab, { text: a.text, target: a.target ?? null, mode: a.mode ?? null }, { grounding: a.grounding ?? null });
    const after = tab.dialog ? '' : await guard(tab, { upa, from, intent: `type into ${a.target ?? 'the focused field'}`, session: s });
    return text(line + note(s) + (after ? `\n${after}` : ''), 900);
  }),
);

server.registerTool(
  'browser_find',
  { description: 'Is an element on screen? Give a visual description ("the cart icon at top right"). Returns what is there and its box (CSS px, viewport 1280x800), or not found. Does not click. `grounding` ("dom" | "locateanything"): for this call only.' + S, inputSchema: { description: z.string(), grounding: GROUNDING, session: SESSION } },
  serial(async (a, tab, s) => {
    await tab.attach();
    tab.groundingOverride = a.grounding ?? null;
    try {
      let hits = [];
      let via = 'dom';
      const g = groundingFor(tab);
      // DOM first: an exact accessible name, or the control a row-scoped description means
      const m = await tab.js(JS_MATCH, { ...parseTarget(a.description), exactOnly: true }).catch(() => null);
      if (m?.x != null) hits = [m];
      if (!hits.length && g.svc) {
        const found = await visionWith(g, await tab.screenshot('jpeg', 80), a.description);
        for (const f of (found ?? []).slice(0, 3)) {
          if (namesControl(a.description) && (await containerAt(tab, f)).container) continue; // a whole panel is not the icon
          hits.push({ ...f, under: await tab.js(JS_AT, [f.x, f.y]), inView: true });
        }
        if (hits.length) via = g.name;
      }
      if (!hits.length) hits = (await locateDom(tab, a.description)).slice(0, 3);
      if (!hits.length) return text(`not found: "${clip(a.description, 80)}"`);
      const f = hits[0];
      mark(tab, { kind: 'find', text: a.description, x: f.x, y: f.y, box: f.box, via });
      const r = (h) => `${h.under || 'element'} at (${Math.round(h.x)},${Math.round(h.y)})${h.box ? ` box [${h.box.map(Math.round).join(',')}]` : ''}${h.inView ? '' : ' (off screen: scroll)'}`;
      const found = `${f.inView ? 'on screen' : 'on the page'}: ${r(f)} [${via}]${hits.length > 1 ? `; also ${hits.slice(1).map(r).join('; ')}` : ''}`;
      return text(await wrapped(tab, `web page ${(await tab.info()).url}`, found), LIMIT + 300);
    } finally { tab.groundingOverride = null; }
  }),
);

server.registerTool(
  'browser_read',
  {
    description: 'The visible text of the viewport, one line per row (cheap). With `query`: only the rows anywhere on the page that contain it. ' +
      'With `elements: true`: the visible INTERACTIVE elements of the viewport instead, numbered, one row each: `[12] button "Actions for gpu-box" @1213,143 · in: row "gpu-box 100.64.0.7"` ' +
      '(role, accessible name, state, a field\'s value (never a password\'s or a vault-filled one\'s), centre point, and the row/list item/dialog/section it is in, so identical icons in repeated rows can be told apart; open menus, dialogs, shadow DOM and iframes included, also those from other sites (their rows end `· in: frame "pay.example.com"`; their [n] clicks and types inside the frame); up to 150 rows), then the scroll containers on screen: `[14] cart drawer (scrolls) "Your cart" (at 0/2015px)` for "scroll down inside [14]". ' +
      'Then browser_act "click [12]" / "type \'x\' into [7]" / "hover [3]" acts on exactly that element. Read the elements first on any page with forms, tables or icons.' + S,
    inputSchema: { max_chars: z.number().int().min(100).max(20000).optional().describe('default 1500 (with elements: 12000)'), query: z.string().optional(), elements: z.boolean().optional().describe('list the visible interactive elements, numbered, for browser_act "click [n]"'), session: SESSION },
  },
  serial(async (a, tab) => {
    await tab.attach();
    if (a.elements) {
      const cap = a.max_chars ?? 12000;
      const r = await tab.js(JS_ELEMENTS_SCROLLS, { max: 150 });
      // BR1: the elements of cross-origin frames on screen (a card form, a sign-in widget, an embedded checkout)
      for (const row of await frameRows(tab, { W: VIEWPORT.width, H: VIEWPORT.height }).catch(() => [])) r.rows.push(row);
      tab.elementList = { gen: r.gen, url: r.url, rows: r.rows, at: Date.now() };
      let body = formatElements(r);
      if (body.length > cap) { const cut = body.lastIndexOf('\n', cap); body = `${body.slice(0, cut > 0 ? cut : cap)}\n[… cut at max_chars ${cap}]`; }
      return text(await wrapped(tab, `web page ${pageLine(await tab.info())}`, body), cap + 600);
    }
    const cap = a.max_chars ?? 1500;
    const safe = JSON.parse((await tab.js(JS_SAFE_TEXT, !!a.query)) ?? '{"text":"","hidden":0}');
    let lines = String(safe.text ?? '').split('\n');
    if (a.query) {
      const q = a.query.toLowerCase();
      lines = lines.filter((l) => l.toLowerCase().includes(q));
      if (!lines.length) lines = ['(no text on the page matches)'];
    }
    const body = lines.join('\n');
    // The first line names the page and says it is data (lib/untrusted.mjs), in place of the bare URL — title line.
    const w = await wrapped(tab, `web page ${pageLine(await tab.info())}`, body.length > cap ? `${body.slice(0, cap)}\n[… ${body.length - cap} more chars]` : body, safe.hidden, safe.hiddenText);
    return text(w, cap + 600);
  }),
);

server.registerTool(
  'browser_screenshot',
  {
    description: 'A PNG of the viewport (or the full page). The master gets its path (Read the file to look). A worker gets the image inline and a copy in its own folder (.screenshots/; the browser\'s own folder is private): inline=false for the path only, inline=true also for a full page.' + S,
    inputSchema: { full_page: z.boolean().optional(), inline: z.boolean().optional(), session: SESSION },
  },
  serial(async (a, tab, s) => {
    await tab.attach();
    let png;
    if (a.full_page) {
      const r = await tab.cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: await tab.js('({x:0,y:0,width:document.documentElement.scrollWidth,height:Math.min(document.documentElement.scrollHeight,16000),scale:1})') }, 30000);
      png = Buffer.from(r.data, 'base64');
    } else png = (await tab.screenshot('png')).data;
    // JAIL3 (b): lib/shots.mjs, where it goes (the worker's own folder) and whether it is inline.
    const plan = shotPlan({ state: STATE, session: s, fullPage: !!a.full_page, inline: a.inline });
    const file = saveShot(plan, png, STATE);
    return shotResult(png, { ...plan, file });
  }),
);

server.registerTool(
  'browser_back',
  { description: 'Go back in history. Returns the URL and title.' + S, inputSchema: { session: SESSION } },
  serial(async (a, tab) => text(await act(tab, 'go back'))),
);

server.registerTool(
  'browser_tabs',
  {
    description: 'List the sessions and other tabs with their URLs ([name] = the session that owns it, * = yours). `switch` = index of a free tab to make your session\'s tab, `close` = index of a free tab to close, `new` = URL to open in a new tab that becomes your session\'s.' + S,
    inputSchema: { switch: z.number().int().optional(), close: z.number().int().optional(), new: z.string().optional(), session: SESSION },
  },
  serial(async (a, tab, s) => {
    if (s === 'main' || getSession(s)) await tab.attach();
    const owner = () => Object.fromEntries(Object.entries(sessions()).map(([n, v]) => [v.id, n]));
    let list = await pages();
    const free = (i) => {
      const t = list[i];
      if (!t) throw new Error(`no tab ${i}`);
      const o = owner()[t.id];
      if (o && o !== s) throw new Error(`tab ${i} belongs to session "${o}"`);
      return t;
    };
    if (a.new) {
      const { targetId } = await (await browserCdp()).send('Target.createTarget', { url: normUrl(a.new), newWindow: true, background: true });
      await tab.follow(targetId);
      await tab.settle(800);
    } else if (a.switch != null) {
      await tab.follow(free(a.switch).id);
    } else if (a.close != null) {
      const t = free(a.close);
      if (t.id === tab.id) throw new Error(s === 'main' ? 'that is the main tab' : 'that is your session\'s tab: use browser_close');
      await http(`/json/close/${t.id}`);
    }
    list = await pages();
    const own = owner();
    const rows = list.slice(0, 8).map((t, i) => `${t.id === tab.id ? '*' : ' '}${i}${own[t.id] ? ` [${own[t.id]}]` : ''} ${clip(t.title || t.url, 36)} (${clip(t.url, 50)})`);
    return text(rows.join('\n') + (list.length > 8 ? `\n… ${list.length - 8} more` : ''));
  }),
);

server.registerTool(
  'browser_close',
  { description: 'Close a session: its tab and its canvas view. "main" cannot be closed. Workers: close your own session when done.', inputSchema: { session: z.string().describe('The session to close (never "main")') } },
  serial(async (a, tab, s) => {
    if (s === 'main') throw new Error('"main" can\'t be closed');
    const rec = getSession(s);
    if (!rec) return text(`no session "${s}"`);
    fs.rmSync(path.join(STATE, 'audio-routed', String(rec.id)), { force: true });
    if (rec.private) await closeContext(rec); // its context: tabs, cookies, storage, cache (lib/private.mjs)
    else if (rec.id) await http(`/json/close/${rec.id}`).catch(() => {});
    await dropSink(STATE, s).catch(() => {});
    tab.c?.close();
    tabs.delete(s);
    dropSession(s);
    dropChoice(s);
    for (const f of ['event', 'control']) fs.rmSync(statePath(f, s), { force: true });
    clearSound(STATE, s);
    let view = '';
    if (rec.item) {
      view = await upa('canvas_close', { item_id: rec.item }).then(() => ' and its canvas view', () =>
        upa('canvas_set_state', { item_id: rec.item, state: { session: s, closed: true } }).then(() => ' (its canvas view shows it closed)', () => ''));
    }
    // BR3: its pop-ups' own canvas tabs too.
    await Promise.all(Object.values(rec.popupItems ?? {}).map((item) => upa('canvas_close', { item_id: item }).catch(() => {})));
    return text(`closed ${rec.private ? 'private ' : ''}session "${s}"${view}${rec.private ? (rec.profile ? ` (cookies kept in profile "${rec.profile}")` : ' (nothing kept)') : ''}`);
  }),
);

server.registerTool(
  'browser_downloads',
  { description: 'Files the session downloaded (saved under their own names in the downloads folder): in progress, then the last 5: name, size, path.' + S, inputSchema: { session: SESSION } },
  serial(async (a, tab, s) => {
    const rows = downloads.list(s);
    return text(rows.length ? rows.join('\n') : `no downloads in session "${s}"`);
  }),
);

// The secrets vault (the launchpad's Settings → Vault): the agent server types (or compares) the value, this tool never
// holds it, and the result never contains it. Only entry names and field labels reach the session.
// In Kriya One (KRIYA_MODE=one) the vault is the agent's own: Kriya One settings → Vault.
const VAULT_AT = process.env.KRIYA_MODE === 'one' ? 'Kriya One settings → Vault' : 'the launchpad: Settings → Vault';
server.registerTool(
  'browser_list_secrets',
  { description: `The vault entries you may have typed into a page (the user saved them in ${VAULT_AT}): entry names, their sites and field labels. Never the values: those are typed by browser_fill_secret without you seeing them. One-time codes: browser_fill_otp (where the user allowed it), else browser_handoff.`, inputSchema: {} },
  async () => {
    try {
      const r = await upa('vault_list', {});
      if (!r.entries.length) return text(`no vault entries: the user adds them in ${VAULT_AT}`);
      return text(r.entries.map((e) => `${e.name} (${e.sites.join(', ')}): ${e.fields.join(', ')}${e.totp?.length ? ` [authenticator: ${e.totp.join(', ')}: browser_fill_otp source totp]` : ''}${e.scope === 'company' ? ' [company]' : ''}`).join('\n'), 2000);
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'browser_fill_secret',
  {
    description:
      'Type a value from the vault (browser_list_secrets) into a field of the current page, without you ever seeing it: e.g. entry "Income Tax", field "Password", target "the password box". ' +
      'The page must be on one of the entry\'s sites, or it is refused. The first use of an entry in your session asks the user to approve (it waits up to a minute; if still pending, call again after the approval). ' +
      'Returns "filled <field> of <entry>". Then submit with browser_act. One-time codes: browser_fill_otp.' + S,
    inputSchema: { entry: z.string().describe('Vault entry name'), field: z.string().describe('Field label, e.g. Password'), target: z.string().optional().describe('The field to type into, in plain words ("the password box"); default: the field that has the focus'), session: SESSION },
  },
  serial(async (a, tab, s) => {
    await tab.attach();
    if (a.target) {
      const clicked = await act(tab, `click ${a.target}`);
      if (/FAILED/.test(clicked)) return text(`nothing typed: ${clicked}`);
    }
    const r = await upa('vault_fill', { entry: a.entry, field: a.field, target_id: tab.id, browser_session: s });
    mark(tab, { kind: 'status', text: r.text });
    return text(r.text + note(s));
  }),
);

server.registerTool(
  'browser_check_secret',
  {
    description:
      'Check what a page shows against a value in the vault, without you seeing the value: e.g. entry "Income tax portal", field "Secure access message", target "the secure access message" (the text at that place on the page), ' +
      'or `text` instead of target: the text you read on the page. Case and all spaces and line breaks are ignored. Returns only "matches" or "doesn\'t match" (never the value or the page text). ' +
      'Same rules as browser_fill_secret: only on the entry\'s sites, the first use of an entry in your session asks the user, every check is logged, and only a few checks per field and session.' + S,
    inputSchema: { entry: z.string().describe('Vault entry name'), field: z.string().describe('Field label, e.g. Secure access message'), target: z.string().optional().describe('Where the text is on the page, in plain words ("the secure access message")'), text: z.string().max(2000).optional().describe('Or: the text you see, to compare instead of a target'), session: SESSION },
  },
  serial(async (a, tab, s) => {
    if (!a.target === (a.text === undefined)) return text('give either target (a place on the page) or text (what you read there), not both or neither');
    await tab.attach();
    let at;
    if (a.target) {
      // The place only: the agent server reads the text there itself, so it never comes back to this tool.
      const f = await locate(tab, a.target, { scroll: true, text: true });
      if (!f) return text(`nothing checked: not found on screen: "${clip(a.target, 80)}" (scroll, or describe it by its visible text)`);
      if (!f.inView) return text(`nothing checked: "${clip(a.target, 80)}" is off screen; scroll first`);
      at = [f.x, f.y];
    }
    const r = await upa('vault_check', { entry: a.entry, field: a.field, target_id: tab.id, browser_session: s, ...(at ? { at } : { text: a.text }) });
    mark(tab, { kind: 'status', text: `checked ${a.field}: ${r.text}` });
    return text(r.text + note(s));
  }),
);

server.registerTool(
  'browser_upload',
  {
    description: 'Attach a file (or several) to a file input of the page: e.g. target "the Upload document button", path "/shared/Invoices/inv-12.pdf". Works for visible inputs, hidden ones behind a button and the file chooser a button opens. ' +
      'Only files in the shared folder, the downloads or your own folders; secret-looking files (keys, .env, credentials) are refused. Returns what the page now has. Then submit with browser_act.' + S,
    inputSchema: { target: z.string().describe('The upload button / file field, in plain words'), path: z.union([z.string(), z.array(z.string()).min(1).max(10)]).describe('File path, or a list of paths'), session: SESSION },
  },
  serial(async (a, tab, s) => text((await upload(tab, a.target, [a.path].flat(), (ev) => mark(tab, ev))) + note(s))),
);

server.registerTool(
  'browser_print_pdf',
  { description: 'Save the current page as a PDF (as Print → Save as PDF) into /shared/Outputs (or the downloads folder). Returns the path.' + S, inputSchema: { name: z.string().max(120).optional().describe('File name or path (default: the page title)'), landscape: z.boolean().optional(), session: SESSION } },
  serial(async (a, tab, s) => {
    await tab.attach();
    const r = await printPdf(tab, { name: a.name, landscape: a.landscape }, s);
    return text(`saved the page as a PDF (${Math.round(r.bytes / 1024)} KB) → ${r.file}`);
  }),
);

server.registerTool(
  'browser_unlock_pdf',
  {
    description: 'Open a password-protected PDF (e.g. a downloaded statement or Form 16) with a vault value as its password, e.g. entry "Income tax portal", field "Date of birth": the agent server unlocks it and saves an unlocked copy next to it ("<name> (unlocked).pdf"); you never see the password. ' +
      'The first use of an entry in your session asks the user. Returns the path of the copy.' + S,
    inputSchema: { path: z.string().describe('The locked PDF'), entry: z.string().describe('Vault entry name'), field: z.string().describe('The field that is the password, e.g. Date of birth, PDF password'), session: SESSION },
  },
  serial(async (a, tab, s) => {
    const file = checkFile(a.path);
    if (!/\.pdf$/i.test(file)) throw new Error('not a PDF');
    let target;
    try { await tab.attach(); target = tab.id; } catch {}
    const r = await upa('vault_unlock_pdf', { entry: a.entry, field: a.field, path: file, browser_session: s, ...(target ? { target_id: target } : {}) });
    if (!r.data) return text(r.text);
    const out = saveUnlocked(file, r.data, s);
    return text(`${r.text} → ${out}`);
  }),
);

server.registerTool(
  'browser_extract_table',
  {
    description: 'Save a table of the page to a CSV or Excel (.xlsx) file without reading it into your context: `which` = its number on the page (1 = first) or words from its title/headers (default: the biggest), `all_pages` follows the page\'s Next button (up to `max_pages`, default 20). ' +
      '`out` = a file name (saved in /shared/Outputs) or path; .csv or .xlsx (default .xlsx). Returns the path and the row count only.' + S,
    inputSchema: { which: z.string().max(200).optional(), all_pages: z.boolean().optional(), max_pages: z.number().int().min(1).max(200).optional(), out: z.string().max(300).optional(), session: SESSION },
  },
  serial(async (a, tab, s) => {
    await tab.attach();
    const info = await tab.info();
    const t = await extract(tab, { which: a.which, allPages: !!a.all_pages, maxPages: a.max_pages ?? 20 });
    const file = outPath(a.out, `${info.title || 'table'} table`, '.xlsx', s);
    writeTable(file, t.header, t.rows, info.title);
    return text(`saved ${t.rows.length} rows${t.header ? ' + a header' : ''} from ${t.pages} page${t.pages > 1 ? 's' : ''}${t.more ? ` (stopped at max_pages ${a.max_pages ?? 20}: there are more)` : ''} → ${file}`);
  }),
);

server.registerTool(
  'browser_permissions',
  {
    description: 'Site permissions: notifications, geolocation, camera, microphone and clipboard are denied on every site (never a prompt) unless a rule allows them. With no arguments: list the rules. With site + permission + setting (allow, deny, default = remove the rule): set one; a geolocation allow can carry latitude/longitude to report. Ask the user before allowing camera, microphone or location.',
    inputSchema: { site: z.string().max(200).optional(), permission: z.string().max(40).optional(), setting: z.enum(['allow', 'deny', 'default']).optional(), latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional() },
  },
  async (a) => {
    try {
      if (!a?.site && !a?.permission && !a?.setting) return text(describePermissions(), 1500);
      if (!a.site || !a.permission || !a.setting) return text('give site, permission and setting (or nothing, to list the rules)');
      const list = setRule(a.site, a.permission, a.setting, a.latitude != null && a.longitude != null ? { latitude: a.latitude, longitude: a.longitude } : {});
      await applyPermissions(true).catch(() => {});
      return text(`saved; ${describePermissions(list)}`, 1500);
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'browser_show',
  { description: 'Open (or focus) the live view of the session on the canvas ("Browser · <session>"). The user watches every step there and can take control to click and type (e.g. to log in).' + S, inputSchema: { session: SESSION } },
  serial(async (a, tab, s) => {
    await tab.attach({ create: true });
    const open = (item) => upa('canvas_open_tool', { tool: 'web-browser', title: `Browser · ${s}${getSession(s)?.private ? ' (private)' : ''}`, ...(item ? { item_id: item } : {}), state: { session: s, opened: Date.now() }, focus: true });
    const prev = getSession(s)?.item;
    const r = await open(prev).catch((e) => {
      if (!prev) throw e;
      return open(null); // closed by the user: open a fresh one
    });
    saveSession(s, { item: r.item_id });
    return text(`shown on the canvas (item ${r.item_id}, session ${s}); grounding: ${await grounding(s)}; page ${pageLine(await tab.info())}`);
  }),
);

// browser_audio (lib/sound.mjs): the live view's sound for this session, and its "Tap to hear" button.
server.registerTool(
  'browser_audio',
  {
    description: 'Let the user hear the browser ("turn on the browser speaker"): on: true streams the session\'s sound to its live view, even where Settings has "Stream audio to the live view" off (for this session only), and the live view shows a big "Tap to hear" button (browsers start sound only after a tap on that device; one tap plays it). on: false mutes and stops. volume: 0–100. ' +
      'Answers one line: "playing", "sound on; waiting for a tap on <device>", "sound off", or "sound is turned off by your admin" (Launchpad settings: agents may not turn sound on; tell the user). No live view open: browser_show first.' + S,
    inputSchema: { on: z.boolean(), volume: z.number().min(0).max(100).optional(), session: SESSION },
  },
  async (a) => {
    try {
      const s = sessionName(a?.session);
      return text(await soundVerb(STATE, s, { on: a.on, volume: a.volume }, await refreshSettings(STATE, upa)));
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'browser_grounding',
  {
    description:
      'Which vision model finds elements for your session, and switch it: without `use`, the active one and the choices; with `use` your session switches at once. ' +
      'You may switch only between "dom" and "locateanything"; any other model (Holo, "+ zoom", …) is the user\'s choice, in the live view\'s dropdown or Settings. For one call only, pass `grounding` to browser_act / browser_find instead. Only switch when asked to, or when the current one keeps missing.' + S,
    inputSchema: { use: z.string().optional().describe('"dom" or "locateanything"'), session: SESSION },
  },
  serial(async (a, tab, s) => {
    if (a.use !== undefined) {
      let id;
      try { id = agentChoice(a.use); } catch (e) { return text(`not switched: ${e.message}`); }
      await setChoice(s, id);
    }
    const list = (await options(s)).map((o) => `${o.id} (${o.name})`).join(', ');
    return text(`grounding: ${await grounding(s)} [${resolve(s).id}]; choices: ${list}`);
  }),
);

// browser_handoff, browser_fill_otp (lib/handoff.mjs).
registerHandoffTools(server, { z, serial, text, upa, note, SESSION, S });
// browser_network, flow_to_tool (lib/netcapture.mjs, docs/NETWORK-CAPTURE.md).
registerNetworkTools(server, { z, serial, text, upa, wrapped, SESSION, S });

await server.connect(new StdioServerTransport());
process.stdin.on('end', () => { for (const t of tabs.values()) t.c?.close(); process.exit(0); });
