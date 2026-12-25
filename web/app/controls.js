// The panel's actions handed to what drives them: the ⋯ menu (web/launchpad.js), the clicker, the gamepad, the
// phone's and the browser's scroll keys, Point & say, approvals by voice, failed recordings, voice focus.
import { initAudioRender } from '/ui/audiorender.js';
import { initBrowserScroll } from '/ui/browserscroll.js';
import { getBindings, initClicker } from '/ui/clicker.js';
import { createMusicVolume } from '/ui/clickervolume.js';
import { chime, cueSettings, stopThinking } from '/ui/cue.js';
import { dictateAction, dictating, openDictation } from '/ui/dictate.js';
import { initGamepad } from '/ui/gamepad.js';
import { themeOf } from '/ui/themeprefs.js';
import { installMenuItem } from '/ui/appinstall.js';
import { initLaunchpad } from '/ui/launchpad.js';
import { onScreen } from '/ui/onscreen.js';
import { initPhoneKeys } from '/ui/phonekeys.js';
import { initReview, pointApi } from '/ui/review.js';
import { initShortcuts, noteTalkSend, noteTalkStart, onShortcuts, talkKeysText } from '/ui/shortcuts.js';
import { setTalkKeys } from '/ui/composermic.js';
import { isSpeaking, repeatSpoken, speak, startListening, stopSpeaking, voice } from '/ui/voice.js';
import { clickerApprove, clickerChanges, initVoiceApprovals } from '/ui/voiceapprove.js';
import { initVoiceFailed } from '/ui/voicefailed.js';
import { initVoiceFocus } from '/ui/voicefocus.js';
import { openVsCodePicker, syncVsCodeTheme } from '/ui/vscodepicker.js';
import { api, ORIGIN } from '/ui/app/api.js';
import { pendingApprovals } from '/ui/app/approvals.js';
import { frame, step, viewItems } from '/ui/app/canvas.js';
import { landed, sent } from '/ui/app/cues.js';
import { toast, toastAction } from '/ui/app/dom.js';
import { focusSink } from '/ui/app/idle.js';
import { companionItem } from '/ui/app/companion.js';
import { universeItem } from '/ui/app/universe.js';
import { reveal } from '/ui/app/layout.js';
import { canvasFullscreenOn, chatFullscreenOn, paneFullscreenOn, scrollChatBy, toggleCanvasFs, toggleChatFs } from '/ui/app/pane-fullscreen.js';
import { invalidate } from '/ui/app/render.js';
import { reviewScroll, scrollEnd, setReviewMode } from '/ui/app/review-mode.js';
import { openKeyboardShortcuts, settings } from '/ui/app/settings-menu.js';
import { focusedItem, reviewOn, S } from '/ui/app/state.js';
import { $talk, cancelTake, onTalkSend, onTalkStart, talkToAssistant, talkToItem, toggleAnswer, toggleTalk } from '/ui/app/talk.js';
import { setVoiceOnly } from '/ui/app/voice-only.js';
import { activityBeat } from '/ui/app/timers.js';
import { playUpdates } from '/ui/app/updates.js';

// Whether a Telegram chat is paired (server/telegram.ts view: owner), for the ⋯ menu's item; asked again at most once
// a minute, when the menu is drawn.
let telegramPaired = false;
let telegramAt = 0;
function refreshTelegram() {
  if (Date.now() - telegramAt < 60_000) return;
  telegramAt = Date.now();
  fetch('/api/one/telegram')
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => v && (telegramPaired = !!(v.owner && v.on !== false)))
    .catch(() => {});
}

// Keyboard shortcuts (web/shortcutsui.js, 0.4.11 KB1/KB2): the keys, and the clicker's buttons beside them. Its own
// item in every panel's ⋯ menu (KB6), not only Kriya One's.
const shortcutsItem = () => ({ id: 'shortcuts', icon: 'keyboard', label: 'Keyboard shortcuts', sub: 'see and change the keys; the clicker\'s buttons beside them', run: openKeyboardShortcuts });

