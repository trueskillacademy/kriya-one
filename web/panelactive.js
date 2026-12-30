// Which window the person is at: each page tells the server when it comes into view, goes out of it or gets the focus
// (POST /api/panel/active). A result the user waits for whose tab is gone (reloaded, closed) is read in the tab they used
// last, one that is in view (inbox.ts successor), and a Kriya Host clicker's press goes to the tab the user is at (inbox.ts
// foremostPanel). Classic (web/app/updates.js) and the OS view (web/universe/kriya/talk.js) share this.
import { clickerPins } from './clicker.js';

/**
 * o: { api(path, body), seen(): is this page on the screen (not only 'visible': see web/app/updates.js) }
 * Returns report(force): tells it when something changed (force: again, after the stream came back); null: nothing to tell.
 * clickers: the machines whose Kriya Host clicker this browser chose to get (web/clicker.js clickerPins, R20).
 */
export function activeReport({ api, seen }) {
  let reported = '';
  return (force = false) => {
    const visible = seen();
    const st = { visible, focused: visible && document.hasFocus(), clickers: clickerPins() };
    const key = JSON.stringify(st);
    if (key === reported && !force) return null;
    reported = key;
    return api('/api/panel/active', st).catch(() => (reported = ''));
  };
}
