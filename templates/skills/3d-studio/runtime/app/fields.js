// Sliders and choices shared by the tabs. defs use the same form as a design's params.
import { h, esc } from './main.js';
export function fields(defs, values, change, say) {
  const box = h('<div class="fields"></div>'), put = {};
  for (const [k, d] of Object.entries(defs)) {
    const id = 'f-' + k; let f;
    if (d.type === 'choice') { f = h(`<div class="field"><div class="top"><label for="${id}">${esc(d.label)}</label><select id="${id}">${d.options.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select></div></div>`); const s = f.querySelector('select'); put[k] = x => { s.value = x; }; s.onchange = () => { values[k] = d.options[s.selectedIndex].value; change(k); }; }
    else {
      f = h(`<div class="field"><div class="top"><label for="${id}">${esc(d.label)}</label><input type="number" inputmode="decimal" id="${id}" min="${d.min}" max="${d.max}" step="${d.step || 'any'}"><span class="unit">${esc(d.unit || '')}</span></div><input type="range" min="${d.min}" max="${d.max}" step="${d.step || 'any'}" aria-label="${esc(d.label)} slider"></div>`);
      const [n, r] = f.querySelectorAll('input'); put[k] = x => { n.value = r.value = x; f.classList.remove('bad'); };
      const set = (x, other) => { const good = x !== '' && Number.isFinite(+x) && +x >= d.min && +x <= d.max; f.classList.toggle('bad', !good); say?.(good ? '' : `${d.label}: from ${d.min} to ${d.max} ${d.unit || ''}`, !good); if (good) { values[k] = +x; other.value = x; change(k); } };
      n.oninput = () => set(n.value, r); r.oninput = () => set(r.value, n); n.onchange = () => { if (f.classList.contains('bad')) { put[k](values[k]); say?.(''); } };
    }
    if (d.hint) f.append(h(`<p class="hint">${esc(d.hint)}</p>`)); put[k](values[k]); box.append(f);
  }
  return { box, put };
}
