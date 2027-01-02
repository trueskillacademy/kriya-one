// Kriya One's first run (web/one.html, server/one.ts):
// - Kriya Native (runtime === 'native', UX-SETUP1): Apple-simple, zero-jargon 2-step flow:
//     1. Create a password -> 2. Connect your AI provider (auto-detected & auto-enabled if already signed in!).
//     Theme auto-follows the OS light/dark preference; local voice bootstraps quietly in the background.
// - Container mode: classic 5-step flow (Password -> Name & brand + Theme -> Engine -> Voice -> Done) preserved
//   100% backward-compatible with all existing container setup tests.
import { HEADLINE, SUBLINE } from '../help/tagline.js';
import { getDownload, liveDownloadSlot } from '../downloads.js';
import { patch } from '../kit/live.js';
import { configureBrowserVoice } from '../onevoice.js';
import { onVoiceStatus, warmVoice } from '../voicestatus.js';
import { deskArt, tour } from '../kit/tour.js';
import { api, isTransientError, panelCall } from './core.js';
import { load, pending, reload, render, S, setStep, step } from './state.js';
import { $app, authLink, busy, every, h, msg, pwEye, restartNotice, say } from './ui.js';
import { runtimeCard } from './runtimecard.js';
import { themePicker } from './cards/appearance.js';
import { brandCard } from './cards/brand.js';
import { engineCard, engineOf } from './cards/engine.js';
import { browserLine, browserStep } from './cards/browser.js';
import { progToolsSetupLine } from './cards/progtools.js';
import { sandboxStep, sandboxVerifiedCard } from './cards/sandbox.js';
import { vocabCard } from './cards/vocab.js';
import { voiceCard } from './cards/voice.js';

const code = new URLSearchParams(location.search).get('code') || '';
const STEPS = ['Password', 'Name & brand', 'Engine', 'Voice', 'Done'];
const NATIVE_STEPS = ['Password', 'AI provider'];

const isNativeSetup = () => S?.runtime === 'native' || S?.voice?.nativeAvailable === true || pending?.runtime === 'native' || nativeScanning;

function steps() {
  return h('ol', { class: 'steps', 'aria-label': 'Steps' }, STEPS.map((s, i) => h('li', { class: i === step ? 'on' : i < step ? 'done' : '' }, `${i + 1}. ${s}`)));
}

function nativeSteps(current) {
  return h('ol', { class: 'steps', 'aria-label': 'Setup steps' }, NATIVE_STEPS.map((s, i) => h('li', { class: i === current ? 'on' : i < current ? 'done' : '' }, `${i + 1}. ${s}`)));
}

function passwordSetup() {
  // The setup code only from another device (the server decides, and checks it again on Set password).
  const needCode = pending?.codeNeeded !== false;
  const native = isNativeSetup();
  const $code = needCode ? h('input', { name: 'code', autocomplete: 'off', placeholder: 'ABCD-EFGH', value: code, required: true, 'aria-label': 'Setup code' }) : null;
  const $pw = h('input', { type: 'password', name: 'password', autocomplete: 'new-password', minlength: '8', required: true, 'aria-label': 'Password' });
  const $pw2 = h('input', { type: 'password', name: 'password2', autocomplete: 'new-password', required: true, 'aria-label': native ? 'Confirm password' : 'Password again' });
  const $m = msg();
  const $go = h('button', { class: 'primary', type: 'submit' }, native ? 'Continue' : 'Set password');
  return h(
    'form',
    {
      class: native ? 'card ns-pw-card' : 'card',
      onsubmit: (e) => {
        e.preventDefault();
        if ($pw.value !== $pw2.value) return say($m, 'The two passwords do not match.', 'err');
        busy($go, async () => {
          try {
            await api('/api/one/setup/password', { code: $code?.value ?? '', password: $pw.value });
            history.replaceState(null, '', '/setup');
            if (native) {
              startNativeScan();
              return;
            }
            await load();
            setStep(1);
            render();
          } catch (err) {
            say($m, err.message, 'err');
          }
        });
      },
    },
    h('h2', {}, native ? 'Create a password' : 'Choose a password'),
    pending?.startedAgain ? h('p', { class: 'msg err', 'data-started-again': '' }, native ? 'Kriya started fresh without previous settings. Create a password to set it up again.' : 'Kriya One started again without the settings it had: it found its folder not its own and kept it aside (the log says where). Choose a password to set it up again.') : null,
    h('p', { class: 'muted small' }, native ? 'This password keeps Kriya private on this computer. Only a secure hash is saved locally.' : 'You sign in to this assistant with it. Kriya One keeps only a hash of it, in its own folder.'),
    needCode ? h('label', {}, 'Setup code ', h('span', { class: 'muted' }, native ? '(shown when Kriya started on this computer)' : '(you are setting this up from another device: the code is in the install output, or in Kriya’s log on the computer it runs on: kriya-native.sh logs)'), $code) : null,
    h('div', { class: 'grid2' }, h('label', {}, 'Password', pwEye($pw)), h('label', {}, native ? 'Confirm password' : 'Again', pwEye($pw2))),
    native ? passwordChecks($pw, $pw2) : h('p', { class: 'muted small' }, '8 or more characters.'),
    h('div', { class: 'row' }, $go),
    $m,
  );
}

// ---------------------------------------------------------------- NAT-UX4: the first screen people see

/** A password's strength, 0–4: its length (8, 12, 16) and a mix of letters with digits or symbols. */
function pwScore(pw) {
  const s = String(pw ?? '');
  if (!s) return 0;
  let n = s.length >= 8 ? 1 : 0;
  if (s.length >= 12) n++;
  if (s.length >= 16) n++;
  if (/[a-z]/i.test(s) && /[^a-z]/i.test(s)) n++;
  return Math.min(4, n);
}
const PW_WORDS = ['Too short', 'Okay', 'Good', 'Strong', 'Excellent'];

