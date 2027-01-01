// SET2: Kriya One's Settings in two modes, Express (plain business words) and Advanced (every technical control),
// over one registry. This module is pure data and functions (no DOM, no imports): the sections and their
// subsections in each mode, the 36 card keys of the older Settings and where each lives now, the routes
// (#settings/<section>/<subsection>, and every older #settings/<category>/<card>), the search with its "More in
// Advanced" group, and where a mode switch lands. web/one/sections.js adds the cards' makers and hints;
// test/set2-settings-modes.test.ts runs it in node.

export const MODES = ['express', 'advanced'];

// ---------------------------------------------------------------- the cards (one registry, both modes)

/**
 * Every card: its title and the words the search finds it by. `express`: its plain title and words in Express.
 * `also`: what inside a card the search finds (a sub-setting) and the element (data-setting) a link scrolls to.
 */
export const CARDS = {
  glance: { title: 'At a glance', words: 'status overview home summary health attention' },
  brand: { title: 'Name and brand', words: 'assistant name business organisation org logo look', express: { title: 'Name & logo', words: 'assistant name business logo' } },
  instructions: { title: 'How it should work', words: 'instructions rules tone behaviour behavior standing orders always never instructions.md' },
  brain: { title: 'Its AI brain', words: 'ai brain claude chatgpt gemini google openai which ai main default' },
  startup: { title: 'What it reads at the start', words: 'start start-up startup context size tokens memory index limit archive instructions skills breakdown long' },
  engines: { title: 'Engines', words: 'engine engines default main model effort claude code codex openai chatgpt antigravity agy gemini google local model ollama sign in sign out usage quota left restart registry signed in account workers default delegate hand off nano banana machines stay free harness compact' },
  workers: { title: 'Helpers & what they learned', words: 'workers helpers learnings notes earlier workers brief inject tips gotchas same model harness memory' },
  'gortex-savings': { title: 'Code graph savings', words: 'gortex code graph savings tokens saved dollars cost repo repos machines engines' },
  view: { title: 'OS view or Classic', words: 'os view classic switch desktop old view new view open in default start full screen layout' },
  theme: { title: 'Look', words: 'theme appearance look colours colors light dark mode night high contrast accessibility readable system follow os extra clear' },
  services: { title: 'Add-on services', words: 'services asr tts speech-to-text text-to-speech embeddings image generation vision address host port health token add test default' },
  'local-models': { title: 'Your own models', words: 'local models llm ollama llama.cpp vllm litellm anthropic base url workers main agent local harness fetch models context open source own' },
  voicesimple: { title: 'Voice', words: 'voice talk speak listen on off hands-free language test sample silence before sending pause wait stop talking seconds' },
  voice: { title: 'Voice', words: 'speech microphone mic talk listen speak tts asr speech-to-text text-to-speech whisper moonshine parakeet fluid automatic recommended hands-free vad silence before sending pause wait seconds stop when i stop talking servers native background browser',
    also: [{ key: 'mic-level', title: 'Minimum mic level to start listening', words: 'background noise threshold level meter calibrate hands-free vad trigger sensitivity' }] },
  awake: { title: 'Keep screen awake', words: 'keep screen awake on wake lock sleep dark dim turns off lock phone battery saver always in use timeout' },
  dictation: { title: 'Dictation in any app', words: 'dictation dictate type paste any app keyboard shortcut hotkey global speech to text whisper accessibility' },
  voicemap: { title: 'How voice runs here', words: 'voice engine onnx runtime audio.cpp ep acceleration gpu cpu rss memory idle sleep install uninstall unload backend' },
  voicemodels: { title: 'Voice models', words: 'speech-to-text model text-to-speech model listening speaking asr tts voice language' },
  vocab: { title: 'Words to get right', words: 'vocabulary words recognise recognition names sounds like misheard spelling' },
  computersmap: { title: 'Your computers', words: 'computers map topology machines fleet online offline helpers busy' },
  machines: { title: 'Computers & helpers', words: 'machines kriya host computer pc gpu join code host workers ask before guard sandbox folders home key files allow everything unguarded harnesses install engines update remove companion beta apps desktop control accessibility agent-desktop' },
  https: { title: 'Open Kriya from other devices', words: 'other devices https phone another computer reach remote access only this computer tailscale certificate caddy domain cloudflare lets encrypt network lan trust',
    express: { title: 'Use Kriya on your phone', words: 'phone access mobile other devices turn on scan code' } },
  network: { title: 'Network', words: 'lan local network host machine ports firewall bridge host mode reach probe test ollama localhost disk cap space',
    also: [{ key: 'net-probe', title: 'Can Kriya reach…?', words: 'test connection ping port reachable' }, { key: 'disk', title: 'Disk soft cap', words: 'disk space full storage cap limit' }] },
  signins: { title: 'Sign-ins', words: 'sign in sign-in accounts claude chatgpt codex gemini google antigravity telegram firebase gmail outlook instagram connect' },
  telegram: { title: 'Telegram', words: 'telegram bot botfather chat message messenger pair token send files voice notes mobile chat apps' },
  apps: { title: 'Connected apps', words: 'connected apps app key keys sdk connect own program developer speech listen speak worker captions remove' },
  mail: { title: 'Email accounts', words: 'gmail email mail outlook hotmail microsoft 365 office exchange inbox account app password sign in connect',
    also: [{ key: 'connectors' }] }, // the card was "Email & social": its address still opens the email accounts (no title: the search leaves it out)
  social: { title: 'Social', words: 'instagram social post connect' },
  phone: { title: 'Kriya phone app', words: 'android kriya app pair qr code mobile notifications bridge agent mode phone' },
  desktop: { title: 'Kriya on this computer', words: 'desktop app install pwa pc computer window clicker presenter kriya host kriya desktop pair', express: { title: 'Add Kriya to your computer', words: 'install app computer window' } },
  'this-device': { title: 'This device', words: 'full screen fullscreen open start window kiosk f11 display screen space' },
  coach: { title: 'Meeting Coach', words: 'meeting coach open window tray therapist therapy session nudges suggest now mac macbook pair pairing code sessions note retention transcript de-identified revoke' },
  'coach-packs': { title: 'Meeting briefs', words: 'context pack packs meeting briefs techniques documents pdf markdown socratic questioning reflective listening grounding coach' },
  github: { title: 'GitHub', words: 'github git push gh pull request repository repositories repo sign in login device code link account token oauth app accounts developer' },
  firebase: { title: 'Firebase / Google Cloud', words: 'firebase google cloud gcp hosting firestore sign in login code link account service account publish accounts websites apps',
    express: { title: 'Publish websites & apps', words: 'publish website app google sign in' } },
  gcloud: { title: 'Google Cloud CLI', words: 'gcloud google cloud cli gcp sdk command line install version project account sign in login code link update remove cloud run' },
  password: { title: 'Your password', words: 'sign in change password login' },
  shield: { title: 'Safety Shield', words: 'safety shield protected protection fence folder access network approvals admin' },
  jail: { title: 'Command fence', words: 'jail sandbox landlock commands npm install security credentials canary network website internet fence' },
  secrets: { title: 'Keys for tools', words: 'secrets token api key gh_token environment env shell keys' },
  vault: { title: 'Saved website logins', words: 'vault logins passwords browser fill confidential details recent uses' },
  codes: { title: 'Login codes', words: 'one-time codes otp authenticator 2-step two-factor totp email sms verification link login codes' },
  automations: { title: 'Automations', words: 'webhooks webhook schedule every weekday run pause funnel public address' },
  board: { title: 'Task board', words: 'cards tasks to do kanban inbox doing review done' },
  skills: { title: 'Skills', words: 'skill skills workflows workflow learn learning remember how recurring job steps scripts SKILL.md autolearn' },
  codetools: { title: 'Code tools', words: 'gortex graphviz dot diagram knowledge graph code intelligence mcp symbols callers repo track tokens devtools chrome lighthouse performance trace lcp cls console network web app test browser' },
  filesearch: { title: 'Search my documents', words: 'file search semantic search files index embedding embeddinggemma gemma vector folders shared reindex pdf docx documents' },
  vscode: { title: 'VS Code', words: 'vscode code-server editor debugger terminal type keystrokes commands code_run assistant' },
  devterm: { title: 'Terminal', words: 'developer terminal shell console bash command line apt install sudo gh gcloud aws developer power user' },
  version: { title: 'Version and updates', words: 'version update updates upgrade check new release changelog update now apply rollback go back previous about', express: { title: 'Updates', words: 'update updates version up to date check' } },
  progtools: { title: 'Programming tools', words: 'programming tools node nodejs npm npx python python3 uv git portable mingit dugite xcode swift java compilers path install remove' },
  leftovers: { title: 'Disk', words: 'disk space free storage leftovers old workers job folders clean up cleanup delete trash' },
  logs: { title: 'Logs', words: 'logs console server log errors output debug diagnostics troubleshoot stdout stderr' },
  restart: { title: 'Restart Kriya', words: 'restart reboot start again stuck reload server' },
  shares: { title: 'Shared folders', words: 'shared folders share documents read-only ro rw add folder remove stop sharing', express: { title: 'Shared folders', words: 'shared folders documents open edit add remove' } },
  backup: { title: 'Backup', words: 'backup back up export restore download move another computer settings skills memory instructions' },
};

