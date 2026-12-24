import { Viewer } from './viewer.js';
import { Engine } from './engine.js';
import { fetchPacked, unpack } from './pack.js';
import { icon } from './icons.js';
import { modelTab } from './model-tab.js';

export const $ = (s, el = document) => el.querySelector(s);
export const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const size = n => n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
export const mm = v => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, ''));

const info = JSON.parse($('#info').textContent), wait = $('.wait'), TABS = { model: 'Model', try: 'Try it', simulate: 'Simulate', build: 'Build it', export: 'Export' };
const start = Object.fromEntries(Object.entries(info.params).map(([k, d]) => [k, d.value]));
const app = window.studio = {
  info, icon, start, params: { ...start }, parts: info.parts, facts: info.facts, findings: info.findings || [], extras: info.extras || [], overall: info.overall, meshes: null, listeners: new Set(),
  busy(text) { wait.hidden = !text; if (text) $('.wait-text').textContent = text; },
  /** What the other tabs work from: the parts as they are now, with weights and balance points. */
  get ctx() { const list = [...app.parts.filter(p => p.kind !== 'context'), ...app.extras], g = list.reduce((n, p) => n + p.grams, 0); return { params: app.params, parts: app.parts.map(p => ({ ...p, box: app.viewer.parts.get(p.id)?.box })), extras: app.extras, facts: app.facts, overall: app.overall, kg: g / 1000, centre: [0, 1, 2].map(k => list.reduce((n, p) => n + p.grams * p.centre[k], 0) / (g || 1)) }; },
  changed: () => Object.keys(start).some(k => app.params[k] !== start[k]),
  on(f) { app.listeners.add(f); return () => app.listeners.delete(f); },
  /** Rebuilds with new values. Returns null when a newer request replaced this one. */
  async rebuild(params) {
    app.busy(app.engineUp ? 'Rebuilding' : 'Starting the shape engine');
    let res; try { res = await app.engine.build(params); } finally { if (!app.engine.busy) app.busy(''); }
    if (!res) return null; app.engineUp = true;
    app.params = res.params; app.parts = res.parts; app.facts = res.facts; app.findings = res.findings || []; app.extras = res.extras || []; app.meshes = res.meshes; app.viewer.setModel(res.parts, res.meshes, true);
    app.overall = app.viewer.size.toArray(); app.lastBuild = res.ms; app.heap = res.heap; for (const f of app.listeners) f(); share(); return res;
  },
};
function share() { try { window.UPA?.setState?.({ params: app.params }); } catch {} }
app.engine = new Engine(info, (got, total) => app.busy(got >= total ? 'Starting the shape engine' : `Loading the shape engine, ${size(got)} of ${size(total)} (first time only)`));

// ---- tabs ----
const bar = $('.tabs'), panel = $('.panel'); let leave = null, now = '';
for (const t of info.tabs) bar.append(h(`<button type="button" role="tab" id="tab-${t}" aria-selected="false" tabindex="-1">${icon(t)}<span>${TABS[t]}</span></button>`));
async function open(t) {
  if (t === now) return; now = t; leave?.(); leave = null; const v = app.viewer; v.onTap = v.onKey = v.onFrame = null;
  for (const b of bar.children) { const on = b.id === 'tab-' + t; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; } panel.setAttribute('aria-labelledby', 'tab-' + t); panel.replaceChildren(); panel.scrollTop = 0; $('.tools').replaceChildren(); $('.tray').hidden = true; $('.over').replaceChildren();
  try { const run = t === 'model' ? modelTab : (await import({ try: './try-tab.js', simulate: './simulate-tab.js', build: './build-tab.js', export: './export-tab.js' }[t])).default; if (now !== t) return; const bye = await run(app, panel); if (now !== t) bye?.(); else leave = bye; }
  catch (e) { console.error(e); panel.replaceChildren(h(`<p class="callout">${icon('warn')}<span>This tab did not load: ${esc(e.message)}. Check the connection and open it again.</span></p>`)); now = ''; }
}
bar.addEventListener('click', e => { const b = e.target.closest('button'); if (b) open(b.id.slice(4)); });
bar.addEventListener('keydown', e => { const l = [...bar.children], i = l.indexOf(document.activeElement), n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: l.length - 1 }[e.key]; if (n === undefined) return; const b = l[(n + l.length) % l.length]; b.focus(); b.click(); e.preventDefault(); });

if (info.about.notice) { const n = $('.notice'); n.innerHTML = icon('warn', 16) + `<span>${esc(info.about.notice)}</span>`; n.hidden = false; }
try {
  app.viewer = new Viewer($('.stage'));
  app.meshes = unpack(await fetchPacked('data/model.bin.gz')); app.viewer.setModel(info.parts, app.meshes); app.viewer.render(); $('.preview')?.remove(); app.busy('');
  // An address ending in #try, #simulate, #build or #export opens that tab. Anything else is ignored.
  const asked = () => { const t = location.hash.slice(1).toLowerCase(); return info.tabs.includes(t) ? t : ''; };
  open(asked() || 'model'); addEventListener('hashchange', () => { if (asked()) open(asked()); });
  window.UPA?.onState?.(s => { const p = s?.params; if (p && Object.keys(p).some(k => k in start && p[k] !== app.params[k])) app.rebuild({ ...app.params, ...p }).catch(() => {}); });
} catch (e) { console.error(e); $('.spin').remove(); app.busy(/webgl/i.test(e.message) ? 'This browser cannot show 3D (WebGL is off)' : 'The model did not load. Check the connection and reload the page.'); }