/** Live readiness under the native password fields: "At least 8 characters" and "Passwords match" turn green. */
function passwordChecks($pw, $pw2) {
  const item = (key, text) => h('li', { class: 'pw-check', 'data-pw-check': key }, h('span', { class: 'pw-mark', 'aria-hidden': 'true' }), h('span', {}, text));
  const $len = item('length', 'At least 8 characters');
  const $match = item('match', 'Passwords match');
  const $fill = h('i', { class: 'pw-meter-fill' });
  const $word = h('span', { class: 'pw-meter-word', 'data-pw-strength': '' }, '');
  const $meter = h('div', { class: 'pw-meter', 'data-score': '0' }, h('div', { class: 'pw-meter-bar', 'aria-hidden': 'true' }, $fill), $word);
  const $box = h('div', { class: 'pw-checks', 'aria-live': 'polite' }, $meter, h('ul', { class: 'pw-list' }, $len, $match));
  const update = () => {
    const okLen = $pw.value.length >= 8;
    const okMatch = okLen && $pw.value === $pw2.value;
    for (const [el, ok] of [[$len, okLen], [$match, okMatch]]) {
      el.classList.toggle('ok', ok);
      el.dataset.ok = String(ok);
      el.firstChild.textContent = ok ? '✓' : '';
    }
    const score = pwScore($pw.value);
    $meter.dataset.score = String(score);
    $fill.style.width = `${score * 25}%`;
    $word.textContent = $pw.value ? `Strength: ${PW_WORDS[score]}` : '';
    $box.closest('form')?.toggleAttribute('data-pw-ready', okLen && okMatch);
  };
  $pw.addEventListener('input', update);
  $pw2.addEventListener('input', update);
  queueMicrotask(update);
  return $box;
}

/** The native password screen's hero: the Kriya desk picture, the headline and what makes Kriya different. */
function passwordHero() {
  return h(
    'div',
    { class: 'ns-hero ns-hero--pw', 'data-pw-hero': '' },
    h('span', { class: 'ns-kicker' }, '// YOUR AI COMMAND DESK'),
    h('h1', {}, 'Ready to command your AI team?'),
    h('p', { class: 'ns-hero-sub' }, 'Your AI team, run from one desk — a command layer above Claude Code, Antigravity, and Codex.'),
    h('div', { class: 'ns-hero-art' }, deskArt()),
    h('ul', { class: 'ns-pills', 'aria-label': 'What you get' }, ['Voice-first', 'Multi-model', 'Multi-tab canvas', '100% private on this computer'].map((t) => h('li', {}, t))),
  );
}

// One slideshow for the whole of setup: the same element moves from the scanning screen to the voice checklist, so it
// keeps its place (and its pause) as the screens change.
let setupTour = null;
const showcase = () => (setupTour ??= tour({ label: 'What Kriya excels at', compact: true }));
// NAT-UX5: the showcase is a card of its own, its eyebrow + title inside the top like the "Setting things up…" card
// beside it, so the two cards share one top edge and (grid stretch, see .ns-show) one bottom edge.
const showcaseCard = () =>
  h(
    'section',
    { class: 'card ns-show-card', 'data-ns-showcase': '' },
    h('h2', { class: 'ns-show-lead' }, h('span', { class: 'ns-kicker' }, '// WHILE YOU WAIT'), h('span', {}, 'What Kriya excels at')),
    showcase(),
  );

// ---------------------------------------------------------------- UX-SETUP1: Kriya Native streamlined provider setup

const PROVIDER_META = {
  claude: {
    name: 'Claude',
    desc: 'Sign in with your Claude (Anthropic) account',
    btn: 'Sign in with Claude',
    site: 'Claude',
    openLabel: 'Open Claude sign-in',
  },
  agy: {
    name: 'Antigravity',
    desc: 'Sign in with your Google Antigravity account',
    btn: 'Sign in with Antigravity',
    site: 'Google',
    openLabel: 'Open Google sign-in',
  },
  codex: {
    name: 'ChatGPT (Codex)',
    desc: 'Sign in with your ChatGPT account or an OpenAI API key',
    btn: 'Sign in with ChatGPT',
    site: 'OpenAI',
    openLabel: 'Open OpenAI sign-in',
  },
};

let nativePick = '';
let nativeFinishing = false;
let nativeScanning = false;
let nativeScanError = '';
let nativeScanSeq = 0;

/**
 * NAT-UX2: Instant transition after Password into Step 2 with a calm scanning card while GET /api/one/state
 * probes Claude, Antigravity, ChatGPT, and local models on this computer.
 */
function renderNativeScanningStep() {
  const $card = nativeScanError
    ? h(
        'section',
        { class: 'card ns-scan-card', 'data-native-scanning': 'error' },
        h('h2', {}, 'Couldn’t finish checking right now'),
        h('p', { class: 'msg err', role: 'alert' }, nativeScanError),
        h(
          'div',
          { class: 'row' },
          h('button', { type: 'button', class: 'primary', 'data-act': 'native-scan-retry', onclick: () => startNativeScan() }, 'Try again'),
        ),
      )
    : h(
        'section',
        { class: 'card ns-scan-card', 'data-native-scanning': '' },
        h('h2', {}, 'Checking for AI assistants on this computer…'),
        h(
          'div',
          { class: 'ns-prog indeterminate', role: 'progressbar', 'aria-label': 'Checking for AI assistants', 'aria-busy': 'true' },
          h('i', { class: 'ns-prog-fill' }),
        ),
        h('p', { class: 'muted small', role: 'status', 'aria-live': 'polite' }, 'Looking for Claude, Antigravity, ChatGPT, and local models you’re already signed into…'),
      );

  $app.replaceChildren(
    h(
      'div',
      { class: 'ns-wrap ns-wrap--show ns-scanning', 'data-native-setup': 'scanning' },
      h('div', { class: 'ns-hero' }, h('h1', {}, 'Welcome to Kriya'), h('p', {}, 'Your private AI assistant on this computer.'), nativeSteps(1)),
      h('div', { class: 'ns-show' }, showcaseCard(), $card),
    ),
  );
}