/**
 * SET1: the cards whose list has a page of its own (#settings/<section>/<subsection>/all): the card shows how many
 * there are and a button. `title`, `summary`: the page's; `words`: what the search finds the page by. Its maker is in PAGES
 * (web/one/sections.js).
 */
export const LISTS = {
  automations: { title: 'All automations', summary: 'What Kriya does by itself: when it runs next, how it went last time. To change one, ask Kriya in the chat.', words: 'schedule webhook manage' },
  secrets: { title: 'All keys for tools', summary: 'By name. The values are never shown again; to change one, save it again under the same name.', words: 'secrets tokens manage' },
  vault: { title: 'All saved logins', summary: 'What Kriya’s browser types into a website for you, and every time it did. Kriya itself never sees the values.', words: 'website sites recent uses manage' },
  vocab: { title: 'Vocabulary', summary: 'Names and words Kriya should get right when you speak, and what it hears instead.', words: 'words names import spelling misheard manage' },
  skills: { title: 'All skills', summary: 'How Kriya does the jobs that come back. Turn one off to leave it out; Open shows its steps to read or edit.', words: 'skill workflows manage' },
};

// ---------------------------------------------------------------- the older Settings: its 36 cards, by category

/** Every card key of the Settings before SET2 (#settings/<category>/<card>), by its category then. */
export const LEGACY = {
  assistant: ['brand', 'engines', 'workers', 'gortex-savings'],
  appearance: ['theme'],
  models: ['services', 'local-models'],
  voice: ['voice', 'vocab'],
  devices: ['machines', 'https', 'network', 'telegram', 'phone', 'desktop', 'this-device'],
  coach: ['coach', 'coach-packs'],
  accounts: ['github', 'firebase', 'engine-accounts'],
  security: ['password', 'jail', 'secrets', 'vault', 'codes'],
  work: ['automations', 'board', 'skills'],
  code: ['codetools', 'filesearch', 'vscode', 'devterm'],
  system: ['version', 'shares'],
  later: ['deferred'],
};
/** Cards merged into another or removed: their older key → the card that has them now (the address is rewritten). */
export const MOVED = {
  engine: 'engines', // 0.4.7: Engine → Engines
  'engine-accounts': 'machines', // SET2: each computer's AI sign-ins are in its dialog (Your computers)
  deferred: 'codes', // SET2: "Coming later" is gone; codes by text message are a note in Login codes
};
/** The cards' older anchors (/setup#vault, from hints in the chat and the tests) → their key. */
export const OLD_IDS = { 'desktop-card': 'desktop', engine: 'engines' };