/** Kriya One keeps these out of its bar (web/onechrome.css): they are in the ⋯ menu, each the bar button's own click. */
function oneAppControls() {
  refreshTelegram();
  const press = (id) => () => document.getElementById(id)?.click();
  const theme = themeOf(window.TSKit?.mode() ?? 'system');
  return [
    { id: 'speak', icon: S.speakOn ? 'volume-2' : 'volume-x', label: 'Spoken replies', sub: 'replies to what you say are read aloud', on: S.speakOn, run: press('btn-speak') },
    { id: 'beeps', icon: cueSettings.on ? 'bell' : 'bell-off', label: 'Beeps', sub: 'a beep when a take starts and when the assistant starts on it', on: cueSettings.on, run: press('btn-cue') },
    { id: 'theme', icon: theme.icon, label: `Theme: ${theme.short}`, sub: 'click to switch: system, light, dark, high contrast (all in Settings → Appearance)', keep: true, run: press('btn-theme') },
    { id: 'restart', icon: 'rotate-ccw', label: 'Restart the assistant', sub: 'the conversation is kept', run: press('btn-restart') },
    // VS Code on the canvas (web/vscodepicker.js, server/vscode.ts): a folder picker, then VS Code in front.
    { id: 'vscode', icon: 'code-xml', label: 'VS Code', sub: 'open a folder in VS Code on the canvas', run: () => openVsCodePicker({ api, toast, show: () => reveal('canvas') }) },
    shortcutsItem(),
    // Telegram (KB4): Settings → Devices → Telegram (web/one/cards/telegram.js), the card in view and highlighted.
    { id: 'telegram', icon: 'send', label: telegramPaired ? 'Telegram · connected' : 'Connect to Telegram', sub: telegramPaired ? 'a Telegram chat is paired: Settings → Devices → Telegram' : 'talk to the assistant from Telegram: Settings → Devices → Telegram', run: () => (location.href = '/setup#settings/devices/telegram') },
    // Install as app (web/appinstall.js): the first-run dialog again, any time; not in the installed app itself.
    installMenuItem(),
  ].filter(Boolean);
}

const approveOnScreen = () => clickerApprove();
const changesOnScreen = () => clickerChanges();

function cancelAll() {
  stopThinking();
  if (isSpeaking()) return stopSpeaking();
  if (S.master?.status === 'working') {
    api('/api/master/interrupt', {});
    return toast('Interrupted the assistant');
  }
}

// Every clicker action (USB keys, or presses from the clicker bridge, which are no DOM events here) is activity too.
const pokedClicker = (o) => Object.fromEntries(Object.entries(o).map(([k, f]) => [k, typeof f === 'function' && k !== 'reviewing' && k !== 'chatFullscreen' && k !== 'paneFullscreen' && k !== 'dictating' && k !== 'toast' ? (...a) => (activityBeat.poke(), f(...a)) : f]));

