// Where the canvas stands: its tabs, item bar, list of canvases, menus, approvals and review mode (canvas.js, lifecycle.js,
// deletes.js, publish.js, review-mode.js). In Classic it is a part of the panel: canvashere.js puts the panel's parts in.
// In the OS view the same modules stand in the Whiteboard's window (web/universe/panels/whiteboard.js), which puts its
// own in before it loads them. So a change in Classic's canvas is one there too. Imports nothing.
export const place = {
  /** Wears `review` while review mode is on. */
  root: document.body,
  /** Holds what opens over the page: the lifecycle choice, the list of canvases, the question before a decision. */
  popups: document.body,
  /** The person asked for something in the chat or on the canvas: that pane shows (a phone has one at a time). */
  reveal: (_pane) => {},
  /** Words put into the message box, for the person to finish. */
  compose: (_text) => {},
  /** Wraps a request that gives the assistant something to do (its cue). */
  sent: (request, _voice) => request,
  /** Input inside a canvas page: the person is there. */
  active: () => {},
  watchFrame: (_el) => {},
  /** Review mode's status dot, and its label. */
  dot: () => {},
  dotLabel: (_open) => {},
  /** Talk about the item on the screen; again: send. */
  talk: () => {},
  /** The pill of background updates, which review mode takes into its bar. */
  updates: null,
  /** The empty canvas, when it is not Classic's desk. */
  empty: null,
  /** Something new came onto the canvas (a phone's tab wears a dot). */
  news: () => {},
  /** Do review mode's keys (R, Escape, Alt with PageUp and PageDown) count now? */
  keys: () => true,
  /** Pages that stay loaded behind the one on the screen: item → { itemId, el, url }. null: only that one is kept. */
  frames: null,
  /** Only a part of the canvas's items is shown here: what is meant for all of them names those. */
  part: false,
  /** Is this item shown here? In the OS view an app with a window of its own is not. */
  shows: (_item) => true,
  /** Called with the list of canvases each time it is drawn. */
  listed: (_drawer) => {},
  /** Closes the lifecycle choice and the list (lifecycle.js puts it in). */
  shut: () => {},
};
