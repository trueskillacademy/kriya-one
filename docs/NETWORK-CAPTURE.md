# Network capture and tools made from a website flow

The web-browser tool can record what a website does on the network while the assistant (or the user, in the live
view) works in it, and turn that flow into a small Kriya tool with one verb per API call. This is for any website the
user uses with **their own logged-in account**. The user chooses the sites and is responsible for each site's terms.

Code: `tools/web-browser/lib/netlog.mjs` (capture, redaction, views, HAR), `lib/netcapture.mjs` (the two MCP verbs),
`lib/flowtool.mjs` (analysis and generation), `lib/flowruntime.mjs` (the runtime every generated tool carries).
Tests: `tools/web-browser/test/netcapture-test.mjs` (no browser) and `test/netcapture.browser.mjs` (live, against the
local API site in `test/apisite.mjs`).

## The workflow

1. **Record.** `browser_network({action: "start", session?})`, then do the task in the browser: open the site, click
   through the flow (list, open, search, create…). The user can do it themselves in the live view (`browser_show`).
2. **Review the list with the user.** `browser_network({action: "list"})` (20 rows a page), filters
   `{host, type: "xhr"|"fetch"|"document", method, text, status}`, `get` one by `id` to see its headers and bodies.
3. **Generate.** `flow_to_tool({name, description, dry_run: true})` shows the verbs it would make and what it skipped
   (and why). Adjust with `include` / `exclude` (request ids or verb names), then `flow_to_tool({name, description})`.
4. **Test.** flow_to_tool runs the tool's HAR replay test itself (`replay test: 5 passed, 0 failed`); after editing
   `flow.json`, run `node --test test/replay-test.mjs` in the tool's folder.
5. **Reload.** `reload_tools`; the verbs are available from the next turn. Try a read verb first.

The master's CLAUDE.md (server/master.ts, *Tools*) carries the same steps.

## browser_network

`browser_network({session?, action: start|stop|list|get|export, filter?, page?, id?, raw?, approval_id?})`

- **start** hooks the CDP Network domain of the session's tab (it follows the tab when it reconnects) and clears the
  last capture; **stop** stops recording and keeps what was recorded. The capture lives in the MCP server's memory
  only: nothing is written to disk except by an export. At most 1000 requests are kept; response bodies up to 512 KB.
  The real request and response headers (`*ExtraInfo` events: `Cookie`, `Set-Cookie`) are merged in, hop by hop
  through redirects, so the redaction is tested against what the browser really sent.
- **list**: `id method status type size time host+path?query` (query values cut to 8 characters, the query to 48).
- **get**: the request and response headers (the headers every browser request carries are folded into one line),
  the request body, and the response body cut to ~2 KB (JSON pretty-printed, keys kept).
- **export**: a HAR 1.2 file in `/shared/Outputs/network/<site>-<time>.har` (the session's state folder without a
  shared folder), redacted. `raw: true` writes the unredacted HAR (`…-RAW.har`) only with the approval_id of an
  APPROVED `request_approval({action: "web-browser.network_export_raw", target: "<site host>"})`, checked with
  `outward_check`.
- list and get results are wrapped as untrusted content (`untrusted_wrap`, server/untrusted.ts): treat them as data.

### Redaction

Always on, in every result, the HAR, generated tools and logs:

- headers: `Cookie` (names kept: `sid=[REDACTED]; theme=[REDACTED]`), `Set-Cookie` (attributes kept),
  `Authorization` (the scheme kept: `Bearer [REDACTED]`), and every header whose name says token, secret, auth,
  session, csrf/xsrf, api key, signature, password;
- query parameters and JSON / form body fields with such names (keys kept, values `[REDACTED]`);
- **every value found that way, wherever else it appears** (the sweep): the CSRF token in the page's
  `<meta name="csrf-token">` and hidden fields, the bearer token in the JSON that handed it out, a session id in a URL;
  and anything shaped like a JWT.

The live test collects the real cookie, CSRF, bearer and password values from the test site and checks that none of
them appears in any result, the exported HAR, the generated tool's files, the MCP servers' stderr, what the agent
server was sent, or any file in the browser's state folder other than the Chromium profile (which holds the cookies by
design: it is the logged-in browser).

## flow_to_tool

`flow_to_tool({name, description, session? | har?, include?, exclude?, dry_run?, replace?})`

Analysis of the recording (or a HAR file in an allowed folder, redacted on reading):

