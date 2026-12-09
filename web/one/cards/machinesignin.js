// EN3: Inline headless engine sign-in for a joined machine's engine/harness row (Claude Code, Codex, Antigravity).
// Kriya Host runs the engine's own login flow on that machine; this box shows the URL, copy buttons, a scannable QR
// code for phones, and (for Claude / Antigravity) the code input, then polls until the machine's probe reports signed
// in. Credentials stay in the engine's own config on that machine; Kriya never sees or stores tokens.
import { button, chip } from '../../kit/kit.js';
import { patch } from '../../kit/live.js';
import { api } from '../core.js';
import { busy, copyBtn, h, msg, say } from '../ui.js';

export const SIGNIN_ENGINES = ['claude', 'codex', 'agy'];
export const canHostSignIn = (id) => SIGNIN_ENGINES.includes(id);

const qrLib = () => import('/ui/qrcode.mjs').then((m) => m.default);

/** A QR code as SVG: dark modules on white (scanners need high contrast in both light and dark themes). */
function qrSvg(qrcode, text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => Object.entries(attrs).reduce((e, [k, v]) => (e.setAttribute(k, v), e), document.createElementNS(NS, tag));
  const svg = el('svg', { viewBox: `0 0 ${n + 8} ${n + 8}`, width: '100%', height: '100%', 'shape-rendering': 'crispEdges', 'aria-hidden': 'true' });
  svg.append(el('rect', { width: n + 8, height: n + 8, fill: '#fff' }), el('path', { d, fill: '#000' }));
  return svg;
}

const META = {
  claude: { site: 'claude.ai', who: 'Anthropic', openLabel: 'Open claude.ai sign-in', codeHint: 'Paste the code claude.ai shows at the end:' },
  agy: { site: 'Google', who: 'Google', openLabel: 'Open Google sign-in', codeHint: 'Paste the authorization code Google shows at the end:' },
  codex: { site: 'OpenAI', who: 'ChatGPT', openLabel: 'Open OpenAI sign-in', codeHint: '' },
};

// Active inline sign-in controllers keyed by `${machineId}:${engineId}` so 5 s machine polls preserve open state & focus.
const active = new Map();

export function isSigninOpen(machineId, engineId) {
  return active.has(`${machineId}:${engineId}`);
}

export function closeMachineSignins(machineId) {
  for (const [k, ctrl] of [...active.entries()]) {
    if (!machineId || k.startsWith(`${machineId}:`)) {
      ctrl.destroy();
      active.delete(k);
    }
  }
}

/** Open and start (or resume) a machine engine's inline sign-in box; returns its controller. */
export function openMachineSignin(mc, engine, ctx, { method } = {}) {
  const key = `${mc.id}:${engine.id}`;
  let ctrl = active.get(key);
  if (!ctrl) {
    ctrl = createController(mc, engine, ctx, () => active.delete(key));
    active.set(key, ctrl);
  } else {
    ctrl.updateCtx(mc, engine, ctx);
  }
  void ctrl.start(method);
  return ctrl;
}

/** Return the inline sign-in element for `${mc.id}:${engine.id}` when one is open, else null. */
export function signinPanelEl(mc, engine, ctx) {
  const ctrl = active.get(`${mc.id}:${engine.id}`);
  if (!ctrl) return null;
  ctrl.updateCtx(mc, engine, ctx);
  if (engine.signedIn === true && ctrl.flow?.status !== 'signed-in') {
    ctrl.markSignedIn();
  }
  return ctrl.el;
}

