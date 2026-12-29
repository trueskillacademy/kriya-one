// The panel's shared store S (what the server sent, plus this tab's own view and voice state) and the small
// questions several features ask of it. Features change S and call invalidate() (render.js). Imports nothing.

export const S = {
  chat: [],
  master: null,
  canvas: { items: [], focus: null },
  workers: [],
  hostWorkers: { note: null, workers: [], approvals: [] }, // this agent's host workers, through the launchpad
  approvals: null, // the server's pending approvals (Map id → approval; web/pendingapprovals.js), null until loaded
  watchdog: null, // the watchdog's settings, watches and log of checks (GET /api/watchdog)
  publish: { provider: null, apps: [], itemApps: {}, stacks: [], quotas: null, blazeWarning: '' }, // PUB1: per-app publish records & item bindings
  tools: [],
  config: {},
  brand: null, // GET /api/brand: name, logo URLs, suggestions
  view: null, // null = canvas item (focus), or 'workers' | 'tools' | 'memory' | 'console' (Agent console) | 'devterm' (Terminal)
  selectedWorker: null,
  memoryPath: null,
  memoryChange: null, // MEM2: the change shown in Memory → Changes
  attachments: [], // the composer's files, see addFiles
  queued: false, // Send was pressed while files were still uploading
  note: null,
  loaded: false,
  // Set when this tab sent something by voice: replies are then spoken, until the next typed message.
  voiceTurn: false,
  askedAt: 0, // when this tab last asked the assistant something, said or typed, until that is done (web/app/wake.js)
  updates: [], // background updates nobody has played or dismissed yet (GET /api/voice/updates)
  // Spoken replies (the speaker button, voice-ui.js): on unless turned off in this browser. desk.pause turns them
  // off until desk.resume, and nothing plays by itself meanwhile.
  speakOn: true,
  deskPaused: false,
  // Voice-only mode (voice-only.js, 0.4.11 MV2): one big button over the panel; replies are spoken there even with the
  // speaker button off (not while the desk paused the voice).
  voiceOnly: false,
};
try {
  S.speakOn = localStorage.getItem('upa.speak') !== '0';
} catch {}

/** Review mode (review-mode.js): the setting every panel of this agent shares, as the canvas event brought it. */
export const reviewOn = () => !!S.canvas.review?.on;

const isActive = (w) => ['starting', 'working', 'idle'].includes(w.status);
// Running workers, host workers included (they also count in activeHostWorkers).
export const activeHostWorkers = () => S.hostWorkers.workers.filter(isActive).length;
export const activeWorkers = () => S.workers.filter(isActive).length + activeHostWorkers();
// Where a host worker runs, for the chip's tooltip: its joined machine's name (Kriya Host), else "the host" ('master').
const placeOf = (w) => (w.machine && w.machine !== 'master' ? w.machineLabel || w.machine : 'the host');
export const workersTitle = () => {
  const here = S.workers.filter(isActive).length;
  const per = new Map();
  for (const w of S.hostWorkers.workers.filter(isActive)) per.set(placeOf(w), (per.get(placeOf(w)) ?? 0) + 1);
  return `Workers running: ${here} in this agent${[...per].map(([at, n]) => `, ${n} on ${at}`).join('')}`;
};

/** The canvas item on screen (none while a view is open). */
export const focusedItem = () => (S.view ? null : (S.canvas.items.find((i) => i.id === S.canvas.focus) ?? S.canvas.items.at(-1) ?? null));
