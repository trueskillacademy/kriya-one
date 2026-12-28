// Where the Settings page stands. On /setup (web/one.html) it is the whole page: the values here. The OS view shows the
// very same page inside a window (web/universe/panels/settings.js): it puts its own values in before it loads
// web/one.js, so the page's elements, its address and its scrolling are the window's, not the desktop's.
export const place = {
  /** The page's own elements (#app, #s-nav, the header's) are looked for in here. */
  root: document,
  /** Wears s-on, and holds the dialogs a card makes itself. */
  body: document.body,
  /** Gets --s-top and --s-strip. */
  sized: document.documentElement,
  /** The route: "#settings/<section>/<part>". Setting it goes there, as location.hash does. */
  get hash() {
    return location.hash;
  },
  set hash(to) {
    location.hash = to;
  },
  /** Another address for the route that shows (an older link). */
  rewrite: (to) => history.replaceState(history.state, '', to),
  back: () => history.back(),
  /** The page's title, and the name of what shows. */
  titled: (title, _name) => (document.title = title),
  toTop: () => scrollTo(0, 0),
  /** In the OS view: the way to Classic. null here, which is Classic. */
  toClassic: null,
};
export const byId = (id) => place.root.querySelector(`#${id}`);