function startNativeScan(tries = 0) {
  nativeScanning = true;
  nativeScanError = '';
  setStep(1);
  renderNativeScanningStep();
  const mine = ++nativeScanSeq;
  load()
    .then(() => {
      if (mine !== nativeScanSeq) return;
      nativeScanning = false;
      nativeScanError = '';
      setStep(1);
      render();
    })
    .catch((err) => {
      if (mine !== nativeScanSeq) return;
      if (isTransientError(err) && !err.said && tries < 30) {
        nativeScanError = 'Waiting for Kriya to come back… This page will continue automatically.';
        renderNativeScanningStep();
        setTimeout(() => mine === nativeScanSeq && startNativeScan(tries + 1), Math.min(2000, 500 * 2 ** Math.min(tries, 2)));
        return;
      }
      nativeScanError = err?.message || 'Could not finish checking for AI assistants right now.';
      renderNativeScanningStep();
    });
}

/**
 * NAT-UX1: Post-sign-in "Setting things up…" voice setup screen.
 * Shows hardware detection summary, live byte-level download progress (% and MB / MB),
 * real voice readiness check, and a quiet "Skip for now — finish in background" link.
 */
function renderNativeFinishingStep(initial = null) {
  nativeFinishing = true;
  const $wrap = h('div', { class: 'ns-wrap ns-wrap--show ns-finishing', 'data-native-setup': 'finishing' });
  const $card = h('section', { class: 'card ns-finish-card', 'data-native-finishing': '' });
  const $title = h('h2', {}, 'Setting things up…');
  const $sub = h('p', { class: 'muted small', 'data-finish-sub': '' }, 'Preparing private on-device voice so you can talk and listen right away.');
  const $steps = h('ol', { class: 'ns-checklist', 'aria-label': 'Voice setup progress' });
  const $progWrap = h('div', { class: 'ns-prog-wrap', hidden: true });
  const $progFill = h('i', { class: 'ns-prog-fill', style: 'width:0%' });
  const $progBar = h('div', { class: 'ns-prog', role: 'progressbar', 'aria-label': 'Voice setup progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, $progFill);
  const $progMeta = h('div', { class: 'ns-prog-meta small muted' });
  $progWrap.append($progBar, $progMeta);
  const $doneBanner = h(
    'div',
    { class: 'ns-done-row', 'data-finish-ready': '', hidden: true, role: 'status' },
    h('div', { class: 'ns-detected-pill' }, h('span', { class: 'ns-dot', 'aria-hidden': 'true' }), h('span', { 'data-done-text': '' }, 'All 3 voice checks passed — your AI team is standing by')),
    h(
      'button',
      {
        type: 'button',
        class: 'primary ns-cta',
        'data-act': 'native-enter-chat',
        onclick: () => {
          stopped = true;
          location.href = '/';
        },
      },
      'Ready to experience the future →',
    ),
  );
  const $errBox = h('div', { class: 'ns-finish-err', hidden: true });
  const $needs = h('div', { hidden: true });
  const $skip = h(
    'button',
    {
      type: 'button',
      class: 'link small ns-skip-link',
      'data-act': 'native-skip-voice',
      onclick: () => {
        stopped = true;
        location.href = '/';
      },
    },
    'Skip for now — finish in background',
  );
  const $foot = h('div', { class: 'ns-skip-row' }, $skip);
  const $voiceDl = liveDownloadSlot({
    match: (d) => d.kind === 'voice-model' || d.kind === 'voice-engine',
    call: panelCall,
    dataKey: 'dl-setup-voice',
  });

  $card.replaceChildren($title, $sub, $needs, $steps, $voiceDl, $progWrap, $doneBanner, $errBox, $foot);
  $wrap.replaceChildren(
    h('div', { class: 'ns-hero' }, h('h1', {}, 'Welcome to Kriya'), h('p', {}, 'Your private AI assistant on this computer.'), nativeSteps(1)),
    h('div', { class: 'ns-show' }, showcaseCard(), $card),
  );
  $app.replaceChildren($wrap);

  let stopped = false;
  let celebrated = false;

  const stepRank = (state) => {
    switch (state) {
      case 'idle':
      case 'checking':
        return 0;
      case 'downloading_engine':
      case 'downloading_models':
        return 1;
      case 'testing':
        return 2;
      case 'ready':
      case 'browser':
        return 3;
      default:
        return 1;
    }
  };

  const renderBootstrap = (bs) => {
    const state = bs?.state || 'checking';
    const rank = stepRank(state);
    const isErr = state === 'error';
    // NAT-VOX3 'browser': no native engine on this computer (no AVX, or it crashed twice); the window's voice, ready.
    const inWindow = state === 'browser';
    const isReady = state === 'ready' || inWindow;
    // Windows without the runtime voice needs: the card instead of the voice steps; the chat is ready.
    const needs = inWindow ? bs?.needs : null;
    const summary = bs?.engineSummary || 'Using local background voice (runs privately on this computer)';
    const s = bs?.steps ?? null;

    const engineStatus =
      s?.engine?.status ?? (isErr && rank <= 1 && state === 'downloading_engine' ? 'error' : state === 'downloading_models' || rank >= 2 ? 'done' : 'active');
    const modelsStatus =
      s?.models?.status ?? (isErr && state !== 'testing' ? 'error' : rank >= 2 ? 'done' : state === 'downloading_models' ? 'active' : 'pending');
    const testStatus = s?.test?.status ?? (isReady ? 'done' : state === 'testing' ? 'active' : isErr && rank >= 2 ? 'error' : 'pending');

    const items = [
      {
        id: 'engine',
        title: s?.engine?.label || 'Installing & enabling local voice engine',
        detail: s?.engine?.detail || summary,
        status: engineStatus,
      },
      {
        id: 'models',
        title: s?.models?.label || 'Downloading voice recognition & synthesis models',
        detail:
          s?.models?.detail ||
          (state === 'downloading_models'
            ? bs?.label || 'Downloading speech recognition & voice models…'
            : rank >= 2
              ? 'Voice recognition & synthesis models ready'
              : 'Waiting…'),
        status: modelsStatus,
      },
      {
        id: 'test',
        title: s?.test?.label || 'Testing voice recognition & speech synthesis',
        detail:
          s?.test?.detail ||
          (isReady
            ? 'Speech synthesis & recognition verified'
            : state === 'testing'
              ? bs?.label || 'Running live speech test…'
              : 'Waiting…'),
        status: testStatus,
      },
    ];

    patch(
      $steps,
      items.map((it) =>
        h(
          'li',
          { class: `ns-step-row ${it.status}`, 'data-key': it.id, 'data-step-state': it.status },
          h('span', { class: 'ns-step-mark', 'aria-hidden': 'true' }, it.status === 'done' ? '✓' : it.status === 'error' ? '!' : it.status === 'active' ? '•' : ''),
          h('span', { class: 'ns-step-text' }, h('b', {}, it.title), h('span', { class: 'muted small' }, it.detail)),
        ),
      ),
    );

    $steps.hidden = !!needs;
    $needs.hidden = !needs;
    if (needs && !$needs.firstChild)
      $needs.replaceChildren(runtimeCard({ h, api, needs, windowVoice: S.voice.fallback, onReady: (r) => {
        stopped = celebrated = false;
        renderBootstrap(r.bootstrap);
        void poll();
      } }));
    if (!needs) $needs.replaceChildren();

    const showBar = !isReady && !isErr && (state === 'downloading_engine' || state === 'downloading_models' || state === 'checking' || state === 'testing');
    $progWrap.hidden = !showBar;
    if (showBar) {
      const pctVal = typeof bs?.pct === 'number' && Number.isFinite(bs.pct) ? Math.max(0, Math.min(100, Math.round(bs.pct))) : null;
      $progBar.classList.toggle('indeterminate', pctVal === null);
      $progFill.style.width = pctVal !== null ? `${pctVal}%` : '40%';
      $progBar.setAttribute('aria-valuenow', String(pctVal ?? 0));
      const hasMb = typeof bs?.totalMb === 'number' && bs.totalMb > 0;
      const mbText = hasMb ? `${Number(bs.downloadedMb ?? 0).toFixed(1)} / ${Number(bs.totalMb).toFixed(1)} MB` : '';
      const pctText = pctVal !== null ? `${pctVal}%` : '';
      $progMeta.replaceChildren(
        h('span', {}, bs?.label || 'Preparing voice…'),
        h('span', { class: 'mono' }, [mbText, pctText].filter(Boolean).join(' · ')),
      );
    }

    $title.textContent = needs ? 'You can start' : isReady ? 'Everything is ready!' : isErr ? 'Almost ready' : 'Setting things up…';
    $sub.textContent = needs
      ? 'Your assistant is ready to chat. Voice can follow now or later, also in Settings → Voice.'
      : inWindow
      ? `${bs?.engineSummary || 'Voice runs in this window.'} Take your time with the tour, then step in whenever you’re ready.`
      : isReady
      ? 'Voice recognition and speech synthesis are installed and verified. Take your time with the tour, then step in whenever you’re ready.'
      : isErr
        ? 'You can start chatting now and retry voice setup anytime in Settings → Voice.'
        : 'Preparing private on-device voice so you can talk and listen right away.';
    $doneBanner.hidden = !isReady;
    const $doneText = $doneBanner.querySelector('[data-done-text]');
    if ($doneText) $doneText.textContent = needs ? 'Chat is ready — your AI team is standing by' : inWindow ? 'Voice is ready in this window — your AI team is standing by' : 'All 3 voice checks passed — your AI team is standing by';
    $card.classList.toggle('ns-celebrate', isReady && !needs);

    if (isErr) {
      $errBox.hidden = false;
      $errBox.replaceChildren(
        h('p', { class: 'msg warn' }, bs?.error || 'Could not finish downloading voice files right now.'),
        h(
          'div',
          { class: 'row' },
          h('button', { type: 'button', class: 'primary', 'data-act': 'native-open-chat', onclick: () => (location.href = '/') }, 'Open Chat'),
        ),
      );
      $foot.hidden = true;
    } else {
      $errBox.hidden = true;
      $foot.hidden = isReady;
    }

    // Ready: no jump to the chat mid-read. The button above opens it when the person is done with the slides.
    if (isReady && !celebrated) {
      celebrated = true;
      stopped = true;
      // The button gets the focus (Enter opens the chat), unless the person is using the slides meanwhile.
      queueMicrotask(() => {
        const busyElsewhere = document.activeElement && document.activeElement !== document.body;
        if ($wrap.isConnected && !busyElsewhere) $card.querySelector('[data-act="native-enter-chat"]')?.focus({ preventScroll: true });
      });
    }
  };

  renderBootstrap(initial?.bootstrap ?? { state: 'checking', label: 'Checking your computer for voice input & output…', pct: 5 });

  let failStreak = 0;
  const poll = async () => {
    if (stopped || !$wrap.isConnected) return;
    try {
      const r = await api('/api/one/voice/native/status');
      if (stopped || !$wrap.isConnected) return;
      failStreak = 0;
      renderBootstrap(r?.bootstrap);
      if (r?.bootstrap?.state === 'ready' || r?.bootstrap?.state === 'error') {
        stopped = true;
        return;
      }
    } catch {
      failStreak++;
      if (failStreak === 6 && !stopped && $wrap.isConnected) {
        $errBox.hidden = false;
        $errBox.replaceChildren(
          h('p', { class: 'msg warn', role: 'status' }, 'Waiting for Kriya to come back… Setup will continue once it answers, or you can reload this page.'),
          h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => location.reload() }, 'Reload page')),
        );
      }
    }
    if (!stopped && $wrap.isConnected) setTimeout(poll, failStreak >= 6 ? 1500 : 700);
  };
  if (new URLSearchParams(location.search).get('preview') !== '1' && !stopped) {
    setTimeout(poll, 500);
  }
}

