// Kriya One → setup step 3, "Choose your agent engine" (server/one.ts, server/enginelogin.ts). Its parts (an engine's
// sign-in, Antigravity's models and usage, a Local model typed in) are also those of Settings → Assistant → Engines
// (cards/engines.js, 0.4.7: the one card that has the engines, the assistant's default among them and the workers').
import { chip, confirm } from '../../kit/kit.js';
import { getDownload, liveDownloadSlot } from '../../downloads.js';
import { api, panelCall } from '../core.js';
import { patch } from '../../kit/live.js';
import { reload, S } from '../state.js';
import { authLink, busy, every, h, live, msg, openAuthUrl, say } from '../ui.js';

// The engine: which agent the assistant runs on (Claude Code, Codex or Antigravity), its model and effort, and each
// engine's own sign-in inside the container (server/enginelogin.ts). The choice applies at the next start: first run
// finishes onto it; in the settings, Use this engine restarts Kriya One.
export const ENGINE_TEXT = {
  claude: { who: 'Anthropic', what: 'Your Claude account (Pro or Max), or an Anthropic Console account.' },
  codex: { who: 'OpenAI', what: 'Your ChatGPT account (Plus, Pro, Business), or an OpenAI API key.' },
  agy: { who: 'Google', what: 'Your Google account, with Google’s Antigravity CLI.' },
  local: { who: 'your machines', what: 'A model on this machine or your network (Ollama, llama.cpp, vLLM), through Claude Code. No sign-in.' },
};

/**
 * An engine's sign-in, made once per engine and card: it keeps its own state (a link waiting for its code, Codex's
 * device code) while another engine is looked at, and draws each answer in place (patch: the code being typed, the
 * focus and the open "Or an OpenAI API key" stay). The card polls it (poll / pace) while a sign-in is going on.
 * SET2 `plain`: the business words of Express (the engine's own program is "getting ready", never named); the other
 * ways to sign in (Anthropic Console, an OpenAI API key) are rows Express hides (data-adv).
 * → { el, pace(), poll(), check() }
 */
