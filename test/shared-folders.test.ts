import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The /shared folders the server writes into: render_audio's Outputs and Telegram's Inbox/telegram. Found on
// 0.4.14-dev.1 (6 Dec 2026): render_audio failed with "Permission denied" writing /shared/Outputs/<name>.mp3.part. The
// server runs as upa (group agent) and Outputs was 755 agent:agent: made by the sessions' user, the host user or a host
// worker's copy-back with umask 022. The server now makes such a folder 2775 (group-writable, setgid) and, finding
// one it can't write, has its owner (the session user: the server may run commands as it) open it to the group, then
// writes. Here the test user is both the server and the session user, so "the server can't write it" is a 0555 folder
// of the session user's; test/image/shared-outputs.image.ts checks the real users (upa, agent, a 755 Outputs) in the
// image.

const HOME = tmpDir('upa-shared-folders-');
const SHARED = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-shared-folders-'));
process.env.UPA_HOME = HOME;
process.env.UPA_SHARED_DIR = SHARED;
process.env.UPA_FILE_ROOTS = SHARED;
delete process.env.UPA_SESSION_USER;
const umask = process.umask(0o022); // as the host user's shell or an old session made them
const { config } = await import('../server/config.ts');
const ar = await import('../server/audiorender.ts');
const { pcmToWav } = await import('../server/voice.ts');
const { store } = await import('../server/store.ts');
store.load();
after(() => {
  process.umask(umask);
  for (const d of [path.join(SHARED, 'Outputs'), path.join(SHARED, 'Inbox')]) if (fs.existsSync(d)) fs.chmodSync(d, 0o755);
  fs.rmSync(SHARED, { recursive: true, force: true });
});

const ROOT = process.getuid?.() === 0;
const BROWSER = { asr: 'moonshine-base', tts: 'supertonic-3', ttsVoice: 'F1', device: 'auto', language: 'en', autoStop: true, handsFree: false };
const tone = (s: number, rate = 24000) => pcmToWav(Buffer.alloc(Math.round(s * rate) * 2, 1), rate);
const until = async (what: string, f: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const mode = (d: string) => fs.statSync(d).mode & 0o7777;
const render = async (title: string) => {
  config.browserVoice = BROWSER;
  ar._setFfmpeg(false); // WAV: the same .part → rename path as MP3, without ffmpeg
  try {
    const j = ar.start({ text: 'Just one line.', format: 'mp3', title }, 'user');
    ar.claim(j.id, 'tab-a');
    await ar.putPart(j.id, 0, tone(0.3), 'tab-a');
    await until('done or failed', () => j.status === 'done' || j.status === 'failed');
    return j;
  } finally {
    ar._setFfmpeg(null);
  }
};

test('render_audio into an Outputs the server can\'t write (the session user\'s, 755 for the server): the owner opens it to the group, the file lands', { skip: ROOT && 'root writes anywhere' }, async () => {
  const out = path.join(SHARED, 'Outputs');
  fs.mkdirSync(out, { mode: 0o555 });
  fs.chmodSync(out, 0o555);
  assert.throws(() => fs.accessSync(out, fs.constants.W_OK), 'the folder starts closed to the server');
  const j = await render('Closed outputs');
  assert.equal(j.status, 'done', j.error ?? '');
  assert.equal(path.dirname(j.file!), out);
  assert.ok(fs.existsSync(j.file!) && !fs.existsSync(`${j.file}.part`));
  assert.equal(mode(out) & 0o2070, 0o2070, `Outputs is group-writable and setgid now (${mode(out).toString(8)})`);
});

test('a new Outputs is made 2775 (group-writable, setgid), whatever the umask', async () => {
  fs.rmSync(path.join(SHARED, 'Outputs'), { recursive: true, force: true });
  const j = await render('New outputs');
  assert.equal(j.status, 'done', j.error ?? '');
  assert.equal(mode(path.join(SHARED, 'Outputs')), 0o2775);
});

test('ensureSharedDir: Inbox/telegram made 2775; missing parents too; twice is a no-op; a file or a folder nobody can open is a clear error', { skip: ROOT && 'root writes anywhere' }, async () => {
  const { ensureSharedDir, SharedDirError } = await import('../server/shareddirs.ts');
  const tg = path.join(SHARED, 'Inbox', 'telegram');
  assert.equal(await ensureSharedDir(tg), tg);
  assert.equal(mode(tg), 0o2775);
  assert.equal(mode(path.join(SHARED, 'Inbox')), 0o2775);
  fs.writeFileSync(path.join(tg, 'x.txt'), 'ok');
  assert.equal(await ensureSharedDir(tg), tg);
  // A parent even its owner can't write (0555 here; in the image a folder of another user's): the error says what to do.
  const closed = path.join(SHARED, 'closed');
  fs.mkdirSync(closed, { mode: 0o555 });
  fs.chmodSync(closed, 0o555);
  await assert.rejects(ensureSharedDir(path.join(closed, 'sub')), (e: Error) => e instanceof SharedDirError && /can't make .*closed\/sub/.test(e.message));
  assert.equal(mode(closed), 0o555, 'the parent is left as it was');
  fs.chmodSync(closed, 0o755);
  const deep = path.join(SHARED, 'a', 'b', 'c');
  await ensureSharedDir(deep);
  for (const d of ['a', 'a/b', 'a/b/c']) assert.equal(mode(path.join(SHARED, d)), 0o2775, d);
  fs.writeFileSync(path.join(SHARED, 'file'), '');
  await assert.rejects(ensureSharedDir(path.join(SHARED, 'file')), (e: Error) => e instanceof SharedDirError && /not a folder/.test(e.message));
});