/** Friendly plain-English sign-in flow for one AI provider in Kriya Native setup (zero technical jargon). */
function nativeProviderCard(id, { compact = false, onSignedIn }) {
  const meta = PROVIDER_META[id];
  const info = () => (S?.engine?.list ?? []).find((x) => x.id === id) ?? { id, label: meta.name, available: true, signedIn: false };
  const base = `/api/one/engine/${id}`;
  const $card = h('div', { class: compact ? 'ns-subcard' : 'ns-provider', 'data-provider': id });
  const $flow = h('div', { class: 'ns-flow' });
  const $m = msg();
  const $dlSlot = liveDownloadSlot({
    id: `engine:${id}`,
    call: panelCall,
    onRetry: () => startSignIn(wantMethod),
    onDone: () => void poll(),
    compact: true,
    dataKey: `dl-setup-${id}`,
  });

  let state = { status: 'idle', signedIn: info().signedIn === true, cli: info().cli ?? null };
  let wantAutoStart = false;
  let wantMethod = id === 'claude' ? 'claudeai' : undefined;
  let seq = 0;
  let lastJson = '';

  const isPreparing = (v) => v.cli && (v.cli.state === 'missing' || v.cli.state === 'installing');
  const isWaiting = () => wantAutoStart || isPreparing(state) || (!state.signedIn && ['starting', 'checking', 'waiting-user', 'waiting-code'].includes(state.status));

  const startSignIn = async (method) => {
    seq++;
    wantMethod = method;
    say($m, '');
    try {
      const cur = await api(base);
      seq++;
      state = cur;
      if (cur.signedIn) {
        draw(cur);
        await onSignedIn(id);
        return;
      }
      if (cur.cli && (cur.cli.state === 'missing' || cur.cli.state === 'installing')) {
        wantAutoStart = true;
        if (cur.cli.state === 'missing') await api(`${base}/install`, {}).catch(() => {});
        draw({ ...cur, cli: { ...cur.cli, state: 'installing' } });
        return;
      }
      if (cur.cli && (cur.cli.state === 'failed' || cur.cli.state === 'offline')) {
        wantAutoStart = true;
        await api(`${base}/install`, {});
        draw({ ...cur, cli: { ...cur.cli, state: 'installing' } });
        return;
      }
      draw({ ...cur, status: 'starting', signedIn: false });
      const started = await api(`${base}/start`, method ? { method } : {});
      seq++;
      draw(started);
      if (started.signedIn) await onSignedIn(id);
    } catch (err) {
      wantAutoStart = false;
      say($m, err.message, 'err');
      api(base).then(draw).catch(() => {});
    }
  };

  const act = async (what, body = {}, note = '') => {
    seq++;
    say($m, note);
    try {
      const r = await api(`${base}/${what}`, body);
      seq++;
      draw(r);
      if (r.error) say($m, r.error, 'err');
      else if (what === 'code' && !r.signedIn) say($m, 'That code did not complete sign-in. Double-check the code or try again.', 'err');
      else if (what === 'cancel') {
        wantAutoStart = false;
        say($m, 'Sign-in cancelled.');
      } else if (r.signedIn) {
        wantAutoStart = false;
        say($m, `${meta.name} is signed in — ready to go.`, 'ok');
        await onSignedIn(id);
      }
    } catch (err) {
      say($m, err.message, 'err');
    }
  };

  const poll = async () => {
    if (!isWaiting()) return;
    const mine = seq;
    try {
      const v = await api(base);
      if (mine !== seq) return;
      const wasSignedIn = state.signedIn;
      draw(v);
      if (v.signedIn && !wasSignedIn) {
        wantAutoStart = false;
        await onSignedIn(id);
        return;
      }
      if (wantAutoStart && (!v.cli || v.cli.state === 'installed' || v.cli.state === 'outdated')) {
        wantAutoStart = false;
        const started = await api(`${base}/start`, wantMethod ? { method: wantMethod } : {});
        seq++;
        draw(started);
        if (started.signedIn) await onSignedIn(id);
      } else if (wantAutoStart && v.cli && (v.cli.state === 'failed' || v.cli.state === 'offline')) {
        wantAutoStart = false;
        say($m, `Couldn’t prepare ${meta.name} right now. Check your internet connection and try again.`, 'err');
      }
    } catch {
      // transient poll error; try again next tick
    }
  };

  const draw = (v) => {
    state = v;
    const key = JSON.stringify([v.status, v.signedIn, v.url, v.code, v.cli?.state, wantAutoStart]);
    if (key === lastJson) return;
    lastJson = key;

    $card.classList.toggle('ready', v.signedIn === true);
    $card.classList.toggle('active', !v.signedIn && (wantAutoStart || ['starting', 'waiting-code', 'waiting-user', 'checking'].includes(v.status)));

    const parts = [];
    if (v.signedIn) {
      parts.push(h('div', { class: 'ns-detected-pill', 'data-provider-ready': id }, h('span', { class: 'ns-dot', 'aria-hidden': 'true' }), `${meta.name} is signed in — ready to go`));
    } else if (wantAutoStart && isPreparing(v)) {
      if (!getDownload(`engine:${id}`)) {
        parts.push(
          h(
            'div',
            { class: 'ns-prep', role: 'status', 'data-preparing': id },
            h('p', { class: 'small' }, h('b', {}, `Preparing ${meta.name}…`)),
            h('div', { class: 'ns-bar', 'aria-hidden': 'true' }, h('i', {})),
            h('p', { class: 'muted small' }, 'This happens once and only takes a moment.'),
          ),
        );
      }
    } else if (v.status === 'waiting-code') {
      const $codeInput = h('input', { name: `${id}-code`, 'data-transient': '', autocomplete: 'off', placeholder: 'Paste your sign-in code here', 'aria-label': `${meta.name} sign-in code` });
      const $send = h('button', { class: 'primary', type: 'submit' }, 'Finish sign-in');
      parts.push(
        h('p', { class: 'small' }, `1. Open ${meta.site} and sign in with your account:`),
        h('div', { class: 'row' }, authLink(v.url, h('button', { type: 'button', class: 'primary' }, meta.openLabel))),
        h('p', { class: 'small' }, '2. Copy the code shown after signing in and paste it here:'),
        h(
          'form',
          { class: 'row', onsubmit: (ev) => (ev.preventDefault(), busy($send, () => act('code', { code: $codeInput.value }, 'Checking your code…'))) },
          h('div', { style: 'flex:1;min-width:180px' }, $codeInput),
          $send,
        ),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'link', onclick: (ev) => busy(ev.currentTarget, () => act('cancel')) }, 'Cancel')),
      );
    } else if (v.status === 'waiting-user') {
      parts.push(
        h('p', { class: 'small' }, '1. Open OpenAI and sign in with your ChatGPT account:'),
        h('div', { class: 'row' }, authLink(v.url, h('button', { type: 'button', class: 'primary' }, meta.openLabel))),
        h('p', { class: 'small' }, '2. Enter this one-time code on that page:'),
        h('p', { class: 'devcode', 'aria-label': 'One-time code' }, v.code),
        h('p', { class: 'muted small' }, 'This page updates automatically as soon as sign-in finishes.'),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'link', onclick: (ev) => busy(ev.currentTarget, () => act('cancel')) }, 'Cancel')),
      );
    } else if (v.status === 'starting' || v.status === 'checking') {
      parts.push(
        h(
          'div',
          { class: 'ns-prep', role: 'status' },
          h('p', { class: 'small' }, v.status === 'checking' ? `Finishing ${meta.name} sign-in…` : `Starting ${meta.name} sign-in…`),
          h('div', { class: 'ns-bar', 'aria-hidden': 'true' }, h('i', {})),
        ),
      );
    } else {
      const $btn = h('button', { type: 'button', class: compact ? '' : 'primary', 'data-act': `native-signin-${id}`, onclick: (ev) => busy(ev.currentTarget, () => startSignIn(id === 'claude' ? 'claudeai' : undefined)) }, meta.btn);
      parts.push(h('div', { class: 'row' }, $btn));
      if (id === 'claude') {
        parts.push(
          h('button', { type: 'button', class: 'link small', onclick: (ev) => busy(ev.currentTarget, () => startSignIn('console')) }, 'Use an Anthropic Console account instead'),
        );
      }
      if (id === 'codex') {
        const $key = h('input', { type: 'password', name: 'native-codex-key', 'data-transient': '', autocomplete: 'off', placeholder: 'sk-…', 'aria-label': 'OpenAI API key' });
        const $useKey = h('button', { type: 'submit' }, 'Connect key');
        parts.push(
          h(
            'details',
            {},
            h('summary', { class: 'small' }, 'Or use an OpenAI API key'),
            h(
              'form',
              { class: 'row', onsubmit: (ev) => (ev.preventDefault(), busy($useKey, () => act('key', { key: $key.value }, 'Checking your key…'))) },
              h('div', { style: 'flex:1;min-width:180px' }, $key),
              $useKey,
            ),
          ),
        );
      }
    }
    parts.push($m);
    patch($flow, parts);
  };

  $card.replaceChildren(
    h(compact ? 'h4' : 'h3', {}, meta.name),
    h('p', { class: 'ns-desc' }, meta.desc),
    $dlSlot,
    $flow,
  );
  draw(state);
  every($card, () => (state.status === 'waiting-user' ? 2200 : 1200), poll);
  return $card;
}

