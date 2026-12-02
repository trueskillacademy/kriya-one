# Kriya One: audio files ("make this an mp3")

The user says (or types) "turn this into an mp3", "make this whole thing an audio summary for me", "read this to me
as a file". The agent follows the bundled **audio-summary** skill (`templates/skills/audio-summary/SKILL.md`): it
gathers the content (a chat thread, a file, a page, a canvas item), writes a spoken-style summary when one was asked
for (else uses the full text), and calls the **`render_audio`** verb. The file lands in the user's Outputs folder
(`/shared/Outputs`, or `$UPA_HOME/Outputs` without a shared folder) and the chat shows a card with progress, then a
player and a download link. The agent hears when it is ready (an inbox line) and says so in one line.

## The verbs

- `render_audio({text | file, format?, voice?, speed?, engine?, title?, language?})` → `{job_id, status, engine,
  parts}` at once. `format`: `mp3` (default), `m4a`, `wav`, `ogg` (Opus). `file`: a text, Markdown or HTML file in
  the folders the panel may read (1 MB at most; a PDF has to be turned into text first). Markdown, code, URLs and
  paths are left out (`voice.ts speakable`), the rest is cut into parts of at most 400 characters at sentence ends.
- `render_audio_status({job_id})`.
- The panel's own `POST /api/audio/jobs` (same fields; the panel's token) starts one for the user.

## Two engines

| | `browser` (default when voice is in the browser) | `server` |
|---|---|---|
| Who speaks | the speech model in the user's open Kriya tab: Supertonic 3 / ZONOS3 / Kokoro on WebGPU, Kitten nano on WASM without a GPU (`web/browservoice.js synth`) | the text-to-speech server of Settings → Voice (the Kriya speech protocol, `POST /v1/tts`, `voice.ts speakWav`) |
| Languages | English only | whatever the server speaks: the language is sent (`hi`, `kn`, … from the text's script, or `language`) |
| Voice, speed | the model's voices (Supertonic F1/F2/M1/M2, Kitten's six…); speed 0.5–2 (ZONOS3 has its own pace) | the server's voice ids |

Text in a script the browser voices can't read (Devanagari, Kannada, Tamil, …) is refused with the reason and, when
a speech server is set up, the suggestion to use it (engine `server`); otherwise to add one in Settings → Models &
services. In Kriya One the speech server is the engine only while Voice is set to *Voice servers* (in the browser
mode its address isn't in the container's firewall).

## How a browser job runs (and resumes)

`server/audiorender.ts` keeps each job in `state/audio-jobs/<id>/` (job.json and one PCM file per part). Every
panel tab hears `audio.job` on the event stream (and looks for open jobs when it loads); the first to
`POST /api/audio/jobs/<id>/claim` renders it (`web/audiorender.js`): for each part the server doesn't have yet, the
model makes it (a spoken reply playing here goes first), and the tab `PUT`s it as 16-bit WAV. The claim is renewed
with every part and every 5 s. When the last part is in, the server stitches the parts (120 ms of silence between
them) and encodes the file with ffmpeg, then removes the parts.

- **The tab closes mid-render**: its claim lapses after 20 s (`UPA_AUDIO_CLAIM_MS`); the job goes back to waiting and
  the next open tab (another one, or the same page reloaded) goes on from the first missing part.
- **No tab at all**: after 10 minutes (`UPA_AUDIO_WAIT_MS`) the job fails with "No browser tab was open to render
  it (n of m parts left)…"; the card's **Retry** goes on from the parts the server has. **Cancel** stops it.
- A server restart puts a job that was rendering back to waiting.

## Encoding: ffmpeg

The agent image and the Kriya One image already have ffmpeg (Ubuntu's: libmp3lame, the native AAC encoder, libopus),
used by the voice servers' Opus replies too, so it costs nothing more. MP3: LAME VBR `-q:a 4` (~60 kbps for 24 kHz
speech); M4A: AAC 96 kbps with `+faststart`; Ogg: Opus 48 kbps. The browser-side alternatives were not needed and
are worse here: lamejs adds ~150 KB to the panel and does MP3 only; WebCodecs' AAC/Opus encoders are missing in
Firefox and on some Linux Chromium builds, and the tab would have to stay open to the end of the encode as well.
A machine without ffmpeg (a dev checkout) gets WAV, and the card says why.

## Limits

- Speed in the browser on WASM (headless Chromium on an ARM server, Kitten nano): ~92 s of speech for a 318-word text
  in ~20 s. WebGPU (Supertonic) is faster and sounds better; it needs a real GPU browser.
- One job at a time per tab; parts are made one after another (the model is shared with spoken replies).
- The browser voices speak English only (docs/kriya-one/browser-voice.md, Limits).
