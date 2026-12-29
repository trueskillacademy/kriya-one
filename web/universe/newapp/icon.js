// The icon of an app made here: a shape and a colour, or "Let Kriya make one". The same picker in the form of a new app and
// for a finished one (changeIcon). Kriya's drawing comes from the server as a PNG it made itself (server/osnewappsvg.ts);
// the drawing's own markup never gets here.
//   iconPicker(pick)            its HTML · wireIcon(el, pick, changed) makes it work; pick: { glyph, colour, make }
//   iconOf(desk, s, a, again)   what the desktop shows for an app: a name for icons.js, or the picture · srcOf(s, a) for <img>
import { icon } from '../../icons.js';
import { appIcon, COLOURS, GLYPHS, waitingIcon } from './glyphs.js';

const GLYPH_NAMES = { box: 'Box', check: 'Tick', leaf: 'Leaf', star: 'Star', pin: 'Pin', bell: 'Bell' };
const COLOUR_NAMES = { sea: 'Blue', leaf: 'Green', sun: 'Yellow', rose: 'Pink', plum: 'Purple', slate: 'Grey' };

export const iconPicker = (note) => `<span class="lb">Icon</span><div class="na-pick" role="group" aria-label="Icon">${Object.keys(GLYPHS).map((g) => `<button type="button" data-glyph="${g}" aria-label="${GLYPH_NAMES[g]}"><img alt=""></button>`).join('')}</div><div class="na-pick" role="group" aria-label="Colour">${Object.entries(COLOURS).map(([c, [a, b]]) => `<button type="button" class="col" data-colour="${c}" aria-label="${COLOUR_NAMES[c]}"><i style="background:linear-gradient(145deg,${a},${b})"></i></button>`).join('')}</div><button type="button" class="na-btn na-make" data-make aria-describedby="na-make-note">${icon('sparkles').outerHTML}Let Kriya make one</button><p class="na-make-note" id="na-make-note">${note}</p>`;

/** `src`: what the picture beside it shows while Kriya is to make one. */
export function wireIcon(el, pick, changed = () => {}, src = waitingIcon) {
  const look = () => {
    el.querySelectorAll('[data-glyph]').forEach((b) => (b.setAttribute('aria-pressed', !pick.make && b.dataset.glyph === pick.glyph), (b.firstChild.src = appIcon(b.dataset.glyph, pick.colour))));
    el.querySelectorAll('[data-colour]').forEach((b) => b.setAttribute('aria-pressed', !pick.make && b.dataset.colour === pick.colour));
    el.querySelector('[data-make]').setAttribute('aria-pressed', !!pick.make);
    el.querySelector('.na-look img').src = pick.make ? src : appIcon(pick.glyph, pick.colour);
    changed();
  };
  el.querySelectorAll('.na-pick button').forEach((b) => (b.onclick = () => (Object.assign(pick, b.dataset, { make: false }), look())));
  el.querySelector('[data-make]').onclick = () => ((pick.make = !pick.make), look());
  look();
}

const picture = (s, a) => (a.icon.made ? s.pics.get(`${a.id}:${a.icon.made}`) : null);
export function iconOf(desk, s, a, again) {
  if (!a.icon.made) return a.icon.waits ? 'making' : `new:${a.glyph}:${a.colour}`;
  const key = `${a.id}:${a.icon.made}`;
  if (!s.pics.has(key)) {
    s.pics.set(key, null);
    desk.api('/api/os/newapp/icon/get', { method: 'POST', body: { id: a.id } }).then((r) => {
      for (const k of s.pics.keys()) if (k.startsWith(`${a.id}:`)) s.pics.delete(k);
      s.pics.set(`${a.id}:${r.at}`, r.png);
      again();
    }).catch(() => setTimeout(() => (s.pics.delete(key), again()), 5000)); // away for a moment
  }
  return s.pics.get(key) ?? s.names.get(a.id) ?? 'making';
}
export const srcOf = (s, a) => picture(s, a) ?? (a.icon.made || a.icon.waits ? waitingIcon : appIcon(a.glyph, a.colour));