/** Compact local / custom AI server form inside "More AI providers" (plain English, zero jargon). */
function nativeLocalBox(onConnected) {
  const $url = h('input', { name: 'native-local-url', placeholder: 'http://localhost:11434', autocomplete: 'off', 'aria-label': 'Server address' });
  const $model = h('input', { name: 'native-local-model', placeholder: 'e.g. qwen3-coder:30b', autocomplete: 'off', 'aria-label': 'Model name' });
  const $token = h('input', { type: 'password', name: 'native-local-token', placeholder: 'Optional API key', autocomplete: 'off', 'aria-label': 'API key' });
  const $btn = h('button', { type: 'submit' }, 'Connect local AI');
  const $m = msg();
  return h(
    'div',
    { class: 'ns-subcard', 'data-provider': 'local' },
    h('h4', {}, 'Local or custom AI (Ollama, LM Studio, OpenCode, Pi, Qwen)'),
    h('p', { class: 'ns-desc' }, 'Connect a local model running on this computer or your network, or configure OpenCode, Pi, and Qwen anytime in Settings.'),
    h(
      'form',
      {
        style: 'display:grid;gap:8px',
        onsubmit: (ev) => {
          ev.preventDefault();
          busy($btn, async () => {
            say($m, 'Testing connection…');
            try {
              const r = await api('/api/one/engine/local/test', {
                url: $url.value.trim(),
                protocol: 'anthropic',
                model: $model.value.trim(),
                ...($token.value ? { token: $token.value } : {}),
                effort: 'medium',
                save: true,
              });
              if (!r.ok) return say($m, r.error || 'Could not reach that server.', 'err');
              say($m, `Connected to ${r.model}.`, 'ok');
              await onConnected('local');
            } catch (err) {
              say($m, err.message, 'err');
            }
          });
        },
      },
      h('div', { class: 'grid2' }, h('label', {}, 'Server address', $url), h('label', {}, 'Model name', $model)),
      h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:180px' }, $token), $btn),
      $m,
    ),
  );
}

