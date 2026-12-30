// A fake Microsoft for tests: the sign-in service (authorize with PKCE, device code, token, refresh) and the part of
// Graph the mail tool uses (/me, mailFolders, messages, $value, move, sendMail). One HTTP server on 127.0.0.1 plays both.
// No real app, account or token: everything is made up. A draft keeps its id when it is edited, as at Microsoft.
//
//   const ms = await startFakeMicrosoft({ address, tenant });   ms.url, ms.clientId
//   ms.add({ folder, from, to, subject, html | text, ... })      → the message
//   ms.approve(url) signs in at the authorize page (→ the redirect's address); ms.enter(code) types a device code
//   ms.calls (method, path, auth), ms.sent (parsed raw mail), ms.deny / ms.refreshError / ms.scopes script its answers
import crypto from 'node:crypto';
import http from 'node:http';

export const CLIENT_ID = '11111111-2222-4333-8444-555555555555';
const WELL = { inbox: 'Inbox', drafts: 'Drafts', sentitems: 'Sent Items', deleteditems: 'Deleted Items', junkemail: 'Junk Email', archive: 'Archive' };
const addr = (s) => {
  const m = String(s).match(/^\s*"?(.*?)"?\s*<([^>]+)>\s*$/);
  return { emailAddress: m ? { name: m[1], address: m[2] } : { name: String(s).trim(), address: String(s).trim() } };
};
const list = (s) => (s ? String(s).split(',').map(addr) : []);
const show = (l) => l.map((x) => (x.emailAddress.name && x.emailAddress.name !== x.emailAddress.address ? `${x.emailAddress.name} <${x.emailAddress.address}>` : x.emailAddress.address)).join(', ');