/** Boot (app.js): in this order (the menu's keys come before the clicker's, the clicker's before the phone's). */
export function wireControls() {
  // The launchpad embeds this panel and, after a handoff to this agent, sends {type:'upa:activate', speak}: with
  // speak, this tab reads the replies aloud, as if the user had pressed Talk here.
  window.addEventListener('message', (e) => {
    if (window.parent === window || e.source !== window.parent || e.data?.type !== 'upa:activate') return;
    if (e.data.speak === true) S.voiceTurn = true;
  });
  // The ⋯ button at the end of the canvas tab row: the views and, embedded, the launchpad's own controls (all agents,
  // switch, restart, stop, settings, logs).
  // VS Code on the canvas follows this panel's theme (web/vscodepicker.js).
  syncVsCodeTheme(api);
  initLaunchpad(viewItems, () => [
    { id: 'chat-fs', icon: chatFullscreenOn() ? 'minimize' : 'maximize', label: 'Chat full screen', on: chatFullscreenOn(), run: () => toggleChatFs() },
    { id: 'canvas-fs', icon: canvasFullscreenOn() ? 'minimize' : 'maximize', label: 'Canvas full screen', on: canvasFullscreenOn(), run: () => toggleCanvasFs() },
    { id: 'review', icon: 'scan-eye', label: 'Review mode', on: reviewOn(), kbd: 'R', run: () => setReviewMode(!reviewOn(), true) },
    { id: 'voice-only', icon: 'audio-lines', label: 'Voice-only mode', on: S.voiceOnly, run: () => setVoiceOnly(!S.voiceOnly) },
    companionItem(),
    universeItem(),
  ].filter(Boolean), () => (S.mode === 'one' ? oneAppControls() : [shortcutsItem()]));
  // Only the agent in focus speaks (item 78): held replies play here when the launchpad puts this panel on screen.
  // Audio files made with the voice in this browser (web/audiorender.js): one open tab renders each job.
  initAudioRender({ tab: ORIGIN });
  initVoiceFocus({
    api,
    speak: (t) => speak(t),
    stopSpeaking,
    chime: () => chime(),
    speakOn: () => S.speakOn,
    busy: () => voice.state !== 'idle',
    toast: (text, a) => toastAction(text, a),
  });
  // The clicker's approve / changes and spoken decisions in the chat (web/voiceapprove.js): the approval on screen, else
  // the newest pending one, items' or not (host workers' too), its title said back first.
  initVoiceApprovals({ api, sent, pending: pendingApprovals, focusedItemId: () => focusedItem()?.id ?? null, speak, speakOn: () => S.speakOn, toast, startListening, voiceTurn: () => (S.voiceTurn = true) });
  // Item 65: takes that weren't sent stay on the device, with Resend in the chat and a Failed recordings list.
  initVoiceFailed({ api, toast, rerender: () => invalidate('chat') });
  // The keyboard shortcuts (web/shortcuts.js, 0.4.11 KB1): before the clicker, so a key bound there runs once. The
  // voice actions are talk.js's shared ones (the Talk button and the phone's voice-only mode call the same).
  initShortcuts({
    toggleTalk,
    answer: toggleAnswer,
    cancelTake,
    step,
    reviewMode: () => setReviewMode(!reviewOn(), true),
    repeat: () => (isSpeaking() ? stopSpeaking() : repeatSpoken()),
    point: () => pointApi.toggle({}),
    dictating,
    poke: () => activityBeat.poke(),
    openShortcuts: openKeyboardShortcuts,
  });
  onTalkStart(noteTalkStart);
  onTalkSend(noteTalkSend);
  // The Talk button's and the mic's tooltips name the keyboard's talk keys as set (KB5: "Tab or F8").
  const talkHint = () => {
    const k = talkKeysText();
    $talk.dataset.keys = k;
    $talk.dataset.title = `Talk to the assistant (${k ? `${k}, ` : ''}or press the clicker)`;
    $talk.title = $talk.dataset.title;
    setTalkKeys(k);
  };
  talkHint();
  onShortcuts(talkHint);
  initClicker(pokedClicker({ talkToAssistant, talkToItem, step, repeat: () => (isSpeaking() ? stopSpeaking() : repeatSpoken()), cancel: cancelAll, toast, point: pointApi, reviewMode: () => setReviewMode(!reviewOn(), true), reviewing: () => reviewOn() && !!frame, scroll: reviewScroll, chatFs: () => toggleChatFs(), canvasFs: () => toggleCanvasFs(), chatFullscreen: chatFullscreenOn, paneFullscreen: paneFullscreenOn, chatScroll: scrollChatBy, approve: approveOnScreen, changes: changesOnScreen, playUpdates: () => (S.updates.length ? playUpdates() : toast('No updates waiting')), volume: createMusicVolume({ items: () => S.canvas.items, focus: () => S.canvas.focus, api }), dictate: () => openDictation(), dictating, dictateAction, tab: ORIGIN }));
  // The gamepad (web/gamepad.js, item 98): the same functions as the clicker's, plus the chat's and the canvas's scrolling.
  initGamepad({ talkToAssistant, talkToItem, step, toast, point: pointApi, reviewMode: () => setReviewMode(!reviewOn(), true), reviewing: () => reviewOn() && !!frame, approve: approveOnScreen, changes: changesOnScreen, frame: () => frame, item: () => S.canvas.items.find((i) => i.id === frame?.itemId), dictating, dictateAction, settings: (tab) => settings(tab), poke: () => activityBeat.poke() });
  // The phone's live view in review mode / full screen: ↑ ↓ PgUp PgDn scroll the phone (web/phonekeys.js, item 85).
  initPhoneKeys({ frame: () => frame, item: () => S.canvas.items.find((i) => i.id === frame?.itemId), reviewing: () => reviewOn(), view: () => S.view, bindings: getBindings, shown: () => onScreen() });
  initBrowserScroll({ frame: () => frame, item: () => S.canvas.items.find((i) => i.id === frame?.itemId), reviewing: () => reviewOn(), end: (d) => scrollEnd(d), toast });
  initReview({
    api,
    toast,
    // A review reaches the assistant like a note: the cue plays when it starts on it, and a spoken one is answered aloud.
    onSent: (spoken) => {
      landed(spoken);
      if (spoken) S.voiceTurn = true;
    },
    focusPanel: () => focusSink.focus({ preventScroll: true }),
  });
}
