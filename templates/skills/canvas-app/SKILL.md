---
name: canvas-app
description: "Build an app or tool: analyse the description, run app_wizard (browser / Firestore / Postgres), build and check it."
when_to_use: "build me an app; make a tracker / calorie counter / calculator / shared expense list / inventory / CRM / dashboard / tool; build an app with a backend and show it on the canvas; a web front end that saves data; the canvas is blank; the app on the canvas doesn't work; show my dev server on the canvas"
metadata:
  kriya-source: bundled
  kriya-updated: "2026-12-26T00:00:00.000Z"
---
# Building an app or tool

**First, start from the user's description in their own words — then open the New App Wizard on the canvas (`app_wizard`).**
A user builds many different apps — some stay private as a personal Kriya tool, some are one-off canvas views, and some belong online (a daily calorie counter on their phone saved in the browser, a shared expense list for flatmates, or a relational inventory system). Instead of guessing or asking a bare "tool or a page" question in text, analyse what they described first and open one unified wizard on the canvas that asks ONLY what could not be inferred.

## 0. Analyse the description & run the New App Wizard (one flow)

**A tool or a page, first.** A one-off view (a report, a chart, a preview, a mock-up, a page to look at once) is a
**canvas page**: the folder in section 1 and `canvas_show`, no wizard. An app the user will keep using (a CRM, an
expense tracker, a habit log, anything with its own data they come back to) goes through the wizard below, which
offers keeping it as a **Kriya tool** (Build path B) or putting it online. Not sure which of the two they mean? Ask
once: "Do you want this as a tool you'll keep using, or a one-time page?" Files left from an earlier try don't decide it.

Whenever the user asks to build an app, tracker, calculator, form, list, dashboard, or tool (unless they explicitly asked for a quick one-off chart/report/preview to look at once):

1. **Analyse the description first to decide the data layer** (and always show a short plain-English **"why"** to the user):
   - **(1) No data or per-device data → browser storage (`localStorage` / `IndexedDB`):** slides, calculators, or a personal tracker kept on one device (e.g. a daily calorie counter). Hosted free on **Firebase Hosting (T1)** if used on a phone or when Kriya One is off (serverless, no server instance cost), or kept as a personal **Kriya tool** inside Kriya One when computer-only and private.
   - **(2) Multi-user / shared data → Cloud Firestore + Firebase Auth (Google sign-in) on Hosting (T2):** shared lists, group trackers (e.g. a shared expense list for flatmates), even lists or "tables" (collections) with simple queries, per-user ownership, and roles enforced via `firestore.rules`. **Say explicitly to the user:** it is **serverless with NO server instance cost**, and runs on **free Spark quotas for small use**.
   - **(3) Relational / structured SQL → Postgres:** joins across many connected entities (e.g. inventory with suppliers, orders, invoices, and monthly reports), transactions, aggregations/reporting, strict schemas, existing SQL data, or heavy server logic.
     - **Personal (inside Kriya One):** **Kriya tool with its own Postgres (T3)** ($0 cloud bill; bundled per-tool Postgres coming soon — build today as a local Kriya tool with SQLite).
     - **Public online:** **Cloud Run + Cloud SQL (Postgres) (T5, "coming")** — be honest about cost: **an always-on instance costs money every month** on Google Cloud Blaze (no always-free Cloud SQL tier).
2. Call **`app_wizard({ title, description })`** passing the user's description in their own words. Kriya infers what is already clear (data layer, audience, sign-in, device, offline need), displays what it understood + why, and **only asks the remaining questions it couldn't infer** on the canvas (with an "Edit all answers" button if they want to change any inferred pick).
3. The canvas **Proposal card** shows:
   - **The chosen variant** (stack & where it runs)
   - **Why** (matching the 3-rule decision above)
   - **What it costs (free tier vs. paid)**
   - **Alternatives** (e.g. **"Keep it as a Kriya tool (personal, inside Kriya One)"**, or ready-today options when a proposal lands on T3-Postgres/T4/T5)
