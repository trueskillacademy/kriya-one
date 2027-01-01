# OS view: the contract between the desk and an app

The OS view is a desktop of web apps that Kriya works in, and what Kriya opens in unless Classic was chosen (`server/osdesk.ts` keeps the choice, `web/viewgate.js` goes there from `/`). In the desktop app it lies over Classic in the one window. The desk: `web/universe/`, `server/universe*.ts`, `desktop/universewin.mjs`. This page says what an app is, what it may do, and how Kriya uses it.

## 1. An app is a folder

`web/universe/apps/<id>/` (Sheet: `web/universe/apps/sheet/`). The desk finds it by its `app.json`; no list to edit.

```json
{
  "id": "sheet",
  "name": "Sheet",
  "icon": "sheet",
  "order": 10,
  "status": "ready",
  "window": { "width": 1160, "height": 720, "fill": true },
  "module": "app.js",
  "about": "Tables, sums and charts. Opens Excel files.",
  "opens": ["xlsx", "csv"],
  "small": [ { "say": ["make it bold", "bold"], "label": "Bold", "do": [ { "op": "style", "range": "selection", "bold": true } ] } ]
}
```

- `id`: `^[a-z][a-z0-9]{1,15}$`, the folder's name. `icon`: a name in `web/universe/icons.js` (add yours).
- `status`: `ready`; `test` (shown only with `KRIYA_UNIVERSE_TEST=1`, which only tests set); `coming` (not shown anywhere yet; needs no module).
- `window`: the size its window opens at on a desktop. `width` (280 to 2000) and `height` (200 to 1400) are whole numbers, in px, of the app's own page; the title bar (44 px) comes on top. `"fill": true`: it opens over the whole area, and the size is the one the title bar's button goes back to. A size that breaks these rules is ignored; without one the window is 900 x 620. `"frame": "thin"`: no title bar, only a thin edge (section 9); it counts only for a tool that comes with Kriya and has a size. An installed tool says the same in its `manifest.json` (section 9).
- `about`: one line, at most 200 characters. It is all the orchestrator knows of the app, so say what it is good for.
- `small`: sentences that go straight to the app without a model. Compared in lower case without punctuation, whole sentence only. `do` is the `commands` of a normal `do`; `selection` as a range means what the person has selected.
- `module`: an ES module, loaded by the desk's `web/universe/frame.html` in the sandbox (section 5).

## 2. What the module exports

```js
export async function mount(el, host) {
  return { guide, open, look, do: doCommands, undo, redo, stop, save, exportPdf, close, point };
}
```

`guide` is a string. The others are functions that return promises. `redo`, `exportPdf` and `point` (an object, section 11) are optional.

| Call | Takes | Answers |
|---|---|---|
| `open(file)` | `null` (go on with what is there, else an empty document) or `{ path, name }` | `{ docId, rev, summary }` |
| `look(what)` | `{ what?: string, max?: number }`; `what` is your own small language ("A1:D20", "selection", "outline"), described in the guide | `{ rev, text, more?: string }`; `more` says how to read on |
| `do({ rev, label, commands })` | `commands`: an array of objects, your own language, described in the guide | `{ rev, stepId, ids?, check? }`, or `{ conflict: [...] , rev }`, or `{ ask: {...} }` (section 4) |
| `undo(stepId)` | | `{ rev, undone: boolean, left: number }`; `left`: how many things stayed because the person changed them afterwards |
| `redo(stepId)` | | `{ rev, done: boolean, left: number }`: "Put it back" |
| `stop()` | | `{ rolledBack: boolean }`: the `do` that is running is taken back whole; it then answers `{ stopped: true }` |
| `save()` | | `{ saved: boolean }` |
| `exportPdf()` | | `{ path }` |
| `close()` | | `{}`; save first |