export function signInBox(e, onChange, { plain = false } = {}) {
  // data-key: the card's patch() never takes this box for another element.
  const $box = h('div', { class: 'signin', 'data-engine': e.id, 'data-key': `signin-${e.id}` });
  const $m = msg();
  const base = `/api/one/engine/${e.id}`;
  const $dlSlot = liveDownloadSlot({
    id: `engine:${e.id}`,
    call: panelCall,
    onRetry: () => act('install', {}, 'Trying again…'),
    onDone: () => void ask().catch(() => {}),
    compact: true,
    dataKey: `dl-engine-${e.id}`,
  });
  let state = { status: 'idle', signedIn: e.signedIn === true, ...(e.cli ? { cli: e.cli } : {}), ...(e.signedIn === true && e.note ? { note: e.note } : {}) };
  let shown = ''; // the answer as drawn (JSON)
  let synced = ''; // the last list note sync() asked for
  let seq = 0; // an action since a poll was sent: that poll's answer is old
  // A button of the box: busy while its action runs, and the result shows at it.
  const btn = (what, label, { body = {}, note = '', cls = null, act: name = what } = {}) => h('button', { type: 'button', class: cls, 'data-act': `signin-${name}`, onclick: (ev) => busy(ev.currentTarget, () => act(what, body, note)) }, label);
  const draw = (v) => {
    state = v;
    const json = JSON.stringify(v);
    if (json === shown) return;
    shown = json;
    const parts = [];
    // Kriya One 0.4.8-rc.3: the engine's CLI, when it isn't here yet (Claude Code and the Antigravity CLI are not part
    // of the image; server/engineinstall.ts installs them on first use). No sign-in until it is.
    const c = v.cli;
    const cliReady = !c || c.state === 'installed' || c.state === 'outdated';
    parts.push($dlSlot);
    if (c && c.state !== 'installed') {
      const liveDl = getDownload(`engine:${e.id}`);
      if (!liveDl || liveDl.state === 'done' || c.state === 'outdated') parts.push(cliBox(c));
    }
    // NAT-AGY-VER1: what the last update did when it was not plain (a new version rolled back, a copy restored).
    if (c?.note && !plain) parts.push(h('p', { class: 'note small', 'data-cli-note': e.id }, c.note));
    if (!cliReady) {
      if (v.signedIn) parts.push(h('p', { class: 'muted small' }, `Your ${e.label} sign-in is kept: it works again once ${c.label} is installed.`));
    } else if (v.signedIn) {
      // NAT-AGY3: Sign out at the top of the box; a sign-out that left a sign-in behind offers Force sign out.
      // NAT-WIN5: Antigravity's last guarded test reply (after "Use the Antigravity sign-in on this PC", or asked here).
      const ck = e.id === 'agy' ? v.checked : null;
      parts.push(
        h('p', {}, chip('Signed in', 'ok', { dot: true }), ck?.ok ? ' · checked with a test reply' : v.note ? '' : ` ${e.label} is ready.`),
        // NAT-PLAN1: signed in, yet the plan has no Claude Code / no access to the model: what to do.
        v.note ? h('p', { class: 'note small', 'data-signin-note': e.id, 'data-signin-plan': e.id === 'claude' ? '' : null }, v.note) : null,
        ck ? h('p', { class: `small ${ck.ok ? 'muted' : 'msg err'}`, 'data-signin-checked': ck.ok ? 'ok' : 'failed' }, ck.ok ? `${e.label} answered a short test message${ck.model ? ` on ${ck.model}` : ''} in ${(ck.ms / 1000).toFixed(1)} s, run the way the assistant runs it.` : `The test message got no proper answer${ck.said ? ` (${e.label} said: ${ck.said})` : ''}. Try again, or sign out and sign in again.`) : null,
        h('div', { class: 'row signin-acts' }, btn('logout', `Sign out of ${e.label}`, { note: 'Signing out…' }), e.id === 'agy' ? btn('test', 'Check with a test reply', { note: 'Sending a short test message…' }) : null, v.forceable ? forceBtn(v) : null),
      );
    } else if (v.status === 'waiting-code') {
      const $code = h('input', { name: `${e.id}-code`, 'data-transient': '', autocomplete: 'off', placeholder: 'Paste the code here', 'aria-label': `Code for ${e.label}` });
      const $send = h('button', { class: 'primary', type: 'submit' }, 'Finish sign-in');
      const site = e.id === 'agy' ? 'Google' : 'claude.ai';
      parts.push(
        h('p', {}, `1. Open the sign-in page and sign in with your ${ENGINE_TEXT[e.id].who} account:`),
        h('div', { class: 'row' }, authLink(v.url, h('button', { type: 'button', class: 'primary' }, `Open the ${site} sign-in`))),
        h('div', { class: 'url', title: 'The sign-in address' }, v.url),
        h('p', {}, `2. ${site} shows a code at the end. Paste it here:`),
        h('form', { class: 'row', onsubmit: (ev) => (ev.preventDefault(), busy($send, () => act('code', { code: $code.value }, 'Checking the code…'))) }, h('div', { style: 'flex:1;min-width:200px' }, $code), $send),
        h('div', { class: 'row' }, btn('cancel', 'Cancel', { cls: 'link' }), e.id === 'agy' ? btn('start', 'New link', { cls: 'link', note: 'A new link…', act: 'new-link' }) : null),
      );
    } else if (v.status === 'waiting-user') {
      // Codex's device code: the user enters the code at OpenAI; Codex finishes by itself, the page keeps asking.
      parts.push(
        h('p', {}, '1. Open OpenAI’s sign-in page and sign in with your ChatGPT account:'),
        h('div', { class: 'row' }, authLink(v.url, h('button', { type: 'button', class: 'primary' }, 'Open the OpenAI sign-in'))),
        h('div', { class: 'url', title: 'The sign-in address' }, v.url),
        h('p', {}, '2. Enter this one-time code there:'),
        h('p', { class: 'devcode', 'aria-label': 'One-time code' }, v.code),
        h('p', { class: 'muted small' }, 'This page sees the sign-in finish by itself. The code is good for about 15 minutes.'),
        h('div', { class: 'row' }, btn('cancel', 'Cancel', { cls: 'link' })),
      );
    } else if (v.status === 'starting' || v.status === 'checking') {
      parts.push(h('p', { class: 'muted' }, v.status === 'checking' ? `Checking with ${e.label}…` : `Starting ${e.label}’s sign-in…`));
    } else {
      // NAT-AGY2: not signed in for Kriya, though the CLI has a sign-in it can't use (the macOS Keychain): say why.
      if (v.note) parts.push(h('p', { class: 'note small', 'data-signin-note': e.id }, v.note));
      // NAT-AGY5: signed out for Kriya, a sign-in left in the OS store (a terminal's): Force sign out, asked first.
      if (v.forceable) parts.push(h('div', { class: 'row signin-acts' }, forceBtn(v)));
      if (v.status === 'finished') parts.push(h('p', { class: 'msg err' }, 'The sign-in ended without signing in.'), h('div', { class: 'url', 'data-adv': '' }, (v.screen || '').split('\n').slice(-6).join('\n')));
      if (e.id === 'claude') {
        const $console = btn('start', 'Anthropic Console', { body: { method: 'console' }, act: 'start-console' });
        $console.setAttribute('data-adv', '');
        parts.push(h('div', { class: 'row' }, btn('start', plain ? 'Sign in with Claude' : 'Sign in with Claude.ai', { cls: 'primary', body: { method: 'claudeai' }, act: 'start-claudeai' }), $console));
      }
      // NAT-WIN5: agy is signed in on this PC (Windows Credential Manager): use that sign-in, checked the guarded way.
      // NAT-AGY-MAC1: on a Mac too (its Keychain; macOS may ask to allow it): "… on this Mac".
      const where = v.importWhere || 'PC';
      if (e.id === 'agy') parts.push(h('div', { class: 'row' }, v.importable ? btn('import', `Use the Antigravity sign-in on this ${where}`, { cls: 'primary', note: `Checking the sign-in on this ${where}…` }) : null, btn('start', 'Sign in with Google', { cls: v.importable ? null : 'primary' })));
      if (e.id === 'codex') {
        const $key = h('input', { type: 'password', name: 'codex-key', 'data-transient': '', autocomplete: 'off', placeholder: 'sk-…', 'aria-label': 'OpenAI API key' });
        const $use = h('button', { type: 'submit' }, 'Use this key');
        parts.push(
          h('div', { class: 'row' }, btn('start', 'Sign in with ChatGPT', { cls: 'primary' })),
          h('details', { 'data-adv': '' }, h('summary', { class: 'small' }, 'Or an OpenAI API key'), h('form', { class: 'row', onsubmit: (ev) => (ev.preventDefault(), busy($use, () => act('key', { key: $key.value }, 'Checking the key…'))) }, h('div', { style: 'flex:1;min-width:200px' }, $key), $use), h('p', { class: 'muted small' }, 'Codex keeps it in its own store on this computer; it is never shown again.')),
        );
      }
    }
    parts.push($m);
    patch($box, parts);
  };
  /**
   * Force sign out (NAT-AGY3): after a plain sign-out left a saved sign-in, asked for once more, confirmed first.
   * NAT-AGY5: when what is left is in the OS store (v.forceStore: Windows Credential Manager, the macOS Keychain…),
   * the confirm names it: Kriya removes only that engine's own entry there, and a terminal is signed out too.
   */
  function forceBtn(v) {
    const store = v.forceStore && v.forceStore !== 'file' ? v.forceStore : null;
    const where = store ? `its own entry in ${store}, the sign-in it keeps for use in a terminal. ${e.label} in a terminal on this computer is signed out too` : `its sign-in file${e.id === 'agy' ? ' in ~/.gemini/antigravity-cli' : ''}`;
    return h('button', { type: 'button', class: 'k-btn k-btn--danger', 'data-act': 'signin-force-logout', 'data-store': store ?? 'file', onclick: async (ev) => {
      const b = ev.currentTarget;
      const ok = await confirm({ title: `Force sign out of ${e.label}?`, message: `Kriya removes ${e.label}’s saved sign-in from this computer (${where}). The assistant and its workers can’t use ${e.label} until you sign in again.`, ok: 'Force sign out', danger: true });
      if (ok) busy(b, () => act('force-logout', {}, 'Signing out…'));
    } }, 'Force sign out');
  }
  /** The CLI being installed (progress), offline or failed (Retry), or older than the pinned one (Update). */
  function cliBox(c) {
    if (plain) {
      const ready = c.state === 'installing' || c.state === 'missing';
      if (c.state === 'outdated') return null;
      return ready
        ? h('div', { class: 'cli-install', 'data-cli': 'installing', role: 'status' }, h('p', {}, chip('Getting ready', 'info', { dot: true }), ` Getting ${e.label} ready on this computer. This takes a minute or two, the first time only.`))
        : h('div', { class: 'cli-install', 'data-cli': c.state }, h('p', { class: 'msg err' }, `${e.label} couldn’t be set up on this computer.`), h('div', { class: 'row' }, btn('install', 'Try again', { cls: 'primary', note: 'Trying again…', act: 'cli-retry' })));
    }
    const why = `it is ${String(c.licence || '').split(' (')[0].split(':')[0]}`;
    if (c.state === 'installing' || c.state === 'missing')
      return h(
        'div',
        { class: 'cli-install', 'data-cli': 'installing', role: 'status' },
        h('p', {}, chip('Installing', 'info', { dot: true }), ` ${c.label} ${c.want} is being installed in this Kriya One. It isn’t bundled with Kriya One (${why}), so it is downloaded the first time it’s needed. This takes a minute or two.`),
        h('p', { class: 'muted small', 'data-cli-progress': '' }, c.progress || 'Starting…'),
      );
    if (c.state === 'outdated')
      return h(
        'div',
        { class: 'cli-install', 'data-cli': 'outdated' },
        // NAT-AGY-VER1: below the floor Kriya runs; the update takes the vendor's latest (checked, rolled back if it fails).
        h('p', { class: 'muted small' }, `${c.label} ${c.version} is installed here; Kriya needs ${c.floor || c.want} or newer.`),
        h('div', { class: 'row' }, btn('install', c.latest ? `Update to ${c.latest}` : 'Update to the latest', { note: `Updating ${c.label}…`, act: 'cli-update' })),
      );
    return h(
      'div',
      { class: 'cli-install', 'data-cli': c.state },
      h('p', { class: 'msg err' }, c.error || `${c.label} isn’t installed.`),
      h('div', { class: 'row' }, btn('install', c.state === 'offline' ? 'Retry' : `Retry installing ${c.label}`, { cls: 'primary', note: 'Trying again…', act: 'cli-retry' })),
    );
  }
  const act = async (what, body, note = '') => {
    const whereBefore = state.importWhere || 'PC'; // NAT-AGY-MAC1: the import's answer is signed in (no importWhere any more)
    seq++;
    say($m, note);
    if (what === 'start') draw({ status: 'starting', signedIn: false });
    try {
      const r = await api(`${base}/${what}`, body);
      seq++;
      // The box first (the button may be drawn again, or gone), then the result at it.
      draw(r);
      // NAT-WIN5: agy printed its link and opens no browser itself (`agy login --no-browser`): open it from here.
      if (what === 'start' && r.openHere && r.url && r.status === 'waiting-code') openAuthUrl(r.url);
      const failedCheck = what === 'test' && !r.checked?.ok;
      const bad = r.error || (what === 'code' && !r.signedIn) || failedCheck;
      const out = what === 'logout' || what === 'force-logout';
      const text =
        r.error ||
        (what === 'install'
          ? ''
          : what === 'test'
            ? r.checked?.ok ? `${e.label} answered the test message.` : 'The test message got no proper answer.'
            : what === 'code' && !r.signedIn
              ? 'Not signed in yet: check the code, or start again.'
              : out
                ? `Signed out of ${e.label}. Sign in again any time.`
                : r.signedIn
                  ? what === 'import' ? `Signed in to ${e.label} with the sign-in on this ${whereBefore}${r.checked?.ok ? ', and it answered a test message' : ''}.` : `Signed in to ${e.label}.`
                  : what === 'cancel'
                    ? 'Sign-in cancelled.'
                    : '');
      say($m, text, bad ? 'err' : text ? 'ok' : '');
      if (out || (r.signedIn && what !== 'install' && what !== 'test')) onChange?.(r);
    } catch (err) {
      say($m, err.message, 'err');
      api(base).then(draw).catch(() => {});
    }
  };
  // Is a sign-in going on that can finish by itself (Codex device code, Claude localhost callback), or on its way?
  const waiting = () => ['installing', 'missing'].includes(state.cli?.state) || (!state.signedIn && (['waiting-user', 'starting', 'checking'].includes(state.status) || (e.id === 'claude' && state.status === 'waiting-code')));
  /** The state again from the server, drawn unless an action ran meanwhile. */
  const ask = async () => {
    const mine = seq;
    const v = await api(base);
    if (mine !== seq) return;
    const was = state.signedIn;
    const installing = ['installing', 'missing'].includes(state.cli?.state);
    draw(v);
    if (installing && v.cli?.state === 'installed') (say($m, plain ? `${e.label} is ready.` : `${v.cli.label} ${v.cli.version ?? ''} is installed.`, 'ok'), onChange?.(v));
    // Signed in by itself (the device code was entered at OpenAI): the card and the state hear it.
    if (v.signedIn && !was) (say($m, `Signed in to ${e.label}.`, 'ok'), onChange?.(v));
  };
  draw(state);
  // NAT-PLAN1 / NAT-AGY-VER1: a signed-in engine with a note (the plan has no Claude Code; an update rolled back) asks too.
  if (e.signedIn !== true || e.note || e.cli?.note || (e.cli && e.cli.state !== 'installed')) ask().catch(() => {});
  return {
    el: $box,
    pace: () => (state.status === 'waiting-user' ? 2500 : waiting() ? 1000 : 1500),
    poll: () => (waiting() ? ask() : null),
    /** Shown again after another engine was looked at: is it still so? */
    check: () => (state.signedIn ? null : ask().catch(() => {})),
    /** NAT-AGY3: the header's Sign in / Sign out run here (the result shows in this box). */
    run: (what) => act(what, {}, what === 'logout' ? 'Signing out…' : ''),
    signedIn: () => state.signedIn === true,
    /** NAT-PLAN1 / NAT-AGY-VER1: the engines list has a note this box doesn't show yet: ask (once per new note). */
    sync: (x) => {
      const n = x?.note || x?.cli?.note || '';
      if (n && n !== synced && n !== state.note && n !== state.cli?.note) (synced = n), ask().catch(() => {});
    },
  };
}

