// Pages in Kriya's own Chrome on the desk (item 87): Kriya Host reads them through CDP (host/desk_web.go) as the
// web-browser tool's element list; here they become rows numbered [w1], [w2]… under the window's own rows, and
// "[w3]" / a page element's text is clicked or typed into there: exact, no screenshot, no pointer.

const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

/** The page's rows (Kriya Host's web_read) as text: `[w2] button "Send" (disabled) = "x" @400,600 · in: dialog "…"`. */
export function formatWeb(r) {
  const rows = r?.rows ?? [];
  const head = `Page in Kriya's Chrome: ${clip(r?.title || '(untitled)', 80)} — ${clip(r?.url ?? '', 120)} (${rows.length} elements; [wN]: exact clicks and typing)`;
  if (!rows.length) return `${head}\n(no visible interactive elements in the viewport: desktop_scroll, or desktop_screenshot)`;
  const lines = rows.map((x, i) => {
    let s = `[w${i + 1}] ${x.role}${x.name ? ` "${clip(x.name, 70)}"` : ''}`;
    if (x.state?.length) s += ` (${x.state.join(', ')})`;
    if (x.value != null) s += ` = "${clip(x.value, 40)}"`;
    if (x.ctx) s += ` · in: ${x.ctx}`;
    return s;
  });
  if (r.more > 0) lines.push(`… ${r.more} more on screen not listed`);
  if (r.below > 0) lines.push(`… ${r.below} more below: desktop_scroll for more`);
  const tabs = (r.tabs ?? []).length > 1 ? `\nTabs: ${r.tabs.map((t, i) => `${i === 0 ? '▶ ' : ''}${clip(t.title || t.url, 40)}`).join(' | ')}` : '';
  return `${head}${tabs}\n${lines.join('\n')}`;
}

/** "[w12]" → 12, else null. */
export function webNum(s) {
  const m = /^\s*\[w(\d{1,4})\]\s*$/i.exec(String(s ?? ''));
  return m ? Number(m[1]) : null;
}

/** A row of the page by its text (exact, starts with, contains): {n, role, name}, or null. */
export function findWeb(rows, text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t || !rows?.length) return null;
  for (const test of [(nm) => nm === t, (nm) => nm.startsWith(t), (nm) => nm.includes(t)]) {
    const i = rows.findIndex((r) => test(String(r.name ?? '').toLowerCase()));
    if (i >= 0) return { n: i + 1, role: rows[i].role, name: rows[i].name ?? '' };
  }
  return null;
}
