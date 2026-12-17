// NAT-CHATFS1: two independent pane full-screen toggles (chat full-screen and canvas full-screen),
// separate from review mode, remembered per session (sessionStorage), reachable by button, ⋯ menu,
// Escape, and voice phrase. Also provides chat scrolling for the clicker LEFT/RIGHT remap.
import { icon } from '/ui/icons.js';
import { keyCaptured } from '/ui/keycapture.js';
import {
  applyPaneFsPhrase,
  initPaneFsVoice,
  loadPaneFs,
  nextPaneFs,
  normalizePaneFs,
  parsePaneFsPhrase,
  savePaneFs,
} from '/ui/panefs.js';
import { $messages, toast } from '/ui/app/dom.js';
import { setReviewMode } from '/ui/app/review-mode.js';
import { reviewOn } from '/ui/app/state.js';

const $chatBtn = document.getElementById('btn-chat-fs');
const $canvasBtn = document.getElementById('btn-canvas-fs');

let mode = 'none'; // 'none' | 'chat' | 'canvas'

function storage() {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

const typing = () => {
  const a = document.activeElement;
  return !!a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable || (a.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit'].includes(a.type)));
};

function renderButtons() {
  if ($chatBtn) {
    const on = mode === 'chat';
    $chatBtn.setAttribute('aria-pressed', String(on));
    $chatBtn.classList.toggle('on', on);
    $chatBtn.title = on ? 'Exit chat full screen (Esc)' : 'Chat full screen';
    $chatBtn.setAttribute('aria-label', on ? 'Exit chat full screen' : 'Chat full screen');
    $chatBtn.replaceChildren(icon(on ? 'minimize' : 'maximize'));
  }
  if ($canvasBtn) {
    const on = mode === 'canvas';
    $canvasBtn.setAttribute('aria-pressed', String(on));
    $canvasBtn.classList.toggle('on', on);
    $canvasBtn.title = on ? 'Exit canvas full screen (Esc)' : 'Canvas full screen';
    $canvasBtn.setAttribute('aria-label', on ? 'Exit canvas full screen' : 'Canvas full screen');
    $canvasBtn.replaceChildren(icon(on ? 'minimize' : 'maximize'));
  }
}

function applyPaneFs() {
  document.body.classList.toggle('chat-fs', mode === 'chat');
  document.body.classList.toggle('canvas-fs', mode === 'canvas');
  renderButtons();
}

/** Current pane full-screen mode ('none' | 'chat' | 'canvas'). */
export const paneFsMode = () => mode;

/** True when chat full-screen is active (and not overridden by review mode). */
export const chatFullscreenOn = () => mode === 'chat' && !reviewOn();

/** True when canvas full-screen is active (and not overridden by review mode). */
export const canvasFullscreenOn = () => mode === 'canvas' && !reviewOn();

/** True when either chat or canvas full-screen is active (and not overridden by review mode). */
export const paneFullscreenOn = () => (mode === 'chat' || mode === 'canvas') && !reviewOn();

/** Set pane full-screen mode, persist for this session, and update the layout. */
export function setPaneFs(next, { announce = true } = {}) {
  const m = normalizePaneFs(next);
  // Entering chat or canvas full-screen while in review mode exits review mode so the chosen pane shows.
  if (m !== 'none' && reviewOn()) void setReviewMode(false);
  mode = savePaneFs(storage(), m);
  applyPaneFs();
  if (announce) {
    toast(m === 'chat' ? 'Chat full screen · clicker ←/→ scroll chat · Esc to exit' : m === 'canvas' ? 'Canvas full screen · Esc to exit' : 'Split view restored', 2200);
  }
  return mode;
}

export const toggleChatFs = () => setPaneFs(nextPaneFs(mode, 'chat'));
export const toggleCanvasFs = () => setPaneFs(nextPaneFs(mode, 'canvas'));

/** Scroll the chat messages list up (dir < 0) or down (dir > 0) by 75% of the visible chat height. */
export function scrollChatBy(dir, { instant = false } = {}) {
  if (!$messages || !dir) return;
  const step = Math.max(120, Math.round($messages.clientHeight * 0.75));
  const delta = dir * step;
  if (typeof $messages.scrollBy === 'function') {
    $messages.scrollBy({ top: delta, behavior: instant ? 'auto' : 'smooth' });
  } else {
    $messages.scrollTop += delta;
  }
}

/** Handle a spoken voice phrase in talk.js. Returns a status string when consumed, else null. */
function handleVoicePhrase(text) {
  const parsed = parsePaneFsPhrase(text);
  const res = applyPaneFsPhrase(mode, parsed);
  if (!res) return null;
  if (res.changed || (res.mode !== 'none' && reviewOn())) setPaneFs(res.mode, { announce: true });
  else toast(res.status, 1800);
  return res.status;
}

/** Boot (app.js): restore this session's pane full-screen state and wire buttons, Esc, and voice phrases. */
export function startPaneFs() {
  mode = loadPaneFs(storage());
  applyPaneFs();
  if ($chatBtn) $chatBtn.onclick = () => toggleChatFs();
  if ($canvasBtn) $canvasBtn.onclick = () => toggleCanvasFs();
  initPaneFsVoice(handleVoicePhrase);
  window.addEventListener('keydown', (e) => {
    if (mode === 'none' || e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (reviewOn() || typing() || keyCaptured(e.target) || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    setPaneFs('none');
  });
}