function createController(mcInit, engineInit, ctxInit, onClose) {
  let mc = mcInit;
  let engine = engineInit;
  let ctx = ctxInit;
  const $box = h('div', {
    class: 'mc-signin-box',
    'data-key': `mc-signin-${mc.id}-${engine.id}`,
    'data-machine-signin': engine.id,
  });
  const $m = msg();
  let flow = { engine: engine.id, status: 'starting', url: null, code: null, signedIn: false, error: null, screen: '' };
  let shownSig = '';
  let qrFor = '';
  let $qrEl = null;
  let timer = null;
  let destroyed = false;
  let seq = 0;

  const base = () => `/api/one/machines/${mc.id}/signin/${engine.id}`;

  const stopTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const schedulePoll = () => {
    stopTimer();
    if (destroyed) return;
    if (!['starting', 'waiting-user', 'checking'].includes(flow.status)) return;
    const ms = flow.status === 'waiting-user' ? 2500 : 1200;
    timer = setTimeout(() => void poll(), ms);
  };

  const finishClose = () => {
    stopTimer();
    destroyed = true;
    onClose();
    void ctx.refresh?.();
  };

  const renderQr = (url) => {
    if (url !== qrFor || !$qrEl) {
      qrFor = url;
      $qrEl = h('div', { class: 'qr mc-signin-qr', role: 'img', 'aria-label': `QR code for ${engine.label} sign-in`, 'data-signin-qr': engine.id });
      qrLib()
        .then((q) => $qrEl.replaceChildren(qrSvg(q, url)))
        .catch(() => $qrEl.replaceChildren(h('span', { class: 'muted small' }, 'QR unavailable — use the link.')));
    }
    return $qrEl;
  };

  const draw = () => {
    const sig = JSON.stringify([flow.status, flow.url, flow.code, flow.signedIn, flow.error, flow.expiresAt, mc.online]);
    if (sig === shownSig) return;
    shownSig = sig;
    const meta = META[engine.id] ?? META.claude;
    const parts = [];

    if (flow.signedIn || flow.status === 'signed-in') {
      parts.push(
        h('div', { class: 'mc-signin-head' }, chip('Signed in', 'ok', { dot: true }), h('span', { class: 'small' }, `${engine.label} is signed in on ${mc.label}.`)),
        h('div', { class: 'row' }, button({ label: 'Done', size: 'sm', attrs: { name: 'signin-done' }, onClick: finishClose })),
      );
    } else if (flow.status === 'starting' || flow.status === 'checking') {
      parts.push(
        h('div', { class: 'mc-signin-head' }, chip(flow.status === 'checking' ? 'Checking' : 'Starting', 'info', { dot: true }), h('span', { class: 'small muted' }, flow.status === 'checking' ? `Finishing ${engine.label} sign-in on ${mc.label}…` : `Starting ${engine.label} sign-in on ${mc.label}…`)),
        h('div', { class: 'row' }, button({ label: 'Cancel', size: 'sm', variant: 'quiet', attrs: { name: 'signin-cancel' }, onClick: (ev) => busy(ev.currentTarget, cancel) })),
      );
    } else if (flow.status === 'waiting-code' && flow.url) {
      const $submit = h('button', { type: 'button', class: 'primary', name: 'signin-submit', onclick: () => void busy($submit, () => submitCode($code.value)) }, 'Finish sign-in');
      const $code = h('input', {
        type: 'text',
        name: `signin-code-${engine.id}`,
        'data-transient': '',
        autocomplete: 'off',
        placeholder: 'Paste the code here',
        'aria-label': `Sign-in code for ${engine.label}`,
        onkeydown: (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            void busy($submit, () => submitCode($code.value));
          }
        },
      });
      const $qr = renderQr(flow.url);
      parts.push(
        h('div', { class: 'mc-signin-head' }, h('b', { class: 'small' }, `Sign in to ${engine.label} on ${mc.label}`), chip('Waiting for code', 'info', { dot: true })),
        h(
          'div',
          { class: 'mc-signin-grid' },
          $qr,
          h(
            'div',
            { class: 'mc-signin-steps' },
            h('p', { class: 'small' }, `1. Open this link in any browser (or scan the QR code on your phone) and sign in with your ${meta.who} account:`),
            h(
              'div',
              { class: 'row' },
              h('a', { href: flow.url, target: '_blank', rel: 'noopener noreferrer', class: 'mc-signin-open' }, h('button', { type: 'button', class: 'primary' }, meta.openLabel)),
              copyBtn(flow.url, 'Copy link'),
            ),
            h('div', { class: 'url mc-signin-url', 'data-signin-url': engine.id, title: 'Sign-in URL' }, flow.url),
            h('p', { class: 'small' }, `2. ${meta.codeHint}`),
            h('div', { class: 'mc-signin-form' }, $code, $submit),
          ),
        ),
        flow.error ? h('p', { class: 'msg err' }, flow.error) : null,
        h(
          'div',
          { class: 'row mc-signin-foot' },
          button({ label: 'Cancel', size: 'sm', variant: 'quiet', attrs: { name: 'signin-cancel' }, onClick: (ev) => busy(ev.currentTarget, cancel) }),
          engine.id === 'claude' ? button({ label: 'Use Anthropic Console instead', size: 'sm', variant: 'quiet', attrs: { name: 'signin-console' }, onClick: (ev) => busy(ev.currentTarget, () => restart('console')) }) : null,
          h('span', { class: 'muted small' }, `Credentials stay in ${engine.label}’s own config on ${mc.label}; Kriya never sees or stores tokens.`),
        ),
      );
    } else if (flow.status === 'waiting-user' && flow.url && flow.code) {
      const $qr = renderQr(flow.url);
      parts.push(
        h('div', { class: 'mc-signin-head' }, h('b', { class: 'small' }, `Sign in to ${engine.label} on ${mc.label}`), chip('Waiting for browser', 'info', { dot: true })),
        h(
          'div',
          { class: 'mc-signin-grid' },
          $qr,
          h(
            'div',
            { class: 'mc-signin-steps' },
            h('p', { class: 'small' }, '1. Open OpenAI’s sign-in page in any browser (or scan the QR code on your phone):'),
            h(
              'div',
              { class: 'row' },
              h('a', { href: flow.url, target: '_blank', rel: 'noopener noreferrer', class: 'mc-signin-open' }, h('button', { type: 'button', class: 'primary' }, meta.openLabel)),
              copyBtn(flow.url, 'Copy link'),
            ),
            h('div', { class: 'url mc-signin-url', 'data-signin-url': engine.id, title: 'Sign-in URL' }, flow.url),
            h('p', { class: 'small' }, '2. Enter this one-time code there:'),
            h('div', { class: 'row', style: 'align-items:center' }, h('div', { class: 'devcode', 'data-signin-code': engine.id, 'aria-label': 'One-time code' }, flow.code), copyBtn(flow.code, 'Copy code')),
            h('p', { class: 'muted small' }, 'This page detects sign-in automatically once you finish in your browser. The code expires in about 15 minutes.'),
          ),
        ),
        h(
          'div',
          { class: 'row mc-signin-foot' },
          button({ label: 'Cancel', size: 'sm', variant: 'quiet', attrs: { name: 'signin-cancel' }, onClick: (ev) => busy(ev.currentTarget, cancel) }),
          h('span', { class: 'muted small' }, `Credentials stay in ${engine.label}’s own config on ${mc.label}; Kriya never sees or stores tokens.`),
        ),
      );
    } else {
      const msgText =
        flow.status === 'timed-out'
          ? flow.error || `${engine.label} sign-in timed out.`
          : flow.error || `${engine.label} sign-in ended without signing in.`;
      parts.push(
        h('p', { class: 'msg err' }, msgText),
        flow.screen ? h('div', { class: 'url small' }, flow.screen.split('\n').slice(-5).join('\n')) : null,
        h(
          'div',
          { class: 'row' },
          button({ label: 'Try again', size: 'sm', variant: 'primary', attrs: { name: 'signin-retry' }, onClick: (ev) => busy(ev.currentTarget, () => start()) }),
          button({ label: 'Close', size: 'sm', variant: 'quiet', attrs: { name: 'signin-close' }, onClick: finishClose }),
        ),
      );
    }
    parts.push($m);
    patch($box, parts);
    schedulePoll();
  };

  const start = async (method) => {
    seq++;
    say($m, '');
    flow = { engine: engine.id, status: 'starting', url: null, code: null, signedIn: false, error: null, screen: '' };
    shownSig = '';
    draw();
    try {
      const r = await api(`${base()}/start`, method ? { method } : {});
      if (destroyed) return;
      flow = r;
      if (r.signedIn) {
        ctx.tell?.(`Signed in to ${engine.label} on ${mc.label}.`, 'ok');
        await ctx.refresh?.();
      }
      draw();
    } catch (err) {
      if (destroyed) return;
      // If a sign-in was already running on the machine, fetch its current status instead of dead-ending.
      if (/already running/i.test(err.message)) {
        await poll();
        return;
      }
      flow = { engine: engine.id, status: 'finished', url: null, code: null, signedIn: false, error: err.message, screen: '' };
      draw();
    }
  };

  const restart = async (method) => {
    try {
      await api(`${base()}/cancel`, {});
    } catch {}
    await start(method);
  };

  const submitCode = async (rawCode) => {
    const code = String(rawCode ?? '').trim();
    if (!code) {
      say($m, 'Paste the code shown after signing in.', 'err');
      return;
    }
    seq++;
    say($m, `Checking code with ${engine.label}…`);
    try {
      const r = await api(`${base()}/code`, { code });
      if (destroyed) return;
      flow = r;
      if (r.signedIn) {
        say($m, '');
        ctx.tell?.(`Signed in to ${engine.label} on ${mc.label}.`, 'ok');
        await ctx.refresh?.();
      } else {
        say($m, r.error || 'Not signed in yet: check the code or try again.', 'err');
      }
      draw();
    } catch (err) {
      if (destroyed) return;
      say($m, err.message, 'err');
    }
  };

  const cancel = async () => {
    seq++;
    stopTimer();
    try {
      await api(`${base()}/cancel`, {});
    } catch {}
    ctx.tell?.(`${engine.label} sign-in cancelled.`, 'ok');
    finishClose();
  };

  const poll = async () => {
    const mine = seq;
    try {
      const r = await api(base());
      if (destroyed || mine !== seq) return;
      flow = r;
      if (r.signedIn) {
        ctx.tell?.(`Signed in to ${engine.label} on ${mc.label}.`, 'ok');
        await ctx.refresh?.();
      }
      draw();
    } catch {
      schedulePoll();
    }
  };

  draw();

  return {
    el: $box,
    get flow() {
      return flow;
    },
    start,
    markSignedIn() {
      flow = { ...flow, status: 'signed-in', signedIn: true, error: null };
      draw();
    },
    updateCtx(nextMc, nextEng, nextCtx) {
      mc = nextMc;
      engine = nextEng;
      ctx = nextCtx;
    },
    destroy() {
      destroyed = true;
      stopTimer();
    },
  };
}
