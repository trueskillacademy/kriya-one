// Kriya One's setup and Settings page: the state the modules share. Importers read the exported bindings (S, M,
// step) live and change them only through the setters here. render() repaints the page: web/one.js registers the
// painter (onRender), so a card can ask for a repaint without importing the shell.
import { api, nativeFetch } from './core.js';
import { replayTheme } from '../themeprefs.js';

export let S = null; // /api/one/state
export const setS = (v) => (S = v);
/** Read the state again from the server. */
export const reload = async () => (S = await api('/api/one/state'));
/** While the password is not set: the server's status (codeNeeded: from another device; startedAgain). */
export let pending = null;
/** The first read: null while the setup's password is not set yet (the state needs a sign-in). */
export async function load() {
  const st = await (await nativeFetch('/api/one/status', { credentials: 'same-origin' })).json();
  pending = st.pending ? st : null;
  if (st.pending) return (S = null);
  await reload();
  if (S) replayTheme(); // NAT-FV1 F12: a theme picked on /setup before the password is saved now
  return S;
}

// The machines joined with Kriya Host (GET /api/one/machines): the Machines card keeps it fresh, the Devices tile counts it.
export let M = null;
export const setM = (v) => (M = v);

// The step survives a reload (Kriya One restarts itself to open its firewall for new voice servers).
export let step = Number(sessionStorage.getItem('kriya-one-step')) || 0;
export const setStep = (n) => (step = n);

let painter = () => {};
/** The page's painter (web/one.js). */
export const onRender = (fn) => (painter = fn);
/** Paint the page again from S: the same step or route redraws in place. */
export const render = () => painter();

// ---------------------------------------------------------------- SET2: the Settings mode (Express | Advanced)

/** The key this browser keeps the mode under until the server has one (and when it can't be reached). */
export const MODE_KEY = 'kriya-settings-mode';
export const MODES = ['express', 'advanced'];
const localMode = () => {
  try {
    const m = localStorage.getItem(MODE_KEY);
    return MODES.includes(m) ? m : null;
  } catch {
    return null;
  }
};
/** Which Settings the page shows: the account's choice (S.prefs), else this browser's, else Express. */
export const modeOf = () => (MODES.includes(S?.prefs?.settingsMode) ? S.prefs.settingsMode : localMode() ?? 'express');
/**
 * Switch the mode: only the view changes (no setting is written, nothing resets). Kept for the account
 * (POST /api/one/prefs, so it follows the user to the phone) and in this browser (the fallback).
 */
export async function setMode(m) {
  if (!MODES.includes(m)) throw new Error(`the mode is ${MODES.join(' or ')}`);
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {}
  if (S) S.prefs = { ...(S.prefs ?? {}), settingsMode: m };
  document.documentElement.dataset.settingsMode = m;
  return api('/api/one/prefs', { settingsMode: m }).catch(() => null);
}
