// Kriya One's Settings: the registry of categories and their cards (the home page's tiles, the search, the routes
// #settings/<category>/<card>). The one module that imports every card.
import { M, S } from './state.js';
import { appearanceCard } from './cards/appearance.js';
import { engineAccountsCard, githubCard } from './cards/accounts.js';
import { brandCard } from './cards/brand.js';
import { coachCard, coachPacksCard } from './cards/coach.js';
import { themeOf } from '../themeprefs.js';
import { codeGraphSavingsCard, codeToolsCard, fileSearchCard } from './cards/codetools.js';
import { vscodeBridgeCard } from './cards/vscodebridge.js';
import { devTermCard } from './cards/devterm.js';
import { desktopCard, thisDeviceCard } from './cards/desktop.js';
import { engineOf } from './cards/engine.js';
import { enginesCard } from './cards/engines.js';
import { firebaseCard } from './cards/firebase.js';
import { httpsCard } from './cards/https.js';
import { machinesCard } from './cards/machines.js';
import { networkCard } from './cards/network.js';
import { phoneCard } from './cards/phone.js';
import { jailCard, jailState, passwordChange, secretsCard } from './cards/security.js';
import { localModelsCard, servicesCard } from './cards/services.js';
import { skillsCard } from './cards/skills.js';
import { telegramCard } from './cards/telegram.js';
import { deferredCard, logsCard, sharesCard, systemCard } from './cards/system.js';
import { otpCard, vaultCard } from './cards/vault.js';
import { vocabCard } from './cards/vocab.js';
import { voiceCard } from './cards/voice.js';
import { automationsCard, boardCard } from './cards/work.js';
import { workersCard } from './cards/workers.js';

// ---------------------------------------------------------------- the settings: categories

