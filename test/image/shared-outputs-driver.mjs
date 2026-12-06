// Run by test/image/shared-outputs.image.ts inside the image, as the server's user (upa, group agent) with
// UPA_SESSION_USER=agent, like the real server: render_audio (an MP3, through ffmpeg) into /shared/Outputs, as a tab
// renders it. Prints one JSON line: the job's status, error and file, and Outputs' mode and owner after.
import fs from 'node:fs';

const S = process.env.KRIYA_SERVER_DIR || '/opt/upa/server';
const ar = await import(`${S}/audiorender.ts`);
const { config } = await import(`${S}/config.ts`);
const { pcmToWav } = await import(`${S}/voice.ts`);
const { store } = await import(`${S}/store.ts`);
store.load();
config.browserVoice = { asr: 'moonshine-base', tts: 'supertonic-3', ttsVoice: 'F1', device: 'auto', language: 'en', autoStop: true, handsFree: false };
const j = ar.start({ text: 'One line for the Outputs check.', format: 'mp3', title: 'Outputs check' }, 'user');
ar.claim(j.id, 'tab-a');
await ar.putPart(j.id, 0, pcmToWav(Buffer.alloc(24000, 1), 24000), 'tab-a');
const end = Date.now() + 60_000;
while (j.status !== 'done' && j.status !== 'failed' && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
const out = `${config.sharedDir}/Outputs`;
const st = fs.statSync(out);
const f = j.file && fs.existsSync(j.file) ? fs.statSync(j.file) : null;
// Telegram's Inbox/telegram under a 755 Inbox of the session user's (the test made it): the session user makes it 2775.
let inbox = null;
const sd = await import(`${S}/shareddirs.ts`).catch(() => null);
if (sd) {
  try {
    await sd.ensureSharedDir(`${config.sharedDir}/Inbox/telegram`);
    fs.writeFileSync(`${config.sharedDir}/Inbox/telegram/probe.txt`, 'ok');
    const t = fs.statSync(`${config.sharedDir}/Inbox/telegram`);
    inbox = { ok: true, mode: (t.mode & 0o7777).toString(8), uid: t.uid };
  } catch (e) {
    inbox = { ok: false, error: e.message };
  }
}
console.log(`RESULT ${JSON.stringify({ inbox, status: j.status, error: j.error ?? null, file: j.file ?? null, fileUid: f?.uid ?? null, fileMode: f ? (f.mode & 0o777).toString(8) : null, outMode: (st.mode & 0o7777).toString(8), outUid: st.uid, outGid: st.gid })}`);
process.exit(0);
