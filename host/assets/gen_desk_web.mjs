// Generates host/assets/desk_web.json: the in-page code Kriya Host runs in Kriya's own Chrome on the desk
// (host/desk_web.go, item 87), taken from the web-browser tool's element list (tools/web-browser/lib/dom.mjs) so a
// desk page is numbered the same way: `[12] button "Send"`. Kriya Host only ever runs these fixed scripts there,
// never code the agent sends.   node host/assets/gen_desk_web.mjs   (tools/desktop/test checks it is up to date)
import fs from 'node:fs';
import { JS_ELEMENTS, JS_RESOLVE } from '../../tools/web-browser/lib/dom.mjs';

// [n] of the last list: focused for typing (a password / card / one-time-code field never: {secret: true}). replace:
// true selects its text so the typing replaces it; "auto" (the default) does that only for a single-line field: a
// text area, a contenteditable document or an aria-multiline box is never replaced, the text goes in at its caret
// (at the end when it wasn't focused). mode says which: replace, caret or append.
const FOCUS = `((o) => { const r = (${JS_RESOLVE})(o); if (r.stale) return r; let e = window.__kriyaEls.els[o.n - 1];
  if (e.tagName === 'LABEL' && e.control) e = e.control;
  const secret = (x) => x && (x.type === 'password' || !!(x.closest && x.closest('[data-kriya-vault]')) || /^(cc-number|cc-csc|one-time-code)$/.test((x.getAttribute && x.getAttribute('autocomplete')) || ''));
  if (secret(e)) return { secret: true };
  const was = document.activeElement === e || (e.contains && e.contains(document.activeElement));
  const multi = e.tagName === 'TEXTAREA' || (e.tagName !== 'INPUT' && !!e.isContentEditable) || (e.getAttribute && e.getAttribute('aria-multiline') === 'true');
  const replace = o.replace === true || (o.replace === 'auto' && !multi);
  e.focus();
  let mode = 'caret';
  if (replace) { mode = 'replace'; if (typeof e.select === 'function') e.select(); else if (e.isContentEditable) { const s = getSelection(), g = document.createRange(); g.selectNodeContents(e); s.removeAllRanges(); s.addRange(g); } }
  else if (!was) { mode = 'append'; if (typeof e.value === 'string' && typeof e.setSelectionRange === 'function') { try { e.setSelectionRange(e.value.length, e.value.length); } catch (x) {} } else if (e.isContentEditable) { const s = getSelection(), g = document.createRange(); g.selectNodeContents(e); g.collapse(false); s.removeAllRanges(); s.addRange(g); } }
  return { ok: true, under: r.under, mode, multi }; })`;

// The focused element (through shadow roots and same-origin frames): is it secret?
const FOCUSED = `(() => { let a = document.activeElement; for (let i = 0; i < 10 && a; i++) { if (a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; else if (/^I?FRAME$/.test(a.tagName)) { try { a = a.contentDocument && a.contentDocument.activeElement; } catch (e) { break; } } else break; }
  const secret = !!a && (a.type === 'password' || !!(a.closest && a.closest('[data-kriya-vault]')) || /^(cc-number|cc-csc|one-time-code)$/.test((a.getAttribute && a.getAttribute('autocomplete')) || ''));
  return { secret, tag: a ? a.tagName : '' }; })`;

export const DESK_WEB = { elements: JS_ELEMENTS, resolve: JS_RESOLVE, focus: FOCUS, focused: FOCUSED };
export const render = () => `${JSON.stringify(DESK_WEB, null, 1)}\n`;

if (import.meta.url === `file://${process.argv[1]}`) {
  fs.writeFileSync(new URL('./desk_web.json', import.meta.url), render());
  console.log('wrote host/assets/desk_web.json');
}