// Every settings card is in exactly one category. A card: its key (#settings/<category>/<key>, and data-setting on
// it), the group it is under on the category's page (a header between the cards; cards of a group are listed together), its title as its h2 says it, more words the search finds it by, and the function that makes it. `also`: what
// else inside a card the search finds (a sub-setting), and the element (data-setting) it scrolls to.
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const voiceText = () => (S.voice.effective === 'native' ? 'native background service' : S.voice.effective === 'browser' ? 'in this browser' : S.voice.effective === 'servers' && S.voice.mode === 'servers' ? 'your servers' : 'off');
export const SECTIONS = [
  {
    id: 'assistant', icon: 'bot', name: 'Assistant', summary: 'Its name, the business, the logo and the engine it runs on.',
    hint: () => `${S.name || 'Kriya'} · ${engineOf().label}${engineOf().id === 'local' ? ` (${(S.engine.chosen ?? S.engine.running).model || 'no model yet'})` : engineOf().signedIn ? '' : ' (not signed in)'}`,
    cards: [
      { key: 'brand', title: 'Name and brand', words: 'assistant name business organisation org logo look', make: () => brandCard(null) },
      // 0.4.7: one card (it was Engine and Engines): the engines, the assistant's default among them, what workers use.
      { key: 'engines', title: 'Engines', words: 'engine engines default main model effort claude code codex openai chatgpt antigravity agy gemini google local model ollama sign in sign out usage quota left restart registry signed in account workers default delegate hand off nano banana machines stay free', make: enginesCard },
      // 0.4.14 GX: what the code graph (gortex) saved, by repo, here and on the joined machines.
      // 0.4.15 LRN1: notes from earlier workers (learnings) in new workers' briefs.
      { key: 'workers', title: 'Workers', words: 'workers learnings notes earlier workers brief inject tips gotchas same model harness memory', make: workersCard },
      { key: 'gortex-savings', title: 'Code graph savings', words: 'gortex code graph savings tokens saved dollars cost repo repos machines engines', make: codeGraphSavingsCard },
    ],
  },
  {
    // 0.4.14 UI2: the theme (Follow my system, Light, Dark, High-contrast light and dark), kept for the user.
    id: 'appearance', icon: 'palette', name: 'Appearance', summary: 'The theme: follow your system, light, dark or high contrast.',
    hint: () => `Theme: ${themeOf(window.TSKit?.mode() ?? 'system').label}`,
    cards: [
      { key: 'theme', title: 'Theme', words: 'theme appearance look colours colors light dark mode night high contrast accessibility readable system follow os', make: appearanceCard },
    ],
  },
  {
    id: 'models', icon: 'server', name: 'Models & services', summary: 'Local models for workers or the main agent, and the services Kriya talks to: speech, embeddings, images.',
    hint: () => {
      const l = S.services ?? [];
      const down = l.filter((x) => x.enabled && x.lastCheck && !x.lastCheck.ok).length;
      return `${plural(l.length, 'service')} · ${plural(l.filter((x) => x.kind === 'llm').length, 'local model')}${down ? ` · ${down} down` : ''}`;
    },
    cards: [
      { key: 'services', title: 'Services', words: 'asr tts speech-to-text text-to-speech embeddings image generation vision address host port health token add test default', make: servicesCard },
      { key: 'local-models', title: 'Local models', words: 'llm ollama llama.cpp vllm litellm anthropic base url workers main agent local harness fetch models context', make: localModelsCard },
    ],
  },
  {
    id: 'voice', icon: 'mic', name: 'Voice & speech', summary: 'Talking and hearing replies, and the words speech recognition should get right.',
    hint: () => `Voice: ${voiceText()} · ${plural(S.vocab.length, 'word')}`,
    cards: [
      { key: 'voice', title: 'Voice', words: 'speech microphone mic talk listen speak tts asr speech-to-text text-to-speech whisper moonshine parakeet fluid automatic recommended hands-free vad stop when i stop talking servers', make: () => voiceCard(null),
        also: [{ key: 'mic-level', title: 'Minimum mic level to start listening', words: 'background noise threshold level meter calibrate hands-free vad trigger sensitivity' }] },
      { key: 'vocab', title: 'Vocabulary', words: 'words recognise recognition names sounds like misheard spelling', make: vocabCard },
    ],
  },
  {
    id: 'devices', icon: 'smartphone', name: 'Devices', summary: 'The machines it works on, opening Kriya from other devices, Telegram, your phone and this app on a computer.',
    hint: () => [plural(S.phones.phones.filter((x) => !x.pending).length, 'phone'), S.telegram?.owner && S.telegram.on ? 'Telegram' : null, M ? plural(M.machines.length, 'machine') : null, `HTTPS ${S.https.mode === 'off' ? 'off' : 'on'}`].filter(Boolean).join(' · '),
    cards: [
      // UI1 (0.4.12): one column, Machines and network first, then Telegram, Phone, Desktop and clicker, This device.
      { key: 'machines', group: 'Machines and network', title: 'Machines', words: 'kriya host computer pc gpu docker join code host workers ask before guard sandbox folders home key files docker allow everything unguarded harnesses install engines update remove', make: machinesCard },
      { key: 'https', group: 'Machines and network', title: 'Open Kriya from other devices', words: 'other devices https phone another computer reach remote access only this computer tailscale certificate caddy domain cloudflare lets encrypt network lan trust', make: httpsCard },
      { key: 'network', group: 'Machines and network', title: 'Network', words: 'lan local network host machine ports firewall bridge host mode reach probe test ollama localhost disk cap space', make: networkCard,
        also: [{ key: 'net-probe', title: 'Can Kriya reach…?', words: 'test connection ping port reachable' }, { key: 'disk', title: 'Disk soft cap', words: 'disk space full storage cap limit' }] },
      // 0.4.11 (T-TG): Telegram, a chat with the assistant from a paired Telegram chat (server/telegram.ts).
      { key: 'telegram', group: 'Your devices', title: 'Telegram', words: 'telegram bot botfather chat message messenger pair token send files voice notes mobile', make: telegramCard },
      { key: 'phone', group: 'Your devices', title: 'Phone', words: 'android kriya app pair qr code mobile notifications bridge agent mode', make: phoneCard },
      { key: 'desktop', group: 'Your devices', title: 'Desktop and clicker', words: 'desktop app install pwa pc computer window clicker presenter kriya host kriya desktop pair', make: desktopCard },
      { key: 'this-device', group: 'Your devices', title: 'This device', words: 'full screen fullscreen open start window kiosk f11 display screen space', make: thisDeviceCard },
    ],
  },
  {
    // MC1: the Meeting Coach app on a Mac (server/coach.ts): pairing, sessions, context packs.
    id: 'coach', icon: 'message-circle', name: 'Meeting Coach', summary: 'Short, in-the-moment nudges for a therapist in session, from the Meeting Coach app on a Mac.',
    hint: () => S.coach ? [plural(S.coach.devices, 'Mac'), plural(S.coach.packs, 'context pack')].join(' · ') : 'Pair a Mac',
    cards: [
      { key: 'coach', title: 'Meeting Coach', words: 'meeting coach therapist therapy session nudges mac macbook pair pairing code sessions note retention transcript de-identified revoke', make: coachCard },
      { key: 'coach-packs', title: 'Context packs', words: 'context pack techniques documents pdf markdown socratic questioning reflective listening grounding coach', make: coachPacksCard },
    ],
  },
  {
    // GH1 (0.4.17): the accounts Kriya signs in to with a link and a code: GitHub, Firebase / Google Cloud (PUB1),
    // and (dev.5, EN3) the AI engines on each joined machine.
    id: 'accounts', icon: 'user', name: 'Accounts', summary: 'Sign in to GitHub, Firebase / Google Cloud, and the AI engines on your machines.',
    hint: () => [
      S.github?.account ? `GitHub: @${S.github.account.login}${S.github.state === 'expired' ? ' (sign in again)' : ''}` : 'GitHub: not signed in',
      S.publish?.account ? `Firebase: ${S.publish.account}` : null,
    ].filter(Boolean).join(' · '),
    cards: [
      { key: 'github', title: 'GitHub', words: 'github git push gh pull request repository repositories repo sign in login device code link account token oauth app accounts', make: githubCard },
      { key: 'firebase', title: 'Firebase / Google Cloud', words: 'firebase google cloud gcp hosting firestore sign in login code link account service account publish accounts', make: firebaseCard },
      { key: 'engine-accounts', title: 'AI engines on your machines', words: 'engine engines claude code codex antigravity agy sign in login account accounts machine machines kriya host oauth device code', make: engineAccountsCard },
    ],
  },
  {
    id: 'security', icon: 'shield-check', name: 'Security & logins', summary: 'Your password, secrets for tools, the vault and one-time codes.',
    hint: () => `Password set · ${plural(S.secrets.length, 'secret')} · ${jailState(S.jail).label}`,
    cards: [
      { key: 'password', title: 'Password', words: 'sign in change password login', make: passwordChange },
      { key: 'jail', title: 'Command jail', words: 'jail sandbox landlock commands npm install security credentials canary network website internet', make: jailCard },
      { key: 'secrets', title: 'Secrets', words: 'token api key gh_token environment env shell', make: secretsCard },
      { key: 'vault', title: 'Vault', words: 'logins passwords browser fill confidential details recent uses', make: vaultCard },
      { key: 'codes', title: 'One-time codes', words: 'otp authenticator 2-step two-factor totp email sms verification link', make: otpCard },
    ],
  },
  {
    id: 'work', icon: 'layout-grid', name: 'Work', summary: 'Automations and webhooks, the task board, and skills.',
    hint: () => plural(S.automations.length, 'automation'),
    cards: [
      { key: 'automations', group: 'Automation', title: 'Automations', words: 'webhooks webhook schedule every weekday run pause funnel public address', make: automationsCard },
      { key: 'board', group: 'Automation', title: 'Task board', words: 'cards tasks to do kanban inbox doing review done', make: boardCard },
      { key: 'skills', group: 'Skills', title: 'Skills', words: 'skill skills workflows workflow learn learning remember how recurring job steps scripts SKILL.md autolearn', make: skillsCard },
    ],
  },
  {
    id: 'code', icon: 'search', name: 'Code & files', summary: 'Code tools for the assistant and its workers (Graphviz, Web DevTools, gortex), searching your files by meaning, what the assistant may do in VS Code, and your own terminal.',
    hint: () => [`gortex ${S.codetools?.gortex ? 'on' : 'off'}`, `File search ${S.files?.on ? `on${S.files.files !== null && S.files.files !== undefined ? ` · ${plural(S.files.files, 'file')}` : ''}` : 'off'}`].join(' · '),
    cards: [
      { key: 'codetools', title: 'Code tools', words: 'gortex graphviz dot diagram knowledge graph code intelligence mcp symbols callers repo track tokens devtools chrome lighthouse performance trace lcp cls console network web app test browser', make: codeToolsCard },
      { key: 'filesearch', title: 'File search', words: 'semantic search files index embedding embeddinggemma gemma vector folders shared reindex pdf docx', make: fileSearchCard },
      { key: 'vscode', title: 'VS Code', words: 'vscode code-server editor debugger terminal type keystrokes commands code_run assistant', make: vscodeBridgeCard },
      { key: 'devterm', title: 'Developer terminal', words: 'terminal shell console bash command line apt install sudo gh gcloud aws docker developer power user jail', make: devTermCard },
    ],
  },
  {
    id: 'system', icon: 'settings', name: 'System', summary: 'Version, restart, backend console logs, and shared folders.',
    hint: () => `Kriya One ${S.oneVersion ?? ''} · ${plural(S.shares ?? 0, 'shared folder')}`,
    cards: [
      { key: 'version', title: 'Version and updates', words: 'version update updates upgrade check new release changelog kriya-one command rollback about restart reboot', make: systemCard },
      { key: 'logs', title: 'Backend console', words: 'logs log console stdout stderr output debug errors backend server server.log tail', make: logsCard },
      { key: 'shares', title: 'Shared folders', words: 'shared folders share mount documents read-only ro rw add folder kriya-one config add-share', make: sharesCard },
    ],
  },
  {
    id: 'later', icon: 'clock', name: 'Coming later', summary: 'What needs the Kriya launchpad today and isn’t in Kriya One yet.',
    hint: () => plural(S.deferred.length, 'item'),
    cards: [{ key: 'deferred', title: 'Not in Kriya One yet', words: 'launchpad later missing not yet sms', make: deferredCard }],
  },
];
// The cards' older anchors (/setup#vault, from hints in the chat and the tests) → their key.
export const OLD_IDS = { 'desktop-card': 'desktop', engine: 'engines' };
// Cards merged into another (#settings/<category>/<old key> → the card it is in now): 0.4.7 Engine → Engines.
export const MOVED = { engine: 'engines' };
export const cardAt = (key) => {
  for (const sec of SECTIONS) for (const c of sec.cards) if (c.key === key || c.also?.some((a) => a.key === key)) return { sec, card: c };
  return null;
};
