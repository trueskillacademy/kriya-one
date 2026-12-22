// The assistant's status in the top bar: the state pill, workers, model, context and plan usage chips (compact or
// full), the thinking strip under the messages, and the Compact / Clear / Interrupt / Restart buttons.
import { icon } from '/ui/icons.js';
import { downloadStatusChip } from '/ui/downloads.js';
import { confirm } from '/ui/kit/kit.js';
import { keyed, sync } from '/ui/kit/live.js';
import { initModelMenu, modelChip } from '/ui/modelmenu.js';
import { loadModels } from '/ui/app/models.js';
import { limitWaitLine, usageView } from '/ui/usage.js';
import { paceChip } from '/ui/usagepaceui.js';
import { api } from '/ui/app/api.js';
import { setView } from '/ui/app/canvas.js';
import { h, toast } from '/ui/app/dom.js';
import { reveal } from '/ui/app/layout.js';
import { invalidate, registerPainter } from '/ui/app/render.js';
import { activeHostWorkers, activeWorkers, S, workersTitle } from '/ui/app/state.js';
import { renderBlob } from '/ui/app/status-dot.js';

// The context chip's tooltip (0.4.12, CX1): how full the context is, the level the server compacts at, and why a
// compaction over it waits.
const WAITS = { approval: 'an approval it asked for is pending', review: 'a canvas review is open', awaited: 'you are waiting for a result it watches', recent: 'it compacted a few minutes ago' };
export function ctxTitle(m, ctx) {
  const at = m.autoCompactPct;
  const level = at > 0 ? ` It compacts by itself at ${at}% (Settings → Assistant), before its next message.` : at === 0 ? ' Compacting by itself is off (Settings → Assistant).' : '';
  const waits = m.autoCompactWaits && WAITS[m.autoCompactWaits] ? ` Over that now, it waits: ${WAITS[m.autoCompactWaits]}.` : '';
  return `Context used: ${ctx}% of the model's window.${level}${waits}`;
}
// Amber from the compaction level (or 80 % without one), red from 95 %.
export const ctxLevel = (m, ctx) => (ctx >= 95 ? 'bad' : ctx >= (m.autoCompactPct > 0 ? Math.min(80, m.autoCompactPct) : 80) ? 'warn' : '');

const opLabel = (op) => ({ compacting: 'Compacting…', clearing: 'Clearing…', switching: 'Switching model…' })[op] ?? 'Clearing…';

// The compact top bar (Settings → Display; item 71): on unless turned off in this browser.
export let compactBar = true;
try {
  compactBar = localStorage.getItem('upa.compactBar') !== '0';
} catch {}
document.body.classList.toggle('compact-bar', compactBar);

export function setCompactBar(on) {
  compactBar = on;
  try {
    localStorage.setItem('upa.compactBar', on ? '1' : '0');
  } catch {}
  document.body.classList.toggle('compact-bar', on);
  invalidate('master');
}

// Kriya One's header chips (the engine, the quota, the voice warning): boot.js makes them once.
let $oneChips = null; // kept across renderMaster's redraws of the bar's chips
export const setOneChips = (el) => ($oneChips = el);
// Standalone panel (non-one mode): still show the top-bar download status chip when a download runs/fails.
const $standaloneDlChip = downloadStatusChip({ call: (u, o) => fetch(u, o) });

// ---------------- master status ----------------

// The bar is patched, not rebuilt (web/kit/live.js): a chip stays the same node while its numbers change, so the bar
// doesn't flicker on every status event, a running animation (the pill's pulse) isn't restarted, and a focused chip
// keeps the focus. parts: [key, node | null] pairs, drawn fresh; an existing chip is brought in line with its fresh one.
function paintChips(el, parts) {
  keyed(el, parts.filter((p) => p[1]), {
    key: (p) => p[0],
    create: (p) => p[1],
    // The model and pace chips open their menu / sheet with the state they were drawn with (their onclick): one that
    // looks the same keeps its node and takes the fresh handler (the state behind it may have changed: a switch that is
    // queued); a changed one is swapped whole.
    update: (old, p) => {
      if (old === p[1]) return old;
      if (old.isEqualNode(p[1])) return p[1].onclick ? Object.assign(old, { onclick: p[1].onclick }) : old;
      return p[0] === 'model' || p[0] === 'pace' ? p[1] : sync(old, p[1]);
    },
  });
}

