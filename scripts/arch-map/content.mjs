// The words of the architecture map (scripts/arch-map.mjs): the server's subsystems file by file (server/hosts/ ones
// as hosts/<file>), the web UI's groups, the tools, Kriya Host, the tests. A file added to server/ or server/hosts/, or
// a tool added to tools/, that is not listed here fails the generator, so the map can't silently go stale.

export const SERVER_GROUPS = [
  { id: 'core', name: 'Core', kind: 'store', what: 'Start-up, settings, storage, events and the front door. Everything else stands on these.', files: {
    'main.ts': 'start-up order', 'config.ts': 'settings from the environment; the data home’s paths', 'store.ts': 'state.json + chat.jsonl, written atomically', 'jobs.ts': 'the jobs process: heavy work off the main thread, with deadlines, restarts and a heartbeat', 'jobsworker.ts': 'that process: the file-search and memory indexes, the tool guard’s VACUUM', 'lag.ts': 'the event-loop lag in /healthz and Settings; background work pauses when it is high', 'bus.ts': 'events inside the server, relayed to browsers as SSE',
    'http.ts': 'every URL: pages, REST, SSE, canvas, tool apps, files', 'files.ts': 'uploads and which files a browser may load', 'shareddirs.ts': 'the shared folders the server writes into (Outputs, Inbox): made, or opened, group-writable', 'filelinks.ts': 'signed download links', 'brand.ts': 'brand packs, the HTML pages’ placeholders',
    'svgsafe.ts': 'cleans uploaded SVG logos', 'pngbadge.ts': 'draws the accent dot on app icons', 'about.ts': 'Settings → About', 'help.ts': 'the in-app help', 'relogin.ts': 'the “signed out” notice', 'loginlimit.ts': 'slows password guessing at sign-in' } },
  { id: 'sessions', name: 'Sessions', kind: 'eng', what: 'One AI command-line tool running in a tmux terminal: start it, paste a prompt, watch it, know when it is done.', files: {
    'session.ts': 'a Claude Code session: start/resume, runTurn, interrupt', 'tmux.ts': 'new session, paste + Enter, capture the screen', 'screen.ts': 'reads the screen text: idle, working, needs attention', 'transcript.ts': 'follows the session’s transcript file for tool calls and text',
    'apiretry.ts': '“continue” after a provider error', 'limits.ts': 'waits for the plan’s usage window to reset', 'usage.ts': 'usage numbers from the status line' } },
  { id: 'engines', name: 'Engines', kind: 'eng', what: 'The same session idea for each AI CLI: Claude Code, Codex, Antigravity (agy) or a local model.', files: {
    'harness.ts': 'picks the engine for a session', 'claudecode.ts': 'the pinned Claude Code version', 'local.ts': 'Claude Code pointed at your own model server', 'localproto.ts': 'that server’s API details',
    'codex.ts': 'Codex: one `codex exec` per turn', 'codexproto.ts': 'its config and event format', 'agy.ts': 'Antigravity: one `agy --print` per turn', 'agyproto.ts': 'its config and event format',
    'opencode.ts': 'OpenCode: one headless `opencode run` per turn', 'opencodeproto.ts': 'its config and event format', 'ossengines.ts': 'open-source engines: harness × your model endpoint',
    'osssession.ts': 'Pi and Qwen Code: one headless run per turn', 'piproto.ts': 'Pi’s config and event format', 'qwenproto.ts': 'Qwen Code’s config and event format',
    'instructions.ts': 'a worker’s standing rules, per engine', 'engineconf.ts': 'the engines’ config folders kept sticky, so an engine can’t add MCP servers to the config Kriya writes', 'engineregistry.ts': 'Kriya One: which engines are installed, signed in, their quota', 'enginelogin.ts': 'sign-in flows for each engine', 'claudelogin.ts': '`claude auth login` driven for you', 'engineinstall.ts': 'installs Claude Code and agy on first use, at the tested version', 'harnesspins.ts': 'the harness versions Install puts on a joined machine', 'engineresolve.ts': 'an engine name to its harness and model endpoint, for host workers' } },
  { id: 'master', name: 'Master and inbox', kind: 'srv', what: 'The main assistant: everything meant for it waits in an inbox, and it handles the inbox one turn at a time.', files: {
    'master.ts': 'the loop: drain the inbox → one turn → reply', 'promptsetup.ts': 'only the instructions this setup needs', 'setupevents.ts': 'a setup change rewrites them and tells the session', 'inbox.ts': 'the queue; who sent what (you, a worker, an approval)', 'stubmaster.ts': 'a canned master for tests', 'compact.ts': 'compacting a long conversation',
    'autocompact.ts': 'doing that automatically, carrying context over', 'modelswitch.ts': 'switching model mid-conversation', 'delegateguard.ts': 'nudges the master to delegate long jobs', 'watchdog.ts': 'periodic check-ins on running work', 'skills.ts': 'skills (SKILL.md): how recurring jobs are done', 'memsearch.ts': 'searching memory and past chats (memory_search), the chat archive', 'memsearchdocs.ts': 'the memory index’s chat documents, read from where the last read stopped (jobs process)', 'memlog.ts': 'the memory change log and undo' } },
  { id: 'agentapi', name: 'Agent API and workers', kind: 'srv', what: 'What an agent can ask the server to do (“verbs”), and the helpers the master starts.', files: {
    'verbs.ts': 'the table of verbs: input shape, who may call it', 'mcp.ts': 'the verbs as an MCP server for the sessions', 'workers.ts': 'spawn, brief, follow, nudge, finish', 'workertranscript.ts': 'a worker’s session read for the master and the panel, step by step, secrets redacted', 'workertimeline.ts': '“how it was done”: a worker’s session summed up as a timeline of steps, without a model', 'enginesteps.ts': 'every engine’s own steps (Codex, Antigravity, OpenCode, Pi, Qwen Code) kept turn by turn and read as a Claude Code session, for the Transcript and “how it was done”', 'learnings.ts': 'what workers learned: kept centrally, guarded, searched by the master, put into similar workers’ briefs', 'hostworkers.ts': 'workers that run on a joined machine', 'taskline.ts': 'a worker’s task in one line, secrets redacted, for the Fleet map', 'hostworkertimeline.ts': 'the Transcript and “how it was done” for host workers: their session fetched from the machine, redacted and summed up the same way' } },
  { id: 'canvas', name: 'Canvas and approvals', kind: 'srv', what: 'The right-hand pane: pages the assistant shows, their versions, and your yes/no.', files: {
    'canvas.ts': 'items, versions, shared state, approvals', 'canvasorigin.ts': 'canvas pages get their own origin (port + 100) and tokens', 'canvasprune.ts': 'keeps the newest versions', 'canvascheck.ts': 'canvas_check: the assistant sees an item as you do (text, errors, screenshots, the app’s log)', 'approvalsupersede.ts': 'which older approvals a new one replaces',
    'apps.ts': 'starts a page’s backend (start.sh) and proxies it', 'review.ts': 'Point & say: screenshots with your pins', 'csp.ts': 'what canvas content may load', 'framecheck.ts': 'can this URL be shown in a frame?', 'panelauth.ts': 'only the panel itself may decide approvals', 'deletes.ts': 'canvas_delete and files_delete: only with an approval, only inside the workspace, into Recently deleted for 7 days' } },
  { id: 'tools', name: 'Tools', kind: 'srv', what: 'Plug-ins: an MCP server the agent calls plus an app the canvas shows.', files: {
    'tools.ts': 'finds tools, hands their MCP servers and secrets to sessions', 'toolguard.ts': 'each tool in git; snapshot, start-up check, revert on failure',
    'vscode.ts': 'VS Code (code-server) on the canvas: started on demand, proxied, code_open / code_diff / code_run / code_state', 'vscodecmds.ts': 'which VS Code commands code_run may send (a denylist; terminal typing only when allowed)', 'devterm.ts': '⋯ → Terminal: the owner’s shell in the container without the command jail (owner’s panel only, audited, idle timeout)' } },
  { id: 'voice', name: 'Voice', kind: 'srv', what: 'Speech in and out: for the panel, the phone app and hands-free use.', files: {
    'voice.ts': 'transcribe, speak, split a reply into what to say', 'voicesession.ts': 'the phone’s live voice session over a WebSocket', 'ws.ts': 'a minimal WebSocket server', 'services.ts': 'which speech / model services are configured',
    'vocab.ts': 'your vocabulary: names it should get right', 'vocabfix.ts': 'corrects transcripts with it', 'dictate.ts': 'secure dictation into a page', 'dictategrammar.ts': 'its spoken commands', 'audiorender.ts': 'rendering audio files',
    'voicemodels.ts': 'model weights for speech in the browser', 'voicefocus.ts': 'only the agent in focus speaks', 'shortcuts.ts': 'the panel’s keyboard shortcuts, kept for every browser', 'unheard.ts': 'replies held until you can hear them', 'updates.ts': 'background updates to read out', 'takes.ts': 'each spoken take delivered once',
    'devices.ts': 'phone device tokens', 'voicewarn.ts': 'the title bar’s voice warning', 'asrclient.ts': 'speech-to-text over Kriya’s or the OpenAI-compatible protocol', 'voiceruntime.ts': 'Kokoro’s pronunciation runtime, fetched once at run time' } },
  { id: 'security', name: 'Security and the guard', kind: 'srv', what: 'Keeps secrets out of sessions and stops text from the web steering the agent.', files: {
    'safeenv.ts': 'the only environment child processes get', 'guard.ts': 'the prompt-injection guard', 'jail.ts': 'the command jail: each session’s jail settings, the canary alert', 'jailboot.ts': 'the jail’s status at start (Settings badge, a notice when unavailable)', 'jaildeny.ts': 'the protected set and its reasons; a refused file said in plain words, in the chat', 'jailnet.ts': 'the hosts commands may reach: your saved services and the extra hosts', 'sessionports.ts': 'each session its own block of localhost ports ($PORT) for its test servers', 'secretpass.ts': 'which secrets commands may use (Commands may use this)', 'guardverbs.ts': 'its verbs', 'untrusted.ts': 'wraps outside text as “untrusted”', 'digest.ts': 'summarises untrusted text with a tool-less model',
    'vault.ts': 'fills logins into pages without showing them to the agent', 'vaultweb.ts': 'HTTP auth and PDF unlock from the vault', 'otp.ts': 'one-time codes', 'totp.ts': 'authenticator codes', 'browserhandoff.ts': 'hands a CAPTCHA or login to you', 'browsersettings.ts': 'the web browser tool’s settings' } },
  { id: 'work', name: 'Work: board, playbooks, activity', kind: 'srv', what: 'The task board, playbooks and vocabulary, answered in this process; screen time and desktop incidents.', files: {
    'localwork.ts': 'the work services, in-process (onework.ts, onevault.ts)', 'apiutil.ts': 'JSON route helpers; this agent’s identity', 'board.ts': 'the task board’s verbs', 'playbooks.ts': 'site playbooks', 'activity.ts': 'screen time for break reminders',
    'activitylog.ts': 'its log', 'deskincident.ts': 'incident reports from a desktop' } },
  { id: 'mail', name: 'Mail', kind: 'srv', what: 'The Gmail tool’s server side.', files: { 'mailbox.ts': 'mailbox verbs and the panel’s view', 'imap.ts': 'a minimal IMAP client', 'smtp.ts': 'a minimal SMTP client' } },
  { id: 'automations', name: 'Automations', kind: 'srv', what: 'Things that run on a schedule or when something happens.', files: {
    'automations.ts': 'runs them; the panel’s view', 'automationverbs.ts': 'the verbs to create and change them', 'autotriggers.ts': 'polled triggers: files, board, a web page, email', 'cron.ts': 'schedules in cron or plain words' } },
  { id: 'devices', name: 'Phone, desktop, Kriya Host', kind: 'host', what: 'The server’s side of the devices it works with.', files: {
    'phonelink.ts': 'link a phone; its live view', 'phonerelay.ts': 'the phone’s WebSocket relay', 'phonesnap.ts': 'screenshots when the video has no picture', 'phoneaction.ts': 'actions on the phone', 'linkws.ts': 'a WebSocket server for the relay',
    'desk.ts': 'desktop actions through the panel', 'desktoplink.ts': 'desktop control through Kriya Host', 'oneclicker.ts': 'clicker buttons from Kriya Host', 'onedesktop.ts': 'pairing Kriya Desktop', 'onephones.ts': 'pairing phones by QR', 'telegram.ts': 'the Telegram channel: a paired chat, by long polling',
    'coach.ts': 'Meeting Coach: a Mac pairs by code, its WebSocket, a coach worker per session', 'coachworker.ts': 'the coach worker’s brief and its JSON nudges', 'coachpacks.ts': 'the coach’s context packs (one Markdown document each, with documents)', 'coachverbs.ts': 'the assistant’s coach_pack_* verbs: packs made in the chat',
    'onehostlink.ts': 'the registry of joined machines', 'onehosts.ts': 'runs the Kriya Host link (server/hosts/) in-process', 'onecomputer.ts': 'the Computer control switch per machine' } },
  { id: 'one', name: 'Kriya One', kind: 'ui', what: 'What makes the single-container product: first-run setup, every Settings card’s API, the service registry.', files: {
    'one.ts': 'setup, sign-in, and the /api/one/* routes', 'oneservices.ts': 'the services registry: probe, test, health loop', 'onefleet.ts': 'the Fleet map’s data: Kriya One, the joined machines and what each one serves (GET /api/one/fleet)', 'onemodels.ts': 'what local models are used for', 'onenetwork.ts': 'networking and reachability',
    'onesettingsreg.ts': 'settings the assistant may change', 'onesettingsverbs.ts': 'the verbs to change them (with approval)', 'oneskills.ts': 'skill switches', 'onecodetools.ts': 'Graphviz and gortex', 'onefilesearch.ts': 'search your files by meaning',
    'onehttps.ts': 'HTTPS for other devices', 'qr.ts': 'QR codes', 'appinstall.ts': 'install-as-app: asked once, reported by the app', 'onecli.ts': '`kriya-one services`, `voice`, `vocab`, `brand`, `join-code`: the work', 'onecli-run.ts': 'their socket for the CLI', 'oneinstall.ts': 'the disk soft cap', 'oneversion.ts': 'version and update check', 'onevault.ts': 'the vault, in-process', 'onework.ts': 'board, playbooks, vocabulary, in-process',
    'onehooks.ts': 'incoming webhooks', 'onereach-cli.ts': 'a CLI helper for the HTTPS script', 'onethismachine.ts': 'no setup code on this machine; other devices need it', 'ownfile.ts': 'is a .one file the server’s own (one rule, Mac file sharing too)',
    'githubaccount.ts': 'GitHub account sign-in (Settings → Accounts → GitHub): device flow, server-only tokens and credential helper',
    'publish.ts': 'Put it online (PUB1, per-app): encrypted server-side Firebase/GCP account sign-in, per-app app.json/manifest records, folder scanner, approval-gated Hosting/emulator deploy and rollback',
    'publishrules.ts': 'Put it online: 5-question New App Wizard stack mapping, T1–T5 tiers, Spark/Blaze cost notes, least-privilege IAM guide and Firestore security rules checker',
    'publishwizard.ts': 'Put it online: self-contained interactive 5-question New App Wizard rendered on the canvas',
    'publishfirebase.ts': 'Put it online: firebase login --no-localhost, Service Account JWT OAuth2, Hosting v1beta1 & Rules v1 APIs, Hosting emulator dry-run',
    'publishverbs.ts': 'Put it online: the assistant’s app_wizard, publish_guide, publish_plan, publish_preview, publish_deploy, publish_status and publish_rollback verbs' } },
  { id: 'hosts', name: 'Kriya Host link · server/hosts/', kind: 'host', what: 'Machines that join with one command and dial out to Kriya; the workers and task jobs it runs on them.', files: {
    'hosts/hostlink.ts': 'join codes, /host/join, each machine’s outgoing WebSocket, folder copies, Update Kriya Host', 'hosts/hostworkers.ts': 'host workers: start, turns, task jobs, /hw/mcp', 'hosts/enginehost.ts': 'Codex, Antigravity and OpenCode workers on a joined machine', 'hosts/opencodehost.ts': 'OpenCode there: its config on your model endpoint, its events', 'hosts/gortexhost.ts': 'the code graph (gortex) on joined machines: its install, the workers’ code-graph server, the job’s repo tracked, savings', 'hosts/guard.ts': 'the guard of each joined machine (files only): folders, the home, the key files, allow-all, “guard pending” for machines joined before it; what Kriya Host gets with a start; what it blocked',
    'hosts/codexhost.ts': 'Codex turns as host workers', 'hosts/agyhost.ts': 'Antigravity turns as host workers', 'hosts/machines.ts': 'the machines workers can run on, and their health', 'hosts/hostclicker.ts': 'a joined machine’s clicker buttons, cleaned',
    'hosts/heal.ts': 'the autoheal report a machine sends', 'hosts/tar.ts': 'folder copies as tar, no links, no escaping', 'hosts/registry.ts': 'this agent’s record for the subsystem', 'hosts/users.ts': 'the owner; the audit log',
    'hosts/usage.ts': 'the plan usage the master last reported', 'hosts/config.ts': 'the subsystem’s settings and state folder', 'hosts/bus.ts': 'its events', 'hosts/hostupdate.ts': 'Kriya Host updates itself: idle machines one at a time, the portal’s checksum, rollback on no rejoin' } },
];

