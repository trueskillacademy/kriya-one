// A fake Gmail for tests: an IMAP server with Gmail's extensions (X-GM-EXT-1: X-GM-RAW search, X-GM-MSGID,
// X-GM-THRID, X-GM-LABELS, special-use folders) and an SMTP server that "sends" by putting the message in Sent, as
// Gmail does. Plain TCP on 127.0.0.1 (the tests set UPA_IMAP_TLS=0 / UPA_SMTP_TLS=0). One account.
// It records every command (minus LOGIN's and AUTH's arguments, so a test can grep it) and refuses EXPUNGE loudly.
//
//   const g = await startFakeGmail({ user, password, labels: ['Work'] });
//   g.add({ from, to, subject, text, html, attachments, labels, flags, ... })   → the message ({msgid, thrid, uid})
//   g.messages, g.sent (SMTP envelopes), g.commands, g.expunges, g.close()
import net from 'node:net';

const crlf = (s) => s.replace(/\r?\n/g, '\r\n');

/** Build an RFC 822 message (text, html, attachments: [{name, type, data}]). */
export function mime(m) {
  const id = m.messageId ?? `<${Math.random().toString(36).slice(2)}@example.test>`;
  const head = [
    `From: ${m.from}`,
    `To: ${m.to ?? 'Owner <owner@example.test>'}`,
    ...(m.cc ? [`Cc: ${m.cc}`] : []),
    `Subject: ${m.subject ?? ''}`,
    `Date: ${(m.date ?? new Date('2026-10-30T09:00:00Z')).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${id}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`] : []),
    'MIME-Version: 1.0',
  ];
  const textPart = m.text !== undefined ? `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: ${m.qp ? 'quoted-printable' : '8bit'}\r\n\r\n${crlf(m.text)}` : null;
  const htmlPart = m.html !== undefined ? `Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(m.html).toString('base64').replace(/.{76}/g, '$&\r\n')}` : null;
  let body;
  if (textPart && htmlPart) body = multipart('alternative', [textPart, htmlPart]);
  else body = textPart ?? htmlPart ?? 'Content-Type: text/plain\r\n\r\n';
  if (m.attachments?.length) {
    body = multipart('mixed', [body, ...m.attachments.map((a) => `Content-Type: ${a.type ?? 'application/octet-stream'}; name="${a.name}"\r\nContent-Disposition: attachment; filename="${a.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(a.data).toString('base64').replace(/.{76}/g, '$&\r\n')}`)]);
  }
  return Buffer.from(`${head.join('\r\n')}\r\n${body}\r\n`, 'utf8');
}

function multipart(kind, parts) {
  const b = `b_${kind}_${Math.random().toString(36).slice(2)}`;
  return `Content-Type: multipart/${kind}; boundary="${b}"\r\n\r\n${parts.map((p) => `--${b}\r\n${p}\r\n`).join('')}--${b}--`;
}

// ---------------------------------------------------------------- IMAP tokens

/** Parse a command's arguments: atoms (with [...] kept whole), "quoted", {literal} Buffers, (lists). */
function tokens(buf) {
  let i = 0;
  const s = buf;
  function list(close) {
    const out = [];
    for (;;) {
      while (i < s.length && s[i] === 0x20) i++;
      if (i >= s.length) return out;
      const c = s[i];
      if (c === close) return i++, out;
      if (c === 0x28) {
        i++;
        out.push(list(0x29));
      } else if (c === 0x22) {
        i++;
        let v = '';
        while (i < s.length && s[i] !== 0x22) {
          if (s[i] === 0x5c) i++;
          v += String.fromCharCode(s[i++]);
        }
        i++;
        out.push(Buffer.from(v, 'latin1').toString('utf8'));
      } else if (c === 0x00) {
        // a literal marker: \0<index>\0
        const end = s.indexOf(0x00, i + 1);
        out.push({ lit: Number(s.subarray(i + 1, end).toString()) });
        i = end + 1;
      } else {
        let v = '';
        let depth = 0;
        while (i < s.length && (depth > 0 || (s[i] !== 0x20 && s[i] !== 0x29 && s[i] !== 0x28))) {
          if (s[i] === 0x5b) depth++;
          if (s[i] === 0x5d) depth--;
          v += String.fromCharCode(s[i++]);
        }
        out.push(v);
      }
    }
  }
  return list(-1);
}