// Antigravity's models come from agy itself (`agy models` with its sign-in) and so does its quota (agy's /usage):
// GET /api/one/engine/agy/models, ?refresh=1 to ask agy again now. The list keeps "default" first and the chosen model.
const pct = (x) => `${(Math.floor(x * 1000) / 10).toFixed(1)}%`;
function resetText(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (!(ms > 0)) return 'Refreshing now';
  const m = Math.round(ms / 60000);
  const d = Math.floor(m / 1440);
  const hh = Math.floor((m % 1440) / 60);
  const span = d ? `${d}d ${hh}h` : hh ? `${hh}h ${m % 60}m` : `${m % 60}m`;
  return `Resets in ${span} (${new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })})`;
}
function usageView(v) {
  if (!v.usage) return h('p', { class: 'muted small', 'data-usage': 'none' }, v.usageWhy || 'usage not available from Antigravity');
  return h(
    'div',
    { class: 'quota', 'data-usage': 'ok' },
    v.usage.groups.map((g) =>
      h(
        'div',
        { class: 'qgroup', 'data-key': g.name },
        h('b', {}, g.name),
        g.models.length ? h('span', { class: 'muted small' }, g.models.join(', ')) : null,
        g.buckets.map((b) =>
          h(
            'div',
            { class: 'qbucket', 'data-bucket': b.id || b.name, 'data-key': b.id || b.name },
            h('div', { class: 'row small' }, h('span', {}, b.name), h('span', { class: 'sp' }), h('b', {}, b.remaining === null ? '?' : pct(b.remaining))),
            h('div', { class: `qbar${b.remaining !== null && b.remaining < 0.2 ? ' low' : ''}`, role: 'meter', 'aria-label': `${g.name}: ${b.name}`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round((b.remaining ?? 0) * 100)) }, h('i', { style: `width:${Math.round((b.remaining ?? 0) * 1000) / 10}%` })),
            h('span', { class: 'muted small' }, b.resetsAt ? resetText(b.resetsAt) : 'Quota available'),
          ),
        ),
      ),
    ),
    v.usageAt ? h('span', { class: 'muted small' }, `As of ${new Date(v.usageAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, from Antigravity’s /usage.`) : null,
  );
}
/**
 * Antigravity's models and usage, made once per card. attach(e, $model): the Model box to fill (the card makes a new
 * one when the choice changes); the last answer fills it at once, and the usage is patched in place.
 */
