// Scroll while watching (item 104), the backend's side. The clicker's scroll reaches api/scroll (server.mjs) also when the
// user has NOT taken control, if the panel's setting allows it (`watch: true` in the body). It is the only input that
// passes without control; api/input's clicks and keys are still sent by the view only in control.
//
// The assistant in the middle of a step: choice (b), a user scroll waits until the step ends. mcp.mjs marks each tool
// call of a session (state file step[-<session>].json) while it runs; a watch-mode scroll waits for it (at most
// WAIT_MS, then it is refused as 'busy', never applied mid-step), so a scroll never lands between the assistant's
// grounding and its click. Between steps nothing is broken either: acting by [n] re-resolves the element where it is
// now (lib/dom.mjs pageResolve: refused when scrolled away), and descriptions are grounded afresh each step. The
// assistant's next result also says that the user scrolled (userScrollNote), so it re-reads instead of trusting an
// older screenshot's positions.
import fs from 'node:fs';
import { statePath } from './browser.mjs';

export const STEP_STALE_MS = 3 * 60 * 1000; // a step marker older than this is a crashed call's: ignored
export const WAIT_MS = 15000;

/** How api/scroll may go: 'control' (the user has control: b26), 'watch' (only watching, the setting on), null (409). */
export function scrollGate({ control, watch }) {
  if (control) return 'control';
  return watch === true ? 'watch' : null;
}

// ---------------------------------------------------------------- the assistant's step marker (mcp.mjs serial)
export function markStep(s) {
  try { fs.writeFileSync(statePath('step', s), JSON.stringify({ at: Date.now(), pid: process.pid })); } catch {}
}
export function clearStep(s) {
  try { fs.rmSync(statePath('step', s), { force: true }); } catch {}
}
export function stepBusy(s, now = Date.now()) {
  try {
    const m = JSON.parse(fs.readFileSync(statePath('step', s), 'utf8'));
    return now - Number(m.at) < STEP_STALE_MS;
  } catch { return false; }
}

/** Wait while busy() (polling every `every` ms, at most `timeout`): {busy: still busy at the end, waited: ms}. */
export async function waitForStep(busy, { timeout = WAIT_MS, every = 100 } = {}) {
  const t0 = Date.now();
  while (busy()) {
    if (Date.now() - t0 >= timeout) return { busy: true, waited: Date.now() - t0 };
    await new Promise((r) => setTimeout(r, every));
  }
  return { busy: false, waited: Date.now() - t0 };
}

/** One after another per session: q(session, fn) → fn's result, after the session's earlier ones. */
export function queue() {
  const tails = new Map();
  return (s, fn) => {
    const run = (tails.get(s) ?? Promise.resolve()).then(fn);
    tails.set(s, run.catch(() => {}));
    return run;
  };
}

// ---------------------------------------------------------------- the note for the assistant's next result
const KEEP = 50;
export function recordUserScroll(s) {
  const p = statePath('userscroll', s);
  let at = [];
  try { at = JSON.parse(fs.readFileSync(p, 'utf8')).at ?? []; } catch {}
  at = [...at, Date.now()].slice(-KEEP);
  try { fs.writeFileSync(p, JSON.stringify({ at })); } catch {}
}

/** ' [the user scrolled …]' when the user scrolled the live view after `since` (ms), else ''. */
export function userScrollNote(s, since) {
  let at = [];
  try { at = JSON.parse(fs.readFileSync(statePath('userscroll', s), 'utf8')).at ?? []; } catch { return ''; }
  const n = at.filter((t) => t > since).length;
  return n ? `[the user scrolled the live view ${n}× since your last step: positions from earlier screenshots are out of date; browser_read again before acting by position]` : '';
}