/** The tools (tools/<name>/), in this order; one in tools/ that isn't here fails the generator. */
export const TOOLS = [
  ['web-browser', 'A persistent Chromium driven in plain words; vault fills, hand-offs to you, network capture'],
  ['web-devtools', 'Chrome DevTools for workers on a clean, jailed test browser (performance, console, network, Lighthouse)'],
  ['android-device', 'An Android phone or emulator with a live view, macros and quick actions'],
  ['desktop', 'Your Linux desktop, through Kriya Host'],
  ['gmail', 'Mail over IMAP/SMTP; sending needs your approval'],
  ['file-search', 'Finds your files by meaning (embeddings)'],
  ['file-downloader', 'A list of files to download from the canvas'],
  ['music-player', 'An audio player the assistant can control'],
  ['vscode', 'VS Code in the browser on the canvas; the assistant opens folders, files and diffs in it, and drives it (debugger, any command)'],
];

export const HOST_GROUPS = [
  ['The link', 'main.go, ws.go, caps.go, selfstats.go', 'Joins with a one-time code, then keeps one outgoing WebSocket open and answers calls.'],
  ['Jobs', 'ops.go, jobs.go, jobd.go, tarsync.go, proc_*.go, vt.go', 'A fixed list of operations: start a worker in tmux, copy a folder in or out, run a task script.'],
  ['Engines', 'engines.go, claudetoken.go', 'Detects which AI CLIs the machine has and whether they are signed in.'],
  ['Desktop control', 'desk*.go', 'Pointer, keys, windows, a browser over CDP: for the desktop tool.'],
  ['Phone bridge', 'phonebridge.go, pb_*.go, u2/', 'Drives an Android phone over adb + scrcpy for the android-device tool.'],
  ['Clicker', 'clicker*.go', 'Reads a presenter clicker’s buttons (Linux evdev, macOS IOKit, Windows Raw Input).'],
  ['Service', 'service.go, lpheal*.go, tsserve.go', 'Installs itself as a user service (systemd, a LaunchAgent, a logon task); restarts a server it watches when it hangs; serves HTTPS through Tailscale.'],
];

