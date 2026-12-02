// Grounding on a desktop screenshot, the fallback when the accessibility tree has no element for what the agent
// wants (a game, a canvas, an app without AT-SPI): the `vision` services of the launchpad (the LocateAnything
// service: UPA_SERVICE_VISION_LIST, the default first, or UPA_SERVICE_VISION_URL/_TOKEN/_TIMEOUT_MS; LOCATE_URL +
// LOCATE_TOKEN override), POST /v1/locate with task "gui" → boxes in image pixels. The same API as the android-device
// and web-browser tools (tools/android-device/lib/vision.mjs).
import { randomUUID } from 'node:crypto';

const svcOf = (id, url, token, timeoutMs) => ({ id, url: String(url).trim().replace(/\/+$/, ''), headers: token ? { authorization: `Bearer ${token}` } : {}, timeoutMs: Number(timeoutMs) || 30000 });

export function visionService(env = process.env) {
  const override = (env.LOCATE_URL ?? '').trim();
  if (override) return svcOf('locate', override, env.LOCATE_TOKEN, 0);
  try {
    const raw = JSON.parse(env.UPA_SERVICE_VISION_LIST || '[]');
    const s = (Array.isArray(raw) ? raw : []).find((x) => x && /^https?:\/\//.test(x.url ?? ''));
    if (s) return svcOf(s.id, s.url, s.token, s.timeout_ms);
  } catch {}
  const url = (env.UPA_SERVICE_VISION_URL ?? '').trim();
  return url ? svcOf('vision', url, env.UPA_SERVICE_VISION_TOKEN, env.UPA_SERVICE_VISION_TIMEOUT_MS) : null;
}

/** [{x, y, box}] best first, in the image's pixels, or null (no service, or it failed). */
export async function locate(image, text, { mime = 'image/jpeg', env = process.env, fetchFn = fetch } = {}) {
  const svc = visionService(env);
  if (!svc) return null;
  const b = randomUUID().replace(/-/g, '');
  const fields = { task: 'gui', text, max_new_tokens: '600', temperature: '0' };
  const head = Object.entries(fields).map(([k, v]) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('');
  const body = Buffer.concat([Buffer.from(`${head}--${b}\r\nContent-Disposition: form-data; name="image"; filename="screen.${mime === 'image/png' ? 'png' : 'jpg'}"\r\nContent-Type: ${mime}\r\n\r\n`), image, Buffer.from(`\r\n--${b}--\r\n`)]);
  try {
    const res = await fetchFn(`${svc.url}/v1/locate`, { method: 'POST', body, headers: { ...svc.headers, 'content-type': `multipart/form-data; boundary=${b}` }, signal: AbortSignal.timeout(svc.timeoutMs) });
    if (!res.ok) return null;
    const items = (await res.json()).items ?? [];
    return items.flatMap((it) => {
      if (it.type === 'box') { const [x1, y1, x2, y2] = it.box; return [{ x: (x1 + x2) / 2, y: (y1 + y2) / 2, box: [x1, y1, x2, y2] }]; }
      if (it.type === 'point') return [{ x: it.point[0], y: it.point[1], box: null }];
      return [];
    });
  } catch {
    return null;
  }
}