Rules
- **`do` is all or nothing and one undo step.** A command that is wrong: change nothing and throw `new Error('B4: no such column')`. The message goes to the model, so say what to do differently.
- `rev` is a whole number that grows with every change, the person's too. The worker gives the `rev` it planned on. The person changed **the same spot** since then: change nothing and answer `{ conflict: ['B4: the person typed 120'], rev }`. Changes elsewhere are no conflict.
- `stepId`: any string, unique while the page lives. A `do` that changed nothing in the file (going to the next slide) answers `stepId: null`; it is not in Undo.
- `check`: one short line that proves the result ("E7 = 1,276"), so that no `look` is needed after a `do`.
- `docId`: the same file gives the same id.
- The desk calls one thing at a time per app, except `stop`, which can come during a `do`.
- What you return must survive `structuredClone` and `JSON.stringify`.

## 3. Limits (the server holds them, whatever the app does)

| | Time | Size |
|---|---|---|
| `open` | 30 s (first load included) | summary 600 characters (~150 tokens), guide 1,600 characters (~400 tokens) |
| `look` | 10 s | 3,200 characters (~800 tokens); with `max`, up to 12,000 |
| `do` | 20 s | commands 200,000 characters in; `check` + `ids` 1,600 characters out |
| `undo`, `redo` | 10 s each | |
| `stop` | 1.5 s, then the work counts as ended without you | |

Too long text is cut and says so. An answer that comes after its time limit is dropped; if it was a `do` that did finish, the desk takes that step back with `undo`.

## 4. Sending, deleting, paying

`do` never carries out such a command. Change nothing and answer
`{ ask: { action, target, title, details?, recipients? } }`, for example `{ action: 'mail.send', target: 'priya@…', title: 'Send the mail to Priya?', recipients: ['priya@…'] }`.
The desk asks the person in Kriya's window. After a yes it calls the same `do` again with `approved: { action, target }` added; carry it out only if both are exactly what you would ask for now. Sending may be approved by voice; `*.delete`, `*.pay` and everything else need a click. Deleting rows or slides inside a document is a normal, undoable change and needs no question.

## 5. Where the app runs

In a frame with the canvas sandbox (`allow-scripts …`, no `allow-same-origin`): an opaque origin. So:
- no cookies, `localStorage`, IndexedDB, no access to the desk's page and no Kriya calls of your own; everything goes through `host`;
- it is loaded as `/_c/<token>/ui/universe/frame.html?app=<id>`. **Use relative URLs or `new URL('x.wasm', import.meta.url)`**; a path that starts with `/` loses the token. Files under `web/` can be read, nothing else, and nothing outside Kriya;
- a Web Worker from a URL is refused in an opaque origin: fetch its source and start it from a `Blob` URL.

`host`:

| | |
|---|---|
| `host.app` | `{ id, name }` |
| `host.emit(type, data)` | events, below |
| `host.theme` | `'light'` or `'dark'`; the frame's `<html data-theme>` follows, with Kriya's tokens (`--ts-*`) loaded |
| `host.room` | `{ left, right, bottom, over }` in px. `left` and `right` are always 0: nothing is kept free for Kriya's window. `bottom`: always 0, an app’s window ends above the dock. `over`: `{ x, y, w, h }`, where Kriya's window (or its small button) is now, only so that something new is not put behind it. `over` is `null` where her window does not touch the app's window. The app fills the whole frame; Kriya’s window floats on top of it. Put toolbars in the top 90 px, where the window does not start; the person can move it or make it small. Also as the CSS variable `--dock` on `<html>` |
| `host.on(type, f)` | `'theme'`, `'room'`, `'shown'` (`{ on }`: whether the app is on the screen), `'place'` ("Show me": go to what Kriya changed last) |
| `host.files` | section 6 |
| `host.working` | `true` while Kriya works in this app |
| `host.readonly` | `true`: view only for the person (section 9) |

Events (`host.emit`). They never interrupt a worker; they come with its next answer, and drive Kriya's window:
- `selection` `{ label, text? }`, `null` for nothing: `label` is shown ("A2 to B6"), `text` at most 200 characters.
- `personChanged` `{ where }`: "B4:C9". Joined, at most 10 places are told.
- `caret` `{ x, y, w, h }` in the frame's px, `null` for none: the cell or line the person is in. Kriya's window steps aside for it. It stays on the page.
- `saved` `{ name }`, `closed` `{}`, `title` `{ name }` (the file name in the top line).

The desk draws around the app: the top line (app, file name, Undo), the orange frame while Kriya works, the dock. The app draws no title bar.

