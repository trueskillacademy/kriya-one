# Live review

The owner opens a copy of an app, says or taps what should be different, and watches the copy change. **Freeze** puts the new
design into the real app. Until then the real app and its data are not touched, and it goes on working.

| Kind of app | Live review |
|---|---|
| Tool with an app (Calendar), app made with Add New App (tool or web app), whiteboard app with its folder in Kriya's workspaces | yes |
| Kriya's own apps (Files, Sheets, Settings …) and tools that come with Kriya | no, the button says why; Send notes works |
| Native app made with Add New App, single whiteboard page, an app whose folder lies elsewhere or is gone | no, the button says why |
| Any app on a computer where the guard does not run or is switched off (`KRIYA_NATIVE_GUARD=unguarded`), and on Windows | no |

The AI is Claude Code or a local model. Other engines bring a shell that can't be limited to one folder yet; the list says so.

## Parts

- `server/livereview.ts`: one review: the copy, the queue of changes, the worker, undo, Freeze, going back. Its calls are
  `/api/os/live/…`; its data is `<home>/live-review/<id>/` (`review.json`, `work/` what the worker edits, `run/` the running copy with
  its data, `before/` the app as it was, `history.git/` the versions).
- `server/livereviewcopy.ts`: which files are code and which are data, the versions (a git folder the worker can't reach), and the
  change of the real app in one step.
- `server/livereviewbox.ts` with `livereviewbox-run.mjs` and `livereviewbox-hold.mjs`: where the copy's server runs.
- `web/universe/panels/livereview.js` the window, `web/universe/live/` its way in (`index.js`), the page around the copy
  (`stage.*`) and the script put into the copy's pages (`copy.js`). Pins: `pointlayer.js`. AI and dictation: `newapp/ai.js`, `newapp/speak.js`.

## What keeps the copy apart

- **Server side**: Kriya's native guard with `offline`: a network of its own (Linux `--unshare-net`, macOS a Seatbelt rule), reached
  by Kriya through a Unix socket. Sockets of system services that would do its errands (the resolver, the Nix daemon, the user's
  session bus) are not in there. Without a user session bus there is no Live review: the limits around a copy need it. It sees only the copy's folders. It gets no settings, keys, tokens of Kriya or its address. Before
  the first copy opens after a start of Kriya, `proof()` tries it: a program in the box must reach itself and nothing outside. If
  that fails, Live review is not offered.
- **Page**: an opaque origin as for every app; `frame-src 'self'` around it, so it can't lead itself to another site; a CSP without
  other hosts; no `/files`, no messages to Kriya, no new windows. What was tried is named in the window as "Held back".
- **Worker**: only Read, Edit, Write and search, only in `work/`; no shell, no web, no other tools, no shared folder. What stands in
  the app is data for it. It can't change what an app may do (manifest: access, secrets, schedules).
- WebRTC in a page is not covered by a CSP in every browser. This is a known gap on the page's side.

## Freeze

1. The worker stops. The new code is started with a fresh copy of the real data, its page is loaded.
2. The question names the changes, what was changed in the real app since the copy was made (bring in or replace, never silently),
   and a change in the form of the data, if one is needed (`migrate.mjs`, tried on a fresh copy).
3. After the yes: requests to the real app wait, code and, if needed, data are backed up, a journal is written, files are changed
   one by one, the app starts. Kriya ended in the middle: at the next start the journal is played to its end or back. The app is the old
   one or the new one, never a mix. Test entries of the copy are thrown away; entries made in the real app stay.

**Go back to the old version** stays in the same menu. If the app was changed after Freeze, it asks first.

A tool's own MCP server that is already running in a session keeps the old code until that session starts it again.

## Proof

`test/livereview*.test.ts` use a stand-in for the AI, and no wall, because not every computer can have one.
`test/livereview-box.test.ts` tries the real wall where the guard runs. `test/livereview-limits.test.ts` lets the real
Claude Code, with a script in the model's place, really try to get out of the copy. `node scripts/livereview-proof.mjs` (Linux and
macOS) does both and one real run with Claude, on throwaways it removes; `--no-claude` leaves that run out.
