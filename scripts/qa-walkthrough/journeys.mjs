// NAT-QA2: the founder's walkthrough of Kriya One Native, as data.
//
// Each journey is ONE checkpoint: a few declarative steps that bring the app to a screen the founder would stop and
// look at, then (by run.mjs) one 1280×800 screenshot plus deterministic telemetry. Journeys run in manifest order
// inside their "world" (a freshly booted, isolated Kriya Native server), once per theme in `themes`.
//
// Worlds:
//   signedin  — mock Claude 2.1.345 with credentials (auto-detected provider), full walk: setup → chat → settings.
//   signedout — mock Claude without credentials, whose `claude auth login` prints a real-looking https OAuth URL.
//
// Step ops (executed by run.mjs `runStep`):
//   goto {path}                 navigate (relative to the server)          waitFor {sel, state?, timeout?}
//   click {sel}                 click                                       fill {sel, value}  ($PASSWORD expands)
//   type {sel, text}            type key by key                             press {key}
//   sleep {ms}                  settle                                      waitUrl {path}
//   waitText {text}             body text contains                          viewport {width, height}
//   mode {to: express|advanced} Settings mode switch                        route {url, fixture} / unroute {url}
//   action {name}               a named composite in run.mjs ACTIONS (spokenTurn, topbarAudit, ...)
//   assert {...}                see ASSERTS in run.mjs (osSpy, maxNavigations, noStatus, interactive, visible,
//                               count, text, noPopup, chatSay, settingsMode)
// `after`: steps run once the screenshot is taken (clean-up so the next journey starts from a known place).

export const PASSWORD = 'qa2-founder-walkthrough-pw';
export const THEMES = ['light', 'dark'];
export const VIEWPORT = { width: 1280, height: 800 };
export const WORLDS = ['signedin', 'signedout'];

const settings = (hash) => [{ do: 'goto', path: `/setup${hash}` }, { do: 'waitFor', sel: '#app > [data-setting]' }, { do: 'sleep', ms: 350 }];

