# File Downloader

Use this tool to let the user save local files from this machine onto the device the control panel is open on, whether that's a laptop or a phone. Call it whenever the user says something like "let me download X", for example generated songs, videos, narrations or renders. It opens a canvas page that lists the files. Each file gets a preview, a **Download** button and **Copy link**. The page also has **Download selected** and **… as .zip**.

## MCP tools

| tool | what it does |
|---|---|
| `offer_downloads({title?, note?, files?: [{path, title?, note?}], folder?, pattern?, item_id?})` | Opens the download page, or replaces the list on an existing `item_id`. You can pass `files`, or a `folder` with a glob such as `*.m4a` or `**/*.mp4` (the folder is searched recursively only when the glob contains `/` or `**`). Dot files are skipped, and at most 500 files are listed. Returns `item_id`, the offered files and `refused` (each with a reason). |
| `add_files({item_id?, files})` | Appends files to a list. A file that is already on the list is refreshed where it is. The default list is the last one opened. |
| `make_zip({item_id?, paths?, name?})` | Builds a zip in `state/zips/`, checks it with `unzip -t`, and adds it to the top of the list as a single file. `paths` defaults to every non-zip file on the list. If no list is open, a new one is opened for the zip. |
| `list_offers()` | Lists the open download lists, newest first, with their files (and each file's stable `link`). |
| `revoke_links({item_id?, paths?})` | Revokes the stable download links of files on a list (every link upa has to each file, on every list). `paths` defaults to the whole list. Offering a file again gives it a fresh link. |

### Path rules

- Every path must exist and be a regular file.
- The following are refused, whether they appear in the path as given or in the path a symlink resolves to:
  - anything under `~/UnifiedAssistant/state/`, where upa keeps its secrets;
  - any path part matching `*.env`/`.env*`, `*secret*`, `*token*`, `passw(or)d`, `api-key`, `private-key`;
  - key and cert files: `.pem`, `.key`, `.p12`, `.pfx`, `.gpg` and similar, plus `id_rsa`/`id_ed25519`;
  - `credentials`, `.netrc`, `.npmrc`;
  - anything inside `.ssh`, `.gnupg`, `.aws`, `.docker` or `.kube`.
- A call goes ahead with the files that pass. The ones that don't come back in `refused`. A call fails only if every file is refused.

## How downloads save as files

upa's `/files?path=…&download` route answers with `Content-Disposition: attachment; filename="<name>"`. The app always clicks a real `<a href="/files?path=…&download" download="<name>">`, so:

- The browser saves the file under its real name and never opens it. This matters especially for `.m4a`, which `/files` serves as `application/octet-stream`.
- It works inside the canvas iframe. The control panel's iframe has no `sandbox` attribute (`allow="clipboard-write; fullscreen; autoplay"`) and is same-origin, so both `download` and the attachment header apply.
- On a phone, a long press on the Download link also offers "Download linked file".

Neither a Blob fallback nor an app backend is needed.

## Copy link: a stable link (batch 9, item 61)

Since item 56 the app runs on the canvas origin under a canvas token, and a `/_c/<token>/files?…` URL dies with the
token (30 minutes after its last use, a day at most). So each offered file also gets a **stable link** from upa
(`file_link_create`, `server/filelinks.ts`), kept in the file's entry as `link: {id, url, expires}`:

- `/dl/<id>.<sig>/<name>` on the **control panel's** origin (the app makes it absolute with `UPA.panelUrl`; opened on
  the canvas origin, upa sends it on to the panel's port);
- one file only: no path in the URL, nothing to traverse, `/dl/` lists nothing; the signature binds the id to the
  file and the expiry;
- it works for anyone signed in to the panel (the cookie; not a colleague the assistant is only shared with) and is
  served as an attachment;
- it lasts `UPA_FILE_LINK_DAYS` days (default 7); while the list is open the tool renews a link with less than a day
  left;
- **revoke** it with the card's unlink button (the app asks the tool through its state, `request: {kind: 'revoke',
  ids}`), with `revoke_links`, or in upa (`DELETE /api/file-links/<id>`, the `file_link_revoke` verb). A revoked file
  gets no new link until it is offered again;
- secrets are refused by upa too, when the link is made and each time it is used (the same rules as below).

Copy link copies the stable link; the toast says until when. With no stable link (an older upa, or after revoking)
it copies the temporary token URL and says so.

`/files` only serves files under `~/UnifiedAssistant`, the upa repo's `tools/` and `UPA_FILE_ROOTS`. A file outside those is hard-linked into `state/staged/<hash>/<name>`, or copied if a hard link isn't possible, and served from there. The tool reports `staged` when it does this.

## Canvas app

- **State:** `{ title, note, files: [...], request, request_ack }`; `request.kind` is `zip` or `revoke`.
- **What each file entry carries:** `id`, `path`, `serve_path`, `name`, `title`, `note`, `kind` (audio, video, image, doc, archive or other), `ext`, `size`, `mtime`, `duration_s` and `width`/`height` (from ffprobe), `preview`, `link` (the stable link) / `link_revoked`, and `poster` (an ffmpeg frame for videos, cached in `state/thumbs/`). Zips also carry `zip: {count, entries}`.
- **Previews:**
  - audio: a mini-player with seek;
  - video: a poster that becomes a player when tapped;
  - image: a thumbnail;
  - zip: a list of its entries.
- **Zip button:**
  - When the user presses **ALL AS .ZIP** (or **N AS .ZIP** with a selection), the page writes `request: {id, kind: 'zip', ids}`.
  - The MCP polls its open items every 1.5 s. It builds a zip from those ids. It only uses files already on the list, so the page can't make the tool read anything else.
  - The MCP adds the zip to `files` and answers with `request_ack: {id, state: 'building'|'done'|'error', file_id, error}`.
  - The page that asked then downloads the zip automatically.

- **Layout:** the page fills the canvas. Cards are laid out in a responsive grid, one column on a phone. The top bar and the bulk-action bar stay in place while the list scrolls.

## Files

- `manifest.json`, `mcp.mjs`, `app/` (`index.html`, `app.css`, `app.js`).
- `state/offers.json`: the open lists. A list is forgotten after 7 days idle.
- `state/zips/`, `state/staged/`: deleted 7 days after they were made, when the MCP starts.
- `state/thumbs/`: cached video posters.

## Tests

```
node test/mcp-test.mjs   # stdio MCP vs the stub upa: every tool, refusals, globs, staging, unzip -t, the app's zip request, page fallback
node test/app-test.mjs   # headless Chromium + real MCP + stub upa: download events (name + size) top level and in the panel iframe,
                         # Download selected, zip end to end, Copy link, previews, console errors, screenshots → master/drafts/file-downloader/
```

`test/stub-upa.mjs` mimics the upa server: the agent verbs, the bridge endpoints and SSE, the tool app, a panel page that frames the item the way the control panel does, and `/files` with upa's roots, content types, ranges and `?download`.
