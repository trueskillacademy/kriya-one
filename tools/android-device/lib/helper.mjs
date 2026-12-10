// The host helper (host/android-helper.mjs) as the tool sees it: ANDROID_HELPER_URL (default
// http://host.docker.internal:6580) with ANDROID_HELPER_TOKEN (the tool's secret).
import { env } from './device.mjs';

export const helperUrl = () => {
  const raw = env('ANDROID_HELPER_URL', process.env.KRIYA_RUNTIME === 'native' ? 'http://127.0.0.1:6580' : 'http://host.docker.internal:6580').replace(/\/+$/, '');
  return process.env.KRIYA_RUNTIME === 'native' ? raw.replace(/^(https?:\/\/)host\.docker\.internal(?=[:/]|$)/i, '$1127.0.0.1') : raw;
};

export async function helper(p, method = 'GET', timeoutMs = 15000) {
  const tok = env('ANDROID_HELPER_TOKEN', '');
  if (!tok) throw new Error('no ANDROID_HELPER_TOKEN: the user puts the host helper\'s token in the agent\'s secrets (docs/APP-CANVAS.md)');
  let r;
  try {
    r = await fetch(`${helperUrl()}${p}`, { method, headers: { authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`the host helper at ${helperUrl()} does not answer (${e.cause?.code ?? e.name}): is it running on the host, and is its port allowed in the agent's settings → Network?`);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`host helper: ${j.error ?? `HTTP ${r.status}`}`);
  return j;
}

/** One line: "running · Android 17 · booted · 7.6 GB RAM · 31% CPU". */
export function statusLine(s) {
  const bits = [s.state];
  if (s.state === 'running') {
    bits.push(s.booted ? `Android ${s.android ?? '?'} booted` : 'booting');
    if (s.rss_mb) bits.push(`${(s.rss_mb / 1024).toFixed(1)} GB RAM`, `${s.cpu_pct}% CPU`);
    if (s.proxy) bits.push(`internet via the host proxy ${s.proxy}`);
  }
  if (s.boot_seconds) bits.push(`booted in ${s.boot_seconds}s`);
  if (s.error) bits.push(`error: ${s.error}`);
  return bits.join(' · ');
}