const quote = (s) => `"${String(s).replace(/[\\"]/g, (c) => `\\${c}`)}"`;
const mutf7 = (s) => s; // the fixtures use ASCII names

function imapDate(d) {
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${m}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

function headerOf(raw) {
  const s = raw.toString('latin1');
  const end = s.search(/\r?\n\r?\n/);
  return end < 0 ? s : s.slice(0, end);
}
function headerFields(raw, names) {
  const want = new Set(names.map((n) => n.toLowerCase()));
  const lines = headerOf(raw).split(/\r?\n/);
  const out = [];
  let keep = false;
  for (const l of lines) {
    if (/^[ \t]/.test(l)) {
      if (keep) out.push(l);
      continue;
    }
    keep = want.has(l.split(':')[0].toLowerCase());
    if (keep) out.push(l);
  }
  return Buffer.from(`${out.join('\r\n')}\r\n\r\n`, 'latin1');
}
const header = (raw, name) => {
  const m = headerOf(raw).replace(/\r?\n[ \t]+/g, ' ').match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'im'));
  return m ? m[1] : '';
};

// ---------------------------------------------------------------- the server

export async function startFakeGmail({ user = 'owner@example.test', password = 'pw', labels = ['Work', 'Receipts'], plain = false } = {}) {
  // plain: another mail server, without Gmail's extensions. hooks.onData() says how a message handed over ends:
  // {reply: '550 …'} refused, {cut: true} taken and no answer, {wait: ms} before the answer. hooks.refuse: {RCPT: '550 …'}.
  const EXT = plain ? '' : ' X-GM-EXT-1';
  const hooks = { onData: null, refuse: {} };
  const messages = [];
  const sent = [];
  const commands = [];
  const expunges = [];
  const userLabels = new Set(labels);
  let nextUid = 100;
  let nextGm = 1_700_000_000_000_000_000n;

  const add = (m) => {
    const raw = Buffer.isBuffer(m) ? m : m.raw ?? mime(m);
    const msgid = String(nextGm += 7n);
    const replyTo = header(raw, 'In-Reply-To').trim();
    const parent = replyTo && messages.find((x) => header(x.raw, 'Message-ID').trim() === replyTo);
    const rec = {
      uid: nextUid++,
      msgid,
      thrid: m.thrid ?? parent?.thrid ?? msgid,
      raw,
      labels: new Set(m.labels ?? ['\\Inbox']),
      flags: new Set(m.flags ?? []),
      date: m.date ?? new Date('2026-10-30T09:00:00Z'),
      trash: false,
      spam: !!m.spam,
    };
    for (const l of rec.labels) if (!l.startsWith('\\')) userLabels.add(l);
    messages.push(rec);
    return rec;
  };

  const SYSTEM = [
    { name: 'INBOX', attrs: ['\\HasNoChildren'], has: (m) => !m.trash && !m.spam && m.labels.has('\\Inbox') },
    { name: '[Gmail]', attrs: ['\\HasChildren', '\\Noselect'], has: () => false },
    { name: '[Gmail]/All Mail', attrs: ['\\HasNoChildren', '\\All'], has: (m) => !m.trash && !m.spam },
    { name: '[Gmail]/Drafts', attrs: ['\\HasNoChildren', '\\Drafts'], has: (m) => !m.trash && m.labels.has('\\Draft') },
    { name: '[Gmail]/Sent Mail', attrs: ['\\HasNoChildren', '\\Sent'], has: (m) => !m.trash && m.labels.has('\\Sent') },
    { name: '[Gmail]/Starred', attrs: ['\\HasNoChildren', '\\Flagged'], has: (m) => !m.trash && m.flags.has('\\Flagged') },
    { name: '[Gmail]/Important', attrs: ['\\HasNoChildren', '\\Important'], has: (m) => !m.trash && m.labels.has('\\Important') },
    { name: '[Gmail]/Bin', attrs: ['\\HasNoChildren', '\\Trash'], has: (m) => m.trash },
    { name: '[Gmail]/Spam', attrs: ['\\HasNoChildren', '\\Junk'], has: (m) => m.spam && !m.trash },
  ];
  const boxes = () => [...SYSTEM, ...[...userLabels].map((l) => ({ name: l, attrs: ['\\HasNoChildren'], has: (m) => !m.trash && m.labels.has(l) }))];
  const box = (name) => boxes().find((b) => (b.name.toUpperCase() === 'INBOX' ? name.toUpperCase() === 'INBOX' : b.name === name));
  const inBox = (b) => messages.filter((m) => b.has(m)).sort((x, y) => x.uid - y.uid);

  function rawSearch(m, q) {
    const words = q.match(/(?:[^\s"]+:)?"[^"]*"|\S+/g) ?? [];
    const head = (n) => header(m.raw, n).toLowerCase();
    const body = m.raw.toString('utf8').toLowerCase();
    return words.every((w0) => {
      const w = w0.toLowerCase().replace(/"/g, '');
      const [k, v] = w.includes(':') ? [w.slice(0, w.indexOf(':')), w.slice(w.indexOf(':') + 1)] : ['', w];
      switch (k) {
        case 'from': return head('From').includes(v);
        case 'to': return head('To').includes(v) || head('Cc').includes(v);
        case 'subject': return head('Subject').includes(v);
        case 'is': return v === 'unread' ? !m.flags.has('\\Seen') : v === 'read' ? m.flags.has('\\Seen') : v === 'starred' ? m.flags.has('\\Flagged') : false;
        case 'has': return v === 'attachment' ? /content-disposition:\s*attachment/i.test(body) : false;
        case 'label': return [...m.labels].some((l) => l.toLowerCase() === v);
        case 'in': return v === 'inbox' ? m.labels.has('\\Inbox') : v === 'anywhere' || false;
        default: return head('Subject').includes(v) || body.includes(v);
      }
    });
  }

  function search(list, args) {
    let out = list;
    for (let i = 0; i < args.length; i++) {
      const a = typeof args[i] === 'string' ? args[i].toUpperCase() : args[i];
      if (a === 'CHARSET') i++;
      else if (a === 'ALL') continue;
      else if (a === 'UNSEEN') out = out.filter((m) => !m.flags.has('\\Seen'));
      else if (a === 'X-GM-RAW' || a === 'TEXT') {
        const v = String(args[++i]);
        out = out.filter((m) => rawSearch(m, v));
      } else if (a === 'X-GM-MSGID') {
        const v = String(args[++i]);
        out = out.filter((m) => m.msgid === v);
      } else if (a === 'X-GM-THRID') {
        const v = String(args[++i]);
        out = out.filter((m) => m.thrid === v);
      }
      else throw new Error(`unsupported search key ${a}`);
    }
    return out;
  }

  const inSet = (set, uid) => String(set).split(',').some((r) => {
    const [a, b] = r.split(':');
    const lo = a === '*' ? Infinity : Number(a);
    const hi = b === undefined ? lo : b === '*' ? Infinity : Number(b);
    return uid >= Math.min(lo, hi) && uid <= Math.max(lo, hi);
  });

  function fetchItems(m, items, seq) {
    const parts = [];
    const lits = [];
    for (const raw of items) {
      const it = raw.toUpperCase();
      if (it === 'UID') parts.push(`UID ${m.uid}`);
      else if (it === 'FLAGS') parts.push(`FLAGS (${[...m.flags].join(' ')})`);
      else if (it === 'INTERNALDATE') parts.push(`INTERNALDATE "${imapDate(m.date)}"`);
      else if (it === 'RFC822.SIZE') parts.push(`RFC822.SIZE ${m.raw.length}`);
      else if (it === 'X-GM-MSGID') parts.push(`X-GM-MSGID ${m.msgid}`);
      else if (it === 'X-GM-THRID') parts.push(`X-GM-THRID ${m.thrid}`);
      else if (it === 'X-GM-LABELS') parts.push(`X-GM-LABELS (${[...m.labels].filter((l) => l !== '\\Draft' || true).map(quote).join(' ')})`);
      else {
        const b = raw.match(/^BODY(?:\.PEEK)?\[([^\]]*)\](?:<(\d+)\.(\d+)>)?$/i);
        if (!b) throw new Error(`unsupported fetch item ${raw}`);
        const sec = b[1].toUpperCase();
        let data;
        if (sec === '') data = m.raw;
        else if (sec === 'HEADER') data = Buffer.from(`${headerOf(m.raw)}\r\n\r\n`, 'latin1');
        else if (sec.startsWith('HEADER.FIELDS')) data = headerFields(m.raw, sec.match(/\(([^)]*)\)/)[1].split(/\s+/));
        else throw new Error(`unsupported section ${sec}`);
        let key = `BODY[${b[1]}]`;
        if (b[2] !== undefined) {
          data = data.subarray(Number(b[2]), Number(b[2]) + Number(b[3]));
          key += `<${b[2]}>`;
        }
        if (!/PEEK/i.test(raw)) m.flags.add('\\Seen');
        lits.push(data);
        parts.push(`${key} {${data.length}}\r\n\u0000${lits.length - 1}\u0000`);
      }
    }
    // Assemble: text with literal placeholders swapped for the bytes.
    const text = `* ${seq} FETCH (${parts.join(' ')})\r\n`;
    const chunks = [];
    let rest = text;
    for (;;) {
      const at = rest.indexOf('\u0000');
      if (at < 0) break;
      const end = rest.indexOf('\u0000', at + 1);
      chunks.push(Buffer.from(rest.slice(0, at), 'utf8'), lits[Number(rest.slice(at + 1, end))]);
      rest = rest.slice(end + 1);
    }
    chunks.push(Buffer.from(rest, 'utf8'));
    return Buffer.concat(chunks);
  }

  function session(sock) {
    let buf = Buffer.alloc(0);
    let authed = false;
    let selected = null;
    let pending = null; // a command waiting for a literal: {head: Buffer[], lits: Buffer[], need}
    const out = (s) => sock.write(s);
    out(`* OK [CAPABILITY IMAP4rev1${EXT} UIDPLUS MOVE SPECIAL-USE] Fake Gmail ready\r\n`);

    function run(line, lits) {
      const t = tokens(line);
      const tag = t[0];
      let cmd = String(t[1] ?? '').toUpperCase();
      let args = t.slice(2).map(function lit(x) {
        return Array.isArray(x) ? x.map(lit) : x && typeof x === 'object' && 'lit' in x ? lits[x.lit] : x;
      });
      const shown = cmd === 'LOGIN' || cmd === 'AUTHENTICATE' ? `${tag} ${cmd} ***` : line.toString('latin1').replace(/\u0000\d+\u0000/g, '{literal}');
      commands.push(shown);
      const ok = (s = 'done') => out(`${tag} OK ${cmd} ${s}\r\n`);
      const no = (s) => out(`${tag} NO ${s}\r\n`);
      const bad = (s) => out(`${tag} BAD ${s}\r\n`);
      let uidMode = false;
      if (cmd === 'UID') {
        uidMode = true;
        cmd = String(args[0]).toUpperCase();
        args = args.slice(1);
      }
      try {
        if (cmd === 'CAPABILITY') return out(`* CAPABILITY IMAP4rev1${EXT} UIDPLUS MOVE SPECIAL-USE\r\n`), ok();
        if (cmd === 'NOOP' || cmd === 'ID' || cmd === 'ENABLE') return ok();
        if (cmd === 'LOGOUT') return out('* BYE bye\r\n'), ok(), sock.end();
        if (cmd === 'LOGIN') {
          if (String(args[0]) === user && String(args[1]) === password) return (authed = true), ok();
          return no('[AUTHENTICATIONFAILED] Invalid credentials (Failure)');
        }
        if (!authed) return bad('not logged in');
        if (cmd === 'LIST') {
          for (const b of boxes()) out(`* LIST (${b.attrs.join(' ')}) "/" ${quote(mutf7(b.name))}\r\n`);
          return ok();
        }
        if (cmd === 'SELECT' || cmd === 'EXAMINE') {
          const b = box(String(args[0]));
          if (!b || b.attrs.includes('\\Noselect')) return no(`[NONEXISTENT] Unknown Mailbox: ${args[0]}`);
          selected = b;
          const n = inBox(b).length;
          out(`* FLAGS (\\Answered \\Flagged \\Draft \\Deleted \\Seen)\r\n* ${n} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 7] UIDs valid\r\n* OK [UIDNEXT ${nextUid}] next\r\n`);
          return ok(cmd === 'SELECT' ? '[READ-WRITE] selected' : '[READ-ONLY] examined');
        }
        if (cmd === 'APPEND') {
          const b = box(String(args[0]));
          if (!b) return no('[TRYCREATE] no such mailbox');
          const flags = Array.isArray(args[1]) ? args[1].map(String) : [];
          const raw = args.at(-1);
          const labels = b.name === '[Gmail]/Drafts' ? ['\\Draft'] : b.name === '[Gmail]/Sent Mail' ? ['\\Sent'] : b.name === 'INBOX' ? ['\\Inbox'] : b.attrs.includes('\\All') ? [] : [b.name];
          const rec = add({ raw: Buffer.from(raw), labels, flags, date: new Date() });
          return ok(`[APPENDUID 7 ${rec.uid}]`);
        }
        if (cmd === 'EXPUNGE' || cmd === 'CLOSE') {
          if (cmd === 'EXPUNGE') expunges.push(selected?.name);
          return ok();
        }
        if (!selected) return bad('no mailbox selected');
        const list = inBox(selected);
        if (cmd === 'SEARCH') {
          const found = search(list, args);
          out(`* SEARCH${found.map((m) => ` ${uidMode ? m.uid : list.indexOf(m) + 1}`).join('')}\r\n`);
          return ok();
        }
        const set = String(args[0]);
        const target = list.filter((m, i) => (uidMode ? inSet(set, m.uid) : inSet(set, i + 1)));
        if (cmd === 'FETCH') {
          const items = Array.isArray(args[1]) ? args[1].map(String) : [String(args[1])];
          if (!items.some((x) => x.toUpperCase() === 'UID')) items.unshift('UID');
          for (const m of target) out(fetchItems(m, items, list.indexOf(m) + 1));
          return ok();
        }
        if (cmd === 'STORE') {
          const op = String(args[1]).toUpperCase();
          const vals = (Array.isArray(args[2]) ? args[2] : [args[2]]).map(String);
          for (const m of target) {
            if (op.startsWith('+FLAGS')) vals.forEach((v) => m.flags.add(v));
            else if (op.startsWith('-FLAGS')) vals.forEach((v) => m.flags.delete(v));
            else if (op.startsWith('+X-GM-LABELS')) vals.forEach((v) => (m.labels.add(v), v.startsWith('\\') || userLabels.add(v)));
            else if (op.startsWith('-X-GM-LABELS')) vals.forEach((v) => m.labels.delete(v));
            else return bad(`unsupported store ${op}`);
            if (m.flags.has('\\Deleted')) expunges.push(`\\Deleted set on ${m.uid}`);
          }
          return ok();
        }
        if (cmd === 'MOVE' || cmd === 'COPY') {
          const b = box(String(args[1]));
          if (!b) return no('[TRYCREATE] no such mailbox');
          for (const m of target) {
            if (b.attrs.includes('\\Trash')) m.trash = true;
            else if (b.name === 'INBOX') m.labels.add('\\Inbox');
            else if (!b.attrs.some((a) => /\\(All|Sent|Drafts|Flagged|Important|Junk)/.test(a))) m.labels.add(b.name);
          }
          return ok();
        }
        return bad(`unknown command ${cmd}`);
      } catch (e) {
        return bad(e.message);
      }
    }

    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (pending?.need) {
          if (buf.length < pending.need) return;
          pending.lits.push(buf.subarray(0, pending.need));
          pending.head.push(Buffer.from(`\u0000${pending.lits.length - 1}\u0000`));
          buf = buf.subarray(pending.need);
          pending.need = 0;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.subarray(0, nl);
        buf = buf.subarray(nl + 2);
        const lm = line.toString('latin1').match(/\{(\d+)(\+?)\}$/);
        pending ??= { head: [], lits: [], need: 0 };
        if (lm) {
          pending.head.push(line.subarray(0, line.length - lm[0].length));
          pending.need = Number(lm[1]);
          if (!lm[2]) out('+ go ahead\r\n');
          continue;
        }
        pending.head.push(line);
        const full = Buffer.concat(pending.head);
        const lits = pending.lits;
        pending = null;
        run(full, lits);
      }
    });
    sock.on('error', () => {});
  }

  // ---------------------------------------------------------------- SMTP
  function smtp(sock) {
    let buf = '';
    let authed = false;
    let env = null;
    let data = null;
    const out = (s) => sock.write(`${s}\r\n`);
    out('220 fake-gmail ESMTP ready');
    sock.setEncoding('latin1');
    sock.on('data', (d) => {
      buf += d;
      for (;;) {
        if (data !== null) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          const body = (data + buf.slice(0, end + 2)).replace(/^\.\./gm, '.');
          buf = buf.slice(end + 5);
          data = null;
          const raw = Buffer.from(body, 'latin1');
          const end_ = hooks.onData?.() ?? {};
          if (end_.reply) {
            env = null;
            out(end_.reply);
            continue;
          }
          sent.push({ ...env, raw });
          add({ raw, labels: ['\\Sent'], flags: ['\\Seen'], date: new Date() });
          env = null;
          if (end_.cut) return void sock.destroy();
          setTimeout(() => out('250 2.0.0 OK queued'), end_.wait ?? 0);
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const verb = line.split(' ')[0].toUpperCase();
        commands.push(`SMTP ${verb === 'AUTH' ? 'AUTH ***' : line}`);
        if (verb === 'EHLO' || verb === 'HELO') out('250-fake-gmail at your service\r\n250-SIZE 35882577\r\n250-8BITMIME\r\n250 AUTH LOGIN PLAIN');
        else if (verb === 'AUTH') {
          const [, mech, arg] = line.split(' ');
          if (mech?.toUpperCase() !== 'PLAIN' || !arg) out('504 only AUTH PLAIN with an initial response');
          else {
            const [, u, p] = Buffer.from(arg, 'base64').toString('utf8').split('\u0000');
            if (u === user && p === password) (authed = true), out('235 2.7.0 Accepted');
            else out('535 5.7.8 Username and Password not accepted');
          }
        } else if (verb === 'MAIL') {
          if (!authed) out('530 5.7.0 Authentication Required');
          else (env = { from: line.match(/<([^>]*)>/)?.[1] ?? '', to: [] }), out('250 2.1.0 OK');
        } else if (verb === 'RCPT') {
          if (hooks.refuse.RCPT) out(hooks.refuse.RCPT);
          else if (!env) out('503 5.5.1 MAIL first');
          else env.to.push(line.match(/<([^>]*)>/)?.[1] ?? ''), out('250 2.1.5 OK');
        } else if (verb === 'DATA') {
          if (!env?.to.length) out('503 5.5.1 RCPT first');
          else (data = ''), out('354 Go ahead');
        } else if (verb === 'QUIT') out('221 2.0.0 closing'), sock.end();
        else if (verb === 'RSET') (env = null), out('250 OK');
        else if (verb === 'NOOP') out('250 OK');
        else out('502 5.5.1 Unrecognized command');
      }
    });
    sock.on('error', () => {});
  }

  const sockets = new Set();
  const track = (fn) => (s) => (sockets.add(s), s.on('close', () => sockets.delete(s)), fn(s));
  const imapSockets = new Set();
  const imapServer = net.createServer(track((s) => (imapSockets.add(s), session(s))));
  const smtpServer = net.createServer(track(smtp));
  await new Promise((r) => imapServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => smtpServer.listen(0, '127.0.0.1', r));
  return {
    imapPort: imapServer.address().port,
    smtpPort: smtpServer.address().port,
    messages, sent, commands, expunges, add, hooks,
    dropImap: () => imapSockets.forEach((s) => (s.destroy(), imapSockets.delete(s))),
    byMsgid: (id) => messages.find((m) => m.msgid === String(id)),
    close() {
      for (const s of sockets) s.destroy();
      imapServer.close();
      smtpServer.close();
    },
  };
}
