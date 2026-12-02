// The panel's calls to its server: this tab's name (ORIGIN) and api() (JSON in and out, the panel token, 401 → sign in).
import { panelFetch } from '/ui/panelauth.js';

// This tab's name to the server (x-upa-origin): what it queues comes back tagged with it, so a reply is read aloud
// only by the tab (or the phone's voice session) that asked, not by every panel that's open.
export const ORIGIN = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);

export async function api(path, body, method) {
  const r = await panelFetch(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'x-upa-origin': ORIGIN, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) location.href = '/login?expired=1'; // item 88: web/login.html asks the launchpad to sign in again
  if (!r.ok) throw Object.assign(new Error(j.error ?? `HTTP ${r.status}`), { status: r.status, body: j });
  return j;
}
