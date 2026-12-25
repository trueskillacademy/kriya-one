# Kriya Universe: the contract between the desk and an app

Kriya Universe (Beta, off by default) is a full screen of web apps that Kriya works in. The desk: `web/universe/`, `server/universe*.ts`, `desktop/universewin.mjs`. This page says what an app is, what it may do, and how Kriya's workers use it.

## 1. An app is a folder

`web/universe/apps/<id>/` (Sheet: `web/universe/apps/sheet/`). The desk finds it by its `app.json`; no list to edit.

```json
{
  "id": "sheet",
  "name": "Sheet",
  "icon": "sheet",
  "order": 10,
  "status": "ready",
  "module": "app.js",
  "about": "Tables, sums and charts. Opens Excel files.",
  "opens": ["xlsx", "csv"],
  "small": [ { "say": ["make it bold", "bold"], "label": "Bold", "do": [ { "op": "style", "range": "selection", "bold": true } ] } ]
}
```

- `id`: `^[a-z][a-z0-9]{1,15}$`, the folder's name. `icon`: a name in `web/universe/icons.js` (add yours).
- `status`: `ready`; `test` (shown only with `KRIYA_UNIVERSE_TEST=1`, which only tests set); `coming` (not shown anywhere yet; needs no module).
- `about`: one line, at most 200 characters. It is all the orchestrator knows of the app, so say what it is good for.
- `small`: sentences that go straight to the app without a model. Compared in lower case without punctuation, whole sentence only. `do` is the `commands` of a normal `do`; `selection` as a range means what the person has selected.
- `module`: an ES module, loaded by the desk's `web/universe/frame.html` in the sandbox (section 5).

## 2. What the module exports

```js
export async function mount(el, host) {
  return { guide, open, look, do: doCommands, undo, redo, stop, save, exportPdf, close };
}
```

`guide` is a string. The others are functions that return promises. `redo`, `exportPdf` are optional.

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
| `host.room` | `{ left, right, bottom, over }` in px. `left` and `right` are always 0: nothing is kept free for Kriya's window. `bottom`: the dock. `over`: `{ x, y, w, h }`, where Kriya's window (or its small button) is now, only so that something new is not put behind it. The app fills the whole frame; Kriya's window and the bar of apps float on top of it. Put toolbars in the top 90 px, where the window does not start; the person can move it or make it small. What scrolls goes under the dock and has end padding of `bottom`, so its last line can be scrolled clear. Also as the CSS variable `--dock` on `<html>` |
| `host.on(type, f)` | `'theme'`, `'room'`, `'shown'` (`{ on }`: whether the app is on the screen) |
| `host.files` | section 6 |
| `host.working` | `true` while Kriya works in this app |

Events (`host.emit`). They never interrupt a worker; they come with its next answer, and drive Kriya's window:
- `selection` `{ label, text? }`, `null` for nothing: `label` is shown ("A2 to B6"), `text` at most 200 characters.
- `personChanged` `{ where }`: "B4:C9". Joined, at most 10 places are told.
- `caret` `{ x, y, w, h }` in the frame's px, `null` for none: the cell or line the person is in. Kriya's window steps aside for it. It stays on the page.
- `saved` `{ name }`, `closed` `{}`, `title` `{ name }` (the file name in the top line).

The desk draws around the app: the top line (app, file name, Undo), the orange frame while Kriya works, the dock. The app draws no title bar.

## 6. Files

The server's part is `server/universefiles.ts`; the desk passes the calls on. In the app:

| `host.files` | |
|---|---|
| `read(path)` | `{ path, name, stamp, bytes: ArrayBuffer }` |
| `write({ path, bytes, stamp })` | `{ path, stamp }`; keeps the first copy; throws with `code: 'changed'` if the file is not at `stamp` any more |
| `create({ name, bytes })` | `{ path, name, stamp }` in the desk's own folder; never writes over a file |
| `first(path)` | the first copy, as `read`; `read` also answers `first: true` when there is one |