export function renderMaster() {
  const m = S.master;
  const el = document.getElementById('master');
  renderThinking();
  renderBlob();
  if (!m) return paintChips(el, [['one', $oneChips]]);
  const stateLabel = { idle: 'Ready', working: 'Working', starting: 'Starting', attention: 'Needs attention', exited: 'Exited', stopped: 'Not running' }[m.status] ?? m.status;
  // The server answers but the assistant can't start (no engine signed in, …): say that, not "Not running".
  // Claude Code waiting at its signed-out screen is 'attention': the same problem, with the way to sign in (problemHref).
  const label = m.problem && (['stopped', 'idle', 'exited'].includes(m.status) || (m.status === 'attention' && m.problemHref)) ? m.problem : stateLabel;
  const running = activeWorkers();
  const onHost = activeHostWorkers();
  const chip = (k, v, title, cls = '') => h('span', { class: `chip ${cls}`, title }, h('span', { class: 'k' }, k), h('b', {}, v));
  const ctx = m.contextPct !== null && m.contextPct !== undefined ? Math.round(m.contextPct) : null;
  const usage = usageView(m.rateLimits);
  const limitWait = limitWaitLine([...S.workers, ...S.hostWorkers.workers]);
  const unifiedOne = S.mode === 'one';
  if (compactBar) {
    paintChips(el, [...compactChips(m, label, running, ctx, usage, limitWait, unifiedOne), ['dl', !unifiedOne ? $standaloneDlChip : null], ['one', $oneChips]]);
    document.getElementById('one-engine')?.syncMaster?.();
    return;
  }
  paintChips(el, [
    ['state', h('span', { class: `pill ${m.status} dot-only`, title: label, role: 'img', 'aria-label': label }, h('span', { class: 'dot' }))],
    ['problem', problemChip(m, label)],
    ['op', m.op ? h('span', { class: 'pill op' }, h('span', { class: 'dot' }), opLabel(m.op)) : null],
    ['inbox', m.inbox ? chip('inbox', `${m.inbox} waiting`, 'messages waiting for the assistant', 'warn') : null],
    ['workers', h('button', { class: `chip link${running ? ' live' : ''}`, title: `${workersTitle()} (open the workers view)`, onclick: () => (setView('workers'), reveal('canvas')) }, h('span', { class: 'k' }, icon('bot')), h('b', {}, `${running}`), h('span', { class: 'k' }, running === 1 ? 'worker' : 'workers'),
      onHost ? h('span', { class: 'k host-count' }, icon('server'), `${onHost} on host`) : null)],
    ['limitwait', limitWait ? h('span', { class: 'chip warn limitwait', title: 'The Claude plan\'s usage limit: they go on by themselves a minute after the reset' }, h('b', {}, limitWait)) : null],
    // NAT-UI3: in Kriya One mode, `#one-engine` unifies Engine + Model/Effort + Chat + Phone mode into ONE chip (no duplicate pill).
    ['harness', !unifiedOne && m.harnessLabel ? chip('on', m.harnessLabel, m.midTurn ?? 'what this assistant runs on', `harness${m.harness && m.harness !== 'claude' ? ' harness-alt' : ''}`) : null],
    // Claude (non-Kriya-One / standalone): the model chip opens the model menu (item 76: switch model and effort).
    ['model', !unifiedOne && (!m.harness || m.harness === 'claude') && m.model ? modelChip(m, 'model', [h('span', { class: 'k' }, 'model'), h('b', {}, m.model)], 'model') : null],
    ['ctx-unknown', m.harness && m.harness !== 'claude' && ctx === null ? chip('ctx', 'unknown', 'this harness does not report its context use', 'ctx unknown') : null],
    ['midturn', m.midTurn && m.status === 'working' ? h('span', { class: 'chip midturn', title: m.midTurn }, h('span', { class: 'k' }, 'next turn'), h('b', {}, 'messages wait')) : null],
    ['ctx', ctx !== null ? h('span', { class: `chip ctx${ctxLevel(m, ctx) ? ' hot' : ''}`, title: ctxTitle(m, ctx), 'aria-label': `Context ${ctx}%` }, h('span', { class: 'k' }, 'ctx'), h('span', { class: 'meter', style: `--v:${Math.min(100, ctx)}%` }), h('b', {}, `${ctx}%`)) : null],
    // The plan usage limits when Claude Code reports them (Pro/Max logins); otherwise the session cost, as before.
    ['usage', usage ? usageChip(usage, m.costUsd) : m.costUsd ? chip('$', m.costUsd.toFixed(2), 'session cost', 'cost') : null],
    // The weekly limit, pro-rated (item 97, web/usagepaceui.js).
    ['pace', paceChip(m.rateLimits?.sevenDay)],
    ['act', m.activity || m.waitingFor ? h('span', { class: 'act', title: m.activity ?? m.waitingFor }, m.activity ?? m.waitingFor) : null],
    ['dl', !unifiedOne ? $standaloneDlChip : null],
    ['one', $oneChips],
  ]);
  document.getElementById('one-engine')?.syncMaster?.();
}
registerPainter('master', renderMaster);