/** Streamlined Kriya Native setup screen after password: auto-detected ready state OR clean Claude/Antigravity cards. */
function renderNativeProviderStep() {
  const detected =
    S.detectedProviders && S.detectedProviders.length
      ? S.detectedProviders
      : (S.engine?.list ?? [])
          .filter((e) => ['claude', 'agy', 'codex'].includes(e.id) && e.signedIn === true)
          .map((e) => ({ id: e.id, label: PROVIDER_META[e.id]?.name ?? e.label }));

  const hasLocalChosen = S.engine?.chosen?.id === 'local';
  const hasReady = detected.length > 0 || hasLocalChosen;
  if (!nativePick || (hasReady && !detected.some((d) => d.id === nativePick) && !hasLocalChosen)) {
    nativePick = S.engine?.chosen?.id || detected[0]?.id || 'claude';
  }

  const $finishMsg = msg();
  const finishSetup = async () => {
    try {
      const targetId = hasReady ? nativePick : S.engine?.chosen?.id;
      if (targetId && targetId !== 'local' && targetId !== S.engine?.chosen?.id) {
        await api('/api/one/engine', { id: targetId, model: '', effort: 'medium' });
      }
      await api('/api/one/setup/finish', {});
      const nativeStatus = await api('/api/one/voice/native/status').catch(() => null);
      if (nativeStatus?.bootstrap && !nativeStatus.bootstrap.fastPath) {
        renderNativeFinishingStep(nativeStatus);
        return;
      }
      location.href = '/';
    } catch (err) {
      say($finishMsg, err.message, 'err');
    }
  };

  const onSignedIn = async (id) => {
    nativePick = id;
    if (id !== 'local') {
      await api('/api/one/engine', { id, model: '', effort: 'medium' }).catch(() => {});
    }
    await reload();
    render();
  };

  const $startBtn = h(
    'button',
    { class: 'primary', type: 'button', 'data-act': 'native-finish', onclick: (ev) => busy(ev.currentTarget, finishSetup) },
    'Start using Kriya',
  );

  const primaryCards = h(
    'div',
    { class: 'ns-providers' },
    nativeProviderCard('claude', { onSignedIn }),
    nativeProviderCard('agy', { onSignedIn }),
  );

  const moreDisclosure = h(
    'details',
    { class: 'ns-more', 'data-more-providers': '' },
    h('summary', {}, 'More AI providers'),
    h('div', { class: 'ns-more-body' }, nativeProviderCard('codex', { compact: true, onSignedIn }), nativeLocalBox(onSignedIn)),
  );

  const cards = [];
  // NAT-LNX1: Linux blocks the sandbox every assistant runs in (Ubuntu 24.04+): the one-time step comes first.
  const sandbox = S.nativeSecurity?.guard?.linux;
  if (sandbox && S.nativeSecurity.guard.state === 'unavailable') cards.push(sandboxStep(sandbox, { where: 'setup' }));
  else {
    const okCard = sandboxVerifiedCard({ where: 'setup' });
    if (okCard) cards.push(okCard);
  }
  // NAT-BROWSER1: no browser on this computer and Kriya's own Chromium not (yet) installed: say why, offer Retry.
  if (S.browser && S.browser.state !== 'ready') cards.push(browserStep(S.browser, { where: 'setup' }));
  if (hasReady) {
    const readyItems = detected.map((d) =>
      detected.length > 1
        ? h(
            'label',
            { class: 'ns-detected-pill', 'data-detected-provider': d.id },
            h('input', {
              type: 'radio',
              name: 'native-provider',
              value: d.id,
              checked: nativePick === d.id,
              onchange: () => (nativePick = d.id),
            }),
            h('span', { class: 'ns-dot', 'aria-hidden': 'true' }),
            `${d.label} is already signed in on this computer — ready to go`,
          )
        : h(
            'div',
            { class: 'ns-detected-pill', 'data-detected-provider': d.id, role: 'status' },
            h('span', { class: 'ns-dot', 'aria-hidden': 'true' }),
            `${d.label} is already signed in on this computer — ready to go`,
          ),
    );
    if (!detected.length && hasLocalChosen) {
      readyItems.push(
        h(
          'div',
          { class: 'ns-detected-pill', 'data-detected-provider': 'local', role: 'status' },
          h('span', { class: 'ns-dot', 'aria-hidden': 'true' }),
          `Local AI (${S.engine.chosen.model || 'connected'}) is ready to go`,
        ),
      );
    }

    cards.push(
      h(
        'section',
        { class: 'card', 'data-native-detected': '' },
        h('h2', {}, 'You’re all set'),
        h('p', { class: 'muted small' }, 'We found your AI account on this computer and enabled it for you automatically.'),
        h('div', { class: 'ns-detected-list' }, ...readyItems),
        h('div', { class: 'ns-foot' }, $startBtn, h('span', { class: 'muted small' }, 'You can switch providers or customize preferences anytime in Settings.')),
        $finishMsg,
      ),
      h(
        'details',
        { class: 'ns-more', 'data-switch-provider': '' },
        h('summary', {}, 'Use a different AI provider'),
        h('div', { class: 'ns-more-body' }, primaryCards, moreDisclosure),
      ),
    );
  } else {
    cards.push(
      h(
        'section',
        { class: 'card', 'data-native-providers': '' },
        h('h2', {}, 'Connect your AI provider'),
        h('p', { class: 'muted small' }, 'Choose an account to power Kriya. Your sign-in stays private on this computer.'),
        primaryCards,
        moreDisclosure,
        h(
          'div',
          { class: 'ns-foot' },
          $startBtn,
          h('span', { class: 'muted small' }, 'Sign in above, or start now and connect anytime in Settings.'),
        ),
        $finishMsg,
      ),
    );
  }

  $app.replaceChildren(
    h(
      'div',
      { class: 'ns-wrap', 'data-native-setup': 'providers' },
      h('div', { class: 'ns-hero' }, h('h1', {}, 'Welcome to Kriya'), h('p', {}, 'Your private AI assistant on this computer.'), nativeSteps(1)),
      ...cards,
      // NAT-BROWSER1: which browser the assistant's web browser uses (Chrome, Edge, … or Kriya's own Chromium).
      S.browser?.state === 'ready' ? browserLine(S.browser) : null,
      // NAT-TOOLS1: programming tools detected on this computer (Node.js, Python, Git).
      S.progTools ? progToolsSetupLine(S.progTools) : null,
    ),
  );
}

