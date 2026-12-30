import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// For the tests of the voice in the OS view (osvoicetalk-, osvoicepress-, osvoicefeel-, osvoicehand-browser): a whole
// throwaway Kriya with the stub master (real turns, no model), a stand-in microphone whose words the test says, and a voice
// of silence whose lines are kept, with the window that asked for each. OSVOICE_SHOTS=<folder>: pictures, light and dark.

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wav = (secs: number) => {
  const n = Math.round(8000 * secs) * 2;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0), b.writeUInt32LE(36 + n, 4), b.write('WAVEfmt ', 8), b.writeUInt32LE(16, 16), b.writeUInt16LE(1, 20), b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24), b.writeUInt32LE(16000, 28), b.writeUInt16LE(2, 32), b.writeUInt16LE(16, 34), b.write('data', 36), b.writeUInt32LE(n, 40);
  return b;
};

/** replyWindow: after so many seconds what Kriya says is no longer part of the conversation (0: at once). */
export async function voiceKriya({ replyWindow = 60, prepare }: { replyWindow?: number; prepare?: (home: string) => void } = {}) {
  const own = { UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '60', UPA_VOICE_REPLY_WINDOW_S: String(replyWindow) };
  const was = Object.fromEntries(Object.keys(own).map((k) => [k, process.env[k]]));
  Object.assign(process.env, own);
  const k = await kriyaOne({ prepare: (home) => {
    const f = path.join(home, 'state', 'state.json');
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    s.sessions.master = { ...s.sessions['w-wtax1'] }; // Kriya's own session, to ask for things as it does
    fs.writeFileSync(f, JSON.stringify(s));
    prepare?.(home);
  } }).finally(() => {
    for (const [n, v] of Object.entries(was)) v === undefined ? delete process.env[n] : (process.env[n] = v);
  });
  const st = { words: 'hello there', secs: 0.3, transcribed: 0 };
  const said: { by: Page; text: string }[] = []; // compare texts(), never this: a failed comparison would print whole pages
  await k.ctx.route('**/api/voice/status', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
  await k.ctx.route('**/api/voice/transcribe**', (r) => (st.transcribed++, r.fulfill({ json: { text: st.words } })));
  await k.ctx.route('**/api/voice/tts**', (r) => (said.push({ by: r.request().frame().page(), text: JSON.parse(r.request().postData() ?? '{}').text }), r.fulfill({ contentType: 'audio/wav', headers: { 'x-tts-parts': '1' }, body: wav(st.secs) })));
  await k.ctx.addInitScript(() => {
    if (top !== window) return;
    const w = window as any;
    w.__focus = true;
    Document.prototype.hasFocus = () => w.__focus;
    localStorage.getItem('kriya-os-talk') ?? localStorage.setItem('kriya-os-talk', JSON.stringify({ way: 'press' }));
    localStorage.getItem('kriya-os-window') ?? localStorage.setItem('kriya-os-window', JSON.stringify({ form: 'right' }));
    // The stand-in for Kriya's engine never says that it works: the test does (busy, below), as the server's stream would.
    const ES = window.EventSource;
    w.EventSource = class extends ES {
      constructor(...a: [string]) {
        super(...a);
        w.__es = this;
      }
    };
    w.__cues = [];
    for (const t of ['upa:cue', 'upa:press-cue']) addEventListener(t, (e: any) => w.__cues.push(e.detail.cue));
  });
  const until = async (f: () => unknown, what: string, ms = 9000) => {
    let last: unknown;
    for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await Promise.resolve().then(f).catch((e) => ((last = e), false))) return;
    assert.fail(`never: ${what}\nsaid: ${said.map((s) => s.text).join(' | ')}${last ? `\n${last}` : ''}`);
  };
  let news = '';
  /** A turn nobody asked for: an automation that ran. The stub master answers its words. */
  const unasked = async (text: string) => {
    news ||= (await k.master('automation_create', { name: 'News', trigger: { type: 'webhook' }, task: null })).id;
    const r = await k.master('automation_run_now', { id: news, payload: { summary: text } });
    assert.ok(!r.error, JSON.stringify(r));
  };
  const os = async (at = '/universe') => {
    const p = await k.page(at);
    await until(() => p.evaluate(async () => !!(await import('/ui/universe/kriya/talknow.js' as any)).talkNow()?.feed.loaded), 'the OS view is there', 15_000);
    await p.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().setWay('press'));
    return p;
  };
  const classic = async () => {
    const p = await k.page('/');
    await p.waitForSelector('#input', { state: 'attached' });
    return p;
  };
  const shot = async (p: Page, name: string) => {
    if (!process.env.OSVOICE_SHOTS) return;
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await p.waitForTimeout(250);
      await p.screenshot({ path: path.join(process.env.OSVOICE_SHOTS, `${name}-${theme}.png`) });
    }
    await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  };
  return {
    ...k, st, said, until, os, classic, shot, unasked,
    texts: (p?: Page) => said.filter((s) => !p || s.by === p).map((s) => s.text),
    busy: (p: Page, on: boolean) => p.evaluate((o) => (window as any).__es.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'master', status: { status: o ? 'working' : 'idle' } }) })), on),
    focus: (p: Page, on: boolean) => p.evaluate((f) => (((window as any).__focus = f), dispatchEvent(new Event(f ? 'focus' : 'blur'))), on),
    idle: (p: Page) => until(() => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state === 'idle'), 'not recording, not sending'),
    /** Said to Kriya's window with the round button: press, talk, press. */
    async talk(p: Page, words: string) {
      st.words = words;
      const orb = p.locator('#kriya .k-ask .k-orb');
      await orb.click();
      await p.locator('#kriya[data-voice="recording"]').waitFor();
      await sleep(700);
      await orb.click();
      await until(() => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state === 'idle'), 'handed over');
    },
    async type(p: Page, words: string) {
      const last = () => p.evaluate(async () => (({ role, id, meta }: any) => [meta?.progress ? 'note' : role, id])((await import('/ui/universe/kriya/talknow.js' as any)).talkNow().feed.chat.at(-1) ?? {}));
      const was = (await last())[1];
      await p.fill('#kriya textarea', words), await p.press('#kriya textarea', 'Enter');
      await until(async () => (([role, id]) => role === 'assistant' && id !== was)(await last()), 'answered');
    },
    state: () => JSON.parse(fs.readFileSync(path.join(k.home, 'state', 'state.json'), 'utf8')),
    /** Kriya asks for an approval. */
    ask: async (title: string, o: object = {}) => (await k.master('request_approval', { title, ...o })) as any,
    approvals: async () => Object.fromEntries(((await (await k.ctx.request.get(`${k.base}/api/state`)).json()) as any).chat.filter((m: any) => m.meta?.kind === 'approval').map((m: any) => [m.meta.approval.title, m.meta.approval])) as Record<string, any>,
  };
}
export type VoiceKriya = Awaited<ReturnType<typeof voiceKriya>>;
