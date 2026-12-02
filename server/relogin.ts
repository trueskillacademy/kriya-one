import type http from 'node:http';

// Item 88 (b21): the panel's password page says why it is shown: a wrong password, a sign-in that ended while the
// window stayed open (Kriya Desktop overnight), or a Kriya Desktop pairing code that didn't work.

/** Where a page request without a valid session goes: /login, saying "ended" when the browser still sent a cookie. */
export function loginLocation(req: http.IncomingMessage, cookieName: string) {
  const had = (req.headers.cookie ?? '').split(/;\s*/).some((c) => c.startsWith(`${cookieName}=`) && c.length > cookieName.length + 1);
  return had ? '/login?expired=1' : '/login';
}

/** The line the password page shows for this request (null: none). */
export function loginNotice(url: URL): string | null {
  const q = url.searchParams;
  if (q.has('failed')) return 'That password is not right.';
  if (q.has('expired')) return 'Your sign-in to this assistant expired. Open it again from Kriya.';
  // Kriya One's Kriya Desktop pairing code (/one/pair, onedesktop.ts).
  if (q.has('pair')) return q.get('pair') === 'expired' ? 'That pairing code expired: make a new one in Kriya One settings → Kriya Desktop, or sign in with the password.' : q.get('pair') === 'slow_down' ? 'Too many tries: wait a minute, or sign in with the password.' : 'That pairing code is not right (or was used already): make a new one in Kriya One settings → Kriya Desktop, or sign in with the password.';
  return null;
}
