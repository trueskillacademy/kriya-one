// Classic's own styles for the parts this window shares with it (the model menu, the files that go along, the "not sent"
// recordings): the rules are read from Classic's stylesheets, so there is one of each. Only the named parts come over.
const had = new Map();

/** url: a stylesheet of Classic; starts: what a rule's selector must begin with. Its @media rules come with it. */
export function borrowStyles(url, starts) {
  if (had.has(url)) return had.get(url);
  const mine = (sel) => starts.some((s) => sel.trim().startsWith(s));
  const pick = (rules) =>
    [...rules].map((r) => {
      if (r instanceof CSSStyleRule) {
        const sel = r.selectorText.split(/,(?![^(]*\))/).filter(mine).join(', ');
        return sel ? `${sel} { ${r.style.cssText} }` : '';
      }
      if (!(r instanceof CSSMediaRule)) return '';
      const inside = pick(r.cssRules);
      return inside ? `@media ${r.conditionText} { ${inside} }` : '';
    }).join('');
  const p = fetch(url, { cache: 'force-cache' }).then((r) => (r.ok ? r.text() : '')).then(async (text) => {
    const [from, to] = [new CSSStyleSheet(), new CSSStyleSheet()];
    await from.replace(text.replace(/@import[^;]+;/g, ''));
    await to.replace(pick(from.cssRules));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, to];
  }).catch(() => {});
  had.set(url, p);
  return p;
}
