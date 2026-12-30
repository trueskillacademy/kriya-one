// Review mode: the focused canvas item full screen with a few controls of its own (and one slim approval bar), its
// keys, browser full screen, and the clicker's page scroll inside the reviewed item.
import { browserScroll } from '/ui/browserscroll.js';
import { icon } from '/ui/icons.js';
import { keyCaptured } from '/ui/keycapture.js';
import { scrollPage } from '/ui/pagescroll.js';
import { pickForReview } from '/ui/pendingapprovals.js';
import { isPhoneView, phoneScroll } from '/ui/phonekeys.js';
import { pointApi, pointButton } from '/ui/review.js';
import { voice } from '/ui/voice.js';
import { api } from '/ui/app/api.js';
import { denyButton, pendingApprovals, tapDecide } from '/ui/app/approvals.js';
import { focusItem, frame, hasVersions, registerReviewUi, renderCanvas, step } from '/ui/app/canvas.js';
import { place } from '/ui/app/canvasplace.js';
import { h, toast } from '/ui/app/dom.js';
import { registerPainter } from '/ui/app/render.js';
import { reviewOn, S } from '/ui/app/state.js';

// ---------------- review mode ----------------
// One canvas item, the focused one, fills the whole screen: no chat, top bar or tab row. A small dot bottom left shows
// what the assistant is doing; the voice overlay, Point & say, approvals, toasts and the updates pill stay. The setting
// is shared by every panel of this agent (POST /api/review-mode; the agent's review_mode verb), arrives with the canvas
// event, and is kept in localStorage so a reload starts in it before the state loads. Turned on here by hand, the page
// also goes browser full screen (inside the launchpad too: its iframe allows it); leaving full screen leaves review mode.

const REVIEW_KEY = 'upa.review';
const $reviewBtn = document.getElementById('btn-review');
const updatesHome = place.updates && { parent: place.updates.parentElement, next: place.updates.nextSibling };
let fsOurs = false; // this tab asked for browser full screen (so leaving it ends review mode, and review off leaves it)

function applyReview() {
  const on = reviewOn();
  place.root.classList.toggle('review', on);
  $reviewBtn.setAttribute('aria-pressed', String(on));
  $reviewBtn.classList.toggle('on', on);
  try {
    localStorage.setItem(REVIEW_KEY, JSON.stringify({ on, seq: S.canvas.review?.seq ?? 0 }));
  } catch {}
  if (!on) {
    leaveFullscreen();
    if (updatesHome && place.updates.parentElement !== updatesHome.parent) updatesHome.parent.insertBefore(place.updates, updatesHome.next);
    place.dotLabel(false);
  }
  place.dot();
}

/** From this panel (button, R, Esc, ⋯ menu, clicker). gesture: a user action, which may enter browser full screen. */
export async function setReviewMode(on, gesture = false) {
  if (on && !S.canvas.items.length) return toast('Nothing on the canvas to review yet');
  const before = S.canvas.review ?? null;
  if (gesture && on) enterFullscreen();
  S.canvas.review = { ...(before ?? { seq: 0 }), on };
  applyReview();
  renderCanvas();
  try {
    await api('/api/review-mode', { on, ...(on && place.part ? { item_id: S.canvas.focus } : {}) });
  } catch (e) {
    S.canvas.review = before;
    applyReview();
    renderCanvas();
    toast(`Review mode: ${e.message}`);
  }
}
$reviewBtn.onclick = () => setReviewMode(!reviewOn(), true);

