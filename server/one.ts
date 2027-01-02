import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import * as appInstall from './appinstall.ts';
import { bus } from './bus.ts';
import * as claudeLogin from './claudelogin.ts';
import { claudeKnownModels, claudeModelsSoon } from './claudemodels.ts';
import * as engines from './enginelogin.ts';
import * as oneDesktop from './onedesktop.ts';
import * as codetools from './onecodetools.ts';
import * as filesearch from './onefilesearch.ts';
import * as hooks from './onehooks.ts';
import * as https from './onehttps.ts';
import * as oneModels from './onemodels.ts';
import { postTranscribe } from './asrclient.ts';
import * as oneServices from './oneservices.ts';
import * as oneCli from './onecli.ts';
import { voiceWarn } from './voicewarn.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { setThemeSource } from './brand.ts';
import { DESIGN_MD_MAX_BYTES, DESIGN_TOKENS_FILE, extractDesignTokens, hasDesignTokens, parseDesignMd, validateDesignMd } from './designmd.ts';
import { config, defaultClaudeModel, isNativeRuntime, paths, type NativeVoiceConfig } from './config.ts';
import { isNative } from './runtime.ts';
import * as onelogs from './onelogs.ts';
import * as oneHosts from './onehosts.ts';
import * as oneNetwork from './onenetwork.ts';
import * as oneVersion from './oneversion.ts';
import * as nativeUpdater from './nativeupdater.ts';
import { recordServerPid } from './nativepid.ts';
import * as nativeMigrate from './nativemigrate.ts';
import * as oneBackup from './onebackup.ts';
import * as oneShares from './oneshares.ts';
import * as onePhones from './onephones.ts';
import * as coach from './coach.ts';
import * as companion from './companion.ts';
import * as sdk from './sdk.ts';
import * as appMic from './appmic.ts';
import * as osDesk from './osdesk.ts';
import * as universe from './universe.ts';
import * as universeFiles from './universefiles.ts';
import * as memcap from './memcap.ts';
import * as oneSkills from './oneskills.ts';
import * as publish from './publish.ts';
import * as telegram from './telegram.ts';
import * as gcloudAccount from './gcloudaccount.ts';
import * as githubAccount from './githubaccount.ts';
import * as mailAccounts from './mailaccounts.ts';
import { RelayError } from './phonerelay.ts';
import * as panelAuth from './panelauth.ts';
import { modelLabel, modelNow, resolveModel } from './modelswitch.ts';
import { NEVER_PASSED } from './safeenv.ts';
import { osSpy, osSpyDry, redactUrl } from './osspy.ts';
import { agyRunEffort } from './agyproto.ts';
import { sanitizeSvg, SvgError, svgSize } from './svgsafe.ts';
import type { Term } from './vocabfix.ts';
import * as voiceModels from './voicemodels.ts';
import * as voiceRuntime from './voiceruntime.ts';
import * as voiceEngineInstall from './voiceengineinstall.ts';
import { autoSetupNativeVoice, resolveActiveVoiceModels, voiceHost } from './voicehost.ts';
import * as modelSwap from './modelswap.ts';
import * as voiceSwap from './voiceswap.ts';
import { detectProfile } from './voicedaemon/runtime.ts';
import { AUDIOCPP_MODELS } from './voicebackends/audiocpp.ts';
import * as engineRegistry from './engineregistry.ts';
import * as engineInstall from './engineinstall.ts';
import { downloads } from './downloads.ts';
import * as ossEngines from './ossengines.ts';
import { fromThisMachine } from './onethismachine.ts';
import { accounts, disk, setOwnersKept, trustedOwner as ownTrusted } from './ownfile.ts';
import { ASR_MODELS, BASE_ASR, DEFAULT_ASR, DEFAULT_TTS, TTS_MODELS, WHISPER_LANGUAGES } from '../web/browservoicelib.js';
import { commandSecrets, setCommandSecret } from './secretpass.ts';

// Kriya One (KRIYA_MODE=one, docs/kriya-one/): one agent in one container, no launchpad. What the launchpad gave the
// agent at start (docs/kriya-one/DEPS.md) is set here, in a first-run setup the user walks in the browser (web/one.html
// + web/one.js at /setup), and changed later on the same page:
//   the password      a scrypt hash; the cookie is keyed by a random secret of its own (config.password holds that key,
//                     so http.ts's cookie code is unchanged), rotated when the password changes
//   name and brand    the agent's name (UPA_AGENT_NAME) and a business brand pack (UPA_BUSINESS_BRAND_DIR): name + logo
//   engine            the harness the master runs on, Claude Code, Codex or Antigravity (config.ts oneEngine reads
//                     it at start; a switch restarts), each with its CLI's own sign-in (enginelogin.ts, claudelogin.ts)
//   voice             "in this browser" (the default: speech models run in the user's browser, web/browservoice.js, their
//                     weights mirrored in .one/voice-models, voicemodels.ts), "use my servers" (the default ASR and TTS
//                     services of the registry, oneservices.ts, with a voice picker and a Test) or off; and the
//                     vocabulary (names the recogniser should get right, vocabfix.ts)
//   services          Kriya's own registry (oneservices.ts, Settings → Models & services): speech, local models, embeddings,
//                     image generation…, written as a services file in the launchpad's format (UPA_SERVICES_FILE); the
//                     local models' use (onemodels.ts: workers when asked, all workers, or the main agent = the engine)
//   secrets           the user's own secrets for tools and sessions (UPA_SECRETS_FILE), write-only here
//   automations       the list, with Run now / Pause / Resume (the engine is the agent's own, automations.ts)
//   vault             the browser vault and one-time codes (onevault.ts: the launchpad's vault, hosted here)
//   phones            pairing the Kriya app (a QR code with a device token), the list, revoke (onephones.ts)
// Everything lives in $UPA_HOME/.one: 0700, files 0600, owned by the server's uid. The Claude sessions run as another
// user (`agent`), which can write $UPA_HOME and so could swap the folder for its own: the server trusts the folder and
// its files unless they belong to another account of this container (trustedOwner): `agent`, `nobody`… Docker's file
// sharing on a Mac (Docker Desktop, colima) doesn't keep the owner the server wrote: after a restart its own folder
// reads as the Mac user's (501), which no process in here can be, so that is no plant (before 0.4.8 every restart
// there moved the folder aside and the setup began again). Where even that can't be told (a chown that doesn't stick:
// ownersKept), the owner isn't asked at all. First run from another device needs the setup code, which only the log shows; on this
// machine itself it isn't asked (onethismachine.ts).

export const isOne = () => config.mode === 'one';
const dir = () => path.join(paths.home, '.one');
const file = (n: string) => path.join(dir(), n);
/** A file in the server's own folder (onevault.ts keeps the vault there). */
export const oneFile = file;
const myUid = () => process.getuid?.() ?? 0;

type Scrypt = { salt: string; hash: string; N: number };
type Voice = { url: string; typed: string; token?: string; voice?: string; language?: string };
interface OneState {
  version: 1;
  password: { scrypt: Scrypt } | null;
  cookieKey: string;
  name: string | null;
  setupDone: boolean;
  voice: { mode: 'unset' | 'off' | 'servers' | 'browser' | 'native'; asr: Voice | null; tts: Voice | null; browser?: BrowserVoice; native?: NativeVoiceConfig };
  /** Words speech recognition should get right (names, products), with what they may sound like. */
  vocab?: Term[];
  /**
   * Voice on "Voice servers" and the default speech-to-text or text-to-speech server down: that half runs in the
   * browser (its in-browser models) until the server is up again (0.4.7, U11). Missing: on (the default).
   */
  voiceFallback?: boolean;
  /** null: not chosen yet (the master runs on Claude Code). */
  engine: Engine | null;
  /**
   * The look the user picked (0.4.14, Settings → Appearance and the setup's first step): a UI_THEMES id. Missing:
   * never picked, and the pages follow the OS (an install from before 0.4.14 has none; its browser's own pick, kept in
   * that browser, is sent here once by the panel).
   */
  appearance?: { theme?: UiTheme };
  /** C2: Native shared folders persisted directly from Settings (applied live to UPA_FILE_ROOTS). */
  shares?: oneShares.NativeShare[];
  /**
   * SET2: the user's view preferences, per account (they follow the user to the phone). settingsMode: which Settings
   * the page shows, Express (plain business words) or Advanced (every technical control). Only the view changes.
   * Missing: never chosen (the page defaults to Express; an install set up since SET2 has 'express' written in).
   */
  prefs?: { settingsMode?: SettingsMode };
}
/** SET2: the two ways Settings shows itself (web/one/state.js modeOf). */
export const SETTINGS_MODES = ['express', 'advanced'] as const;
export type SettingsMode = (typeof SETTINGS_MODES)[number];
/** The themes (web/kit/theme.js MODES): 'system' follows the OS light / dark. */
export const UI_THEMES = ['system', 'light', 'dark', 'hc-light', 'hc-dark'] as const;
export type UiTheme = (typeof UI_THEMES)[number];
/** `service`: the llm service of a Local model engine (oneservices.ts). */
type Engine = { id: engines.EngineId; model: string; effort: string; service?: string };
/** Voice in the browser: the models (web/browservoicelib.js ids), where they run, and the turn-taking. */
export type BrowserVoice = { asr: string; tts: string; ttsVoice: string; device: 'auto' | 'webgpu' | 'wasm'; language: string; autoStop: boolean; handsFree: boolean };
export const BROWSER_DEFAULTS: BrowserVoice = { asr: DEFAULT_ASR, tts: DEFAULT_TTS, ttsVoice: '', device: 'auto', language: 'en', autoStop: false, handsFree: false };
export const NATIVE_VOICE_DEFAULTS: NativeVoiceConfig = { backend: 'auto', ep: 'auto', idleExitMin: 0, asr: DEFAULT_ASR, tts: 'auto', ttsVoice: '', language: 'en', autoStop: false, handsFree: false };
// The founder's decision (12 Dec 2026): a low-memory PC (the voice daemon's "low" profile, under 6 GB) sets up the
// smallest models. Speaking is 'auto' too now (it was the browser's DEFAULT_TTS, Supertonic 3, so 'auto' never reached
// the speaking model and oldwindows, 3.5 GB, set up Supertonic 3: NAT-VOX2's finding): the daemon's profile picks
// Kitten TTS nano there and Supertonic 3 elsewhere, as before. A model chosen in Settings → Voice wins.
export const nativeVoiceDefaults = (): NativeVoiceConfig => NATIVE_VOICE_DEFAULTS;

/** The native speaking model every native build before 0.5.0 saved as its default (the browser's DEFAULT_TTS then). */
export const OLD_NATIVE_TTS_DEFAULT = 'supertonic-3';
export const LOW_RAM_TTS_NOTICE = "Kriya switched the speaking voice to Kitten nano (23 MB) to suit this computer's memory; change it in Settings → Voice → Models.";

/**
 * RC 0.5.0 residual 3: a native install set up before 0.5.0 saved tts 'supertonic-3' (399 MB) once its voice settings
 * were written, the old default, so the new 'auto' (Kitten TTS nano, 23 MB, on a low-memory PC) never reached it. On
 * a low-memory PC (the voice daemon's "low" profile, under 6 GB) that saved old default goes back to 'auto', once,
 * unless the user picked it (ttsPicked, recorded from 0.5.0 on; one.json had no record before, so an unmarked
 * 'supertonic-3' is the old default). 'auto' afterwards: it never fires again; a later pick of Supertonic 3 is marked.
 */
export function settleLowRamTts(voice: OneState['voice'], lowRam: boolean): { voice: OneState['voice']; switched: boolean } {
  const n = voice.native;
  if (!lowRam || !n || n.tts !== OLD_NATIVE_TTS_DEFAULT || n.ttsPicked) return { voice, switched: false };
  return { voice: { ...voice, native: { ...n, tts: 'auto' } }, switched: true };
}

/** Things to say once in the chat when the server starts (main.ts posts them after the chat store is loaded). */
let startNotices: string[] = [];
export function takeNotices(): string[] {
  const n = startNotices;
  startNotices = [];
  return n;
}
/** The voice models changed at this start (settleLowRamTts): the setup runs again for them, once. */
let voiceSetupAgain = false;

/**
 * "Stop when I stop talking" is off for a new install (0.4.4, item U2), on before: an install set up earlier that never
 * chose keeps it on, one still in setup gets the new default. Written into one.json once, so it stays as chosen.
 */
export function settleAutoStop(voice: OneState['voice'] | undefined, setupDone: boolean): OneState['voice'] {
  const v = voice ?? { mode: 'unset', asr: null, tts: null };
  if (typeof v.browser?.autoStop === 'boolean') return v;
  return { ...v, browser: { ...(v.browser ?? {}), autoStop: setupDone } as BrowserVoice };
}

/**
 * Speech-to-text in the browser: a new install gets 'auto' (0.4.8: the model recommended for each browser,
 * browservoicelib recommendAsr: Moonshine base, or Fluid Speech Mini on a Mac with Apple silicon); an install set up
 * before that never chose keeps what it had, Moonshine base (on a Mac, Settings shows "a better model is
 * available"). Written once; 'auto' follows the rule of the version that runs, a model chosen by hand is kept.
 */
export function settleAsr(voice: OneState['voice'], setupDone: boolean): OneState['voice'] {
  if (!setupDone || typeof voice.browser?.asr === 'string') return voice;
  // Voice off (0.4.9 R2: chosen in setup, which wrote no model) never used the browser's models: it keeps 'auto'.
  return { ...voice, browser: { ...(voice.browser ?? {}), asr: voice.mode === 'off' ? DEFAULT_ASR : BASE_ASR } as BrowserVoice };
}

