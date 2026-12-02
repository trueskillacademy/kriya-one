// Can a URL canvas item show in the panel's iframe? A site that refuses to be framed (X-Frame-Options, CSP
// frame-ancestors) leaves the frame blank or on the browser's error page, and the panel can't look inside a
// cross-origin frame to tell. So the server asks the site once, when the item is shown (canvas.ts showPage), and the
// panel shows a card with "Open in a new tab" and "Show in the live browser" instead of a blank frame.

/** Why these response headers forbid framing by another site, or null when they allow it. */
export function frameBlock(headers: Headers | Record<string, string | undefined>): string | null {
  const get = (k: string) => (headers instanceof Headers ? headers.get(k) : (headers[k] ?? headers[k.toLowerCase()])) ?? '';
  const xfo = get('x-frame-options').trim().toLowerCase();
  if (xfo === 'deny') return 'the site sends X-Frame-Options: DENY';
  if (xfo === 'sameorigin') return 'the site sends X-Frame-Options: SAMEORIGIN';
  for (const policy of get('content-security-policy').split(',')) {
    const d = policy.split(';').map((x) => x.trim().toLowerCase()).find((x) => x.startsWith('frame-ancestors'));
    if (!d) continue;
    const sources = d.split(/\s+/).slice(1);
    // Any other site may frame it only with a wildcard (or a scheme source that matches every https/http site).
    if (!sources.some((s) => s === '*' || s === 'https:' || s === 'http:')) return `the site's Content-Security-Policy says frame-ancestors ${sources.join(' ') || "'none'"}`;
  }
  return null;
}

/** Ask the site (GET, following redirects, a few seconds at most). null: framing allowed, or the site didn't answer. */
export async function checkFrame(url: string, timeoutMs = 6000): Promise<string | null> {
  if (!/^https?:\/\//i.test(url)) return null; // this server's own pages
  try {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'text/html,*/*' } });
    void r.body?.cancel().catch(() => {});
    return frameBlock(r.headers);
  } catch {
    return null; // unreachable from the server (a private address the browser can reach): let the frame try
  }
}