4. End your turn briefly telling the user the wizard and proposal are open on the canvas. When they click **Accept & start building**, their choice arrives in chat and Kriya immediately creates the app folder (`$UPA_HOME/workspaces/<app_id>/`) and saves `app.json` (or `"publish"` in the tool's `manifest.json`). Then run the full end-to-end flow for the chosen stack below.

### Build path A: Browser-only or static web app (T1) / Web app + Firestore (T2)

- **If the user chose "Create a new Firebase project"** (or needs Hosting site / Web App SDK config / Firestore / Auth provisioned): call **`publish_create_project`** (or **`publish_provision`**) first — it asks ONE owner approval card, creates the project/site/Web App/Firestore/Auth idempotently, saves the public `webConfig` to `app.json`, and returns it so you can wire Firebase right into the app with zero manual Console steps.
- Write the app inside `$UPA_HOME/workspaces/<app_id>/` with `index.html` at the root (plus relative JS/CSS files). Keep the `app.json` Kriya created in that folder (it stores this app's choices, public `firebaseConfig`, & publish status and is never uploaded publicly).
- For **browser-only (`browser-only-hosting`)**: persist user data directly in `localStorage` or `IndexedDB`, design responsively for phone & computer, and support light and dark (`color-scheme: light dark`). No server backend needed. When the user asks for an **installable (PWA) + works offline** app (home screen / offline use), also include a web app manifest (`manifest.webmanifest`, linked via `<link rel="manifest" href="manifest.webmanifest">` — use `.webmanifest`, not `manifest.json`, because Kriya reserves `manifest.json` for local tools) with app name, `display: "standalone"`, `start_url: "./"`, and icons, plus a service worker (`sw.js`, registered with a relative path) that precaches the app shell for offline use.
- For **Firestore + Google sign-in (`web-firestore-auth`, T2)**: wire the returned public `webConfig` and include a strict `firestore.rules` (`rules_version = '2';`, default-deny, `request.auth != null`, per-user or group membership checks) — see the `put-it-online` skill.
- Show it on the canvas with `canvas_show({ title, folder: "<workspace_path>/<app_id>" })` and run `canvas_check({ item_id })` before saying it works.
- The app now gets its own **Publish / Status** panel right on its canvas bar (never global in Settings). Follow the `put-it-online` skill (`publish_plan({ app_id }) → publish_preview → publish_deploy`) and hand the user their final live `https://<site>.web.app` URL!

### Build path B: As a Kriya tool (personal, inside Kriya One)

Private local tool with backed-up data and NO Publish panel (reference/making-tools.md has the rest; `$KRIYA_APP_ROOT/tools/music-player` is an example):

```
$UPA_HOME/tools/<slug>/           (slug: lower-case letters, digits and dashes; the folder name)
  manifest.json   {"slug":"<slug>","name":"Expense Tracker","description":"…","summary":"one line for your instructions",
                   "app":{"start":"start.mjs"},"window":{"width":480,"height":680},"secrets":[],"workers":false}
  start.mjs       Cross-OS Node entrypoint listening on $PORT (or start.sh on POSIX)
  server.mjs, index.html, app.js …
  state/          its data (git leaves it out; reload_tools snapshots it first): open "$UPA_TOOL_DIR/state/…"
```

- **`window` is the size its page opens at on a desktop** (the OS view), in px, whole numbers: width 280 to 2000, height
  200 to 1400. Decide it for each app; `app_wizard` answers with a first guess. A calculator or a timer is about 360 x 560,
  a list or a tracker 480 x 680, a dashboard 1080 x 700. The first screen must look right at exactly that size, without
  scrolling sideways. Only an app that needs all the room there is adds `"fill": true`. On a phone it is always full screen.
- Then `reload_tools`: it commits the folder (each tool is a git repo) and runs the start-up check (`start.mjs` / `start.sh` must
  listen on `$PORT`); a failure comes back as `[tool "<slug>" · update failed]` with the reason, and is rolled back.
- Show it with `canvas_open_tool({tool: "<slug>"})`, then `canvas_check({item_id})` as in section 2.
- A tool's app is served at `/tools/<slug>/app/`: use **relative** fetch paths (`fetch('api/items')`), never
  `'/api/…'`. It gets `$PORT`, `$UPA_TOOL_DIR` and `$UPA_BASE` (no `$APP_DATA`: keep data in `state/`, or in
  `$UPA_SHARED_DIR/<app>/` when the user asks for a shared place). Add an `mcp` server (`"mcp":{"command":"node","args":["mcp.mjs"]}`)
  only when you need verbs for it in chat: an app that keeps entries does (see "Live both ways").
- To change it later: edit the folder, `reload_tools`, and the canvas shows the new version.

## 1. Canvas app folder with a backend (Kriya tool or canvas page)

Kriya serves canvas apps itself. Never show a server you started yourself as a URL (`http://localhost:8000`, `127.0.0.1`,
`0.0.0.0`): the user's browser can't reach it directly, so the canvas would be blank. `canvas_show` refuses such URLs.

```
$UPA_HOME/workspaces/<app>/     (or the master's drafts/<app>/)
  index.html      the page (and app.js, style.css …)
  start.mjs       starts the server on $PORT (cross-OS Node, preferred; or start.sh on POSIX)
  server.mjs      the backend
```

**start.sh** (bash runs it; `exec` so stopping the app stops the server):

```bash
#!/bin/bash
set -e
cd "$(dirname "$0")"
exec python3 server.py
```

**The server** listens on `127.0.0.1:$PORT` (Kriya picks the port), serves the page at `/` and the API under it, and
keeps its data **outside the app folder**: `$APP_DATA` (the item's own folder, kept across versions), or
`$UPA_SHARED_DIR/<app>/data` when other agents or apps use it too. The app folder itself is a copy that a new version replaces.

```python
import json, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.environ.get('APP_DATA') or os.path.join(HERE, 'data')   # or os.path.join(os.environ['UPA_SHARED_DIR'], '<app>', 'data')
os.makedirs(DATA, exist_ok=True)
DB = os.path.join(DATA, 'items.json')
def load(): return json.load(open(DB)) if os.path.exists(DB) else []
class H(BaseHTTPRequestHandler):
    def send(self, code, body, ctype='application/json'):
        b = body.encode(); self.send_response(code); self.send_header('content-type', ctype)
        self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.startswith('/api/items'): return self.send(200, json.dumps(load()))
        if self.path.startswith('/api/health'): return self.send(200, '{"ok":true}')
        name = 'index.html' if self.path in ('/', '') else self.path.lstrip('/').split('?')[0]
        f = os.path.join(HERE, name)
        if not os.path.isfile(f): return self.send(404, '{"error":"not found"}')
        ctype = {'html': 'text/html; charset=utf-8', 'js': 'text/javascript', 'css': 'text/css'}.get(name.rsplit('.', 1)[-1], 'application/octet-stream')
        return self.send(200, open(f).read(), ctype)
    def do_POST(self):
        if not self.path.startswith('/api/items'): return self.send(404, '{}')
        item = json.loads(self.rfile.read(int(self.headers.get('content-length') or 0)) or b'{}')
        rows = load() + [item]; json.dump(rows, open(DB, 'w')); self.send(200, json.dumps(rows))
print('listening on', os.environ['PORT'], flush=True)
ThreadingHTTPServer(('127.0.0.1', int(os.environ['PORT'])), H).serve_forever()
```

Flask/FastAPI work the same: `app.run(host='127.0.0.1', port=int(os.environ['PORT']))`, `uvicorn main:app --host
127.0.0.1 --port $PORT`. Node: `server.listen(process.env.PORT, '127.0.0.1')`.

**Packages:** `pip install --user <pkg>` and `npm install` (in the folder) or `npm install -g` work: they go to your own
places (`~/.packages`). Install in start.sh only what isn't there yet (the first start must stay under 20 s), or
install once before canvas_show. node_modules and .git are not copied into the version.

**The page** calls its API with **relative paths**: `fetch('api/items')`, not `fetch('/api/items')`. The page lives
under `/canvas/<id>/v<n>/`; Kriya also routes a root path like `/api/items` from the page to its own app, but relative
paths are the reliable way. Load scripts and styles relatively too (`<script src="app.js">`). Nothing from outside
the server unless you pass `outside_origins` (https CDNs); bundle what you can. Make it look good light and dark
(`color-scheme: light dark`).

## Live both ways (required for every new app)

An open app shows by itself what you change, and you can work it. Kriya gives each page it serves `window.UPA` (don't
load it; in an app that also runs online write `window.UPA?.`):

```js
const load = async () => { items = await (await fetch('api/items')).json(); draw(); }; // in place: keep what is being typed
UPA.onData(load);                                             // its data changed: by you, another window or device
UPA.onState((s) => { filter = s.filter ?? filter; draw(); }); // you set what it shows; ignore what is missing
const tell = () => UPA.setState({ filter });                  // once at the start, and when the person changes it
load(); tell();
```

- **Never answer a state with a state:** `onState` only draws. No `tell()` or `setState` in it, nor in anything it calls:
  every state you send comes back to the page (and to other open windows), so two quick changes would go round for ever
  and the page flickers between them. Same for `onData`: it reads and draws, it never writes.
  Test it: change two things quickly (Next, Next), wait 3 seconds: the page and `canvas_get_state` must stay still.
- Give an app that keeps entries (events, notes, tasks) verbs of its own (`mcp.mjs`: list, add, update), so the user can ask
  you to save one. The page's server and the verbs share one storage module.
- To change its data, use its verbs or write its data files (or call its API): the open app follows within a second.
- To work it: `canvas_set_state({ tool: "<slug>", state })`, and `canvas_get_state({ tool })` reads what it shows. Put
  into the state what the person could pick: view, filter, date, selected entry, a calculator's input. No secrets.
- `canvas_check` tries both (it only looks, nothing is written) and says `live: { data, state }`. For a new app `missing`
  means not done. A page with no data and nothing to press is `not applicable`. An older app only gets a note. It also gives
  the page two quick states: `rounds: "endless"` means it answers a state with a state. That is never done, old or new.

## 2. Check before you show it

If it has a `start.mjs` (or `start.sh`), run it once yourself first (`PORT=$PORT APP_DATA=<tmpdir>/<app>-test node start.mjs &`),
then `curl -s localhost:$PORT/ | head` and `curl -s localhost:$PORT/api/items`; stop it with `kill %1` (or the pid it printed).
Fix any traceback now.

Then `canvas_show({title, folder})`. Read the answer:

- `app.ok: true` (or static page shown): run **`canvas_check({item_id})`** — the page as the user sees it (its text,
  blank or not, script errors, failed requests, a screenshot). Fix anything it reports.
- `app.ok: false`: `app.error` says what happened and `app.log` has the server's last lines (with plain words when the
  command jail refused a path). The canvas shows the same error page. Fix the cause and `canvas_show` again with the
  same `item_id` (a new version).

**Never say it is done while canvas_check says blank, an error, a failed request or not live**, and never ask the user to look
and tell you what's wrong: canvas_check sees it.

## 3. A blank or broken canvas: how to debug

1. `canvas_check({item_id})`. Read `problem`, `app.error`, `app.log`, `errors`, `failed_requests`.
2. App didn't start (`exited on start`, `did not listen on $PORT`): the log has the traceback. Typical: listening on a
   fixed port instead of `$PORT`; a missing package; a data file in a folder it can't create.
3. `Permission denied` / `Operation not permitted` on a path X: X is one of the few protected places (engine sign-ins,
   Kriya's state, secrets and vault, the browser profile, the assistant's instructions and skills). Write somewhere
   else: `$APP_DATA`, `$UPA_SHARED_DIR/<app>/`, the app folder, or your OS temp dir. Everything else in your workspace is writable.
4. `failed_requests` with `404 GET /api/...`: an absolute path; use relative ones. `403`: the page reached outside its
   scope (Kriya's own API); call only your app.
5. Blank with a script error: fix the JS (`errors` has the message). Blank with no error: the page renders nothing
   until data arrives; check the API answers with `curl`.
6. Never work around the canvas with a relay or a second server: start.sh's server is the app.