let st: OneState | null = null;
let setupCode = '';
let readyHooks: (() => void)[] = [];
/** The services file the environment gave (before applyVoice points UPA_SERVICES_FILE at our own). */
let envServicesFile = '';
let signedInHooks: (() => void)[] = [];
/** L4: per-boot loopback shutdown token written to .one/shutdown.token (0600) in native mode for graceful stop. */
let shutdownToken = '';
let shutdownHandler: (() => void) | null = null;
export function registerShutdownHandler(fn: (() => void) | null): void {
  shutdownHandler = fn;
}
function ensureShutdownToken(): string {
  if (!shutdownToken) shutdownToken = crypto.randomBytes(24).toString('hex');
  try {
    const f = path.join(dir(), 'shutdown.token');
    fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, shutdownToken + '\n', { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch {}
  return shutdownToken;
}
function validShutdownToken(given: string): boolean {
  if (!shutdownToken || !given) return false;
  const a = Buffer.from(shutdownToken);
  const b = Buffer.from(given.trim());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- pure helpers (tests import these)

/** Does the data folder's file system keep the owner a file was written with? (ensureDir finds out at start) */
let ownersKept = true;
/** Did this start move the folder aside (it wasn't ours)? The setup page then says why it starts again. */
let movedAside = '';
/** Did this start bring back a setup an earlier version moved aside? (its engine may need a restart: init) */
let recovered = false;
/** Is this folder or file the server's own (server/ownfile.ts: not another account's of this container)? */
export const trustedOwner = (s: fs.Stats, uid = myUid(), kept = ownersKept, users: Set<number> = accounts()) => ownTrusted(s, uid, kept, users);

/**
 * Does the file system at `parent` keep owners? The entrypoint asks as root (it chowns a file and reads the owner back:
 * KRIYA_ONE_OWNERS=lost when it didn't stick); here a file this server writes must read back as its own.
 */
export function probeOwners(parent: string, uid = myUid(), env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.KRIYA_ONE_OWNERS === 'lost') return false;
  // A file and a folder: colima's virtiofs on a Mac keeps a file's owner but reads every folder as root's.
  const f = path.join(parent, `.one-owner-probe-${process.pid}`);
  const d = `${f}.d`;
  try {
    fs.writeFileSync(f, '', { mode: 0o600 });
    fs.mkdirSync(d, { mode: 0o700 });
    return disk.lstat(f).uid === uid && disk.lstat(d).uid === uid;
  } catch {
    return true; // can't tell: the strict check stays
  } finally {
    fs.rmSync(f, { force: true });
    fs.rmSync(d, { recursive: true, force: true });
  }
}

const savedPassword = (folder: string) => {
  try {
    const s = disk.lstat(path.join(folder, 'one.json'));
    if (!s.isFile()) return false;
    return !!JSON.parse(fs.readFileSync(path.join(folder, 'one.json'), 'utf8'))?.password?.scrypt;
  } catch {
    return false;
  }
};

/**
 * Kriya One before 0.4.8 on a Mac: each restart found the folder "not its own" and moved it to .one.untrusted-<ms>, so
 * the setup began again. While the folder in use has no password yet, the newest folder moved aside that this version
 * trusts (trustedOwner: never one of another account of the container) and that has a password comes back; the one in
 * use is kept as .one.replaced-<ms>.
 */
export function recoverMovedAside(d: string, trust: (s: fs.Stats) => boolean = (s) => trustedOwner(s)): string {
  if (savedPassword(d)) return '';
  const parent = path.dirname(d);
  const base = path.basename(d);
  let names: string[] = [];
  try {
    names = fs.readdirSync(parent);
  } catch {
    return '';
  }
  const re = new RegExp(`^${base.replace(/\./g, '\\.')}\\.untrusted-(\\d+)$`);
  const asides = names.filter((n) => re.test(n)).sort((a, b) => Number(b.match(re)![1]) - Number(a.match(re)![1]));
  for (const n of asides) {
    const from = path.join(parent, n);
    try {
      const st = disk.lstat(from);
      if (!st.isDirectory() || !trust(st) || !savedPassword(from)) continue;
      if (fs.existsSync(d)) fs.renameSync(d, `${d}.replaced-${Date.now()}`);
      fs.renameSync(from, d);
      return from;
    } catch {
      continue;
    }
  }
  return '';
}

/** A URL as the user typed it, as this server must call it: an address saved by an older version that named this computer host.docker.internal is 127.0.0.1. */
export function effectiveUrl(typed: string): string {
  const u = new URL(typed.trim());
  if (['host.docker.internal', 'host.containers.internal', 'gateway.docker.internal'].includes(u.hostname)) u.hostname = '127.0.0.1';
  return u.toString().replace(/\/+$/, '');
}

// ---------------------------------------------------------------- the folder

/**
 * The server's own folder at start: is the file system keeping owners (probeOwners), a setup an earlier version moved
 * aside to bring back (recoverMovedAside), a folder that isn't ours to move aside; then made 0700, its files 0600.
 */
export function ensureDir(d = dir(), env: NodeJS.ProcessEnv = process.env): { ownersKept: boolean; recovered: string; movedAside: string } {
  ownersKept = probeOwners(path.dirname(d), myUid(), env);
  setOwnersKept(ownersKept);
  if (!ownersKept) console.log(`kriya-one: ${path.dirname(d)} doesn't keep file owners: ${d} is trusted without the owner check`);
  const back = recoverMovedAside(d);
  recovered = !!back;
  if (back) console.log(`kriya-one: ${back} (moved aside by an earlier version at a restart) is back as ${d}: the setup made before is kept`);
  let aside = '';
  try {
    const s = disk.lstat(d);
    if (!s.isDirectory() || !trustedOwner(s)) {
      aside = `${d}.untrusted-${Date.now()}`;
      // A mount point (.one on a Docker volume: install.sh on Docker Desktop) can't be renamed (EBUSY): its contents
      // move aside instead and the folder stays.
      const mount = s.isDirectory() && s.dev !== disk.lstat(path.dirname(d)).dev;
      try {
        if (mount) throw Object.assign(new Error('mount point'), { code: 'EBUSY' });
        fs.renameSync(d, aside);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EBUSY' || !s.isDirectory()) throw e;
        fs.mkdirSync(aside, { mode: 0o700 });
        // Copied, then removed: the mount is another file system (a rename across it is EXDEV).
        for (const f of fs.readdirSync(d)) {
          fs.cpSync(path.join(d, f), path.join(aside, f), { recursive: true, verbatimSymlinks: true });
          fs.rmSync(path.join(d, f), { recursive: true, force: true });
        }
      }
      movedAside = aside;
      console.error(`kriya-one: ${d} was not this server's own folder (owner uid ${s.uid}, this server is ${myUid()}); moved it to ${aside} and started a new one (first-run setup again)`);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  // A folder or file that reads as another owner (a Mac's file sharing) may not take a mode from us: not a reason to stop.
  const chmod = (p: string, m: number) => {
    try {
      fs.chmodSync(p, m);
    } catch (e) {
      if (disk.lstat(p).uid === myUid()) throw e;
    }
  };
  chmod(d, 0o700);
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    const s = disk.lstat(p);
    if (s.isFile() && trustedOwner(s)) chmod(p, 0o600);
  }
  return { ownersKept, recovered: back, movedAside: aside };
}

/** A file of ours as JSON, or null (missing, broken, or not ours). */
export function readOwn<T>(name: string): T | null {
  try {
    const p = file(name);
    const s = disk.lstat(p);
    if (!s.isFile() || !trustedOwner(s)) {
      console.error(`kriya-one: ${p} is not this server's own file; ignored`);
      return null;
    }
    return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeOwn(name: string, data: unknown) {
  const p = file(name);
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, p);
  settingsSaved();
}
/** Settings pages that are open hear of it, once for a row of writes. */
let savedSoon: NodeJS.Timeout | null = null;
export function settingsSaved() {
  savedSoon ??= setTimeout(() => ((savedSoon = null), bus.publish({ type: 'settings' })), 60);
  savedSoon.unref?.();
}

const save = () => writeOwn('one.json', st);
const state = (): OneState => {
  if (!st) throw new Error('kriya-one: init() first');
  return st;
};

// ---------------------------------------------------------------- boot

/** The engine registry's checks (at start, then every 15 minutes): once the agents start (main.ts). */
export const startEngines = () => isOne() && engineRegistry.start();

let masterWithoutCli = false;
/**
 * Before the master starts (main.ts): the engines' CLIs Kriya One doesn't ship (engineinstall.ts), for the engine the
 * assistant runs on, the engines workers use by default and every engine used before. When the master's own could not
 * be installed (offline), it is tried again every 10 minutes and the master restarts once it is there.
 */
export async function ensureEngineClis() {
  if (!isOne()) return;
  const running = runningEngine().id;
  const workers = Object.values(engineRegistry.settings().workerDefaults).map((d) => d!.engine);
  await engineInstall.ensureAtStart({ engine: running, workerEngines: workers });
  const own = engineInstall.cliFor(running);
  masterWithoutCli = !!own && engineInstall.status(own).state !== 'installed' && engineInstall.status(own).state !== 'outdated';
  const left = engineInstall.CLIS.filter((id) => ['offline', 'failed'].includes(engineInstall.status(id).state));
  if (left.length) engineInstall.retryLater(left);
}
engineInstall.onChange((id, s) => {
  if (!isOne() || s.state !== 'installed') return;
  // ENGINE-CLI1: installed after setup was finished (the person was signed in already): the master starts on its path.
  resolveEngineBins();
  void engineRegistry.refresh(`${s.label} installed`, { fresh: true });
  if (masterWithoutCli && engineInstall.cliFor(runningEngine().id) === id && state().setupDone) {
    masterWithoutCli = false;
    for (const fn of signedInHooks) fn();
  }
});

/** Before anything reads the config (main.ts): the cookie key, and the env the rest of the server reads. */
export function init() {
  if (!isOne()) return;
  ensureDir();
  const saved = readOwn<OneState>('one.json');
  // A one.json that is there but not read (not ours, or broken) is kept aside, never written over.
  if (!saved && fs.existsSync(file('one.json'))) {
    const aside = `${file('one.json')}.unread-${Date.now()}`;
    fs.renameSync(file('one.json'), aside);
    console.error(`kriya-one: ${file('one.json')} could not be used; kept as ${aside} (first-run setup again)`);
  }
  st = {
    version: 1,
    password: saved?.password?.scrypt ? saved.password : null,
    cookieKey: typeof saved?.cookieKey === 'string' && saved.cookieKey.length >= 32 ? saved.cookieKey : crypto.randomBytes(32).toString('base64url'),
    name: typeof saved?.name === 'string' ? saved.name : null,
    setupDone: saved?.setupDone === true && !!saved?.password,
    voice: settleAsr(settleAutoStop(saved?.voice, saved?.setupDone === true && !!saved?.password), saved?.setupDone === true && !!saved?.password),
    ...(saved?.voiceFallback === false ? { voiceFallback: false } : {}),
    ...(Array.isArray(saved?.vocab) ? { vocab: saved.vocab } : {}),
    engine: saved?.engine && engines.isEngine(saved.engine.id) ? { id: saved.engine.id, model: String(saved.engine.model ?? ''), effort: String(saved.engine.effort ?? ''), ...(saved.engine.id === 'local' && typeof saved.engine.service === 'string' ? { service: saved.engine.service } : {}) } : null,
    // The user's theme (0.4.14): kept across restarts; one that isn't a UI_THEMES id is dropped (Follow my system).
    ...((UI_THEMES as readonly unknown[]).includes(saved?.appearance?.theme) ? { appearance: { theme: saved!.appearance!.theme as UiTheme } } : {}),
    ...(Array.isArray(saved?.shares) ? { shares: saved.shares } : {}),
    // SET2: Express or Advanced Settings, kept for the user; anything else is dropped (the page then shows Express).
    ...((SETTINGS_MODES as readonly unknown[]).includes(saved?.prefs?.settingsMode) ? { prefs: { settingsMode: saved!.prefs!.settingsMode as SettingsMode } } : {}),
  };
  if (isNativeRuntime()) {
    const low = settleLowRamTts(st.voice, detectProfile().id === 'low');
    if (low.switched) {
      st.voice = low.voice;
      voiceSetupAgain = true;
      console.log(`kriya-one: voice: the speaking model saved as the old default (${OLD_NATIVE_TTS_DEFAULT}) is now auto (Kitten TTS nano) on this low-memory computer`);
      if (st.voice.mode === 'native') startNotices.push(LOW_RAM_TTS_NOTICE);
    }
  }
  envServicesFile = process.env.UPA_SERVICES_FILE ?? '';
  save();
  onePhones.init({ read: readOwn, write: writeOwn });
  // Settings → Meeting Coach (coach.ts, MC1): paired Macs in .one/coach.json, packs and sessions in .one/coach/.
  coach.init({ read: readOwn, write: writeOwn, dir }, { displayName: () => ((process.env.KRIYA_ONE_DISPLAY_NAME ?? '').trim() ? `Kriya One · ${process.env.KRIYA_ONE_DISPLAY_NAME!.trim().slice(0, 30)}` : 'Kriya One') });
  // Settings → Devices → Telegram (telegram.ts): the bot token and the paired chat in .one/telegram.json; polls if on.
  companion.init({ read: readOwn, write: writeOwn }); // Companion (Beta): .one/companion.json
  sdk.init({ read: readOwn, write: writeOwn }); // Settings → Sign-ins → Connected apps: .one/sdk.json (no key in it)
  appMic.init({ read: readOwn, write: writeOwn }); // the installed apps that may use the microphone: .one/appmic.json
  universe.init({ read: readOwn, write: writeOwn }); // The OS view: .one/universe.json
  osDesk.init({ read: readOwn, write: writeOwn }); // its desktop, and the view Kriya opens in: .one/osdesk.json
  Object.assign(universe.fileHooks, { route: universeFiles.route, resolve: universeFiles.resolve }); // the files its apps open
  telegram.init({ read: readOwn, write: writeOwn });
  // Settings → Accounts → GitHub (githubaccount.ts, GH1/GH2): GitHub CLI's sign-in in .one/gh (GH_CONFIG_DIR, 0700),
  // who is signed in in .one/github.json; never a token in a view.
  githubAccount.init({ read: readOwn, write: writeOwn, remove: (n) => fs.rmSync(file(n), { force: true }), ghDir: path.join(dir(), 'gh') });
  // Settings → Sign-ins → Email (mailaccounts.ts, MAIL1): the mail accounts added there, in .one/mail.json.
  mailAccounts.init({ read: readOwn, write: writeOwn });
  config.password = st.cookieKey;
  process.env.UPA_SECRETS_FILE = file('secrets.json');
  process.env.UPA_BUSINESS_BRAND_DIR = path.join(dir(), 'brand');
  syncDesignTokens();
  applyName();
  hooks.init({ read: readOwn, write: writeOwn });
  oneSkills.init({ read: readOwn, write: writeOwn });
  memcap.init({ read: readOwn, write: writeOwn }); // the memory index's limit: .one/memory.json
  // PUB1 ("Put it online", publish.ts): Firebase & GCP sign-in (server-only in .one/publish*), tier wizard, deployed sites.
  publish.init({ read: readOwn, write: writeOwn, dir });
  // Settings → Sign-ins → Google Cloud CLI (gcloudaccount.ts): who is signed in in .one/gcloud.json, the sign-in sealed in .one/gcloud-secrets.json.
  gcloudAccount.init({ read: readOwn, write: writeOwn, remove: (n) => fs.rmSync(file(n), { force: true }), dir });
  https.init({ read: readOwn, write: writeOwn, dir });
  codetools.init({ read: readOwn, write: writeOwn });
  filesearch.init({ read: readOwn, write: writeOwn });
  // The registry (oneservices.ts → firewall.json) is the one source of the host ports services need; the Network card shows them.
  oneNetwork.init({ read: readOwn, write: writeOwn });
  applyHttps();
  oneShares.init({
    readShares: () => state().shares ?? [],
    writeShares: (list) => {
      state().shares = list;
      save();
    },
  });
  modelSwap.init({ read: readOwn, write: writeOwn });
  voiceModels.setRoot(path.join(dir(), 'voice-models'));
  voiceRuntime.setRoot(path.join(dir(), 'voice-runtime'));
  // The registry: one.json's voice servers move into it once (they stay in one.json too, for a rollback).
  oneServices.init({ read: readOwn, write: writeOwn, remove: (n) => fs.rmSync(file(n), { force: true }), effectiveUrl: (t) => effectiveUrl(t), apply: applyVoice, restart: () => false, closed: () => false, oldVoice: () => state().voice, speechUnused: () => speechUnused() });
  oneModels.init({ read: readOwn, write: writeOwn });
  // Settings → Engines (0.4.5): the engines signed in here, the machines' engines, workers' defaults per kind of task.
  engineRegistry.init({ read: readOwn, write: writeOwn, models: (id) => engineModels(id) });
  // EN1: open-source engines (a harness × a model of Models & services), Settings → Engines → Open source.
  ossEngines.init({ read: readOwn, write: writeOwn });
  applyVoice();
  voiceSwap.resume(nativeVoice(), browserVoice() ?? voiceFallbackCfg(), applyVoice);
  oneServices.resumeModels();
  captureConsoleLogs();
  // Bug 3: In Kriya Native, apply .one/one.json's saved engine + resolved CLI binaries before master starts.
  if (isNative()) {
    ensureShutdownToken();
    applySavedEngineToRuntime(st.engine);
  }
  // UX-SETUP1: On fresh native boot, kick off quiet, idempotent background native voice bootstrap (never blocks boot or chat).
  if (isNativeRuntime() && process.env.UPA_NO_AGENTS !== '1' && process.env.KRIYA_VOICE_AUTO_SETUP !== '0') {
    const force = voiceSetupAgain;
    voiceSetupAgain = false;
    setTimeout(() => void triggerAutoSetupNativeVoice({ force }), 1500).unref();
  }
  // The kriya-one command (services, voice): the same calls as Settings, over a socket only this uid can open.
  if (process.env.KRIYA_ONE_CLI !== '0') void oneCli.serve(cliRoute);
  void migrateVocab().catch((e) => console.error(`kriya-one: vocabulary: ${(e as Error).message}`));
  void applyPreset();
  // A setup brought back (recoverMovedAside) after config.ts read the engine: start again on the one it chose, once (L6).
  if (recovered && st.setupDone && engineRestart()) {
    if (isNative()) {
      applySavedEngineToRuntime(st.engine);
      if (engineRestart()) {
        console.log(`kriya-one: the setup brought back runs on ${engines.LABEL[chosenEngine().id]}: restarting onto it`);
        restartSelf('onto the recovered setup engine');
      }
    }
  }
  if (!st.password) {
    const given = (process.env.KRIYA_ONE_SETUP_CODE ?? '').trim().toUpperCase();
    setupCode = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(given) ? given : newCode();
    // On this machine (KRIYA_ONE_URL), and from other devices when the public address is known (KRIYA_ONE_PUBLIC_URL,
    // or the HTTPS one kriya-native.sh reported): install.sh reads the code from this line.
    const url = https.localUrl();
    const pub = https.publicUrl();
    // On this computer the setup page doesn't ask for it (onethismachine.ts). Another device needs it.
    const other = pub !== url ? `${pub}/setup?code=${setupCode}` : `/setup?code=${setupCode}`;
    console.log(`kriya-one: first-run setup code: ${setupCode}  (open ${url}/setup on this machine: no code needed; from other devices ${other})`);
  }
}

/** Is this request from the machine Kriya One runs on? (logged once per answer, for a Mac's Docker networking) */
const seenWhere = new Set<string>();
function thisMachine(req: http.IncomingMessage): boolean {
  const v = fromThisMachine(req);
  const k = `${v.local}:${v.why}`;
  if (!seenWhere.has(k) && seenWhere.size < 20) {
    seenWhere.add(k);
    console.log(`kriya-one: setup asked ${v.local ? 'from this machine' : 'from another device'}: ${v.why}${v.local ? '' : ' (the setup code is needed)'}`);
  }
  return v.local;
}

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(8);
  const s = [...b].map((x) => A[x % A.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

export const pending = () => isOne() && !state().password;
export const setupDone = () => isOne() && state().setupDone;

/** main.ts: start the master and the workers once setup is finished (at once when it is). */
export function whenReady(fn: () => void) {
  if (!isOne() || state().setupDone) return fn();
  readyHooks.push(fn);
}
/** main.ts: what to do when Claude has just been signed in (restart the master on the new login). */
export const onSignedIn = (fn: () => void) => void signedInHooks.push(fn);

function applyName() {
  const n = state().name;
  if (n) {
    process.env.UPA_AGENT_NAME = n;
    config.agentName = n;
  }
}

/** V2 Native background voice settings in effect: active only in native runtime (never in container mode). */
export function nativeVoice(): NativeVoiceConfig | null {
  if (!isNativeRuntime()) return null;
  const v = state().voice;
  if (v.mode === 'native' || (v.mode === 'unset' && !envServicesFile && !config.asrUrl && !config.ttsUrl)) {
    return { ...nativeVoiceDefaults(), ...(v.native ?? {}) };
  }
  return null;
}

/** Quiet, non-blocking, idempotent background native voice bootstrap (UX-SETUP1). */
export function triggerAutoSetupNativeVoice(opts: { force?: boolean } = {}) {
  if (!isNativeRuntime() || process.env.KRIYA_VOICE_AUTO_SETUP === '0') {
    return Promise.resolve(voiceHost.autoSetupStatus(st ? file('voice-autosetup.json') : undefined));
  }
  return autoSetupNativeVoice({
    stateFile: file('voice-autosetup.json'),
    force: opts.force,
    onEnableNative: () => {
      if (!st) return;
      // Respect explicit user choice (off / browser / servers); auto-enable when unset or already native.
      if (st.voice.mode === 'unset' || st.voice.mode === 'native') {
        st.voice = {
          ...st.voice,
          mode: 'native',
          native: { ...nativeVoiceDefaults(), ...(st.voice.native ?? {}), backend: 'auto' },
        };
        save();
        applyVoice();
      }
    },
  }).catch((e) => {
    console.error(`kriya-one: native voice auto-setup: ${(e as Error).message}`);
    return voiceHost.autoSetupStatus(file('voice-autosetup.json'));
  });
}

/** The browser settings in effect: saved ones over the defaults; null unless voice is in the browser. */
export function browserVoice(): BrowserVoice | null {
  if (nativeVoice()) return null;
  const v = state().voice;
  // Not chosen yet: in the browser (the default in container mode), unless a services file from the environment says otherwise.
  if (v.mode === 'browser' || (v.mode === 'unset' && !envServicesFile && !config.asrUrl && !config.ttsUrl)) return { ...BROWSER_DEFAULTS, ...(v.browser ?? {}) };
  return null;
}

/**
 * Why the registry's speech services (asr, tts) are not used now, or null while voice uses them (oneservices.ts: such
 * an entry isn't health-checked and its card says "Not used: …"; servicesJson leaves it out, so its port is closed).
 */
export function speechUnused(v: OneState['voice'] = state().voice): string | null {
  if (v.mode === 'servers') return null;
  if (v.mode === 'off') return 'voice is off';
  if (v.mode === 'native' || (v.mode === 'unset' && nativeVoice())) return 'voice is set to “Native background service”';
  if (v.mode === 'browser' || (v.mode === 'unset' && browserVoice())) return 'voice is set to “In this browser”';
  return null;
}

/** The HTTPS address (if any) the voice hint and the panel link to (config.httpsUrl, as UPA_HTTPS_URL does). */
function applyHttps() {
  const u = https.panelUrl();
  config.httpsUrl = u || process.env.UPA_HTTPS_URL || '';
}

/**
 * The services file (server/services.ts reads it) from the registry: every enabled service, the speech ones only while
 * voice is on "use my servers" (their defaults are what voice uses); and the firewall file with their addresses.
 * Not chosen yet: the speech servers of the environment (UPA_ASR_URL / UPA_TTS_URL), as before the registry.
 */
function applyVoice() {
  const v = state().voice;
  config.nativeVoice = nativeVoice();
  // While a newly chosen model downloads, the browsers keep the one before (voiceswap.ts).
  const [bv, fb] = [browserVoice(), voiceFallbackCfg()];
  config.browserVoice = bv && voiceSwap.browserUse(bv);
  config.voiceFallback = fb && voiceSwap.browserUse(fb);
  if (config.nativeVoice) voiceHost.setActiveBackend(config.nativeVoice.backend);
  const out = oneServices.servicesJson(v.mode === 'servers');
  if (v.mode === 'unset') {
    if (config.asrUrl) out.services.asr ??= { kind: 'asr', label: 'speech-to-text', url: config.asrUrl, health_path: '/health', default: true };
    if (config.ttsUrl) out.services.tts ??= { kind: 'tts', label: 'text-to-speech', url: config.ttsUrl, health_path: '/health', default: true };
  }
  writeOwn('services.json', out);
  process.env.UPA_SERVICES_FILE = file('services.json');
  config.ttsVoice = (v.mode === 'servers' && oneServices.defaultOf('tts')?.voice) || process.env.UPA_TTS_VOICE || '';
}

// ---------------------------------------------------------------- the password

const SCRYPT_N = 16384;
function hash(pw: string, salt = crypto.randomBytes(16).toString('base64url'), N = SCRYPT_N): Scrypt {
  return { salt, N, hash: crypto.scryptSync(pw, salt, 32, { N, r: 8, p: 1 }).toString('base64url') };
}

/** The login form's check (http.ts /login). */
export function checkPassword(pw: string): boolean {
  const p = state().password?.scrypt;
  if (!p || typeof pw !== 'string' || pw.length > 200) return false;
  const want = Buffer.from(p.hash, 'base64url');
  const got = crypto.scryptSync(pw, p.salt, want.length, { N: p.N, r: 8, p: 1 });
  return crypto.timingSafeEqual(want, got);
}

function setPassword(pw: unknown) {
  if (typeof pw !== 'string' || pw.length < 8) throw new OneError('the password is at least 8 characters');
  if (pw.length > 200) throw new OneError('the password is at most 200 characters');
  const s = state();
  s.password = { scrypt: hash(pw) };
  s.cookieKey = crypto.randomBytes(32).toString('base64url'); // every browser signed in before is signed out
  config.password = s.cookieKey;
  save();
}

// ---------------------------------------------------------------- name and brand

export class OneError extends Error {
  status: number;
  /** For the page: 'panel-token' is a change with a token the server doesn't know (web/one/core.js reloads for a new
   * one); 'panel-none' one from a page that never had a token (read-only there: panelauth.SETTINGS_REFUSED). */
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

function checkLine(v: unknown, what: string, max: number, required: boolean): string | null {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!s) {
    if (required) throw new OneError(`the ${what} is required`);
    return null;
  }
  if (s.length > max) throw new OneError(`the ${what} is at most ${max} characters`);
  if (/[\u0000-\u001f\u007f<>]/.test(s)) throw new OneError(`the ${what} has characters it cannot use`);
  return s;
}

type BrandPack = { org?: string; logo?: Record<string, string | null>; logoChip?: boolean; favicon?: string; kriyaOne?: { logo: string | null } };
const brandDir = () => path.join(dir(), 'brand');
function readBrand(): BrandPack {
  try {
    return JSON.parse(fs.readFileSync(path.join(brandDir(), 'brand.json'), 'utf8'));
  } catch {
    return {};
  }
}
function writeBrand(org: string | null, logo: string | null) {
  fs.mkdirSync(brandDir(), { recursive: true, mode: 0o700 });
  const pack: BrandPack = {};
  if (org) pack.org = org;
  if (logo) {
    // One logo for light and dark: on dark surfaces it sits on a light tile (as the launchpad's business brand does).
    pack.logo = { mark: logo, markDark: logo, lockup: null, lockupDark: null };
    pack.logoChip = true;
    pack.favicon = logo;
  }
  pack.kriyaOne = { logo };
  const tmp = path.join(brandDir(), `.brand.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(pack, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, path.join(brandDir(), 'brand.json'));
  for (const f of fs.readdirSync(brandDir())) if (f !== 'brand.json' && f !== 'DESIGN.md' && f !== 'design-tokens.json' && f !== logo && !f.startsWith('.')) fs.rmSync(path.join(brandDir(), f), { force: true });
}

function designMdPath() {
  return path.join(brandDir(), 'DESIGN.md');
}

function designTokensPath() {
  return path.join(paths.home, DESIGN_TOKENS_FILE);
}

function legacyDesignTokensPath() {
  return path.join(brandDir(), DESIGN_TOKENS_FILE);
}

/** Ensure <agentHome>/design-tokens.json matches .one/brand/DESIGN.md at start (or is removed if missing/unusable). */
function syncDesignTokens() {
  fs.rmSync(legacyDesignTokensPath(), { force: true });
  try {
    const raw = fs.readFileSync(designMdPath(), 'utf8');
    if (!fs.existsSync(path.join(brandDir(), 'brand.json'))) writeBrand(null, null);
    const tokens = extractDesignTokens(raw);
    if (!hasDesignTokens(tokens)) {
      fs.rmSync(designTokensPath(), { force: true });
      return;
    }
    const rawMtime = fs.statSync(designMdPath()).mtimeMs;
    const tokPath = designTokensPath();
    if (!fs.existsSync(tokPath) || fs.statSync(tokPath).mtimeMs < rawMtime) {
      fs.mkdirSync(paths.home, { recursive: true, mode: 0o700 });
      const tmpTok = path.join(paths.home, `.${DESIGN_TOKENS_FILE}.${process.pid}.tmp`);
      fs.writeFileSync(tmpTok, JSON.stringify(tokens, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmpTok, tokPath);
    }
  } catch {
    fs.rmSync(designTokensPath(), { force: true });
  }
}

function readDesignMdInfo(): { present: true; bytes: number; name: string | null; usable: boolean } | null {
  try {
    const raw = fs.readFileSync(designMdPath(), 'utf8');
    const parsed = parseDesignMd(raw);
    const usable = hasDesignTokens(extractDesignTokens(raw));
    return { present: true, bytes: Buffer.byteLength(raw, 'utf8'), name: parsed.name, usable };
  } catch {
    return null;
  }
}

function setDesignMd(body: Buffer) {
  let clean: ReturnType<typeof validateDesignMd>;
  try {
    clean = validateDesignMd(body);
  } catch (e) {
    throw new OneError((e as Error).message);
  }
  fs.mkdirSync(brandDir(), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(path.join(brandDir(), 'brand.json'))) writeBrand(null, null);
  const tmpRaw = path.join(brandDir(), `.DESIGN.md.${process.pid}.tmp`);
  fs.writeFileSync(tmpRaw, clean.text, { mode: 0o600 });
  fs.renameSync(tmpRaw, designMdPath());
  fs.rmSync(legacyDesignTokensPath(), { force: true });
  if (hasDesignTokens(clean.tokens)) {
    fs.mkdirSync(paths.home, { recursive: true, mode: 0o700 });
    const tmpTok = path.join(paths.home, `.${DESIGN_TOKENS_FILE}.${process.pid}.tmp`);
    fs.writeFileSync(tmpTok, clean.tokensJson, { mode: 0o600 });
    fs.renameSync(tmpTok, designTokensPath());
  } else {
    fs.rmSync(designTokensPath(), { force: true });
  }
}

function removeDesignMd() {
  fs.rmSync(designMdPath(), { force: true });
  fs.rmSync(designTokensPath(), { force: true });
  fs.rmSync(legacyDesignTokensPath(), { force: true });
}

function setBrand(b: { name?: unknown; org?: unknown }) {
  const name = checkLine(b.name, 'name', 40, true)!;
  const org = checkLine(b.org, 'business name', 60, false);
  state().name = name;
  save();
  applyName();
  oneHosts.nameChanged();
  writeBrand(org, readBrand().kriyaOne?.logo ?? null);
}

const IMAGE: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  'image/png': { ext: 'png', magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/jpeg': { ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', magic: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
};
const LOGO_MAX = 2 * 1024 * 1024;

const SVG_MAX = 512 * 1024;
const looksSvg = (type: string, body: Buffer) => type === 'image/svg+xml' || /^\s*(?:<\?xml|<!--|<svg|<!DOCTYPE svg)/i.test(body.subarray(0, 256).toString('utf8').replace(/^\uFEFF/, ''));

/**
 * An SVG logo, rebuilt by the launchpad's sanitizer (svgsafe.ts, the same file): scripts, event handlers, foreign
 * content and outside references never survive. What's left must still draw something and have a size.
 */
export function cleanSvgLogo(body: Buffer): Buffer {
  if (!body.length || body.length > SVG_MAX) throw new OneError('an SVG logo is at most 512 KB');
  let svg: string;
  try {
    svg = sanitizeSvg(body);
  } catch (e) {
    if (e instanceof SvgError) throw new OneError(`that SVG can't be used: ${e.message}`);
    throw e;
  }
  if (!svgSize(svg)) throw new OneError('the SVG needs a viewBox or a width and height');
  if (!/<(?:path|rect|circle|ellipse|line|polyline|polygon|text|image|use)\b/i.test(svg)) throw new OneError('the SVG has nothing left to draw once cleaned');
  return Buffer.from(svg);
}

function setLogo(type: string, body: Buffer) {
  const mime = type.split(';')[0]!.trim().toLowerCase();
  let ext: string;
  if (looksSvg(mime, body)) {
    body = cleanSvgLogo(body);
    ext = 'svg';
  } else {
    const t = IMAGE[mime];
    if (!t) throw new OneError('the logo is an SVG, PNG, JPEG or WebP image');
    if (!body.length || body.length > LOGO_MAX) throw new OneError('the logo is at most 2 MB');
    if (!t.magic(body)) throw new OneError(`that file is not a ${t.ext.toUpperCase()} image`);
    ext = t.ext;
  }
  fs.mkdirSync(brandDir(), { recursive: true, mode: 0o700 });
  const name = `logo-${crypto.createHash('sha256').update(body).digest('hex').slice(0, 12)}.${ext}`;
  fs.writeFileSync(path.join(brandDir(), name), body, { mode: 0o600 });
  writeBrand(readBrand().org ?? null, name);
}

// ---------------------------------------------------------------- voice

type ServerIn = { id?: unknown; url?: unknown; token?: unknown; voice?: unknown; model?: unknown; protocol?: unknown; language?: unknown };
function checkServer(s: ServerIn | undefined, what: string, old: Voice | null): Voice | null {
  // A service of the registry by its id (the voice card's picker).
  if (s && typeof s.id === 'string' && s.id && (s.url === undefined || s.url === null || s.url === '')) {
    const e = oneServices.get(s.id);
    if (!e) throw new OneError(`no ${what} service ${s.id}`, 404);
    const voice = s.voice === undefined ? e.voice : s.voice === null || s.voice === '' ? undefined : checkLine(s.voice, 'voice', 60, false) ?? undefined;
    const language = s.language === undefined ? e.language : s.language === null || s.language === '' ? undefined : checkLine(s.language, 'language', 20, false) ?? undefined;
    return { url: e.url, typed: e.typed, ...(e.token ? { token: e.token } : {}), ...(voice ? { voice } : {}), ...(language ? { language } : {}) };
  }
  if (!s || s.url === undefined || s.url === null || String(s.url).trim() === '') return null;
  const typed = String(s.url).trim();
  let url: string;
  try {
    if (!/^https?:\/\//i.test(typed)) throw new Error();
    url = effectiveUrl(typed);
  } catch {
    throw new OneError(`the ${what} address is an http:// or https:// URL`);
  }
  // A token left out keeps the one saved for the same address; an empty one clears it.
  const token = s.token === undefined ? (old && old.url === url ? old.token : undefined) : String(s.token).trim() || undefined;
  if (token && (token.length > 4096 || /\s/.test(token))) throw new OneError(`the ${what} token has characters it cannot use`);
  const voice = s.voice === undefined || s.voice === null || s.voice === '' ? undefined : checkLine(s.voice, 'voice', 60, false) ?? undefined;
  const language = s.language === undefined || s.language === null || s.language === '' ? undefined : checkLine(s.language, 'language', 20, false) ?? undefined;
  return { url, typed, ...(token ? { token } : {}), ...(voice ? { voice } : {}), ...(language ? { language } : {}) };
}

const auth = (v: Voice): Record<string, string> => (v.token ? { authorization: `Bearer ${v.token}` } : {});
const why = (e: unknown, v: Voice) => ((e as Error).name === 'TimeoutError' ? `no answer from ${v.typed} in time` : `not reachable at ${v.typed}`);

/** A silent second of 16 kHz WAV, for an ASR test without a TTS. */
function silence(): Buffer {
  const pcm = Buffer.alloc(32000);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const TEST_TEXT = 'Hello from Kriya One.';
type Check = { ok: boolean; ms?: number; error?: string; text?: string; bytes?: number; note?: string };

/** The Test button: the TTS says a line, the ASR hears it back (or a second of silence with no TTS). */
async function testVoice(b: { mode?: unknown; asr?: ServerIn; tts?: ServerIn; native?: Partial<Record<keyof NativeVoiceConfig, unknown>> }) {
  if (b.mode === 'native' || (!b.asr && !b.tts && effectiveVoice() === 'native')) {
    if (!isNativeRuntime()) throw new OneError('native background voice is only available in Kriya Native mode', 409);
    const nv = checkNativeVoice(b.native, state().voice.native);
    let wav: Buffer | null = null;
    let ttsCheck: Check;
    const t0 = Date.now();
    const old = (u: { waitingFor?: string; model: string }) => (u.waitingFor ? { note: `tested with the model in use; ${u.waitingFor} is not ready yet` } : {});
    try {
      const speaker = voiceSwap.nativeUse('tts', nv, nv.ttsVoice);
      const r = await voiceHost.tts(
        {
          text: TEST_TEXT,
          model: speaker.model,
          voice: speaker.voice,
          language: nv.language || 'en',
        },
        nv.backend,
      );
      wav = r.audio;
      ttsCheck = { ok: wav.length > 44, ms: r.ms || Date.now() - t0, bytes: wav.length, ...old(speaker), ...(wav.length > 44 ? {} : { error: 'no audio returned' }) };
    } catch (e) {
      ttsCheck = { ok: false, error: (e as Error).message };
    }
    let asrCheck: Check;
    const t1 = Date.now();
    try {
      const listener = voiceSwap.nativeUse('asr', nv);
      const r = await voiceHost.transcribe(
        {
          audio: wav ?? silence(),
          mime: 'audio/wav',
          ext: 'wav',
          model: listener.model,
          language: nv.language || 'en',
        },
        nv.backend,
      );
      asrCheck = { ok: true, ms: r.ms || Date.now() - t1, text: r.text, ...(wav ? {} : { note: 'tested with a second of silence' }), ...old(listener) };
    } catch (e) {
      asrCheck = { ok: false, error: (e as Error).message };
    }
    return { ok: ttsCheck.ok && asrCheck.ok, tts: ttsCheck, asr: asrCheck, backend: nv.backend };
  }
  const asr = checkServer(b.asr, 'speech-to-text', voiceOf('asr'));
  const tts = checkServer(b.tts, 'text-to-speech', voiceOf('tts'));
  if (!asr && !tts) throw new OneError('give a speech-to-text or a text-to-speech address to test');
  const hint = (_x: Voice) => '';
  let wav: Buffer | null = null;
  let ttsCheck: Check | null = null;
  if (tts) {
    const t0 = Date.now();
    try {
      const r = await fetch(tts.url + '/v1/tts', { method: 'POST', headers: { 'content-type': 'application/json', ...auth(tts) }, body: JSON.stringify({ text: TEST_TEXT, format: 'wav', language: tts.language || 'en', ...(tts.voice ? { voice: tts.voice } : {}) }), signal: AbortSignal.timeout(30_000) });
      if (!r.ok) ttsCheck = { ok: false, error: `the server answered ${r.status}: ${(await r.text()).slice(0, 160)}` };
      else {
        wav = Buffer.from(await r.arrayBuffer());
        ttsCheck = { ok: wav.length > 44, ms: Date.now() - t0, bytes: wav.length, ...(wav.length > 44 ? {} : { error: 'the server sent no audio' }) };
      }
    } catch (e) {
      ttsCheck = { ok: false, error: why(e, tts) + hint(tts) };
    }
  }
  let asrCheck: Check | null = null;
  if (asr) {
    const t0 = Date.now();
    try {
      const form = new FormData();
      form.set('file', new Blob([new Uint8Array(wav ?? silence())], { type: 'audio/wav' }), 'speech.wav');
      // The registry's entry for it (by id, or the same address): its protocol (Kriya's or OpenAI's), model, language.
      const e = (typeof b.asr?.id === 'string' && oneServices.get(b.asr.id)) || oneServices.list().find((s) => s.kind === 'asr' && s.url === asr.url) || null;
      const protocol = b.asr?.protocol === 'openai' || b.asr?.protocol === 'kriya' ? b.asr.protocol : e?.protocol;
      const language = asr.language ?? e?.language;
      const r = await postTranscribe({ url: asr.url, ...(asr.token ? { token: asr.token } : {}), ...(protocol ? { protocol } : {}), ...(e?.model ? { model: e.model } : {}), ...(language ? { language } : {}) }, form, { signal: AbortSignal.timeout(60_000) });
      if (!r.ok) asrCheck = { ok: false, error: `the server answered ${r.status}: ${(await r.text()).slice(0, 160)}` };
      else {
        const j = (await r.json().catch(() => ({}))) as { text?: unknown };
        asrCheck = typeof j.text === 'string' ? { ok: true, ms: Date.now() - t0, text: j.text.trim(), ...(wav ? {} : { note: 'tested with a second of silence' }) } : { ok: false, error: 'the answer has no text' };
      }
    } catch (e) {
      asrCheck = { ok: false, error: why(e, asr) + hint(asr) };
    }
  }
  return { ok: (!ttsCheck || ttsCheck.ok) && (!asrCheck || asrCheck.ok), tts: ttsCheck, asr: asrCheck };
}

export function checkNativeVoice(b: Partial<Record<keyof NativeVoiceConfig, unknown>> | undefined, old: NativeVoiceConfig | undefined): NativeVoiceConfig {
  const o = { ...nativeVoiceDefaults(), ...(old ?? {}) };
  if (!b || typeof b !== 'object') return o;
  const backend = b.backend === undefined ? o.backend : b.backend === 'auto' || b.backend === 'onnx' || b.backend === 'audiocpp' ? b.backend : (() => { throw new OneError('native voice backend is auto, onnx or audiocpp'); })();
  const ep = b.ep === undefined ? o.ep : b.ep === 'auto' || b.ep === 'cpu' ? b.ep : (() => { throw new OneError('native voice ep is auto or cpu'); })();
  const idleExitMin =
    b.idleExitMin === undefined
      ? o.idleExitMin
      : (() => {
          const n = Number(b.idleExitMin);
          if (!Number.isFinite(n) || n < 0 || n > 120) throw new OneError('idleExitMin is between 0 and 120 minutes');
          return Math.round(n);
        })();
  const okAsr = ['auto', ...Object.keys(ASR_MODELS), ...Object.keys(AUDIOCPP_MODELS).filter((k) => AUDIOCPP_MODELS[k]!.kind === 'asr')];
  // Paradee is a voice of the browser only (voicedaemon/drivers.ts).
  const okTts = ['auto', ...Object.keys(TTS_MODELS).filter((k) => k !== 'paradee'), ...Object.keys(AUDIOCPP_MODELS).filter((k) => AUDIOCPP_MODELS[k]!.kind === 'tts')];
  const asr = b.asr === undefined ? o.asr : okAsr.includes(String(b.asr)) ? String(b.asr) : (() => { throw new OneError(`the speech-to-text model is one of ${okAsr.join(', ')}`); })();
  const tts = b.tts === undefined ? o.tts : okTts.includes(String(b.tts)) ? String(b.tts) : (() => { throw new OneError(`the speech model is one of ${okTts.join(', ')}`); })();
  const ttsVoice = b.ttsVoice === undefined ? o.ttsVoice : String(b.ttsVoice ?? '').trim().slice(0, 64);
  const language = b.language === undefined ? o.language : Object.keys(WHISPER_LANGUAGES).includes(String(b.language)) ? String(b.language) : (() => { throw new OneError(`the language is one of ${Object.keys(WHISPER_LANGUAGES).join(', ')}`); })();
  return {
    backend,
    ep,
    idleExitMin,
    asr,
    tts,
    ttsVoice,
    language,
    autoStop: b.autoStop === undefined ? o.autoStop : b.autoStop === true,
    handsFree: b.handsFree === undefined ? o.handsFree : b.handsFree === true,
    // The panel posts every field, the unchanged model too: only a model other than the saved one is a choice.
    ...(o.ttsPicked || (b.tts !== undefined && tts !== o.tts) ? { ttsPicked: true } : {}),
  };
}

function checkBrowser(b: Partial<Record<keyof BrowserVoice, unknown>> | undefined, old: BrowserVoice | undefined): BrowserVoice {
  const o = { ...BROWSER_DEFAULTS, ...(old ?? {}) };
  if (!b || typeof b !== 'object') return o;
  const pick = <T extends string>(v: unknown, ok: readonly T[], what: string, cur: T): T => {
    if (v === undefined) return cur;
    if (!ok.includes(v as T)) throw new OneError(`${what} is one of ${ok.join(', ')}`);
    return v as T;
  };
  const tts = pick(b.tts, Object.keys(TTS_MODELS), 'the speech model', o.tts);
  const voices = Object.keys((TTS_MODELS as Record<string, { voices: Record<string, string> }>)[tts]!.voices);
  const ttsVoice = b.ttsVoice === '' ? '' : pick(b.ttsVoice, voices, 'the voice', voices.includes(o.ttsVoice) ? o.ttsVoice : '');
  return {
    asr: pick(b.asr, ['auto', ...Object.keys(ASR_MODELS)], 'the speech-to-text model', o.asr),
    tts,
    ttsVoice,
    device: pick(b.device, ['auto', 'webgpu', 'wasm'] as const, 'device', o.device),
    language: pick(b.language, Object.keys(WHISPER_LANGUAGES), 'the language', o.language),
    autoStop: b.autoStop === undefined ? o.autoStop : b.autoStop === true,
    handsFree: b.handsFree === undefined ? o.handsFree : b.handsFree === true,
  };
}

// ---------------------------------------------------------------- the vocabulary

/**
 * The vocabulary is ONE list: onework.ts's `.one/vocab.json` (Settings → Vocabulary, vocab_suggest's approvals,
 * GET /api/vocab, the speech keywords, the Whisper prompt and every transcript's correction through vocab.ts).
 * The browser voice (04d1dbe) kept its words in one.json: they move there once, unless the list was already saved.
 */
async function migrateVocab() {
  const s = state();
  if (!s.vocab) return;
  const w = await import('./onework.ts');
  const words = s.vocab.filter((t) => String(t?.term ?? '').trim());
  if (!w.readVocab().updatedAt && words.length) w.setVocab(words);
  delete s.vocab;
  save();
  await (await import('./vocab.ts')).refreshVocab(true);
  console.log(`kriya-one: ${words.length} words to recognise moved into the vocabulary (.one/vocab.json)`);
}

/** Settings → Vocabulary saves the whole list (PUT; the voice card's older POST does the same). Blank lines are dropped. */
async function saveVocab(terms: unknown) {
  const [w, v, work] = await Promise.all([import('./onework.ts'), import('./vocab.ts'), import('./localwork.ts')]);
  try {
    const out = w.setVocab(Array.isArray(terms) ? terms.filter((t) => String((t as { term?: unknown })?.term ?? '').trim()) : terms);
    await v.refreshVocab(true);
    return out;
  } catch (e) {
    if (e instanceof work.WorkError) throw new OneError(e.message, e.status);
    throw e;
  }
}

/** Settings → Vocabulary → Import a list: onework.importVocabList (the CLI's too), or only its parse for a preview. */
async function importVocab(b: { text?: unknown; preview?: unknown }) {
  const [w, v, work] = await Promise.all([import('./onework.ts'), import('./vocab.ts'), import('./localwork.ts')]);
  try {
    if (b?.preview === true) return { preview: true, terms: w.parseVocabList(b.text) };
    const out = w.importVocabList(b?.text);
    await v.refreshVocab(true);
    return out;
  } catch (e) {
    if (e instanceof work.WorkError) throw new OneError(e.message, e.status);
    throw e;
  }
}

/** The default asr / tts service of the registry as a voice server (what "use my servers" uses). */
function voiceOf(kind: 'asr' | 'tts'): Voice | null {
  const e = oneServices.defaultOf(kind);
  return e ? { url: e.url, typed: e.typed, ...(e.token ? { token: e.token } : {}), ...(e.voice ? { voice: e.voice } : {}), ...(e.language ? { language: e.language } : {}) } : null;
}

/**
 * "Use my servers": a service of the registry by id (the picker) or an address (a new entry, or the entry with that
 * address), made the default of its kind, with its voice (TTS), model (ASR), and language. Nothing given: the defaults there are.
 */
function useServer(kind: 'asr' | 'tts', b: ServerIn | undefined, what: string): oneServices.Entry | null {
  if (!b || typeof b !== 'object') return null;
  const hasId = typeof b.id === 'string' && !!b.id;
  const hasUrl = b.url !== undefined && b.url !== null && String(b.url).trim() !== '';
  if (!hasId && !hasUrl) return null;
  if (hasUrl && !/^https?:\/\//i.test(String(b.url).trim())) throw new OneError(`the ${what} address is an http:// or https:// URL`);
  try {
    const e = oneServices.upsert(
      { ...(hasId ? { id: b.id } : {}), ...(hasUrl ? { url: b.url } : {}), kind, default: true, enabled: true, ...(b.token !== undefined ? { token: b.token } : {}), ...(kind === 'tts' && b.voice !== undefined ? { voice: b.voice ?? '' } : {}), ...(kind === 'asr' && b.model !== undefined ? { model: b.model ?? '' } : {}), ...(b.language !== undefined ? { language: b.language ?? '' } : {}) },
      'user',
    );
    if (e.kind !== kind) throw new OneError(`${e.label} is not a ${what} service`);
    return e;
  } catch (err) {
    if (err instanceof oneServices.ServiceError) throw new OneError(err.message.replace(/^the token/, `the ${what} token`), err.status);
    throw err;
  }
}

/**
 * Voice's mode changes only here: the panel's Voice card (POST /api/one/voice) or settings_change voice.mode after the
 * user approves it (`by` says which, in the log, so a change can be traced).
 */
function setVoice(b: { mode?: unknown; asr?: ServerIn; tts?: ServerIn; browser?: Partial<Record<keyof BrowserVoice, unknown>>; native?: Partial<Record<keyof NativeVoiceConfig, unknown>> }, by = 'the panel') {
  const s = state();
  const was = s.voice.mode;
  const logged = () => {
    if (s.voice.mode === was) return;
    console.log(`kriya-one: voice mode ${was} → ${s.voice.mode} (${by})`);
    void oneServices.checkAll().catch(() => {}); // the speech services' cards: checked now, or "not used"
  };
  // Off keeps the browser's choices, with its speech-to-text written as it is now ('auto' unless one was chosen), so a
  // later start never takes the missing choice for an older install's and writes a model in (settleAsr; 0.4.9 R2).
  if (b.mode === 'off') {
    s.voice = { mode: 'off', asr: null, tts: null, browser: { ...(s.voice.browser ?? {}), asr: s.voice.browser?.asr ?? DEFAULT_ASR } as BrowserVoice, ...(s.voice.native ? { native: s.voice.native } : {}) };
    void voiceHost.stop().catch(() => {});
    voiceSwap.drop('voice');
    voiceSwap.drop('browser');
  } else if (b.mode === 'native') {
    if (!isNativeRuntime()) throw new OneError('native background voice is only available in Kriya Native mode', 409);
    const nv = checkNativeVoice(b.native, s.voice.native);
    const before = voiceSwap.nativeNow(nativeVoice() ?? s.voice.native);
    s.voice = { mode: 'native', asr: s.voice.asr, tts: s.voice.tts, browser: s.voice.browser, native: nv };
    save();
    applyVoice();
    logged();
    // NAT-MODELSAVE1: a model that isn't here yet (the language's too) downloads now; the one before stays in use.
    voiceSwap.nativeSaved(nv, before);
    return { restart: false, changes: modelSwap.changes('voice.') };
  } else if (b.mode === 'browser') {
    const old = s.voice.browser ? { ...BROWSER_DEFAULTS, ...s.voice.browser } : null;
    s.voice = { mode: 'browser', asr: s.voice.asr, tts: s.voice.tts, browser: checkBrowser(b.browser, s.voice.browser), ...(s.voice.native ? { native: s.voice.native } : {}) };
    void voiceHost.stop().catch(() => {});
    voiceSwap.drop('voice');
    save();
    voiceSwap.browserSaved(s.voice.browser!, old, applyVoice);
    applyVoice();
    logged();
    const changes = modelSwap.changes('browser.');
    if (!changes.length) voiceModels.prefetch(s.voice.browser!);
    // Kokoro speaks through eSpeak NG, which isn't shipped: fetched now, ahead of the first sentence (voiceruntime.ts).
    if (s.voice.browser!.tts === 'kokoro') void voiceRuntime.ensure().catch((e) => console.error(`kriya-one: voice runtime: ${(e as Error).message}`));
    return { restart: false, changes };
  } else if (b.mode === 'servers') {
    useServer('asr', b.asr, 'speech-to-text');
    useServer('tts', b.tts, 'text-to-speech');
    const asr = voiceOf('asr');
    const tts = voiceOf('tts');
    if (!asr && !tts) throw new OneError('give the speech-to-text and text-to-speech addresses, or choose Off');
    // one.json keeps the defaults too: an image from before the registry still finds them (a rollback).
    // The browser's speech-to-text written as it is now (the fallback's; 'auto' unless chosen), as for Off (R2).
    s.voice = { mode: 'servers', asr, tts, browser: { ...(s.voice.browser ?? {}), asr: s.voice.browser?.asr ?? DEFAULT_ASR } as BrowserVoice, ...(s.voice.native ? { native: s.voice.native } : {}) };
    void voiceHost.stop().catch(() => {});
    voiceSwap.drop('voice');
  } else throw new OneError(isNativeRuntime() ? 'mode is native, browser, servers or off' : 'mode is browser, servers or off');
  save();
  applyVoice();
  logged();
  return { restart: false };
}

/** Is the browser fallback on (Settings → Voice: "When a voice server is down, use this browser's voice")? */
export const voiceFallbackOn = () => state().voiceFallback !== false;
/**
 * The browser settings the fallback uses (/api/voice/status → fallback; web/browservoice.js), or null: while voice
 * is on "Voice servers" (or native mode) and the fallback is on.
 */
function voiceFallbackCfg(): BrowserVoice | null {
  const v = state().voice;
  const active = v.mode === 'servers' || !!nativeVoice();
  return active && voiceFallbackOn() ? { ...BROWSER_DEFAULTS, ...(v.browser ?? {}) } : null;
}
/** The user's theme for the pages' first paint (server/brand.ts): a UI_THEMES id, '' when never picked, null before
 *  the state is loaded. From memory: no disk read on a page load. */
export function uiTheme(): UiTheme | '' | null {
  return st ? (st.appearance?.theme ?? '') : null;
}

setThemeSource(uiTheme);

export function setUiTheme(theme: unknown, by = 'the panel') {
  if (typeof theme !== 'string' || !(UI_THEMES as readonly string[]).includes(theme)) throw new OneError(`the theme is one of ${UI_THEMES.join(', ')}`);
  const s = state();
  if (s.appearance?.theme === theme) return { theme };
  s.appearance = { ...(s.appearance ?? {}), theme: theme as UiTheme };
  save();
  universe.tellPage({ type: 'theme', theme }); // the OS view, when it is open, at once
  console.log(`kriya-one: theme ${theme} (${by})`);
  return { theme };
}

/** SET2 (Q1): which email / social connectors are set up: gmail once a mail account is (mail: how many, while the tool is on); Instagram
 *  has no connector yet (no tile until one ships). */
async function connectorsView() {
  const { getTool } = await import('./tools.ts');
  const mail = !!getTool('gmail'); // the tool is on: accounts can be added
  const n = mail ? await (await import('./mailbox.ts')).accountCount() : 0;
  return { gmail: n > 0, instagram: false, ...(mail ? { mail: n } : {}) };
}

/** SET2: the user's view preferences (POST /api/one/prefs): only the keys given change. */
export function setPrefs(b: unknown, by = 'the panel') {
  const s = state();
  const m = (b as { settingsMode?: unknown } | null)?.settingsMode;
  if (m !== undefined) {
    if (typeof m !== 'string' || !(SETTINGS_MODES as readonly string[]).includes(m)) throw new OneError(`settingsMode is ${SETTINGS_MODES.join(' or ')}`);
    if (s.prefs?.settingsMode !== m) {
      s.prefs = { ...(s.prefs ?? {}), settingsMode: m as SettingsMode };
      save();
      console.log(`kriya-one: settings mode ${m} (${by})`);
    }
  }
  return { prefs: { ...(s.prefs ?? {}) } };
}

// SET2: "How it should work" (Settings → Your assistant): the assistant's own INSTRUCTIONS.md (master/, from its
// template; master.ts puts it in the assistant's context). One source of truth: the page reads and writes that file.
export const INSTRUCTIONS_MAX = 64 * 1024;
const instructionsFile = () => path.join(paths.master, 'INSTRUCTIONS.md');
export function readInstructions() {
  try {
    return { text: fs.readFileSync(instructionsFile(), 'utf8'), exists: true, file: 'INSTRUCTIONS.md' };
  } catch {
    return { text: '', exists: false, file: 'INSTRUCTIONS.md' };
  }
}
export function writeInstructions(b: unknown, by = 'the panel') {
  const text = (b as { text?: unknown } | null)?.text;
  if (typeof text !== 'string') throw new OneError('text is the instructions, as plain text');
  const clean = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  if (Buffer.byteLength(clean) > INSTRUCTIONS_MAX) throw new OneError(`the instructions are at most ${INSTRUCTIONS_MAX / 1024} KB`, 413);
  const f = instructionsFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  // Written next to it, then renamed: the assistant never reads half a file.
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, clean.endsWith('\n') || !clean ? clean : `${clean}\n`, { mode: 0o644 });
  fs.renameSync(tmp, f);
  console.log(`kriya-one: assistant instructions saved (${Buffer.byteLength(clean)} bytes, ${by})`);
  return readInstructions();
}

function setVoiceFallback(on: unknown, by = 'the panel') {
  if (typeof on !== 'boolean') throw new OneError('the fallback is on (true) or off (false)');
  const s = state();
  if (on === voiceFallbackOn()) return { fallback: on };
  if (on) delete s.voiceFallback;
  else s.voiceFallback = false;
  save();
  applyVoice();
  // UX-SETUP1: On fresh native boot, kick off quiet, idempotent background native voice bootstrap (never blocks boot or chat).
  if (isNativeRuntime() && process.env.UPA_NO_AGENTS !== '1' && process.env.KRIYA_VOICE_AUTO_SETUP !== '0') {
    setTimeout(() => void triggerAutoSetupNativeVoice(), 1500).unref();
  }
  console.log(`kriya-one: voice fallback to this browser's voice ${on ? 'on' : 'off'} (${by})`);
  return { fallback: on };
}

const voiceView = (kind: 'asr' | 'tts') => {
  const e = oneServices.defaultOf(kind);
  return e ? { id: e.id, url: e.typed, hasToken: !!e.token, enabled: e.enabled, ...(e.voice ? { voice: e.voice } : {}), ...(e.model ? { model: e.model } : {}), ...(e.language ? { language: e.language } : {}), ...(e.languages?.length ? { languages: e.languages } : {}) } : null;
};

// ---------------------------------------------------------------- the engine

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Each engine's default (empty); its models are asked of its CLI (engineModels), never listed here. Codex and Antigravity
// also take a model id as their CLI names it.
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9 ._:/()+-]{0,79}$/;
const engineDefault = (id: engines.EngineId): { id: string; label: string }[] => ({
  claude: [{ id: '', label: `${modelLabel(defaultClaudeModel())} (default)` }],
  codex: [{ id: '', label: 'Codex’s default' }],
  agy: [{ id: '', label: 'Antigravity’s default' }],
  // A local model: the models of its llm service (engineModels).
  local: [],
})[id];

/** The engine as the master runs it now (config.ts read it at start). */
export const runningEngine = (): Engine => ({
  id: (['codex', 'agy', 'local'].includes(config.masterHarness) ? config.masterHarness : 'claude') as engines.EngineId,
  model: config.masterHarness === 'claude' ? (config.masterModel === defaultClaudeModel() ? '' : config.masterModel) : config.masterHarnessModel,
  effort: config.masterEffort,
  ...(config.masterHarness === 'local' ? { service: config.masterLlmService } : {}),
});
/** The chosen engine (Claude Code until one is chosen). */
export const chosenEngine = (): Engine => state().engine ?? { id: 'claude', model: '', effort: 'medium' };
/** Does the master run on something else than the chosen engine? (true: a restart applies it) */
export const engineRestart = () => {
  const c = chosenEngine();
  const r = runningEngine();
  return c.id !== r.id || c.model !== r.model || (c.effort || 'medium') !== (r.effort || 'medium') || (c.id === 'local' && (c.service ?? '') !== (r.service ?? ''));
};

/** A chosen Claude model's id; the default's own name (`opus`) is the default (''), an id stays that id. */
function claudeChoice(model: string): string {
  if (model === defaultClaudeModel()) return '';
  try {
    const { id } = resolveModel(model);
    return id;
  } catch {
    throw new OneError('pick one of Claude’s models');
  }
}

/** Pick the engine (and its model and effort). Never signs anything in or out. */
export function checkEngine(b: { id?: unknown; model?: unknown; effort?: unknown; service?: unknown }): Engine {
  if (!engines.isEngine(b.id)) throw new OneError('the engine is claude, codex, agy or local');
  const ok = engines.available(b.id);
  if (!ok.ok) throw new OneError(`${engines.LABEL[b.id]} is not available on this machine: ${ok.why}`, 409);
  const model = String(b.model ?? '').trim();
  if (b.id === 'local') {
    // A Local model: an llm service of the registry that speaks Anthropic's Messages API, and one of its models.
    const ready = oneServices.anthropicLlms();
    const svc = b.service ? ready.find((x) => x.id === b.service) : ready.find((x) => x.default) ?? ready[0];
    if (!svc) throw new OneError(b.service ? `${String(b.service)} is not an llm service that can run Claude Code (it ${oneServices.NEEDS_ANTHROPIC})` : `add a local model first (Settings → Models & services): it ${oneServices.NEEDS_ANTHROPIC}`, 409);
    const m = model || oneServices.modelNow(svc) || svc.models?.[0] || '';
    if (!m) throw new OneError(`${svc.label} names no model: Fetch models, or type the model's name`);
    if (!oneServices.checkModel(m)) throw new OneError('the model is a model name');
    const effort = String(b.effort ?? 'medium');
    if (!EFFORTS.includes(effort)) throw new OneError(`effort is one of ${EFFORTS.join(', ')}`);
    return { id: 'local', model: m, effort, service: svc.id };
  }
  if (model && !MODEL_RE.test(model)) throw new OneError('the model is a model id like gpt-5.5 or gemini-3-pro');
  const effort = String(b.effort ?? 'medium');
  if (!EFFORTS.includes(effort)) throw new OneError(`effort is one of ${EFFORTS.join(', ')}`);
  return { id: b.id, model: b.id === 'claude' && model ? claudeChoice(model) : model, effort };
}

/**
 * Apply a saved engine choice from `.one/one.json` to the live `config` (and resolved native CLI binary paths).
 * Called at native boot (`one.init()`) and right before `readyHooks` in `POST /api/one/setup/finish` so the master
 * immediately launches on the chosen engine (`agy`, `codex`, `claude`, `local`) without staying stuck on Claude Code.
 */
export function applySavedEngineToRuntime(engine: Engine | null = st?.engine ?? null): Engine {
  const chosen = engine ?? { id: 'claude', model: '', effort: 'medium' };
  config.masterHarness = chosen.id;
  config.masterEffort = chosen.effort || 'medium';
  if (chosen.id === 'claude') {
    config.masterModel = chosen.model || defaultClaudeModel();
    config.masterHarnessModel = '';
    config.masterLlmService = '';
  } else if (chosen.id === 'local') {
    config.masterHarnessModel = chosen.model || '';
    config.masterLlmService = chosen.service || '';
  } else {
    config.masterHarnessModel = chosen.model || '';
    config.masterLlmService = '';
  }
  resolveEngineBins();
  return runningEngine();
}

/** Natively, an engine CLI set only by its name (`claude`) → its full path, once it is on this computer. */
function resolveEngineBins(): void {
  if (!isNativeRuntime()) return;
  const resolvedAgy = engineInstall.resolveBin('agy');
  if (resolvedAgy && !config.agyBin.includes('/') && !config.agyBin.includes('\\')) config.agyBin = resolvedAgy;
  const resolvedClaude = engineInstall.resolveBin('claude');
  if (resolvedClaude && !config.claudeBin.includes('/') && !config.claudeBin.includes('\\')) config.claudeBin = resolvedClaude;
  const resolvedCodex = engineInstall.resolveBin('codex');
  if (resolvedCodex && !config.codexBin.includes('/') && !config.codexBin.includes('\\')) config.codexBin = resolvedCodex;
}

function setEngine(b: { id?: unknown; model?: unknown; effort?: unknown; service?: unknown }) {
  const s = state();
  s.engine = checkEngine(b);
  save();
  // Its CLI, when Kriya One doesn't ship it and it isn't here yet (engineinstall.ts): installed now, in the background.
  const cliId = engineInstall.cliFor(s.engine.id);
  if (cliId && engineInstall.enabled() && engineInstall.status(cliId).state === 'missing') void engineInstall.install(cliId, `${engines.LABEL[s.engine.id]} picked`);
  oneModels.setMaster(s.engine.id === 'local' ? { service: s.engine.service!, model: s.engine.model } : null);
  // Before setup is finished the master isn't running: Finish applies it (native) or restarts onto it (container).
  return { engine: s.engine, restart: s.setupDone && engineRestart(), canRestart: canRestart() };
}

// ---------------------------------------------------------------- a Local model, right in the Engine step

/** What a Local model can't do, and needs, said wherever it is picked (web/one/cards/engine.js shows them). */
export const LOCAL_NOTES = [
  'Claude Code runs on this model: no Claude sign-in is used or needed, and the conversation stays between Kriya One and your model.',
  'Web search and web fetch run on Anthropic’s servers: they aren’t available on a local model (the assistant’s own browser still works).',
  'The model needs good tool calling and a context of 32k tokens or more: how well the assistant works depends on it.',
  'Workers run on the same model unless the assistant picks another engine for a job.',
  'You can sign in to Claude, Codex or Antigravity later: Settings → Assistant → Engines.',
];
export const OPENAI_NOTE = 'Claude Code speaks only Anthropic’s Messages API (POST /v1/messages), and Kriya One has no built-in OpenAI translator. Ollama 0.14 or later, llama.cpp’s llama-server and vLLM serve /v1/messages themselves: use the same address with Anthropic-compatible. A server with only /v1/chat/completions needs a translating proxy in front of it, e.g. LiteLLM (litellm --model openai/<model> --api_base <its URL>); then use the proxy’s address here.';

/** The address as Claude Code wants it: ANTHROPIC_BASE_URL without a trailing /v1 (Claude Code adds /v1/messages). */
export const localBase = (raw: unknown) => String(raw ?? '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '');

type LocalIn = { url?: unknown; protocol?: unknown; model?: unknown; token?: unknown; save?: unknown; anyway?: unknown; effort?: unknown };

/** The key typed now, else the one saved with this address (an llm entry of the registry), else none. */
function localToken(url: string, token: unknown): string | undefined {
  if (typeof token === 'string' && token.trim()) return oneServices.checkToken(token.trim());
  try {
    const u = oneServices.normalizeUrl(url).url;
    return oneServices.list().find((s) => s.kind === 'llm' && s.url === u)?.token;
  } catch {
    return undefined;
  }
}

/** POST /api/one/engine/local/models: the models at an address not saved yet. */
export async function localModelsAt(b: LocalIn) {
  const url = localBase(b.url);
  return oneServices.modelsAt(url, localToken(url, b.token));
}

/**
 * POST /api/one/engine/local/test: Test (and with `save`, use) a local model typed in the Engine step. The probe of
 * Models & services (which API it speaks, its models and context), then a real request and a tool call; `save` puts
 * it in the same registry entry Settings → Models & services shows (by address), and the engine on it. `anyway`: the
 * container's firewall closes the address until a restart (a model on this machine at first run): saved untested.
 */
export async function connectLocal(b: LocalIn) {
  const protocol = b.protocol === 'openai' ? 'openai' : 'anthropic';
  const url = localBase(b.url);
  const model = oneServices.checkModel(b.model);
  const token = localToken(url, b.token);
  const notes: string[] = [];
  if (String(b.url ?? '').trim().replace(/\/+$/, '') !== url) notes.push(`the address is ${url}: Claude Code adds /v1/messages itself`);
  const probe = await oneServices.probe(url, 'llm', token, model);
  const m = model || probe.model || '';
  let check: oneServices.LlmCheck | null = null;
  if (probe.api === 'anthropic' && m && !probe.needsToken) check = await oneServices.llmCheck(url, token, m);
  if (probe.api === 'openai' || (protocol === 'openai' && probe.api !== 'anthropic')) notes.push(OPENAI_NOTE);
  if (protocol === 'openai' && probe.api === 'anthropic') notes.push('it answers Anthropic’s Messages API too: Claude Code uses that, no translator needed');
  if (probe.context && probe.context < oneServices.CONTEXT_MIN) notes.push(`its context is ${probe.context} tokens: Claude Code’s prompt and tools need about 32k, so expect it to fail`);
  if (check?.tools && !check.tools.ok) notes.push(check.tools.note);
  const ok = probe.api === 'anthropic' && !!m && !!check?.ok;
  const error = ok ? undefined : probe.error ?? (!m ? 'type the model’s name (the endpoint lists none)' : probe.api === 'openai' ? 'it speaks only the OpenAI API' : check?.error ?? 'it didn’t answer a message');
  const out = { ok, url, model: m, probe, check, notes, firewalled: !!probe.firewalled, ...(error ? { error } : {}) };
  if (b.save !== true) return out;
  const anyway = !ok && b.anyway === true && !!probe.firewalled && protocol === 'anthropic' && !!m;
  if (!ok && !anyway) throw new OneError(`not saved: ${error}`, 409);
  const typedToken = typeof b.token === 'string' && b.token.trim() ? { token: b.token.trim() } : {};
  const found = anyway ? { api: 'anthropic' as const, lastCheck: { ok: false, ms: 0, at: new Date().toISOString(), error: 'not tested yet: the firewall lets it through after a restart' } } : oneServices.foundOf(probe);
  const e = oneServices.upsert({ url, kind: 'llm', model: m, ...typedToken }, 'user', found);
  if (!e.enabled) oneServices.setEnabled(e.id, true);
  const r = setEngine({ id: 'local', service: e.id, model: m, effort: b.effort ?? chosenEngine().effort ?? 'medium' });
  return { ...out, ...(anyway ? { notes: [...notes, 'saved without a test: Kriya One’s firewall lets it through after the restart that Finish does'] } : {}), saved: { service: oneServices.entryView(oneServices.get(e.id)!), ...r } };
}

/**
 * The installer's --model-url URL --model NAME (KRIYA_ONE_MODEL_URL, KRIYA_ONE_MODEL): the Engine step opens on a
 * Local model with them filled in, and before setup is finished the first start tries it and saves it when it answers.
 */
export const localPreset = () => {
  const url = process.env.KRIYA_ONE_MODEL_URL?.trim();
  return url ? { url, model: process.env.KRIYA_ONE_MODEL?.trim() ?? '' } : null;
};
async function applyPreset() {
  const p = localPreset();
  const s = state();
  if (!p || s.setupDone || s.engine) return;
  try {
    const r = await connectLocal({ url: p.url, model: p.model, save: true, anyway: true });
    console.log(`kriya-one: the installer's local model ${r.url} (${r.model}) is the engine${r.ok ? '' : ' (not tested yet: the firewall lets it through at Finish)'}`);
  } catch (e) {
    console.error(`kriya-one: the installer's local model ${p.url}: ${(e as Error).message} (the Engine step shows it, to test again)`);
  }
}

/**
 * What the Model list offers: the engine's default first, then the models its own CLI offers: Claude Code's /model list
 * (claudemodels.ts), Codex's models cache, `agy models` (the last answers), a local model's service; and the chosen
 * model even when they don't list it (yet).
 */
export function engineModels(id: engines.EngineId, live: { id: string; label: string }[] = liveModels(id)) {
  const list = [...engineDefault(id), ...live.filter((m) => m.id)];
  const chosen = chosenEngine();
  if (chosen.id === id && chosen.model && !list.some((m) => m.id === chosen.model)) list.push({ id: chosen.model, label: id === 'claude' ? modelLabel(chosen.model) : chosen.model });
  return list.filter((m, i) => list.findIndex((x) => x.id === m.id) === i);
}

function liveModels(id: engines.EngineId): { id: string; label: string }[] {
  if (id === 'claude') return claudeKnownModels().filter((m) => m.id !== modelNow(defaultClaudeModel())).map(({ id, label }) => ({ id, label }));
  if (id === 'codex') return engineRegistry.codexCache(config.codexAuthDir).models.map((m) => ({ id: m, label: m }));
  return id === 'agy' ? engines.agyKnownModels() : localModels();
}

/** The local models the engine can run on: each service's models (its chosen one first). */
const localModels = () => oneServices.anthropicLlms().flatMap((x) => [...new Set([x.model, ...(x.models ?? [])].filter((m): m is string => !!m))].map((m) => ({ id: m, label: m, service: x.id })));

/** Antigravity's models and quota, asked of agy (refresh: now, else its answers of the last minute). */
async function agyModelsView(refresh: boolean) {
  if (!engines.available('agy').ok) return { signedIn: null, models: engineModels('agy', []), at: null, usage: null, usageWhy: engines.available('agy').why ?? null, usageAt: null };
  const [m, u] = await Promise.all([engines.agyModels(refresh), engines.agyUsage(refresh)]);
  return { signedIn: m.signedIn, models: engineModels('agy', m.models), at: m.at, usage: u.usage, usageWhy: u.why, usageAt: u.at };
}

/**
 * The header's engine and quota chips (web/onechrome.js): what runs (engine, model, effort), the models the menu offers
 * to switch to (the Engine card's list), and Antigravity's quota (its /usage, the last minute's answer).
 */
export async function headerView() {
  const running = runningEngine();
  const agy = running.id === 'agy' ? await agyModelsView(false) : null;
  if (running.id === 'claude') await claudeModelsSoon();
  return {
    // Antigravity's model ids carry their own effort (gemini-4-hydrogen-low): that is the effort it runs at.
    engine: { id: running.id, label: engines.LABEL[running.id], model: running.model || null, ...(running.id === 'claude' ? { modelLabel: modelLabel(config.masterModel) } : {}), effort: running.id === 'agy' ? agyRunEffort(running.model, running.effort) : running.effort || 'medium', ...(running.service ? { service: running.service } : {}) },
    chosen: chosenEngine(),
    restart: engineRestart(),
    canRestart: canRestart(),
    models: agy ? agy.models : engineModels(running.id),
    usage: agy?.usage ?? null,
    usageWhy: agy ? agy.usageWhy : `${engines.LABEL[running.id]}: its usage shows in the chat bar when it reports one (the header's quota is Antigravity's)`,
    usageAt: agy?.usageAt ?? null,
  };
}

/** The voice in effect: 'native', 'browser', 'servers' or 'off' (what the Voice card shows as `effective`). */
const effectiveVoice = () => (nativeVoice() ? 'native' : browserVoice() ? 'browser' : state().voice.mode === 'unset' ? 'servers' : state().voice.mode);

/** GET /api/one/voice/warn: the title bar's voice chip (voicewarn.ts; web/voicechip.js). {warn: null} when all is well. */
export function voiceWarnView() {
  return { warn: voiceWarn(effectiveVoice(), oneServices.defaultOf('asr'), oneServices.defaultOf('tts'), voiceFallbackOn()) };
}

const PROVIDER_PRIORITY: engines.EngineId[] = ['claude', 'agy', 'codex'];
const FRIENDLY_PROVIDER_LABEL: Record<string, string> = { claude: 'Claude', agy: 'Antigravity', codex: 'ChatGPT (Codex)' };

/** Already-installed and signed-in AI providers on this computer, ordered by priority (UX-SETUP1). */
export function detectSignedInProviders(
  list: Array<{ id: string; label: string; signedIn: boolean | null; installed?: boolean }>,
): Array<{ id: engines.EngineId; label: string }> {
  const out: Array<{ id: engines.EngineId; label: string }> = [];
  for (const id of PROVIDER_PRIORITY) {
    const item = list.find((e) => e.id === id);
    if (item && item.signedIn === true && item.installed !== false) {
      out.push({ id, label: FRIENDLY_PROVIDER_LABEL[id] ?? item.label });
    }
  }
  return out;
}

/** Trusted OAuth hosts permitted for POST /api/one/open-external in Kriya Native mode. */
export const EXTERNAL_AUTH_HOSTS = new Set([
  'claude.ai',
  'console.anthropic.com',
  'platform.claude.com',
  'auth.openai.com',
  'chatgpt.com',
  'accounts.google.com',
  'github.com',
  // NAT-FB1: firebase-tools' own sign-in page (firebase login --no-localhost) on Google's auth proxy.
  'auth.firebase.tools',
  // MAIL1: an Outlook or Microsoft 365 mail account (mailaccounts.ts): the sign-in, and where a code is typed.
  'login.microsoftonline.com',
  'login.microsoft.com',
  'login.live.com',
  'microsoft.com',
  'www.microsoft.com',
]);

/**
 * Validate a URL for POST /api/one/open-external: strict https: only, no control chars or userinfo,
 * and host must be in EXTERNAL_AUTH_HOSTS or exact-match an active sign-in flow URL.
 */
export function validateExternalAuthUrl(raw: unknown, activeUrls: string[] = []): string {
  if (typeof raw !== 'string') throw new OneError('missing sign-in URL', 400);
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new OneError('invalid sign-in URL', 400);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OneError('invalid sign-in URL', 400);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new OneError('only https sign-in URLs are allowed', 400);
  }
  const host = parsed.hostname.toLowerCase();
  const matchesActive = activeUrls.some((u) => {
    try {
      const a = new URL(u);
      return a.protocol === 'https:' && a.href === parsed.href;
    } catch {
      return false;
    }
  });
  if (!EXTERNAL_AUTH_HOSTS.has(host) && !matchesActive) {
    throw new OneError(`sign-in host "${host}" is not allowed`, 400);
  }
  return parsed.href;
}

/**
 * NAT-WIN5 · Windows opens a sign-in link with this one fixed PowerShell line: the URL comes from an environment
 * variable (OPEN_URL_ENV), never from a command line, and goes to ShellExecute (UseShellExecute) with a normal window.
 * It used to be `rundll32.exe url.dll,FileProtocolHandler <url>` run hidden: rundll32 hands its own show state (SW_HIDE,
 * from execFile's windowsHide) to FileProtocolHandler, which passes it to ShellExecute, and the URL rode rundll32's
 * (ANSI) command line; on oldwindows Chrome came up with no page. No Start-Process (it resolves its path with wildcards).
 */
export const OPEN_URL_ENV = 'KRIYA_OPEN_URL';
export const OPEN_URL_PS =
  `$ErrorActionPreference = 'Stop'; $u = $env:${OPEN_URL_ENV}; if (-not $u) { exit 2 }; ` +
  '$i = New-Object System.Diagnostics.ProcessStartInfo; $i.FileName = $u; $i.UseShellExecute = $true; ' +
  '$i.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Normal; [void][System.Diagnostics.Process]::Start($i)';
/** Windows PowerShell 5.1 by its full path (every Windows 10/11 has it; never a PATH lookup). */
export const winPowerShell = (env: NodeJS.ProcessEnv = process.env) => `${(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows').replace(/[\\/]+$/, '')}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;

/**
 * Build the OS-native execFile command (no shell) to open a validated URL in the user's real default browser. `env`:
 * what the launcher adds to its environment (Windows: the URL itself, OPEN_URL_ENV).
 */
export function buildExternalBrowserCmd(url: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[]; env?: Record<string, string> } {
  if (platform === 'darwin') return { file: 'open', args: [url] };
  if (platform === 'win32') return { file: winPowerShell(env), args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', OPEN_URL_PS], env: { [OPEN_URL_ENV]: url } };
  return { file: 'xdg-open', args: [url] };
}

/**
 * Open a validated OAuth sign-in URL in the OS default browser via execFile (never invokes a shell). `check`: validate
 * only (the host allowlist, an active sign-in's exact URL) and give it back: the desktop shell opens it (NAT-WIN5).
 */
export async function openExternalAuthUrl(
  rawUrl: unknown,
  opts: {
    platform?: NodeJS.Platform;
    activeUrls?: string[];
    launcher?: (file: string, args: string[], env?: Record<string, string>) => Promise<void>;
    check?: boolean;
  } = {},
): Promise<{ ok: true; url: string; opened?: false }> {
  const safeUrl = validateExternalAuthUrl(rawUrl, opts.activeUrls ?? engines.activeLoginUrls());
  if (opts.check) return { ok: true, url: safeUrl, opened: false };
  const { file, args, env } = buildExternalBrowserCmd(safeUrl, opts.platform);
  osSpy('openExternal', { file, url: redactUrl(safeUrl), via: 'POST /api/one/open-external' }); // QA only (NAT-QA2), no-op unless KRIYA_QA_OS_SPY
  if (opts.launcher) {
    await opts.launcher(file, args, env);
    return { ok: true, url: safeUrl };
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    // windowsHide hides only PowerShell's own console: the browser gets a normal window (OPEN_URL_PS).
    const p = execFile(file, args, { windowsHide: true, ...(env ? { env: { ...process.env, ...env } } : {}) }, (err) => {
      if (err) done(new OneError(`could not open system browser: ${err.message.split('\n')[0]}`, 500));
      else done();
    });
    // Windows PowerShell takes a few seconds to start on a slow PC: wait for its answer that long.
    const timer = setTimeout(() => {
      p.unref?.();
      done();
    }, env ? 15_000 : 1500);
    timer.unref?.();
  });
  return { ok: true, url: safeUrl };
}

/** NAT-SHARE1: OS-native folder picker command candidates (execFile only, never invokes a shell). */
export function buildPickFolderCommands(
  platform: NodeJS.Platform = process.platform,
  prompt = 'Choose a folder to share with Kriya',
): Array<{ file: string; args: string[] }> {
  const safePrompt = prompt.replace(/["'\\`\r\n]/g, '');
  if (platform === 'darwin') {
    return [{ file: 'osascript', args: ['-e', `POSIX path of (choose folder with prompt "${safePrompt}")`] }];
  }
  if (platform === 'win32') {
    const psScript = `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '${safePrompt}'; if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }`;
    return [{ file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-STA', '-Command', psScript] }];
  }
  return [
    { file: 'zenity', args: ['--file-selection', '--directory', `--title=${safePrompt}`] },
    { file: 'kdialog', args: ['--getexistingdirectory', os.homedir(), '--title', safePrompt] },
  ];
}

export type PickFolderRunResult = { ok: boolean; stdout: string; stderr: string; code: number | null; enoent?: boolean };

/** NAT-SHARE1: Launch the native OS folder picker and return `{ ok: true, path }` or `{ ok: true, cancelled: true }`. */
export async function pickNativeFolder(opts: {
  platform?: NodeJS.Platform;
  prompt?: string;
  runner?: (file: string, args: string[]) => Promise<PickFolderRunResult>;
} = {}): Promise<{ ok: true; path: string } | { ok: true; cancelled: true }> {
  const platform = opts.platform ?? process.platform;
  const cmds = buildPickFolderCommands(platform, opts.prompt);
  // QA only (NAT-QA2): no-op unless KRIYA_QA_OS_SPY is set; the dry mode (a fixed QA folder instead of a modal) also
  // needs KRIYA_QA_OS_SPY_DRY=1 and never replaces an injected runner.
  if (osSpyDry() && !opts.runner) {
    const qa = path.join(os.tmpdir(), 'kriya-qa-picked-folder');
    fs.mkdirSync(qa, { recursive: true });
    osSpy('pickFolder', { file: cmds[0]?.file, dry: true, path: qa, via: 'POST /api/one/pick-folder' });
    return { ok: true, path: qa };
  }
  osSpy('pickFolder', { file: cmds[0]?.file, candidates: cmds.map((c) => c.file), via: 'POST /api/one/pick-folder' });
  const runCmd =
    opts.runner ??
    ((file: string, args: string[]) =>
      new Promise<PickFolderRunResult>((resolve) => {
        execFile(file, args, { encoding: 'utf8', timeout: 120_000, windowsHide: true }, (err, stdout, stderr) => {
          if (!err) return resolve({ ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code: 0 });
          const e = err as NodeJS.ErrnoException & { code?: number | string };
          if (e.code === 'ENOENT') {
            return resolve({ ok: false, stdout: '', stderr: e.message, code: null, enoent: true });
          }
          resolve({
            ok: false,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? e.message ?? ''),
            code: typeof e.code === 'number' ? e.code : 1,
          });
        });
      }));

  let sawNotFound = 0;
  let lastErr = '';
  for (const cmd of cmds) {
    const r = await runCmd(cmd.file, cmd.args);
    if (r.enoent) {
      sawNotFound++;
      continue;
    }
    if (r.ok) {
      let chosen = r.stdout.trim();
      if (!chosen) return { ok: true, cancelled: true };
      if (platform !== 'win32' && chosen.length > 1) chosen = chosen.replace(/\/+$/, '');
      return { ok: true, path: chosen };
    }
    if (platform === 'darwin' && (r.code === 1 || /-128|user canceled/i.test(r.stderr))) {
      return { ok: true, cancelled: true };
    }
    if (platform === 'linux' && r.code === 1 && !/cannot open display|gtk-warning.*display/i.test(r.stderr)) {
      return { ok: true, cancelled: true };
    }
    lastErr = r.stderr.trim() || `folder picker exited with code ${r.code ?? 'unknown'}`;
  }
  if (sawNotFound === cmds.length) {
    throw new OneError('No graphical folder picker is available on this computer — enter the folder path below.', 409);
  }
  throw new OneError(`Could not open folder picker: ${lastErr || 'unknown error'}`, 500);
}

async function enginesView() {
  await claudeModelsSoon();
  return Promise.all(
    engines.ENGINES.map(async (id) => {
      const a = engines.available(id);
      const cliId = engineInstall.cliFor(id);
      const installed = id === 'local' ? true : Boolean(cliId ? engineInstall.resolveBin(cliId) : false);
      return {
        id,
        label: engines.LABEL[id],
        version: engines.VERSION[id] || null,
        available: a.ok,
        ...(a.why ? { why: a.why } : {}),
        installed,
        // The first setup waits for agy: an account that is signed in already is chosen there by itself.
        signedIn: id === 'agy' ? await engines.agySoon(state().setupDone ? undefined : 45_000) : await engines.signedIn(id),
        // The CLI it runs on: in the image (Codex), or installed on first use (Claude Code, Antigravity: engineinstall.ts).
        ...(engineInstall.enabled() && cliId ? { cli: engineInstall.status(cliId) } : {}),
        models: engineModels(id),
        // A Local model: the llm services it can run on (no sign-in).
        ...(id === 'local' ? { services: oneServices.anthropicLlms().map((x) => ({ id: x.id, label: x.label, url: x.typed, model: x.model ?? x.models?.[0] ?? '', models: x.models ?? [], hasToken: !!x.token, ...(x.context ? { context: x.context } : {}) })) } : {}),
      };
    }),
  );
}

// ---------------------------------------------------------------- secrets

const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
function readSecrets(): Record<string, string> {
  return readOwn<Record<string, string>>('secrets.json') ?? {};
}
function setSecret(name: unknown, value: unknown) {
  const n = String(name ?? '');
  if (!SECRET_NAME.test(n) || NEVER_PASSED.has(n) || /^(UPA_|LP_|CLAUDE_|KRIYA_)/.test(n)) throw new OneError('a secret name is like GH_TOKEN: A-Z, 0-9 and _, not a platform name');
  const v = String(value ?? '');
  if (!v || v.length > 16384) throw new OneError('the value is 1 to 16384 characters');
  writeOwn('secrets.json', { ...readSecrets(), [n]: v });
}
function deleteSecret(name: unknown) {
  // Its "Commands may use this" goes with it (a secret saved again under the name starts off).
  if (commandSecrets().includes(String(name ?? ''))) setCommandSecret(name, false);
  const s = readSecrets();
  delete s[String(name ?? '')];
  writeOwn('secrets.json', s);
}

// ---------------------------------------------------------------- the view

async function view() {
  const s = state();
  const { loadBrand, publicBrand } = await import('./brand.ts');
  const brand = publicBrand(loadBrand());
  const local = (process.env.KRIYA_ONE_URL || `http://localhost:${config.port}`).replace(/\/+$/, '');
  const automations = await import('./automations.ts')
    .then((a) => a.listAutomations().map((x: Record<string, any>) => (x.webhook ? { ...x, webhook: { ...x.webhook, ...hooks.urlFor(x.id, local) } } : x)))
    .catch(() => []);
  const hc = hooks.conf();
  const report = hooks.hostReport();
  applyHttps(); // kriya-native.sh may have reported the tailnet name since
  const engineList = await enginesView();
  const detectedProviders = detectSignedInProviders(engineList);
  // UX-SETUP1: In Kriya Native first-run setup, automatically enable the already-signed-in provider right away (0 extra clicks).
  if (isNativeRuntime() && !s.setupDone && !s.engine && detectedProviders.length > 0) {
    s.engine = { id: detectedProviders[0]!.id, model: '', effort: 'medium' };
    save();
  }
  return {
    mode: 'one',
    runtime: isNativeRuntime() ? 'native' : 'container',
    setupDone: s.setupDone,
    name: s.name,
    org: brand.org,
    logo: brand.logo.mark,
    designMd: readDesignMdInfo(),
    signedIn: claudeLogin.signedIn(),
    detectedProviders,
    engine: { chosen: s.engine, running: runningEngine(), restart: engineRestart(), efforts: EFFORTS, list: engineList, localNotes: LOCAL_NOTES, openaiNote: OPENAI_NOTE, ...(!s.setupDone && localPreset() ? { preset: localPreset() } : {}) },
    voice: {
      mode: s.voice.mode,
      effective: effectiveVoice(),
      nativeAvailable: isNativeRuntime(),
      native: { ...nativeVoiceDefaults(), ...(s.voice.native ?? {}) },
      engine: isNativeRuntime()
        ? {
            ...voiceEngineInstall.voiceEnginesStatus(config.voiceEngineDir),
            live: await voiceHost.status(),
            profile: detectProfile(),
            caps: voiceHost.capabilities(),
            autoSetup: voiceHost.autoSetupStatus(file('voice-autosetup.json')),
            cpu: voiceHost.cpu(),
            block: voiceHost.nativeBlock(),
          }
        : null,
      fallback: voiceFallbackOn(),
      asr: voiceView('asr'),
      tts: voiceView('tts'),
      browser: { ...BROWSER_DEFAULTS, ...(s.voice.browser ?? {}) },
      mirror: voiceModels.mirrorView(browserVoice()),
      revisions: voiceModels.REVISIONS,
      upstream: voiceModels.UPSTREAM_REPOS,
    },
    secrets: Object.keys(readSecrets()).sort(),
    secretsForCommands: commandSecrets(),
    // S8: natively, what really protects the machine (the OS guard, engines, vault key custody, egress, tool tokens).
    nativeSecurity: (await import('./nativesecurity.ts')).nativeSecurityView((await import('./onevault.ts')).vaultKeyStatus()),
    // NAT-BROWSER1: the web browser's browser (an installed Chrome / Edge / Brave / Chromium, or Kriya's own), or why none.
    browser: (await import('./browserinstall.ts')).browserView(),
    // NAT-TOOLS1: programming tools on PATH (bundled Node.js, Python via uv, Git, and non-bundled links).
    progTools: (await import('./progtools.ts')).toolsView(),
    automations,
    vocab: (await import('./onework.ts')).readVocab().terms,
    phones: onePhones.list(),
    coach: coach.summary(),
    telegram: telegram.view(),
    github: githubAccount.view(),
    https: https.view(),
    services: oneServices.view(),
    models: oneModels.view(),
    codetools: codetools.view(),
    files: filesearch.view(),
    hooks: { mode: hc.mode, url: hc.url, base: hooks.publicBase(hc, report), local: `${local}/hooks`, funnel: report.funnel ?? null },
    skills: oneSkills.view(),
    publish: publish.summary(),
    network: oneNetwork.view(),
    oneVersion: oneVersion.version(),
    shares: oneVersion.shares().length,
    deferred: ['SMS one-time codes'],
    // SET2: the view preferences (settingsMode only once chosen: the page falls back to this browser's, then Express).
    prefs: { ...(s.prefs ?? {}) },
    // SET2 (Q1): the email and social connectors that are there; Sign-ins shows a tile only for these.
    connectors: await connectorsView(),
  };
}

// ---------------------------------------------------------------- backend console logs (GET /api/one/logs)

const LOG_RING_MAX = 400;
const LOG_FILE_TAIL_BYTES = 256 * 1024;
const stdoutRing: string[] = [];
const stderrRing: string[] = [];
let stdoutCarry = '';
let stderrCarry = '';
let consoleCaptured = false;

function pushRing(ring: string[], carryRef: 'out' | 'err', chunk: string) {
  const prev = carryRef === 'out' ? stdoutCarry : stderrCarry;
  const combined = (prev + chunk).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const parts = combined.split('\n');
  const tail = parts.pop() ?? '';
  if (carryRef === 'out') stdoutCarry = tail.slice(-2000);
  else stderrCarry = tail.slice(-2000);
  for (const raw of parts) {
    ring.push(raw.slice(0, 2000));
    if (ring.length > LOG_RING_MAX) ring.shift();
  }
}

/** Tap process.stdout / process.stderr into a bounded 400-line ring buffer (idempotent, non-intrusive). */
export function captureConsoleLogs(): void {
  if (consoleCaptured) return;
  consoleCaptured = true;
  const wrap = (stream: NodeJS.WriteStream, ring: string[], kind: 'out' | 'err') => {
    const orig = stream.write.bind(stream) as (...a: any[]) => boolean;
    stream.write = ((chunk: any, ...rest: any[]) => {
      try {
        const text = typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
        if (text) pushRing(ring, kind, text);
      } catch {
        // never break stdout/stderr logging
      }
      return orig(chunk, ...rest);
    }) as typeof stream.write;
  };
  wrap(process.stdout, stdoutRing, 'out');
  wrap(process.stderr, stderrRing, 'err');
}

/** Scrub setup codes, tokens, cookies, passwords, and API keys from a backend console line before returning to UI. */
export function scrubLogLine(line: string, extraSecrets: string[] = []): string {
  let out = String(line ?? '');
  for (const s of extraSecrets) {
    if (s && s.length >= 6) out = out.split(s).join('[REDACTED]');
  }
  out = out
    .replace(/(first-run setup code:\s*)[A-Z0-9]{4}-[A-Z0-9]{4}/gi, '$1[REDACTED]')
    .replace(/([?&]code=)[A-Za-z0-9._~%+-]+/gi, '$1[REDACTED]')
    .replace(/((?:authorization\s*[:=]\s*)?bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/((?:set-cookie\s*:\s*[^=]+=|kriya_one_auth(?:_\d+)?=|kriya_auth=|x-upa-panel\s*[:=]\s*))([^\s;,"']+)/gi, '$1[REDACTED]')
    .replace(/\b((?:upa_password|upa_token|anthropic_api_key|anthropic_auth_token|openai_api_key|claude_code_oauth_token|password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,&;]+)/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED]');
  return out;
}

/** Native instance log directory (`KRIYA_LOGS_DIR` or `KRIYA_LOG_DIR`, else `~/Kriya/<name>/logs` beside `paths.home`). */
export function resolveNativeLogDir(homeDir = paths.home, env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.KRIYA_LOGS_DIR?.trim() || env.KRIYA_LOG_DIR?.trim();
  if (dir) return path.resolve(dir);
  return path.join(path.dirname(homeDir), 'logs');
}

function readTailLines(filePath: string, limit: number): string[] | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    if (stat.size === 0) return [];
    const start = Math.max(0, stat.size - LOG_FILE_TAIL_BYTES);
    const len = stat.size - start;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, buf, 0, len, start);
    } finally {
      fs.closeSync(fd);
    }
    const raw = buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = raw.split('\n');
    // Drop leading partial line if we seeked mid-file, and trailing empty string from final newline.
    if (start > 0 && lines.length > 1) lines.shift();
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.slice(-limit);
  } catch {
    return null;
  }
}

/**
 * Tail the backend console logs (scrubbed): reads `~/Kriya/<name>/logs/server.log` + `server.err.log` in native mode
 * when present, falling back to the bounded in-memory stdout/stderr ring buffer (container / dev / test mode).
 */
export function readBackendLogs(opts: {
  lines?: number;
  logDir?: string;
  runtime?: 'native' | 'container';
  ringOut?: string[];
  ringErr?: string[];
} = {}) {
  const limit = Math.max(10, Math.min(LOG_RING_MAX, Math.floor(Number(opts.lines) || 200)));
  const runtime = opts.runtime ?? (isNativeRuntime() ? 'native' : 'container');
  const logDir = opts.logDir ?? (runtime === 'native' ? resolveNativeLogDir() : '');
  const outPath = logDir ? path.join(logDir, 'server.log') : '';
  const errPath = logDir ? path.join(logDir, 'server.err.log') : '';
  const fileOut = outPath ? readTailLines(outPath, limit) : null;
  const fileErr = errPath ? readTailLines(errPath, limit) : null;
  const memOut = opts.ringOut ?? [...stdoutRing, ...(stdoutCarry ? [stdoutCarry] : [])];
  const memErr = opts.ringErr ?? [...stderrRing, ...(stderrCarry ? [stderrCarry] : [])];
  const extraSecrets = setupCode ? [setupCode] : [];
  const lines = (fileOut !== null && fileOut.length > 0 ? fileOut : memOut.slice(-limit)).map((l) => scrubLogLine(l, extraSecrets));
  const errLines = (fileErr !== null && fileErr.length > 0 ? fileErr : memErr.slice(-limit)).map((l) => scrubLogLine(l, extraSecrets));
  return {
    ok: true as const,
    runtime,
    logPath: fileOut !== null ? outPath : null,
    errLogPath: fileErr !== null ? errPath : null,
    lines,
    errLines,
    updatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------- restarts, and the settings Kriya changes itself

export type RestartMode = 'launchd' | 'systemd' | 'supervisor' | 'respawn';

/**
 * How this process should restart itself cleanly:
 * - launchd: exit 75 (macOS KeepAlive { SuccessfulExit: false } brings it back)
 * - systemd: exit 75 (Linux Restart=on-failure brings it back)
 * - supervisor: exit 75 (Windows PowerShell supervisor loop brings it back)
 * - respawn: detached self-respawn after closing sockets (unsupervised native)
 */
export function detectRestartMode(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  ppid: number = process.ppid,
): RestartMode {
  if (platform === 'linux' && env.INVOCATION_ID) return 'systemd';
  if (platform === 'darwin' && ((env.XPC_SERVICE_NAME && env.XPC_SERVICE_NAME.startsWith('in.getkriya.one.')) || ppid === 1)) return 'launchd';
  if (env.KRIYA_WIN_SUPERVISED === '1') return 'supervisor';
  return 'respawn';
}

type RestartHandler = (mode: RestartMode, why: string) => void;
let restartHandler: RestartHandler | null = null;

/** Register the process-level graceful restart executor (server/main.ts wires socket close + flush + exit/respawn). */
export function registerRestartHandler(fn: RestartHandler | null): void {
  restartHandler = fn;
}

/** Can Kriya One restart itself (container restart policy or Kriya Native supervisor/respawn)? */
export const canRestart = () => isNativeRuntime();

/** Spawn a detached replacement of this Node process (used for Windows / unsupervised native restarts). */
export function respawnDetachedSelf(): void {
  let stdio: 'ignore' | ['ignore', number, number] = 'ignore';
  try {
    const logDir = resolveNativeLogDir();
    if (fs.existsSync(logDir)) {
      const outFd = fs.openSync(path.join(logDir, 'server.log'), 'a');
      const errFd = fs.openSync(path.join(logDir, 'server.err.log'), 'a');
      stdio = ['ignore', outFd, errFd];
    }
  } catch {
    stdio = 'ignore';
  }
  const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
    cwd: process.cwd(),
    env: { ...process.env },
    detached: true,
    stdio,
    windowsHide: true,
  });
  child.unref();
  recordServerPid(child.pid); // NAT-ORPHAN1: kriya-native.sh stop finds the new server at once
}

/** Restart now (launchd/systemd/supervisor exit 75, or a detached respawn when started by hand). */
export function restartSelf(why: string) {
  if (!canRestart()) throw new OneError('only an installed Kriya One restarts itself (its service manager brings it back)', 409);
  const mode = detectRestartMode();
  console.log(`kriya-one: restarting ${why} (${mode})`);
  setTimeout(() => {
    if (restartHandler) {
      restartHandler(mode, why);
      return;
    }
    if (mode === 'launchd' || mode === 'systemd' || mode === 'supervisor') {
      process.exit(75);
    } else {
      respawnDetachedSelf();
      process.exit(0);
    }
  }, 300).unref();
}

// Item 8 (onesettingsreg.ts): the engine and the voice mode, which the assistant may change after the user approves.
registerOneSetting({
  key: 'engine',
  category: 'assistant',
  title: 'The engine the assistant runs on',
  shape: '{ id: "claude" | "codex" | "agy" | "local", model?, service? (local: the llm service id) }',
  approval: 'ask',
  get: () => (st ? { ...chosenEngine(), running: runningEngine().id } : undefined),
  set: (v) => {
    if (!v || typeof v !== 'object') throw new OneError('the engine is { id, model?, service? }');
    const cur = chosenEngine();
    const b = v as { id?: unknown; model?: unknown; effort?: unknown; service?: unknown };
    const r = setEngine({ id: b.id, model: b.model ?? (b.id === cur.id ? cur.model : ''), effort: b.effort ?? cur.effort, service: b.service });
    return { restart: r.restart, ...(r.restart ? { note: `it runs on ${engines.LABEL[r.engine.id]} after a restart` } : {}) };
  },
});
registerOneSetting({
  key: 'voice.mode',
  category: 'voice',
  title: 'Where speech runs',
  shape: '"native" (Kriya Native background service) | "browser" | "servers" (the default speech services) | "off"',
  approval: 'ask',
  get: () => (st ? state().voice.mode : undefined),
  set: (v) => setVoice({ mode: v }, 'settings_change, approved by the user'),
});
registerOneSetting({
  key: 'appearance.theme',
  category: 'appearance',
  title: 'Theme (colours)',
  shape: '"system" (follow the computer\'s light / dark) | "light" | "dark" | "hc-light" | "hc-dark" (high contrast)',
  approval: 'none',
  get: () => (st ? (st.appearance?.theme ?? 'system') : undefined),
  set: (v) => (setUiTheme(v, 'settings_change'), { note: 'the OS view changes at once, other pages when they are next opened' }),
});
registerOneSetting({
  key: 'voice.fallback',
  category: 'voice',
  title: 'When a voice server is down, use this browser’s voice',
  shape: 'true | false',
  approval: 'ask',
  get: () => (st ? voiceFallbackOn() : undefined),
  set: (v) => (setVoiceFallback(v === true || v === 'on' || v === 'true' ? true : v === false || v === 'off' || v === 'false' ? false : v, 'settings_change, approved by the user'), {}),
});

// ---------------------------------------------------------------- the kriya-one command (0.4.7, U10)

/**
 * What the local command (onecli-run.ts `services`, `voice`) shows besides the services: the voice mode, its default
 * servers and the fallback. Kriya runs on this computer, so nothing needs a restart to reach a service.
 */
function cliState() {
  const s = state();
  return {
    voice: { mode: s.voice.mode, effective: effectiveVoice(), fallback: voiceFallbackOn(), asr: voiceView('asr'), tts: voiceView('tts'), warn: voiceWarnView().warn },
    restart: false,
    canRestart: canRestart(),
  };
}

/**
 * The command's requests (server/onecli.ts: only the server's uid can open the socket, so no cookie or panel token):
 * the services routes Settings → Models & services uses, and the Voice card's mode and fallback. Each change answers
 * with cliState(), so the command can say what the firewall lets through and whether to restart.
 */
async function cliRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: oneCli.CliCtx): Promise<boolean> {
  const by = 'the kriya-one command';
  try {
    if (p === '/cli/state' && method === 'GET') return ctx.json(res, 200, { ...cliState(), services: oneServices.view() }), true;
    // NAT-MIG2: kriya-one services import FILE (kriya-native import-services): an old services.json into the registry.
    if (p === '/cli/services/import' && method === 'POST') {
      const b = await ctx.readJson(req, 1024 * 1024);
      let r;
      try {
        r = oneServices.importServices(b?.data);
      } catch (e) {
        if (e instanceof oneServices.ServiceError) throw new OneError(e.message, e.status);
        throw e;
      }
      console.log(`services: ${by} imported a services.json: added ${r.added.join(', ') || 'nothing'}${r.present.length ? `; already there ${r.present.join(', ')}` : ''}${r.skipped.length ? `; skipped ${r.skipped.map((k) => k.id).join(', ')}` : ''}`);
      return ctx.json(res, 200, { ...r, ...cliState(), services: oneServices.view() }), true;
    }
    if (p.startsWith('/api/one/services')) {
      // The panel's answer, with the state after it (the route writes the answer itself: catch it).
      let out: { status: number; body: any } | null = null;
      const done = await oneServices.route(req, res, p, method, { json: (_r, status, body) => void (out = { status, body }), readJson: ctx.readJson });
      if (!done || !out) return false;
      const o = out as { status: number; body: any };
      return ctx.json(res, o.status, o.status < 300 && o.body && typeof o.body === 'object' && !Array.isArray(o.body) ? { ...o.body, ...cliState() } : o.body), true;
    }
    if (p === '/api/one/voice' && method === 'POST') {
      const b = await ctx.readJson(req);
      // The mode, and for servers the default speech-to-text / text-to-speech by id; the browser choices stay as saved.
      setVoice({ mode: b.mode, ...(b.asr ? { asr: { id: b.asr } } : {}), ...(b.tts ? { tts: { id: b.tts } } : {}) }, by);
      return ctx.json(res, 200, cliState()), true;
    }
    if (p === '/api/one/voice/fallback' && method === 'POST') return setVoiceFallback((await ctx.readJson(req)).on, by), ctx.json(res, 200, cliState()), true;
    // 0.4.9 R8: the rest of what setup and a migration need, with no clicking.
    // Settings → Vocabulary. The owner on the machine imports: saved as Settings saves it (no approval card, which is
    // for what an assistant proposes). replace: the whole list; else merged (a word already there gets the variants).
    if (p === '/cli/vocab' && method === 'GET') return ctx.json(res, 200, (await import('./onework.ts')).readVocab()), true;
    // kriya-one vocab import: the file's text, read by the same parser and merge as Settings → Vocabulary → Import a
    // list (onework.importVocabList: lines, JSON, Markdown tables); --replace makes it the whole list. {terms} (the
    // list as JSON) is taken too.
    if (p === '/cli/vocab' && method === 'POST') {
      const b = await ctx.readJson(req, 1024 * 1024);
      const text = typeof b.text === 'string' ? b.text : Array.isArray(b.terms) ? JSON.stringify({ terms: b.terms }) : null;
      if (text === null) throw new OneError('text (the file) or terms (a list) is needed');
      if (b.replace) {
        const w = await import('./onework.ts');
        let terms;
        try {
          terms = w.parseVocabList(text);
        } catch (e) {
          if (e instanceof (await import('./localwork.ts')).WorkError) throw new OneError(e.message, e.status);
          throw e;
        }
        if (!terms.length) throw new OneError('no words in it: lines "word: a, b", a table "Word | Sounds like", or JSON');
        const s = await saveVocab(terms);
        return ctx.json(res, 200, { ...s, imported: terms.length, added: terms.length, updated: 0, replaced: true }), true;
      }
      const out = (await importVocab({ text })) as { added: number; updated: number; total: number; terms: unknown[] };
      return ctx.json(res, 200, { terms: out.terms, imported: out.total, added: out.added, updated: out.updated, replaced: false }), true;
    }
    // Settings → Devices → Network: its own route and answer.
    if (p === '/api/one/network' && method === 'GET') return oneNetwork.route(req, res, p, method, ctx);
    // Settings → Brand: the name and business name (one left out stays), the logo (base64 in JSON: the socket's
    // requests are JSON), and the badge the installer set (KRIYA_ONE_DISPLAY_NAME / KRIYA_ONE_ACCENT: read-only here).
    const brandView = () => ({ name: state().name, org: readBrand().org ?? null, logo: readBrand().kriyaOne?.logo ?? null, displayName: process.env.KRIYA_ONE_DISPLAY_NAME || null, accent: process.env.KRIYA_ONE_ACCENT || null });
    if (p === '/cli/brand' && method === 'GET') return ctx.json(res, 200, brandView()), true;
    if (p === '/cli/brand' && method === 'POST') {
      const b = await ctx.readJson(req);
      if (b.name === undefined && !state().name) throw new OneError('it has no name yet: give --assistant-name NAME too');
      setBrand({ name: b.name === undefined ? state().name : b.name, org: b.org === undefined ? readBrand().org : b.org });
      return ctx.json(res, 200, brandView()), true;
    }
    if (p === '/cli/logo' && method === 'POST') {
      const b = await ctx.readJson(req, Math.ceil((LOGO_MAX * 4) / 3) + 4096);
      setLogo(String(b.type ?? ''), Buffer.from(String(b.data ?? ''), 'base64'));
      return ctx.json(res, 200, brandView()), true;
    }
    if (p === '/cli/logo' && method === 'DELETE') return writeBrand(readBrand().org ?? null, null), ctx.json(res, 200, brandView()), true;
    // Settings → Machines → Get a join code (for Kriya Host). The address other machines use: --url, else the public one.
    if (p === '/cli/join-code' && method === 'POST') {
      const b = await ctx.readJson(req);
      return ctx.json(res, 201, await oneHosts.joinCode({ headers: {} } as http.IncomingMessage, { label: b.label, base: b.base || https.publicUrl() })), true;
    }
    return false;
  } catch (e) {
    if (e instanceof OneError || e instanceof oneServices.ServiceError || e instanceof oneHosts.OneHostsError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}

// ---------------------------------------------------------------- HTTP

export type Ctx = {
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>;
  readBody: (req: http.IncomingMessage, limit?: number) => Promise<Buffer>;
  authed: (req: http.IncomingMessage) => boolean;
  /** The Set-Cookie header value for a signed-in browser. */
  cookie: (req: http.IncomingMessage) => string;
  page: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  ui: (req: http.IncomingMessage, res: http.ServerResponse, p: string) => void;
};

/** While no password is set, only these load (the setup page, its code and the brand it wears). */
/** NAT-FV1 F7: a first-run POST /api/one/setup/password is between its check and setting the password. */
let claimingPassword = false;
const OPEN_WHILE_PENDING = (p: string) => p === '/setup' || p.startsWith('/api/one/') || p.startsWith('/ui/') || p === '/vendor/marked.js' || p === '/favicon.ico';

/**
 * The Kriya One routes, before http.ts's sign-in check. True when handled. Also the first-run gate: with no password
 * yet, every other page goes to /setup.
 */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, ctx: Ctx): Promise<boolean> {
  if (!isOne()) return false;
  const p = url.pathname;
  const method = req.method ?? 'GET';
  const s = state();
  try {
    if (!s.password) {
      if (p === '/setup') return ctx.page(req, res), true;
      if (p.startsWith('/ui/') || p === '/vendor/marked.js') return ctx.ui(req, res, p), true;
      if (!OPEN_WHILE_PENDING(p)) {
        if (p.startsWith('/api/')) return ctx.json(res, 409, { error: 'Kriya One is not set up yet: open /setup', code: 'pending' }), true;
        return res.writeHead(303, { location: '/setup' }).end(), true;
      }
    }
    // The Trust page (a device that doesn't trust this Kriya One's certificate authority yet): public, no secrets.
    if ((p === '/trust' || p.startsWith('/trust/')) && s.password) return https.publicRoute(req, res, p);
    // A webhook trigger (an outside service): no cookie, the automation's own secret (onehooks.ts).
    if (p.startsWith('/hooks/') || p === '/hooks') {
      if (!s.setupDone) return ctx.json(res, 409, { error: 'this Kriya One is not set up yet' }), true;
      return hooks.route(req, res, url);
    }
    // Microsoft sends the browser back here after a sign-in (mailaccounts.ts): no cookie, a state that counts once.
    if (p === mailAccounts.CALLBACK) return mailAccounts.publicRoute(req, res, url);
    if (p === '/login' && method === 'GET' && !s.password) return res.writeHead(303, { location: '/setup' }).end(), true;
    if (p === '/setup') {
      if (!ctx.authed(req)) return res.writeHead(303, { location: '/login' }).end(), true;
      return ctx.page(req, res), true;
    }
    // Signed in but setup not finished: the panel page goes back to the setup.
    if ((p === '/' || p === '/index.html') && !s.setupDone && ctx.authed(req)) return res.writeHead(303, { location: '/setup' }).end(), true;
    // Kriya Desktop's pairing code (onedesktop.ts): signs its window in once and lands on the panel (desk params kept).
    if (p === '/one/pair' && method === 'GET') {
      const r = oneDesktop.claim(url.searchParams.get('code'));
      if (r !== 'ok') return res.writeHead(303, { location: `/login?pair=${r}` }).end(), true;
      const next = new URLSearchParams();
      for (const k of ['desk', 'tv', 'clickerToken']) if (url.searchParams.has(k)) next.set(k, url.searchParams.get(k)!);
      res.setHeader('set-cookie', ctx.cookie(req));
      return res.writeHead(303, { location: `/${next.size ? `?${next}` : ''}` }).end(), true;
    }
    // Kriya Desktop's health and incidents (as it posts them to the launchpad), with the panel cookie.
    if (p === '/api/desk-health' && method === 'POST') {
      if (!ctx.authed(req)) return ctx.json(res, 401, { error: 'sign in' }), true;
      try {
        return ctx.json(res, 200, oneDesktop.report(await ctx.readJson(req, 256 * 1024))), true;
      } catch (e) {
        return ctx.json(res, (e as { status?: number }).status ?? 500, { error: (e as Error).message }), true;
      }
    }
    // The Kriya app with its device token (no cookie): this assistant, where a launchpad lists the phone's assistants.
    if (onePhones.deviceRoute(req, res, p, ctx.json)) return true;
    if (!p.startsWith('/api/one/')) return false;

    // No sign-in (kriya-one open, the installer's wait): also whether an app was installed from this machine's browser, and
    // its name, for the desktop shortcut's launcher (appinstall.ts; deploy/one/install.sh shortcut_launcher).
    if (p === '/api/one/status') {
      res.setHeader('x-upa-boot', panelAuth.BOOT_ID);
      return ctx.json(res, 200, { mode: 'one', ...(isNative() ? { runtime: 'native' } : {}), pending: !s.password, ...(!s.password ? { codeNeeded: !thisMachine(req), ...(movedAside ? { startedAgain: true } : {}) } : {}), setupDone: s.setupDone, signedIn: claudeLogin.signedIn(), engine: runningEngine().id, appInstalled: appInstall.installedHere(), appName: (await import('./brand.ts')).webManifest().name }), true;
    }
    // L4: Loopback-only graceful shutdown endpoint for native supervisors/stop scripts (authenticated via per-boot 0600 token).
    if (p === '/api/one/shutdown' && method === 'POST') {
      if (!isNative()) return ctx.json(res, 404, { error: 'not available' }), true;
      const remote = req.socket.remoteAddress ?? '';
      const isLocal = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
      const given = String(req.headers['x-kriya-shutdown'] ?? '');
      if (!isLocal || !validShutdownToken(given)) return ctx.json(res, 403, { error: 'forbidden' }), true;
      ctx.json(res, 200, { ok: true, shuttingDown: true });
      setTimeout(() => {
        if (shutdownHandler) shutdownHandler();
        else process.exit(0);
      }, 150).unref();
      return true;
    }
    // Every change comes from the setup page itself (its panel token), never from a canvas page with the cookie.
    // A token the server doesn't know any more (it restarted, or the page is older than a day): code 'panel-token',
    // and the page loads itself again for a new one (web/one/core.js api).
    // A page that never had one (the assistant's web browser, R9): 'panel-none', said plainly; the page doesn't reload.
    // NAT-FV1 F3 (specs/authTheme.qnt NoUnauthedWriteWhilePending, NoRedirectLoop): while no password is set, every
    // route past this line needs a sign-in nobody can have yet. It is answered 409 with code 'pending', never 401, so
    // no page (web/one/core.js api) ever goes to /login, which the pending server sends back to /setup: the
    // /setup ↔ /login cycle can't be built, whatever a pending page calls. Only the routes above stay open.
    res.setHeader('x-upa-boot', panelAuth.BOOT_ID);
    if (!s.password && p !== '/api/one/setup/password') return ctx.json(res, 409, { error: 'Kriya One is not set up yet: create the password first', code: 'pending' }), true;
    if (method !== 'GET' && !panelAuth.fromPanel(req)) throw panelAuth.hasPanelHeader(req) ? new OneError('only the Kriya One settings page itself can change this', 403, 'panel-token') : new OneError(panelAuth.SETTINGS_REFUSED, 403, 'panel-none');
    if (p === '/api/one/setup/password' && method === 'POST') {
      if (s.password) throw new OneError('the password is set already: change it in the settings', 409);
      // NAT-FV1 F7: the first-run claim is taken before the first await, so two concurrent first-run posts can't both
      // pass the check above while the body is still being read (the second is refused; it may try again).
      if (claimingPassword) throw new OneError('a password is being set right now: try again in a moment', 409, 'claiming');
      claimingPassword = true;
      try {
        const b = await ctx.readJson(req);
        if (s.password) throw new OneError('the password is set already: change it in the settings', 409);
        const code = String(b.code ?? '').trim().toUpperCase();
        // This machine: no code. Another device: the code the installer printed (Kriya's log shows it again).
        if (!thisMachine(req) && (!setupCode || code.length !== setupCode.length || !crypto.timingSafeEqual(Buffer.from(code), Buffer.from(setupCode)))) throw new OneError(code ? 'the setup code is not right: it is in the install output (or in Kriya’s log on the computer it runs on: kriya-native.sh logs)' : 'from another device, the setup code is needed: it is in the install output (or in Kriya’s log on the computer it runs on: kriya-native.sh logs)', 403);
        setPassword(b.password);
        setupCode = '';
      } finally {
        claimingPassword = false;
      }
      res.setHeader('set-cookie', ctx.cookie(req));
      return ctx.json(res, 200, { ok: true }), true;
    }
    if (!ctx.authed(req)) return ctx.json(res, 401, { error: 'sign in' }), true;
    // Is this page's panel token still good? (web/one/core.js asks when the page is shown again: a restart forgets them.)
    if (p === '/api/one/panel' && method === 'GET') return ctx.json(res, 200, { panel: panelAuth.fromPanel(req) }), true;

    if (p === '/api/one/state' && method === 'GET') return ctx.json(res, 200, await view()), true;
    // NAT-PROG1: download progress snapshot, SSE event stream, dismiss, and voice-model prefetch retry.
    if (p === '/api/one/downloads' && method === 'GET') return ctx.json(res, 200, { items: downloads.snapshot() }), true;
    if (p === '/api/one/downloads/dismiss' && method === 'POST') {
      const b = await ctx.readJson(req);
      return ctx.json(res, 200, { ok: true, dismissed: typeof b?.id === 'string' ? downloads.dismiss(b.id) : false, items: downloads.snapshot() }), true;
    }
    if (p === '/api/one/downloads/events' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      const send = (items: unknown[]) => res.write(`data: ${JSON.stringify({ type: 'downloads', items })}\n\n`);
      send(downloads.snapshot());
      const off = downloads.onChange(send);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => {
        off();
        clearInterval(ping);
      });
      return true;
    }
    // NAT-MODELSAVE1: "Try again" of a model that couldn't be downloaded (or that its server didn't have yet).
    const again = method === 'POST' && p.match(/^\/api\/one\/model-changes\/([\w.:-]{1,64})\/retry$/);
    if (again) return ctx.json(res, 200, { ok: modelSwap.retry(again[1]!), items: downloads.snapshot() }), true;
    if (p === '/api/one/voice/prefetch' && method === 'POST') {
      const nv = s.voice?.native;
      const bv = s.voice?.browser;
      const choice =
        effectiveVoice() === 'native' && nv
          ? { asr: nv.asr, tts: nv.tts === 'auto' ? resolveActiveVoiceModels().tts : nv.tts, device: 'wasm' }
          : bv ?? { asr: DEFAULT_ASR, tts: DEFAULT_TTS, device: 'auto' };
      const started = voiceModels.retryPrefetch(choice);
      return ctx.json(res, 200, { ok: started, items: downloads.snapshot() }), true;
    }
    if (p === '/api/one/appearance' && method === 'GET') return ctx.json(res, 200, { theme: uiTheme() || 'system', chosen: !!uiTheme() }), true;
    if (p === '/api/one/appearance' && method === 'POST') return ctx.json(res, 200, setUiTheme((await ctx.readJson(req))?.theme)), true;
    if (p === '/api/one/prefs' && method === 'GET') return ctx.json(res, 200, { prefs: { ...(s.prefs ?? {}) } }), true;
    if (p === '/api/one/prefs' && method === 'POST') return ctx.json(res, 200, setPrefs(await ctx.readJson(req))), true;
    if (p === '/api/one/instructions' && method === 'GET') return ctx.json(res, 200, readInstructions()), true;
    if (p === '/api/one/instructions' && method === 'POST') return ctx.json(res, 200, writeInstructions(await ctx.readJson(req))), true;
    if (p === '/api/one/startup' && method === 'GET') return ctx.json(res, 200, (await import('./master.ts')).startupView()), true;
    if (p === '/api/one/startup' && method === 'POST') {
      try {
        memcap.setLimit((await ctx.readJson(req)).indexTokens);
      } catch (err) {
        throw new OneError((err as Error).message, 400);
      }
      return ctx.json(res, 200, (await import('./master.ts')).startupView()), true;
    }
    if (p === '/api/one/brand' && method === 'POST') return setBrand(await ctx.readJson(req)), ctx.json(res, 200, await view()), true;
    if (p === '/api/one/logo' && method === 'PUT') return setLogo(String(req.headers['content-type'] ?? ''), await ctx.readBody(req, LOGO_MAX + 1)), ctx.json(res, 200, await view()), true;
    if (p === '/api/one/logo' && method === 'DELETE') return writeBrand(readBrand().org ?? null, null), ctx.json(res, 200, await view()), true;
    if (p === '/api/one/design-md' && method === 'GET') {
      const f = designMdPath();
      if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return ctx.json(res, 404, { error: 'no brand design file uploaded' }), true;
      const body = fs.readFileSync(f);
      res.writeHead(200, {
        'content-type': 'text/markdown; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': 'attachment; filename="DESIGN.md"',
        'content-length': String(body.length),
      });
      res.end(body);
      return true;
    }
    if (p === '/api/one/design-md' && method === 'PUT') return setDesignMd(await ctx.readBody(req, DESIGN_MD_MAX_BYTES + 1)), ctx.json(res, 200, await view()), true;
    if (p === '/api/one/design-md' && method === 'DELETE') return removeDesignMd(), ctx.json(res, 200, await view()), true;
    if (p === '/api/one/claude' && method === 'GET') return ctx.json(res, 200, await claudeLogin.poll()), true;
    if (p === '/api/one/open-external' && method === 'POST') {
      if (!isNativeRuntime()) throw new OneError('opening the system browser is only available in Kriya Native mode', 409);
      if (!fromThisMachine(req).local) throw new OneError('opening the system browser is only available on this computer', 403);
      const b = await ctx.readJson(req);
      // check: the desktop shell opens it (shell.openExternal) once the URL passed the same allowlist (NAT-WIN5).
      return ctx.json(res, 200, await openExternalAuthUrl(b?.url, { check: b?.check === true })), true;
    }
    if (p === '/api/one/pick-folder' && method === 'POST') {
      if (!isNativeRuntime()) throw new OneError('native folder picker is only available in Kriya Native mode', 409);
      if (!fromThisMachine(req).local) throw new OneError('native folder picker is only available on this computer', 403);
      return ctx.json(res, 200, await pickNativeFolder()), true;
    }
    const cm = p.match(/^\/api\/one\/claude\/(start|code|key|cancel)$/);
    if (cm && method === 'POST') {
      const b = await ctx.readJson(req);
      const was = claudeLogin.signedIn();
      const out = cm[1] === 'start' ? await claudeLogin.start(b.method) : cm[1] === 'code' ? await claudeLogin.sendCode(b.code) : cm[1] === 'key' ? await claudeLogin.key(b.key) : await claudeLogin.cancel();
      if (!was && out.signedIn && runningEngine().id === 'claude') for (const fn of signedInHooks) fn();
      return ctx.json(res, 200, out), true;
    }
    if (p === '/api/one/engine' && method === 'POST') return ctx.json(res, 200, setEngine(await ctx.readJson(req))), true;
    // A Local model typed in the Engine step (first run or Settings): its models, Test, and Test-and-use.
    if (p === '/api/one/engine/local/models' && method === 'POST') return ctx.json(res, 200, await localModelsAt(await ctx.readJson(req))), true;
    if (p === '/api/one/engine/local/test' && method === 'POST') return ctx.json(res, 200, await connectLocal(await ctx.readJson(req))), true;
    if (p === '/api/one/header' && method === 'GET') return ctx.json(res, 200, await headerView()), true;
    if (p === '/api/one/voice/warn' && method === 'GET') {
      // A default speech server that was down is checked again first (a server back up stops the chip within a minute).
      if (effectiveVoice() === 'servers') await oneServices.recheckDown([oneServices.defaultOf('asr')?.id, oneServices.defaultOf('tts')?.id].filter((x): x is string => !!x));
      return ctx.json(res, 200, voiceWarnView()), true;
    }
    if (p === '/api/one/engine/agy/models' && method === 'GET') return ctx.json(res, 200, await agyModelsView(url.searchParams.get('refresh') === '1')), true;
    const em = p.match(/^\/api\/one\/engine\/(\w+)(?:\/(start|code|key|cancel|logout|force-logout|install|import|test))?$/);
    if (em) {
      const id = em[1];
      if (!engines.isEngine(id)) throw new OneError('unknown engine', 404);
      if (!em[2] && method === 'GET') return ctx.json(res, 200, await engines.poll(id)), true;
      if (!em[2] || method !== 'POST') return ctx.json(res, 404, { error: 'not found' }), true;
      const b = em[2] === 'code' || em[2] === 'key' || em[2] === 'start' ? await ctx.readJson(req) : {};
      const was = await engines.signedIn(id).catch(() => null);
      const out = await engines.act(id, em[2], b);
      // The engine the master runs on was just signed in: the master starts again on the new login.
      if (was !== true && out.signedIn && id === runningEngine().id) for (const fn of signedInHooks) fn();
      // The engine registry (Settings → Engines, the master's CLAUDE.md) follows a sign-in or sign-out at once.
      // NAT-AGY3: a sign-out waits for it, so the page's next look at the registry never shows the old "signed in"
      // (the page also takes the answer's signedIn for the row at once).
      if ((was === true) !== out.signedIn) {
        const r = engineRegistry.refresh(out.signedIn ? `${id} signed in` : `${id} signed out`, { fresh: true });
        // (At most 5 s: another engine's CLI that hangs in the same check must not hold the answer.)
        if (em[2] === 'logout' || em[2] === 'force-logout') await Promise.race([r.catch(() => {}), new Promise((ok) => setTimeout(ok, 5000).unref())]);
        else void r;
      }
      return ctx.json(res, 200, out), true;
    }
    if (p === '/api/one/engines' && method === 'GET') {
      const fresh = url.searchParams.get('refresh') === '1' || !engineRegistry.list().length;
      const asked = url.searchParams.get('refresh') === '1';
      const list = fresh ? await engineRegistry.refresh(asked ? 'asked in Settings' : 'first look', { fresh: asked }) : engineRegistry.list();
      return ctx.json(res, 200, { engines: list, machines: engineRegistry.machineEngines(), settings: engineRegistry.settings(), workerTools: engineRegistry.workerToolsView(), kinds: engineRegistry.TASK_KINDS, nudgeDefault: engineRegistry.NUDGE_DEFAULT, autoCompactDefault: (await import('./autocompact.ts')).envThresholds(), running: runningEngine().id }), true;
    }
    if (p === '/api/one/engines/settings' && method === 'POST') return ctx.json(res, 200, { settings: engineRegistry.setSettings(await ctx.readJson(req)) }), true;
    if (p === '/api/one/desktop' && method === 'GET') return ctx.json(res, 200, oneDesktop.view()), true;
    if (p === '/api/one/desktop/pair' && method === 'POST') {
      const c = oneDesktop.newCode();
      const server = oneDesktop.serverAddress(req.headers);
      return ctx.json(res, 200, { ...c, server, link: oneDesktop.pairingLink(server, c.code, s.name ?? undefined) }), true;
    }
    if ((p === '/api/one/voice/engine' || p === '/api/one/voice/native/status') && method === 'GET') {
      const stateFile = file('voice-autosetup.json');
      // NAT-VOX2: the hardware, the computer test and what 'auto' runs here (and why); an install never tested gets
      // one test in the background when voice is quiet.
      const native = isNativeRuntime();
      if (native) voiceHost.benchmark.ensureOnce();
      const auto = native ? voiceHost.autoModels() : null;
      return ctx.json(res, 200, {
        nativeAvailable: native,
        engines: voiceEngineInstall.voiceEnginesStatus(config.voiceEngineDir),
        live: await voiceHost.status(),
        profile: { ...detectProfile(), ...(auto ? { defaultAsr: auto.asr, defaultTts: auto.tts } : {}) },
        ...(native ? { hw: voiceHost.benchmark.view() } : {}),
        caps: voiceHost.capabilities(),
        // NAT-VOX3: the processor (name, AVX) and why the native engine isn't used here (Settings → How voice runs here).
        cpu: voiceHost.cpu(),
        block: voiceHost.nativeBlock(),
        autoSetup: voiceHost.autoSetupStatus(stateFile),
        bootstrap: voiceHost.bootstrapStatus(stateFile),
      }), true;
    }
    // Windows: "Check again" on the card for the missing Visual C++ runtime: there now → the voice set-up goes on.
    if (p === '/api/one/voice/native/check' && method === 'POST') {
      if (!isNativeRuntime()) throw new OneError('the voice check is only available in Kriya Native mode', 409);
      const needs = voiceHost.nativeBlock()?.needs;
      if (needs) return ctx.json(res, 200, { ok: false, needs }), true;
      void triggerAutoSetupNativeVoice();
      return ctx.json(res, 200, { ok: true, bootstrap: voiceHost.bootstrapStatus(file('voice-autosetup.json')) }), true;
    }
    // NAT-VOX2: Settings → Voice → How voice runs here → "Re-test this computer" (≤ 10 s, its own process).
    if (p === '/api/one/voice/native/retest' && method === 'POST') {
      if (!isNativeRuntime()) throw new OneError('the computer test is only available in Kriya Native mode', 409);
      const before = nativeVoice() && voiceSwap.nativeNow(nativeVoice()!);
      const r = await voiceHost.retest();
      if (r.changed && nativeVoice()) voiceSwap.nativeSaved(nativeVoice()!, before);
      return ctx.json(res, 200, { ok: r.ok, ...(r.skipped ? { skipped: r.skipped } : {}), changed: r.changed, hw: voiceHost.benchmark.view() }), true;
    }
    if (p === '/api/one/voice/engine/install' && method === 'POST') {
      if (!isNativeRuntime()) throw new OneError('native voice engine install is only available in Kriya Native mode', 409);
      const blk = voiceHost.nativeBlock();
      if (blk?.needs) throw new OneError(blk.message, 409);
      const b = await ctx.readJson(req);
      const caps = voiceHost.capabilities();
      const autoMode = !b?.backend || b?.backend === 'auto' || b?.auto === true;
      const backend =
        b?.backend === 'audiocpp'
          ? 'audiocpp'
          : b?.backend === 'onnx'
            ? 'onnx'
            : caps.recommendedBackend;
      const result =
        backend === 'audiocpp'
          ? await voiceEngineInstall.installAudioCppEngine({ engineRoot: config.voiceEngineDir, preferGpu: b?.preferGpu !== false })
          : await voiceEngineInstall.installOnnxEngine({ engineRoot: config.voiceEngineDir });
      // Under Auto on Metal/Vulkan hosts, also ensure ONNX Runtime is installed so ONNX-only models and
      // audio.cpp missing-GGUF fallbacks work instantaneously without a mid-utterance install pause.
      let fallbackResult: unknown = null;
      if (autoMode && backend === 'audiocpp' && !voiceHost.getBackend('onnx').isInstalled(config.voiceEngineDir)) {
        fallbackResult = await voiceEngineInstall.installOnnxEngine({ engineRoot: config.voiceEngineDir }).catch((err) => {
          console.error(`kriya-one: optional ONNX fallback install failed: ${(err as Error).message}`);
          return null;
        });
      }
      return ctx.json(res, 200, {
        ok: true,
        backend,
        result,
        ...(fallbackResult ? { fallbackResult } : {}),
        engines: voiceEngineInstall.voiceEnginesStatus(config.voiceEngineDir),
        live: await voiceHost.status(),
        caps,
      }), true;
    }
    if (p === '/api/one/voice/engine/uninstall' && method === 'POST') {
      const b = await ctx.readJson(req);
      const caps = voiceHost.capabilities();
      const backend =
        b?.backend === 'audiocpp'
          ? 'audiocpp'
          : b?.backend === 'onnx'
            ? 'onnx'
            : caps.recommendedBackend;
      await voiceHost.unload({ stop: true, backend }).catch(() => {});
      const result =
        backend === 'audiocpp'
          ? voiceEngineInstall.uninstallAudioCppEngine(config.voiceEngineDir)
          : voiceEngineInstall.uninstallOnnxEngine(config.voiceEngineDir);
      return ctx.json(res, 200, {
        ok: true,
        backend,
        result,
        engines: voiceEngineInstall.voiceEnginesStatus(config.voiceEngineDir),
        live: await voiceHost.status(),
        caps,
      }), true;
    }
    if (p === '/api/one/voice/unload' && method === 'POST') {
      const b = (await ctx.readJson(req).catch(() => ({}))) ?? {};
      const backend = b.backend === 'audiocpp' || b.backend === 'onnx' || b.backend === 'auto' ? b.backend : undefined;
      const r = await voiceHost.unload({ stop: b.stop === true, backend });
      return ctx.json(res, 200, { ...r, live: await voiceHost.status(), caps: voiceHost.capabilities() }), true;
    }
    if (p === '/api/one/voice/test' && method === 'POST') return ctx.json(res, 200, await testVoice(await ctx.readJson(req))), true;
    if (p === '/api/one/voice' && method === 'POST') return ctx.json(res, 200, setVoice(await ctx.readJson(req))), true;
    if (p === '/api/one/voice/fallback' && method === 'POST') return ctx.json(res, 200, setVoiceFallback((await ctx.readJson(req)).on)), true;
    if (p === '/api/one/secrets' && method === 'PUT') {
      const b = await ctx.readJson(req);
      return setSecret(b.name, b.value), ctx.json(res, 200, { ok: true }), true;
    }
    // "Commands may use this" (secretpass.ts): the user's switch, here only (no agent verb sets it).
    if (p === '/api/one/secrets/commands' && method === 'POST') {
      const b = await ctx.readJson(req);
      try {
        return ctx.json(res, 200, { secretsForCommands: setCommandSecret(b.name, b.on === true) }), true;
      } catch (e) {
        throw new OneError((e as Error).message);
      }
    }
    // S9: local pages the user lets the canvas frame (http://localhost:<port>): the user's switch, here only.
    if (p === '/api/one/canvas/local-origins' && method === 'POST') {
      const b = await ctx.readJson(req);
      const { setLocalOriginApproved } = await import('./canvas.ts');
      try {
        return ctx.json(res, 200, { localOrigins: setLocalOriginApproved(b.origin, b.on !== false) }), true;
      } catch (e) {
        throw new OneError((e as Error).message);
      }
    }
    if (p === '/api/one/secrets' && method === 'DELETE') return deleteSecret((await ctx.readJson(req)).name), ctx.json(res, 200, { ok: true }), true;
    // The browser vault and one-time codes (onevault.ts): values go in, never come back out.
    if (p.startsWith('/api/one/vault') || p === '/api/one/otp') {
      const v = await import('./onevault.ts');
      if (await v.route(req, res, p, method, ctx.json, (r) => ctx.readJson(r))) return true;
    }
    // NAT-LNX1: Check again (setup and Settings → Protection) after the user ran the sandbox fix: probe the OS guard
    // afresh (sessions read the same cache, so they start without a restart) and answer the new protection view.
    // NAT-BROWSER1: Setup's Retry: install Kriya's own Chromium now (in the background; the page reloads the state).
    if (p === '/api/one/browser/install' && method === 'POST') {
      const b = await import('./browserinstall.ts');
      void b.installBrowser({ force: true }).catch(() => {});
      return ctx.json(res, 200, { ok: true, browser: b.browserView() }), true;
    }
    // NAT-TOOLS1: programming tools inventory, on-demand install (Python via uv, Windows MinGit, macOS CLT), and removal.
    if (p === '/api/one/tools' && method === 'GET') {
      const pt = await import('./progtools.ts');
      const refresh = new URL(req.url || p, 'http://localhost').searchParams.get('refresh') === '1';
      return ctx.json(res, 200, pt.toolsView({ refresh })), true;
    }
    if (p === '/api/one/tools/python/install' && method === 'POST') {
      const pt = await import('./progtools.ts');
      const { ToolInstallError } = await import('./managedtools.ts');
      try {
        const installed = await pt.installPython();
        return ctx.json(res, 200, { ok: true, installed, tools: pt.toolsView({ refresh: true }) }), true;
      } catch (e) {
        if (e instanceof ToolInstallError) throw new OneError(e.message, e.status);
        throw new OneError((e as Error).message || 'Python install failed', 502);
      }
    }
    if (p === '/api/one/tools/python' && method === 'DELETE') {
      const pt = await import('./progtools.ts');
      const { ToolInstallError } = await import('./managedtools.ts');
      try {
        pt.removePython();
        return ctx.json(res, 200, { ok: true, tools: pt.toolsView({ refresh: true }) }), true;
      } catch (e) {
        if (e instanceof ToolInstallError) throw new OneError(e.message, e.status);
        throw new OneError((e as Error).message || 'Could not remove Python', 400);
      }
    }
    if (p === '/api/one/tools/git/install' && method === 'POST') {
      const pt = await import('./progtools.ts');
      const { ToolInstallError } = await import('./managedtools.ts');
      try {
        const installed = await pt.installPortableGit();
        return ctx.json(res, 200, { ok: true, installed, tools: pt.toolsView({ refresh: true }) }), true;
      } catch (e) {
        if (e instanceof OneError) throw e;
        if (e instanceof ToolInstallError) throw new OneError(e.message, e.status);
        throw new OneError((e as Error).message || 'Git install failed', 502);
      }
    }
    if (p === '/api/one/tools/git' && method === 'DELETE') {
      const pt = await import('./progtools.ts');
      const { ToolInstallError } = await import('./managedtools.ts');
      try {
        pt.removePortableGit();
        return ctx.json(res, 200, { ok: true, tools: pt.toolsView({ refresh: true }) }), true;
      } catch (e) {
        if (e instanceof ToolInstallError) throw new OneError(e.message, e.status);
        throw new OneError((e as Error).message || 'Could not remove Git', 400);
      }
    }
    if (p === '/api/one/tools/git/dismiss' && method === 'POST') {
      const pt = await import('./progtools.ts');
      pt.dismissGitOffer();
      return ctx.json(res, 200, { ok: true, tools: pt.toolsView({ refresh: true }) }), true;
    }
    if (p === '/api/one/tools/offer/dismiss' && method === 'POST') {
      const pt = await import('./progtools.ts');
      pt.dismissToolOffer();
      return ctx.json(res, 200, { ok: true, tools: pt.toolsView({ refresh: true }) }), true;
    }
    if (p === '/api/one/guard/check' && method === 'POST') {
      const ng = (await import('./nativeguard.ts')).nativeGuardStatus(true);
      const view = (await import('./nativesecurity.ts')).nativeSecurityView((await import('./onevault.ts')).vaultKeyStatus());
      return ctx.json(res, 200, { ok: true, available: ng.available, nativeSecurity: view }), true;
    }
    if (p === '/api/one/password' && method === 'POST') {
      const b = await ctx.readJson(req);
      if (!checkPassword(String(b.current ?? ''))) throw new OneError('the current password is not right', 403);
      setPassword(b.password);
      res.setHeader('set-cookie', ctx.cookie(req));
      return ctx.json(res, 200, { ok: true }), true;
    }
    if (p === '/api/one/setup/finish' && method === 'POST') {
      if (!s.setupDone) {
        s.setupDone = true;
        // SET2: a new install's Settings start simple (Express); Advanced is one switch away.
        if (!s.prefs?.settingsMode) s.prefs = { ...(s.prefs ?? {}), settingsMode: 'express' };
        save();
        // Bug 3: In Kriya Native, apply the chosen engine directly to runtime config BEFORE readyHooks launch the
        // master, so the master starts immediately on Antigravity / Codex / Local / Claude with zero restart delay.
        if (isNativeRuntime()) {
          applySavedEngineToRuntime(s.engine);
        }
        // UX-SETUP1: Quietly trigger native voice bootstrap in background on setup completion (non-blocking, idempotent).
        if (isNativeRuntime() && process.env.KRIYA_VOICE_AUTO_SETUP !== '0') {
          void triggerAutoSetupNativeVoice();
        }
        const hooks = readyHooks;
        readyHooks = [];
        for (const fn of hooks) fn();
      }
      return ctx.json(res, 200, { ok: true }), true;
    }
    // Settings → Vocabulary: the user's own words for speech recognition (onework.ts); the voice reads GET /api/vocab.
    if (p === '/api/one/vocab' && method === 'GET') return ctx.json(res, 200, (await import('./onework.ts')).readVocab()), true;
    if (p === '/api/one/vocab' && (method === 'PUT' || method === 'POST')) return ctx.json(res, 200, await saveVocab((await ctx.readJson(req)).terms)), true;
    // Import a list (R11): {text} merged in; {text, preview: true} only parsed (what the dialog shows before Import).
    if (p === '/api/one/vocab/import' && method === 'POST') return ctx.json(res, 200, await importVocab(await ctx.readJson(req))), true;
    if (p === '/api/one/phones' && method === 'GET') return ctx.json(res, 200, onePhones.list()), true;
    if (p === '/api/one/phones' && method === 'POST') return ctx.json(res, 200, onePhones.pair((await ctx.readJson(req)).name)), true;
    if (p === '/api/one/phones/address' && method === 'POST') return onePhones.setAddress((await ctx.readJson(req)).address), ctx.json(res, 200, onePhones.list()), true;
    const pm = p.match(/^\/api\/one\/phones\/(d[a-f0-9]{4,16})(?:\/(agent-mode))?$/);
    if (pm && !pm[2] && method === 'DELETE') return ctx.json(res, 200, onePhones.revoke(pm[1]!)), true;
    if (pm && pm[2] === 'agent-mode' && method === 'POST') return ctx.json(res, 200, onePhones.setAgentMode(pm[1]!, (await ctx.readJson(req)).on === true)), true;
    // Settings → Devices → Meeting Coach (coach.ts): the pairing code, the Macs, context packs, sessions, retention.
    if (await coach.settingsRoute(req, res, p, method, ctx)) return true;
    // Settings → Devices → Telegram (telegram.ts): the token, pairing, on/off, Test. The token is never sent back.
    // Settings → Accounts → GitHub (githubaccount.ts, GH1): sign in with a link and a code, Cancel, Sign out. No token is
    // ever sent back: the view has the account, its repositories and when it runs out.
    // GH2: GitHub CLI's own sign-in by default; "import" takes the Developer terminal's `gh auth login` on a click; "org"
    // sets (or clears) an organisation's own GitHub App.
    if (p === '/api/one/accounts/github' && method === 'GET') return await githubAccount.probeTerminal(), ctx.json(res, 200, githubAccount.view()), true;
    const ghm = p.match(/^\/api\/one\/accounts\/github\/(start|cancel|signout|import|org)$/);
    if (ghm && method === 'POST') {
      const b = ghm[1] === 'start' || ghm[1] === 'org' ? ((await ctx.readJson(req).catch(() => ({}))) ?? {}) : {};
      const out = ghm[1] === 'start' ? await githubAccount.start({ workflow: b.workflow === true }) : ghm[1] === 'cancel' ? githubAccount.cancel() : ghm[1] === 'import' ? await githubAccount.importTerminal() : ghm[1] === 'org' ? githubAccount.setOrgApp(b) : await githubAccount.signOut();
      return ctx.json(res, 200, out), true;
    }
    if (await mailAccounts.route(req, res, p, method, ctx)) return true;
    if (p === '/api/one/telegram' && method === 'GET') return ctx.json(res, 200, telegram.view()), true;
    if (p === '/api/one/telegram' && method === 'DELETE') return ctx.json(res, 200, telegram.disconnect()), true;
    if (p === '/api/one/telegram/token' && method === 'POST') return ctx.json(res, 200, await telegram.connect((await ctx.readJson(req)).token)), true;
    if (p === '/api/one/telegram/on' && method === 'POST') return ctx.json(res, 200, telegram.setOn((await ctx.readJson(req)).on)), true;
    if (p === '/api/one/telegram/pair' && method === 'POST') return ctx.json(res, 200, telegram.startPairing()), true;
    if (p === '/api/one/telegram/pair' && method === 'DELETE') return ctx.json(res, 200, telegram.cancelPairing()), true;
    if (p === '/api/one/telegram/unpair' && method === 'POST') return ctx.json(res, 200, telegram.unpair()), true;
    if (p === '/api/one/telegram/test' && method === 'POST') return ctx.json(res, 200, await telegram.test()), true;
    if (p === '/api/one/https' && method === 'POST') {
      try {
        await https.save(await ctx.readJson(req));
        applyHttps();
        return ctx.json(res, 200, await view()), true;
      } catch (e) {
        if (e instanceof https.HttpsError) throw new OneError(e.message, e.status);
        throw e;
      }
    }
    if (p === '/api/one/https/phone' && method === 'POST') {
      try {
        const b = await ctx.readJson(req);
        const action = b?.action === 'off' ? 'off' : b?.action === 'check' ? 'check' : 'on';
        const result = await https.phoneAccess(action, { machineId: typeof b?.machineId === 'string' ? b.machineId : undefined });
        applyHttps();
        return ctx.json(res, 200, { result, state: await view() }), true;
      } catch (e) {
        if (e instanceof https.HttpsError) throw new OneError(e.message, e.status);
        throw e;
      }
    }
    if (p === '/api/one/hooks' && method === 'POST') {
      try {
        return hooks.setConf(await ctx.readJson(req)), ctx.json(res, 200, await view()), true;
      } catch (e) {
        if (e instanceof hooks.HooksError) throw new OneError(e.message, e.status);
        throw e;
      }
    }
    const am = p.match(/^\/api\/one\/automations\/([\w-]+)\/(run|pause|resume|secret|rotate)$/);
    if (am && method === 'POST') {
      const a = await import('./automations.ts');
      try {
        // The webhook's secret: shown to the user on this page only (never to the agent), on request.
        if (am[2] === 'secret' || am[2] === 'rotate') return ctx.json(res, 200, { secret: am[2] === 'secret' ? a.webhookToken(am[1]!) : a.rotateWebhookToken(am[1]!) }), true;
        const out = am[2] === 'run' ? await a.runNow(am[1]!, 'manual') : a.setPaused(am[1]!, am[2] === 'pause');
        return ctx.json(res, 200, { ok: true, result: out ?? null }), true;
      } catch (e) {
        if (e instanceof a.AutomationError) throw new OneError(e.message, e.status);
        throw e;
      }
    }
    // Machines joined with Kriya Host (server/onehosts.ts): join codes, the list, remove; the host-worker settings.
    if (p === '/api/one/machines' && method === 'GET') return ctx.json(res, 200, await oneHosts.machinesView(req)), true;
    // FG1: the Fleet map (⋯ → Workers → Fleet map): Kriya One, the machines and what each one serves (onefleet.ts).
    if (p === '/api/one/fleet' && method === 'GET') return ctx.json(res, 200, await (await import('./onefleet.ts')).view()), true;
    if (p === '/api/one/machines/join-code' && method === 'POST') return ctx.json(res, 201, await oneHosts.joinCode(req, await ctx.readJson(req))), true;
    if (p === '/api/one/clicker' && method === 'GET') return ctx.json(res, 200, (await import('./oneclicker.ts')).status()), true;
    if (p === '/api/one/clicker/air-click' && method === 'POST') {
      const oc = await import('./oneclicker.ts');
      const link = (await import('./onehostlink.ts')).oneHostLink();
      if (!link) throw new OneError('no machines are joined to this agent', 404);
      try {
        return ctx.json(res, 200, await oc.setAirClick(await ctx.readJson(req), link.call)), true;
      } catch (e) {
        if (e instanceof oc.ClickerError) throw new OneError(e.message, e.status);
        throw new OneError(`the machine didn't take it: ${(e as Error).message}`, 502);
      }
    }
    if (p === '/api/one/machines/settings' && method === 'POST') return ctx.json(res, 200, await oneHosts.setSettings(await ctx.readJson(req))), true;
    const mm = p.match(/^\/api\/one\/machines\/([a-z0-9-]{1,32})\/(remove|rename)$/);
    if (mm && method === 'POST') return ctx.json(res, 200, mm[2] === 'remove' ? await oneHosts.remove(mm[1]!) : await oneHosts.rename(mm[1]!, (await ctx.readJson(req)).label)), true;
    // EN1, EN2: Install / Uninstall a harness on a machine (onehosts.ts harness, host/harness.go).
    const hh = p.match(/^\/api\/one\/machines\/([a-z0-9-]{1,32})\/harness$/);
    if (hh && method === 'POST') return ctx.json(res, 200, await oneHosts.harness(hh[1]!, await ctx.readJson(req))), true;
    // EN3: Headless engine sign-in on a machine (onehosts.ts signinStatus / signinAct, host/signin.go).
    const ms = p.match(/^\/api\/one\/machines\/([a-z0-9-]{1,32})\/signin\/([a-z0-9-]+)(?:\/(start|code|cancel))?$/);
    if (ms && !ms[3] && method === 'GET') return ctx.json(res, 200, await oneHosts.signinStatus(ms[1]!, ms[2]!)), true;
    if (ms && ms[3] && method === 'POST') return ctx.json(res, 200, await oneHosts.signinAct(ms[1]!, ms[2]!, ms[3] as 'start' | 'code' | 'cancel', await ctx.readJson(req))), true;
    // HS1: the guard's settings for host workers on a machine (onehosts.ts guard, hosts/guard.ts).
    const gm = p.match(/^\/api\/one\/machines\/([a-z0-9-]{1,32})\/guard$/);
    if (gm && method === 'POST') return ctx.json(res, 200, await oneHosts.guard(gm[1]!, await ctx.readJson(req))), true;
    // NAT-HOST6: Allow sudo on a machine (onehosts.ts sudo; off by default, the panel asks the owner first).
    const sm = p.match(/^\/api\/one\/machines\/([a-z0-9-]{1,32})\/sudo$/);
    if (sm && method === 'POST') return ctx.json(res, 200, await oneHosts.sudo(sm[1]!, await ctx.readJson(req))), true;
    // HW-CAP: optional power-user per-machine worker scope limits (onehosts.ts limits, hosts/limits.ts).
    const lm = p.match(/^\/api\/one\/machines\/([a-z0-9-]{1,32})\/limits$/);
    if (lm && method === 'POST') return ctx.json(res, 200, await oneHosts.limits(lm[1]!, await ctx.readJson(req))), true;
    // HS1 rollout: Update Kriya Host on a machine joined before the guard (one click; onehosts.ts updateHost).
    const um = p.match(/^\/api\/one\/machines\/([a-z0-9-]{1,32})\/update-host$/);
    if (um && method === 'POST') return ctx.json(res, 200, await oneHosts.updateHost(um[1]!, await ctx.readJson(req).catch(() => null))), true;
    // KH1: resume the automatic Kriya Host updates a failure paused (onehosts.ts resumeUpdates, hosts/hostupdate.ts).
    if (p === '/api/one/machines/updates/resume' && method === 'POST') return ctx.json(res, 200, await oneHosts.resumeUpdates()), true;
    // Computer control per machine (server/onecomputer.ts, item B4): the switch, and Stop now.
    const ccm = p.match(/^\/api\/one\/machines\/([a-z0-9-]{1,32})\/computer(-stop)?$/);
    if (ccm && method === 'POST') {
      const oc = await import('./onecomputer.ts');
      const link = (await import('./onehostlink.ts')).oneHostLink();
      try {
        return ctx.json(res, 200, ccm[2] ? await oc.stop(link, ccm[1]!) : await oc.set(link, ccm[1]!, (await ctx.readJson(req)).on)), true;
      } catch (e) {
        if (e instanceof oc.ComputerError) throw new OneError(e.message, e.status);
        throw e;
      }
    }
    // Companion's work in the user's apps: the pinned agent-desktop 1.4.1 & per-machine "desktop.beta" flag, changed only
    // by the signed-in user (panel cookie + x-upa-panel token; never assistant/worker), and set up only while Companion is on.
    if (p === '/api/one/desktop-beta' && method === 'GET') {
      const ad = await import('./agentdesktop.ts');
      return ctx.json(res, 200, { ...ad.desktopBetaView(), setup: await ad.desktopSetup({ maxAgeMs: 5000 }) }), true;
    }
    if (p === '/api/one/desktop-beta' && method === 'POST') {
      const ad = await import('./agentdesktop.ts');
      try {
        ad.assertSettingsUser(req);
        const b = await ctx.readJson(req);
        const machine = typeof b.machine === 'string' && b.machine.trim() ? b.machine.trim() : 'local';
        if (b.on === true && !companion.isOn()) throw new OneError('Companion (Beta) is off. Switch it on first.', 409);
        return ctx.json(res, 200, { ...(await ad.setDesktopBeta(machine, b.on)), setup: await ad.desktopSetup({ maxAgeMs: 5000 }) }), true;
      } catch (e) {
        if (e instanceof ad.AgentDesktopError) throw new OneError(e.message, e.status);
        throw e;
      }
    }
    // Companion (Beta): on and off, by the signed-in user in Settings only.
    if (p === '/api/one/companion' && method === 'GET') return ctx.json(res, 200, { on: companion.isOn() }), true;
    if (p === '/api/one/companion' && method === 'POST') {
      const ad = await import('./agentdesktop.ts');
      try {
        ad.assertSettingsUser(req);
      } catch {
        throw new OneError('Companion (Beta) can only be changed by the signed-in user in Settings.', 403);
      }
      try {
        return ctx.json(res, 200, await companion.setOn((await ctx.readJson(req)).on)), true;
      } catch (e) {
        if (e instanceof companion.CompanionError) throw new OneError(e.message, e.status);
        throw e;
      }
    }
    // Connected apps (sdk.ts): their keys are made and removed by the signed-in user in Settings only.
    // So are the installed apps that may use the microphone (appmic.ts).
    if (p.startsWith('/api/one/sdk/') || /^\/api\/one\/mic-apps(\/|$)/.test(p)) {
      const ad = await import('./agentdesktop.ts');
      const user = () => {
        try {
          ad.assertSettingsUser(req);
        } catch {
          throw new OneError('Connected apps can only be changed by the signed-in user in Settings.', 403);
        }
      };
      if (await sdk.ownerRoute(req, res, p, user, ctx.json, ctx.readJson)) return true;
      if (await appMic.route(req, res, p, user, ctx.json, ctx.readJson)) return true;
    }
    if (p === '/api/one/desktop-beta/check' && method === 'POST') {
      const ad = await import('./agentdesktop.ts');
      try {
        ad.assertSettingsUser(req);
        return ctx.json(res, 200, { ...(await ad.checkDesktopBeta()), setup: await ad.desktopSetup({ maxAgeMs: 5000 }) }), true;
      } catch (e) {
        if (e instanceof ad.AgentDesktopError) throw new OneError(e.message, e.status);
        throw e;
      }
    }
    // HY1: Settings → System → Disk, what old workers left on a machine. Only the signed-in user on that page.
    const lo = p.match(/^\/api\/one\/machines\/([a-z0-9-]{1,32})\/leftovers$/);
    if (lo && method === 'POST') {
      const ad = await import('./agentdesktop.ts');
      try {
        ad.assertSettingsUser(req);
      } catch (e) {
        throw new OneError((e as Error).message, 403);
      }
      return ctx.json(res, 200, await oneHosts.leftovers(lo[1]!, await ctx.readJson(req))), true;
    }
    const hm = p.match(/^\/api\/one\/host-workers\/([\w.-]{1,64})\/stop$/);
    if (hm && method === 'POST') return ctx.json(res, 200, await oneHosts.stopFromSettings(hm[1]!)), true;
    // SET2 "Restart Kriya" (Settings → System, Updates) and f94e10e's native restart: in the container (its restart
    // policy), and in Kriya Native (its service manager, or a relauncher when it was started by hand): server/onelogs.ts.
    if (p === '/api/one/restart' && method === 'GET') return ctx.json(res, 200, { how: onelogs.restartHow(), pid: process.pid, runtime: 'native' }), true;
    if (p === '/api/one/restart' && method === 'POST') {
      const how = onelogs.restartHow();
      ctx.json(res, 200, { ok: true, how, runtime: 'native' });
      onelogs.restartNow(how, 'from the settings');
      return true;
    }
    // SET2 Settings → System & diagnostics → Logs: the server's console, redacted; the settings page only (its panel
    // token), as it can name accounts, folders and machines.
    if (p === '/api/one/logs' && method === 'GET') {
      if (!panelAuth.fromPanel(req)) throw new OneError('the logs open only on the settings page', 403);
      const r = onelogs.readLogs(url.searchParams.get('lines'), Object.values(readSecrets()));
      // f94e10e's shape too (ok, runtime, updatedAt, outLines / errLines as text) for older pages and scripts.
      const text = (s: 'out' | 'err') => r.lines.filter((l) => l.stream === s).map((l) => l.text);
      return ctx.json(res, 200, { ...r, ok: true, runtime: 'native', updatedAt: r.at, outLines: text('out'), errLines: text('err') }), true;
    }
    if (p.startsWith('/api/one/services')) { const r = await oneServices.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/models')) { const r = await oneModels.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/oss')) { const r = await ossEngines.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/skills')) { const r = await oneSkills.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/accounts/firebase') || p.startsWith('/api/one/publish')) { const r = await publish.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/accounts/gcloud')) { const r = await gcloudAccount.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/codetools')) { const r = await codetools.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/files')) { const r = await filesearch.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/network')) { const r = await oneNetwork.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/version')) { const r = await oneVersion.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/update')) { const r = await nativeUpdater.route(req, res, p, method, { json: ctx.json, readJson: ctx.readJson, restartSelf }); if (r) return true; }
    if (p.startsWith('/api/one/backup')) { const r = await oneBackup.route(req, res, p, method, { json: ctx.json, readJson: ctx.readJson, fromPanel: panelAuth.fromPanel }); if (r) return true; }
    if (p.startsWith('/api/one/shares')) { const r = await oneShares.route(req, res, p, method, ctx); if (r) return true; }
    if (p.startsWith('/api/one/migrate')) { const r = await nativeMigrate.route(req, res, p, method, ctx); if (r) return true; }
    return ctx.json(res, 404, { error: 'not found' }), true;
  } catch (e) {
    if (e instanceof OneError || e instanceof nativeUpdater.UpdaterError || e instanceof nativeMigrate.MigrationError || e instanceof oneBackup.BackupError || e instanceof oneShares.SharesError || e instanceof voiceEngineInstall.VoiceEngineInstallError || e instanceof engineRegistry.RegistryError || e instanceof oneServices.ServiceError || e instanceof oneModels.ModelsError || e instanceof claudeLogin.LoginError || e instanceof engines.EngineError || e instanceof oneHosts.OneHostsError || e instanceof onePhones.PhoneSetupError || e instanceof telegram.TelegramError || e instanceof githubAccount.GithubError || e instanceof publish.PublishError || e instanceof RelayError) return ctx.json(res, e.status, { error: e.message, ...(e instanceof OneError && e.code ? { code: e.code } : {}) }), true;
    throw e;
  }
}
