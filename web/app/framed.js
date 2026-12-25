// What a canvas item's frame loads and may use: the canvas pane (web/app/canvas.js) and Kriya Universe's Canvas
// (web/universe/panels/canvas.js).
import { imageViewer, isImage, pdfViewer } from '/ui/app/dom.js';

// What canvas content may use (the browser still asks the user for the microphone, camera, location…). Canvas pages
// and tool apps are sandboxed into an opaque origin of their own (web/canvasframe.js). The launchpad's agent iframe
// allows the same list (FRAME_ALLOW in launchpad/web/app.js): a frame only gets what its parent has.
export const FRAME_ALLOW = 'clipboard-read; clipboard-write; fullscreen; autoplay; microphone; camera; display-capture; geolocation; encrypted-media; picture-in-picture; web-share; screen-wake-lock';

// A PDF of this panel shows in the bundled pdf.js viewer (web/pdfview/): Kriya Desktop and some browsers have no PDF
// viewer of their own, and the frame would stay blank. An image of this panel shows in web/imageview.html (R22): at the
// frame's width, so a tall one scrolls, and the clicker's scroll reaches it (the browser's own image page is on the
// canvas origin, where nothing scrolls it). Both are this panel's origin (web/pagescroll.js scrolls them), also for a
// URL item that names this panel's origin in full (D18) and a /files?path= link.
export function viewable(url) {
  if (!url || /^\/\//.test(url)) return url;
  let u;
  try {
    u = new URL(url, location.href);
  } catch {
    return url;
  }
  if (u.origin !== location.origin || u.pathname.startsWith('/ui/')) return url;
  const file = u.pathname === '/files' ? u.searchParams.get('path') ?? '' : u.pathname;
  const name = decodeURIComponent(file.split('/').pop() ?? '');
  const own = u.pathname + u.search;
  if (/\.pdf$/i.test(file)) return pdfViewer(own, name);
  if (isImage(file)) return imageViewer(own, name);
  return url;
}
