// Kriya One → setup step 2 and Settings → Assistant → Name and brand: the assistant's name, the business, the logo.
import { confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { render, S, setS } from '../state.js';
import { busy, h, msg, say } from '../ui.js';

/** next: the setup's "Save and continue" (null in the settings: Save, then a repaint, which also redraws the header). */
export function brandCard(next) {
  const $name = h('input', { name: 'name', value: S.name || 'Kriya', maxlength: '40', required: true, 'aria-label': 'Assistant name' });
  const $org = h('input', { name: 'org', value: S.org || '', maxlength: '60', placeholder: 'e.g. Acme Bakes', 'aria-label': 'Business name' });
  const $file = h('input', { type: 'file', accept: 'image/svg+xml,.svg,image/png,image/jpeg,image/webp', 'aria-label': 'Logo' });
  const $prev = S.logo ? h('img', { class: 'logo-prev', src: S.logo, alt: 'Logo' }) : h('span', { class: 'muted small' }, 'No logo yet: the Kriya mark shows.');
  const $m = msg();
  const $save = h('button', { class: 'primary', type: 'submit' }, next ? 'Save and continue' : 'Save');
  const $rm = S.logo
    ? h('button', { type: 'button', 'data-act': 'logo-remove', onclick: async () => {
        if (!(await confirm({ title: 'Remove the logo?', message: 'The header and the app icon go back to the default. You can upload it again later.', ok: 'Remove', danger: true }))) return;
        busy($rm, async () => {
          try {
            setS(await api('/api/one/logo', undefined, 'DELETE'));
            // The repaint first (the card is drawn again without the logo), then the result.
            render();
            say($m, 'Logo removed.', 'ok');
          } catch (err) {
            say($m, err.message, 'err');
          }
        });
      } }, 'Remove logo')
    : null;
  return h(
    'form',
    {
      class: 'card',
      onsubmit: (e) => {
        e.preventDefault();
        busy($save, async () => {
          try {
            setS(await api('/api/one/brand', { name: $name.value, org: $org.value }));
            const f = $file.files?.[0];
            if (f) setS(await api('/api/one/logo', undefined, 'PUT', f));
            if (next) next();
            else (render(), say($m, 'Saved.', 'ok'));
          } catch (err) {
            say($m, err.message, 'err');
          }
        });
      },
    },
    h('h2', {}, 'Name and brand'),
    h('p', { class: 'muted small' }, 'What the assistant is called, and the business it works for. The panel, the sign-in page and the pages it designs wear them.'),
    h('div', { class: 'grid2' }, h('label', {}, 'Assistant name', $name), h('label', {}, h('span', {}, 'Business name ', h('span', { class: 'muted' }, '(optional)')), $org)),
    h('label', {}, 'Logo ', h('span', { class: 'muted' }, '(SVG up to 512 KB, or PNG, JPEG or WebP up to 2 MB)'), $file),
    h('div', { class: 'row' }, $prev, $rm),
    h('div', { class: 'row' }, $save),
    $m,
  );
}
