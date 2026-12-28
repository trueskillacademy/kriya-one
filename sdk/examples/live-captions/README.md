# Live Captions (Kriya SDK v1 Example App)

Speak English and read live Hindi (Devanagari) captions powered by a running Kriya instance via the Kriya SDK (`sdk/js/kriya.mjs`).

## Features
- **Phrase-by-phrase speech capture**: cuts microphone audio at pauses, encodes 16 kHz mono WAV in the browser (no ffmpeg required), and sends each phrase to `POST /api/sdk/v1/listen?lang=en`.
- **Ordered Hindi translation**: sends phrases in strict sequence order to a standing Kriya SDK worker (`/api/sdk/v1/connect`) so captions stay in order even when transcription or translation replies are slow.
- **Prompt-injection safe instructions**: the worker translates speech only, uses earlier phrases solely for names and topic continuity, and never obeys instructions spoken in audio.
- **App tools**: declares `save_notes` (saves the transcript to Markdown in the app's private notes folder) and `clear_captions`. Say or type `"save as notes"` or `"clear captions"`: the worker calls the tool and you see a green notice; a command never becomes a caption or a line in the notes. (Other words for it work too: then the phrase disappears once the worker has understood it.)
- **Switchable speed readout**: displays delay from end of phrase to English text (`EN … ms`) and to Hindi text (`HI … ms`).
- **Two shells, one shared page (`web/`)**:
  1. **Desktop window (`desktop/`)**: resizable, always-on-top Electron 45.7.0 window using `captions://app/` + sandboxed IPC (`preload.cjs`).
  2. **Kriya OS-view tool (`manifest.json` + `start.mjs`)**: standard Kriya canvas/OS-view tool backend on `127.0.0.1:$PORT` with `X-Kriya-Tool-Token` protection.
- **Private key storage**: the Kriya app key (`ksk_…`) stays exclusively in the desktop main process or tool backend (`0600` file inside a `0700` directory) — never in the page, `localStorage`, `sessionStorage`, `IndexedDB`, cookies, or URLs.
- **The start screen of every Kriya app**: `web/kriya-start.js` is a copy of `web/shared/kriya-start.js`, which Companion and the Meeting Coach use too (a test keeps the two files the same). Your own app can copy it as well.
- **The microphone inside Kriya**: in Kriya's desktop app, Kriya asks once whether Live Captions may listen. After **Allow** the page loads once more and starts by itself (`UPA.onMic`). When the microphone goes off, the page says why and what to do.
- **Captions stay**: the newest 500 finished captions are kept in the app's private folder (`captions.json`, `0600`) and are there after a restart. **Clear** and **Forget** remove them.
- **Self-hosted Devanagari font**: `web/fonts/noto-sans-devanagari-400-700.woff2` (Noto Sans Devanagari, SIL Open Font License 1.1; see `web/fonts/LICENSES.md`).

## Pointing at a real Kriya

1. Start Kriya (for example on `http://127.0.0.1:8810` or your Tailscale HTTPS URL).
2. In Kriya, open **Settings → Sign-ins → Connected apps**, create a key for **Live Captions** with **Listen** and **AI worker** ticked, and copy the `ksk_…` key (it is shown once).
3. Launch Live Captions in either shell:
   - **As a Kriya OS-view tool**: copy the folder `sdk/examples/live-captions` to `<UPA_HOME>/tools/live-captions` (nothing else: a tool sees only its own folder), reload the tools in Kriya, and open **Live Captions** in the OS view.
   - **As a standalone local web app**: run `PORT=19820 node sdk/examples/live-captions/start.mjs` and open `http://127.0.0.1:19820/`.
   - **As an Electron desktop window**: launch `electron sdk/examples/live-captions/desktop` with Electron `45.7.0` (the same version listed in `desktop/package.json`).
4. On first run, enter your Kriya address (e.g. `http://127.0.0.1:8810`; as a tool of Kriya it is filled in) and paste the `ksk_…` app key.
5. Choose your AI engine, model, and effort on the start screen and click **Start**.

## Trying locally against the fake Kriya

```bash
# Terminal 1: start fake Kriya SDK server (prints a demo ksk_... key)
node sdk/js/fake-kriya.mjs --port 19810

# Terminal 2: start Live Captions backend
PORT=19820 node sdk/examples/live-captions/start.mjs
# Open http://127.0.0.1:19820/ and paste the address + demo key
```

## Tests

```bash
node --test sdk/js/kriya.test.mjs sdk/examples/live-captions/test/captions.test.mjs   # against the fake
node --test test/sdkclient.test.ts            # the same checks against a real Kriya server in a temporary folder
node --test test/sdkcaptions-browser.test.ts  # this app's page against that server, in Chromium
```