/** @type {Array<import('./run.mjs').Journey>} */
export const JOURNEYS = [
  // ------------------------------------------------------------------ first run: password (before any password)
  {
    id: 'setup-password',
    area: 'Setup',
    title: 'Password Hero: create a password (first screen)',
    intent: 'First screen a new user sees (NAT-UX4 Password Hero): a command-desk picture, "Ready to command your AI team?", four pills (Voice-first, Multi-model, Multi-tab canvas, 100% private on this computer), and a calm "Create a password" card with two password fields, live checks ("At least 8 characters", "Passwords match", a strength meter) and Continue. No setup code field on this computer.',
    world: 'signedin',
    steps: [
      { do: 'goto', path: '/setup' },
      { do: 'waitFor', sel: '[data-native-setup="password"]' },
      { do: 'assert', kind: 'count', sel: 'input[name="code"]', eq: 0, why: 'local first run must not ask for a setup code' },
      { do: 'assert', kind: 'visible', sel: '[data-native-setup="password"] [data-pw-hero]', why: 'NAT-UX4 Password Hero' },
      { do: 'assert', kind: 'text', text: 'Ready to command your AI team?' },
      { do: 'assert', kind: 'count', sel: '[data-pw-check]', eq: 2, why: 'the live password checks' },
    ],
  },
  {
    id: 'setup-password-dark-toggle',
    area: 'Setup',
    title: '◐ theme flip BEFORE a password exists (e09fbce regression)',
    intent: 'After pressing the ◐ header button on the password screen the page flips theme in place: no reload loop, no 401s, the password inputs stay usable.',
    world: 'signedin',
    themes: ['light'],
    steps: [
      { do: 'waitFor', sel: '[data-native-setup="password"]' },
      { do: 'click', sel: '#theme' },
      { do: 'sleep', ms: 2500 },
      { do: 'assert', kind: 'maxNavigations', max: 0, why: 'a theme flip must not navigate (the /setup ↔ /login loop)' },
      { do: 'assert', kind: 'noStatus', status: 401, why: 'no POST /api/one/appearance before a password' },
      { do: 'assert', kind: 'interactive', sel: 'input[name="password"]', why: 'password input must stay typeable' },
      { do: 'assert', kind: 'themeFlipped', why: 'the ◐ press actually changed the theme' },
    ],
    after: [{ do: 'click', sel: '#theme' }, { do: 'sleep', ms: 400 }],
  },
  // ------------------------------------------------------------------ AI provider detection
  {
    id: 'setup-providers-detected',
    area: 'Setup',
    title: 'Provider auto-detected after password',
    intent: '"You’re all set": Claude found signed in on this computer and enabled automatically, one obvious "Start using Kriya" button, a quiet "Use a different AI provider" disclosure.',
    world: 'signedin',
    steps: [
      { do: 'fill', sel: 'input[name="password"]', value: '$PASSWORD' },
      { do: 'fill', sel: 'input[name="password2"]', value: '$PASSWORD' },
      { do: 'click', sel: 'button[type="submit"]' },
      { do: 'waitFor', sel: '[data-native-detected]' },
      { do: 'assert', kind: 'visible', sel: '[data-detected-provider="claude"]', why: 'mock Claude 2.1.345 is signed in' },
      { do: 'assert', kind: 'noStatus', status: 401 },
    ],
  },
  {
    id: 'setup-providers-signedout',
    area: 'Setup',
    title: 'Signed out: "Open Claude sign-in" goes to the real browser (OS-Spy)',
    intent: 'No AI signed in: "Connect your AI provider" with Claude and Antigravity cards. After "Sign in with Claude" a numbered 2-step flow with an "Open Claude sign-in" button and a code box.',
    world: 'signedout',
    steps: [
      { do: 'goto', path: '/setup' },
      { do: 'waitFor', sel: '[data-native-setup="password"]' },
      { do: 'fill', sel: 'input[name="password"]', value: '$PASSWORD' },
      { do: 'fill', sel: 'input[name="password2"]', value: '$PASSWORD' },
      { do: 'click', sel: 'button[type="submit"]' },
      { do: 'waitFor', sel: '[data-native-providers]' },
      { do: 'click', sel: '[data-act="native-signin-claude"]' },
      { do: 'waitFor', sel: '[data-provider="claude"] a[href^="https://"]', timeout: 20000 },
      { do: 'sleep', ms: 300 },
    ],
    shotThen: [
      { do: 'click', sel: '[data-provider="claude"] a[href^="https://"]' },
      { do: 'assert', kind: 'osSpy', op: 'openExternal', match: '^https://claude\\.ai/oauth/authorize', within: 6000, why: 'the OAuth URL must reach the OS browser launcher' },
      { do: 'assert', kind: 'noPopup', why: 'no isolated in-app popup window/tab' },
    ],
  },
  {
    id: 'os-bridge-open-external',
    area: 'OS bridge',
    title: 'OS bridge: POST /api/one/open-external reaches the OS browser launcher; hostile URL refused',
    intent: 'Same screen as before (the provider step). Behind it: an allow-listed claude.ai OAuth URL is handed to the OS default-browser launcher, a non-allow-listed host is refused with 400 and never launched.',
    world: 'signedout',
    allowHttp: [{ status: 400, url: '/api/one/open-external' }],
    steps: [
      { do: 'action', name: 'openExternalProbe' },
      { do: 'assert', kind: 'osSpy', op: 'openExternal', match: '^https://claude\\.ai/oauth/authorize', within: 6000, why: 'the allowed URL must reach the OS launcher' },
      { do: 'assert', kind: 'noPopup' },
    ],
  },
  // ------------------------------------------------------------------ voice setup checklist
  {
    id: 'setup-voice-checklist',
    area: 'Setup',
    title: 'Post-sign-in "Setting things up…" voice checklist beside the 6-slide tour (preview)',
    intent: 'A 3-row checklist (check computer → download voice → test readiness) with a progress bar and a quiet "Skip for now" link, beside "// WHILE YOU WAIT What Kriya excels at": the 6-slide tour (NAT-UX4) with Prev / Next and dots. Reads like a calm progress screen, not an error.',
    world: 'signedin',
    steps: [
      { do: 'goto', path: '/setup?step=finishing&preview=1' },
      { do: 'waitFor', sel: '[data-native-finishing]' },
      { do: 'assert', kind: 'count', sel: '.ns-step-row', eq: 3 },
      { do: 'waitFor', sel: '[data-native-setup="finishing"] section[data-tour]' },
      { do: 'assert', kind: 'count', sel: 'section[data-tour] .kt-slide', eq: 6, why: 'NAT-UX4 6-slide tour' },
      { do: 'action', name: 'voiceBootstrapLive' },
    ],
  },
  // ------------------------------------------------------------------ chat
  {
    id: 'setup-ready-cta',
    area: 'Setup',
    title: 'Voice ready: "Ready to experience the future →" (no jump to Chat mid-read)',
    intent: 'After "Start using Kriya" voice setup finishes: all 3 checklist rows done, the tour still beside it, and one clear "Ready to experience the future →" button. The page stays on setup until it is clicked.',
    world: 'signedin',
    steps: [
      { do: 'goto', path: '/setup' },
      { do: 'waitFor', sel: '[data-act="native-finish"]' },
      { do: 'route', url: '**/api/one/voice/native/status', fixture: 'voice-ready' },
      { do: 'click', sel: '[data-act="native-finish"]' },
      { do: 'waitFor', sel: '[data-act="native-enter-chat"]' },
      { do: 'assert', kind: 'text', text: 'Ready to experience the future →' },
      { do: 'sleep', ms: 1500 },
      { do: 'assert', kind: 'maxNavigations', max: 1, why: 'only the goto /setup: no jump to Chat before the click' },
    ],
  },
  {
    id: 'chat-empty',
    area: 'Chat',
    title: 'Ready → the Opening Command Desk (empty chat)',
    intent: 'After "Ready to experience the future →" the user lands on the opening canvas as a command desk: "// YOUR AI COMMAND DESK", four starter prompts, a "What Kriya excels at" tour card, the message box, mic, and a clean header.',
    world: 'signedin',
    steps: [
      { do: 'waitFor', sel: '[data-act="native-enter-chat"]' },
      { do: 'click', sel: '[data-act="native-enter-chat"]' },
      { do: 'waitUrl', path: '/welcome', timeout: 20000 },
      { do: 'click', sel: '[data-pick="classic"]' },
      { do: 'waitUrl', path: '/', timeout: 20000 },
      { do: 'unroute', url: '**/api/one/voice/native/status' },
      { do: 'waitFor', sel: '#input' },
      { do: 'waitFor', sel: '[data-empty-desk]' },
      { do: 'assert', kind: 'count', sel: '[data-empty-desk] [data-starter]', eq: 4, why: 'NAT-UX4 command desk starters' },
      { do: 'assert', kind: 'visible', sel: '[data-act="open-tour"]' },
      { do: 'sleep', ms: 800 },
    ],
  },
  {
    id: 'chat-excels-dialog',
    area: 'Chat',
    title: '"What Kriya excels at" dialog (6-slide tour)',
    intent: 'The "What Kriya excels at" dialog over the command desk: a title, "Six things Kriya does that a plain chat app can’t.", one slide with its picture, Prev / Next, six dots and a close button. Readable in both themes.',
    world: 'signedin',
    steps: [
      { do: 'waitFor', sel: '[data-act="open-tour"]' },
      { do: 'click', sel: '[data-act="open-tour"]' },
      { do: 'waitFor', sel: 'dialog[data-tour-dialog][open] section[data-tour]' },
      { do: 'assert', kind: 'count', sel: 'dialog[data-tour-dialog] .kt-slide', eq: 6 },
      { do: 'assert', kind: 'text', text: 'What Kriya excels at' },
      { do: 'sleep', ms: 500 },
    ],
    after: [{ do: 'press', key: 'Escape' }, { do: 'waitFor', sel: 'dialog[data-tour-dialog]', state: 'detached' }],
  },
  {
    id: 'chat-topbar-audit',
    area: 'Chat',
    title: 'Chat header: one engine/model control, no duplicates',
    intent: 'The header shows exactly one engine/model chip (no duplicate model or engine dropdowns), all controls aligned and labelled.',
    world: 'signedin',
    steps: [{ do: 'waitFor', sel: '#input' }, { do: 'action', name: 'topbarAudit' }],
  },
  {
    id: 'chat-spoken-turn',
    area: 'Chat',
    title: 'Spoken turn → SAY: reply with spoken-reply badge',
    intent: 'A spoken question ("[you (spoken)]") and the assistant reply marked "spoken reply" with a play-again control; reply text readable.',
    world: 'signedin',
    steps: [{ do: 'action', name: 'spokenTurn' }],
  },
  {
    id: 'devterm',
    area: 'Chat',
    title: 'Developer Terminal (⋯ → Terminal → Open)',
    intent: 'The native terminal opens inside Kriya after a clear warning, shows "Connected", and has an obvious End button.',
    world: 'signedin',
    steps: [{ do: 'goto', path: '/' }, { do: 'waitFor', sel: '#input' }, { do: 'action', name: 'devtermOpen' }],
    after: [{ do: 'click', sel: '[data-devterm="end"]', optional: true }, { do: 'sleep', ms: 300 }],
  },
  // ------------------------------------------------------------------ Express Settings
  {
    id: 'express-glance', area: 'Express Settings', title: 'Express · At a glance', world: 'signedin',
    intent: 'Settings home in Express: plain-English tiles, a search box, the At a glance health summary. No jargon.',
    steps: [...settings('#settings'), { do: 'assert', kind: 'settingsMode', mode: 'express' }],
  },
  {
    id: 'express-signins', area: 'Express Settings', title: 'Express · Sign-ins', world: 'signedin',
    intent: 'AI accounts: Claude shown as signed in, other providers offered with one clear button each.',
    steps: settings('#settings/signins/accounts'),
  },
  {
    id: 'express-voice', area: 'Express Settings', title: 'Express · Voice', world: 'signedin',
    intent: 'Voice on/off, language and a test button in plain words; no engine/ONNX jargon in Express.',
    steps: settings('#settings/voice/basics'),
  },
  {
    id: 'express-instructions', area: 'Express Settings', title: 'Express · How it should work (INSTRUCTIONS.md)', world: 'signedin',
    intent: 'An editor for standing instructions with a clear Save; explains what it does in one line.',
    steps: settings('#settings/assistant/instructions'),
  },
  {
    id: 'express-search', area: 'Express Settings', title: 'Express · Search "voice"', world: 'signedin',
    intent: 'Typing "voice" filters to matching settings: an "In Express" group and a "More in Advanced" group.',
    steps: [...settings('#settings'), { do: 'type', sel: 'input[name="settings-search"]', text: 'voice' }, { do: 'sleep', ms: 500 }, { do: 'assert', kind: 'visible', sel: '[data-hit]' }],
    after: [{ do: 'fill', sel: 'input[name="settings-search"]', value: '' }],
  },
  // ------------------------------------------------------------------ Advanced Settings
  {
    id: 'advanced-engines', area: 'Advanced Settings', title: 'Advanced · AI engines', world: 'signedin',
    intent: 'Signed-in engines list with Claude as the main engine, model and effort controls, and usage — each control once.',
    steps: [...settings('#settings'), { do: 'mode', to: 'advanced' }, ...settings('#settings/engines/engines'), { do: 'assert', kind: 'settingsMode', mode: 'advanced' }],
  },
  { id: 'advanced-signins-ai', area: 'Advanced Settings', title: 'Advanced · Sign-ins · AI accounts', world: 'signedin', intent: 'Every AI account with its sign-in state and one action each.', steps: settings('#settings/signins/accounts') },
  { id: 'advanced-signins-chatapps', area: 'Advanced Settings', title: 'Advanced · Sign-ins · Chat apps (Telegram)', world: 'signedin', intent: 'Telegram pairing explained step by step; token field masked.', steps: settings('#settings/signins/telegram') },
  { id: 'advanced-signins-github', area: 'Advanced Settings', title: 'Advanced · Sign-ins · Developer accounts (GitHub)', world: 'signedin', intent: 'GitHub sign-in with a device-code flow, current state obvious.', steps: settings('#settings/signins/github') },
  { id: 'advanced-signins-gcloud', area: 'Advanced Settings', title: 'Advanced · Sign-ins · Google Cloud / Firebase', world: 'signedin', intent: 'Firebase / Google Cloud sign-in and project state, plain wording.', steps: settings('#settings/signins/firebase') },
  { id: 'advanced-look', area: 'Advanced Settings', title: 'Advanced · Look', world: 'signedin', intent: 'Theme choices (match computer, light, dark, extra clear) as clear swatches, current one marked.', steps: settings('#settings/look/theme') },
  { id: 'advanced-voice-map', area: 'Advanced Settings', title: 'Advanced · Voice map (How voice runs here)', world: 'signedin', intent: 'A diagram of where speech runs on this computer; states readable, no overlapping labels.', steps: settings('#settings/voice/how') },
  { id: 'advanced-computers-map', area: 'Advanced Settings', title: 'Advanced · Computers map', world: 'signedin', intent: 'Map of this computer and helpers; online/offline clear; no empty broken boxes.', steps: settings('#settings/computers/map') },
  { id: 'advanced-safety-shield', area: 'Advanced Settings', title: 'Advanced · Safety Shield', world: 'signedin', intent: 'Overview of protections with on/off states; Native mode copy must not mention Docker/containers.', steps: settings('#settings/shield/overview') },
  {
    id: 'advanced-files-shares', area: 'Advanced Settings', title: 'Advanced · Files & publishing · Shared Folder picker (OS-Spy)', world: 'signedin',
    intent: 'Shared folders with a primary "Choose folder…" button that opens the native OS picker; after picking, the folder appears in the list.',
    steps: [...settings('#settings/files/shares'), { do: 'click', sel: '[data-act="share-pick"]' }, { do: 'assert', kind: 'osSpy', op: 'pickFolder', within: 6000, why: '"Choose folder…" must open the native OS folder picker' }, { do: 'sleep', ms: 800 }],
  },
  {
    id: 'advanced-system-diagnostics', area: 'Advanced Settings', title: 'Advanced · System & diagnostics (Backend console + Restart)', world: 'signedin',
    intent: 'The backend console/log viewer readable, and a clearly separated "Restart Kriya" button (not pressed by QA).',
    steps: [...settings('#settings/system/diagnostics'), { do: 'assert', kind: 'visible', sel: '[data-act="restart-kriya"]' }, { do: 'assert', kind: 'visible', sel: '[data-setting="logs"]' }],
  },
  // ------------------------------------------------------------------ narrow / mobile
  {
    id: 'mobile-chat', area: 'Mobile', title: 'Narrow 390×844 · Chat', world: 'signedin', viewport: { width: 390, height: 844 },
    intent: 'Phone-width chat: nothing cut off, no horizontal scroll, header controls reachable.',
    steps: [{ do: 'goto', path: '/' }, { do: 'waitFor', sel: '#input' }, { do: 'sleep', ms: 500 }],
  },
  {
    id: 'mobile-settings', area: 'Mobile', title: 'Narrow 390×844 · Settings', world: 'signedin', viewport: { width: 390, height: 844 },
    intent: 'Phone-width Settings: tiles stack, search full width, no horizontal scroll.',
    steps: settings('#settings'),
  },
];

