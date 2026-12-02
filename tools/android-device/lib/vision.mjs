// Grounding on a screenshot, the same services and API as the web-browser tool (tools/web-browser/lib/ground.mjs):
// the `vision` services of the launchpad's Settings → Services (UPA_SERVICE_VISION_LIST, the default first, or
// UPA_SERVICE_VISION_URL/_TOKEN/_TIMEOUT_MS; LOCATE_URL + LOCATE_TOKEN override), POST /v1/locate with task "gui", the
// screenshot and the description → boxes in image pixels (= device pixels: the PNG is the screen 1:1).
// The choice is per tool (state/grounding.json {choice}: a service id, "<id>+zoom" or "dom"), switched with
// device_grounding or the live view's dropdown. With none configured, or unreachable, device_act uses the UI dump.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE } from './device.mjs';

const svcOf = (id, label, url, token, timeoutMs) => ({
  id, label, name: String(label).replace(/\s*\([^)]*\)\s*$/, '').trim() || id, url: String(url).trim().replace(/\/+$/, ''),
  headers: token ? { authorization: `Bearer ${token}` } : {}, timeoutMs: Number(timeoutMs) || 30000,
});

export function visionServices(env = process.env) {
  const override = (env.LOCATE_URL ?? '').trim();
  if (override) return [svcOf('locate', 'LOCATE_URL', override, env.LOCATE_TOKEN, 0)];
  try {
    const raw = JSON.parse(env.UPA_SERVICE_VISION_LIST || '[]');
    const list = (Array.isArray(raw) ? raw : []).filter((s) => s && /^[a-z][a-z0-9_-]{0,31}$/.test(s.id) && /^https?:\/\//.test(s.url ?? ''))
      .map((s) => svcOf(s.id, s.label || s.id, s.url, s.token, s.timeout_ms));
    if (list.length) return list;
  } catch {}
  const url = (env.UPA_SERVICE_VISION_URL ?? '').trim();
  return url ? [svcOf('vision', 'Vision model', url, env.UPA_SERVICE_VISION_TOKEN, env.UPA_SERVICE_VISION_TIMEOUT_MS)] : [];
}

const choiceFile = () => path.join(STATE, 'grounding.json');
const readChoice = () => { try { return JSON.parse(fs.readFileSync(choiceFile(), 'utf8')).choice ?? null; } catch { return null; } };

/** {id, name, svc, zoom}: the chosen service (or the default; "dom" = the UI dump only). */
export function resolve(env = process.env) {
  const list = visionServices(env);
  const want = readChoice();
  if (want === 'dom') return { id: 'dom', name: 'UI text only', svc: null, zoom: false };
  if (typeof want === 'string') {
    const m = /^(.+?)(\+zoom)?$/.exec(want);
    const svc = list.find((s) => s.id === m[1]);
    if (svc) return { id: want, name: svc.name + (m[2] ? ' + zoom' : ''), svc, zoom: !!m[2] };
  }
  return list[0] ? { id: list[0].id, name: list[0].name, svc: list[0], zoom: false } : { id: 'dom', name: 'UI text only', svc: null, zoom: false };
}

export function options(env = process.env) {
  return [...visionServices(env).flatMap((s) => [{ id: s.id, name: s.name }, { id: `${s.id}+zoom`, name: `${s.name} + zoom` }]), { id: 'dom', name: 'UI text only' }];
}

export function setChoice(choice, env = process.env) {
  const id = String(choice ?? '').trim();
  if (!options(env).some((o) => o.id === id)) throw new Error(`unknown grounding "${id.slice(0, 40)}" (choices: ${options(env).map((o) => o.id).join(', ')})`);
  const tmp = `${choiceFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ choice: id, at: Date.now() }));
  fs.renameSync(tmp, choiceFile());
  return resolve(env);
}

const health = new Map();
async function healthy(svc) {
  const h = health.get(svc.url);
  if (h && Date.now() - h.at < 20000) return h.ok;
  const ok = await fetch(`${svc.url}/health`, { headers: svc.headers, signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
  health.set(svc.url, { at: Date.now(), ok });
  return ok;
}

/** "LocateAnything", "Holo + zoom", "UI text only", "LocateAnything (unreachable: UI text)". */
export async function groundingLine(env = process.env) {
  const r = resolve(env);
  if (!r.svc) return visionServices(env).length ? 'UI text only' : 'UI text only (no vision service configured)';
  return (await healthy(r.svc)) ? r.name : `${r.name} (unreachable: UI text)`;
}

/** Is a grounding service chosen and answering? */
export async function visionReady(env = process.env) {
  const r = resolve(env);
  return !!r.svc && (await healthy(r.svc));
}

/** Boxes for a description on a screenshot (PNG bytes, or JPEG with mime "image/jpeg"): [{x, y, box}] best first, in
 *  image pixels, or null (no service / it failed). */
export async function locate(png, text, env = process.env, { mime = 'image/png' } = {}) {
  const r = resolve(env);
  if (!r.svc || !(await healthy(r.svc))) return null;
  const b = randomUUID().replace(/-/g, '');
  const fields = { task: 'gui', text, max_new_tokens: '600', temperature: '0', ...(r.zoom ? { zoom: 'true' } : {}) };
  const head = Object.entries(fields).map(([k, v]) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('');
  const body = Buffer.concat([Buffer.from(`${head}--${b}\r\nContent-Disposition: form-data; name="image"; filename="screen.${mime === 'image/jpeg' ? 'jpg' : 'png'}"\r\nContent-Type: ${mime}\r\n\r\n`), png, Buffer.from(`\r\n--${b}--\r\n`)]);
  try {
    const res = await fetch(`${r.svc.url}/v1/locate`, { method: 'POST', body, headers: { ...r.svc.headers, 'content-type': `multipart/form-data; boundary=${b}` }, signal: AbortSignal.timeout(r.svc.timeoutMs * (r.zoom ? 2 : 1)) });
    if (!res.ok) return null;
    const items = (await res.json()).items ?? [];
    return items.flatMap((it) => {
      if (it.type === 'box') { const [x1, y1, x2, y2] = it.box; return [{ x: (x1 + x2) / 2, y: (y1 + y2) / 2, box: [x1, y1, x2, y2] }]; }
      if (it.type === 'point') return [{ x: it.point[0], y: it.point[1], box: null }];
      return [];
    });
  } catch {
    health.delete(r.svc.url);
    return null;
  }
}
