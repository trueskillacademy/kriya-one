// A fake Telegram Bot API for tests (server/telegram.ts): getMe, deleteWebhook, getUpdates (long polling: held until an
// update is queued or the timeout), sendMessage, sendChatAction, sendDocument (multipart), getFile and the file
// download path. No real bot, no real token: TOKEN below is made up. Every request's path is recorded, so a test can
// check what was asked, and `sent` keeps what the bot sent.
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmno';
export const OTHER_TOKEN = '987654321:AAAnotherFakeTokenForTests_zyxwvutsrqp';

export type Sent = { method: string; chat_id: number; text?: string; parse_mode?: string; caption?: string; file?: { name: string; bytes: number } };

export async function fakeTelegram(opts: { username?: string } = {}) {
  const updates: any[] = [];
  const waiters: (() => void)[] = [];
  const sent: Sent[] = [];
  const paths: string[] = [];
  const files = new Map<string, Buffer>();
  const failNext: { method: string; code: number; description: string; retry_after?: number }[] = [];
  let nextUpdate = 1;
  let nextMessage = 100;
  let tokens = new Set([TOKEN, OTHER_TOKEN]);

  const reply = (res: http.ServerResponse, status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

  const readBody = (req: http.IncomingMessage) =>
    new Promise<Buffer>((resolve) => {
      const c: Buffer[] = [];
      req.on('data', (d) => c.push(d));
      req.on('end', () => resolve(Buffer.concat(c)));
    });

  const srv = http.createServer(async (req, res) => {
    paths.push(req.url!);
    const file = req.url!.match(/^\/file\/bot([^/]+)\/(.+)$/);
    if (file) {
      if (!tokens.has(file[1]!)) return reply(res, 401, { ok: false, error_code: 401, description: 'Unauthorized' });
      const data = files.get(decodeURIComponent(file[2]!));
      return data ? res.writeHead(200).end(data) : reply(res, 404, { ok: false, error_code: 404, description: 'Not Found' });
    }
    const m = req.url!.match(/^\/bot([^/]+)\/(\w+)$/);
    if (!m) return reply(res, 404, { ok: false, error_code: 404, description: 'Not Found' });
    const [, token, method] = m as unknown as [string, string, string];
    if (!tokens.has(token)) return reply(res, 401, { ok: false, error_code: 401, description: 'Unauthorized' });
    const raw = await readBody(req);
    let body: any = {};
    const type = String(req.headers['content-type'] ?? '');
    if (type.startsWith('application/json')) body = JSON.parse(raw.toString('utf8') || '{}');
    else if (type.startsWith('multipart/form-data')) body = await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData();
    const f = failNext.findIndex((x) => x.method === method);
    if (f >= 0) {
      const x = failNext.splice(f, 1)[0]!;
      return reply(res, x.code, { ok: false, error_code: x.code, description: x.description, ...(x.retry_after ? { parameters: { retry_after: x.retry_after } } : {}) });
    }
    switch (method) {
      case 'getMe':
        return reply(res, 200, { ok: true, result: { id: token === TOKEN ? 123456789 : 987654321, is_bot: true, first_name: 'Kriya Test Bot', username: opts.username ?? 'kriya_test_bot' } });
      case 'deleteWebhook':
        return reply(res, 200, { ok: true, result: true });
      case 'getUpdates': {
        const offset = Number(body.offset ?? 0);
        const take = () => updates.filter((u) => u.update_id >= offset);
        if (!take().length && Number(body.timeout) > 0) {
          await new Promise<void>((r) => {
            const t = setTimeout(r, Number(body.timeout) * 1000);
            waiters.push(() => (clearTimeout(t), r()));
            req.on('close', () => (clearTimeout(t), r()));
          });
        }
        return reply(res, 200, { ok: true, result: take() });
      }
      case 'sendMessage': {
        if (String(body.text ?? '').length > 4096) return reply(res, 400, { ok: false, error_code: 400, description: 'Bad Request: message is too long' });
        if (body.parse_mode === 'HTML' && /<(?!\/?(b|i|s|u|code|pre|a)\b)[^>]*>/.test(body.text)) return reply(res, 400, { ok: false, error_code: 400, description: "Bad Request: can't parse entities" });
        sent.push({ method, chat_id: Number(body.chat_id), text: body.text, ...(body.parse_mode ? { parse_mode: body.parse_mode } : {}) });
        return reply(res, 200, { ok: true, result: { message_id: nextMessage++, date: Math.floor(Date.now() / 1000), chat: { id: Number(body.chat_id), type: 'private' }, text: body.text } });
      }
      case 'sendChatAction':
        sent.push({ method, chat_id: Number(body.chat_id), text: body.action });
        return reply(res, 200, { ok: true, result: true });
      case 'sendDocument': {
        const doc = body.get('document') as File;
        sent.push({ method, chat_id: Number(body.get('chat_id')), caption: (body.get('caption') as string) ?? undefined, file: { name: doc.name, bytes: doc.size } });
        return reply(res, 200, { ok: true, result: { message_id: nextMessage++ } });
      }
      case 'getFile': {
        const id = String(body.file_id);
        const p = `documents/${id}`;
        if (!files.has(p)) return reply(res, 400, { ok: false, error_code: 400, description: 'Bad Request: invalid file_id' });
        return reply(res, 200, { ok: true, result: { file_id: id, file_size: files.get(p)!.length, file_path: p } });
      }
    }
    return reply(res, 404, { ok: false, error_code: 404, description: 'Not Found: method' });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  return {
    url,
    sent,
    paths,
    failNext,
    /** A file the bot can download with getFile(file_id). */
    addFile: (id: string, data: Buffer) => void files.set(`documents/${id}`, data),
    /** Revoke a token (getUpdates then answers 401). */
    revoke: (t: string) => void (tokens = new Set([...tokens].filter((x) => x !== t))),
    /** Queue a message as if a user sent it; wakes a waiting getUpdates. */
    push(message: Record<string, unknown>) {
      const u = { update_id: nextUpdate++, message: { message_id: nextMessage++, date: Math.floor(Date.now() / 1000), ...message } };
      updates.push(u);
      for (const w of waiters.splice(0)) w();
      return u;
    },
    close: () => new Promise<void>((r) => (srv.closeAllConnections(), srv.close(() => r()))),
  };
}
