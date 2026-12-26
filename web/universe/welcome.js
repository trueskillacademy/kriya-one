// The question at the end of setup (/welcome): Classic or OS view. The answer is kept by the server (osdesk.ts choose()),
// which asks once and only a new installation. The OS view's picture uses the real wallpaper and icons.
import { panelFetch } from '../panelauth.js';
import { paintWall } from './art.js';
import { iconHtml } from './icons.js';

const $ = (id) => document.getElementById(id);
$('o-icons').innerHTML = ['files', 'presentation', 'sheets', 'document', 'whiteboard', 'workforce', 'settings'].map(iconHtml).join('');
$('o-dock').innerHTML = ['files', 'presentation', 'sheets', 'document', 'whiteboard', 'workforce'].map(iconHtml).join('');

// The pictures are laid out at 1200 x 700 and made as large as their card.
const fit = () => {
  for (const m of document.querySelectorAll('.mini')) m.style.scale = String(m.parentElement.clientWidth / 1200);
};
new ResizeObserver(fit).observe(document.querySelector('.pic'));
fit();
const wall = () => paintWall($('wall'), 'valley', TSKit.isDark(), 1200, 700, 1);
wall();
addEventListener('ts-themechange', wall);

let busy = false;
async function pick(view) {
  if (busy) return;
  busy = true;
  $('problem').textContent = '';
  try {
    const r = await panelFetch('/api/os/choice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 409) return void location.replace('/'); // answered in another window
    if (!r.ok) throw new Error(j.error || `Kriya answered ${r.status}`);
  } catch (e) {
    busy = false;
    $('problem').textContent = `That did not work: ${e.message} Try again.`;
    return;
  }
  const shell = window.kriyaDesktop?.universe;
  // In the desktop app the OS view has a window of its own, and this one goes on to the chat.
  if (view === 'os' && shell) await Promise.resolve(shell.on?.(true, document.querySelector('#h-os').firstChild.textContent.trim())).then(() => shell.open()).catch(() => {});
  location.replace(view === 'os' && !shell ? '/universe' : '/');
}
for (const c of document.querySelectorAll('.card')) c.onclick = () => void pick(c.dataset.view);
