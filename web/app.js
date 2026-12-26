// The control panel: chat on the left, canvas on the right. Dependency-free apart from marked for Markdown.
// This file is only the entry point: the code is in web/app/ (see web/app/README.md for what each module owns and
// what it may import).
//
// First: the panel token and the fetch it goes out with are taken before any canvas frame exists (panelauth.js).
// The shared modules of web/ load here in a fixed order, before any module of web/app/ runs: some of them act when
// they load (the kit links its stylesheet, the model menu listens for clicks), and that order is part of the page.
import '/ui/panelauth.js';
import '/ui/onechrome.js';
import '/ui/kit/kit.js';
import '/ui/voicechip.js';
import '/ui/composermic.js';
import '/ui/help/help.js';
import '/ui/help/helplib.js';
import '/ui/appinstall.js';
import '/vendor/marked.js';
import '/ui/clicker.js';
import '/ui/phonekeys.js';
import '/ui/browserscroll.js';
import '/ui/gamepad.js';
import '/ui/clickervolume.js';
import '/ui/cue.js';
import { hydrateIcons } from '/ui/icons.js';
import '/ui/launchpad.js';
import '/ui/desk.js';
import '/ui/deskdot.js';
import '/ui/review.js';
import '/ui/canvasframe.js';
import '/ui/pagescroll.js';
import '/ui/settings.js';
import '/ui/appupdate.js';
import '/ui/clickerplay.js';
import '/ui/speakrule.js';
import '/ui/browserhandoff.js';
import '/ui/dictate.js';
import '/ui/usage.js';
import '/ui/usagepaceui.js';
import '/ui/activity.js';
import '/ui/onscreen.js';
import '/ui/voicefocus.js';
import '/ui/modelmenu.js';
import '/ui/voiceapprove.js';
import '/ui/pendingapprovals.js';
import '/ui/voicefailed.js';
import '/ui/chatcap.js';
import '/ui/audiorender.js';
import '/ui/voicestatus.js';
import '/ui/voice.js';
import '/ui/voiceprefs.js';
import '/ui/wakelock.js';
import '/ui/voiceonlylib.js';

// The panel's own modules, lowest layer first. Loading one draws its own buttons and registers its painters and
// views; what listens on the window, starts a timer or asks the server is started below, in order.
import '/ui/app/dom.js';
import '/ui/app/api.js';
import '/ui/app/state.js';
import '/ui/app/render.js';
import { startTimers } from '/ui/app/timers.js';
import { wireCues } from '/ui/app/cues.js';
import '/ui/app/approvals.js';
import { applyTv } from '/ui/app/layout.js';
import '/ui/app/status-dot.js';
import '/ui/app/composer.js';
import { wireUpdates } from '/ui/app/updates.js';
import '/ui/app/talk.js';
import { watchIdle } from '/ui/app/idle.js';
import '/ui/app/canvashere.js';
import '/ui/app/canvas.js';
import '/ui/app/terminal.js';
import '/ui/app/devterm.js';
import '/ui/app/workers.js';
import '/ui/app/worker-strip.js';
import '/ui/app/tools.js';
import '/ui/app/memory.js';
import '/ui/app/deletes.js';
import '/ui/app/lifecycle.js';
import '/ui/app/publish.js';
import '/ui/app/master-status.js';
import '/ui/app/read-aloud.js';
import '/ui/app/chat.js';
import { startReviewMode } from '/ui/app/review-mode.js';
import { startPaneFs } from '/ui/app/pane-fullscreen.js';
import { wireVoice } from '/ui/app/voice-ui.js';
import { wireWake } from '/ui/app/wake.js';
import { wireVoiceOnly } from '/ui/app/voice-only.js';
import '/ui/app/settings-menu.js';
import { wireControls } from '/ui/app/controls.js';
import { boot } from '/ui/app/boot.js';

// Boot wiring. The order matters: listeners on the window run in the order they were added (the ⋯ menu's keys before
// the clicker's, the clicker's before the idle watch and the audio unlock), and the first requests go out in it.
startTimers(); // the usage timers: the first look at today's activity
wireControls(); // the ⋯ menu, voice focus, approvals by voice, the clicker, the gamepad, the scroll keys, Point & say
watchIdle(); // input anywhere is activity; idle, the focus comes back to the panel
wireVoice(); // the listening pill, the voice chip, the voice check
wireWake(); // keep the screen awake while the voice is in use (Screen Wake Lock)
wireCues(); // the cues after a send; audio unlocks on the first gesture
wireUpdates(); // auto-play follows the voice and the window's focus
hydrateIcons();
applyTv();
startReviewMode(); // its keys; review mode right away when this browser was in it
startPaneFs(); // NAT-CHATFS1: chat / canvas full-screen toggles (per session)
wireVoiceOnly(); // voice-only mode: again when this browser was left in it
boot(); // the state, then the live stream
