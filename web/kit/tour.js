// The Kriya tour (NAT-UX4): one 6-slide showcase of what Kriya does that a plain chat app does not, used by setup
// (web/one/setup.js, while Kriya checks for AI assistants and sets voice up) and by the opening canvas's
// "What Kriya excels at" dialog (web/app/canvas.js). Plain ES module, no dependencies, no network: the pictures are
// inline SVG drawn with the brand tokens (web/kit/tour.css, linked on first import), so light and dark follow
// web/kit/theme.js.
//   tour({ slides, interval, label })   → the slideshow element (.go(i), .next(), .prev(), .pause(), .index)
//   openTour(opts)                      → a modal <dialog> holding a tour (Esc, the backdrop or Close shut it)
//   deskArt()                           → the setup hero's picture (an <svg> element): one desk, a voice, the agents, a tabbed canvas
// Keys (when the slideshow has the focus): ← / → move, Esc pauses (in the dialog Esc closes it). It moves on by itself
// every 6 s; a hover or the focus pauses it, a manual move stops it. A swipe moves it on touch screens.
import { h, on, reducedMotion } from './dom.js';

const CSS_ID = 'k-tour-css';
if (typeof document !== 'undefined' && !document.getElementById(CSS_ID)) {
  const l = document.createElement('link');
  l.id = CSS_ID;
  l.rel = 'stylesheet';
  l.href = new URL('./tour.css', import.meta.url).href;
  document.head.append(l);
}