// The compact top bar (Settings → Display, on by default; item 71): the robot and one number for all running workers
// (host workers included; the tooltip has the split), no harness chip, the model's name alone, and the three usage
// figures as plain percentages in their own colours (context, 5-hour limit, weekly limit; amber / red when high).
/** NAT-UX7: no AI engine is ready: the way to sign in, next to the status that says so (both bar layouts). */
const problemChip = (m, label) => (m.problemHref && label === m.problem ? h('a', { class: 'chip warn link no-engine', href: m.problemHref, title: m.problem }, h('b', {}, 'Sign in to an AI engine')) : null);

function compactChips(m, label, running, ctx, usage, limitWait, unifiedOne = false) {
  const pct = (cls, name, v, level, title = `${name} ${v}%`) => h('b', { class: `pct ${cls}${level ? ` ${level}` : ''}`, title, 'aria-label': `${name} ${v}%` }, `${v}%`);
  const win = (key) => usage?.items.find((i) => i.key === key) ?? null;
  const five = win('5h');
  const week = win('wk');
  const pcts = [
    ctx !== null ? pct('p-ctx', 'Context', ctx, ctxLevel(m, ctx), ctxTitle(m, ctx)) : null,
    five ? pct('p-5h', '5-hour limit', five.pct, five.level) : null,
    week ? pct('p-wk', 'Weekly limit', week.pct, week.level) : null,
  ].filter(Boolean);
  const said = pcts.map((b) => b.getAttribute('aria-label')).join(' · ');
  const title = [said, usage?.title, m.costUsd ? `session cost $${m.costUsd.toFixed(2)}` : ''].filter(Boolean).join(' · ');
  // Not Claude: the model chip names the harness instead (e.g. "Codex · gpt-5"), so the bar still says what runs.
  const claude = !m.harness || m.harness === 'claude';
  const model = claude ? m.model : m.harnessLabel;
  return [
    ['state', h('span', { class: `pill ${m.status} dot-only`, title: label, role: 'img', 'aria-label': label }, h('span', { class: 'dot' }))],
    ['problem', problemChip(m, label)],
    ['op', m.op ? h('span', { class: 'pill op' }, h('span', { class: 'dot' }), opLabel(m.op)) : null],
    ['inbox', m.inbox ? h('span', { class: 'chip warn', title: 'messages waiting for the assistant' }, h('b', {}, `${m.inbox} waiting`)) : null],
    ['workers', h('button', { class: `chip link workers-n${running ? ' live' : ''}`, title: `${workersTitle()} (open the workers view)`, 'aria-label': `${workersTitle()}. Open the workers view`, onclick: () => (setView('workers'), reveal('canvas')) }, h('span', { class: 'k' }, icon('bot')), h('b', {}, `${running}`))],
    ['limitwait', limitWait ? h('span', { class: 'chip warn limitwait', title: 'The Claude plan\'s usage limit: they go on by themselves a minute after the reset' }, h('b', {}, limitWait)) : null],
    ['model', !unifiedOne && model && claude ? modelChip(m, 'model bare', [h('b', {}, model)], `model ${model}${m.effort ? ` (${m.effort})` : ''}`) : null],
    ['harness', !unifiedOne && model && !claude ? h('span', { class: 'chip model bare harness-alt', title: m.midTurn ?? 'what this assistant runs on' }, h('b', {}, model)) : null],
    ['midturn', m.midTurn && m.status === 'working' ? h('span', { class: 'chip midturn', title: m.midTurn }, h('b', {}, 'messages wait')) : null],
    ['usage', pcts.length ? h('span', { class: 'chip pcts', title, role: 'group', 'aria-label': said }, ...pcts) : m.costUsd ? h('span', { class: 'chip cost', title: 'session cost' }, h('b', {}, `$${m.costUsd.toFixed(2)}`)) : null],
    ['pace', paceChip(m.rateLimits?.sevenDay)],
    ['act', m.activity || m.waitingFor ? h('span', { class: 'act', title: m.activity ?? m.waitingFor }, m.activity ?? m.waitingFor) : null],
  ];
}

