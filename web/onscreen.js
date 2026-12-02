// Is this panel the one on screen? Inside the launchpad every agent's panel stays mounted (an iframe kept alive,
// display:none while another agent is shown), and a hidden iframe keeps its size and reports
// document.visibilityState 'visible', so neither tells a hidden panel apart. The launchpad says it in its hello
// (self.shown, web/launchpad.js); an older launchpad that doesn't say, or a panel in its own tab, counts as shown.
// A hidden panel never starts a take and ignores talk keys and the clicker bridge (item 54: one spoken message
// reached two agents); one that is hidden mid-take drops the take and lets go of the mic.

let shown = true;
const hiddenListeners = new Set();
const changeListeners = new Set();

/** The launchpad's word (true / false). */
export function setShown(on) {
  const was = shown;
  shown = on !== false;
  if (was && !shown) for (const f of hiddenListeners) f();
  if (was !== shown) for (const f of changeListeners) f(shown);
}
/** Not hidden by the launchpad. */
export const panelShown = () => shown;
/** Shown, and the page itself is visible (not a background tab or a locked screen). */
export const onScreen = () => shown && document.visibilityState !== 'hidden';
/** Called when the launchpad hides this panel. */
export const onHidden = (f) => (hiddenListeners.add(f), () => hiddenListeners.delete(f));
/** Called whenever the launchpad shows or hides this panel (the gamepad's gate, web/gamepad.js). */
export const onShownChange = (f) => (changeListeners.add(f), () => changeListeners.delete(f));
