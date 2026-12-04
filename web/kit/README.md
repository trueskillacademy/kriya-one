# web/kit: the panel's building blocks

Plain ES modules and CSS: no framework, no build step. Everything is drawn with the brand tokens (`var(--ts-*)`,
`brands/<pack>/tokens.css`), so light and dark follow [theme.js](theme.js). Accessible (ARIA roles, `:focus-visible`
rings, keyboard) and touch-sized (44 px targets on a coarse pointer; the dialog is a bottom sheet on a phone).

| File | What |
|---|---|
| [theme.js](theme.js) | System / Light / Dark (a classic script in `<head>`; `TSKit.setMode`, `TSKit.isDark`, `TSKit.token`) |
| [dom.js](dom.js) | `h` (the one element helper of web/), `esc`, `on`, `reducedMotion` |
| [kit.js](kit.js) | `button`, `chip`, `toggle`, `openMenu` + `menuKeys`, `dialog` + `confirm`, `toast`, `tabs`, `segmented`, `card`, `field`, `formRow` + `rows`, `status`, `statusDot`, `emptyState`, `skeleton` + `skeletonCard` + `loading`, `copyButton`, `disclosure`, `kicker`, `kbd` |
| [live.js](live.js) | live views without jitter: `keyed` (a list patched in place), `sync` (a node brought in line with a fresh one), `patch` (a part drawn again, form-aware: Settings' cards), `followScroll` (a log that follows only at the bottom, with a "Jump to latest" pill) |
| [kit.css](kit.css) | their styles (`k-` classes) and the utilities `k-mono`, `k-kicker`, `k-grid-bg`, `k-input`, `k-sr`; `kit.js` links it on first import |
| [gallery.html](gallery.html), [gallery.js](gallery.js) | every block, live: **`/kit`** on the panel (signed in only) |

```js
import { h } from './kit/dom.js'; // from web/
import { button, card, chip, confirm, copyButton, dialog, disclosure, emptyState, field, formRow, kbd, kicker, loading, menuKeys, openMenu, rows,
  segmented, skeleton, skeletonCard, status, statusDot, tabs, toast, toggle } from './kit/kit.js';
```

Every block returns a real DOM element; the methods named below (`.select`, `.value`, `.set`…) are on that element.

A static page can use the classes without the script: `<link rel="stylesheet" href="/ui/kit/kit.css">` and
`<button class="k-btn k-btn--primary">`.

## dom.js

```js
h(tag, attrs = {}, ...kids)   // → an element
h('button', { class: 'k-btn', type: 'button', disabled: !ready, dataset: { act: 'save' }, style: { minWidth: '8ch', '--k-x': 1 }, onclick: save }, icon('check'), 'Save');
h('input', { type: 'text', value: name, required: true });      // value → the property; true → an empty attribute
h('p', { html: `Hello <b>${esc(who)}</b>` });                    // html → innerHTML: escape what you put in
const off = on(window, 'resize', relayout, { passive: true });   // off() removes it
if (!reducedMotion()) el.animate(…);
```

`attrs`: `class` → className; `html` → innerHTML; `value` → the property; `dataset: {…}`; `style` a string or an
object; a key starting with `on` whose value is a function → `addEventListener(key.slice(2))`; `true` → an empty
attribute; `null` / `undefined` / `false` skipped; anything else `setAttribute(String(value))`. Kids are flattened
deeply; `null` / `undefined` / `false` skipped; Nodes appended; anything else becomes text (never HTML).

## button

```js
button({ label, variant = 'secondary', size, icon, onClick, type = 'button', title, disabled, busy, attrs })
// → <button class="k-btn k-btn--{variant}">
button({ label: 'Save', variant: 'primary', onClick: save });
button({ label: 'Remove', variant: 'danger-quiet', size: 'sm', attrs: { 'data-act': 'remove' } });
button({ label: 'Settings', variant: 'icon', icon: 'settings' }); // icon-only: label → aria-label + title
btn.setAttribute('aria-busy', 'true'); await save(); btn.removeAttribute('aria-busy'); // a spinner; no clicks meanwhile
```

Variants: `primary` (the brand colour), `secondary` (default), `danger` (solid red: a confirm's action),
`danger-quiet` (red text: a row's Remove), `icon`. `size: 'sm'` for list rows. `icon` is a name from
[../icons.js](../icons.js) or a Node. A press sinks the button 1 px (≤ 120 ms). `aria-busy="true"` (or `busy: true`) puts a
spinner in place of the icon and blocks the pointer until it is taken off.

## chip

```js
chip(text, status = 'neutral', { dot, title, icon, onClick }) // → <span class="k-chip" data-status>; with onClick a <button class="k-chip">
chip('up · 3 ms', 'ok', { dot: true }); chip('down', 'down'); chip('default', 'info'); chip('not used', 'off');
```

Statuses: `ok` (green), `warn` (amber), `down` (red), `info` (blue), `off` (dashed, muted), `neutral`.

## toggle (switch)

```js
const sw = toggle({ label: 'Hands-free', checked: true, name, disabled, onChange: async (on) => save(on) });
sw.checked;   // read / set
sw.control;   // the <button role="switch" aria-checked>
```

`onChange` may return a promise; when it rejects, the switch goes back. Space / Enter / a click on it or its label
flip it.

## menu

```js
const m = openMenu(anchorButton, [
  { heading: 'Views' },
  { label: 'Workers', icon: 'bot', run: () => show('workers') },
  { label: 'Spoken replies', checked: true, run: toggleSpeak },   // menuitemcheckbox
  { label: 'Not now', disabled: true },
  '-',                                                            // a line
  { label: 'Restart', icon: 'refresh-cw', danger: true, kbd: 'Ctrl R', run: restart },
], { label: 'More', align: 'end' });
m.close();
```

`role="menu"` at the anchor (below it, or above when that has more room), the anchor gets `aria-haspopup` /
`aria-expanded`. Keys: ↓ ↑ (wrap), Home, End, a letter jumps to the next item starting with it, Enter / Space pick,
Esc closes and gives the focus back to the anchor, Tab closes. A click outside or a resize closes it.

A menu you draw yourself (the ⋯ menu, [../launchpad.js](../launchpad.js)) gets the same keys with
`menuKeys(menuEl, keydownEvent, (refocus) => close(refocus))`: it moves over `[role^=menuitem]` children and returns
true when it handled the key.

## dialog and confirm

```js
if (!(await confirm({ title: 'Remove Granite Speech?', message: 'Kriya will stop using it; you can add it again later.', ok: 'Remove', danger: true }))) return;
await confirm('Restart the assistant session? The conversation is kept.'); // OK / Cancel

const v = await dialog({ title: 'Unsaved changes', body: 'Save them before leaving?', tone, actions: [
  { label: 'Cancel', value: null }, { label: 'Discard', value: 'discard', variant: 'danger-quiet' }, { label: 'Save', value: 'save', variant: 'primary' },
] }); // → the action's value, or null (Esc, the backdrop)
```

A bigger one that stays open while you work in it (a machine's settings, [../one/cards/machinedialog.js](../one/cards/machinedialog.js)):

```js
dialog({ size: 'lg', head: headNode, labelledBy: 'its-h2-id', body: tabsNode, note: 'Changes apply immediately',
  actions: [{ label: 'Done', value: true }], onOpen: (d) => (keep = d), focus: () => firstTab, back: () => rowButton });
```

`size: 'lg'`: up to 760 px wide, a fixed head and foot with the body scrolling between them, a full-screen sheet on a
phone (≤ 640 px). `head` replaces the title; `note` sits at the start of the actions row; `onOpen(d)` hands over the
`<dialog>` (to draw into it later, or `d.close()`); `focus` is where the focus starts; `back()` is where it goes when
the element that opened the dialog was redrawn meanwhile.

A modal `<dialog>` (`showModal`: the page behind is inert); Tab and Shift+Tab wrap inside it; Esc or a click on the
backdrop is Cancel; the focus goes back to where it was. The last action is the main one and gets the focus, except
in a `danger` confirm: there the focus starts on Cancel, so Enter alone never deletes. `body` is text (blank lines
make paragraphs) or a Node. On a phone (≤ 520 px) it is a bottom sheet with full-width buttons.

**Use the kit's `confirm`, never `window.confirm`:** `npm run lint` runs [scripts/lint-kit.mjs](../../scripts/lint-kit.mjs),
which fails on `window.confirm(…)`, and on a bare `confirm(…)` in a file that doesn't import it from `kit/kit.js`.
Destructive actions use `danger: true` and say what happens and whether it can be undone, with the verb on the button
("Remove", "Delete", "Revoke"), not "OK".

## toast

```js
toast('Saved.', { status: 'ok' });                                     // 4 s
toast('Restart to apply.', { status: 'warn', ms: 0 });                 // stays until dismissed
toast('Granite Speech removed.', { action: { label: 'Undo', run: undo } });
```

A polite live region (`role="status"`) at the bottom centre; each toast has a Dismiss button.

## tabs

```js
tabs({ label, tabs: [{ id, label, icon?, badge?, panel, disabled? }], selected?, onChange?, name?, fit?, attrs? })
// → <div class="k-tabs"> <div role="tablist" aria-label> <button role="tab" data-tab=id>… </div> <div role="tabpanel" data-panel=id>… </div>
const t = tabs({ label: 'Settings', selected: 'models', onChange: (id) => (location.hash = `settings/${id}`), tabs: [
  { id: 'general', label: 'General', icon: 'settings', panel: generalCard },          // a Node
  { id: 'models', label: 'Models & services', badge: 3, panel: () => servicesCard() }, // a function: called when first shown
] });
t.select('general');           // true; false for an unknown id. { focus: true } moves the focus, { silent: true } skips onChange
t.selected;                    // 'general' (setting it selects silently)
t.panel('models');             // the <div role="tabpanel">
t.setBadge('models', 4);       // null removes it
```

Roving tabindex (Tab enters on the picked tab, Tab again goes to its panel, which has `tabindex="0"`). Keys: ← →
(wrap), Home, End move the focus and select. Hidden panels carry `hidden`. `name` is the prefix of the ids
(`{name}-tab-{id}`, `{name}-panel-{id}`); `fit` shares the width between the tabs. In a narrow container the tablist
scrolls sideways with scroll-snap (it never wraps) and keeps the picked tab in view.

## segmented

```js
segmented({ label, options: [{ value, label, icon?, title?, disabled? }], value, onChange?, name?, size?, disabled?, attrs? })
// → <div class="k-seg" role="radiogroup" aria-label> <button role="radio" aria-checked data-value>…
const s = segmented({ label: 'Theme', value: TSKit.mode(), onChange: (v) => TSKit.setMode(v), options: [
  { value: 'system', label: 'System', icon: 'monitor' }, { value: 'light', label: 'Light', icon: 'sun' }, { value: 'dark', label: 'Dark', icon: 'moon' } ] });
s.value;            // read; s.value = 'dark' paints it without calling onChange
```

Arrow keys (← → ↑ ↓, wrapping), Home and End move and select; roving tabindex. `onChange(value)` may return a promise;
when it rejects, the selection goes back (as `toggle` does). `size: 'sm'` for rows. An icon-only option needs `title`.

## card

```js
card({ title, kicker?, icon?, description?, actions?, level = 2, attrs? }, ...body)
// → <section class="k-card" aria-labelledby> <div class="k-card-head"> icon, kicker, <h2 class="k-card-title">, <p class="k-card-desc">, <div class="k-card-actions"> </div> <div class="k-card-body">
card({ title: 'Voice', kicker: 'audio', icon: 'mic', description: 'How Kriya listens and speaks.', actions: button({ label: 'Test', size: 'sm' }) }, rowsOrAnything);
card({ title: 'Assistant', attrs: { class: 'k-card--flush' } }, rows(…)); // the body edge to edge, a hairline under the header
```

`kicker` is text or a Node (`kicker('audio', { prompt: '#' })`); `level` picks h1…h6; `.body` is the body element.

## field

```js
field({ label, hint?, error?, control, optional?, attrs? })
// → <label class="k-field"> <span class="k-field-label">, the control, <span class="k-field-hint">, <span class="k-field-error" role="alert">
const f = field({ label: 'Service address', hint: 'http://host:port', control: h('input', { type: 'url', class: 'k-mono' }) });
f.setError('Nothing listens at this address.');   // aria-invalid on the control, the error shown; f.setError(null) clears
```

The control gets `aria-labelledby` (the label text only) and `aria-describedby` (the hint and the error). An input,
select or textarea directly inside is styled (the same look alone: `class="k-input"`). `optional: true` adds a small
"optional" (or your own word). A control that isn't an input, select or textarea (a `segmented`, a `toggle`) gets a
`<div class="k-field" role="group">` instead of the `<label>`: a click on a label's text would press its first button.

## formRow and rows

```js
formRow({ label, hint?, control, status?, attrs? })   // → <div class="k-row"> <div class="k-row-text"> label, hint </div> <div class="k-row-control"> control, status </div>
rows(...formRows)                                     // → <div class="k-rows">: hairlines between, and the container the rows measure
const st = status();
card({ title: 'Assistant', attrs: { class: 'k-card--flush' } }, rows(
  formRow({ label: 'Hands-free', hint: 'Keep listening after each reply.', control: toggle({ checked: true, onChange: save }) }),
  formRow({ label: 'Restart the assistant', hint: 'The conversation is kept.', control: restartBtn, status: st }),
));
```

The label and hint on the left, the control on the right, the status beside the control. `.k-rows` is a CSS container
(`container-type: inline-size`): under 480 px **of the container** (a phone, a side panel, a narrow card) each row
stacks, the control under its label. A switch, a segmented or an input is named by the row's label
(`aria-labelledby`); a button keeps its own words; the hint describes either. `status`: a `status()` element, a string,
or `true` for an empty one; `.status` and `.control` give them back.

## status

```js
status(text = '', kind = 'neutral', { busy?, icon? } = {})  // → <span class="k-status" role="status" aria-live="polite" data-status>
const st = status();
row.append(saveBtn, st);                 // NEXT TO the button that starts the action
st.set('Saving…', 'busy');               // a spinner
st.set('Saved', 'ok', { ms: 2500 });     // a tick that draws in; gone after 2.5 s (0 / undefined: stays)
st.set('Not reachable: nothing listens at :8150', 'down');
st.clear();
```

Kinds: `ok` (✓), `warn` (a triangle), `down` (✕), `info` (ⓘ), `neutral` (text only), `busy` (a spinner): never colour
alone. Empty, it takes no space (`:empty`). `icon`: an icons.js name or a Node in place of the kind's own; `false`: none.
Use it for the result of an action where the eye already is; a `toast` is for things that happened elsewhere.

## statusDot

```js
statusDot(kind = 'neutral', { pulse = false, label } = {})   // → <span class="k-dot" data-status data-pulse role="img" aria-label>
h('span', {}, statusDot('ok', { pulse: true, label: 'Running' }), ' running');
dot.set('down', { label: 'Stopped' });
```

`ok` | `warn` | `down` | `info` | `neutral`. `pulse` is a soft ring breathing out (a still halo under reduced motion).
Without `label` the dot is decoration (`aria-hidden`): say the status in words beside it.

## emptyState

```js
emptyState({ icon?, title, text?, action?, attrs? })   // → <div class="k-empty">
emptyState({ icon: 'server', title: 'No services yet', text: 'Add a speech, image or model service.', action: { label: 'Add a service', variant: 'primary', onClick: add } });
```

`action`: a Node, or `{ label, onClick, variant, icon }` for a button.

## skeleton and loading

```js
skeleton({ lines = 3, width?, height?, block? } = {})   // → <div class="k-skel" aria-hidden="true">: shimmering lines, the last one shorter; block: one rectangle
skeletonCard({ lines = 3 } = {})                        // → the outline of a card()
loading(promise, { skeleton?, render, error?, label = 'Loading…', attrs? })   // → <div class="k-loading" aria-busy="true">
panel.append(loading(api('/api/one/services'), {
  skeleton: skeletonCard,                               // a Node or a function; default: skeleton()
  render: (data) => servicesCard(data),                 // a Node, text, or an array of them
  error: (err) => status(`Couldn’t load the services: ${err.message}`, 'down'),   // the default: status(err.message, 'down')
}));
```

`loading` shows the skeleton until the promise settles, then swaps in `render(value)` (or `error(err)`; a `render`
that throws lands there too) and sets `aria-busy="false"`. `promise` may be a function returning one. `.ready` resolves
once the content is in. `width` / `height`: a number (px) or a CSS length.

## copyButton

```js
copyButton({ text, label = 'Copy', copied = 'Copied', failed = 'Couldn’t copy', size = 'sm', variant = 'secondary', icon = true, ms = 1400, onCopy, attrs })
copyButton({ text: token });                                        // → <button class="k-btn k-copy" aria-live="polite">
copyButton({ text: () => api('/api/one/pairing').then((r) => r.url), label: 'Copy the link' });
copyButton({ text: cmd, label: 'Copy the command', variant: 'icon' }); // icon-only: the label is its name
```

`text`: a string, or a function returning one or a promise of one. It copies with `navigator.clipboard.writeText`, and
where that is missing or refused (plain http on the LAN) with a hidden textarea and `document.execCommand('copy')`.
Then a tick and the `copied` label for 1.4 s (`data-copied` while shown), and back; a failure says "Couldn’t copy"
(`data-copy-failed`). The button keeps its width while the label changes.

## disclosure

```js
disclosure({ summary, open = false, name?, hint?, onToggle?, attrs? }, ...body)   // → <details class="k-disclosure"> <summary> chevron, summary, hint </summary> <div class="k-disclosure-body">
disclosure({ summary: 'Advanced', hint: '3 settings' }, rows(…));
disclosure({ summary: 'Logs', name: 'diag' }, a); disclosure({ summary: 'Ports', name: 'diag' }, b);   // an accordion: one open per name
```

A native `<details>`: Enter / Space on the summary toggle it. The chevron turns; the body glides open
where the browser animates to `height: auto` (`::details-content` + `interpolate-size`, inside `@supports`) and is
instant elsewhere: no script measures heights. `attrs: { class: 'k-disclosure--plain' }`: no box.

## live.js: keyed, sync, patch, followScroll

One module for every in-place update (the panel and Settings used to have one each): `sync` and `patch` run the same
engine; `patch` adds the form rules (a `<form>` or `[data-unit]` is kept or replaced whole, typed text and the focus
carried over) and `sync` leaves them out (every element is kept and brought in line: the panel's buttons stay the same
nodes).

For anything that updates while someone is reading it (a list of workers, a log, a status row): patch, never rebuild.
A rebuilt list loses the focus, the scroll position, a half-typed input and every running animation, and it flickers.

```js
import { followScroll, keyed, sync } from './kit/live.js'; // no CSS of its own: the pill is styled in kit.css
```

### keyed

```js
keyed(container, items, { key, create, update })   // → Map key → element (the same Map on every call)
keyed(list, workers, {
  key: (w) => w.id,                                 // unique in the list
  create: (w) => row(w),                            // the element of a new key
  update: (el, w) => { el.querySelector('.status').textContent = w.status; },   // patch in place; optional
});
```

Call it again with the new items: an element made for a key stays **that element** while the key is in the list. It
is updated through `update`, moved only when its place changed (`moveBefore` where the browser has it, so even a
moved row keeps its state), and removed when its key left. The focus and the container's scroll position are the same
after the call as before it. `update` may return another element to put in the old one's place (a section that is
simpler to redraw than to patch: `update: (el, s) => (el.sig === s.sig ? undefined : draw(s))`). Children of the
container that `keyed` did not make (a heading, a pill) are left alone; the keyed ones stay together, in order.

### sync

```js
sync(el, fresh)   // → el (or fresh, when they are different kinds of element: then fresh took el's place)
update: (el, item) => sync(el, draw(item)),        // with keyed: draw the item again, keep the node
```

Makes `el` look like `fresh` (a newly drawn version of it) and keeps `el`: attributes brought in line, children
synced one by one, so what is already equal is not touched. The listeners stay those of `el`, so use it where a
handler doesn't close over the data that changed (it needs only the key, or reads the state when called); where one
does, return the fresh element from `update` instead.

### followScroll

```js
followScroll(box, { pill, threshold = 24, label = 'Jump to latest' })   // → { following, pill, update(fn), toBottom({ smooth }), destroy() }
const wrap = h('div', { class: 'k-follow' }, box);                      // box: the scrolling element (overflow: auto, a fixed or flexed height)
const follow = followScroll(box, { pill: true });                       // makes <button class="k-follow-pill" hidden> right after the box
follow.update(() => box.append(newLines));                              // every change of the content goes through update()
follow.toBottom();                                                      // e.g. after the reader sent something
```

The box follows its newest content **only while the reader is at the bottom** (within `threshold` px). Scrolled up,
`update(fn)` leaves exactly the same content on screen (also when something above the reader changed height) and the
pill shows, with `data-new` once content arrived; the pill, or scrolling back down, follows again. A box that is
resized while following stays at the bottom. `pill` may also be your own element (shown and hidden with `hidden`), or
left out. `.k-follow` positions the pill over the box's bottom edge; it has no animation, so nothing to switch off
for reduced motion. Don't make the box an `aria-live` region: a stream of output is not for reading out.

## kicker, kbd and the utilities

```js
kicker(text, { prompt? } = {})   // → <span class="k-kicker">: mono, uppercase, letter-spaced; prompt '#' or '$': an amber mark before it
kbd(text)                        // → <kbd class="k-kbd">
h('div', {}, kicker('status', { prompt: '#' }), h('h2', {}, 'Services'));
h('span', {}, kbd('Ctrl'), kbd('K'));
```

Classes: `k-mono` (the mono face: addresses, ids, commands), `k-kicker`, `k-grid-bg` (a faint 16 px dot grid over the
element's own background colour), `k-input` (a bare input / select / textarea in the field's look), `k-sr` (for screen
readers only).

## Motion, modern CSS, touch

- Transitions and animations are ≤ 200 ms and touch only `transform`, `opacity` and colours (the disclosure's height
  is the one exception, behind `@supports`). Three loops are slower on purpose: the spinner, the skeleton's shimmer,
  the dot's pulse.
- `prefers-reduced-motion: reduce` switches all of it off in one block at the end of kit.css: the shimmer stands
  still, the pulse is a still halo, the tick is simply there.
- The CSS is Baseline *Widely available*: nesting, `:has()`, container queries, `color-mix()`, logical properties,
  `:focus-visible`, `<dialog>`. Anything newer sits inside `@supports` as an enhancement.
- A coarse pointer gets 44 px targets (tabs, segments, summaries, inputs at 16 px so iOS doesn't zoom).

## Where it is used

- Every confirm in web/: Settings (Remove a service, a machine, a peer, a secret, the logo, the gortex download;
  revoke a phone; delete a skill or a vault entry), the chat (compact, clear, restart, stop a worker, delete a
  memory file), the engine switch, a failed recording, the clicker reset.
- Settings → Models & services: the service rows (chips, small buttons, the on/off switch) ([../one-services.js](../one-services.js)).
- Settings, every card: an action's result in a `status()` right after its button plus a `toast` ([../one/feedback.js](../one/feedback.js));
  Services' "Add a service" is a `disclosure`.
- The ⋯ menu's keys ([../launchpad.js](../launchpad.js)).
- The panel's live views ([../app/](../app/README.md)): the Workers view (rows, sections and the screen), the chat
  (the message list, the steps of a turn), the Terminal view, the canvas tabs, the top bar's chips, the updates pill.
  Tests: [test/nojitter-browser.test.ts](../../test/nojitter-browser.test.ts).
- Tests: [test/kit-browser.test.ts](../../test/kit-browser.test.ts) (the gallery and Settings in Chromium: the keys of
  the menu, tabs and segmented, the clipboard, reduced motion, dark, a phone), [test/kit.test.ts](../../test/kit.test.ts)
  (the lint rule, the exports).