// "5h 10% · wk 1%": a thin meter per window, amber from 80 %, red from 95 % (each value on its own). The tooltip has the
// reset times and the session cost, which the chip replaces. Phones show just the numbers (style.css).
function usageChip(u, costUsd) {
  const title = costUsd ? `${u.title} · session cost $${costUsd.toFixed(2)}` : u.title;
  const parts = u.items.flatMap((it, i) => [
    i ? h('span', { class: 'sep' }, ' · ') : null,
    h('span', { class: `uw${it.level ? ` ${it.level}` : ''}`, 'data-key': it.key }, h('span', { class: 'k' }, it.key), ' ', h('span', { class: 'meter', style: `--v:${it.pct}%` }), h('b', {}, `${it.pct}%`)),
  ]);
  return h('span', { class: 'chip usage', title, 'aria-label': title, role: 'img' }, ...parts);
}

// The thinking strip under the messages, while the assistant works on a turn.
function renderThinking() {
  const m = S.master;
  const el = document.getElementById('thinking');
  const on = !!m && (m.status === 'working' || m.status === 'starting' || !!m.op);
  el.hidden = !on;
  if (!on) return void (el.firstChild && el.replaceChildren());
  const what = m.op ? (m.op === 'compacting' ? 'Compacting the conversation' : m.op === 'switching' ? 'Switching the model' : 'Clearing the conversation') : m.status === 'starting' ? 'Starting the session' : 'Thinking';
  const act = typeof m.activity === 'string' && m.activity.trim() !== 'null' ? m.activity.trim() : '';
  // Patched: the bars keep animating (a rebuild would restart them on every status event), only the words change.
  keyed(el, [['scan', () => h('span', { class: 'scan', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('i'))], ['what', () => h('span', { class: 'what' }, what)], ...(act ? [['act', () => h('span', { class: 'act' }, act)]] : [])],
    { key: (p) => p[0], create: (p) => p[1](), update: (old, p) => (p[0] === 'scan' ? old : sync(old, p[1]())) });
}
document.getElementById('btn-compact').onclick = async () => {
  if (!(await confirm({ title: 'Compact the conversation?', message: 'The assistant saves what matters to memory and writes a summary. The chat keeps only the last 3 messages; the assistant continues from the summary.', ok: 'Compact' }))) return;
  const r = await api('/api/master/compact', {}).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) alert(r.error);
  else if (r.afterTurn) toast('Compacting after the current turn');
};
document.getElementById('btn-clear').onclick = async () => {
  if (!(await confirm({ title: 'Clear all messages?', message: 'This is a blind clear: nothing is saved to memory, and the assistant starts a fresh conversation. Memory files, canvas items and workers stay.', ok: 'Clear', danger: true }))) return;
  const r = await api('/api/master/clear', {}).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) alert(r.error);
};
document.getElementById('btn-interrupt').onclick = () => api('/api/master/interrupt', {});
document.getElementById('btn-restart').onclick = async () => (await confirm({ title: 'Restart the assistant session?', message: 'The conversation is kept.', ok: 'Restart' })) && api('/api/master/restart', {});

initModelMenu({ h, api, toast, choices: () => S.config?.modelChoices ?? [], load: loadModels });
