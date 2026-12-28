// Classic's own styles for the parts this window shares with it (the model menu, the files that go along, the "not sent"
// recordings): the rules are read from Classic's stylesheets, so there is one of each. Only the named parts come over.
const had = new Map();

/**
 * url: a stylesheet of Classic; starts: what a rule's selector must begin with. Its @media and @starting-style rules and the
 * animations they name come with it. under: only inside this element; vars: the names of :root's own values it needs there.
 */
export function borrowStyles(url, starts, { under = '', vars = null } = {}) {
  const key = JSON.stringify([url, starts, under]);
  if (had.has(key)) return had.get(key);
  const names = new Set();
  const mine = (sel) => starts.some((s) => sel.trim().startsWith(s));
  const root = /^(:where\()?:root(:not\([^)]*\)|\[[^\]]+\])?\)?$/; // :root, :where(:root), and either of them in the dark theme
  /** Does this rule come along? It is cut to what is asked for, in place: written out and read again, it would lose a `font` with a var(). */
  function keep(r) {
    if (r instanceof CSSStyleRule) {
      if (vars && root.test(r.selectorText)) {
        for (const n of [...r.style]) if (!vars.test(n)) r.style.removeProperty(n);
        r.selectorText = `${r.selectorText} ${under}`.trim();
        return r.style.length > 0;
      }
      const sel = r.selectorText.split(/,(?![^(]*\))/).filter(mine).map((s) => `${under} ${s.trim()}`.trim()).join(', ');
      if (!sel) return false;
      for (const n of r.style.animationName.split(',')) names.add(n.trim());
      r.selectorText = sel;
      return true;
    }
    if (!(r instanceof CSSMediaRule || (window.CSSStartingStyleRule && r instanceof CSSStartingStyleRule))) return false;
    cut(r, keep);
    return r.cssRules.length > 0;
  }
  const cut = (from, stays) => {
    for (let i = from.cssRules.length - 1; i >= 0; i--) if (!stays(from.cssRules[i])) from.deleteRule(i);
  };
  const p = fetch(url, { cache: 'force-cache' }).then((r) => (r.ok ? r.text() : '')).then(async (text) => {
    const sheet = new CSSStyleSheet();
    await sheet.replace(text.replace(/@import[^;]+;/g, ''));
    cut(sheet, (r) => (r instanceof CSSKeyframesRule ? !!under : keep(r)));
    cut(sheet, (r) => !(r instanceof CSSKeyframesRule) || names.has(r.name));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }).catch(() => {});
  had.set(key, p);
  return p;
}
