// Kriya One's Settings: the cards' makers and the sections' hints, over the one registry of web/one/routes.js (SET2:
// the sections and subsections of Express and Advanced, the routes, the search). The one module that imports every card.
import { M, modeOf, S } from './state.js';
import * as R from './routes.js';
import { appearanceCard } from './cards/appearance.js';
import { githubCard } from './cards/accounts.js';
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
import { gcloudCard } from './cards/gcloud.js';
import { httpsCard } from './cards/https.js';
import { machinesCard } from './cards/machines.js';
import { networkCard } from './cards/network.js';
import { phoneCard } from './cards/phone.js';
import { jailCard, jailState, passwordChange, secretsCard, secretsPage } from './cards/security.js';
import { localModelsCard, servicesCard } from './cards/services.js';
import { skillsCard, skillsPage } from './cards/skills.js';
import { telegramCard } from './cards/telegram.js';
import { appsCard } from './cards/apps.js';
import { backupCard, sharesCard, systemCard } from './cards/system.js';
import { diskCard } from './cards/disk.js';
import { progToolsCard } from './cards/progtools.js';
import { otpCard, vaultCard, vaultPage } from './cards/vault.js';
import { vocabCard, vocabPage } from './cards/vocab.js';
import { voiceCard } from './cards/voice.js';
import { dictationCard } from './cards/dictation.js';
import { automationsCard, automationsPage, boardCard } from './cards/work.js';
import { viewCard } from './cards/view.js';
import { workersCard } from './cards/workers.js';
import { glanceCard } from './cards/glance.js';
import { mailCard } from './cards/mail.js';
import { brainCard, connectorsCard, signinsCard } from './cards/signins.js';
import { voiceSimpleCard } from './cards/voicesimple.js';
import { instructionsCard } from './cards/instructions.js';
import { startupCard } from './cards/startup.js';
import { awakeCard } from './cards/awake.js';
import { voiceMapCard, voiceModelsCard } from './cards/voicemap.js';
import { computersMapCard } from './cards/computersmap.js';
import { shieldCard, shieldOf } from './cards/shield.js';
import { logsCard, restartCard } from './cards/diagnostics.js';

export { MODES, LEGACY, MOVED, OLD_IDS } from './routes.js';

/** Each card's maker (web/one/routes.js CARDS has its words). */
export const MAKERS = {
  glance: glanceCard,
  brand: () => brandCard(null),
  instructions: instructionsCard,
  startup: startupCard,
  brain: brainCard,
  engines: enginesCard,
  workers: workersCard,
  'gortex-savings': codeGraphSavingsCard,
  view: viewCard,
  theme: appearanceCard,
  services: servicesCard,
  'local-models': localModelsCard,
  voicesimple: voiceSimpleCard,
  voice: () => voiceCard(null),
  awake: awakeCard,
  voicemap: voiceMapCard,
  voicemodels: voiceModelsCard,
  vocab: vocabCard,
  dictation: () => dictationCard(),
  computersmap: computersMapCard,
  machines: machinesCard,
  https: httpsCard,
  network: networkCard,
  signins: signinsCard,
  telegram: telegramCard,
  apps: appsCard,
  mail: mailCard,
  social: connectorsCard,
  phone: phoneCard,
  desktop: desktopCard,
  'this-device': thisDeviceCard,
  coach: coachCard,
  'coach-packs': coachPacksCard,
  github: githubCard,
  firebase: firebaseCard,
  gcloud: gcloudCard,
  password: passwordChange,
  shield: shieldCard,
  jail: jailCard,
  secrets: secretsCard,
  vault: vaultCard,
  codes: otpCard,
  automations: automationsCard,
  board: boardCard,
  skills: skillsCard,
  codetools: codeToolsCard,
  filesearch: fileSearchCard,
  vscode: vscodeBridgeCard,
  devterm: devTermCard,
  version: systemCard,
  progtools: progToolsCard,
  leftovers: diskCard,
  shares: sharesCard,
  backup: backupCard,
  logs: logsCard,
  restart: restartCard,
};

