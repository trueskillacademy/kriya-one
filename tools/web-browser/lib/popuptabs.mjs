// BR3 (0.4.14, web-browser 1.13.0): each pop-up / new tab as its own canvas tab, a follow-up to BR2's tab strip.
// Off by default. On: a pop-up the session follows (lib/popups.mjs followPopups) gets a canvas tab of its own,
// "Pop-up · <title>": the live view pinned to that browser tab (server.mjs ?tab=), next to the session's own live
// view, which keeps its tab strip. Only while the session's live view is on the canvas (browser_show): a session
// nobody watches opens no tabs. When the pop-up closes, its canvas tab is closed too.
//
// The option: the live view's own switch (its ⚙ menu: state/popuptabs.json, wins) or the browser settings
// (popupTabs: the org's browserPopupTabs, KRIYA_BROWSER_POPUP_TABS=1). Canvas tabs are opened by the MCP servers
// (they have the agent's token; the view backend has none).
import fs from 'node:fs';
import path from 'node:path';
import { STATE, getSession, saveSession } from './browser.mjs';
import { readSettings } from './settings.mjs';

const FILE = () => path.join(STATE, 'popuptabs.json');

/** The live view's switch, when it was used: true / false; else null (the browser settings decide). */
export function popupTabsChoice() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    if (typeof j.on === 'boolean') return j.on;
  } catch {}
  return null;
}
/** On when the live view's switch says so, else when the browser settings do; off by default. */
export const popupTabsOn = () => popupTabsChoice() ?? readSettings(STATE).popupTabs === true;
export function setPopupTabs(on) {
  fs.mkdirSync(STATE, { recursive: true });
  const tmp = `${FILE()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ on: !!on, at: Date.now() }));
  fs.renameSync(tmp, FILE());
}

const host = (u) => { try { return new URL(u).host; } catch { return ''; } };
const titleFor = (p) => {
  const t = String(p.title || host(p.url) || p.url || 'New tab').trim().replace(/\s+/g, ' ');
  return `Pop-up · ${t.length > 50 ? `${t.slice(0, 49)}…` : t}`;
};

/** A canvas tab for pop-up p ({id, title, url}) of the session; its item id, or null (off, or no live view). */
export async function openPopupTab(upa, session, p) {
  if (!p?.id || !popupTabsOn()) return null;
  const rec = getSession(session);
  if (!rec?.item) return null;
  const items = rec.popupItems ?? {};
  if (items[p.id]) return items[p.id];
  const r = await upa('canvas_open_tool', { tool: 'web-browser', title: titleFor(p), state: { session, tab: p.id, popup: true }, focus: true });
  if (!r?.item_id) return null;
  saveSession(session, { popupItems: { ...(getSession(session)?.popupItems ?? {}), [p.id]: r.item_id } });
  return r.item_id;
}

/** Close the canvas tabs of the session's pop-ups that are gone (open: the browser tab ids open now). */
export async function closeGonePopupTabs(upa, session, open) {
  const items = getSession(session)?.popupItems;
  if (!items) return;
  const still = new Set(open);
  const gone = Object.entries(items).filter(([id]) => !still.has(id));
  if (!gone.length) return;
  await Promise.all(gone.map(([, item]) => upa('canvas_close', { item_id: item }).catch(() => {})));
  const keep = Object.fromEntries(Object.entries(getSession(session)?.popupItems ?? {}).filter(([id]) => still.has(id)));
  saveSession(session, { popupItems: keep });
}
