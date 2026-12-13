// Kriya One Lab control sidecar · nothing secret leaves it: env values become sha256 prefixes, text is scrubbed of
// tokens, keys and e-mail addresses before it is logged, returned or put in a report.
import crypto from 'node:crypto';

export const hash8 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 8);

/** { NAME: sha256[:8] } of an env (values never kept). */
export function envDigest(env) {
  const out = {};
  for (const k of Object.keys(env).sort()) out[k] = hash8(env[k]);
  return out;
}

const PATTERNS = [
  [/sk-[A-Za-z0-9_-]{8,}/g, 'sk-…'],
  [/sk-ant-[A-Za-z0-9_-]{8,}/g, 'sk-ant-…'],
  [/ya29\.[A-Za-z0-9_.-]{10,}/g, 'ya29.…'],
  [/\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})\b/g, 'jwt…'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, 'gh_…'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '<email>'],
  [/((?:token|secret|password|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*["']?)[^\s"',}]{6,}/gi, '$1…'],
];

/** The text with tokens, keys and e-mail addresses replaced. */
export function redactText(s) {
  let t = String(s ?? '');
  for (const [re, to] of PATTERNS) t = t.replace(re, to);
  return t;
}

/** A JSON value with every string redacted (and keys named like secrets dropped to "…"). */
export function redactJson(v) {
  if (typeof v === 'string') return redactText(v);
  if (Array.isArray(v)) return v.map(redactJson);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = /token|secret|password|cookie|credential|apikey|api_key|email/i.test(k) && typeof x === 'string' ? '…' : redactJson(x);
    return out;
  }
  return v;
}