export function agyModelsBox($m) {
  const $usage = h('div', { class: 'small' }, h('p', { class: 'muted small' }, 'Asking Antigravity for its models and usage…'));
  const $note = h('span', { class: 'muted small', 'data-models': 'note' });
  const $refresh = h('button', { type: 'button', class: 'small-btn', 'data-action': 'agy-refresh' }, 'Refresh');
  let target = null; // { e, $model }
  let last = null; // the last answer
  let usage = ''; // the usage as drawn (JSON)
  let asking = null;
  const filled = new WeakMap(); // a Model box → the list it holds (JSON)
  const noteOf = (v) => {
    const n = v.models.filter((m) => m.id).length;
    return v.signedIn === false ? 'Sign in to Antigravity to list its models.' : v.signedIn === null ? 'Antigravity did not answer: its default is used.' : `${n} model${n === 1 ? '' : 's'} from Antigravity.`;
  };
  const fillModels = () => {
    if (!last || !target) return;
    const { e, $model } = target;
    e.models = last.models;
    const list = JSON.stringify(last.models);
    if (filled.get($model) === list) return;
    filled.set($model, list);
    const keep = $model.value;
    $model.replaceChildren(...last.models.map((m) => h('option', { value: m.id, selected: m.id === keep }, m.label)));
    if (!last.models.some((m) => m.id === keep)) $model.value = '';
  };
  const fill = (v) => {
    last = v;
    fillModels();
    if ($note.textContent !== noteOf(v)) $note.textContent = noteOf(v);
    const u = JSON.stringify([v.usage, v.usageWhy, v.usageAt]);
    if (u !== usage) ((usage = u), patch($usage, [usageView(v)]));
    return v;
  };
  const load = (refresh) => (asking ??= api(`/api/one/engine/agy/models${refresh ? '?refresh=1' : ''}`).then(fill).finally(() => (asking = null)));
  const quiet = () => load(false).catch((err) => ($note.textContent = err.message));
  $refresh.addEventListener('click', () =>
    busy($refresh, async () => {
      say($m, 'Asking Antigravity…');
      try {
        await asking?.catch(() => {});
        const v = await load(true);
        say($m, noteOf(v), v.signedIn === true ? 'ok' : 'warn');
      } catch (err) {
        say($m, err.message, 'err');
      }
    }),
  );
  quiet();
  return {
    el: h('div', { class: 'agy-models', 'data-engine-models': 'agy', 'data-key': 'agy-models' }, h('div', { class: 'row' }, $refresh, $note), h('h3', {}, 'Usage limits'), $usage),
    attach: (e, $model) => {
      const again = !!target;
      target = { e, $model };
      fillModels();
      // Shown again (another engine was looked at, or the choice was saved): what the server knows now.
      if (again && !asking) quiet();
    },
  };
}

