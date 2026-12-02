// Kriya One's setup and Settings page: the state the modules share. Importers read the exported bindings (S, M,
// step) live and change them only through the setters here. render() repaints the page: web/one.js registers the
// painter (onRender), so a card can ask for a repaint without importing the shell.
import { api, nativeFetch } from './core.js';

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
  return reload();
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