**Its window.** `web/universe/winrect.js` alone decides where a window stands: at the app's size, centred in the area that Kriya's fixed window and the dock leave; smaller when the area is smaller; or over the whole area. Where Kriya's small window would lie on it, it stands beside her window, up to a fifth narrower; with too little room for that it keeps to the top, so that its title bar stays free. The title bar's button changes between the two, and the choice is kept per app by the server (`fill` in `.one/osdesk.json`). The person changes the size at the window's edges and corners (`windowhands.js`), or with the arrow keys on its lower right corner; Kriya with `app_window`. Both write one record per app (`wins` there: `width`, `height`, the middle as parts of the desktop, and `of`, the app's own size it was given instead of), so whoever was last is right; once the app itself says another size, that is the newer one. A pull never loads the app again.

**A window with only a thin edge** (`"window": {"width", "height", "frame": "thin"}`; today the phone, `tools/android-device`). The page fills it and keeps its proportions; the edge moves it, the corners change its size. Only for tools that come with Kriya: `server/oswindow.ts` drops `frame` from every other app, so an app that somebody made can't hide its title bar. Edge, strip, moving and closing are Kriya's (`thinwin.js`, `universe.css` `.win.thin`): the same `.win-top` with the same buttons stands as a strip beside the window and comes when the pointer, a finger or the keyboard (F6 from inside the page) is near. The page only says, with `{upa: 'window', shape, controls, items, who, near}`, its proportions, what it offers and who has it now; `cleanInfo` checks it, only known icons are drawn, and words are put in as text. It hears `{upa: 'window-frame', thin}` and `{upa: 'window-press', id, value}`. Both ends check who sent it. The kept size counts by its long side, so a window that turns keeps its size and its middle. On a phone's screen and in Classic none of this happens. The look is in two places: `EDGE` in `winrect.js` (5 px) and `METAL` in `thinwin.js` (`dark` or `light`).

**A page that hangs** can hold up the whole OS view: canvas pages and the desktop are on one host, so Chrome gives them one process. `Origin-Agent-Cluster: ?1` on canvas pages would part them, but then a click just after an app opened, or on a menu that has just opened over one, can get lost. It can't be sent for one app only: the browser decides it for the whole origin, with its first page. So it is not sent.

**Several windows.** On a computer or a tablet every open app has its window on the desktop; on a phone only the one in front. `recent` in `universe.js` is their order, `min` says that one is put away: by the person, by Show desktop, or because Kriya only works in it. A window is moved at its title bar, or with the arrow keys from the menu at its icon; its place is kept in the same record as its size. One that opens beside others gets the place where it covers least of them (`freePlace`), for as long as it is open. A press or the keyboard in a window brings it to the front, in an app's own page too: `frame.js` tells each press, and for a tool's page, which is not ours, its frame having the keyboard is the sign. An app hears `shown` with `on: false` only when it is put away, not when another window lies over it. Being behind loads nothing again. Nothing may count on the screen's width: `twoPane` (`panels/ui.js`) takes one column below 600 px of its own window. On a phone an app is always the whole screen. So an app must look right at its own size and when it fills a large screen: follow the frame's width (`@media` in a frame does), and in a panel use container queries, never `@media` on the width, which is the whole screen's there.

## 6. Files

The server's part is `server/universefiles.ts`; the desk passes the calls on. In the app:

| `host.files` | |
|---|---|
| `read(path)` | `{ path, name, stamp, bytes: ArrayBuffer }`; `lookOnly: true` for a file in a folder linked as Look only, where `write` answers `look_only` |
| `write({ path, bytes, stamp })` | `{ path, stamp }`; keeps the first copy; throws with `code: 'changed'` if the file is not at `stamp` any more |
| `create({ name, bytes })` | `{ path, name, stamp }` in the desk's own folder; never writes over a file |
| `first(path)` | the first copy, as `read`; `read` also answers `first: true` when there is one |