function enterFullscreen() {
  const d = document.documentElement;
  if (document.fullscreenElement || !d.requestFullscreen) return;
  d.requestFullscreen({ navigationUI: 'hide' }).then(() => (fsOurs = true), () => {});
}
function leaveFullscreen() {
  const ours = fsOurs;
  fsOurs = false;
  if (ours && document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

const typing = () => {
  const a = document.activeElement;
  return !!a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable || (a.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit'].includes(a.type)));
};

/**
 * The clicker's ▲ ▼ in review mode: a page up / down in the reviewed item (80% of its height, smooth). Same-origin
 * pages (canvas pages, tool apps) are scrolled from here, an inner scroller too (web/pagescroll.js); a cross-origin page
 * is asked through its upa bridge when it has one (best effort: a page without the bridge doesn't move). At the bottom
 * (or top) another press only nudges the item: it never switches to another one.
 */
let bumpSeq = 0;
/** Scroll the item on the canvas by a page (▲ ▼ in review mode), or by `frac` of one (the clicker's half-page actions). */
export function reviewScroll(d, frac) {
  if (phoneScroll(d, frac) || browserScroll(d, frac)) return;
  const el = frame?.el;
  if (!el) return;
  let doc = null;
  try {
    doc = el.contentDocument;
  } catch {}
  if (doc?.documentElement) {
    if (scrollPage(doc, d, frac) === 'end') scrollEnd(d);
    else setTimeout(() => pointApi.scrolled(), 450);
    return;
  }
  const win = el.contentWindow;
  if (!win) return;
  const id = `rs${++bumpSeq}`;
  const onReply = (e) => {
    if (e.source !== win || e.data?.id !== id) return;
    removeEventListener('message', onReply);
    if (e.data.end) scrollEnd(d);
  };
  addEventListener('message', onReply);
  setTimeout(() => removeEventListener('message', onReply), 1000);
  win.postMessage({ upa: 'scroll', id, page: d, ...(frac ? { frac } : {}) }, '*');
}
/** Already at the end: a small bump of the item, and a hint the first time. */
let endHinted = false;
export function scrollEnd(d) {
  const el = frame?.el;
  if (!el) return;
  el.classList.remove('bump-down', 'bump-up');
  void el.offsetWidth;
  el.classList.add(d > 0 ? 'bump-down' : 'bump-up');
  setTimeout(() => el.classList.remove('bump-down', 'bump-up'), 400);
  if (endHinted) return;
  endHinted = true;
  toast(`${d > 0 ? 'End' : 'Top'} of the page${S.canvas.items.length > 1 ? ' · Alt PageDown / PageUp or the arrows top right switch items' : ''}`, 2500);
}

/** The few controls review mode keeps, top right: the item and its version, talk, Point & say, the updates, leave. */
function reviewCtl(item) {
  // own-head: the phone's live view shows its own title in its header, so no second one here (web/phonekeys.js).
  return h('div', { class: `review-ctl${isPhoneView(item) ? ' own-head' : ''}`, role: 'toolbar', 'aria-label': 'Review mode' },
    place.updates,
    h('span', { class: 'rc-title', title: `${item.title}${hasVersions(item) ? ` · v${item.current}` : ''}` }, h('span', { class: 't' }, item.title), hasVersions(item) ? h('span', { class: 'v' }, `v${item.current}`) : null),
    // The clicker's ▲ ▼ scroll the page here, so switching items is these two (and Alt PageUp / PageDown).
    S.canvas.items.length > 1 ? h('button', { type: 'button', class: 'ghost icon-btn rc-prev', title: 'Previous item (Alt PageUp)', 'aria-label': 'Previous item', onclick: () => step(-1) }, icon('chevron-up')) : null,
    S.canvas.items.length > 1 ? h('button', { type: 'button', class: 'ghost icon-btn rc-next', title: 'Next item (Alt PageDown)', 'aria-label': 'Next item', onclick: () => step(1) }, icon('chevron-down')) : null,
    h('button', { type: 'button', class: `ghost icon-btn rc-talk${voice.state === 'rec' ? ' rec' : ''}`, title: 'Talk about this item (press again to send)', 'aria-label': 'Talk about this item', onclick: () => place.talk() }, icon('mic')),
    pointButton(),
    h('button', { type: 'button', class: 'ghost icon-btn rc-exit', title: 'Leave review mode (Esc)', 'aria-label': 'Leave review mode', onclick: () => setReviewMode(false, true) }, icon('minimize-2')),
  );
}

function emptyReview() {
  return h('div', { class: 'empty' }, h('h2', {}, 'Nothing to review'), h('p', {}, 'The canvas is empty.'),
    h('button', { type: 'button', onclick: () => setReviewMode(false, true) }, icon('minimize-2'), 'Leave review mode'));
}

let shownBar = null; // { sig, el }: the approval bar drawn last, and what it shows
const approvalDrafts = new Map(); // approval id → the comment typed so far (the bar is redrawn on every canvas change)
/** One slim bar at the bottom: the reviewed item's approval, else the newest other one (with a way to open its item). */
function reviewApprovalBar(item) {
  const all = pendingApprovals();
  const a = pickForReview(all, item.id);
  if (!a) return null;
  const other = a.itemId && a.itemId !== item.id ? S.canvas.items.find((i) => i.id === a.itemId) : null;
  // The same bar as is on screen: that very node again (renderItem leaves it where it is). A click whose mouse-down
  // landed on a node that has left the document by mouse-up is no click, and a canvas event can come at any moment.
  const sig = JSON.stringify([a.id, a.title, a.details, other?.id, other?.title, all.map((x) => x.title)]);
  if (shownBar?.sig === sig && shownBar.el.isConnected) return shownBar.el;
  const comment = h('input', { placeholder: 'What should change? (optional when approving)', 'aria-label': 'Comment', oninput: (e) => approvalDrafts.set(a.id, e.target.value) });
  comment.value = approvalDrafts.get(a.id) ?? '';
  const decide = (d, e) => tapDecide(e, a.id, { decision: d, comment: comment.value }).then((r) => r && approvalDrafts.delete(a.id), (err) => alert(err.message));
  const el = h('div', { class: 'approval-bar review-approval', 'data-approval': a.id },
    h('span', { class: 'flag' }, icon('shield-check'), 'Approval'),
    h('span', { class: 'q', title: a.details ? `${a.title}\n\n${a.details}` : a.title }, a.title),
    other ? h('button', { type: 'button', class: 'ghost small rc-open', title: `Review “${other.title}”`, onclick: () => focusItem(other.id) }, `on “${other.title}” ›`) : null,
    all.length > 1 ? h('span', { class: 'more', title: all.map((x) => x.title).join('\n') }, `+${all.length - 1} more`) : null,
    comment,
    denyButton(a.id, () => comment.value, (r) => r && approvalDrafts.delete(a.id)),
    h('button', { type: 'button', onclick: (e) => decide('changes', e) }, 'Request changes'),
    h('button', { type: 'button', class: 'primary', onclick: (e) => decide('approve', e) }, 'Approve'));
  shownBar = { sig, el };
  return el;
}

registerPainter('review', applyReview);
registerReviewUi({ setMode: setReviewMode, ctl: reviewCtl, approvalBar: reviewApprovalBar, empty: emptyReview });

/** Boot (app.js): the keys, leaving with the browser's full screen, and review mode right away when this browser was in it. */
export function startReviewMode() {
  // Esc in browser full screen never reaches the page: the browser leaves full screen, and that leaves review mode.
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement || !fsOurs) return;
    fsOurs = false;
    if (reviewOn()) void setReviewMode(false);
  });
  // R toggles, Esc leaves (first point mode, when that is on). Keys the clicker, a menu or a dialog took don't count.
  // In review mode Alt + PageUp / PageDown switch items (the clicker's ▲ ▼, plain PageUp / PageDown, scroll the page).
  window.addEventListener('keydown', (e) => {
    if (keyCaptured(e.target) || !place.keys()) return;
    if (reviewOn() && e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'PageDown' || e.key === 'PageUp') && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      if (!e.repeat) step(e.key === 'PageUp' ? -1 : 1);
      return;
    }
    if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || typing() || document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && reviewOn()) {
      e.preventDefault();
      if (pointApi.active()) pointApi.set(false);
      else void setReviewMode(false, true);
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      void setReviewMode(!reviewOn(), true);
    }
  });
  // Start in review mode right away when this browser was in it (the state from the server follows).
  try {
    const c = JSON.parse(localStorage.getItem(REVIEW_KEY) ?? 'null');
    if (c?.on === true) S.canvas.review = { on: true, seq: Number(c.seq) || 0 };
  } catch {}
  applyReview();
}