/** The checkpoint key: one screenshot per journey per theme. */
export const keyOf = (id, theme) => `${id}--${theme}`;

/** Journeys for a world and theme, in manifest order (optionally filtered by id substring / regex). */
export function plan({ themes = THEMES, filter = '' } = {}) {
  const re = filter ? new RegExp(filter) : null;
  const out = [];
  for (const theme of themes) {
    for (const world of WORLDS) {
      const js = JOURNEYS.filter((j) => j.world === world && (j.themes ?? THEMES).includes(theme) && (!re || re.test(j.id)));
      if (js.length) out.push({ world, theme, journeys: js });
    }
  }
  return out;
}

/** Manifest integrity: unique ids, known worlds/themes/ops, every journey has intent + steps. Returns problems[]. */
export function validateManifest(journeys = JOURNEYS) {
  const OPS = new Set(['goto', 'waitFor', 'click', 'fill', 'type', 'press', 'sleep', 'waitUrl', 'waitText', 'viewport', 'mode', 'route', 'unroute', 'action', 'assert']);
  const problems = [];
  const seen = new Set();
  for (const j of journeys) {
    if (!j.id || !/^[a-z0-9-]+$/.test(j.id)) problems.push(`bad id: ${j.id}`);
    if (seen.has(j.id)) problems.push(`duplicate id: ${j.id}`);
    seen.add(j.id);
    if (!WORLDS.includes(j.world)) problems.push(`${j.id}: unknown world ${j.world}`);
    for (const t of j.themes ?? []) if (!THEMES.includes(t)) problems.push(`${j.id}: unknown theme ${t}`);
    if (!j.title || !j.intent || !j.area) problems.push(`${j.id}: needs title, area and intent (the jury reads intent)`);
    if (!Array.isArray(j.steps) || !j.steps.length) problems.push(`${j.id}: no steps`);
    for (const s of [...(j.steps ?? []), ...(j.shotThen ?? []), ...(j.after ?? [])]) if (!OPS.has(s.do)) problems.push(`${j.id}: unknown op ${s.do}`);
  }
  return problems;
}
