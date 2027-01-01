// The desktop's widgets: what each shows, small (S) and wide (M), from what Kriya has (server/osdesk.ts widgets()). A widget
// whose source isn't there isn't in the answer and isn't offered. Drawing only: places, adding and moving are desktop.js's.
import { glyph } from './icons.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const LANG = document.documentElement.lang || 'en-IN';
const time = (d) => new Date(d).toLocaleTimeString(LANG, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const clockText = () => time(Date.now());
export const dayText = (o = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date().toLocaleDateString(LANG, o);
/** "14:30" today, else "Mon 14:30", else the date. */
export function when(at, now = Date.now()) {
  const d = new Date(at);
  if (d.toDateString() === new Date(now).toDateString()) return time(d);
  return d - now < 6 * 864e5 ? `${d.toLocaleDateString(LANG, { weekday: 'short' })} ${time(d)}` : d.toLocaleDateString(LANG, { day: 'numeric', month: 'short' });
}

function face(px) {
  const d = new Date();
  const m = d.getMinutes();
  const h = (d.getHours() % 12) + m / 60;
  const hand = (a, l, w) => `<line x1="50" y1="50" x2="${(50 + l * Math.sin(a)).toFixed(1)}" y2="${(50 - l * Math.cos(a)).toFixed(1)}" stroke="#fff" stroke-width="${w}"/>`;
  const marks = Array.from({ length: 12 }, (_, i) => `<line x1="50" y1="${i % 3 ? 7 : 6}" x2="50" y2="${i % 3 ? 11 : 15}" stroke="#fff" stroke-width="${i % 3 ? 2 : 3.5}" transform="rotate(${i * 30} 50 50)"/>`).join('');
  return `<svg class="face" viewBox="0 0 100 100" width="${px}" height="${px}" role="img" aria-label="${clockText()}"><circle cx="50" cy="50" r="48" fill="rgb(255 255 255 / .1)" stroke="rgb(255 255 255 / .35)"/>${marks}${hand((h * Math.PI) / 6, 24, 5.5)}${hand((m * Math.PI) / 30, 36, 4)}<circle cx="50" cy="50" r="4.5" fill="#F5A524"/></svg>`;
}
const head = (icon, text, right = '') => `<h3>${icon ? glyph(icon) : ''}${text}${right ? `<span class="sp"></span>${right}` : ''}</h3>`;
const big = (n, under, cls = '') => `<div class="grow"><p class="big ${cls}">${n}</p><p class="under">${under}</p></div>`;
const row = (...parts) => `<div class="row">${parts.join('')}</div>`;

const WORD = { working: 'Working', waiting: 'Needs you', ready: 'Ready', done: 'Done', stopped: 'Stopped' };

// Limits: what Claude Code tells of the plan, some of them or all.
const LIMITS = [['fiveHour', '5 hours', '5 h', 'five'], ['sevenDay', 'This week', 'week', 'week']];
const limitsOf = (u) => LIMITS.map(([k, name, short, cls]) => ({ name, short, cls, pct: Math.round(u?.[k]?.usedPct ?? NaN), at: (u?.[k]?.resetsAt ?? 0) * 1000 })).filter((l) => Number.isFinite(l.pct));
const ring = (l, r) => {
  const L = 2 * Math.PI * r;
  return `<circle cx="36" cy="36" r="${r}"/><circle class="${l.cls}" cx="36" cy="36" r="${r}" stroke-dasharray="${L.toFixed(1)}" stroke-dashoffset="${(L * (1 - Math.min(100, l.pct) / 100)).toFixed(1)}"/>`;
};

// Gemini (Antigravity) and Codex: the same look, with the limits each plan has, when they were read and where (server/engineusage.ts).
const words = (m) => (m === 10_080 ? ['This week', 'week'] : !m ? ['Limit', 'limit'] : m % 1440 ? [`${Math.round(m / 60)} hours`, `${Math.round(m / 60)} h`] : m === 1440 ? ['Today', 'day'] : [`${m / 1440} days`, `${m / 1440} days`]);
const readLimits = (d) => (d?.limits ?? []).slice(0, 2).map((l) => ({ name: words(l.minutes)[0], short: words(l.minutes)[1], cls: l.minutes && l.minutes <= 1440 ? 'five' : 'week', pct: Math.round(l.usedPct), at: (l.resetsAt ?? 0) * 1000 }));
/** Its reset has passed and nothing newer could be read: it says since when. */
const renewed = (x) => (!x.at ? '' : x.at > Date.now() ? `new ${when(x.at)}` : `new since ${whenRead(x.at)}`);
/** "14:30" today, else with its date. */
const whenRead = (at) => (new Date(at).toDateString() === new Date().toDateString() ? time(at) : `${new Date(at).toLocaleDateString(LANG, { day: 'numeric', month: 'short' })}, ${time(at)}`);
const rings = (l) => `<div class="rings"><svg width="66" height="66" viewBox="0 0 72 72" aria-hidden="true">${l.map((x, i) => ring(x, 31 - i * 11)).join('')}</svg><div>${l.map((x) => `<b>${x.pct}%</b><small>${x.short}</small>`).join('')}</div></div>`;
const bars = (l, at) => l.map((x) => `<div>${row(`<b>${x.name}</b>`, `<span class="tx">${at(x)}</span>`, `<b>${x.pct}%</b>`)}<div class="track"><i class="${x.cls}" style="width:${Math.min(100, x.pct)}%"></i></div></div>`).join('');
const engineUsage = (name) => ({
  name,
  has: (d) => d.limits?.length > 0,
  keeps: true,
  S: (d) => `${head('', name)}<div class="grow${d.late ? ' late' : ''}">${d.limits.length ? rings(readLimits(d)) : `<small>${esc(d.why)}</small>`}</div>${d.late ? `<small class="one">Read ${whenRead(d.at)}</small>` : ''}`,
  M: (d) => head('', name) + (d.limits.length ? `<div class="grow list">${bars(readLimits(d), renewed)}</div><small class="one">Read ${whenRead(d.at)}${d.machine ? ` on ${esc(d.machine)}` : ''}</small>` : `<div class="grow"><small>${esc(d.why)}</small></div>`),
});

/** A line of the last readings; one reading is no line. */
function line(all, w, h) {
  const lo = Math.min(...all.flatMap((s) => s.v)) - 3;
  const hi = Math.max(...all.flatMap((s) => s.v)) + 3;
  const path = ({ v, cls }) => (v.length < 2 ? '' : `<polyline class="${cls}" points="${v.map((t, i) => `${((i / (v.length - 1)) * w).toFixed(1)},${(h - ((t - lo) / (hi - lo)) * h).toFixed(1)}`).join(' ')}"/>`);
  return `<svg class="line" viewBox="0 -2 ${w} ${h + 4}" preserveAspectRatio="none" aria-hidden="true">${all.map(path).join('')}</svg>`;
}
const heatOf = (h) => [{ name: 'Graphics chip', v: h?.gpu ?? [], cls: 'gpu' }, { name: 'Processor', v: h?.cpu ?? [], cls: 'cpu' }].filter((s) => s.v.length);

const playBtn = (p) => `<button type="button" class="ib" data-act="play" aria-label="${p.playing ? 'Pause' : 'Play'}">${glyph(p.playing ? 'pause' : 'play')}</button>`;
const asked = (list, a) => `<div class="grow"><b class="one">${esc(a.title)}</b>${a.details ? `<small class="two">${esc(a.details)}</small>` : ''}</div>`;

// id → { name, opens?: the app a click goes to, has?(data): it is offered, keeps?: once placed it stays and says why it is empty, S(data), M(data) }
export const WIDGETS = {
  clock: {
    name: 'Clock', cls: 'w-clock',
    S: () => `<div class="grow">${face(100)}</div>`,
    M: () => row(face(98), `<div><p class="big">${clockText()}</p><p class="under">${dayText({ weekday: 'long', day: 'numeric', month: 'long' })}</p></div>`),
  },
  workers: {
    name: 'Workers now', opens: ['workforce', 'workers'],
    S: (d) => head('users', 'Workers') + big(d.working, 'working now'),
    M: (d) => head('users', 'Workers now', `<b>${d.working}</b>`) + `<div class="grow list">${d.list.slice(0, 3).map((w) => row(`<span class="dot ${w.state}"></span>`, `<b class="tx">${esc(w.name)}</b>`, `<span>${WORD[w.state]}</span>`)).join('') || '<small>No workers yet.</small>'}</div>`,
  },
  approvals: {
    name: 'Waiting for your yes',
    S: (d) => head('bell', 'Your yes') + big(d.count, d.count ? 'waiting' : 'nothing waits'),
    M: (d) => {
      const a = d.list[0];
      if (!a) return `${head('bell', 'Waiting for your yes')}<div class="grow"><b class="one">Nothing waits for you</b></div>`;
      if (a.app) return head('bell', 'Waiting for your yes', d.count > 1 ? `1 of ${d.count}` : '') + asked(d.list, a) + '<small>Answer it in Kriya’s window.</small>';
      // One with a warning or a list has to be read whole, in Classic; here only what fits is decided.
      const acts = (a.warned ? '<button type="button" class="btn small" data-act="classic">Read it in Classic</button>' : `<button type="button" class="btn small go" data-act="yes" data-id="${esc(a.id)}">Approve</button><button type="button" class="btn small" data-act="no" data-id="${esc(a.id)}">Request changes</button>`) + `<button type="button" class="btn small deny" data-act="deny" data-id="${esc(a.id)}">Deny</button>`;
      return head('bell', 'Waiting for your yes', d.count > 1 ? `1 of ${d.count}` : '') + asked(d.list, a) + `<div class="row">${acts}</div>`;
    },
  },
  usage: {
    name: 'Claude usage',
    has: (d) => limitsOf(d).length > 0,
    S: (d) => {
      return `${head('', 'Claude usage')}<div class="grow">${rings(limitsOf(d))}</div>`;
    },
    M: (d) => `${head('', 'Claude usage')}<div class="grow list">${bars(limitsOf(d), (x) => (x.at ? `new ${when(x.at)}` : ''))}</div>`,
  },
  gemini: engineUsage('Gemini usage'),
  codex: engineUsage('Codex usage'),
  autos: {
    name: 'Next automations',
    S: (d) => head('clock', 'Next') + (d.list[0] ? big(when(d.list[0].at), esc(d.list[0].name), 'less') : '<div class="grow"><small>None planned.</small></div>'),
    M: (d) => head('clock', 'Next automations') + `<div class="grow list">${d.list.map((a) => row(`<b class="at">${when(a.at)}</b>`, `<span class="tx">${esc(a.name)}</span>`)).join('') || '<small>None planned.</small>'}</div>`,
  },
  heat: {
    name: 'Machine temperatures',
    has: (d) => heatOf(d).length > 0,
    S: (d) => {
      const [s] = heatOf(d);
      return `${head('', 'Machine')}<div class="grow"><p class="big">${s.v.at(-1)}°</p>${line([s], 118, 26)}</div><small>${s.name}</small>`;
    },
    M: (d) => head('', 'Machine temperatures') + `<div class="row grow-row">${heatOf(d).map((s) => `<div><p class="big less">${s.v.at(-1)}°</p><small>${s.name}</small></div>`).join('')}${line(heatOf(d), 100, 50)}</div>`,
  },
  playing: {
    name: 'Now playing', cls: 'w-play',
    S: (d) => row(`<span class="disc${d.playing ? ' on' : ''}"></span><span class="sp"></span>`, playBtn(d)) + `<div class="grow end"><b class="one">${esc(d.title)}</b><small class="one">${esc(d.artist)}</small></div>`,
    M: (d) => row(`<span class="disc large${d.playing ? ' on' : ''}"></span>`, `<div class="tx"><b class="one">${esc(d.title)}</b><small class="one">${esc(d.artist)}</small><div class="row"><button type="button" class="ib" data-act="prev" aria-label="Song before">${glyph('prev')}</button>${playBtn(d)}<button type="button" class="ib" data-act="next" aria-label="Next song">${glyph('next')}</button></div></div>`),
  },
};

/** The widgets this Kriya has a source for. */
export const offered = (data) => Object.keys(WIDGETS).filter((id) => data?.[id] && (WIDGETS[id].has?.(data[id]) ?? true));
/** …and those that stay on the desktop, once they are there. */
export const shown = (data) => Object.keys(WIDGETS).filter((id) => data?.[id] && (WIDGETS[id].keeps || offered(data).includes(id)));