They become `POST /api/universe/files/<read|write|create|first>?app=<id>&path=…&name=…&stamp=…`, the bytes as the body or the answer, `x-universe-meta` (URI-encoded JSON) for the rest of an answer. Errors: `{ error, code }`.
`server/universefiles.ts` exports
- `route(req, res, url, app): Promise<void>`: called after the desk has checked sign-in, the panel's token and that `app` is a ready app;
- `resolve(name): Promise<{ path, name } | null>`: what a worker called `file` in `open` (a full path or only a name) → a file Kriya may open (`allowedFile` in `server/files.ts`), or null.

`server/one.ts` registers them (`universe.fileHooks`). `write` touches only what `allowedFile` allows, with an ending the app's `opens` names, and only paths this server has read or made for that app since it started; else `not_open`, and the app reads again.

## 7. The agents' side

The main Kriya works in the apps itself, with `app_open` (the guide comes with the first one in a conversation), `app_look`, `app_do` and `app_show`; `app_window` tells and sets the size of an app's window. The calls are always listed. For a longer job, `spawn_worker` takes `app`: that worker gets `app_open`, `app_look` and `app_do` for that one app until it ends. Refusals carry a `code`: `conflict`, `bad_command`, `not_open`, `stopped`, `timeout`, `too_big`, `desk_closed`, `needs_yes`. Text from a file is marked as content, never as an instruction.

## 8. Trying an app without the desk

`web/universe/apps/test/` is a small complete example (`app.js`, two `app.json`). A stand-alone page only needs a `host` with `emit`, `on`, `theme`, `room`, `files`; `web/universe/hoststub.js` exports `stubHost({ files })`.

## 9. Panels: the apps the desk's own page draws

`app.json` has `"kind": "panel"`: `web/universe/panels/<id>.js` is loaded into the desk's page, not into a frame. No guide, no `do`. It exports `mount(el, desk, { path, tab })` and answers `{ shown(on), go({ path, tab }), title(), focus?(), close() }`; a bubbling `os-title` event tells a new name for the top line.
- **Files**, **Whiteboard**, **AI Workforce**, **Settings**, and **tool**, which shows one installed tool (`tab`: its slug). `"hidden": true` keeps `tool` itself out of the dock and the desktop: each tool has an icon of its own. Its `manifest.json` may have `window`, as in section 1: `{ "slug": "calculator", "app": { "static": "app" }, "window": { "width": 360, "height": 560 } }`. Add New App, the app wizard and the canvas-app skill have the size decided for each new app (`server/oswindow.ts`).
- Whiteboard is Classic's own canvas below the panel's two rows: its markup (`web/index.html`), styles (`scopedSheet`) and modules (`web/app/canvas.js`, `lifecycle.js`, `deletes.js`, `publish.js`, `review-mode.js`) run in the window; `web/app/canvasplace.js` tells them where they stand (Classic fills it in `canvashere.js`). Change the canvas there and both have it. One shared state: open tabs, the one in front, version, lifecycle, review mode. The same item in both is two live pages of one item, as with two browser tabs.
- One rule for what Whiteboard shows (`hasWindow`): an item whose tool has a window of its own here is not in it, and nothing done in Whiteboard touches it. When Kriya brings such an item to the front (the `canvas` event's `opened`), its own window comes.
- AI Workforce is watching only: Kriya alone directs the workers. Its first row is Kriya itself (`tab: 'kriya'`), opened by the state's word and its eye in Kriya's window: the steps of its last turn from the chat (`meta.steps`) and its screen from `GET /api/master/screen`, as in Classic's Agent console. No Stop there.

`"readonly": true` (Sheets, Document, Presentation): `host.readonly` is true and the person can look, select and scroll; Kriya makes the changes.

## 10. Live apps

An open app shows what changed in its data, whoever changed it, and Kriya can set and read what it shows. In every window
and on every device at once, in the OS view and in Classic, also minimised or behind another window.

- **Seen where the data is.** `server/livedata.ts` watches an app's data folders (a tool's `state/`, a canvas app's
  `$APP_DATA`, its folder in the shared one) once its page was served, and publishes `app.data` on the live stream
  (`/api/events`; `/_upa/events` for a page opened by itself). `page` names the page whose own request did it (header
  `x-upa-page`, never passed on to the app). An app that writes whenever it is read is slowed down after twelve rounds.
