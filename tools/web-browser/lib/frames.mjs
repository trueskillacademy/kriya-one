// BR1: cross-origin iframes. The page's own script can't look into a frame from another origin, so the element list
// (lib/dom.mjs walk: same-origin frames only) used to stop at its border: a card form, a sign-in widget, an
// embedded checkout or a captcha was a blank box. Two kinds:
// - a frame from another SITE runs in its own renderer (an out-of-process iframe, OOPIF): the tab's connection
//   auto-attaches to it (a CDP flat child session, through the broker like everything else);
// - a frame from another origin of the SAME site (another port, another subdomain) shares the page's renderer: the
//   list runs in an isolated world made in that frame (Page.createIsolatedWorld), out of the page's reach.
// Each such frame is a "unit": the same element list runs inside it, and its rows are mapped to page coordinates
// through the frame element's content box in its parent (DOM.getFrameOwner + DOM.getBoxModel), frame by frame.
// A click on such a row is an ordinary page-level mouse event at that point: Chromium routes it into the frame, and
// keyboard focus follows the click, so typing after it goes into the frame's field.
import { JS_ELEMENTS, JS_RESOLVE } from './dom.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_UNITS = 12;
const TOP = { ox: 0, oy: 0, box: [0, 0, Infinity, Infinity] };

/** The tab's out-of-process frames, attached once per connection: Map sessionId -> {targetId, url, parent}. */
async function attachFrames(tab) {
  const c = tab.c;
  if (c.oopifs) return c.oopifs;
  const map = (c.oopifs = new Map());
  c.worlds = new Map(); // frameId -> isolated world's execution context id
  const auto = (sid) => c.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, 5000, sid).catch(() => {});
  c.on('Target.attachedToTarget', (p, parent) => {
    if (p.targetInfo?.type !== 'iframe') return;
    map.set(p.sessionId, { targetId: p.targetInfo.targetId, url: p.targetInfo.url, parent: parent ?? undefined });
    auto(p.sessionId); // a frame inside the frame
  });
  c.on('Target.detachedFromTarget', (p) => map.delete(p.sessionId));
  c.on('Target.targetInfoChanged', (p) => { for (const f of map.values()) if (f.targetId === p.targetInfo?.targetId) f.url = p.targetInfo.url; });
  await auto(undefined);
  await sleep(250); // the frames already there are reported right away
  return map;
}

async function run(c, unit, expr, arg, timeout = 5000) {
  const r = await c.send('Runtime.evaluate', { expression: `(${expr})(${JSON.stringify(arg)})`, returnByValue: true, awaitPromise: true, ...(unit.ctx ? { contextId: unit.ctx } : {}) }, timeout, unit.sid);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] ?? 'frame script failed');
  return r.result?.value;
}

/** An isolated world in a same-process frame, kept per frame until it navigates. */
async function worldOf(c, sid, frameId) {
  const known = c.worlds.get(frameId);
  if (known) {
    const ok = await c.send('Runtime.evaluate', { expression: '1', contextId: known, returnByValue: true }, 2000, sid).then(() => true, () => false);
    if (ok) return known;
  }
  const { executionContextId } = await c.send('Page.createIsolatedWorld', { frameId, worldName: 'kriya-frames', grantUniveralAccess: false }, 4000, sid);
  c.worlds.set(frameId, executionContextId);
  return executionContextId;
}

const originOf = (f) => f.securityOrigin || (() => { try { return new URL(f.url).origin; } catch { return f.url; } })();

/** Every cross-origin frame of the tab: [{frameId, sid, ctx, ownerSid, parent (unit or null = the page), url}]. */
async function units(tab) {
  const c = tab.c;
  const map = await attachFrames(tab);
  const oopifOf = new Map([...map].map(([sid, f]) => [f.targetId, sid]));
  const out = [];
  const owner = new Map(); // frameId -> the unit whose document holds it (null: the page)
  const visit = async (sid, node, unit) => {
    // `unit`: the unit this session's main frame belongs to (null for the page)
    const walk = async (n, parentUnit, parentOrigin) => {
      for (const ch of n.childFrames ?? []) {
        if (out.length >= MAX_UNITS) return;
        const f = ch.frame;
        if (oopifOf.has(f.id)) { owner.set(f.id, { parentUnit, ownerSid: sid }); continue; } // its own session, below
        if (originOf(f) === parentOrigin) { if (!parentUnit) await walk(ch, parentUnit, parentOrigin); continue; } // the parent's walk sees into it
        const u = { frameId: f.id, sid, ctx: null, ownerSid: sid, parent: parentUnit, url: f.url };
        try { u.ctx = await worldOf(c, sid, f.id); } catch { continue; }
        out.push(u);
        await walk(ch, u, originOf(f));
      }
    };
    await walk(node, unit, originOf(node.frame));
  };
  const top = await c.send('Page.getFrameTree', {}, 4000).catch(() => null);
  if (top) await visit(undefined, top.frameTree, null);
  // OOPIFs, parents first (a frame inside a frame is attached after its parent)
  for (const [sid, f] of map) {
    if (out.length >= MAX_UNITS) break;
    const at = owner.get(f.targetId) ?? { parentUnit: out.find((u) => u.sid === f.parent && !u.ctx) ?? null, ownerSid: f.parent };
    const u = { frameId: f.targetId, sid, ctx: null, ownerSid: at.ownerSid, parent: at.parentUnit, url: f.url };
    out.push(u);
    const tree = await c.send('Page.getFrameTree', {}, 4000, sid).catch(() => null);
    if (tree) await visit(sid, tree.frameTree, u);
  }
  return out;
}

/** Where unit `u`'s viewport starts in the top page: {ox, oy, box (its visible part), parentAt} or null when it
 *  isn't shown (no box, scrolled away). */