// ---------------------------------------------------------------- the sections and their subsections

/**
 * A section: id, icon, its name (`advName`: in Advanced), a summary (`advSummary`), its subsections. A subsection:
 * key, title, the cards it shows one under the other (full width), and `only`: 'express' or 'advanced' when it is in
 * one mode only (both otherwise); `when(ctx)`: shown only then (a feature flag). `near`: where a switch to the other
 * mode lands when it has no subsection of this key. A section is in a mode when it has a subsection there.
 */
export const SECTIONS = [
  { id: 'glance', icon: 'layout-grid', name: 'At a glance', summary: 'How everything is doing, in one look.',
    subs: [{ key: 'glance', title: 'At a glance', cards: ['glance'] }] },
  { id: 'assistant', icon: 'bot', name: 'Your assistant', summary: 'Its name and logo, how it should work, and the AI it thinks with.', advSummary: 'Its name and logo, how it should work, and what its helpers learned.',
    subs: [
      { key: 'brand', title: 'Name & logo', cards: ['brand'] },
      { key: 'instructions', title: 'How it should work', cards: ['instructions'] },
      { key: 'brain', title: 'Its AI brain', cards: ['brain'], only: 'express', near: 'engines/engines' },
      { key: 'startup', title: 'What it reads at the start', cards: ['startup'], only: 'advanced', near: 'assistant/instructions' },
      { key: 'workers', title: 'Helpers & what they learned', cards: ['workers'], only: 'advanced' },
    ] },
  { id: 'engines', icon: 'server', name: 'AI engines & models', summary: 'The AI services Kriya thinks with, your own models, and add-on services.',
    subs: [
      { key: 'engines', title: 'Signed-in engines', cards: ['engines'], only: 'advanced', near: 'assistant/brain' },
      { key: 'local-models', title: 'Your own models', cards: ['local-models'], only: 'advanced', near: 'assistant/brain' },
      { key: 'services', title: 'Add-on services', cards: ['services'], only: 'advanced', near: 'assistant/brain' },
    ] },
  { id: 'signins', icon: 'user', name: 'Sign-ins', advName: 'Sign-ins & accounts', summary: 'Your AI accounts and chat apps, signed in once, and the apps that use Kriya.', advSummary: 'AI accounts, chat apps, connected apps, developer accounts and Google Cloud.',
    subs: [
      { key: 'accounts', title: 'AI accounts', cards: ['signins'] },
      { key: 'telegram', title: 'Chat apps', cards: ['telegram'] },
      { key: 'apps', title: 'Connected apps', cards: ['apps'] },
      { key: 'email', title: 'Email', cards: ['mail'], when: (ctx) => !!(ctx.connectors?.gmail || ctx.connectors?.mail !== undefined) },
      { key: 'social', title: 'Social', cards: ['social'], when: (ctx) => !!ctx.connectors?.instagram },
      { key: 'github', title: 'Developer accounts', cards: ['github'], only: 'advanced', near: 'signins/accounts' },
      { key: 'firebase', title: 'Google Cloud', cards: ['firebase', 'gcloud'], only: 'advanced', near: 'files/firebase' },
    ] },
  { id: 'look', icon: 'palette', name: 'Look', summary: 'OS view or Classic, and light, dark or extra clear.',
    subs: [{ key: 'theme', title: 'Look', cards: ['view', 'theme'] }] },
  { id: 'voice', icon: 'mic', name: 'Voice', summary: 'Talk to your assistant and hear it answer.', advSummary: 'Voice, where it runs on this computer, its models, and the words it should get right.',
    subs: [
      { key: 'basics', title: 'Voice', cards: ['voicesimple'], only: 'express', near: 'voice/voice' },
      { key: 'voice', title: 'Voice', cards: ['voice'], only: 'advanced', near: 'voice/basics' },
      { key: 'awake', title: 'Keep screen awake', cards: ['awake'] },
      { key: 'how', title: 'How voice runs here', cards: ['voicemap'], only: 'advanced', near: 'voice/basics' },
      { key: 'models', title: 'Models', cards: ['voicemodels'], only: 'advanced', near: 'voice/basics' },
      { key: 'vocab', title: 'Words to get right', cards: ['vocab'], only: 'advanced', near: 'voice/basics' },
      { key: 'dictation', title: 'Dictation in any app', cards: ['dictation'] },
    ] },
  { id: 'computers', icon: 'monitor', name: 'Your computers', summary: 'The computers Kriya works on, and the helpers running on them.',
    subs: [
      { key: 'map', title: 'Map & computers', cards: ['computersmap', 'machines'], only: 'advanced', near: 'glance/glance' },
    ] },
  { id: 'remote', icon: 'network', name: 'Remote access & network', summary: 'Who can reach Kriya, from where, and its network.',
    subs: [
      { key: 'https', title: 'Who can reach Kriya', cards: ['https'], only: 'advanced', near: 'devices/https' },
      { key: 'network', title: 'Network', cards: ['network'], only: 'advanced', near: 'devices/https' },
    ] },
  { id: 'devices', icon: 'smartphone', name: 'Phone & devices', summary: 'Use Kriya on your phone, the Kriya phone app, and Kriya on this computer.', advSummary: 'The Kriya phone app and Kriya on this computer.',
    subs: [
      { key: 'https', title: 'Use Kriya on your phone', cards: ['https'], only: 'express', near: 'remote/https' },
      { key: 'phone', title: 'Kriya phone app', cards: ['phone'] },
      { key: 'desktop', title: 'On this computer', cards: ['desktop', 'this-device'] },
    ] },
  { id: 'safety', icon: 'shield-check', name: 'Password & safety', summary: 'Your password, saved website logins, and how your assistant is protected.',
    subs: [
      { key: 'password', title: 'Your password', cards: ['password'], only: 'express', near: 'shield/password' },
      { key: 'vault', title: 'Saved website logins', cards: ['vault'], only: 'express', near: 'shield/vault' },
      { key: 'shield', title: 'Safety', cards: ['shield'], only: 'express', near: 'shield/overview' },
    ] },
  { id: 'shield', icon: 'shield-check', name: 'Safety Shield', summary: 'The fence round commands, folder access, keys, logins and codes.',
    subs: [
      { key: 'overview', title: 'Overview', cards: ['shield'], only: 'advanced', near: 'safety/shield' },
      { key: 'jail', title: 'Command fence', cards: ['jail'], only: 'advanced', near: 'safety/shield' },
      { key: 'secrets', title: 'Keys for tools', cards: ['secrets'], only: 'advanced', near: 'safety/shield' },
      { key: 'vault', title: 'Saved website logins', cards: ['vault'], only: 'advanced', near: 'safety/vault' },
      { key: 'codes', title: 'Login codes', cards: ['codes'], only: 'advanced', near: 'safety/shield' },
      { key: 'password', title: 'Your password', cards: ['password'], only: 'advanced', near: 'safety/password' },
    ] },
  { id: 'files', icon: 'folder', name: 'Files & publishing', summary: 'The folders your assistant can open, searching your documents, and publishing websites.',
    subs: [
      { key: 'shares', title: 'Shared folders', cards: ['shares'] },
      { key: 'filesearch', title: 'Search my documents', cards: ['filesearch'] },
      { key: 'firebase', title: 'Publish websites & apps', cards: ['firebase'] },
    ] },
  { id: 'work', icon: 'layers', name: 'Work & automations', summary: 'Automations and webhooks, skills, and the task board.',
    subs: [
      { key: 'automations', title: 'Automations', cards: ['automations'], only: 'advanced', near: 'glance/glance' },
      { key: 'skills', title: 'Skills', cards: ['skills'], only: 'advanced', near: 'glance/glance' },
      { key: 'board', title: 'Task board', cards: ['board'], only: 'advanced', near: 'glance/glance' },
    ] },
  { id: 'code', icon: 'code-xml', name: 'Code tools', summary: 'Tools for code work: diagrams, the code map, VS Code and a terminal.',
    subs: [
      { key: 'codetools', title: 'Code tools', cards: ['codetools'], only: 'advanced', near: 'files/filesearch' },
      { key: 'gortex-savings', title: 'Code graph savings', cards: ['gortex-savings'], only: 'advanced', near: 'files/filesearch' },
      { key: 'vscode', title: 'VS Code', cards: ['vscode'], only: 'advanced', near: 'files/filesearch' },
      { key: 'devterm', title: 'Terminal', cards: ['devterm'], only: 'advanced', near: 'files/filesearch' },
    ] },
  { id: 'coach', icon: 'message-circle', name: 'Meeting Coach', summary: 'In-the-moment nudges in any meeting: open it from the tray, no pairing.',
    // Q4: in Express once the coach is in use (a pack, a paired Mac, a session); always in Advanced.
    subs: [
      { key: 'coach', title: 'Meeting Coach & meeting briefs', cards: ['coach', 'coach-packs'], when: (ctx, mode) => mode === 'advanced' || !!ctx.coach, near: 'glance/glance' },
    ] },
  { id: 'updates', icon: 'download', name: 'Updates & backup', summary: 'Is Kriya up to date? And a backup of your assistant.',
    subs: [
      { key: 'version', title: 'Updates', cards: ['version', 'restart'], only: 'express', near: 'system/version' },
      { key: 'backup', title: 'Backup', cards: ['backup'], only: 'express', near: 'system/backup' },
    ] },
  { id: 'system', icon: 'settings', name: 'System & diagnostics', summary: 'The exact version and updates, programming tools, the server’s logs, Restart Kriya, shared folders and backup.',
    subs: [
      { key: 'version', title: 'Version', cards: ['version', 'restart'], only: 'advanced', near: 'updates/version' },
      { key: 'tools', title: 'Programming tools', cards: ['progtools'], only: 'advanced', near: 'updates/version' },
      { key: 'leftovers', title: 'Disk', cards: ['leftovers'], only: 'advanced', near: 'updates/version' },
      { key: 'diagnostics', title: 'Logs & restart', cards: ['logs', 'restart'], only: 'advanced', near: 'updates/version' },
      { key: 'shares', title: 'Shared folders', cards: ['shares'], only: 'advanced', near: 'files/shares' },
      { key: 'backup', title: 'Backup', cards: ['backup'], only: 'advanced', near: 'updates/backup' },
    ] },
];
/**
 * One more section, last in both modes: the OS view's own page, there only (web/universe/panels/settings.js).
 * `words`: what the search finds it by. Its card's maker goes into MAKERS (web/one/sections.js) under the same id.
 */
