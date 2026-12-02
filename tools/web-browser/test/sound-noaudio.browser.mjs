// U9: unmute in the live view must never flip straight back to mute. When no sound can come, the speaker stays on,
// says why next to it, and the stream is tried again until sound comes:
//   1. no audio output (PulseAudio cannot start: its runtime folder state/run is not ours, as when a copied state/
//      came with another user's run/): the stream says why (a STATE message, not an empty stream that just ends);
//      the view shows "No audio from this page", the reason (EACCES) in the status line, and keeps retrying;
//   2. the backend refuses the stream (403: "Stream audio to the live view" is off): "Sound is off in Settings", the
//      speaker stays on; once the backend serves it again the label goes and the sound plays (needs PulseAudio).
// Before (30 Nov 2026): ensurePulse threw, server.mjs ended the 200 response with no bytes, and the view said
// "Sound: the stream ended" for a moment and flipped the speaker back to mute; a 403 did the same.
//   node tools/web-browser/test/sound-noaudio.browser.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { freePort, killPidFile } from '../../../test/harness.ts';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(DIR, '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-noaudio-'));
process.env.WEB_BROWSER_STATE = path.join(TMP, 'unused');
const { chromePath } = await import('../lib/browser.mjs');
const { STATE: STATE_MSG, WireReader } = await import('../app/audio-wire.js');
const has = (bin) => { try { execFileSync('sh', ['-c', `command -v ${bin}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const NM = [process.env.UPA_NODE_MODULES, path.join(REPO, 'node_modules'), '/opt/upa/node_modules'].find((d) => d && fs.existsSync(path.join(d, 'playwright-core')));
const SKIP = !chromePath() ? 'no Chromium' : !NM ? 'no playwright-core' : false;
const PULSE = has('pulseaudio') && has('pactl') && has('ffmpeg');
// The reason the stream gives: EACCES on its runtime folder where PulseAudio is installed (the agent image); on a
// machine without it (a dev host), that it isn't installed. Either way the view must say so and keep trying.
const WHY = PULSE ? 'EACCES' : 'PulseAudio is not installed';

const servers = [];
let browser;
after(async () => {
  await browser?.close();
  for (const s of servers) s.kill();
  // Each backend started the tool's own Chromium and its guard, detached on purpose: theirs to end (as the tool's other tests do).
  for (const d of fs.readdirSync(TMP)) for (const f of ['engine.json', 'guard.pid']) killPidFile(path.join(TMP, d, f));
  try { execFileSync('pkill', ['-f', `pulseaudio.*${TMP}`]); } catch {}
  for (const d of fs.readdirSync(TMP)) { try { fs.chmodSync(path.join(TMP, d, 'run'), 0o700); } catch {} }
  fs.rmSync(TMP, { recursive: true, force: true });
});

async function backend(name, prepare) {
  const state = path.join(TMP, name);
  fs.mkdirSync(state, { recursive: true });
  prepare?.(state);
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(DIR, 'server.mjs')], { env: { ...process.env, UPA_API: '', UPA_TOKEN: '', WEB_BROWSER_STATE: state, KRIYA_BROWSER_AUDIO: '1', PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  servers.push(srv);
  await new Promise((r) => srv.stdout.once('data', r));
  return `http://127.0.0.1:${port}`;
}
async function view(base, route) {
  const { chromium } = await import(`${NM}/playwright-core/index.mjs`);
  browser ??= await chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox'] });
  const page = await (await browser.newContext()).newPage();
  const requests = [];
  page.on('request', (r) => { if (r.url().includes('/api/audio')) requests.push(Date.now()); });
  if (route) await page.route('**/api/audio?**', route);
  await page.goto(`${base}/?session=main`);
  await page.waitForSelector('#spk', { state: 'visible', timeout: 10000 });
  return { page, requests };
}
const pressed = (page) => page.getAttribute('#spk', 'aria-pressed');

test('U9: no audio output — the speaker stays on, says "No audio from this page" and why, and retries', { skip: SKIP || (process.getuid?.() === 0 && 'root ignores folder permissions') }, async () => {
  const base = await backend('noaudio', (s) => fs.mkdirSync(path.join(s, 'run'), { mode: 0o000 })); // PulseAudio's runtime folder: not usable

  // The stream: one STATE message with the reason.
  const ac = new AbortController();
  const rd = (await fetch(`${base}/api/audio?session=main`, { signal: ac.signal })).body.getReader();
  const wire = new WireReader();
  let msg = null;
  for (const end = Date.now() + 15000; !msg && Date.now() < end;) {
    const { value, done } = await rd.read();
    if (done) break;
    msg = wire.push(value).find((m) => m.type === STATE_MSG) ?? null;
  }
  ac.abort();
  assert.ok(msg, 'a STATE message, not an empty stream');
  assert.match(JSON.parse(new TextDecoder().decode(msg.payload)).error, new RegExp(`no audio output.*${WHY}`));

  // The view.
  const { page, requests } = await view(base);
  await page.click('#spk');
  await page.waitForSelector('#audiomsg', { state: 'visible', timeout: 15000 });
  assert.equal(await page.textContent('#audiomsg'), 'No audio from this page');
  assert.match(await page.getAttribute('#audiomsg', 'title'), new RegExp(WHY));
  assert.match(await page.textContent('#action'), new RegExp(`^No audio from this page \\(no audio output.*${WHY}.*\\) · trying again`));
  assert.equal(await pressed(page), 'true', 'the speaker stays on');
  await page.waitForTimeout(3500);
  assert.equal(await pressed(page), 'true', 'still on while it retries');
  assert.ok(requests.length >= 2, `it tries again (${requests.length} requests)`);
  assert.equal((await page.evaluate(() => window.__audioStats())).problem, 'No audio from this page');
  // Muting by hand: off, no label, no more tries.
  await page.click('#spk');
  assert.equal(await pressed(page), 'false');
  assert.equal(await page.isVisible('#audiomsg'), false);
  const n = requests.length;
  await page.waitForTimeout(2500);
  assert.equal(requests.length, n, 'muted: no more tries');
});

test('U9: the backend refuses the stream — "Sound is off in Settings", still on, and it plays once served again', { skip: SKIP || (!PULSE && 'no PulseAudio/ffmpeg here (the agent image has them)') }, async () => {
  const base = await backend('refused');
  let refuse = true;
  const { page, requests } = await view(base, (route) => (refuse
    ? route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'audio is off (Launchpad settings → browser & gpu → Stream audio to the live view)' }) })
    : route.continue()));
  await page.click('#spk');
  await page.waitForSelector('#audiomsg', { state: 'visible', timeout: 10000 });
  assert.equal(await page.textContent('#audiomsg'), 'Sound is off in Settings');
  assert.match(await page.textContent('#action'), /^Sound is off in Settings \(audio is off .*\) · trying again/);
  assert.equal(await pressed(page), 'true', 'the speaker stays on');
  await page.waitForTimeout(2500);
  assert.ok(requests.length >= 2, `it tries again (${requests.length} requests)`);
  assert.equal(await pressed(page), 'true');

  // Served again (the setting back on): the next try plays, the label goes.
  refuse = false;
  await page.waitForSelector('#audiomsg', { state: 'hidden', timeout: 20000 });
  await page.waitForFunction(() => window.__audioStats().frames > 10, null, { timeout: 15000 });
  const s = await page.evaluate(() => window.__audioStats());
  assert.equal(s.problem, null);
  assert.equal(await pressed(page), 'true');
});