/** SET1: the maker of a card's list page (#settings/<section>/<subsection>/all; web/one/routes.js LISTS has its words). */
export const PAGES = {
  automations: automationsPage,
  secrets: secretsPage,
  vault: vaultPage,
  vocab: vocabPage,
  skills: skillsPage,
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const voiceText = () => (S.voice.effective === 'off' ? 'off' : 'on');
/** The sections' one-line state (the nav, the home tiles), in the mode's words. */
const HINTS = {
  glance: () => (shieldOf().off ? 'Something needs a look' : 'All good'),
  assistant: () => `${S.name || 'Kriya'} · ${engineOf()?.label ?? ''}${engineOf()?.signedIn === false && engineOf()?.id !== 'local' ? ' (not signed in)' : ''}`,
  engines: () => {
    const l = S.services ?? [];
    const down = l.filter((x) => x.enabled && x.lastCheck && !x.lastCheck.ok).length;
    // The local engine needs no sign-in: it counts once a local model is set up (as Engines' "N of M ready" does).
    const on = (S.engine.list ?? []).filter((e) => (e.id === 'local' ? (e.services ?? []).length > 0 : e.signedIn)).length;
    return `${plural(on, 'engine')} signed in${down ? ` · ${down} service${down === 1 ? '' : 's'} down` : ''}`;
  },
  signins: () => `${plural((S.engine.list ?? []).filter((e) => e.signedIn && e.id !== 'local').length, 'AI account')}${S.telegram?.owner && S.telegram.on ? ' · Telegram' : ''}`,
  look: () => themeOf(window.TSKit?.mode() ?? 'system').label,
  voice: () => `Voice ${voiceText()}${modeOf() === 'advanced' ? ` · ${plural(S.vocab.length, 'word')}` : ''}`,
  computers: () => (M ? `${M.machines.filter((m) => m.online).length} of ${plural(M.machines.length, 'computer')} online` : 'This computer'),
  remote: () => `Phone access ${S.https.mode === 'off' ? 'off' : 'on'}`,
  devices: () => [plural(S.phones.phones.filter((x) => !x.pending).length, 'phone'), modeOf() === 'express' ? `phone access ${S.https.mode === 'off' ? 'off' : 'on'}` : null].filter(Boolean).join(' · '),
  safety: () => (shieldOf().off ? `${plural(shieldOf().off, 'safety setting')} off` : 'Protected'),
  shield: () => `${shieldOf().on} of ${shieldOf().total} on · ${jailState().label}`,
  files: () => `${plural(S.shares ?? 0, 'shared folder')} · document search ${S.files?.on ? 'on' : 'off'}`,
  work: () => `${plural(S.automations.length, 'automation')}${S.skills ? ` · ${plural(S.skills.count, 'skill')}` : ''}`,
  code: () => `Code map ${S.codetools?.gortex ? 'on' : 'off'}`,
  coach: () => (S.coach ? [S.coach.devices ? plural(S.coach.devices, 'Mac') : null, plural(S.coach.packs, 'brief')].filter(Boolean).join(' · ') : 'Open from the tray'),
  updates: () => `Kriya ${S.oneVersion ?? ''}`,
  system: () => `Kriya One ${S.oneVersion ?? ''} · ${plural(S.shares ?? 0, 'shared folder')}`,
};
export const hintOf = (id) => {
  try {
    return HINTS[id]?.() ?? '';
  } catch {
    return ''; // the state has not got this part yet
  }
};

/** What the flags read: a Mac paired (Q4) and the email / social connectors there are (Q1). */
export const ctxOf = () => ({ coach: !!(S?.coach?.devices || S?.coach?.active || S?.coach?.packs), connectors: S?.connectors ?? {} });
/** The sections of the mode in force (or `mode`). */
export const sections = (mode = modeOf()) => R.sectionsFor(mode, ctxOf());
export const resolve = (hash, mode = modeOf()) => R.resolve(hash, mode, ctxOf());
export const search = (q, mode = modeOf()) => R.search(q, mode, ctxOf());
export const switchTarget = (r, to) => R.switchTarget(r, to, ctxOf());
/** A card's title in a mode (Express's own words where it has them). */
export const titleOf = (key, mode = modeOf()) => (mode === 'express' ? R.CARDS[key]?.express?.title : null) ?? R.CARDS[key]?.title ?? key;
/** The section and card a key is at in the mode in force (also the older keys), or null. */
export const cardAt = (key) => {
  const k = R.cardKeyOf(key);
  if (!k) return null;
  const at = R.homeOf(k, modeOf(), ctxOf()) ?? R.homeOf(k, 'advanced', { ...ctxOf(), coach: true });
  return at ? { sec: at.sec, sub: at.sub, card: { key: k, title: titleOf(k) } } : null;
};
