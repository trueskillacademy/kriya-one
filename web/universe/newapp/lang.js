// "Add New App" > Native OS app, on a Mac: how it is made, in Swift or from web pages. The server says whether Apple's
// tools are there (server/osswift.ts); on Linux and Windows it says nothing of Swift, and there is no choice.
//   langHtml(data, pick)       the two choices, or nothing
//   wireLang(el, data, pick)   → { words(text): what the person writes may choose Swift until they choose themselves }

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const SWIFT = /(?<!\btaylor )\b(swift|swiftui|appkit)\b/i;
const parts = (d) => d.parts.find((p) => p.id === 'base');
/** Web pages: the ready-made program holds such an app to its list. Swift when there is no such program to have. */
const usual = (d) => (d.swift?.ready && ['unavailable', 'failed'].includes(parts(d).state) ? 'swift' : 'web');

export function langHtml(d, pick) {
  if (!d.swift) return '';
  pick.lang = pick.lang === 'swift' && !d.swift.ready ? 'web' : (pick.lang ?? usual(d));
  const p = parts(d);
  const row = (id, name, line, off) => `<label class="na-how"${off ? ' data-off' : ''}><input type="radio" name="na-lang" value="${id}"${pick.lang === id ? ' checked' : ''}${off ? ' disabled' : ''} aria-describedby="na-${id}"><span>${name}<small id="na-${id}">${esc(line)}</small></span></label>`;
  return `<fieldset class="na-lang"><legend class="lb">How it is made</legend>${
    row('swift', 'Swift (a real Mac app)', d.swift.ready ? 'Can do all a Mac app can, and Kriya does not limit it. macOS still asks you before it uses things like the camera.' : d.swift.note, !d.swift.ready)
  }${row('web', 'Web pages in a Mac window', `Can only do what its list allows, and asks you first.${p.state === 'unavailable' ? ' Not available for this Mac yet.' : p.state === 'none' || p.state === 'failed' ? ' Needs a one-time download.' : ''}`, p.state === 'unavailable')}</fieldset>`;
}
export function wireLang(el, d, pick) {
  const all = [...el.querySelectorAll('[name="na-lang"]')];
  // 'input', not 'change': it comes before the form hears of it and lets the words choose.
  for (const r of all) r.oninput = () => ((pick.lang = r.value), (pick.own = true));
  return {
    words(text) {
      if (!all.length || pick.own || !d.swift.ready) return;
      pick.lang = SWIFT.test(text) ? 'swift' : usual(d);
      for (const r of all) r.checked = r.value === pick.lang;
    },
  };
}