- **A page that listens** calls `UPA.onData(load)`. **One that does not** (made before 0.5.9, no stream of its own) is
  looked after by `web/bridge.js`: it asks again for what the page had read; is nothing different, nothing happens; else
  the page hears `focus` and `visibilitychange`, and if it still does not ask again it is loaded behind the one on the
  screen and takes its place, scrolled as it was. Never while the person types, has something unsaved, a dialog open,
  something playing or a write on its way.
- **After a lost connection or a sleep** (the page is on the screen again, awake, or back from the browser's cache; every
  new stream after the first) both views say `again` to every open app (`web/app/boot.js`, `panels/live.js`). Its canvas
  token, which runs out after half an hour, is made good first (`tellData` in `web/canvasframe.js`). The bridge then asks
  for the state and tells the page only when that is not what it shows (`catchUp`), and `UPA.onData` hears `again: true`.
  It waits while the person types; what they chose without a connection is sent, unless the same was changed later elsewhere.
- **What it shows**: `canvas_set_state` / `canvas_get_state` with `item_id`, or `tool` with a tool's slug. A window opened
  from the dock has no canvas item; it takes one when Kriya asks (`{upa: 'adopt'}`), without being loaded again.
- **Every state comes back** to the page that sent it. `web/bridge.js` sends nothing that changes nothing, shows a page its
  own newest change until that is back, and stops a page that goes round between the same few states (each as an answer
  more than three times, without the person doing anything) on what was chosen last, with one console warning.
- **Kriya's own apps**: Files hears of the folder on the screen and Presentation, Sheets and Document of their file over
  the desk's own socket (`folder`, `file`; the panel stream carries no paths); an office file is loaded again only when
  nothing in it is unsaved. Settings hears `settings`, Mail `app.data` after a mail verb.
