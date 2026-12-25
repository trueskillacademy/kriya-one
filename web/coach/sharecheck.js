// "Hide from screen sharing" in the Meeting Coach window: the desktop app's switch (window.kriyaDesktop.coachHide;
// desktop/coachwin.mjs keeps it) and "Check it", a preview of Kriya's own capture of the screen. The picture only goes
// into a <video> on this page: nothing records, saves or sends it, and it stops when the preview closes.
import { button, dialog, toggle } from '../kit/kit.js';
import { h } from '../kit/dom.js';
import { shareText } from './sharelib.js';

async function check(err, btn) {
  err.hidden = true;
  btn.disabled = true;
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const video = h('video', { autoplay: true, playsinline: true, 'aria-label': 'Your screen, as Kriya captures it' });
    video.muted = true;
    video.srcObject = stream;
    btn.disabled = false; // the focus comes back to it
    await dialog({
      title: 'What a capture of your screen shows',
      size: 'lg',
      body: [h('div', { class: 'coach-share-check' },
        h('p', {}, h('b', {}, 'If you can see this Meeting Coach window in the picture, it is not hidden.')),
        video,
        h('p', { class: 'coach-hint' }, 'This is Kriya’s own capture, not Zoom, Meet or Teams: check those with a test call. The picture stays in this window. It is not saved or sent, and it stops when you close this.'))],
      actions: [{ label: 'Close', value: true, variant: 'primary' }],
    });
  } catch {
    err.textContent = 'Kriya could not capture your screen, so it can’t check here. On a Mac, allow Kriya One in System Settings → Privacy & Security → Screen & System Audio Recording, then try again.';
    err.hidden = false;
  } finally {
    stream?.getTracks().forEach((t) => t.stop());
    btn.disabled = false;
  }
}

/** The section, empty and hidden until the desktop app says what it can do (a browser, an older app: stays so). */
export function shareSection(desk) {
  const el = h('div', { class: 'coach-share coach-wide', 'data-coach-share': '', hidden: true });
  desk?.coachHide?.().then((r) => {
    if (!r?.ok) return;
    el.hidden = false;
    if (!r.supported) return el.append(h('p', { class: 'coach-hint' }, shareText('linux', false)));
    const words = h('p', { class: 'coach-hint', role: 'status' }, shareText(desk.platform, r.on));
    const sw = toggle({
      label: 'Hide from screen sharing', name: 'hide-share', checked: r.on,
      onChange: async (on) => {
        if (!(await desk.coachHide(on))?.ok) throw new Error('not changed');
        words.textContent = shareText(desk.platform, on);
      },
    });
    const err = h('p', { class: 'coach-err', role: 'alert', hidden: true });
    const btn = button({ label: 'Check it', size: 'sm', icon: 'eye', attrs: { 'data-act': 'share-check' }, onClick: () => check(err, btn) });
    el.append(sw, words, btn, err);
  }).catch(() => {});
  return el;
}