export async function startFakeMicrosoft({ address = 'owner@outlook.example.test', userId = crypto.randomUUID(), tenant = 'consumers' } = {}) {
  let n = 0;
  const s = {
    url: '', clientId: CLIENT_ID, address, userId, tenant, calls: [], sent: [], deleted: [], messages: [], folders: [], secrets: [],
    /** What the sign-in answers next: null = fine; else {error, error_description}. */
    deny: null, refreshError: null, down: false, scopes: 'User.Read Mail.ReadWrite Mail.Send', expiresIn: 3600, throttle: 0, /** How a sendMail ends: () => ({status} refused with it, {cut: true} taken and no answer, {take: true, status} both). */ onSend: null, devicePolls: 0, dropBcc: false,
    codes: new Map(), devices: new Map(), access: new Map(), refresh: new Set(),
  };
  for (const [w, name] of Object.entries(WELL)) s.folders.push({ id: `F-${w}`, displayName: name, well: w, parent: null });
  s.folders.push({ id: 'F-proj', displayName: 'Projects', well: null, parent: null }, { id: 'F-alpha', displayName: 'Alpha', well: null, parent: 'F-proj' });
  const mint = (k) => {
    const t = `fake-${k}-${crypto.randomBytes(18).toString('hex')}`;
    s.secrets.push(t);
    return t;
  };
  const folder = (f) => s.folders.find((x) => x.well === f || x.id === f);
  s.add = (m) => {
    const at = m.date ?? new Date(Date.UTC(2026, 9, 1, 8, 0, n));
    const r = {
      id: `AAkALg/${String(++n).padStart(4, '0')}+Immutable${'Q'.repeat(60)}=`, conversationId: m.conversation ?? `conv${n}`, internetMessageId: `<ms${n}@example.test>`,
      parentFolderId: (folder(m.folder ?? 'inbox')).id, isDraft: !!m.draft, isRead: !!m.read, hasAttachments: !!m.attachments?.length, receivedDateTime: at.toISOString(),
      from: m.from ? addr(m.from) : undefined, toRecipients: list(m.to ?? s.address), ccRecipients: list(m.cc), bccRecipients: list(m.bcc), replyTo: list(m.replyTo),
      subject: m.subject ?? '', body: m.html !== undefined ? { contentType: 'html', content: m.html } : { contentType: 'text', content: m.text ?? '' },
      flag: { flagStatus: m.starred ? 'flagged' : 'notFlagged' }, categories: m.categories ?? [], attachments: (m.attachments ?? []).map((a, i) => ({ id: `att${n}-${i}`, contentType: 'application/pdf', isInline: false, ...a })), changeKey: `ck${n}`,
    };
    s.messages.push(r);
    return r;
  };
  s.byId = (id) => s.messages.find((m) => m.id === id);
  const raw = (m) => {
    const b = 'fake_b';
    const head = [`From: ${m.from ? show([m.from]) : s.address}`, `To: ${show(m.toRecipients)}`, ...(m.ccRecipients.length ? [`Cc: ${show(m.ccRecipients)}`] : []), ...(m.bccRecipients.length && !s.dropBcc ? [`Bcc: ${show(m.bccRecipients)}`] : []), `Subject: ${m.subject}`, `Date: ${new Date(m.receivedDateTime).toUTCString()}`, `Message-ID: ${m.internetMessageId}`, ...(m.isDraft ? ['X-Unsent: 1'] : []), 'MIME-Version: 1.0'];
    const body = `Content-Type: text/${m.body.contentType === 'html' ? 'html' : 'plain'}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(m.body.content).toString('base64')}`;
    if (!m.attachments.length) return `${head.join('\r\n')}\r\n${body}\r\n`;
    return `${head.join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${b}"\r\n\r\n--${b}\r\n${body}\r\n${m.attachments.map((a) => `--${b}\r\nContent-Type: ${a.contentType}; name="${a.name}"\r\nContent-Disposition: attachment; filename="${a.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(a.data ?? '').toString('base64')}\r\n`).join('')}--${b}--\r\n`;
  };
  const parse = (text) => {
    const [h, ...rest] = text.split(/\r\n\r\n/);
    const get = (k) => h.replace(/\r\n[ \t]+/g, ' ').match(new RegExp(`^${k}: (.*)$`, 'im'))?.[1] ?? '';
    const dec = (v) => v.replace(/=\?UTF-8\?B\?([^?]*)\?=/gi, (_, b) => Buffer.from(b, 'base64').toString());
    const b64 = /^content-transfer-encoding: base64/im.test(h);
    const qp = b64 ? Buffer.from(rest.join(''), 'base64').toString() : rest.join('\r\n\r\n').replace(/=\r\n/g, '').replace(/(=[0-9A-F]{2})+/g, (x) => Buffer.from(x.replace(/=/g, ''), 'hex').toString());
    return { from: get('From'), to: get('To'), cc: get('Cc'), bcc: get('Bcc'), subject: dec(get('Subject')), text: qp, inReplyTo: get('In-Reply-To') };
  };
  const issue = () => {
    const a = mint('access');
    const r = mint('refresh');
    s.access.set(a, Date.now() + s.expiresIn * 1000);
    s.refresh.add(r);
    return { token_type: 'Bearer', access_token: a, refresh_token: r, expires_in: s.expiresIn, scope: s.scopes };
  };

  /** The person at Microsoft's page: signs in (or the page refuses, s.deny); where the browser goes next. */
  s.approve = async (url) => {
    const r = await fetch(url, { redirect: 'manual' });
    if (r.status !== 302) throw new Error(`authorize: ${r.status} ${await r.text()}`);
    return r.headers.get('location');
  };
  s.enter = (code) => {
    const d = [...s.devices.values()].find((x) => x.user === code);
    if (!d) throw new Error('no such code');
    d.ok = true;
  };

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const u = new URL(req.url, s.url);
    const p = decodeURIComponent(u.pathname);
    const auth = String(req.headers.authorization ?? '');
    s.calls.push({ method: req.method, path: p, query: Object.fromEntries(u.searchParams), body, prefer: req.headers.prefer });
    const json = (code, j, h = {}) => res.writeHead(code, { 'content-type': 'application/json', ...h }).end(j === undefined ? '' : JSON.stringify(j));
    if (s.down) return req.socket.destroy();
    const oauth = p.match(/^\/([\w-]+)\/oauth2\/v2\.0\/(authorize|devicecode|token)$/);
    if (oauth) {
      const q = oauth[2] === 'authorize' ? u.searchParams : new URLSearchParams(body);
      if (q.get('client_id') !== CLIENT_ID) return json(400, { error: 'unauthorized_client', error_description: 'AADSTS700016: Application not found.' });
      if (oauth[1] !== s.tenant) return json(400, { error: 'invalid_request', error_description: 'AADSTS50020: wrong kind of account.' });
      if (oauth[2] === 'authorize') {
        const back = new URL(q.get('redirect_uri'));
        if (back.hostname !== 'localhost' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) return json(400, { error: 'bad authorize' });
        back.searchParams.set('state', q.get('state'));
        if (s.deny) for (const [k, v] of Object.entries(s.deny)) back.searchParams.set(k, v);
        else {
          const code = mint('code');
          s.codes.set(code, { challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
          back.searchParams.set('code', code);
        }
        return res.writeHead(302, { location: back.href }).end();
      }
      if (oauth[2] === 'devicecode') {
        const d = { device: mint('device'), user: `FAKE${String(++n).padStart(4, '0')}`, ok: false };
        s.devices.set(d.device, d);
        return json(200, { device_code: d.device, user_code: d.user, verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 1 });
      }
      const g = q.get('grant_type');
      if (g === 'authorization_code') {
        const c = s.codes.get(q.get('code'));
        s.codes.delete(q.get('code'));
        const ok = c && c.redirect === q.get('redirect_uri') && crypto.createHash('sha256').update(q.get('code_verifier') ?? '').digest('base64url') === c.challenge;
        return ok ? json(200, issue()) : json(400, { error: 'invalid_grant', error_description: 'AADSTS70008: bad code' });
      }
      if (g === 'refresh_token') {
        if (s.refreshError) return json(400, s.refreshError);
        if (!s.refresh.delete(q.get('refresh_token'))) return json(400, { error: 'invalid_grant', error_description: 'AADSTS700082: expired' });
        return json(200, issue());
      }
      s.devicePolls++;
      if (s.deny) return json(400, s.deny);
      const d = s.devices.get(q.get('device_code'));
      return d?.ok ? json(200, issue()) : json(400, { error: 'authorization_pending' });
    }
    // ---- Graph
    if (!(s.access.get(auth.replace(/^Bearer /, '')) > Date.now())) return json(401, { error: { code: 'InvalidAuthenticationToken', message: 'expired' } });
    if (s.throttle > 0) return s.throttle--, json(429, { error: { code: 'TooManyRequests' } }, { 'retry-after': '0' });
    const missing = () => json(404, { error: { code: 'ErrorItemNotFound', message: 'gone' } });
    if (p === '/me') return json(200, { id: s.userId, mail: s.address, userPrincipalName: s.address, displayName: 'Owner' });
    if (p === '/me/sendMail') {
      const text = Buffer.from(body, 'base64').toString('utf8');
      const end = s.onSend?.() ?? {};
      if (end.status && !end.take) return json(end.status, { error: { code: 'FakeRefusal' } }, { 'retry-after': '0' });
      s.sent.push({ raw: text, ...parse(text) });
      s.add({ folder: 'sentitems', read: true, ...parse(text) });
      if (end.cut) return req.socket.destroy();
      return json(end.status ?? 202, undefined, { 'retry-after': '0' });
    }
    const fo = (f) => ({ id: f.id, displayName: f.displayName, parentFolderId: f.parent, ...(s.folders.some((c) => c.parent === f.id) ? { childFolders: s.folders.filter((c) => c.parent === f.id).map((c) => ({ id: c.id, displayName: c.displayName })) } : { childFolders: [] }) });
    if (p === '/me/mailFolders') return json(200, { value: s.folders.filter((f) => !f.parent).map(fo) });
    let m = p.match(/^\/me\/mailFolders\/([\w-]+)$/);
    if (m) return folder(m[1]) ? json(200, fo(folder(m[1]))) : missing();
    m = p.match(/^\/me(?:\/mailFolders\/([\w-]+))?\/messages$/);
    if (m && req.method === 'GET') {
      let l = s.messages.filter((x) => !m[1] || x.parentFolderId === folder(m[1])?.id);
      const q = Object.fromEntries(u.searchParams);
      if (q.$search && (q.$filter || q.$orderby || q.$skip)) return json(400, { error: { code: 'SearchWithFilter' } });
      if (q.$search) {
        const t = q.$search.replace(/^"|"$/g, '').toLowerCase();
        for (const w of t.split(/\s+/).filter((x) => x !== 'and')) {
          const [, k, v] = w.match(/^(from|to|subject|hasattachments):(.*)$/) ?? [];
          l = l.filter((x) => (k === 'from' ? show([x.from]).toLowerCase().includes(v) : k === 'subject' ? x.subject.toLowerCase().includes(v) : k === 'to' ? show(x.toRecipients).toLowerCase().includes(v) : k === 'hasattachments' ? String(x.hasAttachments) === v : `${x.subject} ${x.body.content} ${x.from ? show([x.from]) : ''}`.toLowerCase().includes(w)));
        }
      }
      for (const f of (q.$filter ?? '').split(' and ').filter(Boolean)) {
        if (/^isRead eq false$/.test(f)) l = l.filter((x) => !x.isRead);
        else if (/^flag\/flagStatus eq 'flagged'$/.test(f)) l = l.filter((x) => x.flag.flagStatus === 'flagged');
        else if (/^hasAttachments eq true$/.test(f)) l = l.filter((x) => x.hasAttachments);
        else if (/^conversationId eq '/.test(f)) l = l.filter((x) => x.conversationId === f.slice(19, -1));
        else if (/^receivedDateTime (ge|lt) /.test(f)) l = l.filter((x) => (f[17] === 'g' ? x.receivedDateTime >= f.slice(20) : x.receivedDateTime < f.slice(20)));
        else if (/^categories\/any\(c:c eq '/.test(f)) l = l.filter((x) => x.categories.includes(f.match(/'(.*)'/)[1]));
        else return json(400, { error: { code: 'ErrorInvalidFilter', message: f } });
      }
      l = [...l].sort((a, b) => (a.receivedDateTime < b.receivedDateTime ? 1 : -1));
      const skip = Number(q.$skip ?? 0);
      return json(200, { ...(q.$count ? { '@odata.count': l.length } : {}), value: l.slice(skip, skip + Number(q.$top ?? 10)) });
    }
    if (m && req.method === 'POST') {
      if (!/^text\/plain/.test(req.headers['content-type'] ?? '')) return json(400, { error: { code: 'fake: MIME only' } });
      const d = parse(Buffer.from(body, 'base64').toString('utf8'));
      return json(201, s.add({ folder: 'drafts', draft: true, read: true, ...d, conversation: s.messages.find((x) => x.internetMessageId === d.inReplyTo)?.conversationId }));
    }
    m = p.match(/^\/me\/messages\/(.+?)(\/\$value|\/move|\/attachments)?$/);
    const msg = m && s.byId(m[1]);
    if (!msg) return missing();
    if (m[2] === '/$value') return res.writeHead(200, { 'content-type': 'text/plain' }).end(raw(msg));
    if (m[2] === '/attachments') return json(200, { value: msg.attachments.map(({ data, ...a }) => ({ ...a, size: (data ?? '').length })) });
    if (m[2] === '/move') {
      msg.parentFolderId = folder(JSON.parse(body).destinationId).id;
      return json(201, msg);
    }
    if (req.method === 'PATCH') return Object.assign(msg, JSON.parse(body)), json(200, msg);
    if (req.method === 'DELETE') return s.deleted.push(msg.id), json(204);
    return json(200, msg);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.url = `http://127.0.0.1:${server.address().port}`;
  s.close = () => (server.closeAllConnections(), server.close());
  return s;
}
