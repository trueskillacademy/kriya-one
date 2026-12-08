---
name: canvas-app
description: "First decides tool or page (an app the user keeps using, like a CRM or a tracker, becomes a Kriya tool in /agent/tools/<slug>; a one-off view is a canvas page; unsure: ask once). Builds a small app with a backend (Python, Node or any server) and a web front end, and shows it on the canvas so it works on the first try: a folder with index.html and start.sh listening on $PORT, data in $APP_DATA or /shared, relative fetch paths, then canvas_show and canvas_check before saying it is done. Also how to debug a blank or broken canvas app."
when_to_use: "build me an app with a backend and show it on the canvas; a tracker / CRM / dashboard / tool with a Python (Flask, FastAPI, http.server) or Node server; a web front end that saves data to a file or database; the canvas is blank; the app on the canvas doesn't work; show my dev server on the canvas"
metadata:
  kriya-source: bundled
  kriya-updated: "2026-12-08T00:00:00.000Z"
---
# A canvas app with a backend

**First, before you write anything: a tool or a page?** "Build me an app" for something the user will keep using (a
CRM, an expense tracker, anything with its own data they come back to) is a **Kriya tool**, not a canvas page: see
section 0. A one-off view (a report, a chart, a preview, a mock-up) is a canvas page. Not sure: ask once. Files left
from an earlier try don't decide it.

Kriya serves canvas apps itself. You write a folder; `canvas_show({title, folder})` copies it as a version, starts
its `start.sh`, serves it on the canvas through its proxy and **checks it before answering**. Never show a server you
started yourself as a URL (`http://localhost:8000`, `127.0.0.1`, `0.0.0.0`): the user's browser can't reach this
container, so the canvas would be blank. canvas_show refuses such URLs.

## 0. A tool or a page? Decide first

- **An app the user will keep using** (a CRM, an expense tracker, a habit log, anything with its own data they come
  back to) → make it a **Kriya tool**: it is listed in Tools, survives restarts, its data is snapshotted on every
  change, and it opens on the canvas whenever they want it. How: below, "As a Kriya tool".
- **A one-off view** (a report, a chart, a preview, a mock-up, a page to look at once) → a **canvas page**: the
  folder below and `canvas_show`.
- Not sure? Ask once: "Do you want this as a tool you'll keep using, or a one-time page?"

### As a Kriya tool

The same folder, made a tool (reference/making-tools.md has the rest; `/opt/upa/tools/music-player` is an example):

```
/agent/tools/<slug>/              (slug: lower-case letters, digits and dashes; the folder name)
  manifest.json   {"slug":"<slug>","name":"Expense Tracker","description":"…","summary":"one line for your instructions",
                   "app":{"start":"start.sh"},"secrets":[],"workers":false}
  start.sh        exec python3 server.py   (listens on $PORT, as below)
  server.py, index.html, app.js …
  state/          its data (git leaves it out; reload_tools snapshots it first): open "$UPA_TOOL_DIR/state/…"
```

- Then `reload_tools`: it commits the folder (each tool is a git repo) and runs the start-up check (`start.sh` must
  listen on `$PORT`); a failure comes back as `[tool "<slug>" · update failed]` with the reason, and is rolled back.
- Show it with `canvas_open_tool({tool: "<slug>"})`, then `canvas_check({item_id})` as in section 2.
- A tool's app is served at `/tools/<slug>/app/`: use **relative** fetch paths (`fetch('api/items')`), never
  `'/api/…'`. It gets `$PORT`, `$UPA_TOOL_DIR` and `$UPA_BASE` (no `$APP_DATA`: keep data in `state/`, or in
  `/shared/<app>/` when the user asks for a shared place). Add an `mcp` server (`"mcp":{"command":"node","args":["mcp.mjs"]}`)
  only when you need verbs for it in chat.
- To change it later: edit the folder, `reload_tools`, and the canvas shows the new version.

## 1. The folder

```
/agent/workspaces/<app>/        (or the master's drafts/<app>/)
  index.html      the page (and app.js, style.css …)
  start.sh        starts the server on $PORT
  server.py       the backend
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
`/shared/<app>/data` when other agents or apps use it too. The app folder itself is a copy that a new version replaces.

```python
import json, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.environ.get('APP_DATA') or os.path.join(HERE, 'data')   # or '/shared/<app>/data'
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

## 2. Check before you show it

Run it once yourself first: `cd <folder> && PORT=$PORT APP_DATA=/tmp/<app>-test bash start.sh &`, then `curl -s
localhost:$PORT/ | head` and `curl -s localhost:$PORT/api/items`; stop it with `kriya-jail stop :$PORT`. Fix any
traceback now.

Then `canvas_show({title, folder})`. Read the answer:

- `app.ok: true`: it started and answered. Then **`canvas_check({item_id})`**: the page as the user sees it (its text,
  blank or not, script errors, failed requests, a screenshot). Fix anything it reports.
- `app.ok: false`: `app.error` says what happened and `app.log` has the server's last lines (with plain words when the
  command jail refused a path). The canvas shows the same error page. Fix the cause and `canvas_show` again with the
  same `item_id` (a new version).

**Never say it is done while canvas_check says blank, an error, or a failed request**, and never ask the user to look
and tell you what's wrong: canvas_check sees it.

## 3. A blank or broken canvas: how to debug

1. `canvas_check({item_id})`. Read `problem`, `app.error`, `app.log`, `errors`, `failed_requests`.
2. App didn't start (`exited on start`, `did not listen on $PORT`): the log has the traceback. Typical: listening on a
   fixed port instead of `$PORT`; a missing package; a data file in a folder it can't create.
3. `kriya-jail: writing to X was blocked: it's protected (…)`: X is one of the few protected places (engine sign-ins,
   Kriya's state, secrets and vault, the browser profile, the assistant's instructions and skills). Write somewhere
   else: `$APP_DATA`, `/shared/<app>/`, the app folder, `/tmp`. Everything else in the container is writable.
4. `failed_requests` with `404 GET /api/...`: an absolute path; use relative ones. `403`: the page reached outside its
   scope (Kriya's own API); call only your app.
5. Blank with a script error: fix the JS (`errors` has the message). Blank with no error: the page renders nothing
   until data arrives; check the API answers with `curl`.
6. Never work around the canvas with a relay or a second server: start.sh's server is the app.