export function addSection({ id, icon, name, summary, words }) {
  if (CARDS[id]) return;
  CARDS[id] = { title: name, words };
  SECTIONS.push({ id, icon, name, summary, subs: [{ key: id, title: name, cards: [id] }] });
  for (const mode of MODES) ORDER[mode].push(id);
}
/** The order of the sections in each mode (Express: 10 at most; Advanced: 15). */
export const ORDER = {
  express: ['glance', 'assistant', 'signins', 'look', 'voice', 'devices', 'files', 'safety', 'coach', 'updates'],
  advanced: ['glance', 'assistant', 'engines', 'signins', 'look', 'voice', 'computers', 'remote', 'devices', 'shield', 'files', 'work', 'code', 'coach', 'system'],
};

const subIn = (sub, mode, ctx) => (!sub.only || sub.only === mode) && (!sub.when || sub.when(ctx ?? {}, mode));

/** The sections of a mode, in order, each with only its subsections in that mode: [{ ...sec, name, summary, subs }]. */
export function sectionsFor(mode, ctx = {}) {
  return ORDER[mode]
    .map((id) => SECTIONS.find((s) => s.id === id))
    .map((s) => ({ ...s, name: mode === 'advanced' ? s.advName ?? s.name : s.name, summary: mode === 'advanced' ? s.advSummary ?? s.summary : s.summary, subs: s.subs.filter((x) => subIn(x, mode, ctx)) }))
    .filter((s) => s.subs.length);
}
/** Where a card lives in a mode: its first section and subsection there, or null (not in that mode). */
export function homeOf(key, mode, ctx = {}) {
  for (const sec of sectionsFor(mode, ctx)) for (const sub of sec.subs) if (sub.cards.includes(key)) return { sec, sub };
  return null;
}
/** The card a key names (a card, a sub-setting inside one, an older key that moved), or null. */
export function cardKeyOf(key) {
  if (!key) return null;
  const k = MOVED[key] ?? OLD_IDS[key] ?? key;
  if (CARDS[k]) return k;
  for (const [ck, c] of Object.entries(CARDS)) if (c.also?.some((a) => a.key === k)) return ck;
  return null;
}
/** Is a card in Express (a card only Advanced has is shown in Express with the Advanced banner)? */
export const inExpress = (key, ctx = {}) => !!homeOf(key, 'express', ctx);

