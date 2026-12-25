// Boot and the live stream: load the whole state, follow the server's events (each one updates S and invalidates
// what it changed), catch up after the page was away, and mount Kriya One's header extras.
import { announcePanelUpdate } from '/ui/appupdate.js';
import { onAudioJob } from '/ui/audiorender.js';
import { initBrowserHandoffs, onBrowserHandoff } from '/ui/browserhandoff.js';
import { onCanvasTokenRefused, setCanvasConfig } from '/ui/canvasframe.js';
import { clickerFromHost, refreshHostClicker } from '/ui/clicker.js';
import { mountComposerMic } from '/ui/composermic.js';
import { isDesk, onDeskAction } from '/ui/desk.js';
import { onDesktopDriving } from '/ui/desktopstop.js';
import { applyDownloads, downloadStatusChip } from '/ui/downloads.js';
import { initDictate, openDictation } from '/ui/dictate.js';
import { setPadEnabled } from '/ui/gamepad.js';
import { helpButton, openHelp } from '/ui/help/help.js';
import { parseHelpHref } from '/ui/help/helplib.js';
import { armOpenFullscreen, fullscreenButton, headerChips } from '/ui/onechrome.js';
import { initAppInstall } from '/ui/appinstall.js';
import { panelFetch, tokenKnown } from '/ui/panelauth.js';
import { applyApproval } from '/ui/pendingapprovals.js';
import { isSpeaking, stopSpeaking, voice } from '/ui/voice.js';
import { voiceWarnChip } from '/ui/voicechip.js';
import { onUnheard } from '/ui/voicefocus.js';
import { api, ORIGIN } from '/ui/app/api.js';
import { pendingMap } from '/ui/app/approvals.js';
import { focusItem, frame, postToFrame, renderCanvas, setView } from '/ui/app/canvas.js';
import { chatToBottomNext, upsertMessage } from '/ui/app/chat.js';
import { tryPrompt } from '/ui/app/composer.js';
import { turnStarted } from '/ui/app/cues.js';
import { $input, $messages, h, toast } from '/ui/app/dom.js';
import { companionSetting } from '/ui/app/companion.js';
import { universeSetting } from '/ui/app/universe.js';
import { canvasNews, reveal } from '/ui/app/layout.js';
import { renderMaster, setOneChips } from '/ui/app/master-status.js';
import { speakEarly } from '/ui/app/read-aloud.js';
import { booted, invalidate, settle, toastLater } from '/ui/app/render.js';
import { $voiceOpts } from '/ui/app/settings-menu.js';
import { loadModels } from '/ui/app/models.js';
import { focusedItem, reviewOn, S } from '/ui/app/state.js';
import { talkClick } from '/ui/app/talk.js';
import { refreshPublishApps } from '/ui/app/publish.js';
import { renderTools } from '/ui/app/tools.js';
import { loadUpdates, reportActive, scheduleAuto } from '/ui/app/updates.js';
import { deskPause, deskResume } from '/ui/app/voice-ui.js';

// ---------------- boot + live events ----------------

