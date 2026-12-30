import net from 'node:net';
import tls from 'node:tls';

// A small IMAP4rev1 client for the Gmail tool (mailbox.ts): byte-safe (literals both ways), one command at a time,
// responses parsed into values (atoms and quoted strings as strings, literals as Buffers, NIL as null, lists as
// arrays). Errors name the command by a label, never by its text: LOGIN's carries the password.

export type ImapValue = string | Buffer | null | ImapValue[];
export type Part = string | { literal: Buffer };
export type Untagged = ImapValue[];

export class ImapError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

type Raw = { text: string; lits: Buffer[] };
type Waiter = { tag: string; untagged: Untagged[]; done: (r: { status: string; text: string }) => void; fail: (e: Error) => void; cont: (() => void) | null };

/** Parse one response (its text with \0<n>\0 literal placeholders) into values. */
export function parseValues(r: Raw): ImapValue[] {
  const s = r.text;
  let i = 0;
  const list = (close: string | null): ImapValue[] => {
    const out: ImapValue[] = [];
    for (;;) {
      while (s[i] === ' ') i++;
      if (i >= s.length) return out;
      const c = s[i]!;
      if (close && c === close) return i++, out;
      if (c === '(') {
        i++;
        out.push(list(')'));
      } else if (c === '"') {
        i++;
        let v = '';
        while (i < s.length && s[i] !== '"') {
          if (s[i] === '\\') i++;
          v += s[i++];
        }
        i++;
        out.push(Buffer.from(v, 'latin1').toString('utf8'));
      } else if (c === '\u0000') {
        const end = s.indexOf('\u0000', i + 1);
        out.push(r.lits[Number(s.slice(i + 1, end))]!);
        i = end + 1;
      } else {
        let v = '';
        let depth = 0;
        while (i < s.length && (depth > 0 || (s[i] !== ' ' && s[i] !== ')' && s[i] !== '('))) {
          if (s[i] === '[') depth++;
          if (s[i] === ']') depth--;
          v += s[i++];
        }
        out.push(v.toUpperCase() === 'NIL' ? null : v);
      }
    }
  };
  return list(null);
}

/** A FETCH response's item list as a map (keys upper-cased; BODY.PEEK[x] answers as BODY[x]). */
export function fetchMap(u: Untagged): Map<string, ImapValue> | null {
  if (u[0] !== '*' || String(u[2]).toUpperCase() !== 'FETCH' || !Array.isArray(u[3])) return null;
  const m = new Map<string, ImapValue>();
  const l = u[3];
  for (let i = 0; i + 1 < l.length; i += 2) m.set(String(l[i]).toUpperCase(), l[i + 1]!);
  return m;
}

export const str = (v: ImapValue | undefined): string => (v === null || v === undefined ? '' : Buffer.isBuffer(v) ? v.toString('utf8') : Array.isArray(v) ? '' : v);

/** IMAP's modified UTF-7 for mailbox names (RFC 3501 §5.1.3). */
export function encodeMailbox(s: string): string {
  return s.replace(/&/g, '&-').replace(/[^\x20-\x7e]+/g, (run) => {
    const b = Buffer.alloc(run.length * 2);
    for (let k = 0; k < run.length; k++) b.writeUInt16BE(run.charCodeAt(k), k * 2);
    return `&${b.toString('base64').replace(/=+$/, '').replace(/\//g, ',')}-`;
  });
}
export function decodeMailbox(s: string): string {
  return s.replace(/&([^-]*)-/g, (_, b64: string) => {
    if (!b64) return '&';
    const b = Buffer.from(b64.replace(/,/g, '/'), 'base64');
    let out = '';
    for (let k = 0; k + 1 < b.length; k += 2) out += String.fromCharCode(b.readUInt16BE(k));
    return out;
  });
}