// A Local model typed right here (first run or Settings): its address, the API it speaks, the model (from its
// /v1/models when it lists them), an optional key. Test makes a real request (POST /api/one/engine/local/test); Test
// and use saves it in Models & services (the same registry entry Settings shows) and puts the engine on it. No sign-in.
const localForm = { url: '', protocol: 'anthropic', model: '', token: '' };
export function localModelBox(E, { first, effort, onSaved, key }) {
  const e = E.list.find((x) => x.id === 'local');
  if (E.preset && !localForm.url) Object.assign(localForm, { url: E.preset.url, model: E.preset.model || '' });
  const $m = msg();
  const $result = h('div', { class: 'result', 'data-local-result': '' });
  const $url = h('input', { name: 'local-url', value: localForm.url, placeholder: 'http://10.0.0.20:11434', autocomplete: 'off', 'aria-label': 'Base URL', oninput: () => (localForm.url = $url.value) });
  const $proto = h(
    'select',
    { name: 'local-protocol', 'aria-label': 'Protocol', onchange: () => ((localForm.protocol = $proto.value), sync()) },
    h('option', { value: 'anthropic', selected: localForm.protocol === 'anthropic' }, 'Anthropic-compatible (POST /v1/messages)'),
    h('option', { value: 'openai', selected: localForm.protocol === 'openai' }, 'OpenAI-compatible (POST /v1/chat/completions)'),
  );
  const $models = h('datalist', { id: 'local-model-list' });
  const $model = h('input', { name: 'local-model', value: localForm.model, list: 'local-model-list', placeholder: 'e.g. qwen3-coder:30b', autocomplete: 'off', 'aria-label': 'Model name', oninput: () => (localForm.model = $model.value) });
  const saved = (e?.services ?? []).find((x) => x.url === localForm.url);
  const $token = h('input', { type: 'password', name: 'local-token', value: localForm.token, autocomplete: 'off', placeholder: saved?.hasToken ? 'saved (leave empty to keep it)' : 'none', 'aria-label': 'API key', oninput: () => (localForm.token = $token.value) });
  const $fetch = h('button', { type: 'button', 'data-act': 'local-fetch' }, 'Fetch models');
  const $test = h('button', { type: 'button', 'data-act': 'local-test' }, 'Test');
  const $use = h('button', { type: 'button', class: 'primary', 'data-act': 'local-use' }, first ? 'Test and continue' : 'Test and use it');
  const $anyway = h('button', { type: 'button', 'data-act': 'local-anyway', hidden: true }, 'Save it anyway');
  const $openai = h('p', { class: 'small bad', hidden: true }, E.openaiNote);
  const sync = () => ($openai.hidden = $proto.value !== 'openai');
  const body = (extra = {}) => ({ url: $url.value.trim(), protocol: $proto.value, model: $model.value.trim(), ...($token.value ? { token: $token.value } : {}), effort: effort(), ...extra });
  const line = (ok, text) => h('p', {}, h('span', { class: `pill ${ok ? 'ok' : 'down'}` }, ok ? 'OK' : 'Failed'), ' ', text);
  const show = (r) => {
    const parts = [];
    if (r.probe?.api) parts.push(line(r.probe.api === 'anthropic', r.probe.api === 'anthropic' ? 'It speaks Anthropic’s Messages API.' : 'It speaks only the OpenAI API.'));
    if (r.check?.ok) parts.push(line(true, `A real request answered in ${(r.check.ms / 1000).toFixed(1)} s${r.check.reply ? `: “${r.check.reply}”` : ''}.`));
    else if (r.check?.error) parts.push(line(false, r.check.error));
    if (r.check?.tools) parts.push(line(r.check.tools.ok, r.check.tools.ok ? 'Tool calling works: it called a tool when asked.' : r.check.tools.note));
    if (r.probe?.context) parts.push(h('p', { class: 'muted' }, `Context: ${Math.round(r.probe.context / 1024)}k tokens.`));
    for (const n of r.notes ?? []) parts.push(h('p', { class: 'muted' }, n));
    $result.replaceChildren(...parts);
    $anyway.hidden = !(r.firewalled && $proto.value === 'anthropic');
    if (r.model && !$model.value) (($model.value = r.model), (localForm.model = r.model));
  };
  $fetch.addEventListener('click', () =>
    busy($fetch, async () => {
      say($m, 'Asking it for its models…');
      try {
        const r = await api('/api/one/engine/local/models', body());
        if (!r.ok) return say($m, r.error, 'err');
        $models.replaceChildren(...r.models.map((x) => h('option', { value: x })));
        if (!$model.value || !r.models.includes($model.value)) (($model.value = r.models[0] ?? ''), (localForm.model = $model.value));
        say($m, `${r.models.length} model${r.models.length === 1 ? '' : 's'} there${r.context ? ` (${Math.round(r.context / 1024)}k context)` : ''}: pick one, or type another name.`, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    }),
  );
  const run = (btn, save, anyway = false) =>
    busy(btn, async () => {
      say($m, save ? 'Testing it with a real request, then saving…' : 'Testing it with a real request (a message, then a tool call)…');
      $result.replaceChildren();
      try {
        const r = await api('/api/one/engine/local/test', body(save ? { save: true, anyway } : {}));
        show(r);
        if (!save) return say($m, r.ok ? `${r.model} works. ${first ? 'Test and continue saves it.' : 'Test and use it saves it.'}` : r.error, r.ok ? 'ok' : 'err');
        // The setup goes on to its next step; in the settings the card says it once it is drawn again (onSaved).
        if (first) say($m, `Saved: ${r.model} at ${r.url} (Models & services).`, 'ok');
        await onSaved(r);
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  $test.addEventListener('click', () => run($test, false));
  $use.addEventListener('click', () => run($use, true));
  $anyway.addEventListener('click', () => run($anyway, true, true));
  sync();
  return h(
    'div',
    { class: 'local-model', 'data-local-model': '', 'data-key': key },
    h('label', {}, 'Base URL ', h('span', { class: 'muted' }, '(Claude Code adds /v1/messages)'), $url),
    h('label', {}, 'Protocol', $proto),
    $openai,
    h('div', { class: 'grid2 align-start' }, h('label', {}, 'Model', $model, $models), h('label', {}, 'API key ', h('span', { class: 'muted' }, '(optional)'), $token)),
    h('div', { class: 'row' }, $fetch, $test, $use, $anyway),
    $result,
    $m,
  );
}

/**
 * The card is live: a repaint of the page never makes it again (a sign-in half done, a model picked and not saved yet
 * stay), it takes the new state in and patches itself. What is made once per card: the heading, the message line, each
 * engine's sign-in box, Antigravity's models box. The controls of the picked engine (the service, the model, the
 * effort, a new local model's form) are one "panel": made again only when what they show changed (another engine
 * picked, the choice saved, new models), each of its elements under a key of its own, so patch() never mixes two
 * panels; the buttons read the panel of the moment.
 */
/** Setup's Engine step (0.4.7: Settings has the Engines card, cards/engines.js). next(): on to the next step. */
export function engineCard(next) {
  const E = S.engine;
  // First run: a Local model when the installer named one (--model-url) or it is chosen already.
  let pick = (E.chosen ?? (E.preset ? { id: 'local' } : E.running)).id;
  // A Local model: one saved in Models & services, or a new address typed here.
  let localNew = !(E.list.find((x) => x.id === 'local')?.services ?? []).length || !!(E.preset && !E.chosen);
  const pickedEngine = () => E.list.find((x) => x.id === pick);
  const isTyped = (e) => e.id === 'local' && (localNew || !(e.services ?? []).length);
  const $card = h('div', { class: 'card' });
  const $m = msg();
  const $head = [
    h('h2', {}, 'Choose your agent engine'),
    h('p', { class: 'muted small' }, 'The agent your assistant runs on. Claude Code, Codex and Antigravity each sign in with their own account on this computer: the sign-in stays in the engine’s own folder and Kriya never sees the password or the token. A Local model needs no sign-in and no cloud account. Workers run on the same engine unless the assistant picks another for a job.'),
  ];
  /** The state read again: this card with it. */
  const fresh = async () => {
    await reload();
    Object.assign(E, S.engine);
  };

  const signs = new Map(); // an engine's id → its sign-in box
  const signOf = (e) => signs.get(e.id) ?? signs.set(e.id, signInBox(e, async () => (await fresh(), draw()))).get(e.id);
  let signShown = '';
  let agy = null;
  let panel = { sig: '' };
  let builds = 0;

  const makePanel = (sig, e, chosen) => {
    const k = ++builds;
    const same = chosen.id === e.id;
    const listed = (id) => (e.models ?? []).some((m) => m.id === id);
    // A Local model: which llm service (Models & services), then one of its models.
    const local = e.id === 'local';
    const typed = isTyped(e);
    const $service = local ? h('select', { name: 'engine-service', 'aria-label': 'Local model service' }, (e.services ?? []).map((x) => h('option', { value: x.id, selected: (same ? chosen.service : null) === x.id }, `${x.label} · ${x.url}`))) : null;
    const modelsOf = () => (local ? (e.models ?? []).filter((m) => m.service === $service.value) : e.models ?? []);
    const $model = h('select', { name: 'engine-model', 'aria-label': 'Model' }, modelsOf().map((m) => h('option', { value: m.id, selected: same && chosen.model === m.id }, m.label)));
    $service?.addEventListener('change', () => $model.replaceChildren(...modelsOf().map((m) => h('option', { value: m.id }, m.label))));
    // The id box is for a model the list doesn't have; picking from the list empties it (the box wins otherwise).
    const $custom = e.id === 'claude' || local ? null : h('input', { name: 'engine-model-id', placeholder: e.id === 'codex' ? 'or a model id, e.g. gpt-5.5' : 'or a model id, e.g. gemini-3.8-flash-high', value: same && chosen.model && !listed(chosen.model) ? chosen.model : '', 'aria-label': 'Model id' });
    if ($custom) $model.addEventListener('change', () => ($custom.value = ''));
    const $effort = h('select', { name: 'engine-effort', 'aria-label': 'Effort' }, E.efforts.map((x) => h('option', { value: x, selected: (same ? chosen.effort || 'medium' : 'medium') === x }, x)));
    // Antigravity's model ids carry their own effort (gemini-4-hydrogen-low): the Effort box is the model's then.
    const ownEffort = (m) => (/-(low|medium|high|xhigh|max)$/i.exec(m) ?? /\((low|medium|high|xhigh|max)\)$/i.exec(m))?.[1]?.toLowerCase() ?? null;
    const $effortNote = e.id === 'agy' ? h('span', { class: 'muted small', 'data-note': 'agy-effort' }) : null;
    const syncEffort = () => {
      if (!$effortNote) return;
      const own = ownEffort($custom?.value.trim() || $model.value);
      $effort.disabled = !!own;
      if (own) $effort.value = own;
      $effortNote.textContent = own ? `Set by the model: ${own} (Antigravity’s model ids carry their effort)` : '';
    };
    $model.addEventListener('change', syncEffort);
    $custom?.addEventListener('input', syncEffort);
    syncEffort();
    if (e.id === 'agy' && e.available) (agy ??= agyModelsBox($m)).attach(e, $model);
    return {
      sig,
      body: () => ({ id: e.id, model: ($custom?.value.trim() || $model.value), effort: $effort.value, ...(local ? { service: $service.value } : {}) }),
      $service: local && !typed ? h('label', { 'data-key': `engine-service-${k}` }, 'Local model', $service) : null,
      $fields: e.available ? h('div', { class: 'grid2 align-start', 'data-key': `engine-fields-${k}` }, typed ? null : h('label', {}, 'Model', $model, $custom), h('label', {}, 'Effort', $effort, $effortNote)) : null,
      $local: local && typed ? localModelBox(E, { first: true, effort: () => $effort.value, key: `engine-local-${k}`, onSaved: async () => {
        await fresh();
        return next();
      } }) : null,
    };
  };

  // Use this engine / Restart onto it / Continue: the choice of the panel that is on the page.
  const use = async () => {
    try {
      await api('/api/one/engine', panel.body());
      await reload();
      return next();
    } catch (err) {
      say($m, err.message, 'err');
    }
  };
  const skip = async () => {
    try {
      await api('/api/one/engine', panel.body());
      await reload();
      next();
    } catch (err) {
      say($m, err.message, 'err');
    }
  };

  const notes = () => h('ul', { class: 'notes note', 'data-local-notes': '' }, (E.localNotes ?? []).map((n) => h('li', {}, n)));
  const draw = () => {
    const e = pickedEngine();
    const chosen = E.chosen ?? E.running;
    const local = e.id === 'local';
    const typed = isTyped(e);
    // What the panel shows: made again only when this changed. (Antigravity's models are its own box's.)
    const sig = JSON.stringify([pick, typed, e.available, e.id === 'agy' ? null : e.models ?? null, e.services ?? null, E.efforts, chosen]);
    if (panel.sig !== sig) panel = makePanel(sig, e, chosen);
    let sign = null;
    if (e.available && !local) {
      const had = signs.has(e.id);
      sign = signOf(e);
      if (had && signShown !== e.id) sign.check();
    }
    signShown = sign ? e.id : '';
    const choice = (x) =>
      h(
        'label',
        { class: `choice${x.available ? '' : ' off'}` },
        h('input', { type: 'radio', name: 'engine', value: x.id, checked: pick === x.id, disabled: !x.available, onchange: () => ((pick = x.id), say($m, ''), draw()) }),
        h(
          'span',
          {},
          h('b', {}, x.label, ' ', h('span', { class: 'muted small' }, `· ${ENGINE_TEXT[x.id].who}`), x.id === E.running.id && S.setupDone ? h('span', { class: 'pill', style: 'margin-left:6px' }, 'running') : null),
          h('span', { class: 'muted small' }, x.available ? ENGINE_TEXT[x.id].what : `Not available on this machine: ${x.why}`),
          x.available ? h('span', { class: `pill ${x.signedIn ? 'ok' : ''}`, style: 'margin-left:6px' }, x.id === 'local' ? 'no sign-in' : x.signedIn ? 'signed in' : x.signedIn === null ? 'not checked yet' : 'not signed in') : null,
        ),
      );
    patch($card, [
      ...$head,
      h('div', { class: 'engines', role: 'radiogroup', 'aria-label': 'Engine' }, E.list.map(choice)),
      panel.$service,
      panel.$fields,
      local && (e.services ?? []).length ? h('div', { class: 'row' }, h('button', { class: 'link', type: 'button', 'data-act': 'local-switch', onclick: () => ((localNew = !isTyped(pickedEngine())), draw()) }, typed ? 'Use a saved local model instead' : 'Add another local model (its address)')) : null,
      panel.$local,
      e.available && e.id === 'agy' ? agy?.el : null,
      // The settings fold the long parts (the first run shows them open, one under the other).
      local ? notes() : null,
      sign ? h('h3', {}, `Sign in to ${e.label}`) : null,
      sign?.el,
      typed ? null : h('div', { class: 'row' }, h('button', { class: 'primary', type: 'button', 'data-act': 'engine-use', onclick: (ev) => busy(ev.currentTarget, use) }, 'Continue')),
      !local ? h('div', { class: 'row' }, h('button', { class: 'link', type: 'button', 'data-act': 'engine-skip', onclick: (ev) => busy(ev.currentTarget, skip) }, `Skip the sign-in for now (the chat says how to sign in)`)) : null,
      $m,
    ]);
  };
  draw();
  // The picked engine's sign-in, while one is going on (Codex's device code finishes by itself).
  every($card, () => signs.get(pick)?.pace() ?? 1500, () => signs.get(pick)?.poll());
  // Another card asked for a repaint: the state may have been read again.
  return live($card, () => (Object.assign(E, S.engine), draw()));
}

/** The engine chosen (else the one running), from the state's list. */
export const engineOf = () => S.engine.list.find((x) => x.id === (S.engine.chosen ?? S.engine.running).id);