// Kriya One → Settings → Skills → Open: /#memory=skills/<name>/SKILL.md opens that file in the memory browser.
function openFromHash() {
  const m = location.hash.match(/^#memory=(.+)$/);
  if (!m || S.viewer?.role === 'shared') return;
  history.replaceState(history.state, '', location.pathname + location.search);
  S.memoryPath = decodeURIComponent(m[1]);
  setView('memory');
  reveal('canvas');
}

let loading = null; // the refetch in flight: a second ask (reconnect, back online) shares it
function load() {
  return (loading ??= (async () => {
    try {
      const [s, brand] = await Promise.all([api('/api/state'), S.brand ? S.brand : api('/api/brand').catch(() => null)]);
      S.brand = brand;
      Object.assign(S, { chat: s.chat, approvals: pendingMap(s.approvals), master: s.master, canvas: s.canvas, workers: s.workers, hostWorkers: s.hostWorkers ?? S.hostWorkers, watchdog: s.watchdog ?? null, tools: s.tools, config: s.config, updates: s.updates ?? [], viewer: s.viewer ?? null, devterm: s.devterm ?? null, mode: s.mode ?? 'multi' });
      applyDownloads(s.downloads ?? []);
      void companionSetting();
      void universeSetting();
      setCanvasConfig(s.config?.canvas);
      document.documentElement.classList.toggle('viewer-shared', S.viewer?.role === 'shared');
      scheduleAuto();
      // One render of all of it; what is already on screen stays as it is (see renderChat, renderItem).
      invalidate('review', 'updates', 'master', 'canvas', 'workers', 'chat');
      S.loaded = true;
      void refreshPublishApps();
      openFromHash();
    } finally {
      loading = null;
    }
  })());
}

// After a server restart (an upgrade, a new engine) the page's panel token is gone: approvals, voice sessions and canvas
// tokens would be refused (403). There is no silent way to a new one: the server gives a panel token only to a real
// navigation (Sec-Fetch headers, which a script can't send). So load the page again when nothing is lost by it (the
// message box is empty, nothing is being said or heard), at most once in 20 s; otherwise a banner that stays, with
// Reload (VSC3: "Kriya restarted — reload to reconnect VS Code" when VS Code was what needed it).
// Checked on every stream reconnect, when the tab is back in view, and when a canvas token was refused.
async function renewIfStale(why = {}) {
  if ((await tokenKnown()) !== false) return;
  let recent = false;
  try {
    recent = Date.now() - Number(sessionStorage.getItem('kriya-panel-renew-at') || 0) < 20_000;
  } catch {}
  if (!recent && !$input.value.trim() && !isSpeaking() && voice.state === 'idle') {
    try {
      sessionStorage.setItem('kriya-panel-renew-at', String(Date.now()));
    } catch {}
    return location.reload();
  }
  staleBanner(why.vscode);
}
let $stale = null;
function staleBanner(vscode) {
  const text = vscode ? 'Kriya restarted — reload to reconnect VS Code' : 'Kriya restarted — reload this page to approve, talk or open VS Code again';
  if ($stale) {
    if (vscode) $stale.querySelector('.ks-text').textContent = text;
    return;
  }
  $stale = h('div', { id: 'kriya-stale', class: 'stale-banner', role: 'alert' },
    h('span', { class: 'ks-text' }, text),
    h('span', { class: 'small' }, $input.value.trim() ? 'Copy what you typed first: a reload clears the message box.' : ''),
    h('button', { type: 'button', class: 'primary', onclick: () => location.reload() }, 'Reload'),
    h('button', { type: 'button', class: 'ghost', 'aria-label': 'Not now', title: 'Not now', onclick: () => ($stale?.remove(), ($stale = null)) }, '×'));
  document.body.append($stale);
}
onCanvasTokenRefused((why) => void renewIfStale(why));

let es = null;
function connect() {
  // ?tab: while this stream is open the server counts the tab as there (a result it waits for is read here).
  // ?desk=1 in the UPA Desk shell (window.UPADesk): the server sends this tab its desk actions.
  const src = (es = new EventSource(`/api/events?tab=${ORIGIN}${isDesk() ? '&desk=1' : ''}`));
  src.onmessage = (ev) => {
    const e = JSON.parse(ev.data);
    switch (e.type) {
      case 'chat':
      case 'chat.update':
        upsertMessage(e.message);
        break;
      case 'say.early':
        speakEarly(e);
        break;
      case 'audio.job':
        onAudioJob(e.job);
        break;
      case 'chat.reset':
        stopSpeaking();
        S.chat = e.messages;
        chatToBottomNext();
        invalidate('chat');
        break;
      case 'master': {
        const was = S.master?.status;
        S.master = e.status;
        if (e.status?.status === 'working' && was !== 'working') turnStarted();
        invalidate('master');
        break;
      }
      case 'canvas': {
        const prevFocus = S.canvas.focus;
        const prev = new Map(S.canvas.items.map((i) => [i.id, i]));
        const known = new Set(prev.keys());
        const pendingId = (i) => (i?.approval?.status === 'pending' ? i.approval.id : null);
        if (S.loaded && e.items.some((i) => !prev.has(i.id) || i.versions.length > prev.get(i.id).versions.length || (pendingId(i) && pendingId(i) !== pendingId(prev.get(i.id))))) canvasNews();
        const wasReview = reviewOn();
        S.canvas = { items: e.items, focus: e.focus, review: e.review ?? null };
        if (reviewOn() !== wasReview) {
          invalidate('review');
          if (e.review?.by === 'agent') toastLater(reviewOn() ? 'Review mode on · Esc to leave' : 'Review mode off', 2500);
        } else if (reviewOn()) {
          // The item under review got a new version (it shows by itself), or another item is now in focus. A burst
          // shows only the last of these, with the render.
          const it = e.items.find((i) => i.id === e.focus);
          const was = prev.get(e.focus);
          if (it && e.focus !== prevFocus) toastLater(it.title, 1800);
          else if (it && was && it.versions.length > was.versions.length) toastLater(`${it.title} · v${it.versions.at(-1).n}${it.versions.at(-1).note ? ` · ${it.versions.at(-1).note}` : ''}`, 2500);
        }
        // Something new (or newly focused) by the assistant: show it.
        if (e.focus !== prevFocus || e.items.some((i) => !known.has(i.id))) S.view = null;
        // Approval cards in the chat link to items (their key includes the item, so only those redraw).
        invalidate(S.view ? 'tabs' : 'canvas', 'chat');
        void refreshPublishApps();
        if (frame) frame.el.contentWindow?.postMessage({ upa: 'item', itemId: frame.itemId }, '*');
        break;
      }
      case 'approval':
        // Decided, cancelled or new (item 96): the bar, the dot and the voice approvals follow at once.
        applyApproval(S.approvals, e.approval);
        invalidate('canvas', 'master');
        void refreshPublishApps();
        break;
      case 'canvas.state':
        postToFrame({ upa: 'state', itemId: e.itemId, state: e.state, from: e.from });
        break;
      case 'workers':
      case 'host-workers':
        if (e.type === 'workers') S.workers = e.workers;
        else S.hostWorkers = { note: e.note, workers: e.workers, approvals: e.approvals };
        invalidate('master', 'tabs', 'workers');
        break;
      case 'updates':
        loadUpdates(!e.cleared);
        break;
      case 'unheard':
        onUnheard(e);
        break;
      case 'browser-handoff':
        onBrowserHandoff(e);
        break;
      case 'desktop':
        // Desktop control (Beta): the assistant is using this computer now: the bar with Stop.
        if (S.viewer?.role !== 'shared') onDesktopDriving(e, { stop: () => api('/api/one/machines/local/computer-stop', {}) });
        break;
      case 'watchdog':
        S.watchdog = e.watchdog;
        invalidate('watchdog');
        break;
      case 'clicker':
        // A presenter read by Kriya Host on a joined machine (web/clicker.js): only the tab the user is at acts.
        clickerFromHost(e.ev, { machine: e.machine, label: e.label, mine: !e.to || e.to === ORIGIN, ...(e.route !== undefined ? { route: e.route } : {}) });
        break;
      case 'desk-action':
        onDeskAction(e, { post: (b) => api('/api/desk/result', b).catch(() => {}), pause: deskPause, resume: deskResume, gamepad: setPadEnabled });
        break;
      case 'help':
        // The assistant opens a help section (help_lookup with open: true): in the tab the user is looking at.
        if (S.mode === 'one' && document.visibilityState === 'visible') openHelp(e.link, { onPrompt: tryPrompt });
        break;
      case 'trash':
        // CV1: deleted, restored or purged (web/app/deletes.js): Recently deleted follows.
        if (S.view === 'trash') renderCanvas();
        break;
      case 'tools':
        api('/api/tools').then((j) => ((S.tools = j.tools), S.view === 'tools' && renderTools()));
        void refreshPublishApps();
        break;
      case 'publish':
        void refreshPublishApps();
        break;
      case 'companion':
        // Companion (Beta) switched on or off: whoever shows an entry for it listens on the window.
        if (S.config) S.config.companion = e.on;
        window.dispatchEvent(new CustomEvent('kriya:companion', { detail: { on: e.on } }));
        break;
      case 'universe': {
        // Kriya Universe (Beta): the same.
        const u = e.on ? { name: e.name } : null;
        if (S.config) S.config.universe = u;
        window.dispatchEvent(new CustomEvent('kriya:universe', { detail: u }));
        break;
      }
      case 'downloads':
        applyDownloads(e.items ?? []);
        break;
    }
  };
  // Every (re)connect: the server learns again whether this tab is in view (it forgets on a restart); then where each
  // machine's clicker goes, which says whether this browser is on a machine whose clicker can't hold its presenter
  // (web/clicker.js localDup, KB7).
  src.addEventListener('open', () => void reportActive(true)?.then(() => refreshHostClicker()));
  src.onerror = () => {
    if (src !== es) return;
    // Failed while offline: the browser gives up on the stream. Start a new one (it refetches everything).
    if (src.readyState === EventSource.CLOSED) return void setTimeout(() => src === es && load().then(connect, () => setTimeout(connect, 3000)), 2000);
    // The browser reconnects by itself; refetch everything once it's back (and a new panel token if the server restarted).
    src.addEventListener('open', () => (load().catch(() => {}), renewIfStale()), { once: true });
  };
}

// Back in view (a phone brings the app back, a tab is shown again): let the catch-up settle into one render, and
// don't wait out the stream's retry if the connection died meanwhile: reconnect and refetch now, once.
function resumed() {
  if (document.visibilityState !== 'visible') return;
  settle();
  // What was decided elsewhere while away (another device, by voice): the pending list again, even on a live stream.
  api('/api/approvals').then((j) => ((S.approvals = pendingMap(j.approvals)), invalidate('canvas', 'master')), () => {});
  renewIfStale();
  if (es && es.readyState !== EventSource.OPEN) {
    es.close();
    es = null;
    load().then(connect, () => setTimeout(connect, 3000));
  }
}

// Kriya One (not inside a launchpad): the engine and quota chips and the full-screen button in the header, and "Open
// full screen" (web/onechrome.js).
function mountOneChrome() {
  if (S.mode !== 'one' || document.getElementById('one-engine')) return;
  // The voice warning (web/voicechip.js) is there only while the default voice server is down.
  // NAT-UI3: pass chatModel so `#one-engine` unifies Engine + Model/Effort + Chat carry-over + Phone mode into ONE chip.
  setOneChips(
    h(
      'span',
      { id: 'one-chips', class: 'chips' },
      ...headerChips({
        call: panelFetch,
        chatModel: {
          master: () => S.master,
          choices: () => S.config?.modelChoices ?? [],
          load: loadModels,
          api,
          toast,
        },
      }),
      voiceWarnChip({ call: panelFetch }),
      downloadStatusChip({ call: panelFetch }),
    ),
  );
  renderMaster();
  document.getElementById('btn-theme')?.after(fullscreenButton('ghost icon-btn'));
  // Talk is the mic in the message box (the bar's Talk button is hidden: web/onechrome.css).
  mountComposerMic(document.querySelector('#composer .prompt'), (e) => talkClick(e));
  // Help (web/help/), next to Settings: highlighted until this user has opened it once.
  $voiceOpts.after(helpButton({ call: panelFetch, onPrompt: tryPrompt }));
  armOpenFullscreen();
  // Install as an app (web/appinstall.js): the first open after setup asks once; an installed app reports in.
  initAppInstall({ call: panelFetch, auto: true });
  // /help's "Try" prompts land here: /#try=<the prompt>.
  if (location.hash.startsWith('#try=')) {
    tryPrompt(decodeURIComponent(location.hash.slice(5)));
    history.replaceState(null, '', location.pathname + location.search);
  }
  // The installed app's window puts its name first ("Kriya One - …"): there the page is just "Chat".
  if (['standalone', 'window-controls-overlay', 'fullscreen', 'minimal-ui'].some((x) => matchMedia(`(display-mode: ${x})`).matches)) document.title = 'Chat';
}

/** Boot (app.js, last): the page's own events, then the state and the live stream. */
export function boot() {
  addEventListener('hashchange', () => S.loaded && openFromHash());
  document.addEventListener('visibilitychange', resumed);
  document.addEventListener('resume', resumed);
  addEventListener('pageshow', (e) => e.persisted && resumed());
  // A help link in a message ([Memory](/help#memory), the help_lookup verb) opens the Help panel there.
  $messages.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a || S.mode !== 'one' || e.ctrlKey || e.metaKey || e.shiftKey || !parseHelpHref(a.getAttribute('href'))) return;
    e.preventDefault();
    openHelp(a.getAttribute('href'), { onPrompt: tryPrompt });
  });

  // A request the network dropped (no HTTP status: the machine's network changed mid-load, the server restarted) is
  // tried again a few times before the page says it could not load; an answer of the server's (401, 500) is not.
  const start = (tries = 0) => load().then(() => (mountOneChrome(), connect())).catch((e) => {
    if (e?.status === undefined && tries < 4) return void setTimeout(() => start(tries + 1), 500 * 2 ** tries);
    booted();
    $messages.textContent = `Could not load: ${e.message}`;
  });
  start();
  // Browser hand-offs: the banner, notifications and ?handoff= links (web/browserhandoff.js).
  initBrowserHandoffs({ api, focusItem, toast, reveal, ready: () => !!S.loaded, dictate: (session) => openDictation(session) });
  initDictate({ focusedItem, toast });
  // After Update / reload app (Settings menu, web/appupdate.js): "Updated to <version>".
  void announcePanelUpdate(toast);
}
