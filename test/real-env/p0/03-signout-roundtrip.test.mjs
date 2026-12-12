// RE-07 sign-out / sign-in round trip (REPORT §5.1, C3), only in the Lab's OWN throwaway homes
// (~/KriyaLab/lab-control/../throwaway/<engine>), never the machine's real sign-ins.
//   - signed-out detection: each engine's real CLI, pointed at an empty throwaway home, must say "signed out" (the
//     state a person sees after signing out), and the parser Kriya's probe uses must read it that way;
//   - expired sign-in: when a throwaway home was seeded by hand (manual M3), its token copy is moved aside
//     (fault expire-token) and the CLI must flip to signed out;
//   - the sign-in half needs a browser on every engine (OAuth / device code): manual, docs/testing/real-env.md M3.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { get, needs, post, record, sidecarUp } from '../lib/lab.mjs';

for (const engine of ['claude', 'codex', 'agy']) {
  test(`RE-07 ${engine}: signed out in an empty throwaway home, as the CLI itself says`, async (t) => {
    if (!needs(t, await sidecarUp(), 'the Lab control sidecar is not running')) return;
    const card = (await get('/engines')).find((e) => e.id === engine);
    if (!needs(t, card?.available, `${engine} is not installed here`)) return;
    const h = await get(`/throwaway/${engine}`);
    if (h.ready) return needs(t, false, `the ${engine} throwaway home is seeded (manual M3): the expire test covers it`);
    // an empty home: no file store; agy on macOS / Claude on macOS keep the sign-in per OS user (keychain), so an
    // empty home does not mean signed out there
    if (!needs(t, h.keyringIsThrowaway, `${engine} keeps its sign-in per OS user on ${process.platform} (keychain): no throwaway sign-out`)) return;
    fs.mkdirSync(h.home, { recursive: true });
    const r = await post(`/engines/${engine}/status-outside`, { home: h.home });
    record(`signout.${engine}.empty-home`, r.signedIn === false, { exit: r.exit, said: r.said, signedIn: r.signedIn });
    assert.equal(r.signedIn, false, `${engine} in an empty home: expected signed out, the CLI said "${r.said}" (exit ${r.exit})`);
  });

  test(`RE-07 ${engine}: an expired sign-in copy in the throwaway home flips the CLI to signed out`, async (t) => {
    if (!needs(t, await sidecarUp(), 'the Lab control sidecar is not running')) return;
    const h = await get(`/throwaway/${engine}`);
    if (!needs(t, h.ready, `no seeded ${engine} throwaway home (manual M3: sign in once with HOME=${h.home.replace(/^.*KriyaLab/, '~/KriyaLab')})`)) return;
    const before = await post(`/engines/${engine}/status-outside`, { home: h.home });
    const f = await post('/fault', { kind: 'expire-token', engine });
    const after = await post(`/engines/${engine}/status-outside`, { home: h.home });
    record(`signout.${engine}.expired`, before.signedIn === true && after.signedIn === false, { before: before.signedIn, moved: f.moved, after: after.signedIn, said: after.said });
    assert.equal(after.signedIn, false);
  });
}

test('RE-07 the sign-in half (browser / device code) is manual: M3', (t) => {
  record('signout.signin-half', null, { skipped: 'needs a browser sign-in on every engine: docs/testing/real-env.md M3' });
  t.skip('manual M3');
});
