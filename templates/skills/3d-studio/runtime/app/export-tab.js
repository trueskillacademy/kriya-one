// Export tab: ready files at the start values, fresh ones from the engine after a change.
import { $, h, esc, size } from './main.js';
import { fetchPacked } from './pack.js';
const KIND = { stl: ['STL', 'For 3D printing'], step: ['STEP', 'For CAD programs and machine shops'], '3mf': ['3MF', 'For 3D printing, keeps names and colours'] };

export default function exportTab(app, panel) {
  const { info, icon, viewer: v } = app;
  function draw() {
    const fresh = !app.changed(), ready = (kind, id) => fresh && info.files.find(f => f.kind === kind && (id ? f.ids?.[0] === id : !f.ids));
    const link = (kind, id, inner, cls) => { const f = ready(kind, id); return f ? `<a class="btn ${cls}" href="${esc(f.file)}" download title="${size(f.bytes)}">${inner(size(f.bytes))}</a>` : `<button type="button" class="btn ${cls}" data-kind="${kind}" data-id="${id || ''}">${inner('')}</button>`; };
    const rows = []; const seen = new Map(); for (const p of app.parts) { if (p.kind === 'context') continue; if (seen.has(p.shape)) seen.get(p.shape).n++; else { const r = { p, n: 1 }; seen.set(p.shape, r); rows.push(r); } }
    const part = ({ p, n }) => `<tr><td><button type="button" class="btn quiet find" data-part="${p.id}" style="padding:0;text-align:left">${esc(n > 1 ? p.base || p.name.replace(/,.*$/, '') : p.name)}</button>${n > 1 ? ` <span class="muted num">× ${n}</span>` : ''}</td><td><span class="links">${['stl', 'step', '3mf'].map(k => link(k, p.id, () => `<span class="vh">${esc(p.name)} as </span>${KIND[k][0]}`, '')).join('')}</span></td></tr>`;
    const made = rows.filter(r => r.p.kind !== 'buy'), buy = rows.filter(r => r.p.kind === 'buy');
    panel.innerHTML = `${info.about.notice ? `<p class="callout">${icon('warn')}<span>${esc(info.about.notice)}</span></p>` : ''}
      <h2>Whole design</h2><p class="muted small">${fresh ? 'At the start values. All sizes in millimetres.' : 'With your changed values: each file is made when you ask for it.'}</p>
      <div class="big">${Object.entries(KIND).map(([k, [t, d]]) => link(k, null, s => `${icon('export')}<span>${t}${s ? ` <span class="num" style="font-weight:400">${s}</span>` : ''}<small>${d}</small></span>`, k === 'stl' ? 'main' : '')).join('')}</div><p class="say" role="status" style="margin-top:8px"></p>
      ${made.length ? `<h2>Parts to make</h2><table class="files">${made.map(part).join('')}</table>` : ''}
      ${buy.length ? `<details class="group" style="margin-top:16px"><summary>${icon('down', 16).replace('<svg', '<svg class="turn"')}<span>Bought parts, as reference shapes</span><span class="count num">${buy.length}</span></summary><table class="files">${buy.map(part).join('')}</table></details>` : ''}`;
  }
  const hand = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
  panel.onclick = async e => {
    const ready = e.target.closest('a[download]');
    if (ready) { e.preventDefault(); const say = $('.say', panel), name = ready.getAttribute('href').split('/').pop().replace(/\.gz$/, ''); say.classList.remove('bad'); say.textContent = `Getting ${name}`;
      try { const b = new Blob([await fetchPacked(ready.href)]); hand(new Blob([b], { type: 'application/octet-stream' }), name); say.textContent = `${name}, ${size(b.size)}`; } catch { say.textContent = `Could not get ${name}. Check the connection and try again.`; say.classList.add('bad'); } return; }
    const find = e.target.closest('[data-part]'); if (find) return v.select(v.selected === find.dataset.part ? null : find.dataset.part);
    const b = e.target.closest('[data-kind]'); if (!b) return; const { kind, id } = b.dataset, say = $('.say', panel); b.disabled = true; say.classList.remove('bad'); say.textContent = `Making the ${KIND[kind][0]} file`;
    try { const title = id ? app.parts.find(p => p.id === id).name : info.about.title, r = await app.engine.exportFile(kind, id ? [id] : null, app.params, title), name = `${info.slug}${id ? '-' + id : ''}.${kind}`;
      hand(new Blob([r.bytes], { type: 'application/octet-stream' }), name); say.textContent = `${name}, ${size(r.bytes.length)}`;
    } catch (err) { say.textContent = 'Could not make the file: ' + err.message; say.classList.add('bad'); } finally { b.disabled = false; app.busy(''); }
  };
  const off = app.on(draw); draw(); return () => { off(); panel.onclick = null; v.select(null); };
}