They become `POST /api/universe/files/<read|write|create|first>?app=<id>&path=…&name=…&stamp=…`, the bytes as the body or the answer, `x-universe-meta` (URI-encoded JSON) for the rest of an answer. Errors: `{ error, code }`.
`server/universefiles.ts` exports
- `route(req, res, url, app): Promise<void>`: called after the desk has checked sign-in, the panel's token and that `app` is a ready app;
- `resolve(name): Promise<{ path, name } | null>`: what a worker called `file` in `open` (a full path or only a name) → a file Kriya may open (`allowedFile` in `server/files.ts`), or null.

`server/one.ts` registers them (`universe.fileHooks`). `write` touches only what `allowedFile` allows, with an ending the app's `opens` names, and only paths this server has read or made for that app since it started; else `not_open`, and the app reads again.

## 7. The agents' side 

**Two kinds of workers, kept apart.** Nobody changes a worker through the Universe page.
1. *Ordinary workers* (coding, research, host workers): Kriya starts, messages and stops them as today, with `spawn_worker`, `message_worker`, `stop_worker` and the host worker calls. The desk adds no second way.
2. *App workers*: a type of their own (`Worker.universe = '<app id>'`). One per app, with only that app's guide.

| Who | Calls on Kriya's MCP server | Nobody else gets them |
|---|---|---|
| Kriya on the desk, the orchestrator (`Worker.universe = 'kriya'`) | `app_work({ name, facts?, parts: [{ app, task, file? }] })`: hands each app worker its part, at the same time, and answers with their results. Called again for a part that needs the first results. `app_show({ app, tab? })` | yes |
| An app worker | `open({ file? })` → `guide` (once per conversation), `summary`, `rev`; `look({ what?, max? })`; `do({ rev, label, commands })` | yes |

An app worker belongs to one app, so it never names it. The lists never change. The desk calls `open` itself before a worker's first part and hands it that answer (guide included), which saves a round.
Each answer may carry `since`: what the person changed or selected meanwhile. Refusals are `{ error, code }` with `code` one of `conflict`, `bad_command`, `not_open`, `stopped`, `timeout`, `too_big`, `desk_closed`, `needs_yes`.
**Write the guide for that reader:** the command language with one example of each, what `what` can be, and "send two or three `do` calls, not one huge one, not one per cell". Text from a file goes into `text`, `check` and `summary` only; the desk marks those as content.

Reused from Kriya's workers: the worker record and its list, the engine sessions and their start, resume and end, transcripts and timeline, secret-hiding, approvals and their guard, compaction, the verbs' time limits. New: the type `universe` (never pumped, nudged, messaged, resumed or put in a worker limit; ended with its app), the calls above, no built-in tools at all, the path to the page, the list of steps for Undo.

## 8. Trying an app without the desk

`web/universe/apps/test/` is a small complete example (`app.js`, two `app.json`). A stand-alone page only needs a `host` with `emit`, `on`, `theme`, `room`, `files`; `web/universe/hoststub.js` exports `stubHost({ files })`.

## 9. The two apps without a worker: Canvas and Workers

They show what Kriya already has. `app.json` has `"kind": "panel"`: the desk's own page draws them, there is no guide, no worker and no `do`.
- **Canvas**: the same items as in Kriya, one tab each, through Kriya's own frame, origin and sandbox.
- **The same item in both windows:** it is two live pages of one item, as with two browser tabs of Kriya today. What the page keeps in its canvas state is shared at once, both ways. What is only typed and not yet kept there stays in the window where it was typed. Kriya's own window is never reloaded, moved or closed because the desk opens. On the desk only the tab on the screen is loaded; it stays loaded while the desk is open.
- **Workers**: watching only. No typing, no message, stop or start. Kriya alone directs the workers; Stop in Kriya's window ends the work of the current request. App workers are listed too, marked with their app's name.