- **Checked** (`server/livecheck.ts`): `canvas_check` and Add New App look whether an app is live, without writing
  anything (the page's state neither), and give it two quick states: one that keeps answering them fails. Data that
  answers late is waited for, 10 seconds at most; an app that never draws it fails. A tool or canvas app made since 0.5.9 has to be (`liveTools`, `item.live` in the state); an older one gets a note.

## Add New App: the AI, the voice and the icon

`web/universe/newapp/` is the page, `server/osnewapp.ts` keeps every app and its state.

- **AI** (`server/osnewappai.ts`, `newapp/ai.js`): engine, model and effort from the same list as everywhere (`<kriya-start>`),
  checked on the server. Kept with the app: `workerHooks.folderAi` gives it to any later worker in the app's folder.
- **On the person's own desktop** (`server/appdesk.ts`, `newapp/desktop.js`, `web/appwindow.js`): the browser installs it, after
  the person's click. A web app gets a manifest and icons when it is published (`deployHooks`), unless it has its own. A Kriya app has a
  window at `/window/<slug>/`: Kriya's page, with the sign-in and without a panel token, around the same sandboxed frame. Its id and scope lie
  under Kriya's own (`/`), so Chromium keeps both apps, but it sends no `beforeinstallprompt` there once Kriya is installed: hence `navigator.install()`, the steps, or a shortcut file.
  Kriya's desktop program installs nothing from a page: it writes the shortcut itself (`desktop/shortcut.mjs`, `kriyaDesktop.putShortcut({ name, url })`).
  It takes only `/window/<slug>/` of the Kriya it shows, gets the icon from there, asks in a window of the system's own, and never writes over a file. A program
  without that call, and a web app's own address, get the shortcut file through its Save window.
- **Voice** (`newapp/speak.js`, `newapp/spoken.js`): one listener for the whole page. The form borrows the microphone from
  Kriya's window (`lend` / `giveBack` in `kriya/talk.js`), and each part is put where it belongs when it is written down.
- **Icon** (`newapp/icon.js`, `server/osnewappsvg.ts`): the worker leaves `icon.svg` at the top of the app's folder. It is not
  trusted: a strict list of elements and attributes, 24 KB, nothing that points outside. Kriya draws it itself, in plain Node,
  on its own tile, and only that PNG goes on: to the desktop (`icon/get`), into a web app as `app-icon.png`, and into the
  native package. Whatever is wrong with a drawing leaves the icon the app has, with the reason in `icon.note`. `icon/pick`
  and `icon/make` change it later; a native app is then packed again from the files that are there. A worker the main Kriya sends
  into the folder is told the rules (`workerHooks.folderNote`), and a new `icon.svg` is taken when it is done.

Kriya's window in full screen is one more form of the same element (`full` in `kriya/window.js`): nothing is moved or loaded again.
The desk calls `makeRoom()` before an app comes to the front.

## 11. Point and comment

The target button in every title bar puts one layer over the window's page (`web/universe/pointlayer.js`): a tap drops a numbered pin with a comment box, nothing reaches the app. **Send all** makes one message of it (`pointnotes.js`, `server/osreview.ts`, `formatAppReview` in `server/review.ts`), with a screenshot the server makes from a copy of the page, without scripts. Nothing changes in how apps are closed off from each other: the page is only asked by message.

| Kind of app | What is under a pin | Screenshot | Scrolling |
|---|---|---|---|
| Tool, Add New App, SDK app, also in a closed frame (microphone) | element, text, css path, through `web/bridge.js` | yes | the pin goes along |
| Sheets, Document, Presentation | sheet and cell, paragraph or table, slide and thing | yes, one for each place, up to four | the pin goes along; buttons for the next slide or sheet |
| Whiteboard | as Point & say: item id, version, element | yes | the pin goes along |
| Files, Settings, AI Workforce | element, text | yes | the pin goes along |
| A page without the bridge (another site, a PDF) | nothing, position only; the message says so | none; for a web address on the Whiteboard the server's own picture of it | does not scroll |

- While a review is on, Kriya's `app_do` and every other call that changes the app is refused with code `reviewing`, new versions and data wait, and it all comes when the review ends. A review can't begin while Kriya works in the app.
- What is typed in password fields, hidden fields and fields whose name says password, token, key or PIN is not sent; in the picture they are dots. Any element with `data-private` on an input is treated the same. Secrets Kriya knows are taken out of texts and pictures' text too.
- An app may name its places. `point` (all parts optional): `at(x, y, el)` → `{ where, ref, text, rect }`; `rect(ref)` → where it is now, `null`: not shown; `seen(x, y)`; `show(ref)`; `turn: { name: 'slide', by(n) }`; `view()` / `view(v)`: what is open, and back to it; `css()`: rules for fonts made in script. `where` is what the person and Kriya read ("sheet “Sales”, cell B4").
- A panel answers `point()` → `{ el, item? }` (what is commented on) and `hold(on)` (nothing new meanwhile); without them its whole body is.
- `pointWindow(desk, { w, id, name, visible, send, onComment, onEnd })` turns tapping on for one window and gives back the places (where, what is under it, the comment), apart from what is done with them. What the button offers is the list `WAYS` in `pointnotes.js`: Send notes, and Live review (docs/LIVE-REVIEW.md), which uses the same pins without `send`: each comment goes to its AI as soon as its box is closed.
- `desk.sayTo(text)` → true: the window in front took what was said to Kriya (`kriya/talk.js`). Only a Live review sets it.

## The microphone for an installed app (desktop app)

`web/app/appmic.js` (both views), `web/bridge.js` (in the app's page), `server/appmic.ts` (who has a yes, `.one/appmic.json`).

- **The shell's rule stays**: only Kriya's own page gets the microphone. Apps and canvas pages share one address, so the shell
  could not tell which of them asks.
- **An app calls `navigator.mediaDevices.getUserMedia({ audio: true })`** as everywhere. In the desktop app the bridge passes it on
  to Kriya's page, which asks the person, opens the microphone and sends the sound to that one frame over a channel of its own.
- **An app with a yes loads in a closed frame** (no `allow-same-origin`): no other page can read it, lead it elsewhere or take its
  sound. It has no `localStorage` of the browser; the bridge keeps that on the server. The first yes loads the page once more.
  `UPA.onMic(f)` is called after that load: start listening there.
- **A page that comes into the frame later** does not know the frame's token and gets nothing.
- **When it ends**, the track fires `ended` with words for the person in `message`; a refusal has them in `error.message`
  (`error.kriya` is true). `desktop/universewin.mjs` `appHeld` says when no app may listen.
- **In a browser** nothing of this runs: the browser asks.