async function offsetOf(c, u, depth = 0) {
  if (depth > 5) return null;
  const parentAt = u.parent ? await offsetOf(c, u.parent, depth + 1) : TOP;
  if (!parentAt) return null;
  // the frame element lives in the parent's document: its session (and, for a same-process parent, its world is
  // irrelevant: DOM nodes are shared)
  const owner = await c.send('DOM.getFrameOwner', { frameId: u.frameId }, 4000, u.ownerSid).catch(() => null);
  if (!owner?.backendNodeId) return null;
  const bm = await c.send('DOM.getBoxModel', { backendNodeId: owner.backendNodeId }, 4000, u.ownerSid).catch(() => null);
  const q = bm?.model?.content;
  if (!q) return null;
  const x1 = Math.min(q[0], q[6]) + parentAt.ox, y1 = Math.min(q[1], q[3]) + parentAt.oy;
  const x2 = Math.max(q[2], q[4]) + parentAt.ox, y2 = Math.max(q[5], q[7]) + parentAt.oy;
  const box = [Math.max(x1, parentAt.box[0]), Math.max(y1, parentAt.box[1]), Math.min(x2, parentAt.box[2]), Math.min(y2, parentAt.box[3])];
  if (box[2] - box[0] < 2 || box[3] - box[1] < 2) return null;
  return { ox: x1, oy: y1, box, parentAt };
}

/** Is a frame element what the parent document shows at page point (x, y)? (Not covered by a banner there.) */
async function frameOnTop(c, u, at, x, y) {
  const parent = u.parent ?? { sid: undefined, ctx: null };
  const v = await run(c, parent, `(([x, y]) => { const e = document.elementFromPoint(x, y); return !!e && /^I?FRAME$/.test(e.tagName); })`, [x - at.parentAt.ox, y - at.parentAt.oy], 3000).catch(() => false);
  return !!v;
}

const hostOf = (u) => { try { return new URL(u).host || u; } catch { return String(u || '').slice(0, 40); } };
const inside = (b, x, y) => x >= b[0] && y >= b[1] && x < b[2] && y < b[3];

/**
 * The visible interactive elements of the tab's cross-origin frames, as element-list rows in page coordinates
 * (x, y, box), each with `frame: {id, gen, n}` for resolveFrameRow. W, H: the top page's viewport.
 */
export async function frameRows(tab, { W, H, max = 80 } = {}) {
  const c = tab.c;
  const rows = [];
  for (const u of await units(tab).catch(() => [])) {
    const at = await offsetOf(c, u);
    if (!at) continue;
    const r = await run(c, u, JS_ELEMENTS, { max }, 6000).catch(() => null);
    if (!r?.rows?.length) continue;
    const view = [Math.max(0, at.box[0]), Math.max(0, at.box[1]), Math.min(W, at.box[2]), Math.min(H, at.box[3])];
    for (let i = 0; i < r.rows.length && rows.length < max; i++) {
      const row = r.rows[i];
      const x = row.x + at.ox, y = row.y + at.oy;
      if (!inside(view, x, y) || !(await frameOnTop(c, u, at, x, y))) continue; // outside the frame's visible part, or covered
      const where = `frame "${hostOf(u.url)}"`;
      rows.push({ ...row, x: Math.round(x), y: Math.round(y), box: row.box.map((v, k) => Math.round(v + (k % 2 ? at.oy : at.ox))), ctx: row.ctx ? `${row.ctx} › ${where}` : where, frame: { id: u.frameId, gen: r.gen, n: i + 1 } });
    }
  }
  return rows;
}

/** "[n]" for a row of a cross-origin frame: the same element, still there and visible, at its page point now. */
export async function resolveFrameRow(tab, row) {
  const c = tab.c;
  const u = (await units(tab)).find((x) => x.frameId === row.frame.id);
  if (!u) return { stale: 'the frame it was in is gone (navigated or closed)' };
  const at = await offsetOf(c, u);
  if (!at) return { stale: 'its frame is no longer shown' };
  const r = await run(c, u, JS_RESOLVE, { n: row.frame.n, gen: row.frame.gen, role: row.role, name: row.name }, 5000).catch((e) => ({ stale: e.message }));
  if (!r || r.stale) return { stale: r?.stale ?? 'the frame changed' };
  const x = r.x + at.ox, y = r.y + at.oy;
  if (!inside(at.box, x, y) || !(await frameOnTop(c, u, at, x, y))) return { stale: 'it is no longer visible (scrolled away or covered)' };
  return { x, y, box: r.box.map((v, k) => v + (k % 2 ? at.oy : at.ox)), under: `${r.under} in frame "${hostOf(u.url)}"`, frame: { sid: u.sid, ctx: u.ctx, ox: at.ox, oy: at.oy } };
}

/** Run a page script inside a frame resolveFrameRow found (e.g. is the field at the frame's local point editable?). */
export const frameJs = (tab, frame, expr, arg) => run(tab.c, frame, expr, arg);

/** What is at page point (x, y), looking into a cross-origin frame there: 'button "Pay" in frame "pay.example"'. */
export async function underAt(tab, x, y, JS_AT) {
  const top = await tab.js(JS_AT, [x, y]).catch(() => '');
  if (!/^i?frame\b/i.test(top || '')) return top || '';
  const c = tab.c;
  let best = null;
  for (const u of await units(tab).catch(() => [])) {
    const at = await offsetOf(c, u);
    if (at && inside(at.box, x, y)) best = { u, at }; // the innermost wins (parents come first)
  }
  if (!best) return top;
  const inner = await run(c, best.u, JS_AT, [x - best.at.ox, y - best.at.oy], 3000).catch(() => '');
  return inner ? `${inner} in frame "${hostOf(best.u.url)}"` : top;
}
