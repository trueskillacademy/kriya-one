#!/usr/bin/env node
// One throwaway Kriya One, driven over HTTP only (no browser), for scripts/release-live.sh:
//   node scripts/release-live-trial.mjs BASE CONTAINER OUTDIR STEPS
// STEPS, a comma list:
//   setup     a scratch password (this machine needs no setup code), then Finish; the password in OUTDIR/pw and the
//             sign-in cookie in OUTDIR/cookie (both 0600). Prints "setup ok" (and "no setup code") or why not.
//   login     the password from OUTDIR/pw signs in; badlogin: a wrong one is refused
//   chat      one real chat turn: a message to the assistant, and its answer (role assistant; events don't count) (whatever engine the setup chose: a
//             local model from the installer's --model-url, or Claude when the container has a Claude login).
//             CHAT_WAIT seconds for the engine's CLI and the answer (default 600).
// Exit 0 when every step passed. Never prints the password, the cookie or the setup code.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [BASE, NAME, OUT, STEPS = 'setup'] = process.argv.slice(2);
if (!BASE || !NAME || !OUT) {
  console.error('usage: release-live-trial.mjs BASE CONTAINER OUTDIR STEPS');
  process.exit(2);
}
const steps = STEPS.split(',');
const WAIT = Number(process.env.CHAT_WAIT ?? 600) * 1000;
fs.mkdirSync(OUT, { recursive: true });
const PW = path.join(OUT, 'pw');
const COOKIE = path.join(OUT, 'cookie');
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const navigate = (p, cookie = '') =>
  new Promise((resolve, reject) =>
    http
      .get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (res) => {
        let b = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (b += c));
        res.on('end', () => resolve({ status: res.statusCode, html: b }));
      })
      .on('error', reject),
  );
let cookie = fs.existsSync(COOKIE) ? fs.readFileSync(COOKIE, 'utf8') : '';
let panelTok = ((await navigate('/setup', cookie)).html.match(/name="upa-panel" content="([^"]+)"/) || [])[1] || '';
async function api(p, body, method = body === undefined ? 'GET' : 'POST') {
  const r = await fetch(BASE + p, { method, headers: { cookie, 'content-type': 'application/json', 'x-upa-panel': panelTok }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const t = await r.text();
  let j = null;
  try {
    j = JSON.parse(t);
  } catch {}
  return { status: r.status, body: j ?? t, headers: r.headers };
}
async function login(pw) {
  const r = await fetch(BASE + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ password: pw }) });
  return !String(r.headers.get('location') ?? '').includes('failed') && /=/.test(r.headers.get('set-cookie') ?? '');
}

let failed = 0;
const fail = (m) => {
  failed++;
  say('FAIL', m);
};
for (const step of steps) {
  if (step === 'setup') {
    const pw = 'live-' + Math.random().toString(36).slice(2) + '-Pass1';
    const r = await fetch(BASE + '/api/one/setup/password', { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': panelTok }, body: JSON.stringify({ password: pw }) });
    if (r.status !== 200) {
      fail(`setup password ${r.status}`);
      continue;
    }
    fs.writeFileSync(PW, pw, { mode: 0o600 });
    cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    fs.writeFileSync(COOKIE, cookie, { mode: 0o600 });
    say('no setup code');
    // The installer's --model-url becomes the engine at the first start, in the background (one.ts applyPreset): as
    // a person on the Engine step would, wait for it before Finish (else Finish keeps the default, Claude).
    let chosen = null;
    const tE = Date.now();
    for (;;) {
      const e = (await api('/api/one/state')).body?.engine;
      chosen = e?.chosen ?? null;
      if (chosen || !e?.preset || Date.now() - tE > 120_000) break;
      await sleep(2000);
    }
    say('engine chosen', JSON.stringify(chosen ? { id: chosen.id, model: chosen.model ?? null } : null));
    const f = await api('/api/one/setup/finish', {});
    if (f.status !== 200) {
      fail(`setup finish ${f.status} ${JSON.stringify(f.body).slice(0, 200)}`);
      continue;
    }
    // Finish restarts the server onto an engine it didn't start on: wait until it runs on the chosen one.
    if (f.body?.restart && chosen) {
      say('setup finished: restarting onto', chosen.id);
      const tR = Date.now();
      await sleep(3000);
      let on = null;
      while (Date.now() - tR < 180_000) {
        on = await fetch(BASE + '/api/one/status').then((x) => x.json()).catch(() => null);
        if (on?.engine === chosen.id) break;
        await sleep(2000);
      }
      if (on?.engine !== chosen.id) {
        fail(`the server didn't come back on ${chosen.id} (it says ${on?.engine ?? 'nothing'})`);
        continue;
      }
      // The panel token lives in the server's memory: a new one from the restarted server.
      panelTok = ((await navigate('/', cookie)).html.match(/name="upa-panel" content="([^"]+)"/) || [])[1] || panelTok;
    }
    say('setup ok');
  } else if (step === 'login') {
    if (await login(fs.readFileSync(PW, 'utf8'))) say('login ok');
    else fail('the password does not sign in');
  } else if (step === 'badlogin') {
    if (await login(`wrong-${Date.now()}`)) fail('a wrong password signs in');
    else say('wrong password refused');
  } else if (step === 'chat') {
    // The assistant starts once its engine's CLI is there (it is fetched on first use): wait for it.
    const t0 = Date.now();
    for (;;) {
      const eng = await api('/api/one/engines');
      const c = (eng.body?.engines ?? []).find((e) => e.id === 'claude')?.cli;
      if (!c || c.state === 'installed' || Date.now() - t0 > WAIT) break;
      say('engine CLI:', c.state, c.progress ?? '');
      await sleep(5000);
    }
    const n0 = ((await api('/api/state')).body?.chat ?? []).length;
    const s = await api('/api/chat', { text: 'Reply with exactly the words: release check ok' });
    say('chat sent', s.status);
    let reply = null;
    const t1 = Date.now();
    while (!reply && Date.now() - t1 < WAIT) {
      await sleep(4000);
      const msgs = ((await api('/api/state')).body?.chat ?? []).slice(n0);
      reply = msgs.find((m) => m.role === 'assistant' && String(m.text ?? '').trim());
    }
    const text = reply ? String(reply.text).trim().replace(/\s+/g, ' ').slice(0, 300) : '';
    fs.writeFileSync(path.join(OUT, 'chat.json'), JSON.stringify({ sent: s.status, reply: text || null, seconds: Math.round((Date.now() - t1) / 1000) }, null, 1));
    if (s.status === 200 && text) say(`chat reply (${Math.round((Date.now() - t1) / 1000)} s): ${text}`);
    else fail(`no chat reply within ${WAIT / 1000} s (sent: ${s.status})`);
  } else fail(`unknown step ${step}`);
}
process.exit(failed ? 1 : 0);