const svg = (body, view = '0 0 320 180') => `<svg class="ka" viewBox="${view}" role="img" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;

// A small agent: a tinted circle with a face-like glyph (two eyes and a mouth line).
const agent = (x, y, r = 13) =>
  `<circle class="pt" cx="${x}" cy="${y}" r="${r}"/><circle class="p" cx="${x - r * 0.3}" cy="${y - r * 0.12}" r="${r * 0.13}"/><circle class="p" cx="${x + r * 0.3}" cy="${y - r * 0.12}" r="${r * 0.13}"/><path class="ln" d="M${x - r * 0.32} ${y + r * 0.35} H${x + r * 0.32}"/>`;
// The isometric grid motif (navy at a few percent), behind the art only.
const grid = (w = 320, hgt = 180) => {
  let d = '';
  const run = Math.round(hgt * 1.732);
  for (let x = -hgt; x < w + hgt; x += 24) d += `M${x} ${hgt} L${x + run} 0 M${x} 0 L${x + run} ${hgt} `;
  return `<path class="iso" d="${d}"/>`;
};

const ART = {
  // 1. One desk: the scattered terminal tabs give way to one desk that assembles a team.
  desk: svg(
    `${grid()}
    <g class="fade">
      <rect class="s" x="12" y="30" width="72" height="44" rx="6"/><path class="lnm" d="M20 42 h22 M20 50 h40 M20 58 h30"/>
      <rect class="s" x="22" y="82" width="72" height="44" rx="6"/><path class="lnm" d="M30 94 h22 M30 102 h40 M30 110 h30"/>
      <rect class="s" x="12" y="134" width="72" height="34" rx="6"/><path class="lnm" d="M20 146 h22 M20 154 h34"/>
      <path class="bad-ln" d="M8 26 L98 172"/>
    </g>
    <path class="ln arrow" d="M104 90 H124"/><path class="ln" d="M119 85 L125 90 L119 95"/>
    <rect class="p" x="130" y="58" width="84" height="64" rx="12"/>
    <text class="tb" x="172" y="86" text-anchor="middle">Kriya</text>
    <text class="tbs" x="172" y="104" text-anchor="middle">one desk</text>
    <path class="ln" d="M214 90 C236 90 236 34 266 34 M214 90 C238 90 238 72 266 72 M214 90 C238 90 238 110 266 110 M214 90 C236 90 236 148 266 148"/>
    <rect class="team" x="248" y="14" width="62" height="156" rx="10"/>
    ${agent(279, 34)}${agent(279, 72)}${agent(279, 110)}${agent(279, 148)}
    <text class="tm" x="279" y="11" text-anchor="middle">TEAM</text>`,
  ),
  // 2. Voice: a wave goes in, a sharpened intent comes out, handed to specialists.
  voice: svg(
    `${grid()}
    <circle class="p" cx="40" cy="90" r="24"/>
    <rect class="mic" x="34" y="76" width="12" height="20" rx="6"/><path class="mic-ln" d="M29 90 a11 11 0 0 0 22 0 M40 101 v6"/>
    <path class="ln" d="M74 90 v0 M82 80 v20 M90 70 v40 M98 60 v60 M106 74 v32 M114 84 v12 M122 66 v48 M130 78 v24 M138 86 v8"/>
    <rect class="s" x="150" y="58" width="80" height="64" rx="10"/>
    <path class="lnm squiggle" d="M160 74 q6 -6 12 0 t12 0 t12 0 t12 0"/>
    <path class="ln" d="M160 92 h58 M160 102 h44 M160 112 h52"/>
    <text class="tm" x="190" y="52" text-anchor="middle">INTENT</text>
    <path class="ln" d="M230 90 C250 90 250 44 268 44 M230 90 H268 M230 90 C250 90 250 136 268 136"/>
    ${agent(284, 44)}${agent(284, 90)}${agent(284, 136)}
    <circle class="a" cx="58" cy="70" r="5"/>`,
  ),
  // 3. Every engine: four engines plugged into one desk, the switch on the one picked.
  engines: svg(
    `${grid()}
    <rect class="p" x="122" y="64" width="76" height="52" rx="12"/>
    <text class="tb" x="160" y="95" text-anchor="middle">Kriya</text>
    <path class="ln" d="M122 80 H96 M122 100 H96 M198 80 H224 M198 100 H224"/>
    <rect class="s" x="14" y="56" width="82" height="32" rx="8"/><text class="t" x="55" y="76" text-anchor="middle">Claude</text>
    <rect class="s" x="14" y="94" width="82" height="32" rx="8"/><text class="t" x="55" y="114" text-anchor="middle">Antigravity</text>
    <rect class="s on" x="224" y="56" width="82" height="32" rx="8"/><text class="t" x="265" y="76" text-anchor="middle">Codex</text>
    <rect class="s" x="224" y="94" width="82" height="32" rx="8"/><text class="t" x="265" y="114" text-anchor="middle">Local model</text>
    <circle class="a" cx="298" cy="64" r="4"/>
    <text class="tm" x="160" y="40" text-anchor="middle">BEST BRAIN FOR EACH JOB</text>
    <path class="lnm dash" d="M60 140 H260"/>
    <text class="tm" x="160" y="158" text-anchor="middle">NO LOCK-IN</text>`,
  ),
  // 4. Agent-ready micro-apps: one app, a person's cursor on one side, the agent operating it on the other.
  apps: svg(
    `${grid()}
    <rect class="s" x="92" y="26" width="136" height="128" rx="10"/>
    <path class="lnm" d="M92 46 H228"/><circle class="g" cx="104" cy="36" r="3"/><circle class="g" cx="114" cy="36" r="3"/><circle class="g" cx="124" cy="36" r="3"/>
    <rect class="pt" x="104" y="58" width="112" height="16" rx="4"/>
    <rect class="pt" x="104" y="82" width="112" height="16" rx="4"/>
    <rect class="p" x="104" y="110" width="54" height="22" rx="6"/><text class="tbs" x="131" y="125" text-anchor="middle">Run</text>
    <rect class="s" x="164" y="110" width="52" height="22" rx="6"/>
    <path class="cursor" d="M50 98 l0 26 l7 -6 l5 11 l5 -2 l-5 -11 l9 0 z"/>
    <text class="tm" x="58" y="150" text-anchor="middle">YOU</text>
    <path class="lnm dash" d="M72 106 H100"/>
    ${agent(274, 92, 18)}
    <text class="tm" x="274" y="130" text-anchor="middle">KRIYA</text>
    <path class="ln dash" d="M256 92 C240 92 236 121 216 121"/>
    <circle class="a" cx="216" cy="121" r="4"/>`,
  ),
  // 5. Ship: idea → build → checks → live, one guided step at a time.
  ship: svg(
    `${grid()}
    <path class="lnm" d="M40 120 C80 120 80 84 120 84 S160 120 200 120 S240 70 280 64"/>
    <circle class="pt" cx="40" cy="120" r="18"/><path class="ln" d="M35.5 121 A7 7 0 1 1 44.5 121 C43 122.5 43 124 43 125 H37 C37 124 37 122.5 35.5 121 Z M37.5 129 H42.5"/>
    <circle class="pt" cx="120" cy="84" r="18"/><path class="ln" d="M113 78 l-6 6 l6 6 M127 78 l6 6 l-6 6"/>
    <circle class="pt" cx="200" cy="120" r="18"/><path class="ln" d="M192 120 l6 6 l11 -12"/>
    <circle class="p" cx="280" cy="64" r="22"/><path class="mic-ln" d="M266 64 h28 M280 50 c-8 8 -8 20 0 28 c8 -8 8 -20 0 -28"/><circle class="mic-ln" cx="280" cy="64" r="14"/>
    <rect class="a" x="258" y="96" width="44" height="18" rx="9"/><text class="ta" x="280" y="109" text-anchor="middle">LIVE</text>
    <text class="tm" x="40" y="154" text-anchor="middle">IDEA</text>
    <text class="tm" x="120" y="118" text-anchor="middle">BUILD</text>
    <text class="tm" x="200" y="154" text-anchor="middle">CHECK</text>`,
  ),
  // 6. A multi-tabbed canvas: a report, a 3D preview, a diff and an approval, side by side.
  canvas: svg(
    `${grid()}
    <rect class="s" x="14" y="14" width="292" height="152" rx="10"/>
    <rect class="pt" x="24" y="22" width="58" height="16" rx="4"/><text class="tm" x="53" y="33" text-anchor="middle">REPORT</text>
    <rect class="g" x="86" y="22" width="46" height="16" rx="4"/><text class="tm" x="109" y="33" text-anchor="middle">APP</text>
    <rect class="g" x="136" y="22" width="40" height="16" rx="4"/><text class="tm" x="156" y="33" text-anchor="middle">3D</text>
    <rect class="g" x="180" y="22" width="44" height="16" rx="4"/><text class="tm" x="202" y="33" text-anchor="middle">DIFF</text>
    <path class="lnm" d="M14 44 H306 M160 44 V166 M160 104 H306"/>
    <rect class="p" x="32" y="120" width="16" height="32"/><rect class="p" x="56" y="98" width="16" height="54"/><rect class="p" x="80" y="110" width="16" height="42"/><rect class="a" x="104" y="76" width="16" height="76"/><rect class="p" x="128" y="92" width="16" height="60"/>
    <path class="lnm" d="M28 60 h60 M28 68 h40"/>
    <path class="cube-t" d="M232 54 l22 12 l-22 12 l-22 -12 z"/><path class="cube-l" d="M210 66 v22 l22 12 v-22 z"/><path class="cube-r" d="M254 66 v22 l-22 12 v-22 z"/>
    <path class="add" d="M172 118 h60"/><path class="del" d="M172 130 h44"/><path class="add" d="M172 142 h52"/>
    <rect class="ok-box" x="248" y="138" width="48" height="18" rx="9"/><path class="ok-ln" d="M258 147 l4 4 l8 -8"/>`,
  ),
};

/** The six slides: what Kriya does that a plain chat app does not (the founder's words). */
export const SLIDES = [
  {
    id: 'desk',
    eyebrow: 'Command one desk, assemble agent teams on the fly',
    title: 'Stop juggling terminal tabs across folders.',
    copy: 'Talk to one personal assistant that holds your whole context and assembles AI agent teams on the fly — no more jumping folder-to-folder invoking Claude Code sessions by hand.',
  },
  {
    id: 'voice',
    eyebrow: 'Just talk. Zero typing required.',
    title: 'Speak naturally. Kriya sharpens your intent.',
    copy: 'Hands-free voice built in. Kriya remembers your full history, enriches what you mean, and delegates accurately to specialist subagents.',
  },
  {
    id: 'engines',
    eyebrow: 'Every AI engine, one desk',
    title: 'Never locked into one AI company.',
    copy: 'Run Claude, Antigravity, Codex, and your own local models and harnesses side-by-side — pick the best brain for each job.',
  },
  {
    id: 'apps',
    eyebrow: 'Build agent-ready micro-apps',
    title: 'Apps built for humans AND your agent.',
    copy: 'Don’t just build tools humans click. Build micro-apps that Kriya itself operates on your behalf — one unified agent across your daily workflows.',
  },
  {
    id: 'ship',
    eyebrow: 'Go beyond artifacts. Ship to production.',
    title: 'From idea to live production, economically.',
    copy: 'Don’t stop at throwaway chat artifacts. Build real production apps and deploy them step-by-step with guided publishing.',
  },
  {
    id: 'canvas',
    eyebrow: 'One canvas is never enough',
    title: 'Think in a multi-tabbed live workspace.',
    copy: 'Inspect visual reports, live running apps, 3D previews, diffs, and approval decks side-by-side in a multi-tabbed interactive canvas.',
  },
];

/** The picture for a slide id (an inline SVG string; empty for an unknown id). */
export const artFor = (id) => ART[id] ?? '';

/**
 * The slideshow. `interval` 0 turns the auto-advance off. `compact`: a side-by-side layout for narrow cards.
 * The element carries data-tour and data-tour-index (the slide shown, from 0).
 */
export function tour({ slides = SLIDES, interval = 6000, label = 'What Kriya excels at', compact = false, onEscape = null } = {}) {
  let index = 0;
  let hovered = false;
  let focused = false;
  let stopped = interval <= 0;
  let timer = null;
  const n = slides.length;

  const $slides = slides.map((s, i) =>
    h(
      'article',
      { class: 'kt-slide', role: 'group', 'aria-roledescription': 'slide', 'aria-label': `${i + 1} of ${n}: ${s.eyebrow}`, 'data-slide': s.id },
      h('div', { class: 'kt-art', html: artFor(s.id) }),
      h(
        'div',
        { class: 'kt-copy' },
        h('span', { class: 'kt-eyebrow' }, h('span', { class: 'kt-num', 'aria-hidden': 'true' }, `0${i + 1}`), s.eyebrow),
        h('h3', { class: 'kt-title' }, s.title),
        h('p', { class: 'kt-text' }, s.copy),
      ),
    ),
  );
  const $dots = slides.map((s, i) =>
    h('button', { type: 'button', class: 'kt-dot', 'data-tour-dot': String(i), 'aria-label': `Slide ${i + 1}: ${s.eyebrow}`, onclick: () => manual(i) }, h('i', {})),
  );
  const $prev = h('button', { type: 'button', class: 'kt-arrow', 'data-tour': 'prev', 'aria-label': 'Previous slide', onclick: () => manual(index - 1) }, '‹');
  const $next = h('button', { type: 'button', class: 'kt-arrow', 'data-tour': 'next', 'aria-label': 'Next slide', onclick: () => manual(index + 1) }, '›');
  const $pause = h('button', { type: 'button', class: 'kt-pause', 'data-tour': 'pause', onclick: () => (stopped ? resume() : stop()) });
  const $live = h('p', { class: 'kt-sr', 'aria-live': 'polite' });
  const $stage = h('div', { class: 'kt-stage' }, ...$slides);
  const $root = h(
    'section',
    { class: `kt${compact ? ' kt--compact' : ''}`, 'data-tour': '', 'aria-roledescription': 'carousel', 'aria-label': label, tabindex: '0' },
    $stage,
    h('div', { class: 'kt-nav' }, $prev, h('div', { class: 'kt-dots', role: 'group', 'aria-label': 'Choose a slide' }, ...$dots), $next, $pause),
    $live,
  );

  const draw = (announce) => {
    $root.dataset.tourIndex = String(index);
    $slides.forEach((el, i) => {
      el.classList.toggle('on', i === index);
      el.classList.toggle('before', i < index);
      el.toggleAttribute('inert', i !== index);
      el.setAttribute('aria-hidden', String(i !== index));
    });
    $dots.forEach((d, i) => (i === index ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
    $pause.textContent = stopped ? 'Play' : 'Pause';
    $pause.setAttribute('aria-label', stopped ? 'Play the slides' : 'Pause the slides');
    $pause.hidden = interval <= 0;
    $root.dataset.tourState = stopped ? 'stopped' : hovered || focused ? 'paused' : 'playing';
    if (announce) $live.textContent = `Slide ${index + 1} of ${n}: ${slides[index].title}`;
  };
  const go = (i, announce = false) => {
    index = ((i % n) + n) % n;
    draw(announce);
  };
  const tick = () => {
    // Off the page for a moment (a screen drawn again around it): skip the turn, keep the timer.
    if (!$root.isConnected) return;
    if (!stopped && !hovered && !focused) go(index + 1);
  };
  const clear = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  const arm = () => {
    clear();
    if (!stopped) timer = setInterval(tick, interval);
  };
  const stop = () => {
    stopped = true;
    clear();
    draw(false);
  };
  const resume = () => {
    if (interval <= 0) return;
    stopped = false;
    arm();
    draw(false);
  };
  const manual = (i) => {
    stopped = interval > 0 ? true : stopped;
    clear();
    go(i, true);
  };

  on($root, 'mouseenter', () => ((hovered = true), draw(false)));
  on($root, 'mouseleave', () => ((hovered = false), draw(false)));
  on($root, 'focusin', () => ((focused = true), draw(false)));
  on($root, 'focusout', (e) => {
    if ($root.contains(e.relatedTarget)) return;
    focused = false;
    draw(false);
  });
  const KEYS = { ArrowRight: () => index + 1, ArrowLeft: () => index - 1, Home: () => 0, End: () => n - 1 };
  on($root, 'keydown', (e) => {
    if (KEYS[e.key]) {
      e.preventDefault();
      manual(KEYS[e.key]());
    } else if (e.key === 'Escape') {
      if (onEscape) return onEscape(e);
      if (stopped) return;
      e.preventDefault();
      stop();
    }
  });
  // A swipe on a touch screen: 40 px sideways moves one slide.
  let x0 = null;
  on($stage, 'pointerdown', (e) => (x0 = e.pointerType === 'mouse' ? null : e.clientX));
  on($stage, 'pointerup', (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 40) manual(index + (dx < 0 ? 1 : -1));
  });

  $root.classList.toggle('kt--still', reducedMotion());
  go(0);
  arm();
  return Object.assign($root, {
    go: (i) => manual(i),
    next: () => manual(index + 1),
    prev: () => manual(index - 1),
    pause: stop,
    play: resume,
    get index() {
      return index;
    },
  });
}

/** The tour in a modal dialog: Esc, a click on the backdrop or Close shut it, and the focus goes back. */
export function openTour({ title = 'What Kriya excels at', sub = 'Six things Kriya does that a plain chat app can’t.', interval = 6000 } = {}) {
  const back = document.activeElement;
  const close = () => $d.close();
  const show = tour({ interval, label: title, onEscape: () => close() });
  const $d = h(
    'dialog',
    { class: 'kt-dialog', 'data-tour-dialog': '', 'aria-labelledby': 'kt-dialog-title' },
    h(
      'div',
      { class: 'kt-dialog-head' },
      h('div', {}, h('span', { class: 'kt-kicker' }, '// THE KRIYA TOUR'), h('h2', { id: 'kt-dialog-title' }, title), h('p', {}, sub)),
      h('button', { type: 'button', class: 'kt-close', 'data-act': 'tour-close', 'aria-label': 'Close the tour', onclick: close }, '×'),
    ),
    show,
  );
  on($d, 'click', (e) => e.target === $d && close()); // the backdrop
  on($d, 'close', () => {
    show.pause();
    $d.remove();
    if (back && back.isConnected && typeof back.focus === 'function') back.focus();
  });
  document.body.append($d);
  $d.showModal();
  show.focus();
  return $d;
}

/** An inline SVG string as an element (for a page whose element helper has no `html`). */
const node = (markup) => {
  const t = document.createElement('template');
  t.innerHTML = markup;
  return t.content.firstElementChild;
};

/** The setup hero's picture (an <svg> element): the Kriya desk with a voice going in, four agents and a tabbed canvas. */
export function deskArt() {
  return node(svg(
    `${grid(480, 200)}
    <rect class="s back" x="300" y="22" width="166" height="118" rx="10"/>
    <rect class="pt" x="308" y="30" width="44" height="13" rx="3"/><rect class="g" x="356" y="30" width="34" height="13" rx="3"/><rect class="g" x="394" y="30" width="30" height="13" rx="3"/>
    <path class="lnm" d="M300 50 H466 M383 50 V140"/>
    <rect class="p" x="314" y="104" width="10" height="26"/><rect class="p" x="330" y="88" width="10" height="42"/><rect class="p" x="346" y="96" width="10" height="34"/><rect class="p" x="362" y="80" width="10" height="50"/>
    <path class="add" d="M392 70 h56"/><path class="del" d="M392 82 h40"/><path class="add" d="M392 94 h50"/>
    <rect class="ok-box" x="410" y="112" width="44" height="18" rx="9"/><path class="ok-ln" d="M420 121 l4 4 l8 -8"/>
    <circle class="p" cx="46" cy="104" r="26"/>
    <rect class="mic" x="40" y="89" width="12" height="20" rx="6"/><path class="mic-ln" d="M34 104 a12 12 0 0 0 24 0 M46 116 v6"/>
    <path class="ln" d="M84 104 v0 M92 94 v20 M100 84 v40 M108 76 v56 M116 88 v32 M124 98 v12"/>
    <rect class="p desk" x="144" y="70" width="108" height="68" rx="14"/>
    <text class="tb" x="198" y="100" text-anchor="middle">Kriya</text>
    <text class="tbs" x="198" y="118" text-anchor="middle">command desk</text>
    <path class="ln" d="M198 138 V158 M198 158 H140 V170 M198 158 H256 V170 M198 158 H178 V170 M198 158 H218 V170"/>
    ${agent(140, 182, 11)}${agent(178, 182, 11)}${agent(218, 182, 11)}${agent(256, 182, 11)}
    <path class="ln dash" d="M252 96 C276 96 276 80 300 80"/>
    <circle class="a" cx="252" cy="70" r="5"/>`,
    '0 0 480 200',
  ));
}