/**
 * The route in the hash, for a mode → { sec, sub, key, adv, replace } or { home: true }.
 *  - #settings: home (the first section, At a glance).
 *  - #settings/<section>[/<subsection>]: that subsection (the section's first when none or unknown).
 *  - #settings/<category>/<card> (every older address) and #settings/<anything>/<card>: the card's home in this mode;
 *    a card only Advanced has, in Express: its Advanced home with adv (the banner; the mode does not change).
 *  - #<card> (an old anchor): the same, and the address is rewritten (replace).
 *  - any of those with a card, then /all[?…]: that card's list on its own page (`all`: the card), else the card.
 * `key`: the card (or sub-setting) to scroll to, null for the top. `replace`: the address to put in its place.
 */
export function resolve(hash, mode, ctx = {}) {
  const [, card, query = ''] = String(hash ?? '').match(/^(#?settings\/[\w-]+\/[\w-]+)\/all(\?.*)?$/) ?? [];
  if (!card) return resolveCard(hash, mode, ctx);
  const r = resolveCard(card, mode, ctx);
  const all = r.home ? null : LISTS[r.key] ? r.key : r.sub.cards.find((k) => LISTS[k]);
  return all ? { ...r, key: null, all, replace: r.replace ? `${r.replace}/all${query}` : null } : r;
}
/** The address of a card's list, in a mode. */
export function listHref(key, mode, ctx = {}) {
  const at = homeOf(key, mode, ctx) ?? homeOf(key, 'advanced', ctx);
  return `#settings/${at.sec.id}/${at.sub.key}/all`;
}
function resolveCard(hash, mode, ctx) {
  const h = String(hash ?? '').replace(/^#/, '');
  const m = h.match(/^settings(?:\/([\w-]+))?(?:\/([\w-]+))?$/);
  // Every subsection, flags or not: a deep link to one the flags hide still opens (with the banner).
  const ALL = { ...ctx, coach: true, connectors: { gmail: true, instagram: true } };
  const first = (sec) => ({ sec, sub: sec.subs[0], key: null, adv: false });
  const toCard = (raw) => {
    const key = cardKeyOf(raw);
    if (!key) return null;
    const here = homeOf(key, mode, ctx);
    const where = here ?? homeOf(key, 'advanced', ALL);
    if (!where) return null;
    const inside = CARDS[key].also?.some((x) => x.key === raw);
    return { sec: where.sec, sub: where.sub, key: inside ? raw : key, adv: !here, replace: MOVED[raw] ? `#settings/${where.sec.id}/${where.sub.key}` : null };
  };
  if (!m) {
    if (!h) return { home: true };
    const c = toCard(OLD_IDS[h] ?? h);
    return c ? { ...c, replace: `#settings/${c.sec.id}/${c.sub.key}` } : { home: true };
  }
  const [, a, b] = m;
  if (!a) return { home: true };
  const sec = sectionsFor(mode, ctx).find((s) => s.id === a);
  if (sec) {
    if (!b) return first(sec);
    const sub = sec.subs.find((s) => s.key === b);
    if (sub) return { sec, sub, key: sub.cards.includes(b) ? b : null, adv: false };
  }
  if (b) {
    const c = toCard(b);
    if (c) return c;
  }
  // An older category alone (#settings/security): its first card.
  if (!sec && !b && LEGACY[a]) {
    const c = toCard(LEGACY[a][0]);
    if (c) return { ...c, key: null };
  }
  if (mode === 'express') {
    // A subsection only Advanced has (#settings/voice/models from a chat hint): shown here, with the banner.
    const adv = sectionsFor('advanced', ALL).find((s) => s.id === a);
    const sub = adv && (adv.subs.find((s) => s.key === b) ?? (sec ? null : adv.subs[0]));
    if (sub) return { sec: adv, sub, key: null, adv: true };
  } else {
    // One only Express has (Its AI brain, Updates…): its nearest in Advanced.
    const ex = sectionsFor('express', ALL).find((s) => s.id === a);
    const sub = ex && (ex.subs.find((s) => s.key === b) ?? (sec ? null : ex.subs[0]));
    if (sub) {
      const r = resolve(switchTarget({ sec: ex, sub }, 'advanced', ctx), 'advanced', ctx);
      if (!r.home) return r;
    }
  }
  return sec ? first(sec) : { home: true };
}

/** Where a switch to `to` lands from a route: the same subsection when that mode has it, else the nearest. */
export function switchTarget(r, to, ctx = {}) {
  if (!r || r.home) return '#settings';
  if (r.all && homeOf(r.all, to, ctx)) return listHref(r.all, to, ctx);
  const secs = sectionsFor(to, ctx);
  const sec = secs.find((s) => s.id === r.sec.id);
  if (sec?.subs.some((s) => s.key === r.sub.key)) return `#settings/${sec.id}/${r.sub.key}`;
  // The same card elsewhere in that mode (Password: Password & safety ↔ Safety Shield).
  for (const k of r.sub.cards) {
    const hm = homeOf(k, to, ctx);
    if (hm) return `#settings/${hm.sec.id}/${hm.sub.key}`;
  }
  if (r.sub.near) {
    const [s, k] = r.sub.near.split('/');
    const ns = secs.find((x) => x.id === s);
    if (ns) return `#settings/${ns.id}/${ns.subs.some((x) => x.key === k) ? k : ns.subs[0].key}`;
  }
  return sec ? `#settings/${sec.id}` : '#settings';
}

// ---------------------------------------------------------------- the search

/** Every searchable entry of a mode: a card's (Express words in Express) and what is inside it. */
function entries(mode, ctx) {
  const out = [];
  const seen = new Set();
  for (const sec of sectionsFor(mode, ctx)) {
    for (const sub of sec.subs) {
      for (const key of sub.cards) {
        if (seen.has(key)) continue;
        seen.add(key);
        const c = CARDS[key];
        const ex = mode === 'express' ? c.express : null;
        out.push({ sec, sub, key, title: ex?.title ?? (sub.cards.length === 1 ? sub.title : c.title), words: `${ex?.words ?? ''} ${c.words} ${c.title}` });
        for (const a of c.also ?? []) if (a.title) out.push({ sec, sub, key: a.key, title: a.title, words: a.words, inside: c.title });
        if (LISTS[key]) out.push({ sec, sub, key: `${key}/all`, title: LISTS[key].title, words: LISTS[key].words, list: key });
      }
    }
  }
  return out;
}
const hits = (list, q) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const whole = q.toLowerCase().trim();
  return list
    .filter((e) => {
      // (A list's page is found by its own words only: the section's would show it next to its card every time.)
      const hay = (e.list ? `${e.title} ${e.words}` : `${e.title} ${e.words} ${e.sec.name} ${e.sub.title} ${e.inside ?? ''}`).toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((x, y) => Number(!x.title.toLowerCase().includes(whole)) - Number(!y.title.toLowerCase().includes(whole)));
};
/**
 * The settings a query finds in a mode → { here: [...], more: [...] }: in Express, `more` is what only Advanced has
 * ("More in Advanced": a technical word like ONNX, jail or gortex still finds its setting). Each: { sec, sub, key,
 * title, inside?, href }.
 */
export function search(q, mode, ctx = {}) {
  if (!String(q ?? '').trim()) return { here: [], more: [] };
  const at = (e) => ({ ...e, href: e.list ? `#settings/${e.sec.id}/${e.sub.key}/all` : `#settings/${e.sec.id}/${e.sub.cards.includes(e.key) && e.sub.key !== e.key && e.sub.cards[0] === e.key ? e.sub.key : e.key}` });
  const here = hits(entries(mode, ctx), q).map(at);
  if (mode !== 'express') return { here, more: [] };
  const inHere = new Set(here.map((e) => e.key));
  const expressKeys = new Set(entries('express', ctx).map((e) => e.key));
  const more = hits(entries('advanced', ctx), q)
    .filter((e) => !inHere.has(e.key) && !expressKeys.has(e.key))
    .map(at);
  return { here, more };
}