/** How the web UI's files are grouped, in order: [group, what it is, a test for a path under web/]. */
export const WEB_GROUPS = [
  ['kit/', 'The building blocks: button, chip, toggle, tabs, cards, form rows, dialog, toast…', (p) => p.startsWith('kit/')],
  ['app/', 'The panel (chat + canvas), one module per feature', (p) => p.startsWith('app/') || p === 'app.js' || p === 'index.html' || p === 'style.css'],
  ['one/', 'Kriya One: first-run setup and Settings, one module per card', (p) => p.startsWith('one/') || /^one[-.]/.test(p) || /^onechrome|^onevoice/.test(p)],
  ['voice', 'Speech: recording, playing, models in the browser, hands-free', (p) => /^(voice|browservoice|miclevel|cue|composermic|speakrule|audiorender|rec-worklet|dictate|wakelock)/.test(p)],
  ['devices', 'Clicker, gamepad, phone keys, desktop', (p) => /^(clicker|gamepad|padgate|phonekeys|desk|onscreen|pagescroll|browserscroll|canvaskeys)/.test(p)],
  ['canvas + review', 'The canvas frame, the page bridge, Point & say, approvals', (p) => /^(canvasframe|bridge|review|pendingapprovals|browserhandoff|chatcap)/.test(p)],
  ['help/', 'The in-app guide', (p) => p.startsWith('help/')],
  ['shell', 'Sign-in, PWA, icons, usage, small shared pieces', () => true],
];
