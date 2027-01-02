// Windows: the voice engine needs a Microsoft component that Kriya may not pass on. One calm card, in the set-up and in
// Settings → Voice: what it is, Microsoft's own download, and "Check again", which goes on with the voice set-up.

/** needs: { component, download } from the server; onReady(answer): it is there now and the set-up runs. */
export function runtimeCard({ h, api, needs, onReady, windowVoice = false }) {
  const $m = h('p', { class: 'muted small', role: 'status' }, '');
  const check = async () => {
    $m.textContent = 'Checking…';
    try {
      const r = await api('/api/one/voice/native/check', {});
      if (!r.ok) return void ($m.textContent = 'It still isn’t there. Finish Microsoft’s installer, then check again.');
      $m.textContent = 'Found. Setting up voice…';
      onReady?.(r);
    } catch (err) {
      $m.textContent = `The check didn’t work: ${err.message}`;
    }
  };
  return h('div', { class: 'note', 'data-voice-runtime': '', 'data-key': 'voice-runtime' },
    h('p', {}, h('b', {}, 'Voice needs a free Microsoft component that this PC doesn’t have yet')),
    h('p', { class: 'small' }, `It is the ${needs.component}. Download it from Microsoft and open the file: Windows asks for permission. Then press “Check again”; Kriya needs no restart. ${windowVoice ? 'Until then voice runs in this window, and everything' : 'Everything'} else works as usual.`),
    h('div', { class: 'row' },
      h('a', { class: 'btn-link', href: needs.download, target: '_blank', rel: 'noopener' }, h('button', { type: 'button' }, 'Download from Microsoft')),
      h('button', { type: 'button', name: 'voice-runtime-check', onclick: check }, 'Check again')),
    $m);
}
