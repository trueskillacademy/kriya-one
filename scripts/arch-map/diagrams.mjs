// The diagrams of the architecture map (scripts/arch-map.mjs → docs/architecture/): what is drawn, as data.
// Keep the labels short and true to the code; file names are the ones a reader can open.
import { boxes, seq } from './svg.mjs';

const W = 1200;

// How many server files import a core module ("config.ts  (62 importers)"): counted from the tree by arch-map.mjs.
let IMPORTERS = () => '?';
export function setImporters(fn) {
  IMPORTERS = fn;
}

export const DIAGRAMS = {
  // ------------------------------------------------------------------ the big picture
  'big-picture': (o) =>
    boxes({
      ...o,
      title: 'Kriya: the big picture',
      desc: 'A browser panel talks to one Node server, which drives AI coding sessions in tmux and shows their work on a canvas.',
      width: W,
      height: 750,
      groups: [
        { x: 20, y: 148, w: 860, h: 408, t: 'the Kriya server: one Node process (server/)' },
        { x: 20, y: 584, w: 860, h: 150, t: 'sessions: one terminal (tmux) per AI agent' },
      ],
      boxes: [
        { x: 40, y: 20, w: 300, h: 92, k: 'ui', t: 'Control panel (your browser)', s: 'chat on the left, canvas on the right · web/' },
        { x: 370, y: 20, w: 230, h: 92, k: 'ui', t: 'Phone app', s: 'voice sessions, paired by QR code' },
        { x: 630, y: 20, w: 250, h: 92, k: 'ui', t: 'Setup and Settings', s: 'Kriya One · web/one.html' },
        { x: 40, y: 180, w: 820, h: 86, k: 'srv', t: 'Front door', s: 'serves the pages, the REST API, live events (SSE) and WebSockets', items: ['http.ts', 'bus.ts', 'ws.ts', 'panelauth.ts', 'brand.ts'] },
        { x: 40, y: 290, w: 260, h: 112, k: 'srv', t: 'The master and its inbox', s: 'queues what you say, runs turns', items: ['master.ts', 'inbox.ts', 'watchdog.ts'] },
        { x: 320, y: 290, w: 260, h: 112, k: 'srv', t: 'Agent API (“verbs”)', s: 'what agents may ask the server to do', items: ['verbs.ts', 'mcp.ts', 'guard.ts'] },
        { x: 600, y: 290, w: 260, h: 112, k: 'srv', t: 'Engines', s: 'drive each AI command-line tool', items: ['harness.ts', 'session.ts', 'tmux.ts'] },
        { x: 40, y: 424, w: 195, h: 112, k: 'srv', t: 'Canvas', s: 'pages, versions, approvals', items: ['canvas.ts', 'apps.ts'] },
        { x: 250, y: 424, w: 195, h: 112, k: 'srv', t: 'Workers', s: 'helpers the master starts', items: ['workers.ts', 'hostworkers.ts'] },
        { x: 460, y: 424, w: 190, h: 112, k: 'srv', t: 'Kriya One', s: 'setup, settings, services', items: ['one.ts', 'oneservices.ts'] },
        { x: 665, y: 424, w: 195, h: 112, k: 'srv', t: 'Voice', s: 'speech in, speech out', items: ['voice.ts', 'voicesession.ts'] },
        { x: 40, y: 618, w: 250, h: 96, k: 'eng', t: 'Master session', s: 'Claude Code · Codex · Antigravity · a local model' },
        { x: 310, y: 618, w: 250, h: 96, k: 'eng', t: 'Worker sessions × N', s: 'each with a brief, a folder and checks to pass' },
        { x: 580, y: 618, w: 280, h: 96, k: 'eng', t: 'Tools', s: 'an MCP server + a canvas app each · tools/' },
        { x: 930, y: 20, w: 250, h: 92, k: 'ext', t: 'AI providers', s: 'Anthropic, OpenAI, Google, or your own model server' },
        { x: 930, y: 148, w: 250, h: 104, k: 'ext', t: 'Speech services', s: 'speech-to-text and text-to-speech servers (or models in the browser)' },
        { x: 930, y: 284, w: 250, h: 136, k: 'host', t: 'Kriya Host', s: 'a small Go program on your other machines: runs workers, desktop control, the phone bridge, a clicker · host/' },
        { x: 930, y: 448, w: 250, h: 150, k: 'store', t: 'Data home (files only)', s: 'state.json, chat.jsonl, canvas/, skills/, memory, secrets · no database needed', items: ['store.ts', 'config.ts'] },
      ],
      arrows: [
        { from: [190, 112], to: [190, 180], both: true, t: 'HTTP + live events', at: [262, 142], tw: 140 },
        { from: [485, 112], to: [485, 180], both: true, t: 'WebSocket (audio)', at: [552, 142], tw: 130 },
        { from: [755, 112], to: [755, 180], both: true, t: '/api/one/*', at: [800, 142], tw: 80 },
        { from: [40, 346], to: [40, 666], via: [[30, 346], [30, 666]], t: 'prompts', at: [30, 570], tw: 60 },
        { from: [347, 536], to: [435, 618], t: 'briefs', at: [372, 570], tw: 60 },
        { from: [452, 618], to: [452, 402], dash: true, t: 'verbs over MCP', at: [520, 570], tw: 110 },
        { from: [720, 618], to: [560, 402], via: [[720, 570], [656, 570], [656, 412], [560, 412]], dash: true },
        { from: [860, 346], to: [930, 66], via: [[897, 346], [897, 66]], dash: true },
        { from: [860, 480], to: [930, 200], via: [[909, 480], [909, 200]], dash: true },
        { from: [930, 352], to: [880, 352], t: 'dials in', at: [905, 338], tw: 60 },
        { from: [880, 520], to: [930, 520], both: true },
      ],
    }),

  // ------------------------------------------------------------------ Kriya One: one computer
  one: (o) =>
    boxes({
      ...o,
      title: 'Kriya One: one person, one computer',
      desc: 'The installer sets up a service of the user on their own computer; the agent server does everything, its engines fenced by the OS guard.',
      width: W,
      height: 400,
      groups: [{ x: 300, y: 136, w: 880, h: 248, t: 'on this computer (a user service)' }],
      boxes: [
        { x: 20, y: 20, w: 250, h: 70, k: 'ui', t: 'Browser', s: 'the panel + /setup (Settings)' },
        { x: 20, y: 150, w: 250, h: 104, k: 'ext', t: 'Installer', s: 'downloads the release, checks its SHA-256, hands over to kriya-native', items: ['install.sh', 'install.ps1'] },
        { x: 20, y: 284, w: 250, h: 100, k: 'ui', t: 'kriya-native', s: 'the service: install, start, stop, logs, HTTPS', items: ['kriya-native.sh', 'kriya-native.ps1'] },
        { x: 610, y: 20, w: 250, h: 70, k: 'host', t: 'Kriya Host', s: 'joins the agent directly' },
        { x: 900, y: 20, w: 280, h: 70, k: 'ext', t: 'AI providers, speech', s: 'or models on your own machines' },
        { x: 320, y: 168, w: 840, h: 80, k: 'srv', t: 'The agent server  :8810 (canvas :8910)', s: 'password sign-in; first-run setup; the Settings page', items: ['server/one.ts', 'web/one.html', 'web/one/'] },
        { x: 320, y: 264, w: 410, h: 104, k: 'srv', t: 'Built in, in this process', s: 'vault, board, vocabulary, machines, phones, webhooks, HTTPS', items: ['onevault.ts', 'onework.ts', 'onehosts.ts'] },
        { x: 750, y: 264, w: 410, h: 104, k: 'eng', t: 'Engines, in the OS guard', s: 'Claude Code, Codex and Antigravity, plus your local models', items: ['engineregistry.ts', 'nativeguard.ts'] },
      ],
      arrows: [
        { from: [270, 55], to: [560, 168], via: [[560, 55]], both: true, t: 'HTTP + live events', at: [480, 112], tw: 140 },
        { from: [270, 202], to: [320, 202] },
        { from: [145, 284], to: [145, 254] },
        { from: [735, 90], to: [735, 168], t: 'dials in', at: [775, 129], tw: 60 },
        { from: [1040, 168], to: [1040, 90], dash: true },
      ],
    }),

  // ------------------------------------------------------------------ server layers
  'server-layers': (o, imp = IMPORTERS) =>
    boxes({
      ...o,
      title: 'The server in layers: who may call whom',
      width: W,
      height: 536,
      boxes: [
        { x: 20, y: 16, w: 1160, h: 76, k: 'ui', t: 'Entry points', s: 'start-up order and every URL', items: ['main.ts', 'http.ts', 'one.ts (Kriya One routes)', 'mcp.ts', 'brand.ts'] },
        { x: 20, y: 116, w: 370, h: 150, k: 'srv', t: 'Conversation', s: 'the master’s loop, its inbox, upkeep', items: ['master.ts', 'inbox.ts', 'watchdog.ts', 'compact.ts', 'autocompact.ts', 'modelswitch.ts', 'skills.ts', 'updates.ts'] },
        { x: 410, y: 116, w: 370, h: 150, k: 'srv', t: 'Work', s: 'workers, canvas, tools, automations', items: ['workers.ts', 'hostworkers.ts', 'canvas.ts', 'apps.ts', 'tools.ts', 'toolguard.ts', 'automations.ts', 'cron.ts'] },
        { x: 800, y: 116, w: 380, h: 150, k: 'srv', t: 'People and devices', s: 'voice, phones, desktop, clicker, mail', items: ['voice.ts', 'voicesession.ts', 'dictate.ts', 'phonerelay.ts', 'desk.ts', 'mailbox.ts', 'onephones.ts'] },
        { x: 20, y: 290, w: 570, h: 110, k: 'eng', t: 'Agent API: the verbs', s: 'every action an agent can take, typed (zod) and checked by the guard', items: ['verbs.ts', 'guard.ts', 'guardverbs.ts', 'automationverbs.ts', 'onesettingsverbs.ts', 'vault.ts', 'otp.ts'] },
        { x: 610, y: 290, w: 570, h: 110, k: 'eng', t: 'Engines and sessions', s: 'one AI CLI in a tmux terminal: start, paste, watch, stop', items: ['harness.ts', 'session.ts', 'tmux.ts', 'screen.ts', 'transcript.ts', 'codex.ts', 'agy.ts', 'local.ts'] },
        { x: 20, y: 424, w: 1160, h: 96, k: 'store', t: 'Core: imported by almost everything, imports almost nothing', s: 'settings from the environment, state on disk, events, a safe environment for child processes', items: [`config.ts  (${imp('config.ts')} importers)`, `store.ts  (${imp('store.ts')})`, `bus.ts  (${imp('bus.ts')})`, `safeenv.ts  (${imp('safeenv.ts')})`, 'localwork.ts', 'services.ts', 'files.ts', 'panelauth.ts', 'csp.ts'] },
      ],
      arrows: [
        { from: [205, 92], to: [205, 116] }, { from: [595, 92], to: [595, 116] }, { from: [990, 92], to: [990, 116] },
        { from: [205, 266], to: [205, 290] }, { from: [595, 266], to: [450, 290] }, { from: [700, 266], to: [800, 290] },
        { from: [305, 400], to: [305, 424] }, { from: [895, 400], to: [895, 424] },
      ],
    }),

  // ------------------------------------------------------------------ chat turn
  'flow-chat': (o) =>
    seq({
      ...o,
      title: 'A chat turn, end to end',
      desc: 'From the message you type to the reply on screen.',
      lanes: [
        { t: 'Panel', s: 'web/app/', k: 'ui' },
        { t: 'Front door', s: 'http.ts', k: 'srv' },
        { t: 'Inbox + master', s: 'inbox.ts · master.ts', k: 'srv' },
        { t: 'Session', s: 'session.ts · tmux.ts', k: 'eng' },
        { t: 'Engine CLI', s: 'e.g. Claude Code', k: 'ext' },
        { t: 'Events', s: 'bus.ts → SSE', k: 'store' },
      ],
      steps: [
        { a: 0, b: 1, t: 'POST /api/chat { text }' },
        { a: 1, b: 2, t: 'save to chat.jsonl, then inbox.enqueue("you")' },
        { a: 2, b: 2, t: 'master loop wakes: drains the whole inbox into ONE prompt (your message, worker reports, approvals…)' },
        { a: 2, b: 3, t: 'runTurn(prompt)' },
        { a: 3, b: 4, t: 'paste into the terminal, press Enter' },
        { a: 4, b: 3, t: 'the transcript file grows: tool calls, text (read every 400 ms)', dash: true },
        { a: 3, b: 5, t: 'activity events, the first sentence to say' },
        { a: 5, b: 0, t: 'live: “⚙ 3 tools · worker started”', dash: true },
        { a: 4, b: 3, t: 'Stop hook writes stop.json: the turn is over', dash: true },
        { a: 2, b: 5, t: 'postChat("assistant", reply)' },
        { a: 5, b: 0, t: 'the reply appears (and is spoken, if you asked by voice)', dash: true },
      ],
    }),

  'flow-workers': (o) =>
    seq({
      ...o,
      title: 'The master hands work to a worker',
      lanes: [
        { t: 'Master session', s: 'the main agent', k: 'eng' },
        { t: 'Agent API', s: 'mcp.ts · verbs.ts', k: 'srv' },
        { t: 'Workers', s: 'workers.ts', k: 'srv' },
        { t: 'Worker session', s: 'its own tmux', k: 'eng' },
        { t: 'Inbox', s: 'inbox.ts', k: 'store' },
      ],
      steps: [
        { a: 0, b: 1, t: 'spawn_worker { task, how, verify, model, folder }' },
        { a: 1, b: 2, t: 'the guard checks it, then spawnWorker()' },
        { a: 2, b: 3, t: 'writes brief.md, starts the session, pastes the brief' },
        { a: 3, b: 1, t: 'progress("tests written…"): shown in the Workers view', dash: true },
        { a: 3, b: 1, t: 'ask_master("which branch?"): only when blocked', dash: true },
        { a: 1, b: 4, t: 'the question waits in the master’s inbox' },
        { a: 0, b: 3, t: 'message_worker(answer)' },
        { a: 3, b: 1, t: 'finish { status, summary, verification }', dash: true },
        { a: 2, b: 4, t: 'enqueue: worker "seo-audit" finished' },
        { a: 4, b: 0, t: 'the next turn starts with the report', dash: true },
      ],
    }),

  'flow-canvas': (o) =>
    seq({
      ...o,
      title: 'Showing work on the canvas and asking for approval',
      lanes: [
        { t: 'Master session', s: 'or a tool', k: 'eng' },
        { t: 'Canvas', s: 'canvas.ts', k: 'srv' },
        { t: 'Events', s: 'bus.ts → SSE', k: 'store' },
        { t: 'Panel', s: 'web/app/canvas.js', k: 'ui' },
        { t: 'Canvas frame', s: 'own origin: port + 100', k: 'ext' },
      ],
      steps: [
        { a: 0, b: 1, t: 'canvas_show { html | folder | tool }' },
        { a: 1, b: 1, t: 'writes canvas/<id>/v<n>/: every update is a new version' },
        { a: 1, b: 2, t: '“canvas” event' },
        { a: 2, b: 3, t: 'a new tab, focused', dash: true },
        { a: 3, b: 4, t: 'asks for a short-lived token, loads /_c/<token>/canvas/<id>/v<n>/ in an iframe' },
        { a: 0, b: 1, t: 'request_approval { item, title }' },
        { a: 1, b: 3, t: 'an approval bar under the page and a card in the chat', dash: true },
        { a: 3, b: 1, t: 'you tap Approve or Request changes (only a real tap counts: panelauth)' },
        { a: 1, b: 0, t: 'inbox: “approval a12 decided: APPROVED”, the master carries on', dash: true },
      ],
    }),

  'flow-voice': (o) =>
    seq({
      ...o,
      title: 'Voice in, voice out',
      lanes: [
        { t: 'Mic + speaker', s: 'web/voice.js · phone', k: 'ui' },
        { t: 'Voice server', s: 'voice.ts · voicesession.ts', k: 'srv' },
        { t: 'Speech-to-text', s: 'POST /v1/transcribe', k: 'ext' },
        { t: 'Master turn', s: 'as in a chat turn', k: 'eng' },
        { t: 'Text-to-speech', s: 'POST /v1/tts', k: 'ext' },
      ],
      steps: [
        { a: 0, b: 1, t: 'audio: POST /api/voice/transcribe, or a WebSocket /api/voice/session (phone)' },
        { a: 1, b: 2, t: 'the audio + your vocabulary as hints' },
        { a: 2, b: 1, t: 'text', dash: true },
        { a: 1, b: 1, t: 'vocabulary fixes (names it misheard), then “did you mean an approval?”' },
        { a: 1, b: 3, t: 'inbox.enqueue("you (spoken)")' },
        { a: 3, b: 1, t: 'the reply, with a short SAY: line to speak (the first sentence comes early)', dash: true },
        { a: 1, b: 4, t: 'one request per sentence' },
        { a: 4, b: 1, t: 'audio (re-encoded with ffmpeg, cached)', dash: true },
        { a: 1, b: 0, t: 'played in parts; only the tab or phone that asked speaks', dash: true },
      ],
    }),

  'flow-services': (o) =>
    seq({
      ...o,
      title: 'Settings → Models & services → Test',
      lanes: [
        { t: 'Settings page', s: 'web/one/cards/services.js', k: 'ui' },
        { t: 'Kriya One routes', s: 'one.ts → oneservices.ts', k: 'srv' },
        { t: 'The service', s: 'e.g. a TTS server on your LAN', k: 'ext' },
        { t: 'Registry file', s: '.one/registry.json', k: 'store' },
      ],
      steps: [
        { a: 0, b: 1, t: 'POST /api/one/services/<id>/test (cookie + the page’s panel token)' },
        { a: 1, b: 2, t: 'GET /health, then a real check per kind (TTS: list voices, speak “Hello.”)' },
        { a: 2, b: 1, t: 'OK in 42 ms, or what went wrong', dash: true },
        { a: 1, b: 3, t: 'lastCheck saved on the entry' },
        { a: 1, b: 0, t: '{ probe, service }', dash: true },
        { a: 0, b: 0, t: 'the result shows right next to the Test button (a status chip) and in a toast' },
        { a: 1, b: 2, t: 'every 5 minutes: the same check for every enabled service', dash: true },
      ],
    }),

  'flow-host': (o) =>
    seq({
      ...o,
      title: 'Kriya Host: joining a machine and running a worker on it',
      lanes: [
        { t: 'You', s: 'Settings → Machines', k: 'ui' },
        { t: 'Kriya', s: 'onehosts.ts → hosts/hostlink.ts', k: 'srv' },
        { t: 'kriya-host', s: 'Go binary on that machine', k: 'host' },
        { t: 'Host worker', s: 'an AI CLI in tmux there', k: 'eng' },
      ],
      steps: [
        { a: 0, b: 1, t: 'Add a machine → a one-time join code (valid for an hour)' },
        { a: 0, b: 2, t: 'you run: kriya-host join <address> <code>' },
        { a: 2, b: 1, t: 'POST /host/join { code } → a machine key, kept on that machine only' },
        { a: 2, b: 1, t: 'WebSocket /host/connect: the machine always dials OUT (works behind NAT)' },
        { a: 2, b: 1, t: '“hello” + what it can do (GPU, Docker, engines), refreshed every 30 s', dash: true },
        { a: 1, b: 2, t: 'call: prepare, syncin (folder as tar), start: from a fixed list of operations' },
        { a: 2, b: 3, t: 'starts the session with the brief' },
        { a: 3, b: 1, t: 'progress / ask_master / finish over POST /hw/mcp', dash: true },
        { a: 1, b: 2, t: 'syncout: results copied back; “Ask before” settings can require your approval first' },
      ],
    }),

  'flow-settings': (o) =>
    seq({
      ...o,
      title: 'Changing a setting: by you, or by the assistant with your approval',
      lanes: [
        { t: 'Settings page', s: 'web/one/', k: 'ui' },
        { t: 'Kriya One routes', s: 'one.ts · /api/one/*', k: 'srv' },
        { t: 'Settings files', s: '.one/*.json (0600)', k: 'store' },
        { t: 'Master session', s: 'the assistant', k: 'eng' },
      ],
      steps: [
        { a: 0, b: 1, t: 'POST /api/one/voice { mode } (needs the cookie AND the page’s token)' },
        { a: 1, b: 2, t: 'written atomically' },
        { a: 1, b: 3, t: 'applied: e.g. a new engine restarts the master, voice rewrites services.json' },
        { a: 1, b: 0, t: 'the new state; the page shows “Saved” beside the control', dash: true },
        { a: 3, b: 1, t: 'settings_change { key, value }: “set the TTS voice to Leo”' },
        { a: 1, b: 1, t: 'each setting says whether it needs you: “none” applies now, “ask” waits (pending-changes.json)' },
        { a: 1, b: 0, t: 'an approval card: what will change, from → to', dash: true },
        { a: 0, b: 1, t: 'Approve' },
        { a: 1, b: 2, t: 'applied and saved' },
      ],
    }),

  // ------------------------------------------------------------------ tests
  'tests-runner': (o) =>
    boxes({
      ...o,
      title: 'How the tests run',
      width: W,
      height: 330,
      groups: [{ x: 300, y: 14, w: 580, h: 300, t: 'scripts/test.mjs: a pool, one process group per file' }],
      boxes: [
        { x: 20, y: 30, w: 240, h: 76, k: 'ui', t: 'npm test', s: 'unit + browser + tools' },
        { x: 20, y: 126, w: 240, h: 76, k: 'ui', t: 'npm run test:changed', s: 'only files your diff reaches' },
        { x: 20, y: 222, w: 240, h: 76, k: 'ui', t: 'npm run coverage', s: 'the same run, with V8 coverage' },
        { x: 320, y: 46, w: 260, h: 110, k: 'srv', t: 'unit files', s: 'node --test, server modules in-process or a real server on a free port', items: ['test/*.test.ts', 'test/injection/'] },
        { x: 600, y: 46, w: 260, h: 110, k: 'srv', t: 'browser files', s: 'a real server + headless Chromium (Playwright)', items: ['*-browser.test.ts', '*.browser.mjs'] },
        { x: 320, y: 176, w: 260, h: 120, k: 'srv', t: 'tool scripts', s: 'each tool tests its own MCP server', items: ['tools/*/test/*-test.mjs'] },
        { x: 600, y: 176, w: 260, h: 120, k: 'eng', t: 'Fakes, not clouds', s: 'a fake Claude TUI, fake Codex / agy, fake Tailscale, fake speech servers', items: ['test/fixtures/', 'test/harness.ts'] },
        { x: 920, y: 30, w: 260, h: 110, k: 'store', t: 'Per-file sandbox', s: 'own TMPDIR, own data folder, reserved ports, own tmux socket; leftovers are killed' },
        { x: 920, y: 160, w: 260, h: 138, k: 'store', t: 'Report', s: 'a line per file, failures in full, slowest files, timings saved for the next run (longest first)' },
      ],
      arrows: [
        { from: [260, 68], to: [300, 68] }, { from: [260, 164], to: [300, 164] }, { from: [260, 260], to: [300, 260] },
        { from: [880, 84], to: [920, 84] }, { from: [880, 230], to: [920, 230] },
      ],
    }),
};
