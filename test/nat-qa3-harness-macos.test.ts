// NAT-QA3 · the QA walkthrough (scripts/qa-walkthrough/run.mjs) on a Mac, and two texts it flagged:
//   - its port pair came from the OS's ephemeral range (macOS: 49152+): now from 19700, like package-check's;
//   - Chromium in ~/Library/Caches/ms-playwright (Playwright's cache on macOS) was not found;
//   - the VS Code picker said "about 210 MB" whatever the platform's download is: now its pinned size;
//   - the voice self-test said "Hello from Kriya" and speech-to-text heard "Korea": a phrase without names now,
//     and a fuzzy match says whether it was heard.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';
// @ts-expect-error: a plain .mjs script, no types
import { portPairFrom, resolveChromium } from '../scripts/qa-walkthrough/run.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = tmpDir('kriya-nat-qa3-');
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('NAT-QA3 the walkthrough harness on macOS', () => {
  test('the port pair comes from 19700 (never the ephemeral range), both ports free', async () => {
    const taken = new Set<number>();
    const p = await portPairFrom(19700, async (n: number) => !taken.has(n));
    assert.ok(p >= 19700 && p < 19700 + 2000, String(p));
    taken.add(p);
    taken.add(p + 1);
    // A pair where the second port is taken is skipped.
    const q = await portPairFrom(19700, async (n: number) => n !== 19701 && n !== 19702 && n !== 19703 && n >= 19700);
    assert.ok(q >= 19700 && ![19700, 19701, 19702].includes(q));
    const real = await portPairFrom();
    assert.ok(real >= 19700 && real < 21700, `a real free pair: ${real}`);
    await assert.rejects(portPairFrom(19700, async () => false), /no free port pair from 19700/);
  });

  test('Chromium in ~/Library/Caches/ms-playwright (macOS) is found, headless shell or full', () => {
    const home = path.join(ROOT, 'machome');
    const shell = path.join(home, 'Library', 'Caches', 'ms-playwright', 'chromium_headless_shell-1200', 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell');
    fs.mkdirSync(path.dirname(shell), { recursive: true });
    fs.writeFileSync(shell, '', { mode: 0o755 });
    assert.equal(resolveChromium('', { home, env: {}, system: [] }), shell);
    const home2 = path.join(ROOT, 'machome2');
    const full = path.join(home2, 'Library', 'Caches', 'ms-playwright', 'chromium-1200', 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium');
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, '', { mode: 0o755 });
    assert.equal(resolveChromium('', { home: home2, env: {}, system: [] }), full);
    assert.equal(resolveChromium('', { home: path.join(ROOT, 'empty'), env: {}, system: [] }), '');
  });

  test('the VS Code picker says the size of this platform’s download (MiB, as Settings → VS Code), not a fixed 210 MB', async () => {
    const src = fs.readFileSync(path.join(REPO, 'web', 'vscodepicker.js'), 'utf8');
    assert.doesNotMatch(src, /about 2\d\d MB/);
    assert.match(src, /Math\.round\(st\.install\.size \/ 1048576\)/);
    const { PINS } = await import('../server/vscodeinstall.ts');
    assert.equal(Math.round(PINS['macos-arm64'].size / 1048576), 204, 'the Mac (Apple chip) download: 204 MB, as seen there');
  });
});

describe('NAT-QA3 the voice self-test phrase', () => {
  test('no names in it, and a fuzzy match accepts what speech-to-text really returns', async () => {
    const { VOICE_SELF_TEST_PHRASE, selfTestHeard } = await import('../server/voicehost.ts');
    assert.doesNotMatch(VOICE_SELF_TEST_PHRASE, /Kriya/);
    assert.doesNotMatch(VOICE_SELF_TEST_PHRASE.slice(1), /\b[A-Z]/, 'no capitalised names after the first word');
    for (const t of [VOICE_SELF_TEST_PHRASE, 'hello this is a voice test', 'Hello. This is voice test.', 'Hello, this is a voice tests', 'this is the voice test']) assert.equal(selfTestHeard(t), true, t);
    for (const t of ['', 'Hello from Korea', 'thank you']) assert.equal(selfTestHeard(t), false, t);
  });
});
