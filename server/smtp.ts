import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';

// A small SMTP submission client for the Gmail tool (mailbox.ts): implicit TLS (465) or plain (tests), EHLO,
// AUTH PLAIN, one message. Errors carry the server's reply, never what was sent (AUTH carries the password).

export class SmtpError extends Error {
  status: number;
  /** Nothing was accepted: it ended before the message was complete, or with the server's refusal. Else: it may have been sent. */
  refused: boolean;
  constructor(message: string, status = 502, refused = true) {
    super(message);
    this.status = status;
    this.refused = refused;
  }
}

export async function sendMail(o: { host: string; port: number; tls: boolean; user: string; password: string; from: string; to: string[]; raw: Buffer; timeoutMs?: number }) {
  const sock = await new Promise<net.Socket>((resolve, reject) => {
    const s = o.tls ? tls.connect({ host: o.host, port: o.port, servername: o.host }, () => resolve(s)) : net.connect({ host: o.host, port: o.port }, () => resolve(s));
    s.once('error', (e) => reject(new SmtpError(`cannot reach the mail server ${o.host}:${o.port} (${(e as NodeJS.ErrnoException).code ?? e.message})`)));
  });
  sock.setTimeout(o.timeoutMs ?? 60_000, () => sock.destroy(new Error('timed out')));
  let buf = '';
  let waiting: ((r: { code: number; text: string }) => void) | null = null;
  let gone: ((e: Error) => void) | null = null;
  let over = false; // the whole message is handed over
  sock.setEncoding('latin1');
  sock.on('data', (d: string) => {
    buf += d;
    // A full reply: lines "250-…" then a last "250 …".
    const m = buf.match(/(?:^|\r\n)(\d{3}) [^\r\n]*\r\n$/);
    if (m && waiting) {
      const text = buf.trim();
      buf = '';
      const w = waiting;
      waiting = null;
      w({ code: Number(m[1]), text: text.split('\r\n').map((l) => l.slice(4)).join(' ').slice(0, 300) });
    }
  });
  sock.on('error', () => {});
  sock.on('close', () => gone?.(new SmtpError('the mail server closed the connection', 502, !over)));
  const reply = () =>
    new Promise<{ code: number; text: string }>((resolve, reject) => {
      waiting = resolve;
      gone = reject;
      sock.emit('data', '');
    });
  const step = async (line: string | null, want: number, what: string) => {
    if (line !== null) sock.write(`${line}\r\n`);
    const r = await reply();
    if (Math.floor(r.code / 100) !== Math.floor(want / 100)) throw new SmtpError(`SMTP ${what} failed: ${r.code} ${r.text}`, r.code === 535 ? 401 : 502, !over || r.code >= 400);
    return r;
  };
  try {
    await step(null, 220, 'greeting');
    await step(`EHLO ${os.hostname().replace(/[^\w.-]/g, '') || 'kriya'}`, 250, 'EHLO');
    await step(`AUTH PLAIN ${Buffer.from(`\u0000${o.user}\u0000${o.password}`, 'utf8').toString('base64')}`, 235, 'login');
    await step(`MAIL FROM:<${o.from}>`, 250, 'MAIL FROM');
    for (const t of o.to) await step(`RCPT TO:<${t}>`, 250, `recipient ${t}`);
    await step('DATA', 354, 'DATA');
    // Dot-stuffing, CRLF line ends, and the end marker.
    const body = o.raw.toString('latin1').replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    sock.write(body.endsWith('\r\n') ? body : `${body}\r\n`, 'latin1');
    over = true;
    const done = await step('.', 250, 'sending');
    await step('QUIT', 221, 'QUIT').catch(() => {});
    return { accepted: o.to, reply: done.text };
  } finally {
    sock.destroy();
  }
}