// ---------------------------------------------------------------- setup: the voice models, downloaded and warmed up

let warming = false; // setup's Voice step, after "Save and continue": the models' progress (voiceWarmCard)
let unWarm = null;

/** "Downloading voice model… 120/300 MB" → "Setting up…" → "Ready", with Skip (they go on loading meanwhile). */
function voiceWarmCard(next) {
  configureBrowserVoice(S);
  const $bar = h('div', { class: 'qbar', role: 'progressbar', 'aria-label': 'Voice models', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i', { style: 'width:0%' }));
  const $line = h('p', { class: 'vw-line', 'data-voice-warm': 'line', role: 'status', 'aria-live': 'polite' }, 'Starting…');
  const $parts = h('p', { class: 'small muted', 'data-voice-warm': 'parts' });
  const $m = msg();
  const $skip = h('button', { type: 'button', 'data-voice-warm': 'skip' }, 'Skip: keep loading in the background');
  const $go = h('button', { class: 'primary', type: 'button', disabled: true, 'data-voice-warm': 'continue' }, 'Continue');
  const leave = () => {
    unWarm?.();
    unWarm = null;
    warming = false;
    next();
  };
  $skip.addEventListener('click', leave);
  $go.addEventListener('click', leave);
  let auto = null;
  unWarm?.();
  unWarm = onVoiceStatus((st) => {
    const p = Math.round((st.progress ?? 0) * 100);
    // Not rounded to a whole percent: with "1/96 MB" in the line the bar is at 0.5 %, not an empty 0 %.
    $bar.firstChild.style.width = `${Math.min(100, Math.max(0, (st.progress ?? 0) * 100)).toFixed(3)}%`; // (never 1e-7: no exponent in CSS)
    $bar.setAttribute('aria-valuenow', String(p));
    $line.textContent = st.detail || 'Starting…';
    $parts.textContent = st.phase === 'loading' ? st.text.replace(/^Voice loading… /, '') : st.phase === 'ready' ? `Speech recognition on ${String(st.parts.asr.device ?? '').toUpperCase()}, voice on ${String(st.parts.tts.device ?? '').toUpperCase()} · ${(st.ms / 1000).toFixed(1)} s${st.cold ? '' : ' (from this browser’s cache)'}` : '';
    $bar.classList.toggle('low', st.phase === 'error');
    if (st.phase === 'error') say($m, `${st.detail} You can go on and try again later in Settings → Voice.`, 'err');
    $go.disabled = st.phase !== 'ready' && st.phase !== 'error';
    $skip.hidden = st.phase === 'ready' || st.phase === 'error';
    // Ready: on to the last step by itself, after a moment to read "Ready".
    if (st.phase === 'ready' && auto === null) auto = setTimeout(() => $go.isConnected && warming && leave(), 1200);
  });
  void warmVoice();
  return h(
    'section',
    { class: 'card', 'data-voice-warm': 'card' },
    h('h2', {}, 'Getting your voice ready'),
    h('p', { class: 'muted small' }, 'The speech-to-text and voice models download into this browser once and warm up now, so talking works the moment the chat opens. Next time they load from this browser’s cache.'),
    $bar,
    $line,
    $parts,
    $m,
    h('div', { class: 'row' }, $skip, $go),
  );
}

/** The last step: the voice models still loading (Skip) say how far they are. */
function voiceBackgroundNote() {
  const $p = h('p', { class: 'small muted', 'data-voice-warm': 'background', hidden: true });
  const off = onVoiceStatus((st) => {
    if (!$p.isConnected && $p.dataset.shown) return off();
    $p.hidden = st.engine !== 'browser' || st.phase === 'idle';
    if ($p.hidden) return;
    $p.dataset.shown = '1';
    $p.textContent = st.phase === 'ready' ? 'Voice ready.' : st.phase === 'error' ? st.text : `${st.text}: it goes on loading in the chat if you open it now.`;
  });
  return $p;
}

function doneCard() {
  const $go = h('button', { class: 'primary', type: 'button' }, 'Open the chat');
  const $m = msg();
  $go.addEventListener('click', () =>
    busy($go, async () => {
      const r = await api('/api/one/setup/finish', {});
      // Finished onto another engine than the one Kriya One started on: it restarts onto it first.
      if (r.restart) return restartNotice($m, `Kriya One restarts to run on ${engineOf().label}…`, '/', false);
      location.href = '/';
    }),
  );
  const v = S.voice;
  return h(
    'div',
    { class: 'card' },
    h('h2', {}, `${S.name || 'Your assistant'} is ready`),
    h('ul', { class: 'list' }, h('li', {}, 'Password', h('span', { class: 'pill ok' }, 'set')), h('li', {}, 'Name and brand', h('span', { class: 'pill ok' }, S.org ? `${S.name} · ${S.org}` : S.name || 'Kriya')), h('li', {}, 'Engine', h('span', { class: `pill ${engineOf().signedIn ? 'ok' : ''}`, 'data-engine-done': engineOf().id }, engineOf().id === 'local' ? `Local model · ${S.engine.chosen?.model || ''} · no sign-in needed` : `${engineOf().label} · ${engineOf().signedIn ? 'signed in' : 'not signed in yet'}`)), h('li', {}, 'Voice', h('span', { class: `pill ${v.effective !== 'off' ? 'ok' : ''}` }, v.effective === 'native' ? 'native background service' : v.effective === 'browser' ? 'in this browser' : v.effective === 'servers' && v.mode === 'servers' ? 'your servers' : 'off'))),
    h('p', { class: 'muted small' }, 'Change any of this later: the ⋯ menu → Kriya One settings, or /setup.'),
    h('div', { class: 'row' }, $go),
    $m,
  );
}

/** The first run's page: the password while there is none (S is null), then the step's card. */
export function renderSetup() {
  if (nativeScanning) {
    renderNativeScanningStep();
    return;
  }
  if (!S) {
    // No password yet: always the first step, whatever step this tab remembers (never "5. Done" over the password).
    if (step !== 0) setStep(0);
    sessionStorage.removeItem('kriya-one-step');
    if (isNativeSetup()) {
      $app.replaceChildren(
        h(
          'div',
          { class: 'ns-wrap ns-wrap--pw', 'data-native-setup': 'password' },
          passwordHero(),
          h('div', { class: 'ns-pw-side' }, nativeSteps(0), passwordSetup()),
        ),
      );
      return;
    }
    $app.replaceChildren(h('div', {}, h('h1', {}, 'Set up Kriya One'), h('p', { class: 'one-tagline' }, h('b', {}, HEADLINE), ' ', SUBLINE), h('p', { class: 'muted' }, 'It runs on this computer.'), steps()), passwordSetup());
    return;
  }
  if (isNativeSetup()) {
    if (nativeFinishing || new URLSearchParams(location.search).get('step') === 'finishing') {
      renderNativeFinishingStep();
      return;
    }
    renderNativeProviderStep();
    return;
  }
  const go = (n) => () => (setStep(n), render());
  if (step !== 3) warming = false;
  const body = [[themePicker({ setup: true }), brandCard(go(2))], engineCard(go(3)), warming ? voiceWarmCard(go(4)) : [voiceCard(go(4), () => ((warming = true), render())), vocabCard()], [doneCard(), voiceBackgroundNote()]][Math.min(3, Math.max(0, step - 1))];
  $app.replaceChildren(...[h('div', {}, h('h1', {}, 'Set up Kriya One'), steps()), ...[body].flat(), step > 1 ? h('div', { class: 'row' }, h('button', { class: 'link', type: 'button', onclick: warming ? () => ((warming = false), unWarm?.(), (unWarm = null), render()) : go(step - 1) }, '← Back')) : null].filter(Boolean));
}