/** A string argument: quoted when it is plain ASCII, else a literal. */
export function arg(s: string): Part {
  if (/^[\x20-\x7e]*$/.test(s) && s.length < 900) return `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
  return { literal: Buffer.from(s, 'utf8') };
}
export const mailboxArg = (name: string) => arg(encodeMailbox(name));

export class ImapClient {
  caps = new Set<string>();
  closed = false;
  private sock!: net.Socket;
  private buf: Buffer = Buffer.alloc(0);
  private cur: { parts: string[]; lits: Buffer[]; need: number } | null = null;
  private n = 0;
  private waiter: Waiter | null = null;
  private greeting: ((r: Raw) => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  static async connect(o: { host: string; port: number; tls: boolean; timeoutMs?: number }): Promise<ImapClient> {
    const c = new ImapClient();
    const greeted = new Promise<Raw>((resolve) => (c.greeting = resolve));
    c.sock = await new Promise<net.Socket>((resolve, reject) => {
      const sock = o.tls ? tls.connect({ host: o.host, port: o.port, servername: o.host }, () => resolve(sock)) : net.connect({ host: o.host, port: o.port }, () => resolve(sock));
      sock.once('error', (e) => reject(new ImapError(`cannot reach the mail server ${o.host}:${o.port} (${(e as NodeJS.ErrnoException).code ?? e.message})`)));
    });
    c.sock.setTimeout(o.timeoutMs ?? 60_000, () => c.sock.destroy(new Error('timed out')));
    c.sock.on('data', (d: Buffer) => c.onData(d));
    c.sock.on('error', () => {});
    c.sock.on('close', () => {
      c.closed = true;
      c.waiter?.fail(new ImapError('the mail server closed the connection'));
      c.waiter = null;
    });
    let late: NodeJS.Timeout | undefined;
    const g = await Promise.race([greeted, new Promise<null>((r) => (late = setTimeout(() => r(null), o.timeoutMs ?? 30_000)))]);
    clearTimeout(late);
    if (!g || /^\* BYE/i.test(g.text)) {
      c.close();
      throw new ImapError('the mail server did not greet (or refused the connection)');
    }
    const caps = g.text.match(/\[CAPABILITY ([^\]]*)\]/i)?.[1];
    if (caps) c.caps = new Set(caps.toUpperCase().split(' '));
    else {
      const r = await c.command(['CAPABILITY'], 'CAPABILITY');
      for (const u of r.untagged) if (String(u[1]).toUpperCase() === 'CAPABILITY') c.caps = new Set(u.slice(2).map((x) => String(x).toUpperCase()));
    }
    return c;
  }

  get gmail() {
    return this.caps.has('X-GM-EXT-1');
  }

  async login(user: string, password: string) {
    const r = await this.command(['LOGIN', arg(user), arg(password)], 'login');
    const caps = r.text.match(/\[CAPABILITY ([^\]]*)\]/i)?.[1];
    if (caps) this.caps = new Set(caps.toUpperCase().split(' '));
    else {
      const c = await this.command(['CAPABILITY'], 'CAPABILITY');
      for (const u of c.untagged) if (String(u[1]).toUpperCase() === 'CAPABILITY') this.caps = new Set(u.slice(2).map((x) => String(x).toUpperCase()));
    }
  }

  private onData(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if (this.cur?.need) {
        if (this.buf.length < this.cur.need) return;
        this.cur.lits.push(this.buf.subarray(0, this.cur.need));
        this.cur.parts.push(`\u0000${this.cur.lits.length - 1}\u0000`);
        this.buf = this.buf.subarray(this.cur.need);
        this.cur.need = 0;
      }
      const nl = this.buf.indexOf('\r\n');
      if (nl < 0) return;
      const line = this.buf.subarray(0, nl).toString('latin1');
      this.buf = this.buf.subarray(nl + 2);
      this.cur ??= { parts: [], lits: [], need: 0 };
      const lm = line.match(/\{(\d+)\}$/);
      if (lm) {
        this.cur.parts.push(line.slice(0, -lm[0].length));
        this.cur.need = Number(lm[1]);
        if (this.cur.need === 0) {
          this.cur.lits.push(Buffer.alloc(0));
          this.cur.parts.push(`\u0000${this.cur.lits.length - 1}\u0000`);
        }
        continue;
      }
      this.cur.parts.push(line);
      const r: Raw = { text: this.cur.parts.join(''), lits: this.cur.lits };
      this.cur = null;
      this.handle(r);
    }
  }

  private handle(r: Raw) {
    if (this.greeting) {
      const g = this.greeting;
      this.greeting = null;
      return g(r);
    }
    const w = this.waiter;
    if (!w) return;
    if (r.text.startsWith('+')) return w.cont?.();
    if (r.text.startsWith('* ')) {
      w.untagged.push(parseValues(r));
      return;
    }
    const m = r.text.match(/^(\S+) (OK|NO|BAD)\s?(.*)$/i);
    if (m && m[1] === w.tag) {
      this.waiter = null;
      w.done({ status: m[2]!.toUpperCase(), text: m[3]! });
    }
  }

  /** Run one command (queued behind the others). `what` names it in errors. */
  command(parts: Part[], what: string): Promise<{ untagged: Untagged[]; text: string }> {
    const run = async () => {
      if (this.closed) throw new ImapError('the mail connection is closed');
      const tag = `g${++this.n}`;
      const pieces: (string | Buffer)[] = [];
      let line = `${tag}`;
      for (const p of parts) {
        if (typeof p === 'string') line += ` ${p}`;
        else {
          pieces.push(`${line} {${p.literal.length}}\r\n`, p.literal);
          line = '';
        }
      }
      pieces.push(`${line}\r\n`);
      return new Promise<{ untagged: Untagged[]; text: string }>((resolve, reject) => {
        const w: Waiter = {
          tag,
          untagged: [],
          cont: null,
          fail: reject,
          done: (r) => (r.status === 'OK' ? resolve({ untagged: w.untagged, text: r.text }) : reject(new ImapError(`IMAP ${what} failed: ${r.text.trim().slice(0, 200)}`, r.status === 'NO' ? 409 : 502))),
        };
        this.waiter = w;
        // Synchronising literals: each piece that ends in {n} waits for the server's "+".
        let k = 0;
        const next = () => {
          while (k < pieces.length) {
            const p = pieces[k++]!;
            this.sock.write(p);
            if (typeof p === 'string' && /\{\d+\}\r\n$/.test(p)) {
              w.cont = () => ((w.cont = null), next());
              return;
            }
          }
        };
        next();
      });
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.sock.write(`g${++this.n} LOGOUT\r\n`);
    } catch {}
    this.sock.end();
    setTimeout(() => this.sock.destroy(), 1000).unref();
  }
}