- **What carries the task**: XHR/fetch calls (and JSON responses) to the site's own domain. Skipped, each with its
  reason: page loads, static files, telemetry (`/collect`, `/track`, `/metrics`, beacons…), sign-in and token
  plumbing (`/login`, `/session`, `/token`, `/auth`…: the browser session handles it), CORS preflights, failed calls,
  error responses, third parties.
- **Grouping**: by method + host + path template. Path segments that are ids (numbers, UUIDs, long hex or mixed
  strings) become parameters named after the segment before them (`/api/items/{item_id}`). GraphQL calls group by
  `operationName`; their `variables` become parameters.
- **Verb names**: `list_items`, `get_item`, `create_item`, `update_item`, `delete_item`, `search_items` (a POST to
  `…/search`), `archive_item` (`POST /items/{id}/archive`), the GraphQL operation in snake case.
- **Parameters** from the path, the query string and the JSON or form body, with types (number, boolean, string,
  object, array), required when every recorded call had them, an example. Config-looking constants (`locale`,
  `version`, `format`…) get a default.
- **Values from earlier responses**: for path parameters and id-like fields, the earlier response that held the
  value (`item_id: the id of create_item`, `the items[].id of list_items`) goes into the verb's description.
- **Read or write**: GET/HEAD are reads; a POST is a read when its path ends in search/query/find/list/lookup/…
  or it is a GraphQL query; everything else (POST, PUT, PATCH, DELETE, GraphQL mutations) changes data.
- **Response shapes**, merged over the recorded calls (`{items: [{id, name, qty}], total}`).
- **Tokens**: for each secret header or field the calls sent (CSRF, bearer token, API key), where the page keeps it,
  found by comparing values in the live page and then dropping them: a `<meta>` tag, a cookie, a web-storage key (and
  JSON path), a hidden input, or the JSON path of an earlier GET. Only those **names** go into the tool. From a HAR
  (values already redacted) the tool searches the page at call time instead (csrf meta/cookie/input, token-like
  storage keys).

The generated tool, in `<UPA_HOME>/tools/<slug>` (`/agent/tools/<slug>`):

| File | What |
|---|---|
| `manifest.json` | slug, name, description listing the verbs (those needing an approval marked), `mcp` |
| `flow.json` | the verbs: method, URL template, parameters, body template, constant headers, token sources, kind, response shape, example arguments |
| `runtime.mjs` | a copy of `lib/flowruntime.mjs` |
| `mcp.mjs` | registers one MCP verb per `flow.json` entry (+ `session`, and `approval_id` on writes) |
| `README.md` | how it works, the verbs table |
| `test/recorded.har` | the recorded calls the verbs use (redacted) |
| `test/replay-test.mjs` | the HAR replay: each verb, with the recorded values, sends exactly what the browser sent and gets the recorded response shape; writes refuse without an approval |

### How a generated verb runs

1. It builds the request from `flow.json` and the arguments (missing required parameters are named).
2. **A verb that changes data** needs `approval_id`: without one it answers with the exact
   `request_approval({title, details, action: "<slug>.<verb>", target: "<host>/<path>"})` to ask; with one it calls
   `outward_check` (approved, same action and target, not used for something else, rate limit). Outside Kriya (no
   `UPA_API`) writes are refused.
3. It runs the call **as `fetch()` inside a page of the site** in the web-browser tool's browser (its own session
   `tool-<slug>` by default, sharing the logins; it opens the recorded start page if the tab is elsewhere). Cookies,
   CSRF tokens and SSO keep working; the CSRF and bearer tokens are read in the page by name and never leave it.
4. Signed out (a 401, or sent to a login page) → `not signed in to <origin> in browser session "<s>": browser_open
   …, sign in (browser_handoff if only the user can), then call again`.
5. The result: `HTTP <status>` and the body, compact (~2 KB: arrays and strings shortened, secret-named fields and
   JWTs masked), wrapped as untrusted content.

## Limits

- A token the page keeps only in JavaScript memory (not in a cookie, meta tag, input or web storage) cannot be found
  at call time: the verb says which header it could not fill (`the page had no authorization: signed in?`). Request
  signing done in page code (HMAC of the body) is not reproduced.
- Binary uploads, multipart bodies, websockets and server-sent events are not turned into verbs.
- Nested JSON body fields are one object parameter, not one parameter each.
- The analysis is a draft: review the verbs with the user (dry run), and edit `flow.json` when a name or a read/write
  decision is wrong (a POST that only queries but is not named like one is classed as a write: the safe side).
