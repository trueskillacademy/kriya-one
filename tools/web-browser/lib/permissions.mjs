// Permission prompts (notifications, location, camera, microphone, clipboard): a headless browser must never sit on a
// prompt, so every one is decided up front. Default: denied. Per-site rules (browser_permissions) allow or deny one
// kind on one site; they live in state/permissions.json (the tool's data, so per agent) and are applied to the browser
// by the guard (lib/guard.mjs), the one long-lived connection: Chromium keeps a CDP permission override only while the
// connection that set it is open, and when that connection closes it resets EVERY override of the browser context,
// the guard's speaker-selection grant (the audio routing, lib/audio.mjs) included. So no other process sets one:
// before every verb an MCP server only waits for the guard to have applied the current rules
// (state/permissions-applied.json).
import fs from 'node:fs';
import path from 'node:path';
import { STATE, writeState } from './browser.mjs';

const FILE = path.join(STATE, 'permissions.json');
/** The kinds a rule names → Chromium's permission names. */
export const KINDS = {
  notifications: ['notifications'],
  geolocation: ['geolocation'],
  camera: ['camera'],
  microphone: ['microphone'],
  clipboard: ['clipboard-read', 'clipboard-write'],
};
const ALIASES = { location: 'geolocation', geo: 'geolocation', notification: 'notifications', push: 'notifications', mic: 'microphone', audio: 'microphone', video: 'camera', webcam: 'camera', 'clipboard-read': 'clipboard', 'clipboard-write': 'clipboard' };
export const kindOf = (k) => { const s = String(k ?? '').trim().toLowerCase(); return KINDS[s] ? s : ALIASES[s] ?? null; };

/** "example.test", "example.test:8443" from a site or URL. */
export function siteOf(s) {
  const t = String(s ?? '').trim();
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`).host.toLowerCase(); } catch { return null; }
}

export function rules() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')).rules ?? []; } catch { return []; }
}

/** Add, change or (setting "default") remove a rule. Returns the rules. */
export function setRule(site, kind, setting, extra = {}) {
  const s = siteOf(site), k = kindOf(kind);
  if (!s) throw new Error(`"${site}" is not a site`);
  if (!k) throw new Error(`unknown permission "${kind}" (one of ${Object.keys(KINDS).join(', ')})`);
  if (!['allow', 'deny', 'default'].includes(setting)) throw new Error('setting is allow, deny or default');
  const list = rules().filter((r) => !(r.site === s && r.permission === k));
  if (setting !== 'default') list.push({ site: s, permission: k, setting, ...extra, at: Date.now() });
  writeState(FILE, { rules: list });
  return list;
}

export const APPLIED = path.join(STATE, 'permissions-applied.json');
export const rulesKey = (list = rules()) => JSON.stringify(list);

/** The guard only: deny every kind for every site, then apply the rules, on its connection `b`. */
export async function setOverrides(b, list = rules()) {
  for (const names of Object.values(KINDS)) for (const name of names) await b.send('Browser.setPermission', { permission: { name }, setting: 'denied' }, 5000).catch(() => {});
  for (const r of list) {
    for (const name of KINDS[r.permission] ?? []) {
      for (const scheme of ['https', 'http']) {
        await b.send('Browser.setPermission', { permission: { name }, setting: r.setting === 'allow' ? 'granted' : 'denied', origin: `${scheme}://${r.site}` }, 5000).catch(() => {});
      }
    }
  }
}

const guardPid = () => {
  try {
    const pid = Number(fs.readFileSync(path.join(STATE, 'guard.pid'), 'utf8'));
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('guard.mjs') ? pid : null;
  } catch { return null; }
};
const appliedNow = (key, pid) => { try { const a = JSON.parse(fs.readFileSync(APPLIED, 'utf8')); return a.key === key && a.pid === pid; } catch { return false; } };

let applied = { pid: null, key: '' };
/** Before a verb (and after a rule changed): wait (≤ ms) until the running guard has applied the current rules. No
 *  guard (no browser yet): nothing to wait for, it applies them when it starts. Never sets an override itself. */
export async function applyPermissions(force = false, ms = 3000) {
  const key = rulesKey();
  for (const end = Date.now() + ms; ;) {
    const pid = guardPid();
    if (!pid) return;
    if (!force && applied.pid === pid && applied.key === key) return;
    if (appliedNow(key, pid)) { applied = { pid, key }; return; }
    if (Date.now() > end) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** A location rule with coordinates: the tab reports them (Emulation.setGeolocationOverride) while it is on that site. */
export async function applyLocation(tab, url) {
  const s = siteOf(url);
  const r = rules().find((x) => x.site === s && x.permission === 'geolocation' && x.setting === 'allow' && x.latitude != null);
  if (r) await tab.cmd('Emulation.setGeolocationOverride', { latitude: r.latitude, longitude: r.longitude, accuracy: 50 }).catch(() => {});
}

export function describe(list = rules()) {
  const rows = list.map((r) => `${r.site}: ${r.permission} ${r.setting === 'allow' ? 'allowed' : 'denied'}${r.latitude != null ? ` (at ${r.latitude},${r.longitude})` : ''}`);
  return `${rows.length ? rows.join('\n') : 'no site rules'}\nevery other site: ${Object.keys(KINDS).join(', ')} denied (never a prompt)`;
}
